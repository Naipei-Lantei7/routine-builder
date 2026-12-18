import {
  activities,
  completions,
  loginCodes,
  pushSubscriptions,
  routines,
  sessions,
  users,
  type Db,
} from '@routine-builder/db'
import {
  nextReminder,
  REMINDER_GRACE_MINUTES,
  reminderKey,
  reminderMessage,
  zonedDateKey,
  type Weekday,
} from '@routine-builder/domain'
import { and, asc, eq, inArray, isNotNull, lt, lte } from 'drizzle-orm'
import type { BatchItem } from 'drizzle-orm/batch'

// Reminders considered per run, and pushes sent per run. Free Workers may make 50
// outgoing requests per invocation; 40 leaves room for everything else.
export const MAX_DUE_PER_RUN = 50
export const MAX_SENDS_PER_RUN = 40

export interface PushTarget {
  endpoint: string
  keys: { p256dh: string; auth: string }
}

export type PushPayload = {
  title: string
  body: string
  // Replaces an earlier notification with the same tag instead of stacking.
  tag: string
  // In-app path to open on click.
  url: string
}

export type SendPush = (
  target: PushTarget,
  payload: PushPayload,
  options: { ttlSeconds: number },
) => Promise<{ status: number }>

export interface RunResult {
  sent: number
  skipped: { late: number; done: number; noDevice: number }
  removedSubscriptions: number
}

// One run of the reminder scheduler (Plan 003, §7), every minute:
// 1. Find activities whose next reminder time has come.
// 2. Claim each by moving next_reminder_at on to the following occurrence, only if
//    it still holds the value just read, so overlapping runs never double-send.
// 3. Send claimed reminders that are on time and not already done to every device
//    of the user, and forget devices the push service says are gone.
export async function runReminders(db: Db, now: Date, send: SendPush): Promise<RunResult> {
  const result: RunResult = {
    sent: 0,
    skipped: { late: 0, done: 0, noDevice: 0 },
    removedSubscriptions: 0,
  }

  const due = await db
    .select({
      activityId: activities.id,
      title: activities.title,
      time: activities.time,
      durationMinutes: activities.durationMinutes,
      reminderMinutesBefore: activities.reminderMinutesBefore,
      nextReminderAt: activities.nextReminderAt,
      routineId: routines.id,
      routineName: routines.name,
      days: routines.days,
      enabled: routines.enabled,
      userId: users.id,
      timeZone: users.timeZone,
    })
    .from(activities)
    .innerJoin(routines, eq(routines.id, activities.routineId))
    .innerJoin(users, eq(users.id, routines.userId))
    .where(and(isNotNull(activities.nextReminderAt), lte(activities.nextReminderAt, now.getTime())))
    .orderBy(asc(activities.nextReminderAt))
    .limit(MAX_DUE_PER_RUN)
  if (due.length === 0) return result

  const userIds = [...new Set(due.map((row) => row.userId))]
  const [subscriptions, doneRows] = await db.batch([
    db.select().from(pushSubscriptions).where(inArray(pushSubscriptions.userId, userIds)),
    db
      .select({
        routineId: completions.routineId,
        activityId: completions.activityId,
        date: completions.date,
      })
      .from(completions)
      .where(
        inArray(
          completions.activityId,
          due.map((row) => row.activityId),
        ),
      ),
  ])
  const devicesByUser = new Map<string, typeof subscriptions>()
  for (const sub of subscriptions) {
    devicesByUser.set(sub.userId, [...(devicesByUser.get(sub.userId) ?? []), sub])
  }
  const done = new Set(doneRows.map((row) => `${row.routineId}:${row.activityId}:${row.date}`))

  // Take as many reminders as fit in this run's send budget; the rest stay due for
  // the next run, one minute later.
  let budget = MAX_SENDS_PER_RUN
  const batch = []
  for (const row of due) {
    const devices = devicesByUser.get(row.userId)?.length ?? 0
    if (devices > budget) break
    budget -= devices
    batch.push(row)
  }

  // Claim them all in one atomic batch.
  const claims = batch.map((row) => {
    const reminderAt = new Date(row.nextReminderAt!)
    const following = nextReminder(
      { days: row.days as Weekday[], enabled: row.enabled },
      row,
      row.timeZone,
      reminderAt,
    )
    return db
      .update(activities)
      .set({ nextReminderAt: following?.at.getTime() ?? null })
      .where(
        and(eq(activities.id, row.activityId), eq(activities.nextReminderAt, row.nextReminderAt!)),
      )
      .returning({ id: activities.id })
  })
  const claimed =
    claims.length > 0 ? await db.batch(claims as [(typeof claims)[0], ...typeof claims]) : []

  const sends: Promise<void>[] = []
  const gone = new Set<string>()
  const delivered = new Set<string>()

  batch.forEach((row, index) => {
    if (claimed[index].length === 0) return // another run took it

    const remindAt = new Date(row.nextReminderAt!)
    const start = new Date(remindAt.getTime() + (row.reminderMinutesBefore ?? 0) * 60_000)
    const date = zonedDateKey(start, row.timeZone)

    if (now.getTime() - remindAt.getTime() > REMINDER_GRACE_MINUTES * 60_000) {
      result.skipped.late++
      return
    }
    if (done.has(`${row.routineId}:${row.activityId}:${date}`)) {
      result.skipped.done++
      return
    }
    const devices = devicesByUser.get(row.userId) ?? []
    if (devices.length === 0) {
      result.skipped.noDevice++
      return
    }

    const message = reminderMessage(
      {
        key: reminderKey(row.routineId, row.activityId, date),
        routineId: row.routineId,
        routineName: row.routineName,
        activity: {
          id: row.activityId,
          title: row.title,
          time: row.time,
          reminderMinutesBefore: row.reminderMinutesBefore,
        },
        date,
        start,
        remindAt,
      },
      now,
    )
    const payload: PushPayload = {
      ...message,
      tag: reminderKey(row.routineId, row.activityId, date),
      url: `/#today-${row.routineId}-${row.activityId}`,
    }
    // Worth delivering until shortly after the activity starts, and no longer.
    const ttlSeconds = Math.max(60, Math.round((start.getTime() - now.getTime()) / 1000) + 15 * 60)

    for (const device of devices) {
      sends.push(
        send(
          { endpoint: device.endpoint, keys: { p256dh: device.p256dh, auth: device.auth } },
          payload,
          {
            ttlSeconds,
          },
        )
          .then(({ status }) => {
            if (status === 404 || status === 410) gone.add(device.id)
            else if (status >= 200 && status < 300) {
              delivered.add(device.id)
              result.sent++
            } else console.error(`Push to ${new URL(device.endpoint).host} failed: ${status}`)
          })
          .catch((error: unknown) => console.error('Push failed', error)),
      )
    }
  })
  await Promise.all(sends)

  const after: BatchItem<'sqlite'>[] = []
  if (gone.size > 0) {
    after.push(db.delete(pushSubscriptions).where(inArray(pushSubscriptions.id, [...gone])))
    result.removedSubscriptions = gone.size
  }
  if (delivered.size > 0) {
    after.push(
      db
        .update(pushSubscriptions)
        .set({ lastSuccessAt: now.toISOString() })
        .where(inArray(pushSubscriptions.id, [...delivered])),
    )
  }
  if (after.length > 0) await db.batch(after as [BatchItem<'sqlite'>, ...BatchItem<'sqlite'>[]])

  return result
}

// Housekeeping, once an hour: expired sessions and sign-in codes older than a day.
export async function cleanUp(db: Db, now: Date): Promise<void> {
  const dayAgo = new Date(now.getTime() - 24 * 60 * 60 * 1000).toISOString()
  await db.batch([
    db.delete(sessions).where(lt(sessions.expiresAt, now.toISOString())),
    db.delete(loginCodes).where(lt(loginCodes.createdAt, dayAgo)),
  ])
}

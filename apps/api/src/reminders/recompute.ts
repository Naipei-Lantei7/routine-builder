import { activities, routines, type Db } from '@routine-builder/db'
import { nextReminder } from '@routine-builder/domain'
import { eq } from 'drizzle-orm'
import type { BatchItem } from 'drizzle-orm/batch'

// Recomputes every activity's next reminder for a user, e.g. after their time
// zone changes. One read and one batch of writes.
export async function recomputeReminders(
  db: Db,
  user: { id: string; timeZone: string },
  now: Date,
): Promise<void> {
  const rows = await db
    .select({
      id: activities.id,
      time: activities.time,
      reminderMinutesBefore: activities.reminderMinutesBefore,
      days: routines.days,
      enabled: routines.enabled,
    })
    .from(activities)
    .innerJoin(routines, eq(routines.id, activities.routineId))
    .where(eq(routines.userId, user.id))

  const writes: BatchItem<'sqlite'>[] = rows.map((row) =>
    db
      .update(activities)
      .set({
        nextReminderAt:
          nextReminder(
            { days: row.days as Parameters<typeof nextReminder>[0]['days'], enabled: row.enabled },
            row,
            user.timeZone,
            now,
          )?.at.getTime() ?? null,
      })
      .where(eq(activities.id, row.id)),
  )
  if (writes.length > 0) await db.batch(writes as [BatchItem<'sqlite'>, ...BatchItem<'sqlite'>[]])
}

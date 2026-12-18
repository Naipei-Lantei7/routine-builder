import {
  activities,
  completions,
  createDb,
  pushSubscriptions,
  routines,
  sessions,
  users,
} from '@routine-builder/db'
import type { Routine, SyncOp } from '@routine-builder/domain'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { createApp } from '../src/app'
import { createSession, SESSION_COOKIE } from '../src/auth/session'
import type { Env } from '../src/env'
import {
  MAX_SENDS_PER_RUN,
  runReminders,
  type PushPayload,
  type PushTarget,
} from '../src/reminders/scheduler'
import { createTestEnv } from './d1'

// Thu 26 Nov 2026. The user is in Nairobi (UTC+3): 07:15 local is 04:15 UTC.
const USER = '11111111-1111-4111-8111-111111111111'
const TZ = 'Africa/Nairobi'
const SIGNED_IN_AT = new Date('2026-11-26T03:00:00.000Z') // 06:00 local
const utc = (iso: string) => new Date(`2026-11-26T${iso}:00.000Z`)

let testEnv: Awaited<ReturnType<typeof createTestEnv>>
let env: Env
let cookie: string

const ROUTINE: Routine = {
  id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  name: 'Morning',
  days: [1, 2, 3, 4, 5],
  enabled: true,
  activities: [
    {
      id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      title: 'Stretch',
      time: '07:15',
      reminderMinutesBefore: 5,
    },
  ],
  createdAt: '2026-11-01T00:00:00.000Z',
  updatedAt: '2026-11-26T00:00:00.000Z',
}
const ACTIVITY = ROUTINE.activities[0]

function db() {
  return createDb(env.DB)
}

async function api(path: string, method: string, body: unknown, now = SIGNED_IN_AT) {
  const response = await createApp({ now: () => now }).request(
    `/api${path}`,
    { method, headers: { 'content-type': 'application/json', cookie }, body: JSON.stringify(body) },
    env,
  )
  return { status: response.status, body: await response.json() }
}

const sync = (ops: SyncOp[], now = SIGNED_IN_AT) => api('/sync', 'POST', { ops }, now)

async function addDevice(endpoint = 'https://push.example/device-1') {
  return api('/push/subscription', 'PUT', {
    endpoint,
    keys: {
      p256dh:
        'BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM',
      auth: 'tBHItJI5svbpez7KI4CCXg',
    },
  })
}

async function nextReminderAt(): Promise<number | null> {
  const [row] = await db().select().from(activities).where(eq(activities.id, ACTIVITY.id))
  return row.nextReminderAt
}

// A push service stand-in that records what would be delivered.
function fakePush(status = 201) {
  const sent: { target: PushTarget; payload: PushPayload; ttlSeconds: number }[] = []
  const send = async (
    target: PushTarget,
    payload: PushPayload,
    options: { ttlSeconds: number },
  ) => {
    sent.push({ target, payload, ttlSeconds: options.ttlSeconds })
    return { status }
  }
  return { sent, send }
}

beforeAll(async () => {
  testEnv = await createTestEnv()
  env = testEnv.env
})

afterAll(async () => {
  await testEnv?.dispose()
})

beforeEach(async () => {
  await db().delete(completions)
  await db().delete(pushSubscriptions)
  await db().delete(routines)
  await db().delete(sessions)
  await db().delete(users)
  await db().insert(users).values({ id: USER, email: 'me@example.com', timeZone: TZ })
  const { token } = await createSession(db(), USER, SIGNED_IN_AT)
  cookie = `${SESSION_COOKIE}=${token}`
})

describe('next reminder times', () => {
  it('are computed in the user’s time zone when a routine is synced', async () => {
    await sync([{ type: 'putRoutine', routine: ROUTINE }])
    expect(await nextReminderAt()).toBe(utc('04:10').getTime()) // 07:10 in Nairobi
  })

  it('are cleared when the routine is turned off or the reminder removed', async () => {
    await sync([{ type: 'putRoutine', routine: { ...ROUTINE, enabled: false } }])
    expect(await nextReminderAt()).toBeNull()

    await sync([
      {
        type: 'putRoutine',
        routine: {
          ...ROUTINE,
          updatedAt: '2026-11-26T01:00:00.000Z',
          activities: [{ ...ACTIVITY, reminderMinutesBefore: null }],
        },
      },
    ])
    expect(await nextReminderAt()).toBeNull()
  })

  it('move when the user’s time zone changes', async () => {
    await sync([{ type: 'putRoutine', routine: ROUTINE }])

    const response = await api('/me', 'PATCH', { timeZone: 'Europe/London' })

    expect(response.status).toBe(200)
    expect(await nextReminderAt()).toBe(utc('07:10').getTime()) // 07:10 in London (UTC+0)
  })

  it('reject an unknown time zone', async () => {
    expect((await api('/me', 'PATCH', { timeZone: 'Mars/Base' })).status).toBe(400)
  })
})

describe('push subscriptions', () => {
  it('saves a device once, even if subscribed twice', async () => {
    expect((await addDevice()).status).toBe(200)
    await addDevice()
    expect(await db().select().from(pushSubscriptions)).toHaveLength(1)
  })

  it('rejects subscriptions that are not https push endpoints', async () => {
    const response = await api('/push/subscription', 'PUT', {
      endpoint: 'http://insecure.example/x',
      keys: { p256dh: 'abc', auth: 'def' },
    })
    expect(response.status).toBe(400)
  })

  it('removes a device', async () => {
    await addDevice()
    await api('/push/subscription', 'DELETE', { endpoint: 'https://push.example/device-1' })
    expect(await db().select().from(pushSubscriptions)).toHaveLength(0)
  })

  it('requires sign-in, except for the public key', async () => {
    cookie = ''
    expect((await addDevice()).status).toBe(401)
    const key = await createApp().request(
      '/api/push/public-key',
      {},
      { ...env, VAPID_PUBLIC_KEY: 'BPub' },
    )
    expect(await key.json()).toEqual({ publicKey: 'BPub' })
  })
})

describe('the scheduler', () => {
  beforeEach(async () => {
    await sync([{ type: 'putRoutine', routine: ROUTINE }])
    await addDevice()
  })

  it('does nothing before a reminder is due', async () => {
    const push = fakePush()
    await runReminders(db(), utc('04:09'), push.send)
    expect(push.sent).toEqual([])
  })

  it('sends a due reminder to the device and moves on to the next one', async () => {
    const push = fakePush()

    const result = await runReminders(db(), utc('04:10'), push.send)

    expect(result.sent).toBe(1)
    expect(push.sent).toEqual([
      {
        target: expect.objectContaining({ endpoint: 'https://push.example/device-1' }),
        payload: {
          title: 'Stretch in 5 min',
          body: 'Morning · 07:15',
          tag: `${ROUTINE.id}:${ACTIVITY.id}:2026-11-26`,
          url: `/#today-${ROUTINE.id}-${ACTIVITY.id}`,
        },
        ttlSeconds: 5 * 60 + 15 * 60,
      },
    ])
    // Friday's reminder is next.
    expect(await nextReminderAt()).toBe(new Date('2026-11-27T04:10:00.000Z').getTime())
    const [device] = await db().select().from(pushSubscriptions)
    expect(device.lastSuccessAt).toBe(utc('04:10').toISOString())
  })

  it('never sends the same reminder twice, even when runs overlap', async () => {
    const push = fakePush()

    await Promise.all([
      runReminders(db(), utc('04:10'), push.send),
      runReminders(db(), utc('04:10'), push.send),
    ])
    await runReminders(db(), utc('04:11'), push.send)

    expect(push.sent).toHaveLength(1)
  })

  it('skips a reminder missed by more than 5 minutes, but moves on', async () => {
    const push = fakePush()

    const result = await runReminders(db(), utc('04:16'), push.send)

    expect(push.sent).toEqual([])
    expect(result.skipped.late).toBe(1)
    expect(await nextReminderAt()).toBe(new Date('2026-11-27T04:10:00.000Z').getTime())
  })

  it('skips an activity already ticked off that day', async () => {
    await sync([
      {
        type: 'setCompletion',
        routineId: ROUTINE.id,
        activityId: ACTIVITY.id,
        date: '2026-11-26',
        done: true,
        completedAt: '2026-11-26T04:00:00.000Z',
      },
    ])
    const push = fakePush()

    const result = await runReminders(db(), utc('04:10'), push.send)

    expect(push.sent).toEqual([])
    expect(result.skipped.done).toBe(1)
  })

  it('forgets devices the push service says are gone', async () => {
    const push = fakePush(410)

    const result = await runReminders(db(), utc('04:10'), push.send)

    expect(result.removedSubscriptions).toBe(1)
    expect(await db().select().from(pushSubscriptions)).toHaveLength(0)
  })

  it('keeps a device after a temporary push failure', async () => {
    const push = fakePush(500)
    const original = console.error
    console.error = () => {}
    try {
      await runReminders(db(), utc('04:10'), push.send)
    } finally {
      console.error = original
    }
    expect(await db().select().from(pushSubscriptions)).toHaveLength(1)
  })

  it(`sends at most ${MAX_SENDS_PER_RUN} pushes a run and leaves the rest for the next run`, async () => {
    // 45 devices: the reminder does not fit this run's budget, so nothing is claimed.
    for (let i = 2; i <= 45; i++) await addDevice(`https://push.example/device-${i}`)
    const push = fakePush()

    await runReminders(db(), utc('04:10'), push.send)

    expect(push.sent).toHaveLength(0)
    expect(await nextReminderAt()).toBe(utc('04:10').getTime())
  })
})

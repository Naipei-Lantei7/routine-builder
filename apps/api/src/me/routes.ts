import { createDb, users } from '@routine-builder/db'
import { isValidTimeZone } from '@routine-builder/domain'
import { eq } from 'drizzle-orm'
import { Hono } from 'hono'
import { z } from 'zod'
import { requireUser } from '../auth/requireUser'
import type { AppEnv } from '../env'
import { recomputeReminders } from '../reminders/recompute'

const updateBody = z.object({
  timeZone: z.string().refine(isValidTimeZone, { message: 'Unknown time zone.' }),
})

// The signed-in user's settings. For now, the time zone reminders are computed in.
export function meRoutes(now: () => Date) {
  const app = new Hono<AppEnv>()
  app.use(requireUser(now))

  app.patch('/', async (c) => {
    const body = updateBody.safeParse(await c.req.json().catch(() => null))
    if (!body.success) {
      return c.json(
        { error: 'invalid_request', message: body.error.issues[0]?.message, field: 'timeZone' },
        400,
      )
    }
    const user = c.var.user
    const db = createDb(c.env.DB)
    if (body.data.timeZone !== user.timeZone) {
      await db.update(users).set({ timeZone: body.data.timeZone }).where(eq(users.id, user.id))
      await recomputeReminders(db, { id: user.id, timeZone: body.data.timeZone }, now())
    }
    return c.json({ user: { ...user, timeZone: body.data.timeZone } })
  })

  return app
}

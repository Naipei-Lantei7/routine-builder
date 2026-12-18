import { createDb, pushSubscriptions } from '@routine-builder/db'
import { and, eq } from 'drizzle-orm'
import { Hono } from 'hono'
import { z } from 'zod'
import { requireUser } from '../auth/requireUser'
import type { AppEnv } from '../env'

const base64Url = z
  .string()
  .regex(/^[A-Za-z0-9_-]+={0,2}$/)
  .max(256)

// A browser's push subscription (PushSubscription.toJSON()).
const subscriptionBody = z.object({
  endpoint: z.url({ protocol: /^https$/ }).max(2048),
  keys: z.object({ p256dh: base64Url, auth: base64Url }),
})

const endpointBody = z.object({ endpoint: z.string().max(2048) })

export function pushRoutes(now: () => Date) {
  const app = new Hono<AppEnv>()

  // The VAPID public key browsers need to subscribe. Public by design.
  app.get('/public-key', (c) => c.json({ publicKey: c.env.VAPID_PUBLIC_KEY ?? null }))

  app.use('/subscription', requireUser(now))

  // Saves this device's subscription for the signed-in user. A device that signs in
  // to another account moves its subscription to that account.
  app.put('/subscription', async (c) => {
    const body = subscriptionBody.safeParse(await c.req.json().catch(() => null))
    if (!body.success) {
      return c.json({ error: 'invalid_request', message: 'Invalid push subscription.' }, 400)
    }
    const { endpoint, keys } = body.data
    await createDb(c.env.DB)
      .insert(pushSubscriptions)
      .values({
        id: crypto.randomUUID(),
        userId: c.var.user.id,
        endpoint,
        p256dh: keys.p256dh,
        auth: keys.auth,
      })
      .onConflictDoUpdate({
        target: pushSubscriptions.endpoint,
        set: { userId: c.var.user.id, p256dh: keys.p256dh, auth: keys.auth },
      })
    return c.json({ subscribed: true })
  })

  app.delete('/subscription', async (c) => {
    const body = endpointBody.safeParse(await c.req.json().catch(() => null))
    if (!body.success)
      return c.json({ error: 'invalid_request', message: 'Missing endpoint.' }, 400)
    await createDb(c.env.DB)
      .delete(pushSubscriptions)
      .where(
        and(
          eq(pushSubscriptions.endpoint, body.data.endpoint),
          eq(pushSubscriptions.userId, c.var.user.id),
        ),
      )
    return c.json({ subscribed: false })
  })

  return app
}

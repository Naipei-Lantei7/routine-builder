import { sendNotification } from 'web-push-neo'
import type { Env } from '../env'
import type { SendPush } from '../reminders/scheduler'

const DEFAULT_SUBJECT = 'https://routine-builder.naipei.workers.dev'

// Sends an encrypted (aes128gcm, RFC 8291), VAPID-signed Web Push message. The push
// service (Google, Apple or Mozilla) delivers it to the device, which wakes our
// service worker. Resolves with the push service's status, including failures.
export function pushSender(env: Env): SendPush | null {
  if (!env.VAPID_PRIVATE_KEY || !env.VAPID_PUBLIC_KEY) return null
  const vapidDetails = {
    subject: env.VAPID_SUBJECT ?? DEFAULT_SUBJECT,
    publicKey: env.VAPID_PUBLIC_KEY,
    privateKey: env.VAPID_PRIVATE_KEY,
  }
  return async (target, payload, { ttlSeconds }) => {
    try {
      const result = await sendNotification(target, JSON.stringify(payload), {
        vapidDetails,
        TTL: ttlSeconds,
        urgency: 'high',
      })
      return { status: result.statusCode }
    } catch (error) {
      // The library rejects on non-2xx responses with the status attached.
      const status = (error as { statusCode?: unknown }).statusCode
      if (typeof status === 'number') return { status }
      throw error
    }
  }
}

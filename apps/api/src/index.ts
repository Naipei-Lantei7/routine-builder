import { createDb } from '@routine-builder/db'
import { createApp } from './app'
import type { Env } from './env'
import { pushSender } from './push/send'
import { cleanUp, runReminders } from './reminders/scheduler'

const app = createApp()

export default {
  fetch: (request, env, ctx) => app.fetch(request, env, ctx),

  // Cron Trigger, every minute (wrangler.jsonc): send due reminders.
  async scheduled(controller, env) {
    const now = new Date(controller.scheduledTime)
    const db = createDb(env.DB)
    const send = pushSender(env)
    if (!send) {
      console.warn('VAPID_PRIVATE_KEY is not set; push reminders are off.')
    } else {
      const result = await runReminders(db, now, send)
      if (result.sent > 0 || result.removedSubscriptions > 0) console.log('Reminders', result)
    }
    if (now.getUTCMinutes() === 0) await cleanUp(db, now)
  },
} satisfies ExportedHandler<Env>

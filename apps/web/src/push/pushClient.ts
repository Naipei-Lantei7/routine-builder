import { api } from '../api/client'

// Web Push from the browser's side (Plan 003, section 3): subscribe this device
// through the service worker and tell the API where to send reminders.

export function isPushSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    'serviceWorker' in navigator &&
    'PushManager' in window &&
    typeof Notification !== 'undefined'
  )
}

async function activeRegistration(): Promise<ServiceWorkerRegistration | null> {
  if (!isPushSupported()) return null
  const registration = await navigator.serviceWorker.getRegistration()
  return registration?.active ? registration : null
}

// Subscribes this device and registers it with the API. Safe to call repeatedly:
// an existing subscription is reused and re-sent. Returns false when push cannot
// be used here (no service worker yet, no server key, or permission not granted).
export async function subscribeToPush(): Promise<boolean> {
  if (!isPushSupported() || Notification.permission !== 'granted') return false
  const registration = await activeRegistration()
  if (!registration) return false

  const { publicKey } = await api<{ publicKey: string | null }>('/push/public-key')
  if (!publicKey) return false

  const subscription =
    (await registration.pushManager.getSubscription()) ??
    (await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: publicKey,
    }))
  await api('/push/subscription', { method: 'PUT', body: subscription.toJSON() })
  return true
}

// Stops pushes to this device: removes it on the server, then in the browser.
export async function unsubscribeFromPush(): Promise<void> {
  const registration = await activeRegistration()
  const subscription = await registration?.pushManager.getSubscription()
  if (!subscription) return
  try {
    await api('/push/subscription', { method: 'DELETE', body: { endpoint: subscription.endpoint } })
  } finally {
    await subscription.unsubscribe()
  }
}

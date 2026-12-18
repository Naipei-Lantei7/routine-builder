import type { Routine } from '@routine-builder/domain'
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderApp, seed, type ApiRoutes } from './test/utils'

const USER = { id: 'u1', email: 'me@example.com', timeZone: 'Pacific/Kiritimati' }
const PUBLIC_KEY = 'BPublicKeyFromServer'
const SUBSCRIPTION = {
  endpoint: 'https://fcm.googleapis.com/fcm/send/device-1',
  keys: { p256dh: 'BKey', auth: 'secret' },
}

// Thu 26 Nov 2026. Stretch at 07:15 with a 5-minute reminder.
const at = (hours: number, minutes: number) => new Date(2026, 10, 26, hours, minutes)
const morning: Routine = {
  id: '0b6e3c8d-2f4a-4c1b-8e9d-7a5f3b2c1d00',
  name: 'Morning',
  days: [1, 2, 3, 4, 5],
  enabled: true,
  createdAt: '2026-11-01T00:00:00.000Z',
  updatedAt: '2026-11-01T00:00:00.000Z',
  activities: [
    {
      id: '22222222-2222-4222-8222-222222222222',
      title: 'Stretch',
      time: '07:15',
      reminderMinutesBefore: 5,
    },
  ],
}

// A browser with an active service worker and a PushManager.
function stubBrowser(permission: NotificationPermission) {
  const unsubscribe = vi.fn(async () => true)
  let current: unknown = null
  const pushManager = {
    getSubscription: vi.fn(async () => current),
    subscribe: vi.fn(async () => {
      current = { ...SUBSCRIPTION, toJSON: () => SUBSCRIPTION, unsubscribe }
      return current
    }),
  }
  const registration = { active: {}, pushManager, showNotification: vi.fn(async () => {}) }
  vi.stubGlobal('navigator', {
    ...navigator,
    serviceWorker: Object.assign(new EventTarget(), {
      getRegistration: vi.fn(async () => registration),
    }),
  })
  vi.stubGlobal('PushManager', function PushManager() {})
  const NotificationStub = Object.assign(vi.fn(), {
    permission,
    requestPermission: vi.fn(async () => {
      NotificationStub.permission = 'granted'
      return 'granted' as const
    }),
  })
  vi.stubGlobal('Notification', NotificationStub)
  return { pushManager, registration, unsubscribe, Notification: NotificationStub }
}

function server(
  extra: ApiRoutes = {},
  { signedIn = true, publicKey = PUBLIC_KEY } = {},
): ApiRoutes {
  return {
    'GET /api/auth/session': () => ({ body: { user: signedIn ? USER : null } }),
    'GET /api/sync': () => ({ body: { routines: [morning], completions: [] } }),
    'GET /api/push/public-key': () => ({ body: { publicKey } }),
    'PUT /api/push/subscription': () => ({ body: { subscribed: true } }),
    'DELETE /api/push/subscription': () => ({ body: { subscribed: false } }),
    'PATCH /api/me': ({ body }) => ({ body: { user: { ...USER, ...(body as object) } } }),
    'POST /api/auth/sign-out': () => ({ body: { signedOut: true } }),
    ...extra,
  }
}

beforeEach(() => {
  localStorage.clear()
  localStorage.setItem('routine-builder:last-user', USER.id)
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(at(7, 0))
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('push reminders', () => {
  it('subscribes this device when signed in with notifications allowed', async () => {
    seed(morning)
    const browser = stubBrowser('granted')

    const { api } = await renderApp('/', server())

    expect(
      await screen.findByText('Reminders are on, even when the app is closed.'),
    ).toBeInTheDocument()
    expect(browser.pushManager.subscribe).toHaveBeenCalledWith({
      userVisibleOnly: true,
      applicationServerKey: PUBLIC_KEY,
    })
    expect(api.calls).toContainEqual({
      method: 'PUT',
      path: '/api/push/subscription',
      body: SUBSCRIPTION,
    })
  })

  it('leaves reminders to the server, so the tab does not show them twice', async () => {
    seed(morning)
    const browser = stubBrowser('granted')
    await renderApp('/', server())
    await screen.findByText('Reminders are on, even when the app is closed.')

    vi.setSystemTime(at(7, 10))
    await act(async () => {
      fireEvent.focus(window)
    })

    expect(browser.registration.showNotification).not.toHaveBeenCalled()
    expect(browser.Notification).not.toHaveBeenCalled()
    expect(screen.queryByText('Stretch in 5 min')).not.toBeInTheDocument()
  })

  it('subscribes right after the user turns reminders on', async () => {
    seed(morning)
    const browser = stubBrowser('default')
    const { user } = await renderApp('/', server())

    await user.click(await screen.findByRole('button', { name: 'Turn on reminders' }))

    expect(browser.Notification.requestPermission).toHaveBeenCalled()
    expect(
      await screen.findByText('Reminders are on, even when the app is closed.'),
    ).toBeInTheDocument()
    expect(browser.pushManager.subscribe).toHaveBeenCalled()
  })

  it('keeps in-tab reminders when signed out, and suggests signing in', async () => {
    seed(morning)
    const browser = stubBrowser('granted')

    await renderApp('/', server({}, { signedIn: false }))

    expect(await screen.findByText(/They work while this tab is open\./)).toBeInTheDocument()
    expect(screen.getByText(/to get them when the app is closed\./)).toBeInTheDocument()
    // The header's link plus the hint's.
    expect(screen.getAllByRole('link', { name: 'Sign in' })).toHaveLength(2)
    expect(browser.pushManager.subscribe).not.toHaveBeenCalled()
  })

  it('falls back to in-tab reminders when the server has no push key', async () => {
    seed(morning)
    const browser = stubBrowser('granted')

    await renderApp('/', server({}, { publicKey: null as unknown as string }))

    expect(await screen.findByText(/They work while this tab is open\./)).toBeInTheDocument()
    expect(browser.pushManager.subscribe).not.toHaveBeenCalled()
  })

  it('unsubscribes this device on sign-out', async () => {
    seed(morning)
    const browser = stubBrowser('granted')
    const { user, api } = await renderApp('/', server())
    await screen.findByText('Reminders are on, even when the app is closed.')

    await user.click(screen.getByRole('button', { name: 'Account: me@example.com' }))
    await act(async () => {
      await user.click(within(screen.getByRole('menu')).getByRole('menuitem', { name: 'Sign out' }))
    })

    await waitFor(() => expect(browser.unsubscribe).toHaveBeenCalled())
    expect(api.calls).toContainEqual({
      method: 'DELETE',
      path: '/api/push/subscription',
      body: { endpoint: SUBSCRIPTION.endpoint },
    })
  })

  it('updates the account’s time zone to the device’s', async () => {
    stubBrowser('default')
    const { api } = await renderApp('/', server())

    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone
    await waitFor(() =>
      expect(api.calls).toContainEqual({
        method: 'PATCH',
        path: '/api/me',
        body: { timeZone: zone },
      }),
    )
  })
})

import { Button } from '@routine-builder/ui/components/button'
import { Link } from '@tanstack/react-router'
import { BellOff, BellRing } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { isIos, isStandalone } from '../../pwa/install'
import { useAuth } from '../../auth/authContext'
import { useReminders } from '../../notifications/remindersContext'

// Explains the reminder state and asks for notification permission, but only
// when the user clicks: never on page load.
export function ReminderControls() {
  const { permission, pushActive, enable } = useReminders()
  const signedIn = useAuth().user !== null
  const [iosBrowser] = useState(() => isIos() && !isStandalone())

  // Safari on iPhone only allows notifications for apps added to the Home Screen.
  if (iosBrowser) {
    return (
      <Note icon={<BellOff className="size-4" aria-hidden="true" />}>
        On iPhone, reminders work once Routine Builder is on your Home Screen. Until then, they
        appear on this page while it is open.
      </Note>
    )
  }

  if (permission === 'granted') {
    if (pushActive) {
      return (
        <Note icon={<BellRing className="size-4" aria-hidden="true" />}>
          Reminders are on, even when the app is closed.
        </Note>
      )
    }
    return (
      <Note icon={<BellRing className="size-4" aria-hidden="true" />}>
        Reminders are on. They work while this tab is open.
        {!signedIn && <SignInHint />}
      </Note>
    )
  }

  if (permission === 'default') {
    return (
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <Button variant="outline" size="sm" onClick={() => void enable()}>
          <BellRing aria-hidden="true" />
          Turn on reminders
        </Button>
        <span className="text-sm text-muted-foreground">
          {signedIn
            ? 'Reminders arrive even when the app is closed.'
            : 'Reminders work while this tab is open.'}
        </span>
      </div>
    )
  }

  if (permission === 'denied') {
    return (
      <Note icon={<BellOff className="size-4" aria-hidden="true" />}>
        Notifications are blocked for this site. To get them, allow notifications in your browser’s
        site settings. Until then, reminders appear on this page while it is open.
      </Note>
    )
  }

  return (
    <Note icon={<BellOff className="size-4" aria-hidden="true" />}>
      This browser can’t show notifications. Reminders appear on this page while it is open.
    </Note>
  )
}

function Note({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return (
    <p className="flex items-start gap-2 text-sm text-muted-foreground">
      <span className="mt-0.5 shrink-0">{icon}</span>
      <span>{children}</span>
    </p>
  )
}

function SignInHint() {
  return (
    <>
      {' '}
      <Link to="/sign-in" className="underline underline-offset-4">
        Sign in
      </Link>{' '}
      to get them when the app is closed.
    </>
  )
}

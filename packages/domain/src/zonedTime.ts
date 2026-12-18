import type { DateKey, Routine, TimeOfDay, Weekday } from './schema'

// Time-zone-aware versions of the helpers in time.ts. The browser works in its own
// local time; the server must compute times in each user's IANA time zone
// (e.g. "Africa/Nairobi"), whatever zone the server itself runs in. Built on
// Intl, so no time zone database needs to be shipped.

const formatters = new Map<string, Intl.DateTimeFormat>()

function formatter(timeZone: string): Intl.DateTimeFormat {
  let f = formatters.get(timeZone)
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      weekday: 'short',
    })
    formatters.set(timeZone, f)
  }
  return f
}

interface ZonedParts {
  year: number
  month: number
  day: number
  hour: number
  minute: number
  second: number
  weekday: Weekday
}

const WEEKDAYS: Record<string, Weekday> = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 }

// The wall-clock reading in `timeZone` at `instant`.
export function zonedParts(instant: Date, timeZone: string): ZonedParts {
  const parts = Object.fromEntries(
    formatter(timeZone)
      .formatToParts(instant)
      .map((part) => [part.type, part.value]),
  )
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    hour: Number(parts.hour),
    minute: Number(parts.minute),
    second: Number(parts.second),
    weekday: WEEKDAYS[parts.weekday],
  }
}

// How far `timeZone` is ahead of UTC at `instant`, in milliseconds.
function offsetAt(instant: number, timeZone: string): number {
  const p = zonedParts(new Date(instant), timeZone)
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second)
  return asUtc - (instant - (instant % 1000))
}

// The local date in `timeZone` at `instant`, as "YYYY-MM-DD".
export function zonedDateKey(instant: Date, timeZone: string): DateKey {
  const p = zonedParts(instant, timeZone)
  return `${String(p.year).padStart(4, '0')}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`
}

// The instant when the wall clock in `timeZone` shows `time` on `date`.
// On the day clocks go forward, a time that does not exist (02:30 when 02:00 jumps
// to 03:00) is taken as the same distance after the jump (03:30), matching what
// the browser does for local dates.
export function zonedInstant(date: DateKey, time: TimeOfDay, timeZone: string): Date {
  const [y, m, d] = date.split('-').map(Number)
  const [hours, minutes] = time.split(':').map(Number)
  const asUtc = Date.UTC(y, m - 1, d, hours, minutes)

  // Guess with the offset at that moment, then correct once if the offset there
  // is different (the guess landed on the other side of a daylight-saving change).
  const first = asUtc - offsetAt(asUtc, timeZone)
  const second = asUtc - offsetAt(first, timeZone)
  if (first === second) return new Date(first)
  // Two answers means a skipped hour: use the earlier offset, so the time moves
  // forward past the gap.
  return new Date(Math.max(first, second))
}

export function isValidTimeZone(timeZone: string): boolean {
  try {
    formatter(timeZone)
    return true
  } catch {
    return false
  }
}

function addDaysToKey(key: DateKey, days: number): DateKey {
  const [y, m, d] = key.split('-').map(Number)
  const date = new Date(Date.UTC(y, m - 1, d + days))
  return date.toISOString().slice(0, 10)
}

function weekdayOfKey(key: DateKey): Weekday {
  const [y, m, d] = key.split('-').map(Number)
  const day = new Date(Date.UTC(y, m - 1, d)).getUTCDay()
  return (day === 0 ? 7 : day) as Weekday
}

export interface NextReminder {
  // When the reminder fires.
  at: Date
  // The local date of the activity it is for.
  date: DateKey
}

// The first reminder for an activity strictly after `after`, in the user's time
// zone, or null when there is none (no reminder, routine off, or no days).
export function nextReminder(
  routine: Pick<Routine, 'days' | 'enabled'>,
  activity: { time: TimeOfDay; reminderMinutesBefore: number | null },
  timeZone: string,
  after: Date,
): NextReminder | null {
  if (!routine.enabled || activity.reminderMinutesBefore === null || routine.days.length === 0) {
    return null
  }
  const lead = activity.reminderMinutesBefore * 60_000
  // Start a day early: a reminder for just after midnight fires the evening before.
  const today = zonedDateKey(after, timeZone)
  for (let offset = -1; offset <= 8; offset++) {
    const date = addDaysToKey(today, offset)
    if (!routine.days.includes(weekdayOfKey(date))) continue
    const at = new Date(zonedInstant(date, activity.time, timeZone).getTime() - lead)
    if (at.getTime() > after.getTime()) return { at, date }
  }
  return null
}

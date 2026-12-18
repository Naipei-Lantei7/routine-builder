import { describe, expect, it } from 'vitest'
import { isValidTimeZone, nextReminder, zonedDateKey, zonedInstant } from './zonedTime'

// These use explicit zones, so they do not depend on the test runner's own zone
// (pinned to America/New_York in vitest.config.ts); Nairobi deliberately differs.
const NAIROBI = 'Africa/Nairobi' // UTC+3, no daylight saving
const NEW_YORK = 'America/New_York'
const iso = (date: Date) => date.toISOString()

describe('zonedInstant', () => {
  it('converts a wall-clock time in a zone to the right instant', () => {
    expect(iso(zonedInstant('2026-11-26', '07:15', NAIROBI))).toBe('2026-11-26T04:15:00.000Z')
    expect(iso(zonedInstant('2026-11-26', '07:15', 'UTC'))).toBe('2026-11-26T07:15:00.000Z')
    expect(iso(zonedInstant('2026-11-26', '07:15', NEW_YORK))).toBe('2026-11-26T12:15:00.000Z')
  })

  it('handles times that cross midnight in UTC', () => {
    expect(iso(zonedInstant('2026-11-26', '01:00', NAIROBI))).toBe('2026-11-25T22:00:00.000Z')
  })

  it('uses daylight-saving offsets on either side of the change', () => {
    expect(iso(zonedInstant('2026-03-07', '07:00', NEW_YORK))).toBe('2026-03-07T12:00:00.000Z') // EST
    expect(iso(zonedInstant('2026-03-08', '07:00', NEW_YORK))).toBe('2026-03-08T11:00:00.000Z') // EDT
  })

  it('moves a skipped time forward past the gap when clocks go forward', () => {
    // 8 Mar 2026: 02:00 jumps to 03:00, so 02:30 does not exist; it becomes 03:30 EDT.
    expect(iso(zonedInstant('2026-03-08', '02:30', NEW_YORK))).toBe('2026-03-08T07:30:00.000Z')
  })

  it('takes the first of a repeated time when clocks go back', () => {
    // 1 Nov 2026: 01:30 happens twice; the first is EDT (UTC-4).
    expect(iso(zonedInstant('2026-11-01', '01:30', NEW_YORK))).toBe('2026-11-01T05:30:00.000Z')
  })
})

describe('zonedDateKey', () => {
  it('gives the local date in the zone, not in UTC', () => {
    const lateUtc = new Date('2026-11-26T22:30:00.000Z')
    expect(zonedDateKey(lateUtc, NAIROBI)).toBe('2026-11-27')
    expect(zonedDateKey(lateUtc, NEW_YORK)).toBe('2026-11-26')
  })
})

describe('isValidTimeZone', () => {
  it('accepts IANA names and rejects others', () => {
    expect(isValidTimeZone(NAIROBI)).toBe(true)
    expect(isValidTimeZone('Mars/Base')).toBe(false)
  })
})

describe('nextReminder', () => {
  const weekdays = { days: [1, 2, 3, 4, 5] as (1 | 2 | 3 | 4 | 5 | 6 | 7)[], enabled: true }
  const stretch = { time: '07:15', reminderMinutesBefore: 5 }

  it('returns today’s reminder when it is still ahead', () => {
    // Thu 26 Nov, 06:00 in Nairobi (03:00 UTC). Reminder 07:10 local = 04:10 UTC.
    const next = nextReminder(weekdays, stretch, NAIROBI, new Date('2026-11-26T03:00:00.000Z'))
    expect(next && iso(next.at)).toBe('2026-11-26T04:10:00.000Z')
    expect(next?.date).toBe('2026-11-26')
  })

  it('moves to the next day the routine runs once today’s has passed', () => {
    // Fri 27 Nov after the reminder: next is Monday 30 Nov (weekdays only).
    const next = nextReminder(weekdays, stretch, NAIROBI, new Date('2026-11-27T04:10:00.000Z'))
    expect(next?.date).toBe('2026-11-30')
    expect(next && iso(next.at)).toBe('2026-11-30T04:10:00.000Z')
  })

  it('finds a reminder that falls on the evening before', () => {
    // Activity at 00:05 on weekdays, reminder 10 min before → 23:55 the night before.
    const next = nextReminder(
      weekdays,
      { time: '00:05', reminderMinutesBefore: 10 },
      NAIROBI,
      new Date('2026-11-26T19:00:00.000Z'), // Thu 22:00 local
    )
    expect(next?.date).toBe('2026-11-27')
    expect(next && iso(next.at)).toBe('2026-11-26T20:55:00.000Z') // Thu 23:55 local
  })

  it('has none when there is no reminder, the routine is off, or it has no days', () => {
    const after = new Date('2026-11-26T03:00:00.000Z')
    expect(
      nextReminder(weekdays, { ...stretch, reminderMinutesBefore: null }, NAIROBI, after),
    ).toBeNull()
    expect(nextReminder({ ...weekdays, enabled: false }, stretch, NAIROBI, after)).toBeNull()
    expect(nextReminder({ ...weekdays, days: [] }, stretch, NAIROBI, after)).toBeNull()
  })

  it('is strictly after the given instant, so a sent reminder moves on', () => {
    const at = new Date('2026-11-26T04:10:00.000Z')
    const next = nextReminder(weekdays, stretch, NAIROBI, at)
    expect(next?.date).toBe('2026-11-27')
  })

  it('follows daylight saving in the user’s zone', () => {
    // Sun 8 Mar 2026 in New York, every-day routine: 07:15 EDT reminder at 07:10.
    const everyDay = { days: [1, 2, 3, 4, 5, 6, 7] as (1 | 2 | 3 | 4 | 5 | 6 | 7)[], enabled: true }
    const next = nextReminder(everyDay, stretch, NEW_YORK, new Date('2026-03-08T05:00:00.000Z'))
    expect(next && iso(next.at)).toBe('2026-03-08T11:10:00.000Z')
  })
})

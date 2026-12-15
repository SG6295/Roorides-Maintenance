import { describe, it, expect } from 'vitest'
import { activityTimeError, istNow, timeFromRow } from '../activityTime'

// 15 Dec 2026, 14:30 in India (09:00 UTC); still 14 Dec in UTC before 18:30 UTC the day before.
const NOW = new Date('2026-12-15T09:00:00Z')

describe('istNow', () => {
    it('is the Indian day and time, whatever the browser zone', () => {
        expect(istNow(NOW)).toEqual({ day: '2026-12-15', time: '14:30' })
        // 19:00 UTC on 14 Dec is already 00:30 on 15 Dec in India.
        expect(istNow(new Date('2026-12-14T19:00:00Z'))).toEqual({ day: '2026-12-15', time: '00:30' })
    })
})

describe('activityTimeError', () => {
    it('requires a time in hours and minutes', () => {
        expect(activityTimeError('2026-12-14', '', NOW)).toBe('Required')
        expect(activityTimeError('2026-12-14', '25:00', NOW)).toBe('Required')
        expect(activityTimeError('2026-12-14', '10:30', NOW)).toBeNull()
    })

    it('refuses a date and time later than now in India', () => {
        expect(activityTimeError('2026-12-15', '14:30', NOW)).toBeNull()
        expect(activityTimeError('2026-12-15', '14:31', NOW)).toBe('Cannot be in the future')
        expect(activityTimeError('2026-12-16', '00:00', NOW)).toBe('Cannot be in the future')
        // Early on 15 Dec in India it is still 14 Dec in UTC: 00:10 today is not the future.
        expect(activityTimeError('2026-12-15', '00:10', new Date('2026-12-14T19:00:00Z'))).toBeNull()
    })

    it('leaves a missing date to the date box', () => {
        expect(activityTimeError('', '10:30', NOW)).toBeNull()
    })
})

describe('timeFromRow', () => {
    it('shows a saved time as hours and minutes', () => {
        expect(timeFromRow('10:30:00')).toBe('10:30')
        expect(timeFromRow(null)).toBe('')
    })
})

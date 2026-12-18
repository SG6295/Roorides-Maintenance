import { describe, it, expect } from 'vitest'
import { staleMessage } from '../batchFreshness'

// 18 Dec 2026, 16:30 in India.
const NOW = new Date('2026-12-18T11:00:00Z')
const BASE = '2026-12-18T09:00:00.123456+00:00'
const fresh = over => ({ updated_at: BASE, saved_by: 'u2', saved_by_name: 'Ravi', status: 'Active', finance_payment_status: 'New', ...over })
const msg = over => staleMessage({ label: 'MVI-21', base: BASE, fresh: fresh(over), me: 'u1', now: NOW })

describe('staleMessage', () => {
    it('is null while nothing has changed', () => {
        expect(msg({})).toBeNull()
        expect(staleMessage({ label: 'MVI-21', base: BASE, fresh: null, me: 'u1' })).toBeNull()
    })

    it('names whoever saved since', () => {
        expect(msg({ updated_at: '2026-12-18T10:40:00+00:00' })).toBe(
            "Ravi saved MVI-21 at 4:10 pm, after you opened it here. Refresh the page to see the saved invoice, then make your changes again. What you changed here can't be saved.")
    })

    it('says "You … in another tab" for your own save elsewhere', () => {
        expect(msg({ updated_at: '2026-12-18T10:40:00+00:00', saved_by: 'u1' })).toMatch(/^You saved MVI-21 at 4:10 pm in another tab, after you opened it here\./)
    })

    it('still says so when nobody is recorded, and gives the day when not today', () => {
        expect(msg({ updated_at: '2026-12-17T10:40:00+00:00', saved_by: null, saved_by_name: null })).toMatch(/^MVI-21 was saved again on 17 Dec at 4:10 pm, after you opened it here\./)
    })

    it('finance accepting or a cancel take priority', () => {
        expect(msg({ finance_payment_status: 'Accepted', accepted_at: '2026-12-18T10:40:00+00:00' })).toBe(
            'Finance accepted MVI-21 at 4:10 pm, so it can no longer be edited. Refresh the page to see it.')
        expect(msg({ status: 'Cancelled', cancelled_at: '2026-12-18T10:40:00+00:00', updated_at: 'x' })).toBe(
            'MVI-21 was cancelled at 4:10 pm, after you opened it here, so it can no longer be edited. Refresh the page to see it.')
    })
})

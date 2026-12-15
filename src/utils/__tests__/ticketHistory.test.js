import { describe, it, expect } from 'vitest'
import { isRatingEntry, ratingEntry } from '../ticketHistory'

const issue = { issue_number: 'T-5277-01', description: 'Greasing (MVI-8)' }
const entry = (changed, before, after, extra = {}) => ({
    table_name: 'issues',
    action: 'UPDATE',
    changed_fields: changed,
    old_data: { ...issue, ...before, ...(extra.old ?? {}) },
    new_data: { ...issue, ...after },
})

describe('ratingEntry', () => {
    it('reads a first rating as "Rated by", with the full comment', () => {
        const long = 'Grease nipples on the front axle were missed again, please redo'
        expect(ratingEntry(entry(['rating', 'rating_remarks', 'rated_at'],
            { rating: null, rating_remarks: null }, { rating: 'Bad', rating_remarks: long })))
            .toEqual({ label: 'Rated by', line: `T-5277-01: Bad — "${long}"`, kind: 'rated' })
    })
    it('leaves the comment out when there is none', () => {
        expect(ratingEntry(entry(['rating'], { rating: null }, { rating: 'Good' })).line).toBe('T-5277-01: Good')
    })
    it('reads a changed rating or comment as "Rating changed by"', () => {
        expect(ratingEntry(entry(['rating', 'rating_remarks'],
            { rating: 'Bad', rating_remarks: 'x' }, { rating: 'Good', rating_remarks: 'Fixed now' })))
            .toEqual({ label: 'Rating changed by', line: 'T-5277-01: Good — "Fixed now"', kind: 'changed' })
        expect(ratingEntry(entry(['rating_remarks'],
            { rating: 'Ok', rating_remarks: 'a' }, { rating: 'Ok', rating_remarks: 'b' })).label)
            .toBe('Rating changed by')
    })
    it('reads a removal as "Rating removed by", old entries without the marker too', () => {
        const removed = entry(['rating'], { rating: 'Good' }, { rating: null })
        expect(ratingEntry(removed)).toEqual({ label: 'Rating removed by', line: 'T-5277-01: Good removed', kind: 'removed' })
        expect(ratingEntry({ ...removed, old_data: { ...removed.old_data, _actionType: 'rating_removed' } }).label)
            .toBe('Rating removed by')
    })
})

describe('isRatingEntry', () => {
    it('is only a change of the rating columns on an issue', () => {
        expect(isRatingEntry(entry(['rating'], { rating: null }, { rating: 'Good' }))).toBe(true)
        expect(isRatingEntry(entry(['status'], {}, {}))).toBe(false)
        expect(isRatingEntry(entry(['rating', 'status'], { rating: null }, { rating: 'Good' }))).toBe(false)
        expect(isRatingEntry(entry(['rated_at'], {}, {}))).toBe(false)
        expect(isRatingEntry({ ...entry(['rating'], {}, {}), table_name: 'tickets' })).toBe(false)
        expect(isRatingEntry({ ...entry(['rating'], {}, {}), action: 'INSERT' })).toBe(false)
    })
})

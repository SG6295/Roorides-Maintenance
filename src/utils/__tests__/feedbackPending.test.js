import { describe, it, expect } from 'vitest'
import {
    plainNumber, partLine, technicianLine, workDone, issuesLeftText, recentCountText,
    olderQuestion, emptyText, headerCountText, deckPosition, swipeDirection, istDay, cardSourceText } from '../feedbackPending'

describe('partLine', () => {
    it('shows a count of pieces as × n with the part code', () => {
        expect(partLine({ part_code: 231, name: 'Retreading Tyre 750', quantity: 2.0, unit: 'pcs' }))
            .toBe('PRT-231 · Retreading Tyre 750 × 2')
        expect(partLine({ part_code: 9, name: 'Bolt', quantity: '4.00', unit: "No's" })).toBe('PRT-9 · Bolt × 4')
    })

    it('shows other units in words', () => {
        expect(partLine({ part_code: 88, name: 'Engine oil', quantity: 1.5, unit: 'litre' }))
            .toBe('PRT-88 · Engine oil × 1.5 litre')
    })

    it('drops trailing zeros', () => {
        expect(plainNumber('2.00')).toBe('2')
        expect(plainNumber(0.25)).toBe('0.25')
    })
})

describe('technicianLine', () => {
    it('names the trade', () => {
        expect(technicianLine({ name: 'Likith S V', trade: 'mechanic' })).toBe('Likith S V (Mechanic)')
        expect(technicianLine({ name: 'Dawalmallik', trade: 'electrician' })).toBe('Dawalmallik (Electrician)')
    })
})

describe('workDone', () => {
    it('lists everyone recorded on in-house work, and the spares', () => {
        const w = workDone({
            work_type: 'InHouse',
            technicians: [{ name: 'Aslam Ali', trade: 'mechanic' }, { name: 'Dawalmallik', trade: 'electrician' }],
            parts: [{ part_code: 1, name: 'Brake pad', quantity: 4, unit: 'pcs' }],
        })
        expect(w).toMatchObject({
            heading: 'Work done · In-house',
            whoLabel: 'Worked on by',
            who: 'Aslam Ali (Mechanic), Dawalmallik (Electrician)',
            partsLabel: 'Spares used',
            parts: 'PRT-1 · Brake pad × 4',
        })
    })

    it('says plainly when nobody or nothing was recorded', () => {
        const w = workDone({ work_type: 'InHouse', technicians: [], parts: [] })
        expect(w.who).toBe('Mechanic not recorded')
        expect(w.parts).toBe('No spares used')
        expect(w.whoMissing && w.partsMissing).toBe(true)
    })

    it('shows the supplier and parts billed on outsourced work', () => {
        const w = workDone({
            work_type: 'Outsource',
            supplier: { supplier_number: 12, name: 'Sri Ganesh Motors' },
            parts: [{ part_code: 5, name: 'Injector nozzle', quantity: 1, unit: 'pcs' }],
            technicians: [{ name: 'Ignored', trade: 'mechanic' }],
        })
        expect(w).toMatchObject({
            heading: 'Work done · Outsourced',
            whoLabel: 'Supplier',
            who: 'SUP-12 · Sri Ganesh Motors',
            partsLabel: 'Parts billed',
            parts: 'PRT-5 · Injector nozzle × 1',
        })
    })

    it('says when an outsourced card has no supplier or parts', () => {
        const w = workDone({ work_type: 'Outsource', supplier: null, parts: [] })
        expect(w.who).toBe('Supplier not recorded')
        expect(w.parts).toBe('No parts billed')
    })
})

describe('wording', () => {
    it('counts issues left', () => {
        expect(issuesLeftText(2)).toBe('2 issues to rate')
        expect(issuesLeftText(1)).toBe('1 issue to rate')
        expect(issuesLeftText(0)).toBe('All issues rated')
    })

    it('counts tickets and asks about older ones', () => {
        expect(recentCountText(1)).toBe('1 ticket from the last 30 days')
        expect(recentCountText(12)).toBe('12 tickets from the last 30 days')
        expect(olderQuestion(1)).toBe('1 older ticket still needs your feedback. Would you like to see it?')
        expect(olderQuestion(238)).toBe('238 older tickets still need your feedback. Would you like to see them?')
    })

    it('adds the older count to the header once older tickets are shown', () => {
        expect(headerCountText(3, 57, false)).toBe('3 tickets from the last 30 days')
        expect(headerCountText(3, 57, true)).toBe('3 tickets from the last 30 days · 57 older')
        expect(headerCountText(3, 0, true)).toBe('3 tickets from the last 30 days')
    })

    it('names the site in the empty state when one is picked', () => {
        expect(emptyText(null)).toBe('Every resolved ticket at your sites has been rated. Thank you.')
        expect(emptyText('KUNS')).toBe('Every resolved ticket at KUNS has been rated. Thank you.')
    })
})

describe('deckPosition', () => {
    it('counts the recent cards, then pauses before older ones', () => {
        expect(deckPosition({ idx: 0, recentCount: 3, olderCount: 5, showOlder: false }))
            .toMatchObject({ total: 3, counter: '1 of 3', canPrev: false, canNext: true, pause: false })
        expect(deckPosition({ idx: 3, recentCount: 3, olderCount: 5, showOlder: false }))
            .toMatchObject({ onEnd: true, pause: true, empty: false, counter: 'End of list', canNext: false })
    })

    it('runs on into the older cards once asked, then ends empty', () => {
        expect(deckPosition({ idx: 3, recentCount: 3, olderCount: 5, showOlder: true }))
            .toMatchObject({ total: 8, counter: '4 of 8', pause: false })
        expect(deckPosition({ idx: 8, recentCount: 3, olderCount: 5, showOlder: true }))
            .toMatchObject({ empty: true, pause: false })
    })

    it('goes straight to empty when nothing is older', () => {
        expect(deckPosition({ idx: 2, recentCount: 2, olderCount: 0, showOlder: false }))
            .toMatchObject({ empty: true, pause: false })
        expect(deckPosition({ idx: 0, recentCount: 0, olderCount: 0, showOlder: false }))
            .toMatchObject({ empty: true, counter: '' })
    })

    it('keeps the place when a rated card leaves the deck', () => {
        // Card 3 of 3 rated: the deck shrinks to 2 and the pause card takes its place.
        expect(deckPosition({ idx: 2, recentCount: 2, olderCount: 1, showOlder: false }))
            .toMatchObject({ at: 2, pause: true })
        // An index past the end is clamped.
        expect(deckPosition({ idx: 9, recentCount: 2, olderCount: 0, showOlder: false }).at).toBe(2)
    })
})

describe('swipeDirection', () => {
    it('moves on a clear sideways swipe', () => {
        expect(swipeDirection(-80, 10)).toBe(1)
        expect(swipeDirection(90, -5)).toBe(-1)
    })

    it('ignores taps, short drags and scrolling', () => {
        expect(swipeDirection(5, 2)).toBe(0)
        expect(swipeDirection(-60, 0)).toBe(0)
        expect(swipeDirection(-80, 70)).toBe(0)
    })
})

describe('istDay', () => {
    const now = new Date('2026-12-12T06:00:00Z')

    it('gives the Indian day, without the year in the current year', () => {
        expect(istDay('2026-12-09T10:32:18+00:00', now)).toBe('9 Dec')
        // 20:00 UTC on 1 Dec is 01:30 on 2 Dec in India.
        expect(istDay('2026-12-01T20:00:00Z', now)).toBe('2 Dec')
    })

    it('adds the year for another year', () => {
        expect(istDay('2025-10-28T06:00:00Z', now)).toBe('28 Oct 2025')
    })

    it('shows a dash for no date', () => {
        expect(istDay(null, now)).toBe('—')
    })
})

describe('cardSourceText (MAIN-223)', () => {
    it('names the invoice and its supplier', () => {
        const card = { source_batch_number: 12, issues: [{ supplier: { name: 'AR PUNCHAR WORK', supplier_number: 3 } }] }
        expect(cardSourceText(card)).toBe('From MVI-12 · SUP-3 · AR PUNCHAR WORK')
    })
    it('says nothing for a ticket raised by hand', () => {
        expect(cardSourceText({ issues: [] })).toBeNull()
    })
})

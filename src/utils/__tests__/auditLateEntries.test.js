import { describe, it, expect } from 'vitest'
import {
    signedQty, entryKey, entryName, entryAction, happenedText, beforeStartNote, takenText,
    lineChips, initialTicks, planChange, updateLabel, summaryText, lastCheckedText,
    unreviewed, unreviewedMessage, unreviewedTitle, expectedOf, expectedNote, recordRows,
    recordSheetRows, lateEntryError, NOTE_REQUIRED_TEXT,
} from '../auditLateEntries'

const NOW = new Date('2026-12-22T11:30:00Z') // 5:00 pm IST

const spare = {
    source_id: 's1', part_id: 'p17', company: 'nvs_travels', family: 'spare', kinds: ['spare_drawn'],
    reference: 'JC-3362', vehicle_number: 'KA51AM8616', part_code: 17, part_name: '4 Pin relay',
    work_done_at: '2026-11-03T10:44:03+00:00', entered_at: '2026-12-22T05:40:00+00:00', entered_by: 'Sharan',
    quantity_now: -2, taken: false, record_before_start: false,
}
const bill = {
    source_id: 's2', part_id: 'p13', company: 'nvs_travels', family: 'purchase', kinds: ['purchase_added'],
    reference: 'PI-285', invoice_date: '2026-12-15', purchase_kind: 'purchase', part_code: 13, part_name: '32212 bearing',
    entered_at: '2026-12-22T05:41:00+00:00', entered_by: 'Sharan', quantity_now: 2, taken: false, record_before_start: false,
}
const correction = {
    source_id: 's3', part_id: 'p368', company: 'nvs_travel_solutions', family: 'purchase', kinds: ['purchase_changed'],
    reference: 'PI-283', invoice_date: '2026-12-22', part_code: 368, part_name: 'Adblue at site',
    quantity_now: -1, taken: false, record_before_start: true,
}
const moveIn = {
    source_id: 's4', part_id: 'p26', company: 'nvs_travels', family: 'transfer', kinds: ['transfer_in'],
    reference: 'Bannerghatta', moved_at: '2026-12-22T09:00:00+00:00', quantity_now: 1, taken: false,
}

describe('wording', () => {
    it('signs quantities with a real minus sign', () => {
        expect(signedQty(2)).toBe('+2')
        expect(signedQty(-2)).toBe('−2')
        expect(signedQty(-1.5)).toBe('−1.5')
        expect(signedQty(0)).toBe('0')
    })

    it('names each kind of entry', () => {
        expect(entryName(spare)).toBe('Spare on JC-3362 · KA51AM8616')
        expect(entryName(bill)).toBe('Purchase PI-285')
        expect(entryName({ ...bill, purchase_kind: 'refurbishment' })).toBe('Refurbishment PI-285')
        expect(entryName(moveIn)).toBe('Moved in from Bannerghatta')
        expect(entryName({ ...moveIn, quantity_now: -1, reference: 'Mahadevpura' })).toBe('Moved out to Mahadevpura')
    })

    it('says what happened after the audit started', () => {
        expect(entryAction(bill)).toBe('line added')
        expect(entryAction(correction)).toBe('quantity corrected')
        expect(entryAction({ ...correction, kinds: ['purchase_removed'] })).toBe('line removed')
        expect(entryAction(spare)).toBe('spare added')
        expect(entryAction({ ...spare, record_before_start: true, kinds: ['spare_returned'] })).toBe('spare removed')
        expect(entryAction({ ...spare, kinds: ['spare_drawn', 'spare_returned'], quantity_now: 0 })).toBe('spare removed')
        expect(entryAction({ ...bill, kinds: ['purchase_added', 'purchase_removed'], quantity_now: 0 })).toBe('line removed')
    })

    it('says when it happened, in Indian time', () => {
        expect(happenedText(bill, NOW)).toBe('Invoice 15 Dec')
        expect(happenedText(spare, NOW)).toBe('Work done 3 Nov at 4:14 pm')
        expect(happenedText({ ...spare, work_done_at: null }, NOW)).toBe('Work not done yet')
        expect(happenedText(moveIn, NOW)).toBe('Moved 22 Dec at 2:30 pm')
    })

    it('marks corrections to records from before the start', () => {
        expect(beforeStartNote(correction)).toBe('PI-283 was entered before the audit started')
        expect(beforeStartNote({ ...spare, record_before_start: true })).toBe('The spare was added before the audit started')
        expect(beforeStartNote(bill)).toBe('')
    })

    it('says whether and when an entry was taken in, and if it changed since', () => {
        expect(takenText(bill, NOW)).toBe('')
        expect(takenText({ ...bill, taken: true, quantity_taken: 2, taken_at: '2026-12-22T11:12:00Z', taken_by: 'vijay' }, NOW))
            .toBe('Taken in 22 Dec at 4:42 pm by vijay — untick to take it out')
        expect(takenText({ ...bill, taken: true, changed: true, quantity_taken: 2, quantity_now: 3 }, NOW))
            .toBe('Changed since taken in — was +2, now +3')
        expect(takenText({ ...spare, taken: true, changed: true, quantity_taken: -2, quantity_now: 0 }, NOW))
            .toBe('Removed since taken in (was −2)')
    })

    it('labels the update button and the review box', () => {
        expect(updateLabel(1)).toBe('Update expected qty (1 entry)')
        expect(updateLabel(3)).toBe('Update expected qty (3 entries)')
        const s = summaryText([{ ...bill, taken: true }, { ...spare, taken: true, changed: true }, correction])
        expect(s).toEqual({ recorded: '3 recorded since the audit started', taken: '2 taken in', changed: '1 changed since taken in' })
        expect(lastCheckedText('2026-12-22T11:10:00Z', NOW)).toBe('last checked 4:40 pm')
        expect(lastCheckedText('2026-12-21T11:10:00Z', NOW)).toBe('last checked 21 Dec at 4:40 pm')
    })

    it('words a server refusal by its hint', () => {
        expect(lateEntryError({ hint: 'LATE_ENTRY_NOTE_REQUIRED', message: 'x' })).toBe(NOTE_REQUIRED_TEXT)
        expect(lateEntryError({ hint: 'LATE_ENTRY_CHANGED', message: "Can't complete AUD-6: …" })).toBe("Can't complete AUD-6: …")
    })
})

describe('chips on a review line', () => {
    it('shows taken in, changed since, and not taken in', () => {
        const chips = lineChips([
            { ...spare, taken: true, quantity_taken: -2 },
            { ...bill, taken: true, changed: true, quantity_taken: 2, quantity_now: 3 },
            { ...bill, source_id: 's9', reference: 'JC-4501', taken: false, quantity_now: -1 },
            { ...spare, taken: true, changed: true, quantity_taken: -2, quantity_now: 0 },
        ])
        expect(chips.map(c => [c.tone, c.text])).toEqual([
            ['taken', '−2 taken in · JC-3362'],
            ['changed', 'PI-285 changed since taken in (was +2, now +3)'],
            ['not_taken', '−1 not taken in · JC-4501'],
            ['changed', 'JC-3362 removed since taken in (was −2)'],
        ])
    })
})

describe('Update expected qty', () => {
    it('starts with only the entries taken in ticked', () => {
        expect([...initialTicks([bill, { ...spare, taken: true }])]).toEqual([entryKey(spare)])
    })

    it('takes in what is newly ticked and takes out what was unticked', () => {
        const entries = [bill, { ...spare, taken: true, quantity_taken: -2 }, correction]
        const plan = planChange(entries, new Set([entryKey(bill), entryKey(correction)]))
        expect(plan.take_in).toEqual([
            { source_id: 's2', part_id: 'p13', company: 'nvs_travels' },
            { source_id: 's3', part_id: 'p368', company: 'nvs_travel_solutions' },
        ])
        expect(plan.take_out).toEqual([{ source_id: 's1', part_id: 'p17', company: 'nvs_travels' }])
        expect(plan.count).toBe(3)
        expect(plan.needsNote).toBe(false)
    })

    it('needs a note when a job card is taken in', () => {
        expect(planChange([spare], new Set([entryKey(spare)])).needsNote).toBe(true)
    })

    it('takes a changed entry in again at its new figure while it stays ticked', () => {
        const changed = { ...bill, taken: true, changed: true, quantity_taken: 2, quantity_now: 3 }
        const plan = planChange([changed], new Set([entryKey(changed)]))
        expect(plan.take_in).toHaveLength(1)
        expect(plan.take_out).toHaveLength(0)
    })

    it('takes out an entry taken in that no longer moves stock, ticked or not', () => {
        const removed = { ...spare, taken: true, changed: true, quantity_taken: -2, quantity_now: 0 }
        const plan = planChange([removed], new Set([entryKey(removed)]))
        expect(plan.take_in).toHaveLength(0)
        expect(plan.take_out).toHaveLength(1)
    })

    it('has nothing to do when the ticks match what is taken in', () => {
        const taken = { ...bill, taken: true, quantity_taken: 2 }
        expect(planChange([taken, spare], new Set([entryKey(taken)])).count).toBe(0)
    })
})

describe('entries not reviewed before Complete', () => {
    it('finds new entries and entries whose figure moved', () => {
        const fresh = [bill, { ...spare, quantity_now: -3 }, moveIn]
        expect(unreviewed([bill, spare], fresh).map(entryKey)).toEqual([entryKey(spare), entryKey(moveIn)])
        expect(unreviewed([bill], [bill])).toEqual([])
    })

    it('says which ones', () => {
        expect(unreviewedTitle(1)).toBe("1 late entry you haven't reviewed")
        expect(unreviewedTitle(2)).toBe("2 late entries you haven't reviewed")
        expect(unreviewedMessage([bill], '2026-12-22T11:10:00Z', NOW)).toBe(
            '1 late entry was recorded after you last checked (4:40 pm): Purchase PI-285 (PRT-13 · 32212 bearing, +2). If it happened before the count, take it in first.')
    })
})

describe('Expected', () => {
    it('is the sheet plus entries taken in', () => {
        expect(expectedOf({ system_qty: 14, late_qty: -2 })).toBe(12)
        expect(expectedNote({ system_qty: 14, late_qty: -2 })).toBe('14 on sheet − 2')
        expect(expectedNote({ system_qty: 1, late_qty: 2 })).toBe('1 on sheet + 2')
        expect(expectedNote({ system_qty: 5, late_qty: 0 })).toBe('')
    })
})

describe('the record on a completed audit and its export', () => {
    const updates = [
        {
            id: 'u1', created_at: '2026-12-22T11:12:00Z', performed_by_name: 'vijay', note: 'fitted 3 Nov',
            taken_in: [
                { part_id: 'p17', company: 'nvs_travels', quantity: -2, entry: spare },
                { part_id: 'p13', company: 'nvs_travels', quantity: 2, entry: bill },
            ],
            taken_out: [],
        },
        {
            id: 'u2', created_at: '2026-12-22T11:25:00Z', performed_by_name: 'vijay', note: null,
            taken_in: [{ part_id: 'p13', company: 'nvs_travels', quantity: 3, entry: bill }],
            taken_out: [{ part_id: 'p13', company: 'nvs_travels', quantity: 2, entry: bill, taken_out_reason: 'replaced' }],
        },
    ]

    it('lists every entry taken in or out, per update', () => {
        const rows = recordRows(updates, NOW)
        expect(rows.map(r => [r.action, r.entry, r.quantity])).toEqual([
            ['Taken in', 'Spare on JC-3362 · KA51AM8616 · spare added', -2],
            ['Taken in', 'Purchase PI-285 · line added', 2],
            ['Replaced by its new figure', 'Purchase PI-285 · line added', 2],
            ['Taken in', 'Purchase PI-285 · line added', 3],
        ])
    })

    it('gives the export its columns', () => {
        const [first] = recordSheetRows(updates, NOW)
        expect(first).toEqual({
            'Update Time': '22 Dec at 4:42 pm', 'By': 'vijay', 'Note': 'fitted 3 Nov', 'Action': 'Taken in',
            'Entry': 'Spare on JC-3362 · KA51AM8616 · spare added', 'When It Happened': 'Work done 3 Nov at 4:14 pm',
            'Part Code': 'PRT-17', 'Part': '4 Pin relay', 'Belongs To': 'NVS Travels', 'Qty': -2,
        })
    })
})

/**
 * MAIN-249: splitting a part's difference between the companies, as the review screen
 * shows it and set_stock_audit_split checks it.
 */
import { describe, it, expect } from 'vitest'
import { partsOfAudit } from '../auditSheet'
import {
    splitView, showsSplit, showsCompanyPick, splitHeading, splitMarker, holderNote, splitNoteText,
    initialLosses, splitErrors, splitChanged, splitPayload, companyHeading, splitSummary,
    defaultExtraCompany, linesWithDifference,
} from '../auditSplit'

// PRT-21 · 7.50 Flap: NVS Travels holds 14, Pvt Ltd 10; counted 20, split NVS Travels loses 4.
const line = (company, system, counted, extra = {}) => ({
    part_id: 'p21', company, part_name_snapshot: '7.50 Flap', part: { part_code: 21 },
    system_qty: system, late_qty: 0, counted_qty: counted, variance: counted - system, ...extra,
})
const part = lines => partsOfAudit(lines)[0]
const flap = part([line('nvs_travels', 14, 10), line('nvs_travel_solutions', 10, 10)])

describe('a shortage on a part both companies hold', () => {
    const v = splitView(flap)

    it('shows a box per company, with what each holds and loses', () => {
        expect(showsSplit(v)).toBe(true)
        expect(showsCompanyPick(v)).toBe(false)
        expect(v.holds).toEqual({ nvs_travels: 14, nvs_travel_solutions: 10 })
        expect(initialLosses(v)).toEqual({ nvs_travels: '4', nvs_travel_solutions: '0' })
        expect(splitHeading(v)).toBe('Who loses the 4')
    })

    it('says who filled it in', () => {
        expect(splitMarker(false)).toBe('(filled in oldest stock first)')
        expect(splitMarker(true)).toBe('(changed by you)')
    })

    it('takes a split that adds up and stays within what each holds', () => {
        const draft = { nvs_travels: '1', nvs_travel_solutions: '3' }
        expect(splitErrors(v, draft, flap).ok).toBe(true)
        expect(splitChanged(v, draft)).toBe(true)
        expect(splitPayload(flap, v, draft)).toEqual({ part_id: 'p21', losses: { nvs_travels: 1, nvs_travel_solutions: 3 } })
    })

    it('refuses a company losing more than it holds here, in the database\'s words', () => {
        const { fields, ok } = splitErrors(v, { nvs_travels: '0', nvs_travel_solutions: '11' }, flap)
        expect(ok).toBe(false)
        expect(fields.nvs_travel_solutions).toBe('Pvt Ltd holds only 10 here.')
    })

    it('refuses a split that doesn\'t add up', () => {
        const { sum } = splitErrors(v, { nvs_travels: '1', nvs_travel_solutions: '1' }, flap)
        expect(sum).toBe('The split for PRT-21 · 7.50 Flap must add up to the difference (−4).')
    })

    it('refuses a blank, a negative or a word', () => {
        const { fields } = splitErrors(v, { nvs_travels: '', nvs_travel_solutions: '-1' }, flap)
        expect(fields.nvs_travels).toBe('Enter a number, 0 if none')
        expect(fields.nvs_travel_solutions).toBe("A share of the loss can't be below 0")
        expect(splitErrors(v, { nvs_travels: 'four', nvs_travel_solutions: '0' }, flap).fields.nvs_travels).toBe('Not a number')
    })

    it('is not changed while the boxes match what is saved', () => {
        expect(splitChanged(v, initialLosses(v))).toBe(false)
    })

    it('heads each company\'s reasons when both have a difference', () => {
        const both = part([line('nvs_travels', 14, 13), line('nvs_travel_solutions', 10, 7)])
        expect(linesWithDifference(both).map(companyHeading)).toEqual(['NVS Travels −1', 'NVS Travel Solutions Pvt Ltd −3'])
    })

    it('counts late entries taken in in what a company holds', () => {
        const late = part([line('nvs_travels', 14, 10, { late_qty: -2 }), line('nvs_travel_solutions', 10, 10)])
        expect(splitView(late).holds.nvs_travels).toBe(12)
        expect(splitView(late).variance).toBe(-2)
    })
})

describe('no split to show', () => {
    it('on a shortage where only one company holds the part', () => {
        const one = part([line('nvs_travels', 14, 10)])
        expect(showsSplit(splitView(one))).toBe(false)
    })

    it('on a part that matched', () => {
        expect(showsSplit(splitView(part([line('nvs_travels', 14, 14), line('nvs_travel_solutions', 10, 10)])))).toBe(false)
    })
})

describe('an extra, or stock found on the shelf', () => {
    it('picks the company, and says who holds the part here', () => {
        const extra = part([line('nvs_travels', 14, 17), line('nvs_travel_solutions', 10, 10)])
        const v = splitView(extra)
        expect(showsCompanyPick(v)).toBe(true)
        expect(v.extraTo).toBe('nvs_travels')
        expect(holderNote(v)).toBe('Both companies hold this here')
    })

    it('follows the extra to the company it was given to', () => {
        const extra = part([line('nvs_travels', 14, 14), line('nvs_travel_solutions', 10, 13)])
        expect(splitView(extra).extraTo).toBe('nvs_travel_solutions')
    })

    it('starts on Pvt Ltd only when only Pvt Ltd holds the part here (decision 3)', () => {
        expect(defaultExtraCompany({ nvs_travels: 0, nvs_travel_solutions: 2 })).toBe('nvs_travel_solutions')
        expect(defaultExtraCompany({ nvs_travels: 0, nvs_travel_solutions: 0 })).toBe('nvs_travels')
        expect(defaultExtraCompany({ nvs_travels: 3, nvs_travel_solutions: 2 })).toBe('nvs_travels')
    })

    it('words each holder note as the ticket does', () => {
        const note = (nvs, pvt) => holderNote({ holds: { nvs_travels: nvs, nvs_travel_solutions: pvt } })
        expect(note(0, 0)).toBe('Neither company holds this here')
        expect(note(3, 0)).toBe('Only NVS Travels holds this here')
        expect(note(0, 3)).toBe('Only NVS Travel Solutions Pvt Ltd holds this here')
    })

    it('treats a found row as an extra', () => {
        const found = part([line('nvs_travels', 0, 2, { was_found_row: true })])
        const v = splitView(found)
        expect(showsCompanyPick(v)).toBe(true)
        expect(holderNote(v)).toBe('Neither company holds this here')
    })
})

describe('why a split was filled in again', () => {
    it('after a corrected sheet changed the count', () => {
        expect(splitNoteText({ reason: 'count_changed', from: 20, to: 22 })).toBe('Count changed 20 → 22 · split filled in again')
        expect(splitNoteText({ reason: 'count_changed', from: '3.00', to: 1 })).toBe('Count changed 3 → 1 · split filled in again')
    })

    it('after late entries taken in changed the difference', () => {
        expect(splitNoteText({ reason: 'late_entries' })).toBe('Late entries taken in changed the difference · split filled in again')
    })

    it('says nothing otherwise', () => {
        expect(splitNoteText(null)).toBe('')
    })
})

describe('the completed audit', () => {
    it('shows the split under a part that touched both companies', () => {
        expect(splitSummary(flap)).toBe('NVS Travels −4 · Pvt Ltd 0')
    })

    it('shows nothing for a part of one company, or one that matched', () => {
        expect(splitSummary(part([line('nvs_travels', 14, 10)]))).toBe('')
        expect(splitSummary(part([line('nvs_travels', 14, 14), line('nvs_travel_solutions', 10, 10)]))).toBe('')
    })
})

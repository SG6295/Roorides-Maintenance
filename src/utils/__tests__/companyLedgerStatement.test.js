import { describe, it, expect } from 'vitest'
import { companyLedgerStatement, linesInRange } from '../companyLedger'
import { companyLedgerStatementRows, STATEMENT_COLUMNS } from '../companyLedgerExport'

// MAIN-186 — the export is a statement in bank-statement form, whatever the screen shows.

const line = (kind, entry_at, spend, owed, spent_to_date, owed_balance, extra = {}) => ({
    kind, entry_at, line_id: `${kind}-${entry_at}`, doc_date: entry_at.slice(0, 10),
    spend, owed, gst: 0, gst_status: 'claimed', spent_to_date, owed_balance, detail: {}, ...extra,
})

// get_company_ledger rows, in ledger order, running totals from the first entry.
const lines = [
    line('purchase',      '2026-11-01T06:00:00+00:00', 1000,   0, 1000,    0),
    line('job_card',      '2026-11-05T06:00:00+00:00', 500,    0, 1500,    0),
    // 19:00 UTC on 9 Nov is 00:30 IST on 10 Nov.
    line('vehicle_sold',  '2026-11-09T19:00:00+00:00', 0,  20000, 1500, 20000),
    line('reversed_adjustment', '2026-11-12T06:00:00+00:00', 0, 0, 1500, 20000,
        { gst: null, gst_status: 'adjustment', detail: { balance: 'spent', amount: 25, as_of: '2026-11-11', reverse_reason: 'typo' } }),
    line('multi_vehicle', '2026-11-20T06:00:00+00:00', 300,    0, 1800, 20000),
]

describe('linesInRange', () => {
    it('uses the Indian day, not the UTC one', () => {
        expect(linesInRange(lines, '2026-11-10', '2026-11-10').map(l => l.kind)).toEqual(['vehicle_sold'])
        expect(linesInRange(lines, '', '2026-11-09').map(l => l.kind)).toEqual(['purchase', 'job_card'])
    })
})

describe('companyLedgerStatement', () => {
    it('opens at zero and closes on the last entry with no range', () => {
        const s = companyLedgerStatement(lines, '', '')
        expect(s.opening).toEqual({ spent: 0, owed: 0 })
        expect(s.entries).toHaveLength(5)
        expect(s.closing).toEqual({ spent: 1800, owed: 20000 })
    })

    it('opens with the running totals before the start day', () => {
        const s = companyLedgerStatement(lines, '2026-11-10', '2026-11-15')
        expect(s.opening).toEqual({ spent: 1500, owed: 0 })
        expect(s.entries.map(l => l.kind)).toEqual(['vehicle_sold', 'reversed_adjustment'])
        expect(s.closing).toEqual({ spent: 1500, owed: 20000 })
    })

    it('adds up: opening + every entry = closing, to the paisa', () => {
        for (const [from, to] of [['', ''], ['2026-11-02', ''], ['2026-11-05', '2026-11-20'], ['2026-11-06', '2026-11-08']]) {
            const s = companyLedgerStatement(lines, from, to)
            const p = v => Math.round(Number(v) * 100)
            const spend = s.entries.reduce((t, l) => t + p(l.spend), 0)
            const owed = s.entries.reduce((t, l) => t + p(l.owed), 0)
            expect(p(s.opening.spent) + spend).toBe(p(s.closing.spent))
            expect(p(s.opening.owed) + owed).toBe(p(s.closing.owed))
        }
    })

    it('closes on the opening figures when the period has no entries', () => {
        const s = companyLedgerStatement(lines, '2026-11-06', '2026-11-08')
        expect(s.entries).toEqual([])
        expect(s.closing).toEqual(s.opening)
        expect(s.closing).toEqual({ spent: 1500, owed: 0 })
    })
})

describe('companyLedgerStatementRows', () => {
    const rows = companyLedgerStatementRows('nvs_travels', lines, {
        from: '2026-11-02', to: '2026-11-20', producedAt: new Date('2026-12-01T08:35:00Z'),
    })
    const tableAt = rows.findIndex(r => r === STATEMENT_COLUMNS)

    it('has a header with the company, the period and when it was produced (IST)', () => {
        expect(rows[0][0]).toMatch(/^NVS Travels/)
        expect(rows[1][0]).toBe('Period: 02 Nov 2026 to 20 Nov 2026')
        expect(rows[2][0]).toBe('Produced: 01 Dec 2026, 14:05 IST')
    })

    it('opens, lists every entry oldest first, and closes', () => {
        const body = rows.slice(tableAt + 1)
        expect(body[0][1]).toMatch(/^Opening balance/)
        expect(body[0].slice(8)).toEqual([1000, 0])
        expect(body.slice(1, -1).map(r => r[1])).toEqual(['Job card invoice', 'Vehicle sold', 'Reversed', 'Multi-vehicle invoice'])
        expect(body.at(-1)[1]).toMatch(/^Closing balance/)
        expect(body.at(-1).slice(8)).toEqual([1800, 20000])
    })

    it('marks a reversed reconciliation as adding nothing', () => {
        const reversed = rows.find(r => r[1] === 'Reversed')
        expect(reversed[4]).toMatch(/adds nothing$/)
        expect(reversed.slice(8)).toEqual([1500, 20000])
    })
})

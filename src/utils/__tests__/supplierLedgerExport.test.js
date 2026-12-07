import { describe, it, expect, vi, beforeEach } from 'vitest'

const sheets = []
vi.mock('xlsx', () => ({
    utils: {
        book_new: () => ({}),
        json_to_sheet: rows => { sheets.push(rows); return rows },
        book_append_sheet: () => {},
    },
    writeFile: vi.fn(),
}))

import * as XLSX from 'xlsx'
import { exportAdvanceStatement } from '../supplierLedgerExport'

describe("a person's statement export (MAIN-179)", () => {
    beforeEach(() => { sheets.length = 0 })

    it('includes reconciliation adjustments, and reversed ones marked as not counting', () => {
        const detail = { as_of: '2026-12-07', confirmed_against: 'Tally', system_balance: '0.00', confirmed_balance: '20000.00', reason: 'Opening balance', created_by: 'Vijay' }
        exportAdvanceStatement('Manjunath', 'nvs_travels', [
            { kind: 'adjustment', entry_at: '2026-12-07T05:03:00Z', amount: '20000.00', counts: true, balance: '20000.00', detail },
            { kind: 'reversed', entry_at: '2026-12-07T05:04:00Z', amount: '-25000.00', counts: false, balance: '20000.00',
              detail: { ...detail, confirmed_balance: '-5000.00', system_balance: '20000.00', reversed_by: 'Asha', reverse_reason: 'error' } },
        ], '2026-12-07')

        const [rows] = sheets
        expect(rows[0]).toMatchObject({
            Type: 'Adjustment', Entry: 'Reconciled against Tally', Owed: 20000, Paid: '', Counts: 'Yes', Balance: 20000,
            Detail: 'As of 07 Dec 2026 · app showed ₹0.00 · confirmed ₹20,000.00 owed · Opening balance · by Vijay',
        })
        expect(rows[1]).toMatchObject({ Type: 'Reversed', Owed: '', Paid: 25000, Counts: 'No', Balance: 20000 })
        expect(rows[1].Detail).toContain('confirmed ₹5,000.00 held')
        expect(rows[1].Detail).toContain('Reversed by Asha: error')
        expect(XLSX.writeFile.mock.calls[0][1]).toMatch(/^advances_Manjunath_.*_2026-12-07\.xlsx$/)
    })
})

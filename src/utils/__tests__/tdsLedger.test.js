import { describe, it, expect } from 'vitest'
import { describeTdsLine, quarterOf, tdsReturnRows, tdsStatementRows, asTdsLine } from '../tdsLedger'
import { describeLine, invoiceSplit, fmtBalance } from '../supplierLedger'

// MAIN-222 — TDS to pay the government. Times are UTC; 18:30 UTC is midnight in India.
const tds = (id, at, amount, extra = {}) => ({
    kind: 'tds', line_id: id, entry_at: at, amount, counts: true, due_date: '2027-01-07',
    detail: { ref: 'JC #3420', job_card_number: 3420, invoice_no: 'RM/241', supplier: 'Ravi Motors', supplier_number: 5,
        pan: 'ABCPR1234K', rate: 1, labour: 1000, invoice_date: '2026-12-12', accepted_on: '2026-12-14', paid: false, ...extra },
})
const payment = (at, amount, extra = {}) => ({
    kind: 'payment', line_id: 'p1', entry_at: at, amount: -amount, counts: true,
    detail: { challan_no: '12345', paid_on: '2027-01-07', amount, payment_method: 'NEFT', bank: 'Union Bank of India', utr: '55120',
        recorded_by: 'Priya', covered: [{ invoice_id: 'a', ref: 'JC #3420', amount: 10 }, { adjustment_id: 'j', as_of: '2026-12-31', amount: 5 }], ...extra },
})

describe('TDS statement lines', () => {
    it('reads a TDS entry with its supplier, PAN, rate and due date', () => {
        const d = describeTdsLine(tds('a', '2026-12-14T11:08:00Z', 10))
        expect(d.tag.label).toBe('TDS')
        expect(d.title).toBe('')
        expect(d.sub).toBe('SUP-5 · Ravi Motors · PAN ABCPR1234K · 1% of ₹1,000.00 labour · due 07 Jan 2027')
        expect(d.status).toBe('To pay')
        expect(describeTdsLine(tds('a', '2026-12-14T11:08:00Z', 10, { paid: true, paid_on: '2027-01-07', challan_no: '12345' })).status)
            .toBe('Paid in the TDS payment of 07 Jan 2027 (challan 12345)')
    })
    it('reads a TDS payment with what it covered', () => {
        const d = describeTdsLine(payment('2027-01-07T06:45:00Z', 15))
        expect(d.title).toBe('Challan 12345 · NEFT · Union Bank of India')
        expect(d.sub).toBe('Paid 07 Jan 2027 · UTR 55120 · recorded by Priya')
        expect(d.status).toBe('Against Job card #3420 ₹10.00, Reconciliation of 31 Dec 2026 ₹5.00')
    })
    it('puts the job card where the owner link looks', () => {
        expect(asTdsLine(tds('a', '2026-12-14T11:08:00Z', 10)).job_card_number).toBe(3420)
    })
})

describe('quarters', () => {
    it('gives the quarter a day is in', () => {
        expect(quarterOf('2026-12-14')).toEqual({ from: '2026-10-01', to: '2026-12-31' })
        expect(quarterOf('2027-02-28')).toEqual({ from: '2027-01-01', to: '2027-03-31' })
    })
})

describe('exports', () => {
    const lines = [
        tds('a', '2026-09-30T10:00:00Z', 4, { accepted_on: '2026-09-30' }),
        tds('b', '2026-10-01T18:00:00Z', 10, { accepted_on: '2026-10-01' }),   // 11:30 PM on 1 Oct in India
        tds('c', '2026-12-31T19:00:00Z', 50, { accepted_on: '2027-01-01', labour: 2500, rate: 2 }), // 1 Jan in India
        { ...payment('2026-12-20T06:00:00Z', 10), counts: false, kind: 'cancelled' },
    ]
    it('statement: opening + the entries = closing, by the Indian day', () => {
        const rows = tdsStatementRows(lines, '2026-10-01', '2026-12-31')
        expect(rows[0]).toMatchObject({ Entry: 'Opening balance at the start of 01 Oct 2026', Balance: 4 })
        expect(rows).toHaveLength(4)   // opening, b, the cancelled payment, closing
        expect(rows[2]).toMatchObject({ Status: 'Not counted', Balance: 14 })
        expect(rows.at(-1)).toMatchObject({ Entry: 'Closing balance at the end of 31 Dec 2026', Balance: 14 })
    })
    it('TDS return: one row per entry accepted in the period, then the total', () => {
        const rows = tdsReturnRows(lines, '2026-10-01', '2026-12-31')
        expect(rows).toHaveLength(2)
        expect(rows[0]).toMatchObject({ Supplier: 'SUP-5 · Ravi Motors', PAN: 'ABCPR1234K', Rate: '1%', 'Labour before GST': 1000, TDS: 10, Invoice: 'Job card #3420 (RM/241)', 'Challan No': '' })
        expect(rows[1]).toMatchObject({ Supplier: 'Total', 'Labour before GST': 1000, TDS: 10 })
    })
})

describe('the supplier statement (MAIN-222)', () => {
    it('reads the TDS deducted line', () => {
        const d = describeLine({ kind: 'tds', amount: -10, detail: { rate: 1, labour: 1000, pan: 'ABCPR1234K' } })
        expect(d).toEqual({ title: '1% of ₹1,000.00 labour', sub: 'PAN ABCPR1234K · to be paid to the government' })
        expect(describeLine({ kind: 'tds', amount: -200, detail: { rate: 20, labour: 1000, pan: null } }).sub).toBe('No PAN recorded · to be paid to the government')
    })
    it('splits an invoice into supplier, advance and TDS', () => {
        expect(invoiceSplit({ to_supplier: 1288, tds: 10 })).toBe('₹1,288.00 to the supplier + ₹10.00 TDS to the government')
        expect(invoiceSplit({ to_supplier: 1288 })).toBe('₹1,288.00 to the supplier')
    })
    it('says a TDS balance in the company\'s favour in words', () => {
        expect(fmtBalance(-5, 'tds')).toBe('₹5.00 paid ahead')
    })
})

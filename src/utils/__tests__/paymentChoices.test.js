import { describe, it, expect } from 'vitest'
import { computePayment, advanceDefault, invoiceDefault, paymentPayload, emptyPaymentForm, rupees, isReconciliation } from '../paymentChoices'

// MAIN-178 — Record payment / Record repayment choose invoices and advances.
const choices = {
    invoices: [
        { invoice_id: 'i1', still_due: 45000 },
        { invoice_id: 'i2', still_due: '18500.00' },
        { invoice_id: 'i3', still_due: 0.1 },
    ],
    advances: [{ id: 'a1', left: 10000 }],
}
const form = patch => ({ ...emptyPaymentForm('2026-12-03'), bank: 'Kotak Mahindra', utr: 'U1', ...patch })

describe('computePayment', () => {
    it('works Paid value out from the invoices and advances, to the paisa', () => {
        const r = computePayment(choices, form({ sel: { i1: '45000', i2: '12500.30' }, adv: { a1: '10000' } }), { supplier: true })
        expect(r.invoiceTotal).toBe(5750030)
        expect(r.paid).toBe(5750030 - 1000000)
        expect(r.errors).toEqual({})
        expect(r.needsMethod).toBe(true)
    })

    it('refuses an amount above what is due — no overpaying', () => {
        const r = computePayment(choices, form({ sel: { i2: '18500.01' } }), { supplier: true })
        expect(r.invoiceRows[1].error).toMatch(/^Only ₹18,500.00 is due/)
        expect(r.errors.rows).toBeTruthy()
    })

    it('refuses using more of an advance than is left', () => {
        const r = computePayment(choices, form({ sel: { i1: '45000' }, adv: { a1: '10000.01' } }), { supplier: true })
        expect(r.advanceRows[0].error).toBe('Only ₹10,000.00 of this is left')
    })

    it('needs an invoice unless it is an advance', () => {
        expect(computePayment(choices, form({}), { supplier: true }).errors.general).toMatch(/Tick the invoices/)
        expect(computePayment(choices, form({}), {}).errors.general).toMatch(/Tick the advances/)
    })

    it('refuses advances that come to more than the invoices', () => {
        const r = computePayment(choices, form({ sel: { i3: '0.10' }, adv: { a1: '1' } }), { supplier: true })
        expect(r.paid).toBe(-90)
        expect(r.errors.general).toBe('The advances used come to ₹0.90 more than the invoices ticked. Use less of the advance.')
    })

    it('records an Advance adjusted entry, with no method, when advances cover the invoices', () => {
        const r = computePayment(choices, form({ sel: { i1: '10000' }, adv: { a1: '10000' }, bank: '', utr: '' }), { supplier: true })
        expect(r.paid).toBe(0)
        expect(r.adjustmentOnly).toBe(true)
        expect(r.needsMethod).toBe(false)
        expect(r.errors).toEqual({})
        expect(paymentPayload(r, form({ sel: { i1: '10000' }, adv: { a1: '10000' } }))).toMatchObject({
            paid: '0.00', payment_method: null, bank: null, utr: null,
            invoices: [{ invoice_id: 'i1', amount: '10000.00' }],
            advances_used: [{ id: 'a1', amount: '10000.00' }],
        })
    })

    it('takes an advance’s amount as typed and ignores ticked invoices', () => {
        const f = form({ isAdvance: true, amount: '15000', sel: { i1: '45000' } })
        const r = computePayment(choices, f, { supplier: true })
        expect(r.paid).toBe(1500000)
        expect(r.invoiceRows[0].on).toBe(false)
        expect(paymentPayload(r, f)).toMatchObject({ is_advance: true, paid: '15000.00', invoices: [], advances_used: [] })
        expect(computePayment(choices, form({ isAdvance: true, amount: '' }), {}).errors.amount).toBe('Enter the amount')
    })

    it('asks for bank and UTR only when money is paid out by a method other than Cash', () => {
        const noTrail = form({ sel: { i1: '100' }, bank: '', utr: '' })
        expect(computePayment(choices, noTrail, { supplier: true }).errors).toMatchObject({ bank: 'Required', utr: 'Required' })
        expect(computePayment(choices, { ...noTrail, method: 'Cash' }, { supplier: true }).errors).toEqual({})
    })

    // MAIN-222: TDS comes off each invoice when finance accepts it, so a payment carries none.
    it('takes no TDS on a payment and sends none', () => {
        const f = form({ sel: { i1: '100' }, tds: '50' })
        const r = computePayment(choices, f, { supplier: true })
        expect(r.paid).toBe(10000)
        expect(paymentPayload(r, f)).not.toHaveProperty('tds')
        expect(computePayment(choices, form({ isAdvance: true, amount: '' }), { supplier: true }).errors.amount).toBe('Enter the paid value')
    })
})

describe('defaults', () => {
    it('fills an invoice with all that is due', () => {
        const r = computePayment(choices, form({}), {})
        expect(invoiceDefault(r.invoiceRows[1])).toBe('18500.00')
    })

    it('fills an advance with what the ticked invoices still need, capped at what is left', () => {
        expect(advanceDefault(computePayment(choices, form({ sel: { i2: '6000' } }), {}), 'a1')).toBe(600000)
        expect(advanceDefault(computePayment(choices, form({ sel: { i1: '45000' } }), {}), 'a1')).toBe(1000000)
        expect(advanceDefault(computePayment(choices, form({}), {}), 'a1')).toBe(1000000)
    })
})

describe('rupees', () => {
    it('groups in the Indian way', () => {
        expect(rupees(123456750)).toBe('₹12,34,567.50')
    })
})

describe('reconciliation entries among the choices (MAIN-209)', () => {
    const choices = {
        invoices: [
            { invoice_id: 'inv-1', still_due: '8000.00' },
            { invoice_id: 'adj-owed', kind: 'adjustment', as_of: '2026-12-07', still_due: '20000.00' },
        ],
        advances: [{ id: 'adj-credit', kind: 'adjustment', as_of: '2026-12-01', amount: '5000.00', left: '5000.00' }],
    }
    const form = { ...emptyPaymentForm('2026-12-08'), method: 'Cash' }

    it('pays an owed entry in part, never above what is due', () => {
        const part = computePayment(choices, { ...form, sel: { 'adj-owed': '12000' } }, { supplier: true })
        expect(part.paid).toBe(1200000)
        expect(part.errors).toEqual({})
        const over = computePayment(choices, { ...form, sel: { 'adj-owed': '20000.01' } }, { supplier: true })
        expect(over.invoiceRows[1].error).toContain('Only ₹20,000.00 is due')
        const zero = computePayment(choices, { ...form, sel: { 'adj-owed': '0' } }, { supplier: true })
        expect(zero.invoiceRows[1].error).toBe('Enter an amount, or untick this reconciliation entry')
    })

    it("uses an entry in the company's favour against an invoice: 8,000 − 5,000 = 3,000", () => {
        const r = computePayment(choices, { ...form, sel: { 'inv-1': '8000' }, adv: { 'adj-credit': '5000' } }, { supplier: true })
        expect(r.paid).toBe(300000)
        expect(r.errors).toEqual({})
        expect(advanceDefault(computePayment(choices, { ...form, sel: { 'inv-1': '8000' } }, { supplier: true }), 'adj-credit')).toBe(500000)
        const payload = paymentPayload(r, { ...form, sel: { 'inv-1': '8000' }, adv: { 'adj-credit': '5000' } })
        expect(payload.invoices).toEqual([{ invoice_id: 'inv-1', amount: '8000.00' }])
        expect(payload.advances_used).toEqual([{ id: 'adj-credit', amount: '5000.00' }])
    })

    it('tells a reconciliation entry from an invoice or an advance', () => {
        expect(isReconciliation(choices.invoices[1])).toBe(true)
        expect(isReconciliation(choices.invoices[0])).toBe(false)
    })
})

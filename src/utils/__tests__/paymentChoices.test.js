import { describe, it, expect } from 'vitest'
import { computePayment, advanceDefault, invoiceDefault, paymentPayload, emptyPaymentForm, rupees } from '../paymentChoices'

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
    it('works Paid value out from the invoices, TDS and advances, to the paisa', () => {
        const r = computePayment(choices, form({ sel: { i1: '45000', i2: '12500.30' }, adv: { a1: '10000' }, tds: '450.10' }), { withTds: true })
        expect(r.invoiceTotal).toBe(5750030)
        expect(r.paid).toBe(5750030 - 45010 - 1000000)
        expect(r.errors).toEqual({})
        expect(r.needsMethod).toBe(true)
    })

    it('refuses an amount above what is due — no overpaying', () => {
        const r = computePayment(choices, form({ sel: { i2: '18500.01' } }), { withTds: true })
        expect(r.invoiceRows[1].error).toMatch(/^Only ₹18,500.00 is due/)
        expect(r.errors.rows).toBeTruthy()
    })

    it('refuses using more of an advance than is left', () => {
        const r = computePayment(choices, form({ sel: { i1: '45000' }, adv: { a1: '10000.01' } }), { withTds: true })
        expect(r.advanceRows[0].error).toBe('Only ₹10,000.00 of this is left')
    })

    it('needs an invoice unless it is an advance', () => {
        expect(computePayment(choices, form({}), { withTds: true }).errors.general).toMatch(/Tick the invoices/)
        expect(computePayment(choices, form({}), {}).errors.general).toMatch(/Tick the advances/)
    })

    it('refuses advances and TDS that come to more than the invoices', () => {
        const r = computePayment(choices, form({ sel: { i3: '0.10' }, adv: { a1: '1' } }), { withTds: true })
        expect(r.paid).toBe(-90)
        expect(r.errors.general).toBe('TDS and the advances used come to ₹0.90 more than the invoices ticked. Use less of the advance.')
    })

    it('records an Advance adjusted entry, with no method, when advances cover the invoices', () => {
        const r = computePayment(choices, form({ sel: { i1: '10000' }, adv: { a1: '10000' }, bank: '', utr: '' }), { withTds: true })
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
        const r = computePayment(choices, f, { withTds: true })
        expect(r.paid).toBe(1500000)
        expect(r.invoiceRows[0].on).toBe(false)
        expect(paymentPayload(r, f)).toMatchObject({ is_advance: true, paid: '15000.00', invoices: [], advances_used: [] })
        expect(computePayment(choices, form({ isAdvance: true, amount: '' }), {}).errors.amount).toBe('Enter the amount')
    })

    it('asks for bank and UTR only when money is paid out by a method other than Cash', () => {
        const noTrail = form({ sel: { i1: '100' }, bank: '', utr: '' })
        expect(computePayment(choices, noTrail, { withTds: true }).errors).toMatchObject({ bank: 'Required', utr: 'Required' })
        expect(computePayment(choices, { ...noTrail, method: 'Cash' }, { withTds: true }).errors).toEqual({})
    })

    it('has no TDS on a repayment', () => {
        const r = computePayment(choices, form({ sel: { i1: '100' }, tds: '50' }), {})
        expect(r.tds).toBe(0)
        expect(r.paid).toBe(10000)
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

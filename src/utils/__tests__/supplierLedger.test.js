import { describe, it, expect } from 'vitest'
import { describeLine, describeAdvanceLine, invoiceOwner, invoiceSplit, balanceAsOf, isVoided, signedConfirmedPaise, balanceWords, fmtBalance } from '../supplierLedger'

// MAIN-119 — how ledger lines read, from get_supplier_statement / get_advance_statement rows.
describe('invoiceSplit', () => {
    it('shows where the approved value goes when a person paid the advance', () => {
        expect(invoiceSplit({ to_supplier: 500, advance: 500, paid_by: 'NVS 659 Manjunath', advance_by_person: true }))
            .toBe('₹500.00 to the supplier + ₹500.00 advance to repay Manjunath')
    })

    it('says a company-paid advance needs no repaying', () => {
        expect(invoiceSplit({ to_supplier: 700, advance: 300, paid_by: 'Accounts', advance_by_person: false }))
            .toBe('₹700.00 to the supplier + ₹300.00 advance paid from Accounts')
    })

    it('repays an advance NVS Maintenance account paid (MAIN-122)', () => {
        expect(invoiceSplit({ to_supplier: 3200, advance: 1000, paid_by: 'NVS Maintenance account', advance_by_person: true }))
            .toBe('₹3,200.00 to the supplier + ₹1,000.00 advance to repay NVS Maintenance account')
    })

    it('is just the supplier share with no advance', () => {
        expect(invoiceSplit({ to_supplier: 1000, advance: 0 })).toBe('₹1,000.00 to the supplier')
    })
})

describe('describeLine', () => {
    it('gives an invoice its submission day, due date and split', () => {
        const line = {
            kind: 'invoice', invoice_no: 'INV-1', due_date: '2026-11-04',
            detail: { submitted_on: '2026-11-01', to_supplier: 500, advance: 500, paid_by: 'NVS 2954 Gokilavanan', advance_by_person: true },
        }
        expect(describeLine(line).sub).toBe(
            'Reached finance 01 Nov 2026 · due 04 Nov 2026 · ₹500.00 to the supplier + ₹500.00 advance to repay Gokilavanan',
        )
    })

    it('names an advance after the person who paid it', () => {
        const line = { kind: 'advance', invoice_no: 'INV-482', detail: { paid_by: 'PCN', advance_by_person: true } }
        expect(describeLine(line).title).toBe('Advance – Nithin (Petty Cash)')
    })

    it('sends an NVS Maintenance account advance to Advances to repay (MAIN-122)', () => {
        const line = { kind: 'advance', invoice_no: '187', detail: { paid_by: 'NVS Maintenance account', advance_by_person: true } }
        expect(describeLine(line)).toMatchObject({
            title: 'Advance – NVS Maintenance account',
            sub: 'Paid to the vendor upfront on 187; repaid to NVS Maintenance account under Advances to repay',
        })
    })

    it('shows a payment’s date paid, TDS and trail', () => {
        const line = {
            kind: 'payment',
            detail: { paid_on: '2026-11-02', payment_method: 'NEFT', bank: 'Kotak Mahindra', utr: 'KKBK1', amount_paid: '5940.00', tds_amount: '60.00', recorded_by: 'Vijay' },
        }
        const { title, sub } = describeLine(line)
        expect(title).toBe('Bill accounted · NEFT · Kotak Mahindra')
        expect(sub).toBe('Paid 02 Nov 2026 · ₹5,940.00 + ₹60.00 TDS · UTR KKBK1 · recorded by Vijay')
    })

    it('shows what reconciliation found, and who reversed it', () => {
        const detail = {
            as_of: '2026-11-30', confirmed_against: 'Vendor statement', system_balance: '2450.00',
            confirmed_balance: '2400.00', reason: 'Vendor waived 50', created_by: 'Vijay',
            reversed_by: 'Asha', reverse_reason: 'wrong supplier',
        }
        expect(describeLine({ kind: 'adjustment', detail }).sub).toBe('As of 30 Nov 2026 · app showed ₹2,450.00 · confirmed ₹2,400.00 · Vendor waived 50 · by Vijay')
        expect(describeLine({ kind: 'reversed', detail }).sub).toContain('Reversed by Asha: wrong supplier')
    })
})

describe('describeAdvanceLine', () => {
    it('ties an advance to its invoice and supplier', () => {
        const line = { kind: 'advance', invoice_no: 'E2E-1', due_date: '2026-11-01', detail: { supplier: 'Nidhi washing centre', supplier_number: 3, approved: 1000, to_supplier: 500 } }
        expect(describeAdvanceLine(line)).toEqual({
            title: 'Advance on E2E-1 · SUP-3 · Nidhi washing centre',
            sub: 'Reached finance 01 Nov 2026 · approved ₹1,000.00, ₹500.00 to the supplier',
        })
    })
})

describe('isVoided', () => {
    it('is true for cancelled payments and reversed adjustments only', () => {
        expect(isVoided({ kind: 'cancelled' })).toBe(true)
        expect(isVoided({ kind: 'reversed' })).toBe(true)
        expect(isVoided({ kind: 'payment' })).toBe(false)
    })
})

describe('invoiceOwner', () => {
    it('names the job card or the multi-vehicle invoice', () => {
        expect(invoiceOwner({ job_card_number: 3101 }).label).toBe('Job card #3101')
        expect(invoiceOwner({ batch_number: 4 }).label).toBe('MVI-4')
        expect(invoiceOwner({})).toBeNull()
    })

    it('names a purchase invoice by its kind', () => {
        expect(invoiceOwner({ detail: { purchase_invoice_id: 'pi1', purchase_invoice_number: 12, purchase_invoice_kind: 'purchase' } }))
            .toEqual({ label: 'Purchase PI-12', purchaseNumber: 12 })
        expect(invoiceOwner({ detail: { purchase_invoice_id: 'pi2', purchase_invoice_number: 13, purchase_invoice_kind: 'refurbishment' } }))
            .toEqual({ label: 'Refurbishment PI-13', purchaseNumber: 13 })
    })
})

describe('balanceAsOf', () => {
    // entry_at as timestamps; the suite runs with TZ=UTC in CI, so these read as UTC days.
    const lines = [
        { entry_at: '2026-11-10T09:00:00Z', balance: '10000.00' },
        { entry_at: '2026-11-10T09:00:00Z', balance: '6000.00' },
        { entry_at: '2026-11-25T12:00:00Z', balance: '0.00' },
    ]

    it('takes the running balance after everything entered by the end of the day', () => {
        expect(balanceAsOf(lines, '2026-11-10')).toBe(6000)
        expect(balanceAsOf(lines, '2026-11-24')).toBe(6000)
        expect(balanceAsOf(lines, '2026-12-01')).toBe(0)
    })

    it('is zero before the first entry', () => {
        expect(balanceAsOf(lines, '2026-11-01')).toBe(0)
    })
})

// MAIN-178 — what a payment paid, and how much of each invoice and advance is used.
describe('choosing invoices (MAIN-178)', () => {
    it('says what a payment paid and which advance it used', () => {
        const line = {
            kind: 'payment', amount: -3500,
            detail: {
                paid_on: '2026-12-03', payment_method: 'UPI', bank: 'Kotak Mahindra', amount_paid: 3500, tds_amount: 0,
                paid_against: [
                    { job_card_number: 3412, amount: 3000 },
                    { batch_number: 12, amount: 1500 },
                    { purchase_invoice_number: 257, purchase_invoice_kind: 'purchase', amount: 0.5 },
                ],
                advances_used: [{ paid_on: '2026-11-20', amount: 1000.5 }],
            },
        }
        expect(describeLine(line).status).toBe(
            'Against Job card #3412 ₹3,000.00 · MVI-12 ₹1,500.00 · Purchase PI-257 ₹0.50 · advance of 20 Nov 2026 ₹1,000.50 used',
        )
    })

    it('calls a payment with nothing paid out Advance adjusted', () => {
        const line = { kind: 'payment', amount: 0, detail: { paid_on: '2026-12-03', amount_paid: 0, tds_amount: 0, paid_against: [{ job_card_number: 1, amount: 200 }], advances_used: [{ paid_on: '2026-12-01', amount: 200 }] } }
        const d = describeLine(line)
        expect(d.title).toBe('Advance adjusted — nothing paid out')
        expect(d.tag.label).toBe('Advance adjusted')
    })

    it('shows how much of an invoice is paid', () => {
        const base = { kind: 'invoice', invoice_no: '1', due_date: '2026-11-04', detail: { submitted_on: '2026-11-01', to_supplier: 500, advance: 0, payable: 500 } }
        expect(describeLine({ ...base, detail: { ...base.detail, paid: 0, still_due: 500 } }).status).toBe('Unpaid')
        expect(describeLine({ ...base, detail: { ...base.detail, paid: 200, still_due: 300 } }).status).toBe('Part paid ₹200.00 of ₹500.00')
        expect(describeLine({ ...base, detail: { ...base.detail, paid: 500, still_due: 0 } }).status).toBe('Paid')
    })

    it('shows what is left of an advance paid before the bill', () => {
        const base = { kind: 'advance_paid', amount: -1000, detail: { paid_on: '2026-11-20', payment_method: 'NEFT', bank: 'Union Bank of India', amount_paid: 1000, tds_amount: 0 } }
        expect(describeLine({ ...base, detail: { ...base.detail, left: 1000, used_in: [] } }).status).toBe('₹1,000.00 not yet adjusted')
        expect(describeLine({ ...base, detail: { ...base.detail, left: 400, used_in: [{ paid_on: '2026-12-03', amount: 600, adjustment_only: false }] } }).status)
            .toBe('Adjusted — payment of 03 Dec 2026 ₹600.00; ₹400.00 left')
        expect(describeLine({ ...base, detail: { ...base.detail, left: 0, used_in: [{ paid_on: '2026-12-03', amount: 1000, adjustment_only: true }] } }).status)
            .toBe('Fully adjusted — Advance adjusted entry of 03 Dec 2026 ₹1,000.00')
    })

    it('shows how much of a person’s advance is repaid, and money given ahead', () => {
        const adv = { kind: 'advance', amount: 300, invoice_no: '678', due_date: '2026-11-28', detail: { supplier: 'HKGN', approved: 1390, to_supplier: 1090, paid: 100, still_due: 200 } }
        expect(describeAdvanceLine(adv).status).toBe('Part repaid ₹100.00 of ₹300.00')
        const given = { kind: 'advance_paid', amount: -100, detail: { paid_on: '2026-12-03', payment_method: 'Cash', amount: 100, left: 100, used_in: [] } }
        expect(describeAdvanceLine(given)).toMatchObject({ title: 'Given ahead of time · Cash', status: '₹100.00 not yet adjusted' })
    })
})

describe("reconciling a person's balance (MAIN-179)", () => {
    const detail = {
        as_of: '2026-12-07', confirmed_against: 'Tally', system_balance: '0.00',
        confirmed_balance: '20000.00', reason: 'Opening balance', created_by: 'Vijay',
        reversed_by: 'Asha', reverse_reason: 'wrong person',
    }

    it('reads an adjustment line with both figures in words', () => {
        expect(describeAdvanceLine({ kind: 'adjustment', detail })).toEqual({
            title: 'Reconciled against Tally',
            sub: 'As of 07 Dec 2026 · app showed ₹0.00 · confirmed ₹20,000.00 owed · Opening balance · by Vijay',
        })
    })

    it('says "held" for company money with the person, never a minus sign', () => {
        const line = { kind: 'adjustment', detail: { ...detail, confirmed_against: "Person's statement", system_balance: '300.00', confirmed_balance: '-5000.00' } }
        expect(describeAdvanceLine(line).title).toBe("Reconciled against the person's statement")
        expect(describeAdvanceLine(line).sub).toContain('app showed ₹300.00 owed · confirmed ₹5,000.00 held')
        expect(describeAdvanceLine(line).sub).not.toContain('-')
    })

    it('names who reversed an adjustment and why', () => {
        expect(describeAdvanceLine({ kind: 'reversed', detail }).sub).toContain('Reversed by Asha: wrong person')
    })

    it('signs the confirmed balance by the choice, not by a typed minus', () => {
        expect(signedConfirmedPaise('5000', 'owes')).toBe(500000)
        expect(signedConfirmedPaise('5000.50', 'held')).toBe(-500050)
        expect(signedConfirmedPaise('0', 'held')).toBe(0)
        expect(signedConfirmedPaise('-5000', 'owes')).toBeNaN()
        expect(signedConfirmedPaise('', 'owes')).toBeNaN()
        expect(signedConfirmedPaise('1.234', 'owes')).toBeNaN()
    })

    it('words a balance by its direction', () => {
        const labels = { owes: 'Company owes Manjunath', held: 'Manjunath holds company money' }
        expect(balanceWords(100, labels)).toBe('Company owes Manjunath')
        expect(balanceWords(-100, labels)).toBe('Manjunath holds company money')
    })
})

describe('paying or using a reconciliation entry (MAIN-209)', () => {
    const base = { as_of: '2026-12-07', confirmed_against: 'Tally', system_balance: '0.00', reason: 'Opening balance', created_by: 'Vijay' }

    it('reads an owed entry like an invoice, with the payments that paid it', () => {
        const owed = { ...base, confirmed_balance: '20000.00', payable: 20000, paid: 0, still_due: 20000, paid_in: [] }
        expect(describeLine({ kind: 'adjustment', amount: 20000, detail: owed }).status).toBe('Unpaid')
        const part = { ...owed, paid: 12000, still_due: 8000, paid_in: [{ paid_on: '2026-12-08', amount: 12000, adjustment_only: false }] }
        expect(describeLine({ kind: 'adjustment', amount: 20000, detail: part }).status)
            .toBe('Part paid ₹12,000.00 of ₹20,000.00 — payment of 08 Dec 2026 ₹12,000.00')
        expect(describeAdvanceLine({ kind: 'adjustment', amount: 20000, detail: { ...part, paid: 20000, still_due: 0 } }).status)
            .toBe('Repaid — repayment of 08 Dec 2026 ₹12,000.00')
    })

    it("reads an entry in the company's favour like an advance paid ahead", () => {
        const credit = { ...base, confirmed_balance: '-5000.00', used: 0, left: 5000, used_in: [] }
        expect(describeLine({ kind: 'adjustment', amount: -5000, detail: credit }).status).toBe('₹5,000.00 not yet adjusted')
        const used = { ...credit, used: 5000, left: 0, used_in: [{ paid_on: '2026-12-08', amount: 5000, adjustment_only: true }] }
        expect(describeAdvanceLine({ kind: 'adjustment', amount: -5000, detail: used }).status)
            .toBe('Fully adjusted — Advance adjusted entry of 08 Dec 2026 ₹5,000.00')
    })

    it('gives a reversed entry no status', () => {
        expect(describeLine({ kind: 'reversed', amount: 20000, detail: { ...base, confirmed_balance: '20000.00' } }).status).toBeUndefined()
    })

    it('names the reconciliation entries a payment paid and used', () => {
        const detail = {
            paid_on: '2026-12-08', amount_paid: 3000, tds_amount: 0, payment_method: 'NEFT', bank: 'Kotak Mahindra',
            paid_against: [{ job_card_number: 3412, amount: 6000 }, { adjustment_id: 'a1', as_of: '2026-12-07', amount: 2000 }],
            advances_used: [{ adjustment_id: 'a2', as_of: '2026-12-01', amount: 5000 }],
        }
        expect(describeLine({ kind: 'payment', amount: -3000, detail }).status)
            .toBe('Against Job card #3412 ₹6,000.00 · Reconciliation of 07 Dec 2026 ₹2,000.00 · reconciliation of 01 Dec 2026 ₹5,000.00 used')
    })
})

describe('balances in words, never with a minus sign (MAIN-210)', () => {
    it('reads a balance in the company\'s favour by whose it is', () => {
        expect(fmtBalance(-750.5, 'supplier')).toBe('₹750.50 in credit')
        expect(fmtBalance('-5000.00', 'person')).toBe('₹5,000.00 held')
    })

    it('leaves zero and what the company owes as a plain amount', () => {
        expect(fmtBalance(0, 'supplier')).toBe('₹0.00')
        expect(fmtBalance(-0.001, 'person')).toBe('₹0.00')
        expect(fmtBalance(3200, 'supplier')).toBe('₹3,200.00')
        expect(fmtBalance(null, 'person')).toBe('—')
    })

    it("words a supplier's reconciliation line the same way", () => {
        const detail = { as_of: '2026-12-07', confirmed_against: 'Vendor statement', system_balance: '0.00', confirmed_balance: '-750.50', reason: 'Overpaid', created_by: 'Vijay' }
        const sub = describeLine({ kind: 'adjustment', amount: -750.5, detail }).sub
        expect(sub).toBe('As of 07 Dec 2026 · app showed ₹0.00 · confirmed ₹750.50 in credit · Overpaid · by Vijay')
        expect(sub).not.toContain('-')
    })
})

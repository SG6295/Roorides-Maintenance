import { describe, it, expect } from 'vitest'
import {
    canSeeCosts,
    rupees,
    jobCardValueLabel,
    jobCardValueBasis,
    needsPriceError,
    priceFormError,
    transferQuoteError,
    gstRowLabel,
    transferGstText,
    NO_BILL_GST_LABEL,
} from '../jobCardValue'

describe('canSeeCosts', () => {
    it('is exec, super_admin and finance only', () => {
        expect(canSeeCosts('maintenance_exec')).toBe(true)
        expect(canSeeCosts('super_admin')).toBe(true)
        expect(canSeeCosts('finance')).toBe(true)
        expect(canSeeCosts('mechanic')).toBe(false)
        expect(canSeeCosts('supervisor')).toBe(false)
        expect(canSeeCosts(undefined)).toBe(false)
    })
})

describe('jobCardValueLabel', () => {
    it('shows the value, including zero', () => {
        expect(jobCardValueLabel({ type: 'InHouse', value: 1234.5 })).toEqual({ text: '₹1,234.50', muted: false })
        expect(jobCardValueLabel({ type: 'InHouse', value: 0 })).toEqual({ text: '₹0.00', muted: false })
        expect(jobCardValueLabel({ type: 'Outsource', value: '4500.00' })).toEqual({ text: '₹4,500.00', muted: false })
    })

    it('says why there is no value', () => {
        expect(jobCardValueLabel({ type: 'Outsource', value: null }).text).toBe('Invoice pending')
        expect(jobCardValueLabel({ type: 'InHouse', value: null }).text).toBe('Price missing')
    })

    it('groups lakhs the Indian way', () => {
        expect(rupees(1234567.8)).toBe('₹12,34,567.80')
    })
})

describe('jobCardValueBasis', () => {
    it('says the card is valued at its own invoice', () => {
        expect(jobCardValueBasis({ type: 'Outsource', value_basis: { kind: 'invoice' } }))
            .toBe('Approved Amount of its invoice')
    })
    it('names the multi-vehicle invoice its lines are on, raised or linked by hand (MAIN-225)', () => {
        expect(jobCardValueBasis({ type: 'Outsource', value_basis: { kind: 'mvi', batch_numbers: [8] } }))
            .toBe('Its lines on multi-vehicle invoice MVI-8')
        expect(jobCardValueBasis({ type: 'Outsource', value_basis: { kind: 'mvi', batch_numbers: [8, 9] } }))
            .toBe('Its lines on multi-vehicle invoices MVI-8, MVI-9')
    })
    it('says when there is no invoice yet', () => {
        expect(jobCardValueBasis({ type: 'Outsource', value_basis: { kind: 'none' } })).toBe('No invoice yet')
    })
    it('keeps the in-house wording', () => {
        expect(jobCardValueBasis({ type: 'InHouse', value_basis: { kind: 'spares' } }))
            .toBe('Spares at first-in-first-out cost, incl. GST')
    })
    it('claims nothing about an outsourced card when the basis is not given', () => {
        expect(jobCardValueBasis({ type: 'Outsource' })).toBe('')
    })
})

describe('needsPriceError', () => {
    it('reads the part from the refusal', () => {
        const error = {
            message: 'No price is recorded for Jack (NVS Travels): …',
            hint: 'PART_NEEDS_PRICE',
            details: '{"part_id" : "p1", "part_name" : "Jack", "unit" : "pcs", "company" : "nvs_travels", "quantity" : 1.00}',
        }
        expect(needsPriceError(error)).toEqual({
            partId: 'p1', partName: 'Jack', unit: 'pcs', company: 'nvs_travels', quantity: 1,
        })
    })

    it('names the part with its code when the refusal carries one (MAIN-196)', () => {
        const error = {
            hint: 'PART_NEEDS_PRICE',
            details: '{"part_id" : "p1", "part_name" : "Jack", "part_code" : 57, "unit" : "pcs", "company" : "nvs_travels", "quantity" : 1.00}',
        }
        expect(needsPriceError(error).partName).toBe('PRT-57 · Jack')
    })

    it('ignores every other error', () => {
        expect(needsPriceError({ message: 'Not enough stock', hint: null })).toBeNull()
        expect(needsPriceError(undefined)).toBeNull()
    })
})

describe('priceFormError', () => {
    it('needs a price of 0 or more and a GST %', () => {
        expect(priceFormError({ unitPrice: '', gstRate: '18' })).toMatch(/price/)
        expect(priceFormError({ unitPrice: '-1', gstRate: '18' })).toMatch(/0 or more/)
        expect(priceFormError({ unitPrice: 'abc', gstRate: '18' })).toMatch(/0 or more/)
        expect(priceFormError({ unitPrice: '10', gstRate: '' })).toMatch(/GST/)
        expect(priceFormError({ unitPrice: '0', gstRate: '0' })).toBeNull()
        expect(priceFormError({ unitPrice: '2205', gstRate: '18' })).toBeNull()
    })
})

describe('transferQuoteError', () => {
    const details = JSON.stringify({
        part_name: '1171 belt', unit: 'pcs', from_company: 'nvs_travels', to_company: 'nvs_travel_solutions',
        quantity: '1.00', own_quantity: '1.00', amount: '505.00', gst: '77.03',
        gst_breakdown: [{ rate: '18.00', before_gst: '427.97', gst: '77.03', incl_gst: '505.00' }],
        job_card_number: 572, vehicle: 'KA51AL3444',
    })

    it('reads the quote of a spare that needs a transfer', () => {
        const q = transferQuoteError({ hint: 'NEEDS_TRANSFER', message: 'needs', details })
        expect(q).toMatchObject({
            changed: false, partName: '1171 belt', fromCompany: 'nvs_travels', toCompany: 'nvs_travel_solutions',
            quantity: 1, ownQuantity: 1, amount: 505, gst: 77.03, jobCardNumber: 572,
        })
        expect(q.gstBreakdown).toEqual([{ rate: 18, beforeGst: 427.97, gst: 77.03, inclGst: 505, noBill: false }])
    })

    it('names the part with its code when the quote carries one (MAIN-196)', () => {
        const withCode = JSON.stringify({ ...JSON.parse(details), part_code: 1 })
        expect(transferQuoteError({ hint: 'NEEDS_TRANSFER', message: 'needs', details: withCode }).partName).toBe('PRT-1 · 1171 belt')
    })

    it('marks a quote that changed since it was confirmed', () => {
        expect(transferQuoteError({ hint: 'TRANSFER_CHANGED', message: 'changed', details }).changed).toBe(true)
    })

    it('is null for other errors or a quote it cannot read', () => {
        expect(transferQuoteError({ hint: 'PART_NEEDS_PRICE', details })).toBeNull()
        expect(transferQuoteError({ hint: 'NEEDS_TRANSFER', details: 'not json' })).toBeNull()
        expect(transferQuoteError({ hint: 'NEEDS_TRANSFER', details: '{}' })).toBeNull()
        expect(transferQuoteError(null)).toBeNull()
    })
})

describe('no-bill GST (MAIN-246)', () => {
    it('labels found stock apart from a 0% bill', () => {
        expect(gstRowLabel({ rate: 28, noBill: false })).toBe('28%')
        expect(gstRowLabel({ rate: 0, noBill: false })).toBe('0%')
        expect(gstRowLabel({ rate: 0, noBill: true })).toBe(NO_BILL_GST_LABEL)
    })
    it('reads the no_bill flag from a quote', () => {
        const details = JSON.stringify({ amount: '3651.76', gst: '0', quantity: '1', gst_breakdown: [
            { rate: 0, no_bill: true, before_gst: 3651.76, gst: 0, incl_gst: 3651.76 }] })
        expect(transferQuoteError({ hint: 'NEEDS_TRANSFER', details }).gstBreakdown[0].noBill).toBe(true)
    })
    it('words a saved transfer for the company ledger', () => {
        expect(transferGstText([{ rate: 18 }])).toBe('GST 18% included')
        expect(transferGstText([{ rate: 0, no_bill: true }])).toBe(NO_BILL_GST_LABEL)
        expect(transferGstText([{ rate: 28 }, { rate: 0, no_bill: true }]))
            .toBe('GST 28% included; found stock: no GST (no bill)')
        expect(transferGstText([])).toBe('')
    })
})

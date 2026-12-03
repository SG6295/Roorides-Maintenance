import { describe, it, expect, vi } from 'vitest'

vi.mock('../../lib/supabase', () => ({ supabase: {} }))

import { legacyInvoiceParams, invoicesHref, tileActive, tileCounts, invoiceExportRows, invoiceReference } from '../invoiceList'
import { parseListState } from '../listQuery'

// MAIN-172 — the Invoices list's address, tiles and export.

describe('legacyInvoiceParams', () => {
    it('leaves an address already in the list format alone', () => {
        expect(legacyInvoiceParams(new URLSearchParams('f.company=nvs_travels&page=2&from=&to='))).toBeNull()
        expect(legacyInvoiceParams(new URLSearchParams(''))).toBeNull()
    })

    it("turns Supplier Ledger's old link into column filters", () => {
        const out = legacyInvoiceParams(new URLSearchParams('fs=New&fs=Hold&co=nvs_travel_solutions'))
        expect(out.toString()).toBe('f.finance_payment_status=New&f.finance_payment_status=Hold&f.company=nvs_travel_solutions')
        const state = parseListState(out, { sort: 'submitted_on', dir: 'desc' })
        expect(state.filters).toEqual({
            finance_payment_status: { values: ['New', 'Hold'] },
            company: { values: ['nvs_travel_solutions'] },
        })
    })

    it('translates every old filter, the page (from 0 to from 1) and keeps the rest', () => {
        const out = legacyInvoiceParams(new URLSearchParams('ps=Approved&pb=Accounts&type=purchase&q=ab&from=2026-11-01&to=2026-11-30&p=2&rows=50'))
        expect(Object.fromEntries(out.entries())).toEqual({
            'f.maintenance_payment_status': 'Approved', 'f.paid_by': 'Accounts', 'f.type': 'purchase',
            q: 'ab', from: '2026-11-01', to: '2026-11-30', page: '3', rows: '50',
        })
        expect(legacyInvoiceParams(new URLSearchParams('p=0')).toString()).toBe('')
    })
})

describe('invoicesHref', () => {
    it('builds the new-format link', () => {
        expect(invoicesHref({ financeStatuses: ['New', 'Hold'], company: 'nvs_travels' }))
            .toBe('/invoices?f.finance_payment_status=New&f.finance_payment_status=Hold&f.company=nvs_travels')
        expect(invoicesHref()).toBe('/invoices')
    })
})

describe('tiles', () => {
    it('is active only when the Finance status filter is exactly its statuses', () => {
        expect(tileActive({ values: ['Resubmitted', 'New'] }, ['New', 'Resubmitted'])).toBe(true)
        expect(tileActive({ values: ['New'] }, ['New', 'Resubmitted'])).toBe(false)
        expect(tileActive(undefined, ['Hold'])).toBe(false)
    })

    it('reads the counts from the summary', () => {
        expect(tileCounts({ new_count: 4, pending_count: 1, hold_count: 0, reject_count: 2, accepted_count: 7 }))
            .toEqual({ newCount: 4, pendingCount: 1, holdCount: 0, rejectCount: 2, acceptedCount: 7 })
        expect(tileCounts(undefined).newCount).toBe(0)
    })
})

describe('invoiceExportRows', () => {
    const jc = {
        invoice_type: 'job_card', company: 'nvs_travels', vehicle: 'KA51AL5240', invoice_no: 'A-77',
        date_of_activity: '2026-11-19', completed_on: '2026-11-20', submitted_on: '2026-11-21',
        invoice_value: 5000, approved_amount: 4500.5, advance_amount: 1000, gst: null,
        finance_payment_status: 'New', job_card: { job_card_number: 3412, invoice_url: 'https://x', supplier: { entity_name: 'HKGN', supplier_number: 5 } },
    }
    const pi = {
        invoice_type: 'refurbishment', company: 'nvs_travel_solutions', invoice_no: 'R-1', gst: 18,
        invoice_value: 118, approved_amount: 118, purchase_invoice: { purchase_number: 257, invoice_number: 'R-1', invoice_file_url: 'https://f', supplier: { entity_name: 'Sri Ram' } },
    }

    it('gives every column, with discount and payable in rupees', () => {
        const [a, b] = invoiceExportRows([jc, pi])
        expect(a).toMatchObject({
            Type: 'Job card', Reference: '#3412', Vehicle: 'KA51AL5240', 'Supplier Code': 'SUP-5', Supplier: 'HKGN', 'Invoice Link': 'https://x',
            'Activity Date': '19 Nov 2026', GST: 'Not recorded', Discount: 499.5, Approved: 4500.5, Payable: 3500.5,
        })
        expect(b).toMatchObject({ Type: 'Refurbishment', Reference: 'PI-257 R-1', Supplier: 'Sri Ram', 'Invoice Link': 'https://f', GST: 18, Payable: 118 })
    })

    it('names a multi-vehicle invoice by its MVI number', () => {
        expect(invoiceReference({ batch_service: { batch_number: 12 } })).toBe('MVI-12')
    })
})

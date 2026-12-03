import { describe, it, expect } from 'vitest'
import {
    describeEntry, owedWording, ledgerTotals, linesInRange,
    companyFromSlug, companyLedgerPath, otherCompany,
    figureAsOf, lastReconciled, lineAmount, isAdjustment, figureInWords, isSigned,
} from '../companyLedger'

// MAIN-156 — how company ledger lines read, from get_company_ledger rows.

const purchase = {
    kind: 'purchase', entry_at: '2026-11-20T06:00:00+00:00', doc_date: '2026-11-18',
    spend: 1180, owed: 0, gst: 180, gst_status: 'claimed',
    detail: { purchase_number: 257, invoice_no: 'INV-9', supplier: 'Sri Ram Auto', supplier_number: 4, finance_status: 'GST reconciled & closed' },
}
const oldPurchase = {
    kind: 'purchase', entry_at: '2026-03-01 10:00:00', doc_date: '2026-03-01',
    spend: 500.5, owed: 0, gst: 76.35, gst_status: 'unknown',
    detail: { purchase_number: 12, invoice_no: 'B-1', supplier: 'Lakshmi Tyres', finance_status: null },
}
const jobCard = {
    kind: 'job_card', entry_at: '2026-11-21T06:00:00+00:00', doc_date: '2026-11-19',
    spend: 4500, owed: 0, gst: null, gst_status: 'not_reconciled',
    detail: { invoice_no: 'A-77', supplier: 'HKGN', supplier_number: 7, job_card_number: 3412, vehicle: 'KA51AL5240' },
}
const mvi = {
    kind: 'multi_vehicle', entry_at: '2026-11-22T06:00:00+00:00', doc_date: '2026-11-22',
    spend: 300, owed: 0, gst: null, gst_status: 'no_gst',
    detail: { invoice_no: 'P-3', supplier: 'Puncher shop', supplier_number: 9, batch_number: 3, vehicle_count: 2 },
}
const sold = {
    kind: 'vehicle_sold', entry_at: '2026-11-24T22:38:00+00:00', doc_date: '2026-11-25',
    spend: 0, owed: 1200000, gst: 183050.85, gst_status: 'inter_company',
    detail: { vehicle: 'KA01AU2250', other_company: 'nvs_travel_solutions', gst_percent: 18, performed_by: 'Finance One' },
}
const bought = {
    kind: 'vehicle_bought', entry_at: '2026-11-24T22:33:00+00:00', doc_date: '2026-11-25',
    spend: 0, owed: -1250000.5, gst: 273437.61, gst_status: 'inter_company',
    detail: { vehicle: 'KA01AU2250', other_company: 'nvs_travels', gst_percent: 28, performed_by: 'Finance One' },
}

describe('describeEntry', () => {
    it('links a purchase to its PI page and gives the bill date', () => {
        expect(describeEntry(purchase)).toEqual({
            title: 'INV-9 · SUP-4 · Sri Ram Auto',
            sub: 'Bill dated 18 Nov 2026',
            link: { to: '/inventory?tab=history&invoice=PI-257', label: 'PI-257' },
        })
    })

    it('says an old purchase never went to finance', () => {
        expect(describeEntry(oldPurchase).sub).toBe('Bill dated 01 Mar 2026 · Recorded before purchases went to finance')
    })

    it('gives a typed-only supplier the code NA (MAIN-196)', () => {
        expect(describeEntry(oldPurchase).title).toBe('B-1 · NA · Lakshmi Tyres')
    })

    it('links a job card invoice to its job card', () => {
        const d = describeEntry(jobCard)
        expect(d.link).toEqual({ to: '/job-cards/3412', label: 'Job card 3412' })
        expect(d.sub).toBe('KA51AL5240 · Work on 19 Nov 2026')
    })

    it('links a multi-vehicle invoice to its MVI page', () => {
        const d = describeEntry(mvi)
        expect(d.link).toEqual({ to: '/multi-vehicle-invoices/MVI-3', label: 'MVI-3' })
        expect(d.sub).toBe('2 vehicles · Work on 22 Nov 2026')
    })

    it('names the other company on a vehicle sale, either way round', () => {
        expect(describeEntry(sold).title).toBe('KA01AU2250 sold to NVS Travel Solutions Pvt Ltd')
        expect(describeEntry(bought).title).toBe('KA01AU2250 bought from NVS Travels')
        expect(describeEntry(sold).sub).toBe('GST 18% included · Recorded by Finance One')
    })
})

describe('owedWording', () => {
    it('reads from the ledger company’s side', () => {
        expect(owedWording(50000.5, 'nvs_travels')).toBe('Pvt Ltd owes NVS Travels')
        expect(owedWording(-50000.5, 'nvs_travel_solutions')).toBe('Pvt Ltd owes NVS Travels')
        expect(owedWording(-10, 'nvs_travels')).toBe('NVS Travels owes Pvt Ltd')
    })

    it('treats less than a paisa as nothing owed', () => {
        expect(owedWording(0.001, 'nvs_travels')).toBe('Nothing owed')
        expect(owedWording(null, 'nvs_travels')).toBe('Nothing owed')
    })
})

describe('ledgerTotals', () => {
    it('keeps spend and owed apart — a vehicle bought is owed, not spent', () => {
        const t = ledgerTotals([bought, sold])
        expect(t.spent).toBe(0)
        expect(t.owed).toBe(-50000.5)
    })

    it('adds money exactly, in paise', () => {
        const t = ledgerTotals([{ ...purchase, spend: 0.1, gst: 0.1 }, { ...purchase, spend: 0.2, gst: 0.2 }])
        expect(t.spent).toBe(0.3)
        expect(t.gst).toBe(0.3)
    })

    it('splits GST by status and counts the invoices whose GST is not recorded', () => {
        const t = ledgerTotals([purchase, oldPurchase, jobCard, mvi, sold])
        expect(t.spent).toBe(6480.5)
        expect(t.gst).toBe(183307.2)
        expect(t.spendGst).toBe(256.35)
        expect(t.gstByStatus).toEqual({
            claimed: 180, no_gst: 0, not_reconciled: 0, unknown: 76.35, inter_company: 183050.85,
        })
        expect(t.gstNotRecorded).toBe(2)
        expect(t.gstNotRecordedAmount).toBe(4800)
        expect(t.count).toBe(5)
    })
})

describe('linesInRange', () => {
    // Mid-day timestamps, so the day is the same in IST and in UTC (where CI runs).
    it('keeps entries recorded between the two days, either end optional', () => {
        expect(linesInRange([purchase, jobCard, mvi], '2026-11-21', '2026-11-21')).toEqual([jobCard])
        expect(linesInRange([purchase, jobCard, mvi], '', '2026-11-20')).toEqual([purchase])
        expect(linesInRange([purchase, jobCard, mvi], '2026-11-21', '')).toEqual([jobCard, mvi])
        expect(linesInRange([purchase, jobCard], '', '')).toHaveLength(2)
    })
})

describe('addresses', () => {
    it('maps slugs to companies and back', () => {
        expect(companyFromSlug('nvs-travel-solutions')).toBe('nvs_travel_solutions')
        expect(companyFromSlug('unknown')).toBeNull()
        expect(companyLedgerPath('nvs_travels')).toBe('/company-ledger/nvs-travels')
        expect(otherCompany('nvs_travels')).toBe('nvs_travel_solutions')
    })
})

// MAIN-163 — reconciliation adjustments.

const spentAdj = {
    kind: 'adjustment', entry_at: '2026-11-22T18:29:59.999+00:00', doc_date: '2026-11-22',
    spend: 50, owed: 0, gst: null, gst_status: 'adjustment',
    detail: {
        balance: 'spent', amount: 50, as_of: '2026-11-22', confirmed_against: 'Tally',
        system_balance: 5980.5, confirmed_balance: 6030.5, reason: 'Freight bill', created_by: 'vijay',
    },
}
const owedAdjReversed = {
    kind: 'reversed_adjustment', entry_at: '2026-11-23T10:00:00+00:00', doc_date: '2026-11-23',
    spend: 0, owed: 0, gst: null, gst_status: 'adjustment',
    detail: {
        balance: 'owed', amount: -500, as_of: '2026-11-23', confirmed_against: 'Tally',
        system_balance: 0, confirmed_balance: -500, reason: 'Typo', created_by: 'vijay',
        reversed_by: 'Soukhya', reverse_reason: 'Wrong tab',
    },
}

describe('reconciliation adjustments', () => {
    it('reads as the figure reconciled, with both figures and who', () => {
        const { title, sub, link } = describeEntry(spentAdj, 'nvs_travels')
        expect(title).toBe('Spent to date reconciled with Tally')
        expect(sub).toContain('As of 22 Nov 2026')
        expect(sub).toContain('Tally ₹6,030.50, app ₹5,980.50')
        expect(sub).toContain('Recorded by vijay')
        expect(link).toBeNull()
    })

    it('words an Owed figure from the ledger company side, and shows a reversal', () => {
        const { sub } = describeEntry(owedAdjReversed, 'nvs_travels')
        expect(sub).toContain('Tally ₹500.00 (NVS Travels owes Pvt Ltd)')
        expect(sub).toContain('app ₹0.00 (nothing owed)')
        expect(sub).toContain('Reversed by Soukhya: Wrong tab')
    })

    it('shows the signed adjustment amount', () => {
        expect(lineAmount(spentAdj)).toBe(50)
        expect(lineAmount(owedAdjReversed)).toBe(-500)
        expect(lineAmount(purchase)).toBe(1180)
        expect(lineAmount(bought)).toBe(1250000.5)
        expect(isAdjustment(purchase)).toBe(false)
    })

    it('keeps adjustments out of the GST figures but in Spent', () => {
        const t = ledgerTotals([purchase, jobCard, spentAdj, owedAdjReversed])
        expect(t.spent).toBe(5730)
        expect(t.gstNotRecorded).toBe(1)
        expect(t.spendGst).toBe(180)
    })

    it('works out a figure at the end of an IST day', () => {
        const lines = [purchase, jobCard, mvi, spentAdj, bought, sold]
        // spentAdj sits at 23:59:59 IST on 22 Nov; purchase on 20 Nov, job card 21 Nov, MVI 22 Nov.
        expect(figureAsOf(lines, 'spent', '2026-11-21')).toBe(568000)
        expect(figureAsOf(lines, 'spent', '2026-11-22')).toBe(603000)
        // Both sales fall on 25 Nov IST.
        expect(figureAsOf(lines, 'owed', '2026-11-24')).toBe(0)
        expect(figureAsOf(lines, 'owed', '2026-11-25')).toBe(-5000050)
    })

    it('finds the latest active reconciliation of each figure', () => {
        expect(lastReconciled([spentAdj, owedAdjReversed], 'spent')).toBe('2026-11-22')
        expect(lastReconciled([spentAdj, owedAdjReversed], 'owed')).toBeNull()
    })

    it('words an owed figure', () => {
        expect(figureInWords(250, 'nvs_travels')).toBe('₹250.00 (Pvt Ltd owes NVS Travels)')
        expect(figureInWords(0, 'nvs_travels')).toBe('₹0.00 (nothing owed)')
    })
})

// MAIN-159 — spare transfers move both Spent and Owed, signed; a reversal is its own line.
describe('spare transfers', () => {
    const detail = {
        job_card_number: 572, vehicle: 'KA51AL3444', part: '1171 belt', unit: 'pcs', quantity: 1, amount: 505,
        gst_breakdown: [{ rate: 18, before_gst: 427.97, gst: 77.03, incl_gst: 505 }],
        other_company: 'nvs_travels', posted_at: '2026-11-25T06:00:00+00:00', posted_by: 'Exec', reversed_by: 'Exec',
    }
    const transferIn = {
        kind: 'spare_transfer_in', entry_at: '2026-11-25T06:00:00+00:00',
        spend: 505, owed: -505, gst: 77.03, gst_status: 'inter_company', detail,
    }
    const reversedIn = {
        ...transferIn, kind: 'spare_transfer_in_reversed', entry_at: '2026-11-26T06:00:00+00:00',
        spend: -505, owed: 505, gst: -77.03,
    }

    it('reads the part, the other company and the job card', () => {
        const e = describeEntry(transferIn, 'nvs_travel_solutions')
        expect(e.title).toBe('1171 belt × 1 pcs from NVS Travels')
        expect(e.sub).toBe('KA51AL3444 · GST 18% included · Transferred by Exec')
        expect(e.link).toEqual({ to: '/job-cards/572', label: 'Job card 572' })

        const out = describeEntry({ ...transferIn, kind: 'spare_transfer_out', detail: { ...detail, other_company: 'nvs_travel_solutions' } }, 'nvs_travels')
        expect(out.title).toBe('1171 belt × 1 pcs to NVS Travel Solutions Pvt Ltd')

        const rev = describeEntry(reversedIn, 'nvs_travel_solutions')
        expect(rev.title).toBe('1171 belt × 1 pcs from NVS Travels — reversed')
        expect(rev.sub).toContain('Spare removed by Exec (transferred 25 Nov 2026)')
    })

    it('shows its effect on spending, signed', () => {
        expect(lineAmount(transferIn)).toBe(505)
        expect(lineAmount({ ...transferIn, spend: -505 })).toBe(-505)
        expect(isAdjustment(transferIn)).toBe(false)
    })

    it('moves spending, owed and GST, and a reversal undoes it', () => {
        const t = ledgerTotals([transferIn])
        expect(t.spent).toBe(505)
        expect(t.owed).toBe(-505)
        expect(t.spendGst).toBe(77.03)
        const both = ledgerTotals([transferIn, reversedIn])
        expect([both.spent, both.owed, both.spendGst]).toEqual([0, 0, 0])
    })

    it('still leaves the GST on a vehicle sale out of spending', () => {
        const sale = { kind: 'vehicle_sold', spend: 0, owed: 1000, gst: 152.54, gst_status: 'inter_company' }
        const t = ledgerTotals([transferIn, sale])
        expect(t.spendGst).toBe(77.03)
        expect(t.gstByStatus.inter_company).toBe(229.57)
    })
})

// MAIN-160 — backfilled spare transfers, and invoice transfers for job card invoices from
// before go-live that stayed with NVS Travels on a Pvt Ltd card.
describe('backfilled and invoice transfers', () => {
    it('says a backfilled spare transfer was used before transfers were recorded', () => {
        const line = {
            kind: 'spare_transfer_in', entry_at: '2026-06-01T06:00:00+00:00',
            spend: 120, owed: -120, gst: 18.31, gst_status: 'inter_company',
            detail: {
                job_card_number: 410, vehicle: 'KA51AL5680', part: 'Engine oil', unit: 'L', quantity: 2, amount: 120,
                gst_breakdown: [{ rate: 18, before_gst: 101.69, gst: 18.31, incl_gst: 120 }],
                other_company: 'nvs_travels', source: 'backfill', posted_by: null,
            },
        }
        expect(describeEntry(line, 'nvs_travel_solutions').sub)
            .toBe('KA51AL5680 · GST 18% included · Used before transfers were recorded')
    })

    const detail = { invoice_no: 'B-77', supplier: 'HKGN', supplier_number: 7, job_card_number: 1838, vehicle: 'KA51AJ3479', other_company: 'nvs_travels' }
    const invIn = { kind: 'invoice_transfer_in', entry_at: '2026-11-26T06:00:00+00:00', spend: 170, owed: -170, gst: null, gst_status: 'inter_company', detail }
    const invOut = { ...invIn, kind: 'invoice_transfer_out', spend: -170, owed: 170, detail: { ...detail, other_company: 'nvs_travel_solutions' } }

    it('reads the invoice, the other company and the job card', () => {
        const e = describeEntry(invIn, 'nvs_travel_solutions')
        expect(e.title).toBe('Job card invoice B-77 · SUP-7 · HKGN from NVS Travels')
        expect(e.sub).toBe('KA51AJ3479 · Billed to NVS Travels before go-live')
        expect(e.link).toEqual({ to: '/job-cards/1838', label: 'Job card 1838' })
        const out = describeEntry(invOut, 'nvs_travels')
        expect(out.title).toBe('Job card invoice B-77 · SUP-7 · HKGN to NVS Travel Solutions Pvt Ltd')
        expect(out.sub).toBe('KA51AJ3479 · Billed to NVS Travels before go-live')
    })

    it('shows its effect on spending, signed, and moves both figures', () => {
        expect(isSigned(invOut)).toBe(true)
        expect(lineAmount(invOut)).toBe(-170)
        expect(lineAmount(invIn)).toBe(170)
        const invoice = { kind: 'job_card', spend: 170, owed: 0, gst: null, gst_status: 'not_reconciled', detail: {} }
        const t = ledgerTotals([invoice, invOut])
        expect([t.spent, t.owed]).toEqual([0, 170])
    })
})

// MAIN-187 — the other company's scrap used on a refurbishment: moves both figures,
// signed, like a spare transfer, and links to the refurbishment invoice.
describe('scrap transfers', () => {
    const detail = {
        purchase_number: 267, part: 'Battery Cable', unit: 'pcs', quantity: 2, amount: 540.02, gst_rate: 18,
        other_company: 'nvs_travels', posted_by: 'Darryl',
    }
    const scrapIn = { kind: 'scrap_transfer_in', entry_at: '2026-12-01T06:00:00+00:00', spend: 540.02, owed: -540.02, gst: 82.38, gst_status: 'inter_company', detail }
    const scrapOut = { ...scrapIn, kind: 'scrap_transfer_out', spend: -540.02, owed: 540.02, gst: -82.38, detail: { ...detail, other_company: 'nvs_travel_solutions' } }

    it('reads the part, the other company and the refurbishment', () => {
        const e = describeEntry(scrapIn, 'nvs_travel_solutions')
        expect(e.title).toBe('Scrap Battery Cable × 2 pcs from NVS Travels')
        expect(e.sub).toBe('Used on a refurbishment · GST 18% included · Transferred by Darryl')
        expect(e.link).toEqual({ to: '/inventory?tab=history&invoice=PI-267', label: 'PI-267' })
        expect(describeEntry(scrapOut, 'nvs_travels').title).toBe('Scrap Battery Cable × 2 pcs to NVS Travel Solutions Pvt Ltd')
    })

    it('is signed and moves spending, owed and GST', () => {
        expect(isSigned(scrapIn)).toBe(true)
        expect(lineAmount(scrapOut)).toBe(-540.02)
        const t = ledgerTotals([scrapIn])
        expect([t.spent, t.owed, t.spendGst]).toEqual([540.02, -540.02, 82.38])
    })
})

import { partLabel } from './codeLabels'

/**
 * Job card value and spare cost (MAIN-158).
 *
 * The database works both out — public.job_card_value(job_cards) and
 * public.spare_cost(issue_parts), read as PostgREST computed fields — and returns them only
 * to maintenance exec, super_admin and finance. This file only words them.
 */

export const COST_VIEWER_ROLES = ['maintenance_exec', 'super_admin', 'finance']

export const canSeeCosts = role => COST_VIEWER_ROLES.includes(role)

export const rupees = v =>
    `₹${Number(v).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

/**
 * What to show for a job card's value.
 * In-house: its spares at first-in-first-out cost incl. GST (₹0.00 with none; NULL means a
 * spare has no price). Outsourced: the invoice's Approved Amount, or the multi-vehicle
 * invoice lines linked to it; NULL means no invoice yet.
 */
export function jobCardValueLabel(jobCard) {
    const v = jobCard?.value
    if (v !== null && v !== undefined) return { text: rupees(v), muted: false }
    return jobCard?.type === 'Outsource'
        ? { text: 'Invoice pending', muted: true }
        : { text: 'Price missing', muted: true }
}

/**
 * Where a job card's value comes from (MAIN-225). The database says which case applies
 * (job_card_value_basis: kind invoice / mvi / none / spares, with the MVI numbers) — in the
 * job card list rows and on the job card page — so the words follow the value's own rule.
 */
export function jobCardValueBasis(jobCard) {
    const basis = jobCard?.value_basis
    switch (basis?.kind) {
        case 'invoice': return 'Approved Amount of its invoice'
        case 'mvi': {
            const numbers = (basis.batch_numbers ?? []).map(n => `MVI-${n}`)
            return numbers.length > 1
                ? `Its lines on multi-vehicle invoices ${numbers.join(', ')}`
                : `Its lines on multi-vehicle invoice ${numbers[0] ?? ''}`.trim()
        }
        case 'none': return 'No invoice yet'
        case 'spares': return 'Spares at first-in-first-out cost, incl. GST'
        default:
            return jobCard?.type === 'Outsource' ? '' : 'Spares at first-in-first-out cost, incl. GST'
    }
}

/**
 * A spare refused because some of its part's stock has no price (HINT PART_NEEDS_PRICE).
 * Returns { partId, partName, unit, company, quantity } from the error's detail, or null.
 */
export function needsPriceError(error) {
    if (error?.hint !== 'PART_NEEDS_PRICE') return null
    try {
        const d = JSON.parse(error.details)
        return {
            partId: d.part_id,
            partName: partLabel(d.part_name, d.part_code),
            unit: d.unit,
            company: d.company,
            quantity: Number(d.quantity),
        }
    } catch {
        return { partId: null, partName: null, unit: null, company: null, quantity: null }
    }
}

/** The price form's check. Returns an error message, or null when it can be saved. */
export function priceFormError({ unitPrice, gstRate }) {
    if (unitPrice === '' || unitPrice === null || unitPrice === undefined) return 'Enter the price for one unit.'
    const p = Number(unitPrice)
    if (Number.isNaN(p) || p < 0) return 'Enter a price of 0 or more.'
    if (gstRate === '' || gstRate === null || gstRate === undefined) return 'Choose the GST %.'
    return null
}

/**
 * A spare that needs stock from the other company (MAIN-159): HINT NEEDS_TRANSFER (asked
 * for the first time) or TRANSFER_CHANGED (the confirmed amount no longer matches).
 * Returns the quote from the error's detail — { changed, partName, unit, fromCompany,
 * toCompany, quantity, ownQuantity, amount, gst, gstBreakdown, jobCardNumber, vehicle } —
 * or null. `amount` is what add_spare must be sent back to confirm.
 */
export function transferQuoteError(error) {
    if (error?.hint !== 'NEEDS_TRANSFER' && error?.hint !== 'TRANSFER_CHANGED') return null
    let d
    try {
        d = JSON.parse(error.details)
    } catch {
        return null
    }
    if (d?.amount === undefined || d?.amount === null) return null
    return {
        changed: error.hint === 'TRANSFER_CHANGED',
        message: error.message,
        partName: partLabel(d.part_name, d.part_code),
        unit: d.unit,
        fromCompany: d.from_company,
        toCompany: d.to_company,
        quantity: Number(d.quantity),
        ownQuantity: Number(d.own_quantity ?? 0),
        amount: Number(d.amount),
        gst: Number(d.gst ?? 0),
        gstBreakdown: (d.gst_breakdown ?? []).map(r => ({
            rate: Number(r.rate),
            beforeGst: Number(r.before_gst),
            gst: Number(r.gst),
            inclGst: Number(r.incl_gst),
            noBill: r.no_bill === true,
        })),
        jobCardNumber: d.job_card_number,
        vehicle: d.vehicle,
    }
}

/**
 * Stock found in a stock audit has no bill, so a spare transfer drawing it carries no GST
 * (MAIN-246). Its breakdown row comes as rate 0 with no_bill, kept apart from stock bought
 * on a 0% bill.
 */
export const NO_BILL_GST_LABEL = 'No GST — found in stock audit (no bill)'

/** A transfer quote row's first cell: "28%", or the no-bill label. */
export const gstRowLabel = row => (row.noBill ? NO_BILL_GST_LABEL : `${row.rate}%`)

/** A saved transfer's GST in words, for the company ledger: "GST 18% included". */
export function transferGstText(breakdown) {
    const rows = breakdown ?? []
    const rates = rows.filter(r => !r.no_bill).map(r => `${Number(r.rate)}%`).join(', ')
    const noBill = rows.some(r => r.no_bill)
    if (!rates) return noBill ? NO_BILL_GST_LABEL : ''
    return noBill ? `GST ${rates} included; found stock: no GST (no bill)` : `GST ${rates} included`
}

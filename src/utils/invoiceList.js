/**
 * The Invoices list (MAIN-172): sorted, filtered and paged by the database through
 * get_invoice_list (list_query over invoice_list_rows), with the address format every list
 * shares (listQuery.js).
 */
import { INVOICE_TYPE_LABELS } from '../constants/outsourceInvoices'
import { companyShortLabel } from '../constants/vehicleCompanies'
import { formatBatchNumber } from './batchNumber'
import { formatPurchaseNumber } from './purchaseInvoice'
import { formatAs } from './datetime'
import { toPaise } from './settlement'
import { supplierCode } from './codeLabels'
import { tdsCell } from './tds'

export const INVOICE_LIST_RPC = 'get_invoice_list'
/** Every mutation that touches an invoice already refreshes ['outsource_invoices']. */
export const INVOICE_LIST_KEY = 'outsource_invoices'

/** Newest submitted first — finance's review queue (MAIN-119); no Activity Date range. */
export const INVOICE_LIST_DEFAULTS = Object.freeze({ sort: 'submitted_on', dir: 'desc', from: '', to: '' })

/** The Finance status filter's key, which the summary tiles set. */
export const FINANCE_STATUS_KEY = 'finance_payment_status'

/** Before MAIN-172 each filter had its own parameter; now each is a column filter. */
const LEGACY_FILTERS = {
    ps:   'maintenance_payment_status',
    fs:   'finance_payment_status',
    pb:   'paid_by',
    type: 'type',
    co:   'company',
}

/**
 * An Invoices address in the format used before MAIN-172 (`ps`, `fs`, `pb`, `type`, `co`,
 * and `p` counted from 0), turned into the shared list format — or null when there is
 * nothing to translate. `q`, `rows`, `from` and `to` mean the same in both.
 *
 * @param {URLSearchParams} params
 * @returns {URLSearchParams|null}
 */
export function legacyInvoiceParams(params) {
    const legacy = [...params.keys()].some(k => k in LEGACY_FILTERS || k === 'p')
    if (!legacy) return null
    const out = new URLSearchParams()
    for (const [name, value] of params.entries()) {
        if (name in LEGACY_FILTERS) out.append(`f.${LEGACY_FILTERS[name]}`, value)
        else if (name === 'p') {
            const n = parseInt(value, 10)
            if (Number.isFinite(n) && n > 0) out.set('page', String(n + 1))
        } else out.append(name, value)
    }
    return out
}

/** An Invoices address with these Finance statuses (and company) ticked — Supplier Ledger's link. */
export function invoicesHref({ financeStatuses = [], company } = {}) {
    const p = new URLSearchParams()
    for (const s of financeStatuses) p.append(`f.${FINANCE_STATUS_KEY}`, s)
    if (company) p.append('f.company', company)
    const qs = p.toString()
    return qs ? `/invoices?${qs}` : '/invoices'
}

const sameSet = (a, b) => a.length === b.length && a.every(x => b.includes(x))

/** Whether a tile's statuses are exactly the Finance status filter. */
export function tileActive(spec, statuses) {
    return Array.isArray(spec?.values) && sameSet(spec.values, statuses)
}

/** The tile counts from get_invoice_list's `summary`. */
export function tileCounts(summary) {
    const n = k => Number(summary?.[k] ?? 0)
    return {
        newCount: n('new_count'),
        pendingCount: n('pending_count'),
        holdCount: n('hold_count'),
        rejectCount: n('reject_count'),
        acceptedCount: n('accepted_count'),
    }
}

/** What the Reference column says, as text. */
export function invoiceReference(inv) {
    if (inv.purchase_invoice) {
        return [formatPurchaseNumber(inv.purchase_invoice.purchase_number), inv.purchase_invoice.invoice_number].filter(Boolean).join(' ')
    }
    if (inv.batch_service) return formatBatchNumber(inv.batch_service.batch_number)
    return inv.job_card ? `#${inv.job_card.job_card_number}` : ''
}

const money = v => (v === null || v === undefined || v === '' ? '' : Number(v))
const day = v => formatAs(v, 'dd MMM yyyy', '')

/** Export rows: every column the list can show, for every matching invoice. */
export function invoiceExportRows(rows) {
    return rows.map(inv => {
        const owner = inv.batch_service ?? inv.purchase_invoice ?? inv.job_card
        return {
            'Type':               INVOICE_TYPE_LABELS[inv.invoice_type] ?? inv.invoice_type ?? '',
            'Company':            inv.company ? companyShortLabel(inv.company) : '',
            'Reference':          invoiceReference(inv),
            'Vehicle':            inv.vehicle ?? '',
            'Supplier Code':      owner?.supplier ? supplierCode(owner.supplier.supplier_number) : '',
            'Supplier':           owner?.supplier?.entity_name ?? '',
            'Invoice No':         inv.invoice_no ?? '',
            'Invoice Link':       (inv.purchase_invoice ? inv.purchase_invoice.invoice_file_url : owner?.invoice_url) ?? '',
            'Activity Date':      day(inv.date_of_activity),
            'Completed':          day(inv.completed_on),
            'Invoice Submitted':  day(inv.submitted_on),
            'Paid By':            inv.paid_by ?? '',
            'Invoice Value':      money(inv.invoice_value),
            'GST':                inv.gst == null ? 'Not recorded' : Number(inv.gst),
            // MAIN-234: the discount agreed with the vendor — Bill as printed − Approved, or
            // for an invoice from before, Invoice Value − Approved (invoice_list_rows).
            'Discount':           (toPaise(inv.bill_amount ?? inv.invoice_value ?? 0) - toPaise(inv.approved_amount ?? 0)) / 100,
            'Approved':           money(inv.approved_amount),
            // MAIN-222
            'TDS applicable':     inv.tds_applicable == null ? '' : (inv.tds_applicable ? 'Yes' : 'No'),
            'TDS':                inv.tds_value == null ? tdsCell(inv.tds, { hasLines: Array.isArray(inv.invoice_lines) }).note : Number(inv.tds_value),
            'Advance':            money(inv.advance_amount),
            'Payable':            (toPaise(inv.approved_amount ?? 0) - toPaise(inv.advance_amount ?? 0)) / 100,
            'Maintenance Status': inv.maintenance_payment_status ?? '',
            'Finance Status':     inv.finance_payment_status ?? '',
            'Finance Remark':     inv.finance_remark ?? '',
            'Cancelled':          inv.cancelled ? 'Yes' : '',
        }
    })
}

import { STOCK_COMPANIES, companyLabel, companyShortLabel } from '../constants/vehicleCompanies'
import { formatPurchaseNumber, purchaseInvoicePath } from './purchaseInvoice'
import { formatBatchNumber, batchPath } from './batchNumber'
import { formatAs, toDate } from './datetime'
import { partLabel, supplierLabel } from './codeLabels'

/**
 * The company ledgers (MAIN-156, epic MAIN-154), read from `get_company_ledger` rows.
 *
 * Two running figures, never mixed: `spent_to_date` (purchases and invoices billed to the
 * company, incl. GST) and `owed_balance` (between the two companies — positive means the
 * other company owes this one). A vehicle bought from the other company is owed, not spent.
 * A spare transfer (MAIN-159) moves both: the vehicle's company spends it and owes it, the
 * supplying company's spending goes down by it and it is owed; a reversal is its own line.
 * An invoice transfer (MAIN-160) does the same for a job card invoice from before go-live
 * that stayed with NVS Travels on a card that belongs to the other company.
 */

/** Address slug ↔ company value. `/company-ledger/nvs-travels`. */
const SLUGS = {
    nvs_travels: 'nvs-travels',
    nvs_travel_solutions: 'nvs-travel-solutions',
}

export const LEDGER_COMPANIES = STOCK_COMPANIES.map(c => ({ ...c, slug: SLUGS[c.value] }))

export const companyLedgerPath = company => `/company-ledger/${SLUGS[company] ?? SLUGS.nvs_travels}`

export const companyFromSlug = slug =>
    Object.entries(SLUGS).find(([, s]) => s === slug)?.[0] ?? null

export const otherCompany = company =>
    STOCK_COMPANIES.find(c => c.value !== company)?.value ?? null

export const ENTRY_TAGS = {
    purchase:       { label: 'Purchase',              className: 'bg-blue-100 text-blue-800' },
    refurbishment:  { label: 'Refurbishment',         className: 'bg-teal-100 text-teal-800' },
    job_card:       { label: 'Job card invoice',      className: 'bg-violet-100 text-violet-800' },
    multi_vehicle:  { label: 'Multi-vehicle invoice', className: 'bg-indigo-100 text-indigo-800' },
    vehicle_sold:   { label: 'Vehicle sold',          className: 'bg-emerald-100 text-emerald-800' },
    vehicle_bought: { label: 'Vehicle bought',        className: 'bg-amber-100 text-amber-800' },
    spare_transfer_in:           { label: 'Spare transfer in',           className: 'bg-amber-100 text-amber-800' },
    spare_transfer_out:          { label: 'Spare transfer out',          className: 'bg-emerald-100 text-emerald-800' },
    spare_transfer_in_reversed:  { label: 'Spare transfer in reversed',  className: 'bg-red-100 text-red-800' },
    spare_transfer_out_reversed: { label: 'Spare transfer out reversed', className: 'bg-red-100 text-red-800' },
    scrap_transfer_in:           { label: 'Scrap transfer in',           className: 'bg-amber-100 text-amber-800' },
    scrap_transfer_out:          { label: 'Scrap transfer out',          className: 'bg-emerald-100 text-emerald-800' },
    invoice_transfer_in:         { label: 'Invoice transfer in',         className: 'bg-amber-100 text-amber-800' },
    invoice_transfer_out:        { label: 'Invoice transfer out',        className: 'bg-emerald-100 text-emerald-800' },
    adjustment:          { label: 'Adjustment', className: 'bg-orange-100 text-orange-800' },
    reversed_adjustment: { label: 'Reversed',   className: 'bg-red-100 text-red-800' },
}

/**
 * The two figures a company ledger is reconciled on (MAIN-163), each on its own.
 * `column` is the get_company_ledger field the figure is a running total of.
 */
export const RECONCILE_FIGURES = {
    spent: { label: 'Spent to date',          column: 'spend' },
    owed:  { label: 'Owed between companies', column: 'owed' },
}

/** Whether the GST on an entry was claimed back — from finance's status. */
export const GST_STATUSES = {
    claimed:        { label: 'Claimed',            className: 'text-emerald-700' },
    no_gst:         { label: 'No GST',             className: 'text-gray-600' },
    not_reconciled: { label: 'Not yet reconciled', className: 'text-amber-700' },
    unknown:        { label: 'Unknown',            className: 'text-gray-500' },
    inter_company:  { label: 'Inter-company',      className: 'text-gray-600' },
}

export const isSpend = line => Number(line.spend) !== 0

/** A reconciliation adjustment (MAIN-163), active or reversed. It carries no GST. */
export const isAdjustment = line => line.kind === 'adjustment' || line.kind === 'reversed_adjustment'
/** A spare transfer (MAIN-159) or its reversal: moves both figures, signed. */
export const isSpareTransfer = line => typeof line.kind === 'string' && line.kind.startsWith('spare_transfer_')
/** An invoice transfer (MAIN-160): moves both figures, signed, like a spare transfer. */
export const isInvoiceTransfer = line => line.kind === 'invoice_transfer_in' || line.kind === 'invoice_transfer_out'
/** A scrap transfer (MAIN-187): the other company's scrap used on a refurbishment, signed. */
export const isScrapTransfer = line => line.kind === 'scrap_transfer_in' || line.kind === 'scrap_transfer_out'
/** A line whose Amount is shown with its sign: an adjustment or a transfer. */
export const isSigned = line => isAdjustment(line) || isSpareTransfer(line) || isInvoiceTransfer(line) || isScrapTransfer(line)
/** A vehicle sale between the companies: its GST is not spending. */
const isVehicleSale = line => line.kind === 'vehicle_sold' || line.kind === 'vehicle_bought'
/** A reversed adjustment: shown struck through, adds nothing. */
export const isVoided = line => line.kind === 'reversed_adjustment'

/**
 * The amount a line shows: an adjustment's own (+/−), a spare transfer's effect on this
 * company's spending (+/−), else the spend or the owed amount.
 */
export function lineAmount(line) {
    if (isAdjustment(line)) return Number(line.detail?.amount ?? 0)
    if (isSpareTransfer(line) || isInvoiceTransfer(line) || isScrapTransfer(line)) return Number(line.spend)
    return isSpend(line) ? Number(line.spend) : Math.abs(Number(line.owed))
}
export const entryDay = line => formatAs(line.entry_at, 'yyyy-MM-dd', '')

const IST_DAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' })
/** The IST day (`yyyy-MM-dd`) a line was entered — the clock reconcile_company_ledger cuts off on, whatever the browser's. */
export const entryIstDay = line => {
    const d = toDate(line.entry_at)
    return d ? IST_DAY.format(d) : ''
}

const fmtDay = d => formatAs(d, 'dd MMM yyyy', '')

/** "SUP-5 · Name"; a purchase with only a typed supplier reads "NA · Name" (MAIN-196). */
const supplierOf = d => supplierLabel(d.supplier, d.supplier_number)

/**
 * How a line reads: `title`, a grey `sub` line and `link` ({ to, label }) to its record.
 * `company` is the ledger's, used to word an Owed figure.
 */
export function describeEntry(line, company) {
    const d = line.detail ?? {}
    switch (line.kind) {
        case 'purchase':
        case 'refurbishment':
            return {
                title: [d.invoice_no, supplierOf(d)].filter(Boolean).join(' · '),
                sub: [
                    line.doc_date && `Bill dated ${fmtDay(line.doc_date)}`,
                    !d.finance_status && 'Recorded before purchases went to finance',
                ].filter(Boolean).join(' · '),
                link: d.purchase_number != null
                    ? { to: purchaseInvoicePath(d.purchase_number), label: formatPurchaseNumber(d.purchase_number) }
                    : null,
            }
        case 'job_card':
            return {
                title: [d.invoice_no, supplierOf(d)].filter(Boolean).join(' · '),
                sub: [d.vehicle, line.doc_date && `Work on ${fmtDay(line.doc_date)}`].filter(Boolean).join(' · '),
                link: d.job_card_number != null
                    ? { to: `/job-cards/${d.job_card_number}`, label: `Job card ${d.job_card_number}` }
                    : null,
            }
        case 'multi_vehicle':
            return {
                title: [d.invoice_no, supplierOf(d)].filter(Boolean).join(' · '),
                sub: [
                    d.vehicle_count != null && `${d.vehicle_count} vehicle${Number(d.vehicle_count) === 1 ? '' : 's'}`,
                    line.doc_date && `Work on ${fmtDay(line.doc_date)}`,
                ].filter(Boolean).join(' · '),
                link: d.batch_number != null
                    ? { to: batchPath(d.batch_number), label: formatBatchNumber(d.batch_number) }
                    : null,
            }
        case 'vehicle_sold':
        case 'vehicle_bought': {
            const sold = line.kind === 'vehicle_sold'
            return {
                title: `${d.vehicle} ${sold ? 'sold to' : 'bought from'} ${companyLabel(d.other_company)}`,
                sub: [`GST ${Number(d.gst_percent)}% included`, d.performed_by && `Recorded by ${d.performed_by}`]
                    .filter(Boolean).join(' · '),
                link: null,
            }
        }
        case 'spare_transfer_in':
        case 'spare_transfer_out':
        case 'spare_transfer_in_reversed':
        case 'spare_transfer_out_reversed': {
            const incoming = line.kind.startsWith('spare_transfer_in')
            const reversed = line.kind.endsWith('_reversed')
            const qty = `${Number(d.quantity)} ${d.unit ?? ''}`.trim()
            const rates = (d.gst_breakdown ?? []).map(r => `${Number(r.rate)}%`).join(', ')
            return {
                title: `${partLabel(d.part, d.part_code)} × ${qty} ${incoming ? 'from' : 'to'} ${companyLabel(d.other_company)}${reversed ? ' — reversed' : ''}`,
                sub: [
                    d.vehicle,
                    rates && `GST ${rates} included`,
                    reversed
                        ? [`Spare removed`, d.reversed_by && `by ${d.reversed_by}`, d.posted_at && `(transferred ${fmtDay(d.posted_at)})`].filter(Boolean).join(' ')
                        : d.source === 'backfill'
                            ? 'Used before transfers were recorded'
                            : d.posted_by && `Transferred by ${d.posted_by}`,
                ].filter(Boolean).join(' · '),
                link: d.job_card_number != null
                    ? { to: `/job-cards/${d.job_card_number}`, label: `Job card ${d.job_card_number}` }
                    : null,
            }
        }
        case 'scrap_transfer_in':
        case 'scrap_transfer_out': {
            const incoming = line.kind === 'scrap_transfer_in'
            const qty = `${Number(d.quantity)} ${d.unit ?? ''}`.trim()
            return {
                title: `Scrap ${partLabel(d.part, d.part_code)} × ${qty} ${incoming ? 'from' : 'to'} ${companyLabel(d.other_company)}`,
                sub: [
                    'Used on a refurbishment',
                    d.gst_rate != null && `GST ${Number(d.gst_rate)}% included`,
                    d.posted_by && `Transferred by ${d.posted_by}`,
                ].filter(Boolean).join(' · '),
                link: d.purchase_number != null
                    ? { to: purchaseInvoicePath(d.purchase_number), label: formatPurchaseNumber(d.purchase_number) }
                    : null,
            }
        }
        case 'invoice_transfer_in':
        case 'invoice_transfer_out': {
            const incoming = line.kind === 'invoice_transfer_in'
            const billedTo = incoming ? d.other_company : company
            return {
                title: `Job card invoice ${[d.invoice_no, supplierOf(d)].filter(Boolean).join(' · ')} ${incoming ? 'from' : 'to'} ${companyLabel(d.other_company)}`,
                sub: [d.vehicle, billedTo && `Billed to ${companyLabel(billedTo)} before go-live`]
                    .filter(Boolean).join(' · '),
                link: d.job_card_number != null
                    ? { to: `/job-cards/${d.job_card_number}`, label: `Job card ${d.job_card_number}` }
                    : null,
            }
        }
        case 'adjustment':
        case 'reversed_adjustment': {
            const figure = RECONCILE_FIGURES[d.balance]
            const show = v => d.balance === 'owed' ? figureInWords(v, company) : fmtRupees(v)
            const base = [
                `As of ${fmtDay(d.as_of)}`,
                `${d.confirmed_against ?? 'Tally'} ${show(d.confirmed_balance)}, app ${show(d.system_balance)}`,
                d.reason,
                d.created_by && `Recorded by ${d.created_by}`,
            ].filter(Boolean).join(' · ')
            return {
                title: `${figure?.label ?? d.balance} reconciled with ${d.confirmed_against ?? 'Tally'}`,
                sub: line.kind === 'reversed_adjustment'
                    ? `${base}. Reversed${d.reversed_by ? ` by ${d.reversed_by}` : ''}: ${d.reverse_reason ?? ''}`
                    : base,
                link: null,
            }
        }
        default:
            return { title: line.kind, sub: '', link: null }
    }
}

/**
 * The owed-between-companies figure in words, from `company`'s side:
 * "Pvt Ltd owes NVS Travels", "NVS Travels owes Pvt Ltd" or "Nothing owed".
 */
export function owedWording(balance, company) {
    const n = Math.round(Number(balance ?? 0) * 100)
    if (n === 0) return 'Nothing owed'
    const us = companyShortLabel(company)
    const them = companyShortLabel(otherCompany(company))
    return n > 0 ? `${them} owes ${us}` : `${us} owes ${them}`
}

const paise = v => Math.round(Number(v ?? 0) * 100)

const fmtRupees = v => `₹${(paise(v) / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

/** An Owed figure with its direction: "₹500.00 (Pvt Ltd owes NVS Travels)". */
export function figureInWords(value, company) {
    const n = paise(value)
    if (n === 0 || !company) return n === 0 ? `${fmtRupees(0)} (nothing owed)` : fmtRupees(value)
    return `${fmtRupees(Math.abs(n) / 100)} (${owedWording(value, company)})`
}

/**
 * The app's figure (`spent` or `owed`, MAIN-163) at the end of an IST day, in paise — what
 * reconcile_company_ledger freezes (it recomputes it when posting). Reversed adjustments
 * already add nothing.
 */
export function figureAsOf(lines, balance, day) {
    const column = RECONCILE_FIGURES[balance]?.column
    if (!column) return 0
    return lines.reduce((sum, l) => (entryIstDay(l) <= day ? sum + paise(l[column]) : sum), 0)
}

/** The latest as-of date an active adjustment reconciled `balance` to, or null. */
export function lastReconciled(lines, balance) {
    return lines
        .filter(l => l.kind === 'adjustment' && l.detail?.balance === balance)
        .reduce((latest, l) => (!latest || l.detail.as_of > latest ? l.detail.as_of : latest), null)
}

/**
 * Totals over the given lines, added in paise so they are exact:
 * spent, the net owed between the companies over these lines, GST in all, on spending
 * alone, and per status
 * (lines whose GST is not recorded are counted, not added), and how many lines there are.
 */
export function ledgerTotals(lines) {
    const gstByStatus = Object.fromEntries(Object.keys(GST_STATUSES).map(k => [k, 0]))
    let spent = 0, owed = 0, gst = 0, saleGst = 0, gstNotRecorded = 0, gstNotRecordedAmount = 0
    for (const l of lines) {
        spent += paise(l.spend)
        owed += paise(l.owed)
        // An adjustment moves a figure but has no GST, and is not an invoice missing one.
        if (isAdjustment(l)) continue
        if (l.gst == null) {
            gstNotRecorded += 1
            gstNotRecordedAmount += paise(l.spend)
        } else {
            gst += paise(l.gst)
            if (isVehicleSale(l)) saleGst += paise(l.gst)
            if (l.gst_status in gstByStatus) gstByStatus[l.gst_status] += paise(l.gst)
        }
    }
    return {
        spent: spent / 100,
        owed: owed / 100,
        gst: gst / 100,
        // GST on spending only — the GST on a vehicle sale is not spending; a spare
        // transfer's moves with its spending (MAIN-159).
        spendGst: (gst - saleGst) / 100,
        gstByStatus: Object.fromEntries(Object.entries(gstByStatus).map(([k, v]) => [k, v / 100])),
        gstNotRecorded,
        gstNotRecordedAmount: gstNotRecordedAmount / 100,
        count: lines.length,
    }
}

/**
 * Lines entered between two IST days (`yyyy-MM-dd`, either may be blank) — the Indian day,
 * whatever the browser's time zone (MAIN-186).
 */
export const linesInRange = (lines, from, to) =>
    lines.filter(l => {
        const day = entryIstDay(l)
        return (!from || day >= from) && (!to || day <= to)
    })

/**
 * A statement for a period, in bank-statement form (MAIN-186): the running totals as at the
 * start (`opening`, 0 with no start date), every entry in the period oldest first, and the
 * totals after its last entry (`closing`; the opening when there is none). `lines` are
 * get_company_ledger's, in ledger order, whose running totals count from the first entry —
 * so opening + the entries' spend and owed = closing, to the paisa.
 *
 * @returns {{ opening: { spent: number, owed: number }, entries: object[], closing: { spent: number, owed: number } }}
 */
export function companyLedgerStatement(lines, from, to) {
    const totalsAfter = line => ({ spent: Number(line.spent_to_date ?? 0), owed: Number(line.owed_balance ?? 0) })
    const before = from ? lines.filter(l => entryIstDay(l) < from) : []
    const opening = before.length ? totalsAfter(before[before.length - 1]) : { spent: 0, owed: 0 }
    const entries = linesInRange(lines, from, to)
    const closing = entries.length ? totalsAfter(entries[entries.length - 1]) : opening
    return { opening, entries, closing }
}

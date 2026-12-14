import { formatDate } from './datetime'
import { istDayOf } from './maintenanceCost'
import { supplierLabel } from './codeLabels'
import { fmtBalance, invoiceOwner } from './supplierLedger'

/**
 * TDS to pay the government (MAIN-222): how its statement lines read, and its two exports.
 * Lines come from get_tds_statement — tds (owed: an accepted invoice's TDS) | payment |
 * cancelled | adjustment | reversed — in recording order with the running balance.
 */

export const TDS_TAGS = {
    tds:        { label: 'TDS',         className: 'bg-fuchsia-100 text-fuchsia-800' },
    payment:    { label: 'TDS payment', className: 'bg-green-100 text-green-800' },
    cancelled:  { label: 'Cancelled',   className: 'bg-red-100 text-red-800' },
    adjustment: { label: 'Adjustment',  className: 'bg-orange-100 text-orange-800' },
    reversed:   { label: 'Reversed',    className: 'bg-red-100 text-red-800' },
}

export const TDS_RECONCILE_SOURCES = ['Tally', 'TRACES']
const SOURCE_WORDS = { Tally: 'Tally', TRACES: 'TRACES (the TDS portal)' }

const rupees = v => `₹${Number(v ?? 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
const pct = v => `${Number(v)}%`

/** A statement line with its invoice's numbers where LedgerParts' owner link looks for them. */
export const asTdsLine = l => ({ ...l, job_card_number: l.detail?.job_card_number ?? null, batch_number: l.detail?.batch_number ?? null })

/** "Job card #3420 ₹10.00, Reconciliation of 31 Dec 2026 ₹5.00". */
function coveredWords(covered) {
    return (covered ?? []).map(c => (c.adjustment_id
        ? `Reconciliation of ${formatDate(c.as_of)} ${rupees(c.amount)}`
        : `${String(c.ref ?? 'Invoice').replace(/^JC #/, 'Job card #')} ${rupees(c.amount)}`))
        .join(', ')
}

const paidIn = d => (d.paid ? `Paid in the TDS payment of ${formatDate(d.paid_on)} (challan ${d.challan_no})` : null)

/** { title, sub, status, tag } for a line of the TDS statement; the owner link is added by the page. */
export function describeTdsLine(line) {
    const d = line.detail ?? {}
    const tag = TDS_TAGS[line.kind]
    switch (line.kind) {
        case 'tds':
            // The job card comes first (the page's owner link), then who and how much.
            return {
                tag,
                title: '',
                sub: [supplierLabel(d.supplier, d.supplier_number), d.pan ? `PAN ${d.pan}` : 'No PAN recorded', `${pct(d.rate)} of ${rupees(d.labour)} labour`, `due ${formatDate(line.due_date)}`].filter(Boolean).join(' · '),
                status: paidIn(d) ?? 'To pay',
            }
        case 'payment':
        case 'cancelled': {
            const trail = [d.payment_method, d.bank].filter(Boolean).join(' · ')
            if (line.kind === 'cancelled') {
                return {
                    tag,
                    title: [`TDS payment · Challan ${d.challan_no}`, trail, rupees(d.amount)].filter(Boolean).join(' · '),
                    sub: `Cancelled${d.cancelled_by ? ` by ${d.cancelled_by}` : ''}: ${d.cancel_reason ?? ''}`,
                }
            }
            return {
                tag,
                title: [`Challan ${d.challan_no}`, trail].filter(Boolean).join(' · '),
                sub: [`Paid ${formatDate(d.paid_on)}`, d.utr && `UTR ${d.utr}`, d.recorded_by && `recorded by ${d.recorded_by}`].filter(Boolean).join(' · '),
                status: d.covered?.length ? `Against ${coveredWords(d.covered)}` : null,
            }
        }
        case 'adjustment':
        case 'reversed': {
            const base = `As of ${formatDate(d.as_of)} · app showed ${fmtBalance(d.system_balance, 'tds')} · confirmed ${fmtBalance(d.confirmed_balance, 'tds')} · ${d.reason}${d.created_by ? ` · by ${d.created_by}` : ''}`
            return {
                tag,
                title: `Reconciled against ${SOURCE_WORDS[d.confirmed_against] ?? d.confirmed_against}`,
                sub: line.kind === 'reversed' ? `${base}. Reversed${d.reversed_by ? ` by ${d.reversed_by}` : ''}: ${d.reverse_reason ?? ''}` : base,
                status: line.kind === 'adjustment' && Number(line.amount) > 0 ? (paidIn(d) ?? 'To pay') : null,
            }
        }
        default:
            return { tag, title: line.kind, sub: '' }
    }
}

/** The quarter a day falls in, as TDS returns are filed: { from, to } (ISO days). */
export function quarterOf(isoDay) {
    const [y, m] = isoDay.split('-').map(Number)
    const q = Math.floor((m - 1) / 3)
    const start = q * 3 + 1
    const end = start + 2
    const last = new Date(Date.UTC(y, end, 0)).getUTCDate()
    const two = n => String(n).padStart(2, '0')
    return { from: `${y}-${two(start)}-01`, to: `${y}-${two(end)}-${two(last)}` }
}

const inPeriod = (day, from, to) => (!from || day >= from) && (!to || day <= to)
const lineDay = l => istDayOf(l.entry_at)
const money = paise => Math.round(paise) / 100
const toP = v => Math.round(Number(v ?? 0) * 100)

/**
 * The statement export (a bank statement, whatever the screen shows): the balance at the start of
 * `from`, every entry recorded in the period oldest first with the running balance, and the
 * closing balance — opening + the entries = closing, to the paisa. Cancelled and reversed entries
 * are listed and add nothing. Days are Indian.
 */
export function tdsStatementRows(lines, from, to) {
    const before = lines.filter(l => from && lineDay(l) < from)
    const entries = lines.filter(l => inPeriod(lineDay(l), from, to))
    const opening = before.reduce((s, l) => s + (l.counts ? toP(l.amount) : 0), 0)
    let running = opening
    const rows = [{ 'Entered': '', 'Type': '', 'Entry': from ? `Opening balance at the start of ${formatDate(from)}` : 'Opening balance', 'Detail': '', 'Status': '', 'Owed': '', 'Paid': '', 'Balance': money(opening) }]
    for (const l of entries) {
        const { title, sub, status, tag } = describeTdsLine(l)
        const owner = invoiceOwner(asTdsLine(l))?.label
        const amount = toP(l.amount)
        if (l.counts) running += amount
        rows.push({
            'Entered': formatDate(l.entry_at),
            'Type': tag?.label ?? l.kind,
            'Entry': [owner, title].filter(Boolean).join(' · '),
            'Detail': sub,
            'Status': l.counts ? (status ?? '') : 'Not counted',
            'Owed': amount > 0 ? money(amount) : '',
            'Paid': amount < 0 ? money(-amount) : '',
            'Balance': money(running),
        })
    }
    rows.push({ 'Entered': '', 'Type': '', 'Entry': to ? `Closing balance at the end of ${formatDate(to)}` : 'Closing balance', 'Detail': '', 'Status': '', 'Owed': '', 'Paid': '', 'Balance': money(running) })
    return rows
}

/**
 * The TDS return sheet: one row per TDS entry accepted in the period (by the Indian day of
 * acceptance), oldest first, then a total row.
 */
export function tdsReturnRows(lines, from, to) {
    const entries = lines.filter(l => l.kind === 'tds' && inPeriod(l.detail?.accepted_on ?? lineDay(l), from, to))
    const rows = entries.map(l => {
        const d = l.detail ?? {}
        const owner = invoiceOwner(asTdsLine(l))?.label ?? d.ref
        return {
            'Supplier': supplierLabel(d.supplier, d.supplier_number) ?? '',
            'PAN': d.pan ?? 'No PAN recorded',
            'Rate': pct(d.rate),
            'Labour before GST': Number(d.labour),
            'TDS': Number(l.amount),
            'Invoice': d.invoice_no ? `${owner} (${d.invoice_no})` : owner,
            'Invoice date': formatDate(d.invoice_date),
            'Accepted on': formatDate(d.accepted_on),
            'Challan No': d.paid ? d.challan_no : '',
            'Paid on': d.paid ? formatDate(d.paid_on) : '',
        }
    })
    rows.push({
        'Supplier': 'Total', 'PAN': '', 'Rate': '',
        'Labour before GST': money(entries.reduce((s, l) => s + toP(l.detail?.labour), 0)),
        'TDS': money(entries.reduce((s, l) => s + toP(l.amount), 0)),
        'Invoice': '', 'Invoice date': '', 'Accepted on': '', 'Challan No': '', 'Paid on': '',
    })
    return rows
}

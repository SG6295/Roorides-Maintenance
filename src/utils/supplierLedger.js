import { formatBatchNumber } from './batchNumber'
import { formatPurchaseNumber } from './purchaseInvoice'
import { formatDate, formatAs } from './datetime'
import { personName } from '../constants/supplierLedger'
import { supplierLabel } from './codeLabels'
import { toPaise } from './settlement'

/**
 * How ledger lines read (MAIN-119). Supplier lines come from get_supplier_statement
 * (invoice | advance | tds — MAIN-222 | payment | advance_paid | cancelled | adjustment | reversed); a
 * person's from get_advance_statement (advance | repayment | advance_paid | cancelled |
 * adjustment | reversed — the last two since MAIN-179).
 * `detail` carries each kind's own fields. Lines are in recording order, by `entry_at`.
 *
 * MAIN-178: a payment names what it paid (`paid_against`) and the advances it used
 * (`advances_used`); an invoice or a person's advance says how much of it is paid
 * (`paid`, `still_due`); an advance paid ahead (`advance_paid`) how much is `left` and where
 * the rest went (`used_in`). `describe…` returns `status` for those — a short line under
 * the entry.
 */
export const LINE_TAGS = {
    invoice:    { label: 'Invoice',    className: 'bg-blue-100 text-blue-800' },
    advance:    { label: 'Advance',    className: 'bg-violet-100 text-violet-800' },
    // MAIN-222: the TDS kept back from the supplier, to be paid to the government.
    tds:        { label: 'TDS deducted', className: 'bg-fuchsia-100 text-fuchsia-800' },
    payment:    { label: 'Payment',    className: 'bg-green-100 text-green-800' },
    repayment:  { label: 'Repayment',  className: 'bg-green-100 text-green-800' },
    advance_paid: { label: 'Advance paid', className: 'bg-amber-100 text-amber-800' },
    cancelled:  { label: 'Cancelled',  className: 'bg-red-100 text-red-800' },
    adjustment: { label: 'Adjustment', className: 'bg-orange-100 text-orange-800' },
    reversed:   { label: 'Reversed',   className: 'bg-red-100 text-red-800' },
}

/** Cancelled payments and reversed adjustments: shown, struck through, out of every total. */
export const isVoided = line => line.kind === 'cancelled' || line.kind === 'reversed'

const rupees = v => `₹${Number(v ?? 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

/** The job card, multi-vehicle invoice, purchase or refurbishment (MAIN-130) a line belongs to. */
export function invoiceOwner(line) {
    if (line.detail?.purchase_invoice_id) {
        const kind = line.detail.purchase_invoice_kind === 'refurbishment' ? 'Refurbishment' : 'Purchase'
        return {
            label: `${kind} ${formatPurchaseNumber(line.detail.purchase_invoice_number)}`,
            purchaseNumber: line.detail.purchase_invoice_number,
        }
    }
    if (line.job_card_number != null) return { label: `Job card #${line.job_card_number}`, jobCardNumber: line.job_card_number }
    if (line.batch_number != null) return { label: formatBatchNumber(line.batch_number), batchNumber: line.batch_number }
    return null
}

function trail(d) {
    return [d.payment_method, d.bank].filter(Boolean).join(' · ')
}

/** The tag for an "Advance adjusted" entry: a payment or repayment with nothing paid out (MAIN-178). */
/**
 * The ⓘ on the Overdue / Wednesday tiles (MAIN-178): those figures take money not yet tied
 * to an invoice off the earliest-due items, while Record payment shows each item's full
 * amount until that money is ticked against it — so the two can differ.
 */
export const WEDNESDAY_TIP = {
    supplier: 'Each invoice counts the payments recorded against it. Money not yet tied to an invoice — an advance not yet adjusted, or a reconciliation difference — is taken off the earliest-due invoices first. So this can be lower than the Still due shown in Record payment, until that money is ticked against an invoice there.',
    person: 'Each advance counts the repayments recorded against it. Money not yet tied to an advance — given ahead of time, or a reconciliation difference — is taken off the earliest-due advances first. So this can be lower than the Still to repay shown in Record repayment, until that money is ticked against an advance there.',
}

export const ADJUSTED_TAG = { label: 'Advance adjusted', className: 'bg-teal-100 text-teal-800' }

const paidOut = (line, d) => Number(d.amount_paid ?? d.amount ?? -Number(line.amount)) > 0

/** "Job card #3412 ₹30,000.00 · MVI-12 ₹12,500.00 · advance of 03 Dec 2026 ₹4,000.00 used" */
export function paidAgainst(d, advanceWord = 'advance') {
    const parts = (d.paid_against ?? []).map(x => {
        // MAIN-209: a reconciliation entry the company owed, paid like an invoice.
        if (x.adjustment_id) return `Reconciliation of ${formatDate(x.as_of)} ${rupees(x.amount)}`
        const owner = invoiceOwner({
            job_card_number: x.job_card_number,
            batch_number: x.batch_number,
            detail: { purchase_invoice_id: x.purchase_invoice_number != null ? true : null, purchase_invoice_number: x.purchase_invoice_number, purchase_invoice_kind: x.purchase_invoice_kind },
        })
        return `${owner?.label ?? `Invoice ${x.invoice_no ?? ''}`.trim()} ${rupees(x.amount)}`
    })
    for (const a of d.advances_used ?? []) {
        parts.push(a.adjustment_id
            ? `reconciliation of ${formatDate(a.as_of)} ${rupees(a.amount)} used`
            : `${advanceWord} of ${formatDate(a.paid_on)} ${rupees(a.amount)} used`)
    }
    return parts.length ? `Against ${parts.join(' · ')}` : null
}

/** Unpaid / Part paid ₹x of ₹y / Paid — for an invoice line (or a person's advance line). */
function paidStatus(d, payable, [none, part, all]) {
    if (d.still_due == null) return null
    const paid = Number(d.paid ?? 0)
    if (!(Number(payable) > 0)) return null
    if (paid <= 0) return none
    if (Number(d.still_due) > 0) return `${part} ${rupees(paid)} of ${rupees(payable)}`
    return all
}

/** How much of an advance paid ahead is left, and which entries used the rest. */
function advanceStatus(d, entryWord) {
    if (d.left == null) return null
    const left = Number(d.left)
    const uses = (d.used_in ?? []).map(u => `${u.adjustment_only ? 'Advance adjusted entry' : entryWord} of ${formatDate(u.paid_on)} ${rupees(u.amount)}`)
    if (uses.length === 0) return `${rupees(left)} not yet adjusted`
    if (left > 0) return `Adjusted — ${uses.join(', ')}; ${rupees(left)} left`
    return `Fully adjusted — ${uses.join(', ')}`
}

/**
 * How much of a reconciliation entry is settled (MAIN-209): one the company owes reads
 * like an invoice (Unpaid / Part paid / Paid, and in which entries), one in the company's
 * favour like an advance paid ahead (what is left, and which entries used it). Nothing for
 * a reversed entry or one that found no difference.
 */
function reconciliationStatus(d, entryWord, words) {
    if (d.still_due != null) {
        const status = paidStatus(d, d.payable, words)
        const where = (d.paid_in ?? []).map(u => `${u.adjustment_only ? 'Advance adjusted entry' : entryWord} of ${formatDate(u.paid_on)} ${rupees(u.amount)}`)
        return status && where.length ? `${status} — ${where.join(', ')}` : status
    }
    return advanceStatus(d, entryWord)
}

/**
 * Where an invoice's approved value goes: to the supplier, and any advance — to repay
 * the person who paid it, or already paid from a company account.
 */
export function invoiceSplit(d) {
    const advance = Number(d.advance ?? 0)
    // MAIN-222: the TDS on its labour goes to the government, not the supplier.
    const tdsPart = Number(d.tds ?? 0) > 0 ? ` + ${rupees(d.tds)} TDS to the government` : ''
    if (!(advance > 0)) return `${rupees(d.to_supplier)} to the supplier${tdsPart}`
    const advancePart = d.advance_by_person
        ? `${rupees(advance)} advance to repay ${personName(d.paid_by)}`
        : `${rupees(advance)} advance paid from ${d.paid_by}`
    return `${rupees(d.to_supplier)} to the supplier + ${advancePart}${tdsPart}`
}

/** { title, sub } for a supplier statement line; the owner link is added by the page. */
export function describeLine(line) {
    const d = line.detail ?? {}
    switch (line.kind) {
        case 'invoice': {
            const status = paidStatus(d, d.payable, ['Unpaid', 'Part paid', 'Paid'])
            return {
                title: line.invoice_no || 'Invoice',
                sub: `Reached finance ${formatDate(d.submitted_on)} · due ${formatDate(line.due_date)} · ${invoiceSplit(d)}`,
                ...(status && { status }),
            }
        }
        case 'advance':
            return {
                title: `Advance – ${personName(d.paid_by)}`,
                sub: d.advance_by_person
                    ? `Paid to the vendor upfront on ${line.invoice_no || 'the invoice'}; repaid to ${personName(d.paid_by)} under Advances to repay`
                    : `Paid to the vendor upfront on ${line.invoice_no || 'the invoice'} from ${d.paid_by}`,
            }
        case 'tds':
            return {
                title: `${Number(d.rate)}% of ${rupees(d.labour)} labour`,
                sub: `${d.pan ? `PAN ${d.pan}` : 'No PAN recorded'} · to be paid to the government`,
            }
        case 'payment': {
            const out = paidOut(line, d)
            const against = paidAgainst(d)
            return {
                title: out ? `Bill accounted · ${trail(d)}` : 'Advance adjusted — nothing paid out',
                sub: [
                    `${out ? 'Paid' : 'On'} ${formatDate(d.paid_on)}`,
                    Number(d.tds_amount) > 0 ? `${rupees(d.amount_paid)} + ${rupees(d.tds_amount)} TDS` : null,
                    d.utr && `UTR ${d.utr}`,
                    d.recorded_by && `recorded by ${d.recorded_by}`,
                ].filter(Boolean).join(' · '),
                ...(against && { status: against }),
                ...(!out && { tag: ADJUSTED_TAG }),
            }
        }
        case 'advance_paid':
            return {
                title: `Advance paid before the bill · ${trail(d)}`,
                sub: [
                    `Paid ${formatDate(d.paid_on)}`,
                    Number(d.tds_amount) > 0 ? `${rupees(d.amount_paid)} + ${rupees(d.tds_amount)} TDS` : null,
                    d.utr && `UTR ${d.utr}`,
                    d.recorded_by && `recorded by ${d.recorded_by}`,
                ].filter(Boolean).join(' · '),
                status: advanceStatus(d, 'payment'),
            }
        case 'cancelled': {
            const what = d.is_advance ? 'Advance paid before the bill' : paidOut(line, d) ? 'Bill accounted' : 'Advance adjusted'
            return {
                title: [what, trail(d), rupees(Number(d.amount_paid) + Number(d.tds_amount))].filter(Boolean).join(' · '),
                sub: `Cancelled${d.cancelled_by ? ` by ${d.cancelled_by}` : ''}: ${d.cancel_reason ?? ''}`,
            }
        }
        case 'adjustment':
        case 'reversed': {
            const base = `As of ${formatDate(d.as_of)} · app showed ${fmtBalance(d.system_balance, 'supplier')} · confirmed ${fmtBalance(d.confirmed_balance, 'supplier')} · ${d.reason}${d.created_by ? ` · by ${d.created_by}` : ''}`
            const status = line.kind === 'adjustment' ? reconciliationStatus(d, 'payment', ['Unpaid', 'Part paid', 'Paid']) : null
            return {
                title: `Reconciled against ${d.confirmed_against === 'Tally' ? 'Tally' : "the vendor's statement"}`,
                sub: line.kind === 'reversed'
                    ? `${base}. Reversed${d.reversed_by ? ` by ${d.reversed_by}` : ''}: ${d.reverse_reason ?? ''}`
                    : base,
                ...(status && { status }),
            }
        }
        default:
            return { title: line.kind, sub: '' }
    }
}

/** { title, sub } for a line of a person's advances statement. */
export function describeAdvanceLine(line) {
    const d = line.detail ?? {}
    switch (line.kind) {
        case 'advance': {
            const status = paidStatus(d, line.amount, ['Not repaid', 'Part repaid', 'Repaid'])
            return {
                title: `Advance on ${line.invoice_no || 'invoice'} · ${supplierLabel(d.supplier, d.supplier_number) ?? ''}`,
                sub: `Reached finance ${formatDate(line.due_date)} · approved ${rupees(d.approved)}, ${rupees(d.to_supplier)} to the supplier`,
                ...(status && { status }),
            }
        }
        case 'repayment': {
            const out = paidOut(line, d)
            const against = paidAgainst(d, 'money given')
            return {
                title: out ? `Repaid · ${trail(d)}` : 'Advance adjusted — nothing paid out',
                sub: [`${out ? 'Paid' : 'On'} ${formatDate(d.paid_on)}`, d.utr && `UTR ${d.utr}`, d.recorded_by && `recorded by ${d.recorded_by}`].filter(Boolean).join(' · '),
                ...(against && { status: against }),
                ...(!out && { tag: ADJUSTED_TAG }),
            }
        }
        case 'advance_paid':
            return {
                title: `Given ahead of time · ${trail(d)}`,
                sub: [`Paid ${formatDate(d.paid_on)}`, d.utr && `UTR ${d.utr}`, d.recorded_by && `recorded by ${d.recorded_by}`].filter(Boolean).join(' · '),
                status: advanceStatus(d, 'repayment'),
                tag: { label: 'Given ahead', className: 'bg-amber-100 text-amber-800' },
            }
        case 'cancelled': {
            const what = d.is_advance ? 'Given ahead of time' : paidOut(line, d) ? 'Repaid' : 'Advance adjusted'
            return {
                title: [what, trail(d)].filter(Boolean).join(' · '),
                sub: `Cancelled${d.cancelled_by ? ` by ${d.cancelled_by}` : ''}: ${d.cancel_reason ?? ''}`,
            }
        }
        // MAIN-179: a person's balance reconciled. A balance below zero is company money the
        // person holds, said in words, never with a minus sign.
        case 'adjustment':
        case 'reversed': {
            const base = `As of ${formatDate(d.as_of)} · app showed ${owedOrHeld(d.system_balance)} · confirmed ${owedOrHeld(d.confirmed_balance)} · ${d.reason}${d.created_by ? ` · by ${d.created_by}` : ''}`
            const status = line.kind === 'adjustment' ? reconciliationStatus(d, 'repayment', ['Not repaid', 'Part repaid', 'Repaid']) : null
            return {
                title: `Reconciled against ${d.confirmed_against === 'Tally' ? 'Tally' : "the person's statement"}`,
                sub: line.kind === 'reversed'
                    ? `${base}. Reversed${d.reversed_by ? ` by ${d.reversed_by}` : ''}: ${d.reverse_reason ?? ''}`
                    : base,
                ...(status && { status }),
            }
        }
        default:
            return { title: line.kind, sub: '' }
    }
}

/**
 * A ledger balance as it is shown (MAIN-210): never with a minus sign. Below zero is money
 * in the company's favour, said in words — a supplier is "in credit", a person has it
 * "held" (company money with them). Zero and above read as a plain amount.
 * side: 'supplier' | 'person' | 'tds'.
 */
// MAIN-222: TDS paid to the government beyond what was deducted.
export const FAVOUR_WORD = { supplier: 'in credit', person: 'held', tds: 'paid ahead' }
export function fmtBalance(v, side) {
    if (v == null || v === '') return '—'
    const paise = Math.round(Number(v) * 100)
    return paise < 0 ? `${rupees(-paise / 100)} ${FAVOUR_WORD[side]}` : rupees(Math.abs(paise) / 100)   // abs: no "-0.00"
}

/** Shown under a statement's totals when it lists a reconciliation adjustment (MAIN-210). */
export const ADJUSTMENT_TOTALS_NOTE = 'Owed and Paid include reconciliation adjustments: one that raises the balance is under Owed, one that lowers it under Paid.'

/** A person's balance in words: "₹500.00 owed", "₹500.00 held" (company money with them), "₹0.00". */
function owedOrHeld(v) {
    const n = Number(v ?? 0)
    return n < 0 ? `${rupees(-n)} held` : n > 0 ? `${rupees(n)} owed` : rupees(0)
}

/**
 * The confirmed balance of the reconcile form in paise (MAIN-179): typed without a minus
 * sign, with a direction — 'owes' (the company owes, the usual way round) or 'held' (the
 * other way, stored below zero). NaN for anything that is not a plain amount.
 */
export function signedConfirmedPaise(text, direction) {
    const s = String(text ?? '').trim()
    if (s === '') return NaN
    const paise = toPaise(s)
    if (isNaN(paise) || paise === 0) return paise
    return direction === 'held' ? -paise : paise
}

/** Which way a balance in paise runs, in the reconcile form's own two labels. */
export const balanceWords = (paise, labels) => (paise < 0 ? labels.held : labels.owes)

/** The local calendar day a line was recorded on. */
export const entryDay = line => formatAs(line.entry_at, 'yyyy-MM-dd', '')

/**
 * The app's balance at the end of a day — everything recorded up to then — from the
 * statement's running balance. The reconcile form shows it before saving; the database
 * recomputes it when posting.
 */
export function balanceAsOf(lines, isoDate) {
    let balance = 0
    for (const l of lines) {
        if (entryDay(l) > isoDate) break
        balance = Number(l.balance)
    }
    return balance
}

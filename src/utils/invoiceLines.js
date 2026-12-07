import { toPaise, paiseToInput } from './settlement'
import { DEFAULT_GST_RATE, GST_RATES } from '../constants/gstRates'

/**
 * The lines of an outsourced job card's invoice (MAIN-214): the supplier's bill typed line
 * by line, from which the GST summary, the Invoice Value and each work item's cost are
 * worked out. The database holds the same rules in invoice_lines_problem() and
 * job_card_invoice_shares(); these let the form say so before saving.
 *
 * A form line holds what was typed:
 *   { type, partId, description, issueId, hsn, quantity, rate, discount, gstRate, total, entered }
 * `entered` says which of Rate before GST and Line total the exec typed; the other is
 * worked out, in whole paise:
 *   rate entered  → before = Qty × Rate − Discount; GST = before × rate, rounded; total = before + GST
 *   total entered → before = total ÷ (1 + rate), rounded; GST = total − before; Rate = (before + Discount) ÷ Qty
 * A saved line opens as `entered: 'saved'` and shows its saved amounts until a box changes.
 * The saved shape (outsource_invoices.invoice_lines) is in rupees:
 *   { type, part_id, description, issue_id, hsn, quantity, rate, discount, gst_rate, before_gst, gst, total }
 */

export const LINE_TYPES = [
    { value: 'part', label: 'Part' },
    { value: 'labour', label: 'Labour' },
    { value: 'other', label: 'Other' },
]
export const lineTypeLabel = type => LINE_TYPES.find(t => t.value === type)?.label ?? '—'

/** The bill's rounding may be one rupee at most, either way. */
export const MAX_ROUND_OFF_PAISE = 100

const QTY_PATTERN = /^\d{1,7}(\.\d{1,3})?$/
const SIGNED_PATTERN = /^-?\d+(\.\d{1,2})?$/

// Each line has an id that stays with it once saved: its Part line is mirrored as a part
// on the work item under that id, for the scrap decision (MAIN-216).
const newLineId = () => globalThis.crypto.randomUUID()

export function emptyLine() {
    const id = newLineId()
    return {
        id,
        key: id,
        type: 'part', partId: '', description: '', issueId: '', hsn: '',
        quantity: '', rate: '', discount: '', gstRate: String(DEFAULT_GST_RATE), total: '',
        entered: 'rate',
    }
}

const typed = v => String(v ?? '').trim() !== ''

/** True while nothing has been typed on the line (its Type and GST rate start filled). */
export function isLineBlank(line) {
    return !['partId', 'description', 'issueId', 'hsn', 'quantity', 'rate', 'discount', 'total'].some(f => typed(line[f]))
}

/** The lines that count: every one with something typed. */
export const filledLines = lines => (lines ?? []).filter(l => !isLineBlank(l))

/** Thousandths of a unit, or NaN — quantities take three decimals. */
function qtyThousandths(value) {
    const s = String(value ?? '').trim()
    if (!QTY_PATTERN.test(s)) return NaN
    const [whole, frac = ''] = s.split('.')
    return Number(whole) * 1000 + Number(frac.padEnd(3, '0'))
}

/**
 * A line's amounts in paise — { rate, discount, before, gst, total } — or null while its
 * quantity, GST rate or the typed amount is missing or not a number.
 */
export function linePaise(line) {
    if (line.entered === 'saved' && line.saved) return line.saved
    const qty = qtyThousandths(line.quantity)
    const gstRate = Number(line.gstRate)
    const discount = toPaise(line.discount)
    if (Number.isNaN(qty) || qty <= 0 || !typed(line.gstRate) || Number.isNaN(gstRate) || Number.isNaN(discount)) return null
    if (line.entered === 'total') {
        if (!typed(line.total)) return null
        const total = toPaise(line.total)
        if (Number.isNaN(total)) return null
        const before = Math.round(total * 100 / (100 + gstRate))
        return { rate: Math.round((before + discount) * 1000 / qty), discount, before, gst: total - before, total }
    }
    if (!typed(line.rate)) return null
    const rate = toPaise(line.rate)
    if (Number.isNaN(rate)) return null
    const before = Math.round(rate * qty / 1000) - discount
    const gst = Math.round(before * gstRate / 100)
    return { rate, discount, before, gst, total: before + gst }
}

/** What the Rate and Line total boxes show: the typed text, or the worked-out amount. */
export function lineBoxValue(line, field) {
    const typedHere = (field === 'rate' && line.entered === 'rate') || (field === 'total' && line.entered === 'total')
    if (typedHere) return line[field]
    const p = linePaise(line)
    if (!p || p[field] < 0) return ''
    return paiseToInput(p[field])
}

/**
 * A line after a box changed. Typing Rate or Line total makes that one the typed amount;
 * changing anything else on a saved line keeps its rate and works the total out again.
 */
export function changeLine(line, patch) {
    const next = { ...line, ...patch }
    if ('rate' in patch) next.entered = 'rate'
    else if ('total' in patch) next.entered = 'total'
    else if (line.entered === 'saved' && ['quantity', 'discount', 'gstRate'].some(f => f in patch)) {
        next.entered = 'rate'
        next.rate = paiseToInput(line.saved.rate)
    }
    if (next.entered !== 'saved') delete next.saved
    if ('type' in patch && patch.type !== line.type) {
        next.partId = ''
        next.description = ''
    }
    return next
}

/**
 * What is wrong with one line, by box — {} when it can be saved. `issueCount` is how many
 * work items the job card has: with more than one, a Part line must name its work item,
 * so the old part can get its scrap decision (MAIN-216).
 */
export function lineErrors(line, { issueCount = 0 } = {}) {
    const e = {}
    if (line.type === 'part' && issueCount > 1 && !line.issueId) e.issueId = 'Required on a Part line'
    if (!LINE_TYPES.some(t => t.value === line.type)) e.type = 'Required'
    if (line.type === 'part' ? !line.partId : !typed(line.description)) e.description = line.type === 'part' ? 'Choose the part' : 'Required'
    else if (String(line.description ?? '').trim().length > 200) e.description = 'Max 200 characters'
    if (String(line.hsn ?? '').trim().length > 20) e.hsn = 'Max 20 characters'
    const qty = qtyThousandths(line.quantity)
    if (!typed(line.quantity)) e.quantity = 'Required'
    else if (Number.isNaN(qty) || qty <= 0) e.quantity = 'Must be > 0'
    if (Number.isNaN(toPaise(line.discount))) e.discount = 'Not an amount'
    if (!GST_RATES.includes(Number(line.gstRate)) || !typed(line.gstRate)) e.gstRate = 'Required'
    if (line.entered === 'rate') {
        if (!typed(line.rate)) e.rate = 'Required'
        else if (Number.isNaN(toPaise(line.rate))) e.rate = 'Not an amount'
    } else if (line.entered === 'total') {
        if (!typed(line.total)) e.total = 'Required'
        else if (Number.isNaN(toPaise(line.total))) e.total = 'Not an amount'
    }
    const p = linePaise(line)
    if (p && !e.discount && !e.quantity) {
        if (p.before < 0) e.discount = 'More than Qty × Rate'
        else if (p.total <= 0 && !e.rate && !e.total) e.total = 'Must be > 0'
    }
    return e
}

/** The lines' totals added up, in paise (lines that cannot be worked out yet count 0). */
export function linesTotalPaise(lines) {
    return filledLines(lines).reduce((sum, l) => sum + (linePaise(l)?.total ?? 0), 0)
}

/**
 * The GST summary: one row per rate, highest first, and their total — all in paise.
 * Accepts form lines.
 */
export function gstSummary(lines) {
    const byRate = new Map()
    for (const l of filledLines(lines)) {
        const p = linePaise(l)
        if (!p) continue
        const rate = Number(l.gstRate)
        const row = byRate.get(rate) ?? { rate, before: 0, gst: 0, incl: 0 }
        row.before += p.before
        row.gst += p.gst
        row.incl += p.total
        byRate.set(rate, row)
    }
    const rows = [...byRate.values()].sort((a, b) => b.rate - a.rate)
    const total = rows.reduce((t, r) => ({ before: t.before + r.before, gst: t.gst + r.gst, incl: t.incl + r.incl }), { before: 0, gst: 0, incl: 0 })
    return { rows, total }
}

/** A signed amount as typed ("-0.50") in paise; blank is 0, anything else NaN. */
export function signedPaise(value) {
    const s = String(value ?? '').trim()
    if (s === '') return 0
    if (!SIGNED_PATTERN.test(s)) return NaN
    return s.startsWith('-') ? -toPaise(s.slice(1)) : toPaise(s)
}

/**
 * The form's totals in paise. The exec types either the Round off (Invoice Value = lines +
 * Round off) or the bill's printed total as the Invoice Value (Round off = Invoice Value −
 * lines) — `roundEntered` says which. Approved Amount follows the Invoice Value until it
 * is typed (`approvedEntered`).
 */
export function invoiceTotals(form) {
    const linesTotal = linesTotalPaise(form.lines)
    let roundOff, invoiceValue
    if (form.roundEntered === 'value') {
        invoiceValue = typed(form.invoiceValue) ? toPaise(form.invoiceValue) : NaN
        roundOff = invoiceValue - linesTotal
    } else {
        roundOff = signedPaise(form.roundOff)
        invoiceValue = linesTotal + roundOff
    }
    const approved = form.approvedEntered
        ? (typed(form.approvedAmount) ? toPaise(form.approvedAmount) : NaN)
        : invoiceValue
    return { linesTotal, roundOff, invoiceValue, approved }
}

/** Why the Round off cannot be saved, or null. */
export function roundOffProblem(form) {
    const { linesTotal, roundOff } = invoiceTotals(form)
    if (Number.isNaN(roundOff)) return form.roundEntered === 'value' ? 'Enter the Invoice Value' : 'Not an amount'
    if (Math.abs(roundOff) > MAX_ROUND_OFF_PAISE) {
        return form.roundEntered === 'value'
            ? `The lines add up to ₹${paiseToInput(linesTotal)}, so the Round off would be ₹${paiseToInput(roundOff)}. It can be ₹1 at most — check the lines against the bill.`
            : 'The Round off can be ₹1 at most, either way.'
    }
    return null
}

/** Form lines as invoice_lines. Call only once every line's lineErrors is empty. */
export function linesToSaved(lines) {
    return filledLines(lines).map(l => {
        const p = linePaise(l)
        return {
            id: l.id,
            type: l.type,
            ...(l.type === 'part' ? { part_id: l.partId } : {}),
            description: String(l.description ?? '').trim(),
            issue_id: l.issueId || null,
            hsn: String(l.hsn ?? '').trim() || null,
            quantity: Number(l.quantity),
            rate: p.rate / 100,
            discount: p.discount / 100,
            gst_rate: Number(l.gstRate),
            before_gst: p.before / 100,
            gst: p.gst / 100,
            total: p.total / 100,
        }
    })
}

const rupeesToPaise = v => toPaise(Number(v ?? 0).toFixed(2))

/** Saved invoice_lines as form lines, each showing its saved amounts. */
export function savedToLines(saved) {
    if (!Array.isArray(saved)) return []
    return saved.map((s, i) => ({
        // Lines saved before MAIN-216 have no id until the database gives them one.
        id: s.id ?? newLineId(),
        key: s.id ?? `saved-${i}`,
        type: s.type,
        partId: s.part_id ?? '',
        description: s.description ?? '',
        partCode: s.part_code ?? null,
        unit: s.unit ?? null,
        issueId: s.issue_id ?? '',
        hsn: s.hsn ?? '',
        quantity: String(Number(s.quantity)),
        rate: paiseToInput(rupeesToPaise(s.rate)),
        discount: rupeesToPaise(s.discount) ? paiseToInput(rupeesToPaise(s.discount)) : '',
        gstRate: String(Number(s.gst_rate)),
        total: paiseToInput(rupeesToPaise(s.total)),
        entered: 'saved',
        saved: {
            rate: rupeesToPaise(s.rate),
            discount: rupeesToPaise(s.discount),
            before: rupeesToPaise(s.before_gst),
            gst: rupeesToPaise(s.gst),
            total: rupeesToPaise(s.total),
        },
    }))
}

/** True when two sets of saved lines are the same lines in the same order. */
export function sameSavedLines(a, b) {
    const norm = x => JSON.stringify((Array.isArray(x) ? x : []).map(l => [
        l.type, l.part_id ?? null, l.type === 'part' ? null : String(l.description ?? '').trim(), l.issue_id ?? null, l.hsn ?? null,
        Number(l.quantity), rupeesToPaise(l.rate), rupeesToPaise(l.discount), Number(l.gst_rate),
        rupeesToPaise(l.before_gst), rupeesToPaise(l.gst), rupeesToPaise(l.total),
    ]))
    return norm(a) === norm(b)
}

// Rounds a ÷ b to the nearest whole number, halves away from zero, as Postgres round() does.
function divRound(a, b) {
    const neg = (a < 0n) !== (b < 0n)
    const [x, y] = [a < 0n ? -a : a, b < 0n ? -b : b]
    const q = (2n * x + y) / (2n * y)
    return neg ? -q : q
}

/**
 * What each work item cost, in paise — a Map of issue id → paise, mirroring
 * job_card_invoice_shares(). A line tagged to a work item on the card is that work item's;
 * everything else (untagged lines, the Round off, lines tagged to a work item no longer on
 * the card) is split evenly. Each share is scaled by Approved ÷ Invoice Value and rounded
 * to the paisa; the rounding difference goes to the largest share (the lowest id on a
 * tie), so the shares add up to the Approved Amount.
 *
 * `lines` are [{ issueId, total }] with totals in paise. Returns null when there is
 * nothing to share (no work items, or no Invoice Value or Approved Amount yet).
 */
export function issueShares({ lines, invoiceValue, approved, issueIds }) {
    const ids = [...new Set(issueIds ?? [])]
    if (ids.length === 0 || !(invoiceValue > 0) || !(approved >= 0) || Number.isNaN(approved)) return null
    const tagged = new Map(ids.map(id => [id, 0]))
    for (const l of lines ?? []) {
        if (l.issueId && tagged.has(l.issueId)) tagged.set(l.issueId, tagged.get(l.issueId) + l.total)
    }
    const taggedSum = [...tagged.values()].reduce((a, b) => a + b, 0)
    const pool = invoiceValue - taggedSum
    const n = BigInt(ids.length)
    // share = (tagged + pool ÷ n) × approved ÷ invoiceValue, kept as a fraction over n × invoiceValue.
    const denom = n * BigInt(invoiceValue)
    const rows = ids.map(id => {
        const numer = (BigInt(tagged.get(id)) * n + BigInt(pool)) * BigInt(approved)
        return { id, numer, rounded: Number(divRound(numer, denom)) }
    })
    const diff = approved - rows.reduce((s, r) => s + r.rounded, 0)
    const largest = [...rows].sort((a, b) => (a.numer === b.numer ? (a.id < b.id ? -1 : 1) : (a.numer > b.numer ? -1 : 1)))[0]
    largest.rounded += diff
    return new Map(rows.map(r => [r.id, r.rounded]))
}

/** issueShares for form lines and the form's own totals. */
export function formIssueShares(form, issueIds) {
    const { invoiceValue, approved } = invoiceTotals(form)
    if (Number.isNaN(invoiceValue) || Number.isNaN(approved)) return null
    const lines = filledLines(form.lines).map(l => ({ issueId: l.issueId, total: linePaise(l)?.total ?? 0 }))
    return issueShares({ lines, invoiceValue, approved, issueIds })
}

/** issueShares for a saved invoice row; null when it has no lines. */
export function savedIssueShares(invoice, issueIds) {
    if (!Array.isArray(invoice?.invoice_lines) || invoice.approved_amount == null || invoice.invoice_value == null) return null
    return issueShares({
        lines: invoice.invoice_lines.map(l => ({ issueId: l.issue_id, total: rupeesToPaise(l.total) })),
        invoiceValue: rupeesToPaise(invoice.invoice_value),
        approved: rupeesToPaise(invoice.approved_amount),
        issueIds,
    })
}

/**
 * The lines billed to one work item, for its card: [{ key, type, label, quantity, unit,
 * total }] with the total in paise (null while a line being typed has none yet).
 */
export function billedToIssue(lines, issueId, partName = () => null) {
    return filledLines(lines).filter(l => l.issueId === issueId).map(l => ({
        key: l.key,
        type: l.type,
        label: l.type === 'part' ? (partName(l) ?? l.description) : l.description,
        quantity: l.type === 'part' ? l.quantity : null,
        unit: l.type === 'part' ? (l.unit ?? null) : null,
        total: linePaise(l)?.total ?? null,
    }))
}

/** "4 lines · ₹11,943.50", for the history and the Resubmit popup's list of changes. */
export function describeSavedLines(saved) {
    if (!Array.isArray(saved) || saved.length === 0) return '—'
    const total = saved.reduce((s, l) => s + rupeesToPaise(l.total), 0)
    const money = `₹${(total / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
    return `${saved.length} line${saved.length === 1 ? '' : 's'} · ${money}`
}

/**
 * MAIN-216: the link shown with the database's refusal to change or remove a Part line
 * whose scrap was sold, written off or refurbished (HINT SCRAP_BLOCKS_LINE) — the Scrap
 * page, searched for that part. Null for any other error.
 */
export function scrapBlockLink(error) {
    if (error?.hint !== 'SCRAP_BLOCKS_LINE') return null
    let code = null
    try {
        code = JSON.parse(error.details)?.part_code ?? null
    } catch {
        code = null
    }
    return { href: code ? `/scrap?q=PRT-${code}` : '/scrap', label: 'View scrap' }
}

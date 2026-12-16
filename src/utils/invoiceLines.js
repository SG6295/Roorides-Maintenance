import { toPaise, paiseToInput } from './settlement'
import { DEFAULT_GST_RATE, GST_RATES } from '../constants/gstRates'

/**
 * The lines of an outsourced job card's or multi-vehicle invoice (MAIN-214, MAIN-234): the
 * supplier's bill typed line by line, from which the GST summary, Bill as printed and each
 * work item's or vehicle's cost are worked out. The database holds the same rules in
 * invoice_lines_problem(), invoice_bill_problem() and job_card_invoice_shares(); these let
 * the form say so before saving.
 *
 * A form line holds what was typed, as printed on the bill:
 *   { type, partId, description, issueId, vehicles, allVehicles, hsn, quantity, rate,
 *     discount, discountPct, discountMode, gstRate, total, entered }
 * The line's own discount is typed as ₹ (`discount`) or % (`discountPct`); `discountMode`
 * says which. `entered` says which of Rate before GST and Line total the exec typed; the
 * other is worked out, in whole paise:
 *   rate entered  → before = Qty × Rate − Discount; GST = before × rate, rounded; total = before + GST
 *   total entered → before = total ÷ (1 + rate), rounded; GST = total − before; Rate = (before + Discount) ÷ Qty
 * A saved line opens as `entered: 'saved'` and shows its saved amounts until a box changes.
 * A multi-vehicle invoice's Bill items type the whole line's Amount before GST instead
 * (`entered: 'amount'`, MAIN-235): before = Amount − Discount, Rate = Amount ÷ Qty.
 *
 * The discount agreed with the vendor (Bill as printed − Approved Amount, MAIN-234) is then
 * spread over the lines (spreadAgreed): the same % off every line before GST, each line
 * keeping its GST rate, the last line taking the leftover paise. Its share is added to the
 * line's discount, and the line is saved after it — so the lines + Round off add up to the
 * Approved Amount, which is the Invoice Value.
 *
 * The saved shape (outsource_invoices.invoice_lines) is in rupees, after the discount:
 *   { type, part_id, description, issue_id, vehicles, all_vehicles, hsn, quantity, rate,
 *     discount, gst_rate, before_gst, gst, total, agreed, agreed_total }
 * `agreed` is the line's share of the agreed discount before GST (inside `discount`), and
 * `agreed_total` that share with its GST.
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
        vehicles: [], allVehicles: false,
        quantity: '', rate: '', discount: '', discountPct: '', discountMode: 'amount',
        gstRate: String(DEFAULT_GST_RATE), total: '',
        entered: 'rate',
    }
}

const typed = v => String(v ?? '').trim() !== ''

/** True while nothing has been typed on the line (its Type and GST rate start filled). */
export function isLineBlank(line) {
    return !['partId', 'description', 'issueId', 'hsn', 'quantity', 'rate', 'amount', 'discount', 'discountPct', 'total'].some(f => typed(line[f]))
        && !(line.vehicles?.length) && !line.allVehicles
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

const PCT_PATTERN = /^\d{1,3}(\.\d{1,2})?$/

/** A typed Disc % as a number from 0 to 100, blank as 0, anything else NaN. */
export function discountPct(value) {
    const s = String(value ?? '').trim()
    if (s === '') return 0
    if (!PCT_PATTERN.test(s)) return NaN
    const n = Number(s)
    return n > 100 ? NaN : n
}

/**
 * A line's amounts in paise as printed on the bill — { rate, discount, before, gst, total },
 * `discount` being its own discount — or null while its quantity, GST rate or the typed
 * amount is missing or not a number.
 */
export function linePaise(line) {
    if (line.entered === 'saved' && line.saved) return line.saved
    const qty = qtyThousandths(line.quantity)
    const gstRate = Number(line.gstRate)
    const byPct = line.discountMode === 'pct'
    const pct = discountPct(line.discountPct)
    const typedDiscount = toPaise(line.discount)
    if (Number.isNaN(qty) || qty <= 0 || !typed(line.gstRate) || Number.isNaN(gstRate)) return null
    if (byPct ? Number.isNaN(pct) : Number.isNaN(typedDiscount)) return null
    if (line.entered === 'amount') {
        if (!typed(line.amount)) return null
        const amount = toPaise(line.amount)
        if (Number.isNaN(amount)) return null
        const discount = byPct ? Math.round(amount * pct / 100) : typedDiscount
        const before = amount - discount
        const gst = Math.round(before * gstRate / 100)
        return { rate: Math.round(amount * 1000 / qty), discount, before, gst, total: before + gst }
    }
    if (line.entered === 'total') {
        if (!typed(line.total)) return null
        const total = toPaise(line.total)
        if (Number.isNaN(total)) return null
        const before = Math.round(total * 100 / (100 + gstRate))
        // before = gross × (1 − %), so the discount is before × % ÷ (100 − %).
        const discount = byPct ? (pct >= 100 ? 0 : Math.round(before * pct / (100 - pct))) : typedDiscount
        return { rate: Math.round((before + discount) * 1000 / qty), discount, before, gst: total - before, total }
    }
    if (!typed(line.rate)) return null
    const rate = toPaise(line.rate)
    if (Number.isNaN(rate)) return null
    const gross = Math.round(rate * qty / 1000)
    const discount = byPct ? Math.round(gross * pct / 100) : typedDiscount
    const before = gross - discount
    const gst = Math.round(before * gstRate / 100)
    return { rate, discount, before, gst, total: before + gst }
}

/**
 * A line's amounts after its share of the agreed discount — { rate, discount, before, gst,
 * total, agreed, agreedTotal } — set by applyAgreed as `final`; a line it has not seen is as
 * printed.
 */
export function lineFinalPaise(line) {
    if (line.final) return line.final
    const p = linePaise(line)
    return p ? { ...p, agreed: 0, agreedTotal: 0 } : null
}

/**
 * Spreads the agreed discount (paise) over filled form lines: the same % off every line
 * before GST — line i's share is its printed before × A ÷ (all lines' printed totals), so
 * with GST on top the lines come down by about A — each line keeping its own GST rate. The
 * last line takes what is left, so they come down by exactly A. Returns one `final` per
 * line, or null while a line can't be worked out or the discount would leave a line at ₹0.
 */
export function spreadAgreed(lines, agreedPaise) {
    const printed = lines.map(linePaise)
    if (printed.some(p => !p)) return null
    const A = agreedPaise > 0 ? agreedPaise : 0
    const sum = printed.reduce((t, p) => t + p.total, 0)
    if (A === 0 || sum <= 0) return printed.map(p => ({ ...p, agreed: 0, agreedTotal: 0 }))
    const last = printed.length - 1
    let spent = 0
    const out = printed.map((p, i) => {
        const gstRate = Number(lines[i].gstRate)
        let before, gst, total
        if (i < last) {
            before = p.before - Number(divRound(BigInt(p.before) * BigInt(A), BigInt(sum)))
            gst = Math.round(before * gstRate / 100)
            total = before + gst
        } else {
            total = p.total - (A - spent)
            before = Math.round(total * 100 / (100 + gstRate))
            gst = total - before
        }
        spent += p.total - total
        return {
            ...p,
            discount: p.discount + (p.before - before),
            before, gst, total,
            agreed: p.before - before,
            agreedTotal: p.total - total,
        }
    })
    return out.some(f => f.total <= 0 || f.before < 0) ? null : out
}

/** What the Rate and Line total boxes show: the typed text, or the worked-out amount. */
export function lineBoxValue(line, field) {
    const typedHere = (field === 'rate' && line.entered === 'rate') || (field === 'total' && line.entered === 'total')
        || (field === 'amount' && line.entered === 'amount')
    if (typedHere) return line[field]
    const p = linePaise(line)
    if (!p) return ''
    // The Amount before GST of the whole line, before its own discount (MAIN-235).
    const value = field === 'amount' ? p.before + p.discount : p[field]
    if (value < 0) return ''
    return paiseToInput(value)
}

/**
 * A line after a box changed. Typing Rate or Line total makes that one the typed amount;
 * changing anything else on a saved line keeps its rate and works the total out again.
 */
export function changeLine(line, patch) {
    const next = { ...line, ...patch }
    if ('discount' in patch) next.discountMode = 'amount'
    if ('discountPct' in patch) next.discountMode = 'pct'
    if ('rate' in patch) next.entered = 'rate'
    else if ('amount' in patch) next.entered = 'amount'
    else if ('total' in patch) next.entered = 'total'
    else if (line.entered === 'saved' && ['quantity', 'discount', 'discountPct', 'gstRate'].some(f => f in patch)) {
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
export function lineErrors(line, { issueCount = 0, vehicles = false } = {}) {
    const e = {}
    if (line.type === 'part' && issueCount > 1 && !line.issueId) e.issueId = 'Required on a Part line'
    // MAIN-234: a multi-vehicle invoice's line names the vehicles it is for.
    if (vehicles && !line.allVehicles && !(line.vehicles?.length)) {
        e.vehicles = line.removedVehicle
            ? `Pick the vehicles this line is for — ${line.removedVehicle} was removed.`
            : 'Pick the vehicles this line is for.'
    }
    if (!LINE_TYPES.some(t => t.value === line.type)) e.type = 'Required'
    if (line.type === 'part' ? !line.partId : !typed(line.description)) e.description = line.type === 'part' ? 'Choose the part' : 'Required'
    else if (String(line.description ?? '').trim().length > 200) e.description = 'Max 200 characters'
    if (String(line.hsn ?? '').trim().length > 20) e.hsn = 'Max 20 characters'
    const qty = qtyThousandths(line.quantity)
    if (!typed(line.quantity)) e.quantity = 'Required'
    else if (Number.isNaN(qty) || qty <= 0) e.quantity = 'Must be > 0'
    if (line.discountMode === 'pct' ? Number.isNaN(discountPct(line.discountPct)) : Number.isNaN(toPaise(line.discount))) {
        e.discount = line.discountMode === 'pct' ? 'Not a % from 0 to 100' : 'Not an amount'
    }
    if (!GST_RATES.includes(Number(line.gstRate)) || !typed(line.gstRate)) e.gstRate = 'Required'
    if (line.entered === 'rate') {
        if (!typed(line.rate)) e.rate = 'Required'
        else if (Number.isNaN(toPaise(line.rate))) e.rate = 'Not an amount'
    } else if (line.entered === 'amount') {
        if (!typed(line.amount)) e.amount = 'Required'
        else if (Number.isNaN(toPaise(line.amount))) e.amount = 'Not an amount'
    } else if (line.entered === 'total') {
        if (!typed(line.total)) e.total = 'Required'
        else if (Number.isNaN(toPaise(line.total))) e.total = 'Not an amount'
    }
    const p = linePaise(line)
    if (p && !e.discount && !e.quantity) {
        if (p.before < 0) e.discount = 'More than Qty × Rate'
        else if (p.total <= 0 && !e.rate && !e.total && !e.amount) e.total = 'Must be > 0'
    }
    return e
}

/** The lines' totals as printed, added up in paise (lines that cannot be worked out yet count 0). */
export function linesTotalPaise(lines) {
    return filledLines(lines).reduce((sum, l) => sum + (linePaise(l)?.total ?? 0), 0)
}

/**
 * The GST summary: one row per rate, highest first, and their total — all in paise.
 * Accepts form lines; lines from applyAgreed count after the agreed discount.
 */
export function gstSummary(lines) {
    const byRate = new Map()
    for (const l of filledLines(lines)) {
        const p = lineFinalPaise(l)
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
 * The form's totals in paise. The exec types either the Round off (Bill as printed = lines
 * + Round off) or the bill's printed total as Bill as printed (Round off = bill − lines) —
 * `roundEntered` says which. Approved Amount follows the bill until it is typed
 * (`approvedEntered`); the agreed discount is the bill − Approved, and the Invoice Value is
 * the Approved Amount (MAIN-234).
 */
export function invoiceTotals(form) {
    const linesTotal = linesTotalPaise(form.lines)
    let roundOff, bill
    if (form.roundEntered === 'value') {
        bill = typed(form.billAmount) ? toPaise(form.billAmount) : NaN
        roundOff = bill - linesTotal
    } else {
        roundOff = signedPaise(form.roundOff)
        bill = linesTotal + roundOff
    }
    // Whichever of Approved Amount and the agreed discount was typed last stays as typed;
    // the other follows from the bill.
    let approved
    if (form.agreedEntered) {
        const agreedTyped = typed(form.agreedAmount) ? toPaise(form.agreedAmount) : 0
        approved = Number.isNaN(bill) || Number.isNaN(agreedTyped) ? NaN : bill - agreedTyped
    } else {
        approved = form.approvedEntered
            ? (typed(form.approvedAmount) ? toPaise(form.approvedAmount) : NaN)
            : bill
    }
    const agreed = Number.isNaN(bill) || Number.isNaN(approved) ? NaN : bill - approved
    return { linesTotal, roundOff, bill, approved, agreed, invoiceValue: approved }
}

/**
 * The form's lines with the agreed discount spread over them: each filled line gets
 * `final` (lineFinalPaise), and `ok` is false while the spread can't be worked out (a line
 * not finished, the discount above the bill, or a line it would take to ₹0).
 */
export function applyAgreed(form) {
    const { agreed } = invoiceTotals(form)
    const filled = filledLines(form.lines)
    const usable = Number.isFinite(agreed) && agreed >= 0
    const finals = spreadAgreed(filled, usable ? agreed : 0)
    if (!finals) return { lines: form.lines, ok: false }
    const byKey = new Map(filled.map((l, i) => [l.key, finals[i]]))
    return { lines: form.lines.map(l => (byKey.has(l.key) ? { ...l, final: byKey.get(l.key) } : l)), ok: usable }
}

// Paise as "2,669.70" / "−0.70" for the notes.
const moneyText = paise => `${paise < 0 ? '−' : ''}₹${(Math.abs(paise) / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

/**
 * How the agreed discount was taken off the lines (MAIN-234), under the GST summary.
 * `t` is invoiceTotals; nothing is said while there is no agreed discount.
 */
export function agreedNote(t) {
    if (!(t.agreed > 0) || !(t.linesTotal > 0)) return null
    const pct = (t.agreed * 100 / t.linesTotal).toFixed(2)
    const round = t.roundOff ? `; with the Round off of ${moneyText(t.roundOff)} that is ${moneyText(t.approved)}` : ''
    return `The lines as printed add up to ${moneyText(t.linesTotal)} and the bill to ${moneyText(t.bill)}. The vendor agreed to ${moneyText(t.approved)}, so ${moneyText(t.agreed)} comes off: ${pct}% before GST on every line, each line keeping its own GST rate, the last line taking the leftover paise. The lines are then ${moneyText(t.linesTotal - t.agreed)}${round}.`
}

/** Why the Round off cannot be saved, or null. */
export function roundOffProblem(form) {
    const { linesTotal, roundOff } = invoiceTotals(form)
    if (Number.isNaN(roundOff)) return form.roundEntered === 'value' ? 'Enter Bill as printed' : 'Not an amount'
    if (Math.abs(roundOff) > MAX_ROUND_OFF_PAISE) {
        return form.roundEntered === 'value'
            ? `The lines add up to ₹${paiseToInput(linesTotal)}, so the Round off would be ₹${paiseToInput(roundOff)}. It can be ₹1 at most — check the lines against the bill.`
            : 'The Round off can be ₹1 at most, either way.'
    }
    return null
}

/**
 * Form lines as invoice_lines, after the agreed discount when they come from applyAgreed.
 * Call only once every line's lineErrors is empty. `vehicles` adds the vehicles each line
 * is for (a multi-vehicle invoice, MAIN-234).
 */
export function linesToSaved(lines, { vehicles = false } = {}) {
    return filledLines(lines).map(l => {
        const p = lineFinalPaise(l)
        return {
            id: l.id,
            type: l.type,
            ...(l.type === 'part' ? { part_id: l.partId } : {}),
            description: String(l.description ?? '').trim(),
            issue_id: vehicles ? null : (l.issueId || null),
            ...(vehicles ? (l.allVehicles ? { all_vehicles: true } : { vehicles: [...(l.vehicles ?? [])] }) : {}),
            hsn: String(l.hsn ?? '').trim() || null,
            quantity: Number(l.quantity),
            rate: p.rate / 100,
            discount: p.discount / 100,
            gst_rate: Number(l.gstRate),
            before_gst: p.before / 100,
            gst: p.gst / 100,
            total: p.total / 100,
            agreed: p.agreed / 100,
            agreed_total: p.agreedTotal / 100,
        }
    })
}

const rupeesToPaise = v => toPaise(Number(v ?? 0).toFixed(2))

/** Saved invoice_lines as form lines, each showing its saved amounts. */
export function savedToLines(saved) {
    if (!Array.isArray(saved)) return []
    return saved.map((s, i) => {
        // Saved after the agreed discount (MAIN-234): the line as printed adds its share back.
        const agreed = rupeesToPaise(s.agreed ?? 0)
        const agreedTotal = rupeesToPaise(s.agreed_total ?? 0)
        const own = rupeesToPaise(s.discount) - agreed
        const printedTotal = rupeesToPaise(s.total) + agreedTotal
        return {
            // Lines saved before MAIN-216 have no id until the database gives them one.
            id: s.id ?? newLineId(),
            key: s.id ?? `saved-${i}`,
            type: s.type,
            partId: s.part_id ?? '',
            description: s.description ?? '',
            partCode: s.part_code ?? null,
            unit: s.unit ?? null,
            issueId: s.issue_id ?? '',
            vehicles: Array.isArray(s.vehicles) ? [...s.vehicles] : [],
            allVehicles: s.all_vehicles === true,
            hsn: s.hsn ?? '',
            quantity: String(Number(s.quantity)),
            rate: paiseToInput(rupeesToPaise(s.rate)),
            discount: own ? paiseToInput(own) : '',
            discountPct: '',
            discountMode: 'amount',
            gstRate: String(Number(s.gst_rate)),
            total: paiseToInput(printedTotal),
            entered: 'saved',
            saved: {
                rate: rupeesToPaise(s.rate),
                discount: own,
                before: rupeesToPaise(s.before_gst) + agreed,
                gst: printedTotal - rupeesToPaise(s.before_gst) - agreed,
                total: printedTotal,
            },
        }
    })
}

/**
 * Saved invoice_lines as read-only lines: as savedToLines, each with its saved amounts
 * after the agreed discount as `final`, so gstSummary and lineFinalPaise read what was saved.
 */
export function savedFinalLines(saved) {
    if (!Array.isArray(saved)) return []
    return savedToLines(saved).map((l, i) => ({
        ...l,
        final: {
            rate: rupeesToPaise(saved[i].rate),
            discount: rupeesToPaise(saved[i].discount),
            before: rupeesToPaise(saved[i].before_gst),
            gst: rupeesToPaise(saved[i].gst),
            total: rupeesToPaise(saved[i].total),
            agreed: rupeesToPaise(saved[i].agreed ?? 0),
            agreedTotal: rupeesToPaise(saved[i].agreed_total ?? 0),
        },
    }))
}

/** True when two sets of saved lines are the same lines in the same order. */
export function sameSavedLines(a, b) {
    const norm = x => JSON.stringify((Array.isArray(x) ? x : []).map(l => [
        l.type, l.part_id ?? null, l.type === 'part' ? null : String(l.description ?? '').trim(), l.issue_id ?? null, l.hsn ?? null,
        Number(l.quantity), rupeesToPaise(l.rate), rupeesToPaise(l.discount), Number(l.gst_rate),
        rupeesToPaise(l.before_gst), rupeesToPaise(l.gst), rupeesToPaise(l.total),
        rupeesToPaise(l.agreed ?? 0), rupeesToPaise(l.agreed_total ?? 0),
        l.all_vehicles === true, [...(l.vehicles ?? [])].sort(),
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
    const { approved } = invoiceTotals(form)
    const { lines, ok } = applyAgreed(form)
    if (!ok || Number.isNaN(approved)) return null
    const tagged = filledLines(lines).map(l => ({ issueId: l.issueId, total: lineFinalPaise(l)?.total ?? 0 }))
    return issueShares({ lines: tagged, invoiceValue: approved, approved, issueIds })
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
        total: lineFinalPaise(l)?.total ?? null,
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

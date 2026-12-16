import { filledLines, lineFinalPaise } from './invoiceLines'
import { toPaise } from './settlement'

/**
 * TDS on labour (MAIN-222). The database holds every rule (supplier_pan_problem, invoice_tds,
 * invoice_advance_tds_problem, invoice_accept_tds_problem); this file mirrors them word for word
 * so the forms can say what is wrong before saving, and words what the database returns.
 *
 * - A PAN is 5 letters, 4 digits, 1 letter; its 4th letter picks the rate in Settings → TDS Rates.
 * - A supplier with no PAN uses the No PAN recorded rate (`NO_PAN`).
 * - TDS = rate × the Labour lines' amount before GST (after each line's own discount), rounded
 *   to the nearest rupee.
 */

export const NO_PAN = 'NO_PAN'

/** What each standard PAN 4th letter stands for. A letter added in Settings outside this list has none. */
export const PAN_HOLDER_TYPES = {
    P: 'Individual',
    H: 'Hindu undivided family',
    C: 'Company',
    F: 'Firm / LLP',
    A: 'Association of persons',
    B: 'Body of individuals',
    G: 'Government',
    L: 'Local authority',
    J: 'Artificial juridical person',
    T: 'Trust',
}

export const PAN_FORMAT_MESSAGE = 'PAN must be 5 letters, 4 digits, then 1 letter, e.g. ABCPR1234K.'
export const NO_PAN_HINT = "Without a PAN, TDS on this supplier's labour is 20%."

/** The stored form of a PAN: capitals, no spaces; blank → ''. Mirrors pan_normalize(). */
export const normalizePan = pan => String(pan ?? '').replace(/\s/g, '').toUpperCase()

/** The PAN's 4th letter, or null. */
export const panLetter = pan => {
    const p = normalizePan(pan)
    return p.length >= 4 ? p[3] : null
}

/**
 * What is wrong with a typed PAN that the browser can tell (format and 4th letter), or null.
 * `rates`: the tds_rates rows. A blank PAN is fine (the No PAN rate then applies).
 */
export function panProblem(pan, rates) {
    const p = normalizePan(pan)
    if (!p) return null
    if (!/^[A-Z]{5}[0-9]{4}[A-Z]$/.test(p)) return PAN_FORMAT_MESSAGE
    if (rates && !rates.some(r => r.letter === p[3])) {
        return `Its 4th letter, ${p[3]}, has no rate in Settings → TDS Rates. Add it there first.`
    }
    return null
}

/** { letter, rate } for a supplier's PAN — letter null when it has none. */
export function tdsRateFor(pan, rates = []) {
    const letter = panLetter(pan)
    const byLetter = letter ? rates.find(r => r.letter === letter) : null
    if (byLetter) return { letter, rate: Number(byLetter.rate) }
    const noPan = rates.find(r => r.letter === NO_PAN)
    return { letter: null, rate: noPan ? Number(noPan.rate) : 0 }
}

/** "1%", "1.5%". */
export const ratePercent = rate => `${Number(rate)}%`

const inr = (rupees, decimals) =>
    rupees.toLocaleString('en-IN', { minimumFractionDigits: decimals, maximumFractionDigits: decimals })

/** "₹1,288.00" — as ledger_rupees() writes it. */
export const rupeesFull = paise => `₹${inr(paise / 100, 2)}`

/** "₹1,000" for whole rupees, else "₹1,000.50" — as tds_rupees_short() writes it. */
export const rupeesShort = paise => (paise % 100 === 0 ? `₹${inr(paise / 100, 0)}` : rupeesFull(paise))

/** "PAN letter P" or "no PAN recorded". */
export const panWords = letter => (letter ? `PAN letter ${letter}` : 'no PAN recorded')

/** TDS in paise on a labour amount in paise, rounded to the nearest rupee (half away from zero). */
export function tdsPaise(labourPaise, rate) {
    const rupees = Number(((labourPaise / 100) * Number(rate) / 100).toFixed(6))
    return Math.round(rupees) * 100
}

/**
 * The Labour lines' amount before GST, in paise, from a job card invoice form's lines —
 * after the agreed discount when they come from applyAgreed (MAIN-234), as the database
 * reads the saved lines.
 */
export function labourPaise(lines) {
    return filledLines(lines)
        .filter(l => l.type === 'labour')
        .reduce((sum, l) => sum + (lineFinalPaise(l)?.before ?? 0), 0)
}

/** The TDS a bill's labour carries at the supplier's PAN rate: { labour, letter, rate, tds } in paise. */
export function tdsOnLabour({ lines, pan, rates }) {
    const labour = labourPaise(lines)
    const { letter, rate } = tdsRateFor(pan, rates)
    return { labour, letter, rate, tds: tdsPaise(labour, rate) }
}

/**
 * The exec's check (MAIN-222 §3): the Advance can be at most Approved − the TDS on the labour,
 * worked out from the supplier's PAN even while TDS applicable is No. The message, or null.
 * Mirrors invoice_advance_tds_problem().
 */
export function advanceTdsProblem({ approved, advance, tds }) {
    if (!tds || tds.tds <= 0) return null
    const approvedP = toPaise(approved)
    const advanceP = toPaise(advance)
    if (Number.isNaN(approvedP) || Number.isNaN(advanceP)) return null
    const max = approvedP - tds.tds
    if (advanceP <= max) return null
    return `Advance can be at most ${rupeesFull(Math.max(max, 0))}: ${rupeesFull(tds.tds)} TDS on the labour `
        + `(${ratePercent(tds.rate)} of ${rupeesShort(tds.labour)}, ${panWords(tds.letter)}) must be kept back from the supplier.`
}

/**
 * The Invoices page's TDS cell (MAIN-222 §4), from invoice_list_rows' `tds` (invoice_tds()).
 * { amount, note }: amount is the figure ('—' when TDS doesn't apply to the kind of invoice,
 * null when it can't be worked out); note says where it comes from.
 */
export function tdsCell(tds, { hasLines = false } = {}) {
    if (!tds) return { amount: '—', note: '' }
    if (tds.basis === 'purchase') return { amount: '—', note: 'Purchase: parts only' }
    // A multi-vehicle invoice with bill lines (MAIN-234) gets its TDS in a later change.
    if (tds.basis === 'mvi') return { amount: '—', note: hasLines ? 'Not yet worked out for multi-vehicle invoices' : 'Bill lines not recorded' }
    if (tds.basis === 'no_lines') return { amount: null, note: 'Labour not recorded' }
    const labour = Math.round(Number(tds.labour) * 100)
    if (labour === 0) return { amount: '₹0.00', note: 'No labour on this bill' }
    if (!tds.applicable) return { amount: '₹0.00', note: 'TDS not applicable' }
    return {
        amount: rupeesFull(Math.round(Number(tds.tds) * 100)),
        note: `${ratePercent(tds.rate)} of ${rupeesShort(labour)} labour`,
    }
}

/** The mouse-over on the TDS cell: how the figure was reached, and whether it is fixed. */
export function tdsCellTitle(tds) {
    if (!tds || tds.basis !== 'lines') return ''
    const labour = Math.round(Number(tds.labour) * 100)
    if (labour === 0 || !tds.applicable) return ''
    const how = `${ratePercent(tds.rate)} (${panWords(tds.letter)}) of ${rupeesShort(labour)} labour before GST, rounded to the rupee`
    return tds.frozen ? `${how}. Fixed when finance accepted the invoice.` : `${how}. Fixed when finance accepts the invoice.`
}

/** "Supplier default: Yes" when the invoice's switch differs from the supplier's default, else ''. */
export function supplierDefaultHint(tds) {
    if (!tds || tds.basis === 'purchase' || tds.applicable == null || tds.supplier_default == null) return ''
    return tds.applicable === tds.supplier_default ? '' : `Supplier default: ${tds.supplier_default ? 'Yes' : 'No'}`
}

/**
 * Settings → TDS Rates: the change list for the confirmation, from the saved rows and the edited
 * ones (both [{ letter, rate }]). ["P (Individual): 1% → 2%", "Z: added at 2%", "H (…): removed"].
 */
export function rateChanges(saved, edited) {
    const name = l => (l === NO_PAN ? 'No PAN recorded' : PAN_HOLDER_TYPES[l] ? `${l} (${PAN_HOLDER_TYPES[l]})` : l)
    const before = new Map(saved.map(r => [r.letter, Number(r.rate)]))
    const after = new Map(edited.map(r => [r.letter, Number(r.rate)]))
    const out = []
    for (const [l, rate] of after) {
        if (!before.has(l)) out.push({ letter: l, text: `${name(l)}: added at ${ratePercent(rate)}` })
        else if (before.get(l) !== rate) out.push({ letter: l, text: `${name(l)}: ${ratePercent(before.get(l))} → ${ratePercent(rate)}` })
    }
    for (const [l, rate] of before) {
        if (!after.has(l)) out.push({ letter: l, text: `${name(l)}: removed (was ${ratePercent(rate)})` })
    }
    return out.sort((a, b) => (a.letter === NO_PAN) - (b.letter === NO_PAN) || a.letter.localeCompare(b.letter))
}

/** A rate typed in Settings: a percentage from 0 to 100 with at most two decimals, or the message. */
export function rateProblem(text) {
    const s = String(text ?? '').trim()
    if (!/^\d{1,3}(\.\d{1,2})?$/.test(s) || Number(s) > 100) return 'A percentage from 0 to 100, at most two decimals'
    return null
}

/** One line of a tds_rate_changes row, for the Change history. */
export function describeRateChange(changes, { first = false } = {}) {
    if (first && (changes ?? []).every(c => c.old_rate == null)) {
        // The starting list: letters grouped by rate, in the order saved.
        const groups = new Map()
        for (const c of changes) {
            const key = c.letter === NO_PAN ? `${NO_PAN}:${c.new_rate}` : String(c.new_rate)
            if (!groups.has(key)) groups.set(key, { rate: c.new_rate, letters: [] })
            groups.get(key).letters.push(c.letter === NO_PAN ? 'No PAN' : c.letter)
        }
        return `Starting rates: ${[...groups.values()].map(g => `${g.letters.join(', ')} ${ratePercent(g.rate)}`).join(' · ')}`
    }
    return (changes ?? []).map(c => {
        const l = c.letter === NO_PAN ? 'No PAN' : c.letter
        if (c.old_rate == null) return `${l} added at ${ratePercent(c.new_rate)}`
        if (c.new_rate == null) return `${l} removed`
        return `${l} ${ratePercent(c.old_rate)} → ${ratePercent(c.new_rate)}`
    }).join(' · ')
}

/** The supplier page's note beside the PAN: "TDS 1% (P, Individual)" or "TDS 20% (no PAN recorded)". */
export function panRateNote(pan, rates) {
    if (!rates?.length) return ''
    const { letter, rate } = tdsRateFor(pan, rates)
    if (!letter) return `TDS ${ratePercent(rate)} (no PAN recorded)`
    return `TDS ${ratePercent(rate)} (${letter}${PAN_HOLDER_TYPES[letter] ? `, ${PAN_HOLDER_TYPES[letter]}` : ''})`
}

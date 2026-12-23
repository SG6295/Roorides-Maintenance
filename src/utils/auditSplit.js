import { STOCK_COMPANIES, companyLabel, companyShortLabel } from '../constants/vehicleCompanies'
import { partLabel } from './codeLabels'
import { expectedOf } from './auditLateEntries'

/**
 * Splitting a part's difference between the companies (MAIN-249).
 *
 * The store counts each part once. The audit keeps a line per part and company, and a
 * part's split is each company's counted figure: Expected 24 (NVS Travels 14, Pvt Ltd 10),
 * counted 20, split "NVS Travels loses 4 · Pvt Ltd loses 0" is stored as NVS Travels counted
 * 10 and Pvt Ltd counted 10. The database fills it in (stock_audit_fill_split: a shortage
 * from the oldest stock first, never more from a company than it holds here; an extra to
 * one company) and finance changes it (set_stock_audit_split). Everything here mirrors it.
 */

export const COMPANIES = STOCK_COMPANIES.map(c => c.value)

const num = v => Number(v ?? 0)
const round2 = v => Math.round(v * 100) / 100

export const fmtQty = n => {
    const v = num(n)
    return Number.isInteger(v) ? String(v) : String(round2(v))
}

export const signedQty = n => {
    const v = num(n)
    return v > 0 ? `+${fmtQty(v)}` : v < 0 ? `−${fmtQty(-v)}` : '0'
}

/** One part of the audit with its company lines (from partsOfAudit) and what the split needs. */
export function splitView(part) {
    const holds = Object.fromEntries(COMPANIES.map(c => [c, 0]))
    const counted = Object.fromEntries(COMPANIES.map(c => [c, 0]))
    for (const line of part.lines) {
        holds[line.company] = Math.max(expectedOf(line), 0)
        counted[line.company] = num(line.counted_qty)
    }
    const expected = part.lines.reduce((s, l) => s + expectedOf(l), 0)
    const total = part.counted_qty
    const variance = total === null ? null : round2(total - expected)
    const holders = COMPANIES.filter(c => holds[c] > 0)
    const losses = Object.fromEntries(COMPANIES.map(c => [c, round2(holds[c] - counted[c])]))
    const first = part.lines[0] ?? {}
    return {
        holds, counted, expected, total, variance, holders, losses,
        byHand: !!first.split_by_hand,
        note: first.split_note ?? null,
        // The company an extra went to: the line counted above what it holds.
        extraTo: COMPANIES.find(c => counted[c] > holds[c]) ?? defaultExtraCompany(holds),
    }
}

/** Decision 3: an extra starts on Pvt Ltd only when only Pvt Ltd holds the part here. */
export function defaultExtraCompany(holds) {
    return num(holds.nvs_travels) === 0 && num(holds.nvs_travel_solutions) > 0 ? 'nvs_travel_solutions' : 'nvs_travels'
}

/** A shortage on a part both companies hold here: finance sees a box per company. */
export const showsSplit = v => v.variance !== null && v.variance < 0 && v.holders.length > 1

/** More counted than expected, or a part found on the shelf: finance picks the company. */
export const showsCompanyPick = v => v.variance !== null && v.variance > 0

export const splitHeading = v => `Who loses the ${fmtQty(-v.variance)}`

export const splitMarker = byHand => (byHand ? '(changed by you)' : '(filled in oldest stock first)')

/** Who holds the part at this workshop, as the note beside the company dropdown says. */
export function holderNote(v) {
    const nvs = num(v.holds.nvs_travels) > 0
    const pvt = num(v.holds.nvs_travel_solutions) > 0
    if (nvs && pvt) return 'Both companies hold this here'
    if (nvs) return 'Only NVS Travels holds this here'
    if (pvt) return 'Only NVS Travel Solutions Pvt Ltd holds this here'
    return 'Neither company holds this here'
}

/** Why the app last filled the split in again, or '' — shown only where there is a split to see. */
export function splitNoteText(note) {
    if (!note) return ''
    if (note.reason === 'count_changed') {
        return `Count changed ${fmtQty(note.from)} → ${fmtQty(note.to)} · split filled in again`
    }
    if (note.reason === 'late_entries') return 'Late entries taken in changed the difference · split filled in again'
    return ''
}

/** The boxes as finance first sees them: each company's share of the loss, as text. */
export const initialLosses = v => Object.fromEntries(COMPANIES.map(c => [c, fmtQty(v.losses[c])]))

const parse = text => {
    const t = String(text ?? '').trim()
    if (t === '') return null
    const n = Number(t)
    return Number.isFinite(n) ? n : NaN
}

/**
 * What is wrong with the boxes, per company and for the whole split, mirroring
 * set_stock_audit_split's refusals word for word.
 */
export function splitErrors(v, draft, part) {
    const fields = {}
    let given = 0
    for (const c of v.holders) {
        const n = parse(draft[c])
        if (n === null) fields[c] = 'Enter a number, 0 if none'
        else if (Number.isNaN(n)) fields[c] = 'Not a number'
        else if (n < 0) fields[c] = "A share of the loss can't be below 0"
        else if (round2(n) !== n) fields[c] = 'Up to 2 decimal places'
        else if (n > v.holds[c]) fields[c] = `${companyShortLabel(c)} holds only ${fmtQty(v.holds[c])} here.`
        if (Number.isFinite(n)) given = round2(given + n)
    }
    const sum = Object.keys(fields).length === 0 && given !== round2(-v.variance)
        ? splitSumError(part, v.variance)
        : null
    return { fields, sum, ok: Object.keys(fields).length === 0 && !sum }
}

export const splitSumError = (part, variance) =>
    `The split for ${partLabel(part.name, part.code)} must add up to the difference (${signedQty(variance)}).`

/** The boxes differ from what is saved. */
export function splitChanged(v, draft) {
    return v.holders.some(c => parse(draft[c]) !== v.losses[c])
}

/** What set_stock_audit_split takes for the boxes. */
export function splitPayload(part, v, draft) {
    return {
        part_id: part.part_id,
        losses: Object.fromEntries(COMPANIES.map(c => [c, v.holders.includes(c) ? parse(draft[c]) : 0])),
    }
}

/** The company lines that need reasons: every line with a difference. */
export const linesWithDifference = part => part.lines.filter(l => num(l.variance) !== 0)

/** The heading over a company's reasons when more than one company has a difference. */
export const companyHeading = line => `${companyLabel(line.company)} ${signedQty(line.variance)}`

/** Under a part on the completed audit when it touched both companies: "NVS Travels −2 · Pvt Ltd 0". */
export function splitSummary(part) {
    const companies = new Set(part.lines.map(l => l.company))
    if (companies.size < 2 || part.lines.every(l => num(l.variance) === 0)) return ''
    return COMPANIES
        .filter(c => companies.has(c))
        .map(c => `${companyShortLabel(c)} ${signedQty(part.lines.find(l => l.company === c).variance)}`)
        .join(' · ')
}

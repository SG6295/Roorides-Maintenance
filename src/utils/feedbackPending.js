// Feedback pending (MAIN-221): the wording on the cards and the dashboard tile, and which card
// comes next. The cards themselves come from get_feedback_pending (one rule for the cards and
// the tile's count); everything here only turns its fields into words.

import { partLabel, supplierLabel } from './codeLabels'

const TRADE = { mechanic: 'Mechanic', electrician: 'Electrician' }
// Units that are a count of pieces read "× 2"; anything else "× 1.5 litre" (MAIN-225: one
// wording on Feedback pending and the ticket page's job cards).
const COUNT_UNITS = new Set(['', 'pcs', "no's", 'nos', 'no', 'nos.'])

/** 2.00 → "2", 1.50 → "1.5". */
export function plainNumber(value) {
    const n = Number(value)
    return Number.isFinite(n) ? String(Math.round(n * 100) / 100) : String(value ?? '')
}

/** "PRT-231 · Retreading Tyre 750 × 2", "PRT-88 · Engine oil × 1.5 litre". */
export function partLine(part) {
    const name = partLabel(part?.name, part?.part_code)
    const qty = plainNumber(part?.quantity)
    const unit = String(part?.unit ?? '').trim()
    return COUNT_UNITS.has(unit.toLowerCase()) ? `${name} × ${qty}` : `${name} × ${qty} ${unit}`
}

/** "Likith S V (Mechanic)". */
export function technicianLine(t) {
    const trade = TRADE[t?.trade] ?? t?.trade ?? ''
    return trade ? `${t?.name ?? ''} (${trade})` : (t?.name ?? '')
}

/**
 * The Work done box of one issue.
 * In-house: who worked on it and the spares used. Outsourced: the supplier and the parts
 * billed. Never hours, prices or invoices — the function does not return them.
 */
export function workDone(issue) {
    const outsourced = issue?.work_type === 'Outsource'
    const parts = (issue?.parts ?? []).map(partLine)
    if (outsourced) {
        const supplier = issue?.supplier
            ? supplierLabel(issue.supplier.name, issue.supplier.supplier_number)
            : null
        return {
            heading: 'Work done · Outsourced',
            whoLabel: 'Supplier',
            who: supplier ?? 'Supplier not recorded',
            whoMissing: !supplier,
            partsLabel: 'Parts billed',
            parts: parts.length ? parts.join(', ') : 'No parts billed',
            partsMissing: !parts.length,
        }
    }
    const people = (issue?.technicians ?? []).map(technicianLine)
    return {
        heading: 'Work done · In-house',
        whoLabel: 'Worked on by',
        who: people.length ? people.join(', ') : 'Mechanic not recorded',
        whoMissing: !people.length,
        partsLabel: 'Spares used',
        parts: parts.length ? parts.join(', ') : 'No spares used',
        partsMissing: !parts.length,
    }
}

/** "2 issues to rate", "1 issue to rate", "All issues rated". */
export function issuesLeftText(left) {
    if (left <= 0) return 'All issues rated'
    return left === 1 ? '1 issue to rate' : `${left} issues to rate`
}

/** "12 tickets from the last 30 days". */
export function recentCountText(n) {
    return n === 1 ? '1 ticket from the last 30 days' : `${n} tickets from the last 30 days`
}

/**
 * The line under the page title. Once older tickets are shown the counter runs past the recent
 * count ("24 of 60"), so the line says how many older ones that adds.
 */
export function headerCountText(recentCount, olderCount, showOlder) {
    const recent = recentCountText(recentCount)
    return showOlder && olderCount > 0 ? `${recent} · ${olderCount} older` : recent
}

/** The 30-day pause card's question. */
export function olderQuestion(n) {
    return n === 1
        ? '1 older ticket still needs your feedback. Would you like to see it?'
        : `${n} older tickets still need your feedback. Would you like to see them?`
}

/** The empty state's line. */
export function emptyText(site) {
    return site
        ? `Every resolved ticket at ${site} has been rated. Thank you.`
        : 'Every resolved ticket at your sites has been rated. Thank you.'
}

/**
 * Where the deck stands. The deck is every recent card, then — once the supervisor asks — every
 * older one, then one last slot: the 30-day pause (older tickets not yet shown) or the empty
 * state. `idx` is clamped, so a card rated away leaves the next one in its place.
 */
export function deckPosition({ idx, recentCount, olderCount, showOlder }) {
    const total = recentCount + (showOlder ? olderCount : 0)
    const at = Math.max(0, Math.min(idx, total))
    const onEnd = at === total
    return {
        total,
        at,
        onEnd,
        pause: onEnd && !showOlder && olderCount > 0,
        empty: onEnd && (showOlder || olderCount === 0),
        counter: onEnd ? (total ? 'End of list' : '') : `${at + 1} of ${total}`,
        canPrev: at > 0,
        canNext: at < total,
    }
}

/** A horizontal swipe of more than 60 px, clearly more sideways than up or down: -1, 1 or 0. */
export function swipeDirection(dx, dy) {
    if (Math.abs(dx) <= 60 || Math.abs(dx) <= Math.abs(dy) * 1.5) return 0
    return dx < 0 ? 1 : -1
}

/** The day a date falls on in India: "2 Dec", or "28 Oct 2025" in another year. */
export function istDay(value, now = new Date()) {
    if (!value) return '—'
    const d = new Date(value)
    if (Number.isNaN(d.getTime())) return '—'
    const year = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', year: 'numeric' })
    const sameYear = year.format(d) === year.format(now)
    return new Intl.DateTimeFormat('en-GB', {
        timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', ...(sameYear ? {} : { year: 'numeric' }),
    }).format(d)
}

/**
 * "From MVI-12 · SUP-3 · AR PUNCHAR WORK" on a ticket the app raised from a multi-vehicle
 * invoice (MAIN-223), so the supervisor knows whose work at the parking lot they rate;
 * null for a ticket raised by hand.
 */
export function cardSourceText(card) {
    if (!card?.source_batch_number) return null
    const supplier = card.issues?.find(i => i.supplier)?.supplier
    const who = supplier ? ` · ${supplierLabel(supplier.name, supplier.supplier_number)}` : ''
    return `From MVI-${card.source_batch_number}${who}`
}

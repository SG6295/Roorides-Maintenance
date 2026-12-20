import { toDate } from './datetime'

// MAIN-223: a multi-vehicle invoice raises a ticket and an outsourced job card for every
// bus (and site) whose line the exec leaves unlinked, with one Done issue per line.
// These mirror raise_batch_work and save_batch_service_invoice, so the form can say what
// a line still needs before the database refuses it.

/** The category each standard type of work counts in; Other takes the exec's choice. */
export const WORK_TYPE_CATEGORY = {
    Greasing: 'Mechanical',
    Puncture: 'Tyre',
    'Air filling': 'Tyre',
    Washing: 'Body',
}

/** A card the app raised from a multi-vehicle invoice (any invoice). */
export function isRaisedCard(card) {
    return !!card?.source_batch_service_id
}

/**
 * True when saving will raise (or keep) the app's own ticket and job card for this line:
 * the exec picked no job card, or the one it has is the card this invoice raised.
 */
export function raisesWork(line, batchId) {
    if (!line.job_card_id) return true
    const card = line.linked_job_card
    return !!card && !!batchId && card.source_batch_service_id === batchId
}

/** "Pick a category for the Other work on KA51AE8430." — or null when none is needed. */
export function categoryError(line, batchId) {
    if (line.work_type !== 'Other' || !raisesWork(line, batchId) || line.issue_category) return null
    return `Pick a category for the Other work on ${line.vehicle_number}.`
}

/** True when this line's raised card is for its current bus and site. */
function onOwnRaisedCard(line, batchId) {
    const card = line.linked_job_card
    return !!line.job_card_id && raisesWork(line, batchId)
        && card?.vehicle_number === line.vehicle_number && card?.site === line.site
}

/**
 * True when saving will raise a new job card for this line: it raises work, and neither
 * it nor another line of the same bus and site is already on a card this invoice raised.
 */
export function needsNewCard(line, batchId, lines = []) {
    if (!raisesWork(line, batchId) || onOwnRaisedCard(line, batchId)) return false
    return !lines.some(other => other !== line
        && other.vehicle_number === line.vehicle_number && other.site === line.site
        && onOwnRaisedCard(other, batchId))
}

/**
 * "Choose a workshop for TSAC — it has no workshop in Workshop Hub Mapping." — asked only
 * of a line that will raise a new job card at a site with no workshop.
 */
export function workshopError(line, batchId, mappedSites, lines = []) {
    if (!line.site || mappedSites.has(line.site) || line.location_id) return null
    if (!needsNewCard(line, batchId, lines)) return null
    return `Choose a workshop for ${line.site} — it has no workshop in Workshop Hub Mapping.`
}

/** True when a site has no workshop in Workshop Hub Mapping. */
export function siteNeedsWorkshop(site, mappedSites) {
    return !!site && !mappedSites.has(site)
}

/** "Raised from this invoice · Not yet rated" / "… · Rated by Ravi Kumar". */
export function raisedStatusText(issue) {
    if (!issue) return 'Raised from this invoice'
    return issue.rating
        ? `Raised from this invoice · Rated by ${issue.rated_by_name || 'the supervisor'}`
        : 'Raised from this invoice · Not yet rated'
}

/** "Odometer must be a whole number of km" — or null. Blank is fine: it is optional. */
export function odometerError(value) {
    const v = String(value ?? '').trim()
    if (!v) return null
    return /^[0-9]{1,8}$/.test(v) ? null : 'Whole km only'
}

/** "From MVI-12" — the tag on anything raised from a multi-vehicle invoice. */
export function sourceTag(batchNumber) {
    return batchNumber ? `From MVI-${batchNumber}` : null
}

// "Dec 17, 2026" — the Indian day, whatever the browser's zone (MAIN-231).
const IST_TICKET_DAY = new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Kolkata', month: 'short', day: 'numeric', year: 'numeric' })

/**
 * The line under a ticket's title. A ticket the app raised from a multi-vehicle invoice
 * names the exec whose save raised it, so nobody reads it as a fault they reported
 * (MAIN-231): "Auto-created Dec 17, 2026 when sg saved MVI-20". By hand:
 * "Created Dec 16, 2026 by Sharan". created_at is zone-less UTC, read through toDate.
 */
export function ticketCreatedLine(ticket) {
    const at = toDate(ticket?.created_at)
    const day = at ? IST_TICKET_DAY.format(at) : ''
    const name = ticket?.supervisor_name ?? ''
    return ticket?.source_batch_number
        ? `Auto-created ${day} when ${name} saved MVI-${ticket.source_batch_number}`
        : `Created ${day} by ${name}`
}

/** A ticket's or job card's Source, as the lists show and filter it. */
export function sourceLabel(batchNumber) {
    return batchNumber ? 'Multi-vehicle invoice' : 'Raised by hand'
}

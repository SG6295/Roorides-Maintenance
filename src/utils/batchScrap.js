/**
 * Scrap for a multi-vehicle invoice's Part bill items (MAIN-237): each vehicle's quantity
 * of a Part bill item is copied onto its raised job card when the invoice is saved, and
 * what happened to the old part is decided here, in the same save. Mirrors the rules of
 * release_batch_parts / decide_batch_parts — the database refuses the same things.
 */
import { partLabel } from './codeLabels'
import { qtyText } from './batchShares'
import { exclusionReasonLabel } from '../constants/scrapExclusion'

export const PERMANENT_SCRAP_STATUSES = ['sold', 'written_off', 'refurbished', 'sent_for_refurbishment']

export const OUTSOURCE_DISPOSITION_OPTIONS = [
    { value: 'returned_to_nvs', label: 'Returned to NVS' },
    { value: 'retained_by_vendor', label: 'Retained by vendor (no credit)' },
    { value: 'retained_by_vendor_with_credit', label: 'Retained by vendor (with credit)' },
]

export const dispositionLabel = value => OUTSOURCE_DISPOSITION_OPTIONS.find(o => o.value === value)?.label ?? value

const STATUS_WORDS = {
    sold: 'sold',
    written_off: 'written off',
    sent_for_refurbishment: 'sent for refurbishment',
    refurbished: 'refurbished',
}
export const scrapStatusWords = status => STATUS_WORDS[status] ?? String(status ?? '').replace(/_/g, ' ')

/**
 * A copied part's quantity as issue_parts keeps it: 2 decimals, at least 0.01 — the
 * database's round(q, 2). `thousandths` is a vehicle's quantity in thousandths.
 */
export function mirrorQty(thousandths) {
    if (!Number.isFinite(thousandths)) return NaN
    return Math.max(Math.round(thousandths / 10), 1) / 100
}

const qtyWords = (qty, unit) => `${Number(qty).toLocaleString('en-IN', { maximumFractionDigits: 3 })} ${unit || 'pcs'}`.trim()

/** A decision as the page holds it. A part marked "Exclude from scrap by default" starts excluded. */
export function initialDecision(part) {
    if (part?.default_exclude_from_scrap && part?.default_exclusion_reason) {
        return { action: 'exclude', disposition: '', credit: '', reason: part.default_exclusion_reason, notes: '', fromDefault: true }
    }
    return { action: 'scrap', disposition: '', credit: '', reason: null, notes: '', fromDefault: false }
}

/** A saved decision (a get_batch_scrap entry) as the page holds it. */
export function savedDecision(entry) {
    if (entry?.excluded) {
        // Opened with Change, so shown open even when it came from the part's default.
        return { action: 'exclude', disposition: '', credit: '', reason: entry.excluded.reason, notes: entry.excluded.notes ?? '', fromDefault: Boolean(entry.excluded.from_default), collapsed: false }
    }
    if (entry?.scrap) {
        return { action: 'scrap', disposition: entry.scrap.disposition ?? '', credit: entry.scrap.credit != null ? String(entry.scrap.credit) : '', reason: null, notes: '', fromDefault: false }
    }
    return null
}

/** What a decision still needs, in the words the row shows; null when it is complete. */
export function decisionProblem(d) {
    if (!d) return 'Choose Generate scrap or Exclude from scrap.'
    if (d.action === 'scrap') {
        if (!d.disposition) return 'Pick what happened to the old part: returned to NVS, or kept by the vendor.'
        if (d.disposition === 'retained_by_vendor_with_credit') {
            const amount = Number(String(d.credit ?? '').trim())
            if (!/^\d{1,8}(\.\d{1,2})?$/.test(String(d.credit ?? '').trim()) || !(amount > 0)) return 'Enter the vendor credit amount.'
        }
        return null
    }
    if (d.action === 'exclude') {
        if (!d.reason) return 'Pick why it is excluded.'
        if (d.reason === 'other' && !String(d.notes ?? '').trim()) return 'Say why it is excluded — a note is needed for "Other".'
        return null
    }
    return 'Choose Generate scrap or Exclude from scrap.'
}

/** "Scrap — Returned to NVS" / "Excluded — Consumable", for a saved or chosen decision. */
export function decisionText(d) {
    if (!d) return 'Not decided'
    if (d.action === 'exclude') return `Excluded — ${exclusionReasonLabel(d.reason)}${d.notes ? ` (${d.notes})` : ''}`
    const credit = d.disposition === 'retained_by_vendor_with_credit' && d.credit !== '' ? ` · ₹${Number(d.credit).toFixed(2)} credit` : ''
    return `Scrap — ${dispositionLabel(d.disposition)}${credit}`
}

/** Where a saved part's scrap is now: "In storage · Bannerghatta", "Sold", "No scrap". */
export function scrapNowText(entry) {
    if (entry?.scrap) {
        if (entry.scrap.status === 'in_storage') return `In storage${entry.scrap.workshop ? ` · ${entry.scrap.workshop}` : ''}`
        const words = scrapStatusWords(entry.scrap.status)
        return words.charAt(0).toUpperCase() + words.slice(1)
    }
    return entry?.excluded ? 'No scrap' : 'Not decided'
}

const entryKey = (lineId, vehicleKey) => `${lineId}|${vehicleKey}`
const entryName = e => partLabel(e.part_name, e.part_code)
const entryRef = e => `${entryName(e)} from ${e.vehicle_number} (JC-${e.job_card_number})`
const isPermanent = e => PERMANENT_SCRAP_STATUSES.includes(e?.scrap?.status)
const inStorage = e => e?.scrap?.status === 'in_storage'

/**
 * The Scrap section's blocks, one per Part bill item, from the page's worked-out bill
 * items (`work`, from workOut), with the saved decisions (`saved`, get_batch_scrap).
 * `savedSites` maps a saved vehicle line id to the site it was saved with.
 *
 * Each block: { lineId, partId, part, name, unit, ready, totalQty, vehicles: [{ key,
 * vehicle_number, qty (mirrorQty), saved (entry|null), change: null|'quantity'|'part'|'site' }] }.
 * `removed`: saved copies with no place on the page any more — { entry, why:
 * 'vehicle' | 'line' | 'quantity' }.
 */
export function scrapBlocks({ work, rows, parts = [], saved = [], savedSites = new Map() }) {
    const byEntry = new Map((saved ?? []).map(e => [entryKey(e.line_id, e.vehicle), e]))
    const rowByKey = new Map((rows ?? []).map(r => [r.key, r]))
    const used = new Set()
    const blocks = (work?.items ?? [])
        .filter(it => it.line.type === 'part' && it.line.partId)
        .map(it => {
            const part = parts.find(p => p.id === it.line.partId) ?? null
            const unit = part?.unit ?? it.line.unit ?? 'pcs'
            const ready = !it.qtyProblem && it.keys.length > 0 && it.keys.every(k => Number.isFinite(it.qty.get(k)) && it.qty.get(k) > 0)
            const vehicles = it.keys
                .filter(k => !(Number(it.qty.get(k)) === 0))
                .map(k => {
                    const qty = mirrorQty(it.qty.get(k))
                    const entry = byEntry.get(entryKey(it.line.id, k)) ?? null
                    if (entry) used.add(entryKey(it.line.id, k))
                    const row = rowByKey.get(k)
                    let change = null
                    if (entry) {
                        if (entry.part_id !== it.line.partId) change = 'part'
                        else if (savedSites.has(k) && row && row.site !== savedSites.get(k)) change = 'site'
                        else if (Number(entry.quantity) !== qty) change = 'quantity'
                    }
                    return { key: k, vehicle_number: row?.vehicle_number ?? entry?.vehicle_number ?? '', qty, qtyText: qtyText(it.qty.get(k)), saved: entry, change }
                })
            return { lineId: it.line.id, partId: it.line.partId, part, name: it.name, unit, ready, totalQty: it.line.quantity, vehicles }
        })
    const partLines = new Map(blocks.map(b => [b.lineId, b]))
    const removed = (saved ?? [])
        .filter(e => !used.has(entryKey(e.line_id, e.vehicle)))
        .map(e => ({
            entry: e,
            why: !rowByKey.has(e.vehicle) ? 'vehicle' : partLines.has(e.line_id) ? 'quantity' : 'line',
        }))
    return { blocks, removed }
}

/**
 * How a block is decided now, from what the page holds for it (`choice`: { mode, shared,
 * each: { key: decision }, changing: { key: true } }). A vehicle needs a decision when it
 * has none saved, its saved one no longer fits (quantity, part or site changed), or Change
 * was pressed. The block can be decided once for all its vehicles while none keeps a
 * saved decision and none has scrap that has moved on.
 */
export function resolveBlock(block, choice = {}) {
    const keeps = v => v.saved && !v.change && !choice.changing?.[v.key]
    const needs = block.vehicles.filter(v => !keeps(v))
    // Scrap that has moved on (sold, written off, refurbished) is shown on its own row.
    const canShare = block.vehicles.length >= 2 && block.vehicles.every(v => (!v.saved || v.change) && !isPermanent(v.saved))
    const mode = canShare ? (choice.mode ?? 'shared') : 'each'
    const shared = choice.shared ?? initialDecision(block.part)
    const each = key => {
        if (choice.each?.[key]) return choice.each[key]
        const v = block.vehicles.find(x => x.key === key)
        if (v?.saved && !v.change && choice.changing?.[key]) return savedDecision(v.saved) ?? initialDecision(block.part)
        return initialDecision(block.part)
    }
    return { mode, canShare, shared, each, needs, keeps }
}

/**
 * What still stops the save, in the words the list under Save shows, and each row's
 * message. Also refuses, as the database does, a change to a part whose scrap has moved on.
 */
export function scrapProblems({ blocks, removed, choices = {} }) {
    const blockers = []
    const rowErrors = {}
    for (const b of blocks) {
        if (!b.ready) continue
        const r = resolveBlock(b, choices[b.lineId])
        for (const v of b.vehicles) {
            if (v.change && isPermanent(v.saved)) {
                blockers.push(movedOnMessage(v.saved, v.change))
            }
        }
        if (r.mode === 'shared') {
            const problem = decisionProblem(r.shared)
            if (problem) {
                rowErrors[`${b.lineId}|shared`] = problem
                blockers.push(`Decide the scrap of ${b.name} for its ${b.vehicles.length} vehicles in Scrap.`)
            }
        } else {
            for (const v of r.needs) {
                if (v.change && isPermanent(v.saved)) continue
                const problem = decisionProblem(r.each(v.key))
                if (problem) {
                    rowErrors[`${b.lineId}|${v.key}`] = problem
                    blockers.push(`Decide the scrap of ${b.name} for ${v.vehicle_number} (${qtyWords(v.qty, b.unit)}) in Scrap.`)
                }
            }
        }
    }
    for (const { entry, why } of removed) {
        if (isPermanent(entry)) blockers.push(movedOnMessage(entry, why === 'vehicle' ? 'vehicle' : why === 'line' ? 'line' : 'quantity'))
    }
    return { blockers, rowErrors }
}

/** The database's refusal, word for word, for a change to a part whose scrap has moved on. */
export function movedOnMessage(entry, why) {
    const ending = {
        quantity: `its quantity can't change. Put it back to ${qtyWords(entry.quantity, entry.unit)}.`,
        part: 'the part on this bill item can\'t change.',
        site: `${entry.vehicle_number}'s site can't change.`,
        vehicle: `${entry.vehicle_number} can't be taken off the invoice.`,
        line: 'its bill item can\'t be removed.',
    }[why]
    return `The scrap of ${entryRef(entry)} has been ${scrapStatusWords(entry.scrap?.status)}, so ${ending}`
}

/** The amber note on a row whose saved decision no longer fits. */
export function changedNote(v, unit, oldName) {
    const storage = inStorage(v.saved)
        ? ` Its scrap of ${qtyWords(v.saved.quantity, v.saved.unit ?? unit)} still in storage is removed from the Scrap page when you save.`
        : ''
    if (v.change === 'quantity') return `Quantity changed from ${qtyWords(v.saved.quantity, unit)} to ${qtyWords(v.qty, unit)} — decide again.${storage}`
    if (v.change === 'site') return `Site changed — decide again.${storage}`
    if (v.change === 'part') return `The part changed from ${oldName ?? entryName(v.saved)} — decide again.${storage}`
    return ''
}

/** The notes above the section for saved copies that leave the invoice with scrap still in storage. */
export function removedNotes(removed) {
    return removed
        .filter(({ entry }) => inStorage(entry))
        .map(({ entry, why }) => (why === 'vehicle'
            ? `${entry.vehicle_number} was taken off the invoice — its scrap still in storage (${entryName(entry)}, ${qtyWords(entry.quantity, entry.unit)}) is removed from the Scrap page when you save.`
            : `${entryName(entry)} is no longer billed for ${entry.vehicle_number} — its scrap still in storage (${qtyWords(entry.quantity, entry.unit)}) is removed from the Scrap page when you save.`))
}

const toPayload = (lineId, key, d, directive) => {
    const out = { line_id: lineId, vehicle: key, action: d.action }
    if (d.action === 'exclude') {
        out.exclusion_reason = d.reason
        out.exclusion_notes = String(d.notes ?? '').trim() || null
        out.from_default = Boolean(d.fromDefault)
    } else {
        out.outsource_disposition = d.disposition
        if (d.disposition === 'retained_by_vendor_with_credit') out.outsource_credit_amount = String(d.credit).trim()
    }
    if (directive?.kind === 'set') out.set_as_default = true
    if (directive?.kind === 'clear') out.clear_default = true
    return out
}

/**
 * The part default a decision can offer: "Always exclude … in future" when excluded as
 * Consumable or Destroyed on removal and the part doesn't already say so; "Stop excluding …
 * by default" when a part excluded by default is scrapped. As the job card popup.
 */
export function defaultOffer(part, d) {
    if (!part?.id || !d) return null
    if (d.action === 'exclude' && ['consumable', 'destroyed_on_removal'].includes(d.reason)) {
        if (part.default_exclude_from_scrap && part.default_exclusion_reason === d.reason) return null
        return { partId: part.id, partName: partLabel(part.name, part.part_code), kind: 'set', reason: d.reason }
    }
    if (d.action === 'scrap' && part.default_exclude_from_scrap) {
        return { partId: part.id, partName: partLabel(part.name, part.part_code), kind: 'clear', reason: null }
    }
    return null
}

/**
 * The decisions sent inside p_invoice.scrap_decisions: every vehicle that needs one (a
 * shared decision goes to each of its vehicles), with the part defaults ticked
 * (`partDefaults`: { partId: { kind, reason } }) riding on the decisions that offer them.
 * Also the part default changes to confirm before saving.
 */
export function scrapPayload({ blocks, choices = {}, partDefaults = {} }) {
    const decisions = []
    const directives = new Map()
    for (const b of blocks) {
        if (!b.ready) continue
        const r = resolveBlock(b, choices[b.lineId])
        const pick = d => {
            const offer = defaultOffer(b.part, d)
            const picked = offer && partDefaults[offer.partId]
            return picked && picked.kind === offer.kind && picked.reason === offer.reason ? offer : null
        }
        for (const v of r.needs) {
            if (v.change && isPermanent(v.saved)) continue
            const d = r.mode === 'shared' ? r.shared : r.each(v.key)
            const directive = pick(d)
            if (directive) directives.set(directive.partId, directive)
            decisions.push(toPayload(b.lineId, v.key, d, directive))
        }
    }
    return { decisions, directives: [...directives.values()] }
}

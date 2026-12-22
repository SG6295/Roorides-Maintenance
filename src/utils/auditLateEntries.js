import { istWhen } from './istClock'
import { auditLineKey } from './auditSheet'
import { formatPartCode } from './codeLabels'
import { companyLabel } from '../constants/vehicleCompanies'

/**
 * Late entries in a stock audit (MAIN-248): stock changes recorded at the workshop after the
 * audit started — purchase bills and job cards submitted late, corrections to older ones,
 * moves between workshops. Finance ticks the ones that happened before the count and presses
 * Update expected qty; Expected = the sheet's figure + the entries taken in. Rows come from
 * get_audit_late_entries; every word the screens show about them is here.
 */

export const NOTE_REQUIRED_TEXT = "Say why the job card's spares were entered after the audit started."

const num = v => Number(v ?? 0)

const fmt = n => {
    const v = num(n)
    return Number.isInteger(v) ? String(v) : String(Number(v.toFixed(2)))
}

/** "+2", "−2", "0" — with a real minus sign, as the review table shows differences. */
export const signedQty = n => {
    const v = num(n)
    if (v > 0) return `+${fmt(v)}`
    if (v < 0) return `−${fmt(-v)}`
    return '0'
}

/** One entry is one stock-record source for one part and company. */
export const entryKey = e => `${e.source_id}|${e.part_id}|${e.company}`

/** The audit line an entry moves. */
export const entryLineKey = e => auditLineKey(e.part_id, e.company)

const DAY = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short' })
const dayOf = value => {
    if (!value) return ''
    // A bare date (an invoice date) is a calendar day, not an instant.
    const d = /^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(`${value}T12:00:00+05:30`) : new Date(value)
    return Number.isNaN(d.getTime()) ? '' : DAY.format(d)
}
const whenOf = (value, now) => {
    if (!value) return ''
    const s = istWhen(value, { now })
    return s.startsWith('at ') ? `${DAY.format(new Date(value))} ${s}` : s
}

/** The entry, as its row and chip name it: "Purchase PI-285", "Spare on JC-3362 · KA51AM8616". */
export function entryName(e) {
    if (e.family === 'purchase') {
        const what = e.purchase_kind === 'refurbishment' ? 'Refurbishment' : 'Purchase'
        return `${what} ${e.reference ?? ''}`.trim()
    }
    if (e.family === 'spare') {
        return `Spare on ${e.reference ?? 'a job card'}${e.vehicle_number ? ` · ${e.vehicle_number}` : ''}`
    }
    return num(e.quantity_now || e.quantity_taken) >= 0
        ? `Moved in from ${e.reference ?? 'another workshop'}`
        : `Moved out to ${e.reference ?? 'another workshop'}`
}

/** What happened to the source after the audit started. */
export function entryAction(e) {
    const kinds = e.kinds ?? []
    // Gone again: added and removed after the start, or removed after being taken in.
    if (num(e.quantity_now) === 0) {
        if (e.family === 'purchase') return 'line removed'
        if (e.family === 'spare') return 'spare removed'
    }
    if (e.family === 'purchase') {
        if (!e.record_before_start) return 'line added'
        if (kinds.includes('purchase_removed') && num(e.quantity_now) !== 0) return 'line removed'
        if (kinds.includes('purchase_moved')) return 'moved to this workshop or company'
        return 'quantity corrected'
    }
    if (e.family === 'spare') {
        return e.record_before_start ? 'spare removed' : 'spare added'
    }
    return 'stock moved'
}

/** "entered 22 Dec at 11:11 am by Sharan". */
export function enteredText(e, now = new Date()) {
    const when = whenOf(e.entered_at, now)
    return [when && `entered ${when}`, e.entered_by && `by ${e.entered_by}`].filter(Boolean).join(' ')
}

/** When it happened: the invoice date, the work done, the move. */
export function happenedText(e, now = new Date()) {
    if (e.family === 'purchase') {
        return e.invoice_date ? `Invoice ${dayOf(e.invoice_date)}` : 'Invoice date not recorded'
    }
    if (e.family === 'spare') {
        return e.work_done_at ? `Work done ${whenOf(e.work_done_at, now)}` : 'Work not done yet'
    }
    return `Moved ${whenOf(e.moved_at || e.entered_at, now)}`
}

/** The line under "When it happened" for a correction to an older record. */
export function beforeStartNote(e) {
    if (!e.record_before_start) return ''
    if (e.family === 'purchase') return `${e.reference} was entered before the audit started`
    if (e.family === 'spare') return 'The spare was added before the audit started'
    return ''
}

/** "PRT-13 · 32212 bearing" */
export const entryPart = e => [formatPartCode(e.part_code), e.part_name].filter(Boolean).join(' · ')

/** The Taken in? cell. Empty for an entry not taken in. */
export function takenText(e, now = new Date()) {
    if (!e.taken) return ''
    if (e.changed) {
        return num(e.quantity_now) === 0
            ? `Removed since taken in (was ${signedQty(e.quantity_taken)})`
            : `Changed since taken in — was ${signedQty(e.quantity_taken)}, now ${signedQty(e.quantity_now)}`
    }
    const when = whenOf(e.taken_at, now)
    return `Taken in${when ? ` ${when}` : ''}${e.taken_by ? ` by ${e.taken_by}` : ''} — untick to take it out`
}

/**
 * The chips a review-table line shows for its late entries: taken in (green), changed since
 * taken in (orange), not taken in (grey).
 */
export function lineChips(entries) {
    return entries.map(e => {
        if (e.taken && e.changed) {
            return {
                key: entryKey(e),
                tone: 'changed',
                text: num(e.quantity_now) === 0
                    ? `${e.reference} removed since taken in (was ${signedQty(e.quantity_taken)})`
                    : `${e.reference} changed since taken in (was ${signedQty(e.quantity_taken)}, now ${signedQty(e.quantity_now)})`,
            }
        }
        if (e.taken) return { key: entryKey(e), tone: 'taken', text: `${signedQty(e.quantity_taken)} taken in · ${e.reference}` }
        return { key: entryKey(e), tone: 'not_taken', text: `${signedQty(e.quantity_now)} not taken in · ${e.reference}` }
    })
}

/** Entries grouped by the audit line they move. */
export function entriesByLine(entries) {
    const map = new Map()
    for (const e of entries) {
        const k = entryLineKey(e)
        if (!map.has(k)) map.set(k, [])
        map.get(k).push(e)
    }
    return map
}

/** The ticks the popup opens with: entries taken in. Every other entry starts unticked. */
export const initialTicks = entries => new Set(entries.filter(e => e.taken).map(entryKey))

/**
 * What Update expected qty sends: entries ticked that are not taken in, or taken in at a
 * figure that has since changed (taken in again at the new one), and entries taken in that
 * were unticked.
 */
export function planChange(entries, ticked) {
    const key = e => ({ source_id: e.source_id, part_id: e.part_id, company: e.company })
    const takeIn = entries.filter(e => ticked.has(entryKey(e)) && (!e.taken || e.changed) && num(e.quantity_now) !== 0)
    const takeOut = entries.filter(e => e.taken && (!ticked.has(entryKey(e)) || num(e.quantity_now) === 0))
    return {
        take_in: takeIn.map(key),
        take_out: takeOut.map(key),
        count: takeIn.length + takeOut.length,
        needsNote: takeIn.some(e => e.family === 'spare'),
    }
}

/** "Update expected qty (3 entries)" */
export const updateLabel = n => `Update expected qty (${n} ${n === 1 ? 'entry' : 'entries'})`

/** The review box's line. */
export function summaryText(entries) {
    const taken = entries.filter(e => e.taken).length
    const changed = entries.filter(e => e.taken && e.changed).length
    const n = entries.length
    return {
        recorded: `${n} recorded since the audit started`,
        taken: `${taken} taken in`,
        changed: changed > 0 ? `${changed} changed since taken in` : '',
    }
}

/** "last checked 4:40 pm" (or "last checked 21 Dec at 4:40 pm"). */
export function lastCheckedText(checkedAt, now = new Date()) {
    if (!checkedAt) return ''
    const s = istWhen(checkedAt, { now })
    return `last checked ${s.startsWith('at ') ? s.slice(3) : s}`
}

/**
 * Entries in a fresh read that the screen hasn't shown: new ones, or ones whose figure
 * moved since. Complete asks about these first (decision 7).
 */
export function unreviewed(seen, fresh) {
    const before = new Map(seen.map(e => [entryKey(e), num(e.quantity_now)]))
    return fresh.filter(e => !before.has(entryKey(e)) || before.get(entryKey(e)) !== num(e.quantity_now))
}

/** The Complete warning's text for entries not reviewed. */
export function unreviewedMessage(list, checkedAt, now = new Date()) {
    const n = list.length
    const names = list.slice(0, 3).map(e => `${entryName(e)} (${entryPart(e)}, ${signedQty(e.quantity_now)})`)
    const more = n > 3 ? `, and ${n - 3} more` : ''
    const since = checkedAt ? ` after you last checked (${lastCheckedText(checkedAt, now).replace('last checked ', '')})` : ''
    const it = n === 1 ? 'it' : 'them'
    return `${n} late ${n === 1 ? 'entry was' : 'entries were'} recorded${since}: ${names.join('; ')}${more}. If ${n === 1 ? 'it' : 'they'} happened before the count, take ${it} in first.`
}

export const unreviewedTitle = n => `${n} late ${n === 1 ? 'entry' : 'entries'} you haven't reviewed`

/** Expected = the sheet's figure + entries taken in. */
export const expectedOf = item => num(item.system_qty) + num(item.late_qty)

/** "1 on sheet + 2" under Expected, when entries are taken in. */
export function expectedNote(item) {
    const late = num(item.late_qty)
    if (late === 0) return ''
    return `${fmt(item.system_qty)} on sheet ${late > 0 ? '+' : '−'} ${fmt(Math.abs(late))}`
}

/**
 * The completed audit's record and its export sheet: one row per entry taken in or out,
 * per update, oldest first.
 */
export function recordRows(updates, now = new Date()) {
    const rows = []
    for (const u of updates) {
        const add = (list, action) => {
            for (const x of list ?? []) {
                const e = { ...x.entry, quantity_now: x.quantity, part_id: x.part_id, company: x.company }
                rows.push({
                    updateId: u.id,
                    at: u.created_at,
                    by: u.performed_by_name || '—',
                    note: u.note || '',
                    action: action === 'in' ? 'Taken in' : x.taken_out_reason === 'replaced' ? 'Replaced by its new figure' : 'Taken out',
                    entry: `${entryName(e)} · ${entryAction(e)}`,
                    happened: happenedText(e, now),
                    partCode: formatPartCode(e.part_code) ?? '',
                    part: e.part_name ?? '',
                    company: x.company,
                    belongsTo: companyLabel(x.company),
                    quantity: num(x.quantity),
                })
            }
        }
        add(u.taken_out, 'out')
        add(u.taken_in, 'in')
    }
    return rows
}

/** The export's "Late entries taken in" sheet. */
export function recordSheetRows(updates, now = new Date()) {
    return recordRows(updates, now).map(r => ({
        'Update Time': whenOf(r.at, now),
        'By': r.by,
        'Note': r.note,
        'Action': r.action,
        'Entry': r.entry,
        'When It Happened': r.happened,
        'Part Code': r.partCode,
        'Part': r.part,
        'Belongs To': r.belongsTo,
        'Qty': r.quantity,
    }))
}

/** A server refusal, in words, by its HINT. */
export function lateEntryError(error) {
    const hint = error?.hint ?? ''
    const msg = error?.message ?? 'Something went wrong.'
    if (hint === 'LATE_ENTRY_STALE') return msg
    if (hint === 'LATE_ENTRY_NOTE_REQUIRED') return NOTE_REQUIRED_TEXT
    return msg
}

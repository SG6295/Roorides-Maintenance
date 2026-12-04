import { formatDate } from './datetime'
import { formatPartCode } from './codeLabels'

/**
 * Part pictures (MAIN-177). Each picture is a Google Drive file in the app's single folder,
 * shared by link, so it can be shown straight from Drive at any size. One picture in use is
 * the part's Main picture; pictures are never deleted, only taken out of use (with a reason).
 */

/** The quick picks offered when a picture is taken out of use; any typed reason works too. */
export const TAKE_OUT_REASONS = ['Blurry', 'Wrong part', 'Better picture added', 'Shows old packaging']

/**
 * A part picture at a given width, for <img src>. Served by the part-picture edge function,
 * which reads Drive with the app's service account: Drive's own image addresses are refused
 * at random in a browser signed into a Google account (checked on staging, MAIN-177).
 */
export function driveImageUrl(fileId, width = 200) {
    if (!fileId) return null
    const base = import.meta.env.VITE_SUPABASE_URL ?? ''
    return `${base}/functions/v1/part-picture?id=${encodeURIComponent(fileId)}&w=${width}`
}

/** The Part page's address: /parts/PRT-57. */
export function partPath(code) {
    return `/parts/${formatPartCode(code)}`
}

/** Today in India, as "yyyy-MM-dd" — a picture's file name carries the Indian day. */
export function istDateKey(now = new Date()) {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now)
}

/**
 * The Drive file name, so a picture can be found by searching Drive:
 * "PRT-57 Engine Oil 2026-12-04 (2).jpg". `n` counts the pictures added together.
 */
export function pictureFileName(part, n, now = new Date()) {
    const code = formatPartCode(part?.part_code)
    const name = String(part?.name ?? '').replace(/[\\/]/g, ' ').replace(/\s+/g, ' ').trim()
    const base = [code, name, istDateKey(now)].filter(Boolean).join(' ')
    return `${base}${n > 1 ? ` (${n})` : ''}.jpg`
}

/** A picture's caption, or "Picture added 3 Dec 2026" when it has none. */
export function pictureLabel(picture) {
    if (!picture) return 'Picture'
    return picture.caption || `Picture added ${formatDate(picture.added_at)}`
}

/** The in-use pictures, Main first, then in the order they were added. */
export function sortInUse(pictures = []) {
    return pictures
        .filter(p => p.in_use)
        .sort((a, b) => (b.is_main - a.is_main) || String(a.added_at).localeCompare(String(b.added_at)))
}

/**
 * Rows of in-use pictures ({ part_id, drive_file_id, is_main }) → Map of part_id →
 * { mainFileId, count }. What every thumbnail in a list or picker reads.
 */
export function summarizePictures(rows = []) {
    const map = new Map()
    for (const row of rows) {
        const entry = map.get(row.part_id) ?? { mainFileId: null, count: 0 }
        entry.count += 1
        if (row.is_main) entry.mainFileId = row.drive_file_id
        map.set(row.part_id, entry)
    }
    return map
}

const WHERE_LABELS = {
    record_purchase: 'Record Purchase',
    edit_purchase: 'Edit Purchase',
    record_refurbishment: 'Record Refurbishment',
    part_page: 'Part page',
}

/** "Record Purchase PI-257", "Edit Purchase PI-257", "Part page". */
export function whereLabel(kind, purchaseNumber) {
    const label = WHERE_LABELS[kind] ?? 'Part page'
    return kind !== 'part_page' && purchaseNumber != null ? `${label} PI-${purchaseNumber}` : label
}

/** How many pictures, in words: "1 picture", "3 pictures". */
export function picturesCount(n) {
    return `${n} picture${n === 1 ? '' : 's'}`
}

/**
 * One Picture history entry in words. `byId` maps picture id → picture, to name the
 * picture by its caption (or the day it was added).
 */
export function historyText(event, byId = new Map()) {
    const name = id => `"${pictureLabel(byId.get(id))}"`
    const first = event.picture_ids?.[0]
    const newMain = event.detail?.new_main_id
    switch (event.action) {
        case 'added':
            return `Added ${picturesCount(event.picture_ids?.length ?? 0)}`
        case 'made_main':
            return `Made ${name(first)} the Main picture`
        case 'taken_out':
            return `Took ${name(first)} out of use — ${event.reason}${newMain ? `. ${name(newMain)} is now Main.` : ''}`
        case 'put_back':
            return `Put ${name(first)} back in use${newMain ? ' as the Main picture' : ''}`
        case 'caption_changed': {
            const to = event.detail?.new_caption
            const from = event.detail?.old_caption
            if (!to) return `Removed the caption "${from}"`
            return from ? `Changed the caption "${from}" to "${to}"` : `Added the caption "${to}"`
        }
        default:
            return event.action
    }
}

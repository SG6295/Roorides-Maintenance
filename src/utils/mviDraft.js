/**
 * A new multi-vehicle invoice kept as it is typed (MAIN-239), in this browser's storage —
 * never in the database. One per person: the key carries the signed-in user's id, so
 * another person on the same browser never sees it, and it survives sign-out. Kept until
 * the invoice is saved or Clear form is pressed; no time limit (owner, 18 Dec).
 *
 * Edit and Resubmit of a saved invoice keep nothing (owner decision): the read-only page
 * and Edit would otherwise show different versions.
 *
 * When one tab saves the invoice it writes the saved marker, which other tabs hear through
 * the browser's `storage` event and stop, so the same bill isn't saved twice.
 */
import { istWhen } from './istClock'

const VERSION = 1
export const draftKey = userId => `nvs.mviDraft.${userId}`
export const savedKey = userId => `nvs.mviDraftSaved.${userId}`

/** What a new invoice's page holds before anything is typed. */
export function blankDraftState(emptyInvoiceForm) {
    return {
        supplierId: '',
        invoiceUrl: '',
        billedTo: '',
        activityTime: '',
        rows: [],
        invoiceForm: { ...emptyInvoiceForm, lines: [] },
        copy: { category: false, severity: false },
        scrapChoices: {},
        partDefaults: {},
    }
}

const storage = () => (typeof window !== 'undefined' ? window.localStorage : null)

/** The kept invoice ({ savedAt, state }) or null — a broken or older-shaped value is ignored. */
export function readDraft(userId, store = storage()) {
    if (!userId || !store) return null
    try {
        const kept = JSON.parse(store.getItem(draftKey(userId)))
        if (kept?.v !== VERSION || !kept.state || typeof kept.state !== 'object' || !kept.savedAt) return null
        const s = kept.state
        if (!Array.isArray(s.rows) || !s.invoiceForm || !Array.isArray(s.invoiceForm.lines)) return null
        return { savedAt: kept.savedAt, state: s }
    } catch {
        return null
    }
}

/** Keeps the state; returns false when the browser refused (full or blocked). */
export function writeDraft(userId, state, { now = new Date(), store = storage() } = {}) {
    if (!userId || !store) return false
    try {
        store.setItem(draftKey(userId), JSON.stringify({ v: VERSION, savedAt: now.toISOString(), state }))
        return true
    } catch {
        return false
    }
}

export function clearDraft(userId, store = storage()) {
    if (!userId || !store) return
    try { store.removeItem(draftKey(userId)) } catch { /* nothing kept */ }
}

/** After a save: the kept invoice goes, and other tabs are told which MVI it became. */
export function markSaved(userId, batchNumber, { now = new Date(), store = storage() } = {}) {
    clearDraft(userId, store)
    if (!userId || !store) return
    try { store.setItem(savedKey(userId), JSON.stringify({ number: batchNumber, at: now.toISOString() })) } catch { /* best effort */ }
}

/** The MVI number from a saved marker's storage-event value, or null. */
export function savedNumberFrom(value) {
    try {
        const n = JSON.parse(value)?.number
        return Number.isInteger(n) ? n : null
    } catch {
        return null
    }
}

/** "Filled in with what you typed on this computer today at 3:42 pm. Not saved yet." */
export function filledInNote(savedAt, now = new Date()) {
    return `Filled in with what you typed on this computer ${istWhen(savedAt, { now, on: true, today: 'today ' })}. Not saved yet.`
}

export const CLEAR_FORM_CONFIRM = {
    title: 'Clear the form?',
    message: "Everything typed on this new invoice will be removed, including the uploaded invoice file. This can't be undone.",
    confirmLabel: 'Clear form',
}

/** The other tab's box once one tab has saved the invoice. */
export const savedElsewhereMessage = label => `This invoice was saved as ${label} in another tab. Saving it here too would make a second invoice for the same bill.`

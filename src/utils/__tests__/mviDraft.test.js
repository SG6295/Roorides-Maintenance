import { describe, it, expect } from 'vitest'
import {
    blankDraftState, readDraft, writeDraft, clearDraft, markSaved, savedNumberFrom,
    filledInNote, draftKey, savedKey, savedElsewhereMessage,
} from '../mviDraft'
import { istWhen } from '../istClock'

function memoryStore() {
    const m = new Map()
    return {
        getItem: k => (m.has(k) ? m.get(k) : null),
        setItem: (k, v) => { m.set(k, String(v)) },
        removeItem: k => { m.delete(k) },
        dump: () => Object.fromEntries(m),
    }
}

const EMPTY = { invoiceNo: '', approvedEntered: false, lines: [{ old: true }] }
// 18 Dec 2026, 15:42 in India.
const NOW = new Date('2026-12-18T10:12:00Z')

describe('blankDraftState', () => {
    it('is the same every time, with no vehicles or bill items', () => {
        expect(JSON.stringify(blankDraftState(EMPTY))).toBe(JSON.stringify(blankDraftState(EMPTY)))
        expect(blankDraftState(EMPTY).invoiceForm.lines).toEqual([])
        expect(blankDraftState(EMPTY).rows).toEqual([])
    })
})

describe('kept invoice', () => {
    it('round-trips, per person', () => {
        const store = memoryStore()
        const state = { ...blankDraftState(EMPTY), supplierId: 's1', invoiceUrl: 'https://drive/x' }
        expect(writeDraft('u1', state, { now: NOW, store })).toBe(true)
        expect(readDraft('u1', store)).toEqual({ savedAt: NOW.toISOString(), state })
        expect(readDraft('u2', store)).toBeNull()
        clearDraft('u1', store)
        expect(readDraft('u1', store)).toBeNull()
    })

    it('ignores a broken or older-shaped value', () => {
        const store = memoryStore()
        store.setItem(draftKey('u1'), '{not json')
        expect(readDraft('u1', store)).toBeNull()
        store.setItem(draftKey('u1'), JSON.stringify({ v: 0, savedAt: 'x', state: {} }))
        expect(readDraft('u1', store)).toBeNull()
        store.setItem(draftKey('u1'), JSON.stringify({ v: 1, savedAt: 'x', state: { rows: 'no' } }))
        expect(readDraft('u1', store)).toBeNull()
    })

    it('does nothing without a signed-in person', () => {
        const store = memoryStore()
        expect(writeDraft(undefined, blankDraftState(EMPTY), { store })).toBe(false)
        expect(readDraft(undefined, store)).toBeNull()
    })

    it('says false when the browser refuses to keep it', () => {
        const store = { setItem: () => { throw new Error('QuotaExceededError') } }
        expect(writeDraft('u1', blankDraftState(EMPTY), { store })).toBe(false)
    })

    it('markSaved removes the kept invoice and tells other tabs the MVI number', () => {
        const store = memoryStore()
        writeDraft('u1', blankDraftState(EMPTY), { now: NOW, store })
        markSaved('u1', 22, { now: NOW, store })
        expect(readDraft('u1', store)).toBeNull()
        expect(savedNumberFrom(store.getItem(savedKey('u1')))).toBe(22)
        expect(savedNumberFrom(null)).toBeNull()
        expect(savedNumberFrom('junk')).toBeNull()
    })
})

describe('wording', () => {
    it('says when it was typed, in Indian time', () => {
        expect(filledInNote('2026-12-18T10:12:00Z', NOW)).toBe('Filled in with what you typed on this computer today at 3:42 pm. Not saved yet.')
        expect(filledInNote('2026-12-17T03:30:00Z', NOW)).toBe('Filled in with what you typed on this computer on 17 Dec at 9:00 am. Not saved yet.')
    })

    it('uses the Indian day near midnight', () => {
        // 19:00 UTC on 17 Dec is 00:30 on 18 Dec in India — today.
        expect(istWhen('2026-12-17T19:00:00Z', { now: NOW })).toBe('at 12:30 am')
        expect(istWhen('2026-12-17T18:00:00Z', { now: NOW, on: true })).toBe('on 17 Dec at 11:30 pm')
    })

    it('names the saved MVI in the other tab', () => {
        expect(savedElsewhereMessage('MVI-22')).toBe('This invoice was saved as MVI-22 in another tab. Saving it here too would make a second invoice for the same bill.')
    })
})

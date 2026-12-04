import { describe, it, expect } from 'vitest'
import {
    driveImageUrl, partPath, istDateKey, pictureFileName, pictureLabel, sortInUse,
    summarizePictures, whereLabel, historyText, picturesCount,
} from '../partPictures'

describe('part pictures', () => {
    it('shows a Drive file at a width', () => {
        expect(driveImageUrl('abc', 80)).toMatch(/\/functions\/v1\/part-picture\?id=abc&w=80$/)
        expect(driveImageUrl(null)).toBeNull()
    })

    it('addresses the Part page by its code', () => {
        expect(partPath(57)).toBe('/parts/PRT-57')
    })

    it('names the file after the part and the Indian day', () => {
        // 20:00 UTC on 3 Dec is 01:30 on 4 Dec in India.
        const late = new Date('2026-12-03T20:00:00Z')
        expect(istDateKey(late)).toBe('2026-12-04')
        expect(pictureFileName({ name: 'Engine  Oil/5W', part_code: 57 }, 1, late)).toBe('PRT-57 Engine Oil 5W 2026-12-04.jpg')
        expect(pictureFileName({ name: 'Engine Oil', part_code: 57 }, 2, late)).toBe('PRT-57 Engine Oil 2026-12-04 (2).jpg')
    })

    it('labels a picture by its caption, else by the day it was added', () => {
        expect(pictureLabel({ caption: '20 litre can', added_at: '2026-12-03T10:00:00+00:00' })).toBe('20 litre can')
        expect(pictureLabel({ caption: null, added_at: '2026-12-03T10:00:00+00:00' })).toBe('Picture added 03 Dec 2026')
    })

    it('puts Main first, then the oldest, and leaves out pictures not in use', () => {
        const rows = [
            { id: 'a', in_use: true, is_main: false, added_at: '2026-12-01T00:00:00Z' },
            { id: 'b', in_use: false, is_main: false, added_at: '2026-11-01T00:00:00Z' },
            { id: 'c', in_use: true, is_main: true, added_at: '2026-12-02T00:00:00Z' },
            { id: 'd', in_use: true, is_main: false, added_at: '2026-11-30T00:00:00Z' },
        ]
        expect(sortInUse(rows).map(r => r.id)).toEqual(['c', 'd', 'a'])
    })

    it('summarises the in-use pictures per part', () => {
        const map = summarizePictures([
            { part_id: 'p1', drive_file_id: 'f1', is_main: false },
            { part_id: 'p1', drive_file_id: 'f2', is_main: true },
            { part_id: 'p2', drive_file_id: 'f3', is_main: true },
        ])
        expect(map.get('p1')).toEqual({ mainFileId: 'f2', count: 2 })
        expect(map.get('p2')).toEqual({ mainFileId: 'f3', count: 1 })
        expect(map.get('p3')).toBeUndefined()
    })

    it('says where a change was made', () => {
        expect(whereLabel('record_purchase', 257)).toBe('Record Purchase PI-257')
        expect(whereLabel('record_purchase', null)).toBe('Record Purchase')
        expect(whereLabel('edit_purchase', 12)).toBe('Edit Purchase PI-12')
        expect(whereLabel('record_refurbishment', 9)).toBe('Record Refurbishment PI-9')
        expect(whereLabel('part_page', 5)).toBe('Part page')
    })

    it('words every history entry', () => {
        const byId = new Map([
            ['a', { caption: 'Front', added_at: '2026-12-03T10:00:00Z' }],
            ['b', { caption: null, added_at: '2026-12-03T10:00:00Z' }],
        ])
        expect(picturesCount(1)).toBe('1 picture')
        expect(historyText({ action: 'added', picture_ids: ['a', 'b'] }, byId)).toBe('Added 2 pictures')
        expect(historyText({ action: 'made_main', picture_ids: ['a'] }, byId)).toBe('Made "Front" the Main picture')
        expect(historyText({ action: 'taken_out', picture_ids: ['a'], reason: 'Blurry', detail: { new_main_id: 'b' } }, byId))
            .toBe('Took "Front" out of use — Blurry. "Picture added 03 Dec 2026" is now Main.')
        expect(historyText({ action: 'taken_out', picture_ids: ['b'], reason: 'Wrong part', detail: {} }, byId))
            .toBe('Took "Picture added 03 Dec 2026" out of use — Wrong part')
        expect(historyText({ action: 'put_back', picture_ids: ['a'], detail: { new_main_id: 'a' } }, byId)).toBe('Put "Front" back in use as the Main picture')
        expect(historyText({ action: 'put_back', picture_ids: ['a'], detail: {} }, byId)).toBe('Put "Front" back in use')
        expect(historyText({ action: 'caption_changed', picture_ids: ['a'], detail: { old_caption: null, new_caption: 'Front' } }, byId)).toBe('Added the caption "Front"')
        expect(historyText({ action: 'caption_changed', picture_ids: ['a'], detail: { old_caption: 'Old', new_caption: 'Front' } }, byId)).toBe('Changed the caption "Old" to "Front"')
        expect(historyText({ action: 'caption_changed', picture_ids: ['a'], detail: { old_caption: 'Old', new_caption: null } }, byId)).toBe('Removed the caption "Old"')
    })
})

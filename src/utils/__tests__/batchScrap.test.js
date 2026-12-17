import { describe, it, expect } from 'vitest'
import {
    decisionProblem,
    initialDecision,
    mirrorQty,
    movedOnMessage,
    removedNotes,
    resolveBlock,
    scrapBlocks,
    scrapNowText,
    scrapPayload,
    scrapProblems,
    decisionText,
    changedNote,
} from '../batchScrap'

const tube = { id: 'P22', part_code: 22, name: '7.50 tube', unit: 'pcs' }
const bulb = { id: 'P3', part_code: 3, name: '1267 Bulb', unit: 'pcs', default_exclude_from_scrap: true, default_exclusion_reason: 'consumable' }
const rows = [
    { key: 'v46', vehicle_number: 'KA51AB4346', site: 'AECS' },
    { key: 'v47', vehicle_number: 'KA51AB4347', site: 'AECS' },
]
// workOut's shape: each item's vehicles and quantities (thousandths).
const work = (items) => ({
    items: items.map(([id, partId, qty]) => ({
        line: { id, key: id, type: 'part', partId, quantity: String(Object.values(qty).reduce((a, b) => a + b, 0) / 1000) },
        name: partId === 'P22' ? 'PRT-22 · 7.50 tube' : 'PRT-3 · 1267 Bulb',
        keys: Object.keys(qty),
        qty: new Map(Object.entries(qty)),
        qtyProblem: null,
    })),
})
const saved = (vehicle, extra) => ({
    issue_part_id: `ip-${vehicle}`, line_id: 'L1', vehicle, vehicle_number: vehicle === 'v46' ? 'KA51AB4346' : 'KA51AB4347',
    job_card_number: vehicle === 'v46' ? 4607 : 4608, part_id: 'P22', part_code: 22, part_name: '7.50 tube', unit: 'pcs',
    quantity: 2, workshop: 'Bannerghatta', scrap: null, excluded: null, ...extra,
})

describe('quantities as the job card keeps them', () => {
    it('rounds to 2 decimals, at least 0.01, as the database does', () => {
        expect(mirrorQty(2000)).toBe(2)
        expect(mirrorQty(125)).toBe(0.13)
        expect(mirrorQty(4)).toBe(0.01)
    })
})

describe('a new invoice', () => {
    const { blocks, removed } = scrapBlocks({ work: work([['L1', 'P22', { v46: 2000, v47: 1000 }]]), rows, parts: [tube] })

    it('makes one block per Part bill item, decided once for all its vehicles', () => {
        expect(blocks).toHaveLength(1)
        expect(blocks[0].vehicles.map(v => [v.vehicle_number, v.qty])).toEqual([['KA51AB4346', 2], ['KA51AB4347', 1]])
        expect(removed).toEqual([])
        expect(resolveBlock(blocks[0], {}).mode).toBe('shared')
    })

    it('refuses the save until the shared decision is complete, naming the part and its vehicles', () => {
        const { blockers, rowErrors } = scrapProblems({ blocks, removed: [], choices: {} })
        expect(blockers).toEqual(['Decide the scrap of PRT-22 · 7.50 tube for its 2 vehicles in Scrap.'])
        expect(rowErrors['L1|shared']).toBe('Pick what happened to the old part: returned to NVS, or kept by the vendor.')
    })

    it('sends a shared decision to every vehicle', () => {
        const choices = { L1: { shared: { action: 'scrap', disposition: 'returned_to_nvs', credit: '' } } }
        expect(scrapProblems({ blocks, removed: [], choices }).blockers).toEqual([])
        expect(scrapPayload({ blocks, choices }).decisions).toEqual([
            { line_id: 'L1', vehicle: 'v46', action: 'scrap', outsource_disposition: 'returned_to_nvs' },
            { line_id: 'L1', vehicle: 'v47', action: 'scrap', outsource_disposition: 'returned_to_nvs' },
        ])
    })

    it('decides each vehicle separately when asked, naming the one left undecided', () => {
        const choices = { L1: { mode: 'each', each: {
            v46: { action: 'scrap', disposition: 'retained_by_vendor_with_credit', credit: '50' },
            v47: { action: 'exclude', reason: 'other', notes: '' },
        } } }
        const { blockers, rowErrors } = scrapProblems({ blocks, removed: [], choices })
        expect(blockers).toEqual(['Decide the scrap of PRT-22 · 7.50 tube for KA51AB4347 (1 pcs) in Scrap.'])
        expect(rowErrors['L1|v47']).toBe('Say why it is excluded — a note is needed for "Other".')
        const ok = { L1: { mode: 'each', each: { ...choices.L1.each, v47: { action: 'exclude', reason: 'other', notes: 'Burst' } } } }
        expect(scrapPayload({ blocks, choices: ok }).decisions).toEqual([
            { line_id: 'L1', vehicle: 'v46', action: 'scrap', outsource_disposition: 'retained_by_vendor_with_credit', outsource_credit_amount: '50' },
            { line_id: 'L1', vehicle: 'v47', action: 'exclude', exclusion_reason: 'other', exclusion_notes: 'Burst', from_default: false },
        ])
    })

    it('starts a consumable excluded by its default, with nothing left to decide', () => {
        const b = scrapBlocks({ work: work([['L2', 'P3', { v46: 1000, v47: 1000 }]]), rows, parts: [bulb] }).blocks
        expect(initialDecision(bulb)).toMatchObject({ action: 'exclude', reason: 'consumable', fromDefault: true })
        expect(scrapProblems({ blocks: b, removed: [] }).blockers).toEqual([])
        expect(scrapPayload({ blocks: b }).decisions[0]).toMatchObject({ action: 'exclude', exclusion_reason: 'consumable', from_default: true })
    })

    it('carries a ticked "Always exclude … in future" on its decisions and lists it to confirm', () => {
        const choices = { L1: { shared: { action: 'exclude', reason: 'consumable', notes: '' } } }
        const { decisions, directives } = scrapPayload({ blocks, choices, partDefaults: { P22: { kind: 'set', reason: 'consumable' } } })
        expect(decisions.every(d => d.set_as_default)).toBe(true)
        expect(directives).toEqual([{ partId: 'P22', partName: 'PRT-22 · 7.50 tube', kind: 'set', reason: 'consumable' }])
    })
})

describe('editing a saved invoice', () => {
    const stored = [
        saved('v46', { quantity: 2, scrap: { status: 'in_storage', disposition: 'returned_to_nvs', workshop: 'Bannerghatta' } }),
        saved('v47', { quantity: 1, excluded: { reason: 'destroyed_on_removal', notes: null } }),
    ]
    const savedSites = new Map([['v46', 'AECS'], ['v47', 'AECS']])

    it('keeps saved decisions that still fit, and sends nothing for them', () => {
        const { blocks } = scrapBlocks({ work: work([['L1', 'P22', { v46: 2000, v47: 1000 }]]), rows, parts: [tube], saved: stored, savedSites })
        const r = resolveBlock(blocks[0], {})
        expect(r.mode).toBe('each')
        expect(blocks[0].vehicles.map(v => v.change)).toEqual([null, null])
        expect(scrapPayload({ blocks }).decisions).toEqual([])
        expect(scrapNowText(stored[0])).toBe('In storage · Bannerghatta')
        expect(decisionText({ action: 'exclude', reason: 'destroyed_on_removal' })).toBe('Excluded — Destroyed on removal')
    })

    it('asks again for a vehicle whose quantity changed, saying its scrap in storage goes', () => {
        const { blocks } = scrapBlocks({ work: work([['L1', 'P22', { v46: 1000, v47: 1000 }]]), rows, parts: [tube], saved: stored, savedSites })
        const v46 = blocks[0].vehicles[0]
        expect(v46.change).toBe('quantity')
        expect(changedNote(v46, 'pcs')).toBe('Quantity changed from 2 pcs to 1 pcs — decide again. Its scrap of 2 pcs still in storage is removed from the Scrap page when you save.')
        expect(scrapProblems({ blocks, removed: [] }).blockers).toEqual(['Decide the scrap of PRT-22 · 7.50 tube for KA51AB4346 (1 pcs) in Scrap.'])
    })

    it('asks again after a site change, and lets Change reopen a saved decision', () => {
        const moved = rows.map(r => (r.key === 'v47' ? { ...r, site: 'SVIS' } : r))
        const { blocks } = scrapBlocks({ work: work([['L1', 'P22', { v46: 2000, v47: 1000 }]]), rows: moved, parts: [tube], saved: stored, savedSites })
        expect(blocks[0].vehicles[1].change).toBe('site')
        const choices = { L1: { changing: { v46: true } } }
        const sent = scrapPayload({ blocks, choices }).decisions
        expect(sent.map(d => d.vehicle)).toEqual(['v46', 'v47'])
        expect(sent[0]).toMatchObject({ action: 'scrap', outsource_disposition: 'returned_to_nvs' })
        const fromDefault = saved('v47', { quantity: 1, excluded: { reason: 'consumable', notes: null, from_default: true } })
        expect(resolveBlock({ ...blocks[0], vehicles: [{ ...blocks[0].vehicles[1], saved: fromDefault, change: null }] }, { changing: { v47: true } }).each('v47'))
            .toMatchObject({ action: 'exclude', reason: 'consumable', fromDefault: true, collapsed: false })
    })

    it('says what leaves the Scrap page when a vehicle is taken off', () => {
        const { removed } = scrapBlocks({ work: work([['L1', 'P22', { v47: 3000 }]]), rows: [rows[1]], parts: [tube], saved: stored, savedSites })
        expect(removed.map(r => r.why)).toEqual(['vehicle'])
        expect(removedNotes(removed)).toEqual(['KA51AB4346 was taken off the invoice — its scrap still in storage (PRT-22 · 7.50 tube, 2 pcs) is removed from the Scrap page when you save.'])
    })

    it('refuses any change to a part whose scrap was sold, in the database\'s words', () => {
        const sold = [saved('v46', { quantity: 2, scrap: { status: 'sold', disposition: 'returned_to_nvs' } }), stored[1]]
        const { blocks } = scrapBlocks({ work: work([['L1', 'P22', { v46: 1000, v47: 2000 }]]), rows, parts: [tube], saved: sold, savedSites })
        expect(scrapProblems({ blocks, removed: [] }).blockers[0])
            .toBe('The scrap of PRT-22 · 7.50 tube from KA51AB4346 (JC-4607) has been sold, so its quantity can\'t change. Put it back to 2 pcs.')
        expect(scrapPayload({ blocks }).decisions.map(d => d.vehicle)).toEqual(['v47'])
        expect(resolveBlock(blocks[0], {}).mode).toBe('each')
        const gone = scrapBlocks({ work: work([['L1', 'P22', { v47: 3000 }]]), rows: [rows[1]], parts: [tube], saved: sold, savedSites })
        expect(scrapProblems(gone).blockers).toContain('The scrap of PRT-22 · 7.50 tube from KA51AB4346 (JC-4607) has been sold, so KA51AB4346 can\'t be taken off the invoice.')
        expect(movedOnMessage({ ...sold[0], scrap: { status: 'written_off' } }, 'site')).toBe('The scrap of PRT-22 · 7.50 tube from KA51AB4346 (JC-4607) has been written off, so KA51AB4346\'s site can\'t change.')
    })
})

describe('a decision', () => {
    it('needs a disposition, a credit when kept with credit, a reason, and a note for Other', () => {
        expect(decisionProblem({ action: 'scrap', disposition: '' })).toMatch(/^Pick what happened/)
        expect(decisionProblem({ action: 'scrap', disposition: 'retained_by_vendor_with_credit', credit: '0' })).toBe('Enter the vendor credit amount.')
        expect(decisionProblem({ action: 'scrap', disposition: 'retained_by_vendor_with_credit', credit: '12.50' })).toBeNull()
        expect(decisionProblem({ action: 'exclude', reason: null })).toBe('Pick why it is excluded.')
        expect(decisionProblem({ action: 'exclude', reason: 'consumable', notes: '' })).toBeNull()
    })
})

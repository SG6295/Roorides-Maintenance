import { describe, it, expect } from 'vitest'
import { applyLocalList, facetValues, passesFilter, tickValue } from '../localList'
import { parseListState, listStateToParams } from '../listQuery'
import { istDayOf } from '../maintenanceCost'

const DEFAULTS = { sort: 'created_at', dir: 'desc', noDateRange: true }
const state = (patch = {}) => ({ search: '', sort: 'created_at', dir: 'desc', page: 1, pageSize: 20, filters: {}, ...patch })

// created_at as Supabase returns a timestamptz. Item 3 was added at 02:00 IST on 18 Nov,
// which is still 17 Nov in UTC.
const ROWS = [
    { id: 1, part: 'Brake Pad', status: 'in_storage', qty: 2, vehicle: 'KA51AB1', created_at: '2026-11-10T06:00:00+00:00' },
    { id: 2, part: 'Clutch Plate', status: 'sold', qty: 10, vehicle: null, created_at: '2026-11-12T06:00:00+00:00' },
    { id: 3, part: 'brake drum', status: 'in_storage', qty: 1, vehicle: 'KA51AB2', created_at: '2026-11-17T20:30:00+00:00' },
    { id: 4, part: 'PI-10 filter', status: 'written_off', qty: 2, vehicle: 'KA51AB1', created_at: '2026-11-18T06:00:00+00:00' },
]
const OPTIONS = {
    fields: { added_on: r => istDayOf(r.created_at) },
    search: r => [r.part, r.vehicle],
}
const ids = rows => rows.map(r => r.id)

describe('applyLocalList', () => {
    it('sorts newest first by default', () => {
        expect(ids(applyLocalList(ROWS, state(), OPTIONS))).toEqual([4, 3, 2, 1])
    })

    it('sorts text in natural order, ignoring case', () => {
        expect(ids(applyLocalList(ROWS, state({ sort: 'part', dir: 'asc' }), OPTIONS))).toEqual([3, 1, 2, 4])
    })

    it('sorts numbers by size and keeps the loaded order for ties', () => {
        expect(ids(applyLocalList(ROWS, state({ sort: 'qty', dir: 'desc' }), OPTIONS))).toEqual([2, 1, 4, 3])
    })

    it('puts blanks last in both directions', () => {
        expect(ids(applyLocalList(ROWS, state({ sort: 'vehicle', dir: 'asc' }), OPTIONS)).at(-1)).toBe(2)
        expect(ids(applyLocalList(ROWS, state({ sort: 'vehicle', dir: 'desc' }), OPTIONS)).at(-1)).toBe(2)
    })

    it('applies a tick list, including (Blank)', () => {
        const s = state({ filters: { status: { values: ['in_storage'] } } })
        expect(ids(applyLocalList(ROWS, s, OPTIONS))).toEqual([3, 1])
        expect(ids(applyLocalList(ROWS, state({ filters: { vehicle: { values: [null] } } }), OPTIONS))).toEqual([2])
        expect(applyLocalList(ROWS, state({ filters: { status: { values: [] } } }), OPTIONS)).toEqual([])
    })

    it('applies a number between', () => {
        expect(ids(applyLocalList(ROWS, state({ filters: { qty: { min: '2', max: '5' } } }), OPTIONS))).toEqual([4, 1])
    })

    it('filters a date by its Indian day', () => {
        const day18 = state({ filters: { added_on: { from: '2026-11-18', to: '2026-11-18' } } })
        expect(ids(applyLocalList(ROWS, day18, OPTIONS))).toEqual([4, 3])
        const to17 = state({ filters: { added_on: { to: '2026-11-17' } } })
        expect(ids(applyLocalList(ROWS, to17, OPTIONS))).toEqual([2, 1])
    })

    it('searches the listed texts, ignoring case', () => {
        expect(ids(applyLocalList(ROWS, state({ search: 'BRAKE' }), OPTIONS))).toEqual([3, 1])
        expect(ids(applyLocalList(ROWS, state({ search: 'ab1' }), OPTIONS))).toEqual([4, 1])
    })
})

describe('facetValues', () => {
    it('counts a column under every other filter but its own', () => {
        const s = state({ search: 'brake', filters: { status: { values: ['sold'] } } })
        // The status filter itself is ignored, so both brake rows count.
        expect(facetValues(ROWS, s, 'status', OPTIONS)).toEqual([{ value: 'in_storage', n: 2 }])
    })

    it('lists (Blank) last and numbers as text', () => {
        expect(facetValues(ROWS, state(), 'vehicle', OPTIONS)).toEqual([
            { value: 'KA51AB1', n: 2 }, { value: 'KA51AB2', n: 1 }, { value: null, n: 1 },
        ])
        expect(facetValues(ROWS, state(), 'qty', OPTIONS).map(f => f.value)).toEqual(['1', '2', '10'])
    })
})

describe('helpers', () => {
    it('treats blank and missing as one value', () => {
        expect(tickValue('')).toBeNull()
        expect(tickValue(undefined)).toBeNull()
        expect(tickValue(3)).toBe('3')
    })

    it('lets everything through with no filter', () => {
        expect(passesFilter('x', undefined)).toBe(true)
        expect(passesFilter(null, { min: '1' })).toBe(false)
    })

    it('never writes a date range into the address of a list without one', () => {
        const s = parseListState(new URLSearchParams('f.status=sold&rows=50'), DEFAULTS)
        expect(listStateToParams(s, DEFAULTS).toString()).toBe('rows=50&f.status=sold')
    })
})

describe('several values on a row (MAIN-175)', () => {
    const VEHICLES = [
        { id: 1, reg: 'KA51B5997', sites: ['BWIS', 'KUNS'] },
        { id: 2, reg: 'KA01AB1234', sites: ['KUNS'] },
        { id: 3, reg: 'KA02CD9', sites: [] },
    ]
    const opts = {
        fields: { site: r => r.sites },
        search: r => [r.reg],
        normalize: s => s.toLowerCase().replace(/[\s-]/g, ''),
    }

    it('lets a row through when any of its values is ticked', () => {
        const s = state({ sort: 'reg', dir: 'asc', filters: { site: { values: ['BWIS'] } } })
        expect(ids(applyLocalList(VEHICLES, s, opts))).toEqual([1])
    })

    it('treats no values as (Blank)', () => {
        const s = state({ sort: 'reg', dir: 'asc', filters: { site: { values: [null] } } })
        expect(ids(applyLocalList(VEHICLES, s, opts))).toEqual([3])
    })

    it('counts a row once under each of its values', () => {
        expect(facetValues(VEHICLES, state(), 'site', opts)).toEqual([
            { value: 'BWIS', n: 1 }, { value: 'KUNS', n: 2 }, { value: null, n: 1 },
        ])
    })

    it('sorts by the values joined, blanks last', () => {
        expect(ids(applyLocalList(VEHICLES, state({ sort: 'site', dir: 'asc' }), opts))).toEqual([1, 2, 3])
        expect(ids(applyLocalList(VEHICLES, state({ sort: 'site', dir: 'desc' }), opts))).toEqual([2, 1, 3])
    })

    it('passes nothing through a number filter on an array field', () => {
        expect(passesFilter(['1'], { min: '0' })).toBe(false)
    })

    it('compares the search through normalize, so "KA 51 B" finds KA51B5997', () => {
        expect(ids(applyLocalList(VEHICLES, state({ search: 'ka 51-b' }), opts))).toEqual([1])
    })
})

describe('date range box (MAIN-189)', () => {
    const opts = { ...OPTIONS, dateField: r => istDayOf(r.created_at) }

    it('keeps rows whose Indian day is inside the range', () => {
        // Item 3 is 18 Nov in India though 17 Nov in UTC.
        expect(ids(applyLocalList(ROWS, state({ from: '2026-11-18', to: '2026-11-30' }), opts))).toEqual([4, 3])
    })

    it('narrows the tick-list counts too', () => {
        expect(facetValues(ROWS, state({ from: '2026-11-18', to: '2026-11-30' }), 'status', opts))
            .toEqual([{ value: 'in_storage', n: 1 }, { value: 'written_off', n: 1 }])
    })

    it('is ignored without a dateField', () => {
        expect(ids(applyLocalList(ROWS, state({ from: '2026-11-18', to: '2026-11-30' }), OPTIONS))).toEqual([4, 3, 2, 1])
    })
})

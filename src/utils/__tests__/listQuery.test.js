import { describe, it, expect } from 'vitest'
import {
    parseListState, listStateToParams, toServerQuery, tickListFilter, describeFilter, isActiveFilter,
    parsePageSize, pageSlice, DEFAULT_PAGE_SIZE, withOtherParams, isListParam, isListParamOf,
} from '../listQuery'

const defaults = { sort: 'created_at', dir: 'desc', from: '2026-11-01', to: '2026-11-30' }

describe('parseListState', () => {
    it('falls back to the defaults on an empty address', () => {
        expect(parseListState(new URLSearchParams(''), defaults)).toEqual({
            search: '', sort: 'created_at', dir: 'desc', page: 1, pageSize: 20,
            from: '2026-11-01', to: '2026-11-30', filters: {},
        })
    })

    it('reads tick lists, blanks, ranges and dates', () => {
        const s = parseListState(new URLSearchParams(
            'q=brake&sort=site&dir=asc&page=3&from=2026-10-01&to=2026-10-31'
            + '&f.site=BWIS&f.site=KUNS&f.supervisor_name=&min.value=1000&max.value=5000&from.raised_on=2026-10-05'
        ), defaults)
        expect(s.search).toBe('brake')
        expect(s.sort).toBe('site')
        expect(s.dir).toBe('asc')
        expect(s.page).toBe(3)
        expect(s.from).toBe('2026-10-01')
        expect(s.filters).toEqual({
            site: { values: ['BWIS', 'KUNS'] },
            supervisor_name: { values: [null] },
            value: { min: '1000', max: '5000' },
            raised_on: { from: '2026-10-05' },
        })
    })

    it('keeps an explicitly empty date range (all time) rather than the default', () => {
        const s = parseListState(new URLSearchParams('from=&to='), defaults)
        expect(s.from).toBe('')
        expect(s.to).toBe('')
    })

    it('ignores a nonsense page or direction', () => {
        const s = parseListState(new URLSearchParams('page=-2&dir=up'), defaults)
        expect(s.page).toBe(1)
        expect(s.dir).toBe('desc')
    })

    it('reads rows per page, and only the offered choices (MAIN-183)', () => {
        expect(parseListState(new URLSearchParams('rows=100'), defaults).pageSize).toBe(100)
        expect(parseListState(new URLSearchParams('rows=37'), defaults).pageSize).toBe(20)
        expect(parseListState(new URLSearchParams('rows=abc'), defaults).pageSize).toBe(20)
    })
})

describe('parsePageSize', () => {
    it('defaults to 20 rows a page', () => {
        expect(DEFAULT_PAGE_SIZE).toBe(20)
        expect(parsePageSize(null)).toBe(20)
        expect(parsePageSize('50')).toBe(50)
        expect(parsePageSize('1000')).toBe(20)
    })
})

describe('listStateToParams', () => {
    it('round-trips', () => {
        const address = 'q=brake&sort=site&dir=asc&page=2&rows=50&from=2026-10-01&to=2026-10-31&f.site=BWIS&f.site=&min.value=10'
        const state = parseListState(new URLSearchParams(address), defaults)
        const again = parseListState(listStateToParams(state, defaults), defaults)
        expect(again).toEqual(state)
    })

    it('leaves out the default sort and page 1, but always writes the dates', () => {
        const p = listStateToParams(parseListState(new URLSearchParams(''), defaults), defaults)
        expect(p.toString()).toBe('from=2026-11-01&to=2026-11-30')
    })

    it('writes rows per page only when it is not 20', () => {
        const base = parseListState(new URLSearchParams(''), defaults)
        expect(listStateToParams({ ...base, pageSize: 50 }, defaults).get('rows')).toBe('50')
        expect(listStateToParams({ ...base, pageSize: 20 }, defaults).has('rows')).toBe(false)
    })
})

describe('toServerQuery', () => {
    const state = parseListState(new URLSearchParams('q=%20ka01%20&f.status=New&min.value=5'), defaults)

    it('builds a page request', () => {
        expect(toServerQuery(state)).toEqual({
            from: '2026-11-01', to: '2026-11-30', search: 'ka01',
            filters: { status: { values: ['New'] }, value: { min: '5' } },
            sort: 'created_at', dir: 'desc', page: 1, page_size: 20,
        })
    })

    it('asks for the chosen rows per page', () => {
        expect(toServerQuery({ ...state, pageSize: 100 }).page_size).toBe(100)
        // Export asks for its own size, whatever is on screen.
        expect(toServerQuery({ ...state, pageSize: 100 }, { pageSize: 5000 }).page_size).toBe(5000)
    })

    it('builds a facet request without paging', () => {
        const q = toServerQuery(state, { facet: 'site' })
        expect(q.facet).toBe('site')
        expect(q.page).toBeUndefined()
        expect(q.filters.status).toEqual({ values: ['New'] })
    })
})

describe('tickListFilter', () => {
    it('everything ticked is no filter', () => {
        expect(tickListFilter(['A', 'B', null], ['A', null, 'B'])).toBeNull()
    })
    it('a subset is a filter, blanks included', () => {
        expect(tickListFilter(['A', null], ['A', 'B', null])).toEqual({ values: ['A', null] })
    })
    it('nothing ticked filters everything out', () => {
        const f = tickListFilter([], ['A', 'B'])
        expect(f).toEqual({ values: [] })
        expect(isActiveFilter(f)).toBe(true)
    })
})

describe('describeFilter', () => {
    it('names up to two values', () => {
        expect(describeFilter({ values: ['A', null] })).toBe('A, (Blank)')
        expect(describeFilter({ values: [null] }, v => v, 'NA')).toBe('NA')
        expect(describeFilter({ values: ['A', 'B', 'C', 'D'] })).toBe('A, B +2 more')
    })
    it('describes ranges', () => {
        expect(describeFilter({ min: '10', max: '20' })).toBe('10 – 20')
        expect(describeFilter({ from: '2026-11-01' })).toBe('from 2026-11-01')
        expect(describeFilter({ max: '5' })).toBe('up to 5')
    })
})

describe('pageSlice', () => {
    const rows = Array.from({ length: 45 }, (_, i) => i + 1)

    it('cuts one page', () => {
        expect(pageSlice(rows, 1, 20)).toEqual({ rows: rows.slice(0, 20), page: 1, pages: 3, total: 45 })
        expect(pageSlice(rows, 3, 20).rows).toEqual([41, 42, 43, 44, 45])
        expect(pageSlice(rows, 1, 50).rows).toHaveLength(45)
    })

    it('shows the last page when asked for one past the end', () => {
        const s = pageSlice(rows, 9, 20)
        expect(s.page).toBe(3)
        expect(s.rows).toEqual([41, 42, 43, 44, 45])
    })

    it('copes with an empty list', () => {
        expect(pageSlice([], 2, 20)).toEqual({ rows: [], page: 1, pages: 1, total: 0 })
        expect(pageSlice(undefined, 1, 20).total).toBe(0)
    })
})

describe('withOtherParams (MAIN-173)', () => {
    it('keeps a page tab and an open record when the list rewrites its own parameters', () => {
        const prev = new URLSearchParams('tab=history&invoice=PI-257&f.supplier=Old&page=3&q=x')
        const list = new URLSearchParams('f.supplier=New&min.total_amount=100')
        expect(withOtherParams(prev, list).toString())
            .toBe('tab=history&invoice=PI-257&f.supplier=New&min.total_amount=100')
    })

    it('clears every list parameter but nothing else when given no list parameters', () => {
        const prev = new URLSearchParams('tab=consumption&from=2026-11-01&to=2026-11-30&from.used_on=2026-11-02&an.from=x&rows=50&sort=part_name&dir=asc')
        expect(withOtherParams(prev, new URLSearchParams()).toString()).toBe('tab=consumption')
    })

    it('knows which parameters are the list’s', () => {
        expect(['q', 'sort', 'dir', 'page', 'rows', 'from', 'to', 'f.site', 'min.v', 'max.v', 'from.d', 'to.d', 'an.site'].every(isListParam)).toBe(true)
        expect(['tab', 'invoice', 'audit', 'hpage', 'filter'].some(isListParam)).toBe(false)
    })
})

describe('a second list on one screen (MAIN-189)', () => {
    const adv = { sort: 'person', dir: 'asc', noDateRange: true, prefix: 'a' }
    const main = { sort: 'outstanding', dir: 'desc', noDateRange: true }
    const address = new URLSearchParams('co=nvs-travels&sort=entity_name&dir=asc&f.credit_days=30&asort=owed&adir=desc&af.person=PCN&apage=2')

    it('reads only its own prefixed parameters', () => {
        const s = parseListState(address, adv)
        expect(s.sort).toBe('owed')
        expect(s.page).toBe(2)
        expect(s.filters).toEqual({ person: { values: ['PCN'] } })
    })

    it('leaves the prefixed ones to the other list', () => {
        const s = parseListState(address, main)
        expect(s.sort).toBe('entity_name')
        expect(s.page).toBe(1)
        expect(s.filters).toEqual({ credit_days: { values: ['30'] } })
    })

    it('writes its parameters under its prefix and keeps the other list’s', () => {
        const next = listStateToParams({ ...parseListState(address, adv), filters: {}, page: 1 }, adv)
        expect(withOtherParams(address, next, 'a').toString())
            .toBe('co=nvs-travels&sort=entity_name&dir=asc&f.credit_days=30&asort=owed&adir=desc')
        const mainNext = listStateToParams({ ...parseListState(address, main), filters: {} }, main)
        expect(withOtherParams(address, mainNext).toString())
            .toBe('co=nvs-travels&asort=owed&adir=desc&af.person=PCN&apage=2&sort=entity_name&dir=asc')
    })

    it('knows whose parameter is whose', () => {
        expect(['asort', 'aq', 'af.person', 'amin.owed', 'apage'].every(n => isListParamOf(n, 'a'))).toBe(true)
        expect(['sort', 'f.person', 'an.site', 'co'].some(n => isListParamOf(n, 'a'))).toBe(false)
        expect(['asort', 'af.person'].some(n => isListParamOf(n))).toBe(false)
    })
})

import { describe, it, expect, vi } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { useLocalList } from '../useLocalList'

// useServerList imports the client; CI has no Supabase environment.
vi.mock('../../lib/supabase', () => ({ supabase: {} }))

const ROWS = [
    { id: 1, reg: 'KA01', status: 'Active' },
    { id: 2, reg: 'KA02', status: 'Inactive' },
    { id: 3, reg: 'KA03', status: 'Active' },
]
// Vehicles open on active ones (MAIN-175).
const DEFAULTS = { sort: 'reg', dir: 'asc', filters: { status: { values: ['Active'] } } }
const OPTIONS = { search: r => [r.reg] }
const ADV = { sort: '', dir: 'asc', prefix: 'a' }

function setup(initial, defaults = DEFAULTS) {
    const seen = { location: null }
    const wrapper = ({ children }) => {
        const Spy = () => { seen.location = useLocation(); return null }
        return <MemoryRouter initialEntries={[initial]}><Spy />{children}</MemoryRouter>
    }
    const hook = renderHook(() => useLocalList(ROWS, defaults, OPTIONS), { wrapper })
    return { ...hook, search: () => seen.location.search }
}
const ids = r => r.current.rows.map(x => x.id)

describe('useLocalList opening filters (MAIN-175)', () => {
    it('opens a plain address on the default filter and writes it in', () => {
        const { result, search } = setup('/vehicles?tab=x')
        expect(ids(result)).toEqual([1, 3])
        expect(search()).toBe('?tab=x&f.status=Active')
    })

    it('keeps the filter off once removed', () => {
        const { result, search } = setup('/vehicles')
        act(() => result.current.list.setFilter('status', null))
        expect(search()).toBe('')
        expect(ids(result)).toEqual([1, 2, 3])
    })

    it('Clear all puts the default back', () => {
        const { result, search } = setup('/vehicles?q=KA0')
        expect(ids(result)).toEqual([1, 2, 3])   // a shared link with list settings is taken as it is
        act(() => result.current.list.clearAll())
        expect(search()).toBe('?f.status=Active')
        expect(ids(result)).toEqual([1, 3])
    })

    it('a prefixed second list leaves the first list’s address alone', () => {
        const { result, search } = setup('/ledger?sort=entity&f.balance=x', ADV)
        act(() => result.current.list.setFilter('status', { values: ['Inactive'] }))
        expect(search()).toBe('?sort=entity&f.balance=x&af.status=Inactive')
        expect(ids(result)).toEqual([2])
    })
})

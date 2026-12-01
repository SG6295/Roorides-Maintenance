import { describe, it, expect } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { usePagedRows } from '../usePagedRows'

const rows = Array.from({ length: 45 }, (_, i) => i + 1)

function setup(initial, options) {
    let location
    const wrapper = ({ children }) => {
        const Spy = () => { location = useLocation(); return null }
        return <MemoryRouter initialEntries={[initial]}><Spy />{children}</MemoryRouter>
    }
    const hook = renderHook(props => usePagedRows(rows, props), { wrapper, initialProps: options })
    return { ...hook, search: () => location.search }
}

describe('usePagedRows (MAIN-183)', () => {
    it('shows 20 rows on page 1 by default', () => {
        const { result } = setup('/list')
        expect(result.current.rows).toEqual(rows.slice(0, 20))
        expect(result.current.pagination).toMatchObject({ page: 1, pageSize: 20, total: 45 })
    })

    it('opens the page and rows per page in the address', () => {
        const { result } = setup('/list?page=2&rows=50')
        expect(result.current.pagination.pageSize).toBe(50)
        // Only one page of 50: page 2 is past the end, so the last page shows.
        expect(result.current.pagination.page).toBe(1)
        expect(result.current.rows).toHaveLength(45)
    })

    it('changing rows per page goes back to page 1', () => {
        const { result, search } = setup('/list?page=3&tab=history')
        expect(result.current.rows).toEqual([41, 42, 43, 44, 45])
        act(() => result.current.pagination.onPageSize(50))
        expect(search()).toBe('?tab=history&rows=50')
        act(() => result.current.pagination.onPageSize(20))
        expect(search()).toBe('?tab=history')
    })

    it('keeps two lists on one screen apart with a prefix', () => {
        const { result, search } = setup('/list?page=2', { prefix: 'h' })
        expect(result.current.pagination.page).toBe(1)
        act(() => result.current.pagination.onPage(3))
        expect(search()).toBe('?page=2&hpage=3')
    })

    it('a new filter goes back to page 1, but a shared link keeps its page', () => {
        const { result, rerender, search } = setup('/list?page=2', { resetKey: { q: '' } })
        expect(result.current.pagination.page).toBe(2)
        rerender({ resetKey: { q: 'brake' } })
        expect(search()).toBe('')
        expect(result.current.pagination.page).toBe(1)
    })
})

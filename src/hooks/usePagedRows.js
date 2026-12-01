import { useCallback, useEffect, useMemo, useRef } from 'react'
import { useSearchParams } from 'react-router-dom'
import { DEFAULT_PAGE_SIZE, pageSlice, parsePage, parsePageSize } from '../utils/listQuery'

/**
 * A list's page and rows per page, kept in the address like the big lists' (`page`,
 * `rows`; MAIN-183), so a reload or a shared link opens the same page.
 *
 * `prefix` keeps two lists on one screen apart (`hpage`, `hrows` for prefix 'h').
 * `resetKey` is anything that changes when the list's own filters or search change; the
 * list then goes back to page 1, as the big lists do. Changing rows per page does too.
 *
 * @returns {{ page: number, pageSize: number, setPage: (n: number) => void, setPageSize: (n: number) => void }}
 *          page is 1-based
 */
export function usePageParams({ prefix = '', resetKey } = {}) {
    const [params, setParams] = useSearchParams()
    const pageParam = `${prefix}page`
    const rowsParam = `${prefix}rows`
    const page = parsePage(params.get(pageParam))
    const pageSize = parsePageSize(params.get(rowsParam))

    const write = useCallback((patch, replace = false) => {
        setParams(prev => {
            const next = new URLSearchParams(prev)
            for (const [key, value] of Object.entries(patch)) {
                if (value === null) next.delete(key)
                else next.set(key, String(value))
            }
            return next
        }, { replace })
    }, [setParams])

    const setPage = useCallback(n => write({ [pageParam]: n > 1 ? n : null }), [write, pageParam])
    const setPageSize = useCallback(size => write({
        [pageParam]: null,
        [rowsParam]: size === DEFAULT_PAGE_SIZE ? null : size,
    }), [write, pageParam, rowsParam])

    // A new search or filter starts again from page 1. Not on the first render, so a
    // shared link to page 3 still opens page 3.
    const keyString = JSON.stringify(resetKey ?? null)
    const lastKey = useRef(keyString)
    useEffect(() => {
        if (lastKey.current === keyString) return
        lastKey.current = keyString
        if (params.has(pageParam)) write({ [pageParam]: null }, true)
    }, [keyString, params, pageParam, write])

    return { page, pageSize, setPage, setPageSize }
}

/**
 * Pages a list that is already loaded in the browser (MAIN-183) — Vehicles, Parts Catalog,
 * Scrap and the other small lists. Takes the same options as usePageParams.
 *
 * Returns the rows on this page and the props for <Pagination>.
 */
export function usePagedRows(rows, options) {
    const { page, pageSize, setPage, setPageSize } = usePageParams(options)
    const slice = useMemo(() => pageSlice(rows || [], page, pageSize), [rows, page, pageSize])
    return {
        rows: slice.rows,
        pagination: { page: slice.page, pageSize, total: slice.total, onPage: setPage, onPageSize: setPageSize },
    }
}

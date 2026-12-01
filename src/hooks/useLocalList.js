import { useCallback, useMemo } from 'react'
import { useListState } from './useServerList'
import { applyLocalList, facetValues } from '../utils/localList'
import { pageSlice } from '../utils/listQuery'

/**
 * A list loaded whole into the browser, with the big lists' column menus (MAIN-174): sort,
 * filters, search, page and rows per page live in the address (useListState) and are
 * applied here, in src/utils/localList.js.
 *
 * `defaults` must be stable (a module constant or memoised): { sort, dir }, plus optional
 * `filters` (what it opens with) and `prefix` (a second list on the screen) — see useListState.
 * A list has no date range box — a date is filtered from its column — so `noDateRange` is set,
 * unless `options.dateField` is given: then `defaults.from` / `to` are its opening range and
 * `list.setDateRange` changes it (Feedback, MAIN-189).
 * `options` = { fields, search, normalize, dateField } as applyLocalList takes them; keep it stable too.
 *
 * Returns `list` for DataTable / ListSearch / ActiveFilters (its page clamped to the last
 * page, since a filter can shrink the list under the page someone is on), the rows on this
 * page, the total, and `all` — every matching row in order, for Export.
 */
export function useLocalList(rows, defaults, options) {
    const hasRange = !!options?.dateField
    const listDefaults = useMemo(() => ({ ...defaults, noDateRange: !hasRange }), [defaults, hasRange])
    const base = useListState(listDefaults)
    const { state } = base

    const all = useMemo(() => applyLocalList(rows, state, options), [rows, state, options])
    const slice = useMemo(() => pageSlice(all, state.page, state.pageSize), [all, state.page, state.pageSize])
    const facet = useCallback(key => facetValues(rows, state, key, options), [rows, state, options])

    const list = { ...base, state: { ...state, page: slice.page }, facet }
    return { list, defaults: listDefaults, rows: slice.rows, total: all.length, all }
}

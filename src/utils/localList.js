/**
 * Sorting, filtering and value counts for a list already loaded in the browser (MAIN-174) —
 * the small lists that don't go through the database's list_query. Same state and address
 * format as the big lists (listQuery.js), so the column menus, "Filtered by" strip and
 * shared links behave the same on both.
 *
 * `fields` maps each sort and filter key to how a row gives it: `{ status: r => r.status }`.
 * A key with no field reads `row[key]`. A date filter's field must return the **Indian** day
 * ('YYYY-MM-DD') — use `istDayOf` — never the browser's day or the UTC date.
 */
import { isActiveFilter } from './listQuery'

/** A row's value for a key, as the tick list and the filters compare it. */
function read(fields, key, row) {
    const fn = fields?.[key]
    return fn ? fn(row) : row?.[key]
}

/** Tick-list values travel in the address as text; blank and missing are one "(Blank)". */
export function tickValue(v) {
    return v === null || v === undefined || v === '' ? null : String(v)
}

/** Whether one value passes one column filter. */
export function passesFilter(value, spec) {
    if (!isActiveFilter(spec)) return true
    if (Array.isArray(spec.values)) return spec.values.includes(tickValue(value))
    if (spec.min !== undefined || spec.max !== undefined) {
        if (value === null || value === undefined || value === '') return false
        const n = Number(value)
        if (spec.min !== undefined && spec.min !== '' && n < Number(spec.min)) return false
        if (spec.max !== undefined && spec.max !== '' && n > Number(spec.max)) return false
        return true
    }
    // A date between: both sides are 'YYYY-MM-DD', so text order is date order.
    if (!value) return false
    if (spec.from && value < spec.from) return false
    if (spec.to && value > spec.to) return false
    return true
}

function passesAll(row, state, fields, search, skipKey) {
    for (const [key, spec] of Object.entries(state.filters || {})) {
        if (key === skipKey) continue
        if (!passesFilter(read(fields, key, row), spec)) return false
    }
    const term = state.search?.trim().toLowerCase()
    if (term && search) {
        if (!search(row).some(v => v !== null && v !== undefined && String(v).toLowerCase().includes(term))) return false
    }
    return true
}

/** Blanks last whichever way; numbers by size; text in natural order ("PI-9" before "PI-10"). */
function compare(a, b) {
    const blankA = a === null || a === undefined || a === ''
    const blankB = b === null || b === undefined || b === ''
    if (blankA || blankB) return blankA === blankB ? 0 : blankA ? 1 : -1
    if (typeof a === 'number' && typeof b === 'number') return a - b
    return String(a).localeCompare(String(b), 'en', { numeric: true, sensitivity: 'base' })
}

/**
 * The rows the list's filters and search let through, in its sort order. Equal rows keep
 * the order they were loaded in.
 *
 * @param {object[]} rows
 * @param {object} state  parseListState's
 * @param {{ fields?: object, search?: (row) => any[] }} options  `search` lists the texts the search box looks in
 */
export function applyLocalList(rows, state, { fields, search } = {}) {
    const kept = (rows || []).filter(r => passesAll(r, state, fields, search))
    if (!state.sort) return kept
    const sign = state.dir === 'asc' ? 1 : -1
    return kept
        .map((row, i) => ({ row, i, v: read(fields, state.sort, row) }))
        .sort((x, y) => {
            const blankX = x.v === null || x.v === undefined || x.v === ''
            const blankY = y.v === null || y.v === undefined || y.v === ''
            if (blankX !== blankY) return blankX ? 1 : -1   // blanks last both ways
            return sign * compare(x.v, y.v) || x.i - y.i
        })
        .map(x => x.row)
}

/**
 * One column's values with counts, under every *other* filter and the search — what the
 * column's tick list shows, as the database's facet does for the big lists.
 *
 * @returns {{ value: string|null, n: number }[]}  in natural order, (Blank) last
 */
export function facetValues(rows, state, key, { fields, search } = {}) {
    const counts = new Map()
    for (const row of rows || []) {
        if (!passesAll(row, state, fields, search, key)) continue
        const v = tickValue(read(fields, key, row))
        counts.set(v, (counts.get(v) || 0) + 1)
    }
    return [...counts.entries()]
        .map(([value, n]) => ({ value, n }))
        .sort((a, b) => compare(a.value, b.value))
}

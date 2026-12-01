/**
 * Sorting, filtering and value counts for a list already loaded in the browser (MAIN-174) —
 * the small lists that don't go through the database's list_query. Same state and address
 * format as the big lists (listQuery.js), so the column menus, "Filtered by" strip and
 * shared links behave the same on both.
 *
 * `fields` maps each sort and filter key to how a row gives it: `{ status: r => r.status }`.
 * A key with no field reads `row[key]`. A date filter's field must return the **Indian** day
 * ('YYYY-MM-DD') — use `istDayOf` — never the browser's day or the UTC date.
 *
 * A field may return an **array** when a row has several values — a vehicle at two sites
 * (MAIN-175). A tick list then lets the row through when any of its values is ticked, counts
 * the row once under each value, and an empty array is "(Blank)"; it sorts by the values
 * joined. Tick lists only: a number or date filter on an array field passes nothing.
 *
 * Options besides `fields`:
 *   search(row)    the texts the search box looks in
 *   normalize(s)   how the search term and those texts are compared (default: lower case);
 *                  Vehicles drop spaces and hyphens so "KA 51 B" finds KA51B5997
 *   dateField(row) the row's Indian day for the list's date range box (`from` / `to` in the
 *                  state) — Feedback (MAIN-189); without it the range is ignored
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
    if (Array.isArray(value)) {
        if (!Array.isArray(spec.values)) return false
        return value.length === 0
            ? spec.values.includes(null)
            : value.some(v => spec.values.includes(tickValue(v)))
    }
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

const lower = s => s.toLowerCase()

function passesAll(row, state, { fields, search, normalize = lower, dateField }, skipKey) {
    if (dateField && (state.from || state.to)) {
        const day = dateField(row)
        if (!day) return false
        if (state.from && day < state.from) return false
        if (state.to && day > state.to) return false
    }
    for (const [key, spec] of Object.entries(state.filters || {})) {
        if (key === skipKey) continue
        if (!passesFilter(read(fields, key, row), spec)) return false
    }
    const term = state.search?.trim() ? normalize(state.search.trim()) : ''
    if (term && search) {
        if (!search(row).some(v => v !== null && v !== undefined && normalize(String(v)).includes(term))) return false
    }
    return true
}

/** A sort value: several values sort by their text joined, none sorts as a blank. */
function sortValue(v) {
    if (!Array.isArray(v)) return v
    return v.length ? v.map(x => String(x)).join(', ') : null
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
 * @param {{ fields?: object, search?: (row) => any[], normalize?: (s: string) => string, dateField?: (row) => string|null }} options
 */
export function applyLocalList(rows, state, options = {}) {
    const { fields } = options
    const kept = (rows || []).filter(r => passesAll(r, state, options))
    if (!state.sort) return kept
    const sign = state.dir === 'asc' ? 1 : -1
    return kept
        .map((row, i) => ({ row, i, v: sortValue(read(fields, state.sort, row)) }))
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
export function facetValues(rows, state, key, options = {}) {
    const counts = new Map()
    const add = v => counts.set(v, (counts.get(v) || 0) + 1)
    for (const row of rows || []) {
        if (!passesAll(row, state, options, key)) continue
        const raw = read(options.fields, key, row)
        if (Array.isArray(raw)) {
            if (raw.length === 0) add(null)
            else for (const v of new Set(raw.map(tickValue))) add(v)
        } else add(tickValue(raw))
    }
    return [...counts.entries()]
        .map(([value, n]) => ({ value, n }))
        .sort((a, b) => compare(a.value, b.value))
}

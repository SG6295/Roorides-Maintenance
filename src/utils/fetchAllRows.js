/** Rows per request. Must not exceed the API's Max rows — see fetchAllRows. */
export const PAGE_SIZE = 1000

/**
 * Every row a query matches, fetched in batches.
 *
 * The Supabase API answers any single request with at most 1,000 rows (the project's
 * "Max rows" setting) and says nothing about the rest — a plain `await query` on a bigger
 * table quietly returns the first 1,000 in sort order. That is how the Issues page came to
 * show nothing after early August, and the Tickets page nothing before mid-August (MAIN-83).
 *
 * `buildQuery` must return a fresh query each time it is called, so no batch inherits
 * another's range. Its order must be stable — tie-break on `id` after any non-unique
 * sort — or a row can slip between two batches.
 *
 * A row inserted while the batches are loading shifts everything after it by one, which
 * would show the boundary row twice, so rows are de-duplicated by `id`.
 *
 * PAGE_SIZE must not exceed Max rows: a short batch is read as the end, so a lower server
 * cap would end the loop after the first batch and bring the silent truncation back.
 *
 * @param {() => import('@supabase/postgrest-js').PostgrestFilterBuilder} buildQuery
 * @returns {Promise<object[]>}
 */
export async function fetchAllRows(buildQuery) {
    const keep = rowKeeper()

    for (let from = 0; ; from += PAGE_SIZE) {
        const data = keep(await buildQuery().range(from, from + PAGE_SIZE - 1))
        if (!data || data.length < PAGE_SIZE) return keep.rows
    }
}

/**
 * Every row a query matches, with all batches requested at once (MAIN-227).
 *
 * `countRows` resolves to how many rows the query matches (a `head: true` count with the
 * same filters); every batch that count needs is then requested together, so a list of
 * five batches waits for one round trip instead of five. Rows added after the count are
 * not lost: while the last batch comes back full, the next one is fetched, as
 * `fetchAllRows` does. Same rules for `buildQuery` (fresh, stable order), same
 * de-duplication by `id`, and a failed batch still throws rather than return part of the
 * list.
 *
 * @param {() => import('@supabase/postgrest-js').PostgrestFilterBuilder} buildQuery
 * @param {() => Promise<number>} countRows
 * @returns {Promise<object[]>}
 */
export async function fetchAllRowsTogether(buildQuery, countRows) {
    const keep = rowKeeper()
    const batches = Math.max(1, Math.ceil((await countRows()) / PAGE_SIZE))

    const results = await Promise.all(Array.from({ length: batches }, (_, b) =>
        buildQuery().range(b * PAGE_SIZE, (b + 1) * PAGE_SIZE - 1)))
    let data = null
    for (const result of results) data = keep(result)

    for (let from = batches * PAGE_SIZE; data && data.length === PAGE_SIZE; from += PAGE_SIZE) {
        data = keep(await buildQuery().range(from, from + PAGE_SIZE - 1))
    }
    return keep.rows
}

/** Collects batches in order, skipping a row already seen; throws a batch's error. */
function rowKeeper() {
    const rows = []
    const seen = new Set()
    const keep = ({ data, error }) => {
        if (error) throw error
        for (const row of data || []) {
            if (seen.has(row.id)) continue
            seen.add(row.id)
            rows.push(row)
        }
        return data
    }
    keep.rows = rows
    return keep
}

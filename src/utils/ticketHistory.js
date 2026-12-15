// The ticket page's History wording for ratings (MAIN-225).
//
// A rating is stored in audit_logs as an ordinary issue UPDATE (written by useUpdateIssue), so
// it used to read "Issue edited by … / Rating: Empty → Good". Which kind of rating change it was
// is worked out from what changed — never from old_data._actionType, which only removals carry —
// so entries recorded before MAIN-225 read the new way too.

// Columns a rating writes (guard_issue_rating stamps the last three).
const RATING_FIELDS = new Set(['rating', 'rating_remarks', 'rated_at', 'rated_by', 'rated_by_name'])

/** Is this history entry a rating being given, changed or removed? */
export function isRatingEntry(event) {
    if (event?.table_name !== 'issues' || event?.action !== 'UPDATE') return false
    const fields = (event.changed_fields ?? []).filter(f => !f.startsWith('_'))
    return fields.length > 0
        && fields.every(f => RATING_FIELDS.has(f))
        && (fields.includes('rating') || fields.includes('rating_remarks'))
}

/**
 * "Rated by" / "Rating changed by" / "Rating removed by", and the line under it:
 * `T-5277-01: Good — "full comment"`, or `T-5277-01: Good removed`. Null for any other entry.
 */
export function ratingEntry(event) {
    if (!isRatingEntry(event)) return null
    const before = event.old_data?.rating ?? null
    const after = event.new_data?.rating ?? null
    const issue = event.new_data?.issue_number || event.old_data?.issue_number
    const prefix = issue ? `${issue}: ` : ''

    if (after === null && (event.changed_fields ?? []).includes('rating')) {
        return { label: 'Rating removed by', line: `${prefix}${before ?? 'Rating'} removed`, kind: 'removed' }
    }
    const comment = String(event.new_data?.rating_remarks ?? '').trim()
    const line = `${prefix}${after ?? ''}${comment ? ` — "${comment}"` : ''}`
    return before === null && (event.changed_fields ?? []).includes('rating')
        ? { label: 'Rated by', line, kind: 'rated' }
        : { label: 'Rating changed by', line, kind: 'changed' }
}

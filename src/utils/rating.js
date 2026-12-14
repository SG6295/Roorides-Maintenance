// Who may rate an issue (MAIN-217). Mirrors the database's guard_issue_rating: a supervisor
// assigned to the ticket's site, or a super admin, on a Done issue whose vehicle is assigned.
// The ticket page and the Feedback Report both use this, so the two cannot drift.

export const RATING_NOT_DONE = 'Feedback available after issue is marked Done'
export const RATING_BLOCKED = 'Feedback waits until finance assigns this vehicle'
export const RATING_NOT_ALLOWED = 'Only a supervisor of this site can give feedback'

// A Bad rating says what is still wrong (MAIN-221). Mirrors guard_issue_rating's
// RATING_COMMENT_REQUIRED, word for word, so the screen and the database say the same.
export const RATING_COMMENT_REQUIRED = 'A comment is needed for Bad. Say what is still wrong.'

/** The comment box's label for a rating. */
export function commentLabel(rating) {
    return rating === 'Bad' ? 'What went wrong? (required)' : 'Comment (optional)'
}

/** Why this rating and comment cannot be saved, or null when they can. */
export function ratingCommentError(rating, comment) {
    if (rating === 'Bad' && !(comment ?? '').trim()) return RATING_COMMENT_REQUIRED
    return null
}

/**
 * @param {object} args
 * @param {object} args.issue        needs `status`
 * @param {string} args.site         the ticket's site name
 * @param {object} args.userProfile  `role`, and `sites` ([{ name }]) as useAuth loads them
 * @param {boolean} [args.blocked]   the vehicle is Unknown (MAIN-155)
 * @returns {{ canRate: boolean, reason: string|null }}
 */
export function ratingAccess({ issue, site, userProfile, blocked = false }) {
    if (issue?.status !== 'Done') return { canRate: false, reason: RATING_NOT_DONE }
    if (blocked) return { canRate: false, reason: RATING_BLOCKED }
    const role = userProfile?.role
    if (role === 'super_admin') return { canRate: true, reason: null }
    if (role === 'supervisor' && site && (userProfile?.sites ?? []).some(s => s?.name === site)) {
        return { canRate: true, reason: null }
    }
    return { canRate: false, reason: RATING_NOT_ALLOWED }
}

/** Mouse-over text of a given rating: "Good: fine work — rated by Devdas". */
export function ratingTitle(label, issue) {
    const remarks = issue?.rating_remarks ? `: ${issue.rating_remarks}` : ''
    const by = issue?.rated_by_name ? ` — rated by ${issue.rated_by_name}` : ''
    return `${label}${remarks}${by}`
}

/** What a rating save sends: the database stamps the date and who rated. */
export function ratingUpdates(form) {
    return { rating: form.rating, rating_remarks: form.rating_remarks }
}

// MAIN-223: a rating can be removed — tapping the chosen face again unselects it, and
// saving with none selected asks to confirm. The database clears its comment and who
// rated, and a Closed ticket goes back to Resolved.
export const NO_RATING_SELECTED = {
    updateRating: 'No rating selected — Update Rating will remove the rating.',
    submit: 'No rating selected — Submit will remove the rating.',
}

/** The confirmation asked before a rating is removed (for useConfirm). */
export function removeRatingConfirm(issueNumber) {
    return {
        title: 'Remove the rating?',
        message: `Remove the rating for issue ${issueNumber ?? 'this issue'}? The ticket goes back to Resolved and appears in Feedback pending again.`,
        confirmLabel: 'Remove rating',
        tone: 'danger',
    }
}

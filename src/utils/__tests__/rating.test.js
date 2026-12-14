import { describe, it, expect } from 'vitest'
import { ratingAccess, ratingTitle, ratingUpdates, ratingCommentError, commentLabel, RATING_NOT_DONE, RATING_BLOCKED, RATING_NOT_ALLOWED, RATING_COMMENT_REQUIRED, removeRatingConfirm, NO_RATING_SELECTED } from '../rating'

const done = { status: 'Done' }
const supervisor = { role: 'supervisor', sites: [{ id: 1, name: 'BWNS' }, { id: 2, name: 'KUNS' }] }

describe('ratingAccess', () => {
    it('lets a supervisor of the site rate, whoever raised the ticket', () => {
        expect(ratingAccess({ issue: done, site: 'KUNS', userProfile: supervisor })).toEqual({ canRate: true, reason: null })
    })

    it('refuses a supervisor of another site', () => {
        expect(ratingAccess({ issue: done, site: 'AGRATA', userProfile: supervisor })).toEqual({ canRate: false, reason: RATING_NOT_ALLOWED })
    })

    it('matches the site name exactly, case included, as the database does', () => {
        expect(ratingAccess({ issue: done, site: 'bwns', userProfile: supervisor }).canRate).toBe(false)
    })

    it('lets a super admin rate any site', () => {
        expect(ratingAccess({ issue: done, site: 'AGRATA', userProfile: { role: 'super_admin' } }).canRate).toBe(true)
    })

    it.each(['maintenance_exec', 'finance', 'mechanic'])('refuses %s', role => {
        expect(ratingAccess({ issue: done, site: 'BWNS', userProfile: { role, sites: [{ name: 'BWNS' }] } }))
            .toEqual({ canRate: false, reason: RATING_NOT_ALLOWED })
    })

    it('waits until the issue is Done, for everyone', () => {
        expect(ratingAccess({ issue: { status: 'In Progress' }, site: 'BWNS', userProfile: supervisor }))
            .toEqual({ canRate: false, reason: RATING_NOT_DONE })
    })

    it('waits while the vehicle is Unknown', () => {
        expect(ratingAccess({ issue: done, site: 'BWNS', userProfile: supervisor, blocked: true }))
            .toEqual({ canRate: false, reason: RATING_BLOCKED })
    })

    it('refuses a supervisor with no sites, or a ticket with no site', () => {
        expect(ratingAccess({ issue: done, site: 'BWNS', userProfile: { role: 'supervisor' } }).canRate).toBe(false)
        expect(ratingAccess({ issue: done, site: null, userProfile: supervisor }).canRate).toBe(false)
    })
})

describe('ratingTitle', () => {
    it('names the comment and who rated', () => {
        expect(ratingTitle('Good', { rating_remarks: 'fine work', rated_by_name: 'Devdas' })).toBe('Good: fine work — rated by Devdas')
    })

    it('leaves out what is missing', () => {
        expect(ratingTitle('Ok', {})).toBe('Ok')
        expect(ratingTitle('Bad', { rated_by_name: 'Devdas' })).toBe('Bad — rated by Devdas')
    })
})

describe('ratingUpdates', () => {
    it('sends only the rating and its comment', () => {
        expect(ratingUpdates({ rating: 'Good', rating_remarks: 'x', rated_at: 'y' })).toEqual({ rating: 'Good', rating_remarks: 'x' })
    })
})

describe('ratingCommentError (MAIN-221)', () => {
    it('needs a comment for Bad', () => {
        expect(ratingCommentError('Bad', '')).toBe(RATING_COMMENT_REQUIRED)
        expect(ratingCommentError('Bad', null)).toBe(RATING_COMMENT_REQUIRED)
        expect(ratingCommentError('Bad', '   ')).toBe(RATING_COMMENT_REQUIRED)
    })

    it('accepts Bad with a comment', () => {
        expect(ratingCommentError('Bad', 'Still pulls left')).toBeNull()
    })

    it.each(['Good', 'Ok'])('leaves the comment optional for %s', rating => {
        expect(ratingCommentError(rating, '')).toBeNull()
    })

    it('says the comment is required only for Bad', () => {
        expect(commentLabel('Bad')).toBe('What went wrong? (required)')
        expect(commentLabel('Good')).toBe('Comment (optional)')
        expect(commentLabel(null)).toBe('Comment (optional)')
    })
})

describe('removing a rating (MAIN-223)', () => {
    it('names the issue in the confirmation', () => {
        expect(removeRatingConfirm('T-5262-02')).toEqual({
            title: 'Remove the rating?',
            message: 'Remove the rating for issue T-5262-02? The ticket goes back to Resolved and appears in Feedback pending again.',
            confirmLabel: 'Remove rating',
            tone: 'danger',
        })
    })
    it('says which button removes it', () => {
        expect(NO_RATING_SELECTED.updateRating).toBe('No rating selected — Update Rating will remove the rating.')
        expect(NO_RATING_SELECTED.submit).toBe('No rating selected — Submit will remove the rating.')
    })
})

import { useQuery, useInfiniteQuery } from '@tanstack/react-query'
import { supabase } from '../lib/supabase'

// Feedback pending (MAIN-221). Both the dashboard tile's count and the cards come from
// get_feedback_pending, so the two always agree. Every rating save refreshes ['feedback_pending']
// (useUpdateIssue), wherever it was given.

export const FEEDBACK_PAGE_SIZE = 10

async function fetchFeedbackPending(query) {
    const { data, error } = await supabase.rpc('get_feedback_pending', { p_query: query })
    if (error) throw error
    return data
}

/** The dashboard tile's number: tickets resolved in the last 30 days still waiting for feedback. */
export function useFeedbackPendingCount({ enabled = true } = {}) {
    return useQuery({
        queryKey: ['feedback_pending', 'count'],
        queryFn: async () => (await fetchFeedbackPending({ count_only: true }))?.recent_count ?? 0,
        enabled,
    })
}

/**
 * The cards, ten at a time, newest resolved first. `older` false is the last 30 days, true the
 * rest. Paging is by the last card shown (resolved_at, id), so a card rated away never makes
 * the next page skip one.
 */
export function useFeedbackPendingCards({ site = null, older = false, enabled = true } = {}) {
    return useInfiniteQuery({
        queryKey: ['feedback_pending', 'cards', { site, older }],
        queryFn: ({ pageParam }) => fetchFeedbackPending({
            ...(site ? { site } : {}),
            older,
            limit: FEEDBACK_PAGE_SIZE,
            ...(pageParam ? { after: pageParam } : {}),
        }),
        initialPageParam: null,
        getNextPageParam: (last) => {
            const cards = last?.cards ?? []
            if (cards.length < FEEDBACK_PAGE_SIZE) return undefined
            const end = cards[cards.length - 1]
            return { resolved_at: end.resolved_at, id: end.id }
        },
        enabled,
    })
}

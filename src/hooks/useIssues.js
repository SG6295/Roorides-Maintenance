import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { supabase } from '../lib/supabase'
import { logAuditEvent } from '../utils/auditLogger'
import { fetchAllRows } from '../utils/fetchAllRows'

/**
 * Hook to fetch issues (optionally filtered)
 */
export function useIssues(filters = {}) {
    // Handle legacy string argument (ticketId) if any, though we should migrate calls
    const actualFilters = typeof filters === 'string' ? { ticket_id: filters } : filters

    return useQuery({
        queryKey: ['issues', actualFilters],
        // Batched: issues outgrew the API's 1,000-row cap, and with this ascending sort the
        // cap hid the newest issues rather than the oldest (MAIN-83).
        queryFn: () => fetchAllRows(() => {
            let query = supabase
                .from('issues')
                .select(`
          *,
          job_card:job_cards(*),
          ticket:ticket_id(ticket_number, vehicle_number, site)
        `)
                .order('created_at', { ascending: true })
                .order('id')

            if (actualFilters.ticket_id) {
                query = query.eq('ticket_id', actualFilters.ticket_id)
            }
            if (actualFilters.status) {
                query = query.eq('status', actualFilters.status)
            }
            if (actualFilters.category) {
                query = query.eq('category', actualFilters.category)
            }

            return query
        }),
        enabled: true, // Always enabled, filters are optional
    })
}

/**
 * Hook to create a new issue
 * @param {object} options - Optional configuration
 * @param {string} options.userId - User ID for audit logging
 */
export function useCreateIssue() {
    const queryClient = useQueryClient()

    return useMutation({
        mutationFn: async ({ issueData, userId }) => {
            const { data, error } = await supabase
                .from('issues')
                .insert([issueData])
                .select()
                .single()

            if (error) throw error

            // Log audit event for issue creation
            if (userId) {
                await logAuditEvent(
                    data.ticket_id, // Use ticket_id as record_id for grouping
                    'issues',
                    'INSERT',
                    userId,
                    {
                        oldData: null,
                        newData: data,
                        changedFields: ['issue_created']
                    }
                )
            }

            return data
        },
        onSuccess: (data) => {
            queryClient.invalidateQueries({ queryKey: ['issues'] })
            queryClient.invalidateQueries({ queryKey: ['ticket', data.ticket_id] })
            queryClient.invalidateQueries({ queryKey: ['audit_logs', data.ticket_id] })
        },
    })
}

/**
 * Hook to update an issue
 * @param {object} options - Optional configuration
 * @param {string} options.userId - User ID for audit logging
 * @param {object} options.oldData - Previous state of the issue for audit diff
 */
export function useUpdateIssue() {
    const queryClient = useQueryClient()

    return useMutation({
        mutationFn: async ({ id, updates, userId, oldData }) => {
            const { data, error } = await supabase
                .from('issues')
                .update(updates)
                .eq('id', id)
                .select()
                .single()

            if (error) throw error

            // The database logs every change to the activity complete time itself
            // (issue_completed_at_audit, MAIN-135), so an edit of only that is not logged here.
            const dbLogged = ['completed_at', 'completed_on']
            const onlyDbLogged = Object.keys(updates).every(key => dbLogged.includes(key))

            // Log audit event for issue update
            if (userId && oldData && !onlyDbLogged) {
                // Determine what changed
                const changedFields = Object.keys(updates).filter(key =>
                    !dbLogged.includes(key) &&
                    JSON.stringify(oldData[key]) !== JSON.stringify(data[key])
                )

                // Detect job card linking/unlinking for special labeling
                let actionType = 'issue_updated'
                // MAIN-223: a rating taken away reads "Rating removed by …" in the history.
                if (changedFields.includes('rating') && oldData.rating != null && data.rating == null) {
                    actionType = 'rating_removed'
                } else if (changedFields.includes('job_card_id')) {
                    if (oldData.job_card_id === null && data.job_card_id !== null) {
                        actionType = 'issue_linked_to_job_card'
                    } else if (oldData.job_card_id !== null && data.job_card_id === null) {
                        actionType = 'issue_unlinked_from_job_card'
                    }
                }

                await logAuditEvent(
                    data.ticket_id,
                    'issues',
                    'UPDATE',
                    userId,
                    {
                        oldData: { ...oldData, _actionType: actionType },
                        newData: data,
                        changedFields: changedFields.length > 0 ? changedFields : ['issue_updated']
                    }
                )
            }

            return data
        },
        onSuccess: (data) => {
            queryClient.invalidateQueries({ queryKey: ['issues'] })
            queryClient.invalidateQueries({ queryKey: ['ticket', data.ticket_id] })
            queryClient.invalidateQueries({ queryKey: ['audit_logs', data.ticket_id] })
            // A rating changes what is waiting for feedback (MAIN-221).
            queryClient.invalidateQueries({ queryKey: ['feedback_pending'] })
            // Also invalidate job card queries if this issue has a job_card_id
            if (data.job_card_id) {
                queryClient.invalidateQueries({ queryKey: ['job_card'] })
                queryClient.invalidateQueries({ queryKey: ['job_cards'] })
            }
        },
    })
}

/**
 * Hook to delete an issue
 * @param {object} options - Optional configuration
 * @param {string} options.userId - User ID for audit logging
 * @param {object} options.oldData - Issue data before deletion for audit log
 */
export function useDeleteIssue() {
    const queryClient = useQueryClient()

    return useMutation({
        mutationFn: async ({ issueId, userId, oldData }) => {
            // First get the ticket_id to invalidate cache
            const { data: issue } = await supabase.from('issues').select('*').eq('id', issueId).single()

            const { error } = await supabase
                .from('issues')
                .delete()
                .eq('id', issueId)

            if (error) throw error

            // Log audit event for issue deletion
            if (userId && issue) {
                await logAuditEvent(
                    issue.ticket_id,
                    'issues',
                    'DELETE',
                    userId,
                    {
                        oldData: oldData || issue,
                        newData: null,
                        changedFields: ['issue_deleted']
                    }
                )
            }

            return issue
        },
        onSuccess: (data) => {
            if (data?.ticket_id) {
                queryClient.invalidateQueries({ queryKey: ['issues'] })
                queryClient.invalidateQueries({ queryKey: ['ticket', data.ticket_id] })
                queryClient.invalidateQueries({ queryKey: ['audit_logs', data.ticket_id] })
            }
        },
    })
}

import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { supabase } from '../lib/supabase'
import { logAuditEvent } from '../utils/auditLogger'
import { fetchAllRows } from '../utils/fetchAllRows'

/**
 * Hook to fetch Job Cards (General list or by ticket?)
 * Usually we view job cards associated with tickets via the Issue link.
 * But we also need a global list.
 */
export function useJobCards(filters = {}) {
    // Only what this query actually sends to the server belongs in the key. The Job Cards
    // page keeps its client-side `search` term in the same filters object, and keying on
    // that made every keystroke a fresh, empty cache entry: a refetch of identical rows,
    // plus a loading state that tore the search box out from under the cursor.
    const { status = '', site = '', location_id = '', vehicle_number = '' } = filters
    const serverFilters = { status, site, location_id, vehicle_number }

    return useQuery({
        queryKey: ['job_cards', serverFilters],
        // Batched: job cards outgrew the API's 1,000-row cap (MAIN-83).
        queryFn: () => fetchAllRows(() => {
            let query = supabase
                .from('job_cards')
                .select(`
          *,
          value:job_card_value,
          value_basis:job_card_value_basis,
          scrap_pending:job_card_scrap_pending,
          supplier:supplier_id(id, supplier_number, entity_name, owner_contact, nature_of_work, pan_number),
          location:workshop_locations!location_id(id, name, address),
          issues(*, issue_labour(technician:technician_id(name)))
        `)
                .order('created_at', { ascending: false })
                .order('id')

            if (serverFilters.status) {
                query = query.eq('status', serverFilters.status)
            }
            if (serverFilters.site) {
                query = query.eq('site', serverFilters.site)
            }
            if (serverFilters.location_id) {
                query = query.eq('location_id', serverFilters.location_id)
            }
            if (serverFilters.vehicle_number) {
                query = query.eq('vehicle_number', serverFilters.vehicle_number)
            }

            return query
        }),
    })
}

/**
 * Hook to fetch a single Job Card by ID
 */
export function useJobCard(jobCardNumber) {
    return useQuery({
        queryKey: ['job_card', jobCardNumber],
        queryFn: async () => {
            const { data, error } = await supabase
                .from('job_cards')
                .select(`
          *,
          value:job_card_value,
          value_basis:job_card_value_basis,
          scrap_pending:job_card_scrap_pending,
          supplier:supplier_id(id, supplier_number, entity_name, owner_contact, nature_of_work, pan_number),
          location:workshop_locations!location_id(id, name, address),
          issues(*, ticket:ticket_id(ticket_number), issue_parts(*, cost:spare_cost, transfer:spare_transfer, part:part_id(id, part_code, name, unit, default_exclude_from_scrap, default_exclusion_reason)), issue_labour(id, hours, technician:technician_id(id, name, role)))
        `)
                .eq('job_card_number', jobCardNumber)
                .single()

            if (error) throw error
            return data
        },
        enabled: !!jobCardNumber,
    })
}

/**
 * Hook to link multiple issues to an existing Job Card
 * @param {object} options
 * @param {string} options.userId - User ID for audit logging
 * @param {array} options.issues - Full issue objects for audit logging
 */
export function useLinkIssuesToJobCard() {
    const queryClient = useQueryClient()

    return useMutation({
        mutationFn: async ({ jobCardId, issueIds, userId, issues }) => {
            if (!issueIds || issueIds.length === 0) return { jobCardId, ticketIds: [] }

            // Get job card info for audit log
            const { data: jobCard } = await supabase
                .from('job_cards')
                .select('job_card_number')
                .eq('id', jobCardId)
                .single()

            const { error } = await supabase
                .from('issues')
                .update({ job_card_id: jobCardId })
                .in('id', issueIds)

            if (error) throw error

            // Log audit events for each issue being linked
            const ticketIds = new Set()
            if (userId && issues) {
                for (const issue of issues) {
                    if (issueIds.includes(issue.id)) {
                        ticketIds.add(issue.ticket_id)
                        await logAuditEvent(
                            issue.ticket_id,
                            'issues',
                            'UPDATE',
                            userId,
                            {
                                oldData: {
                                    ...issue,
                                    _actionType: 'issue_linked_to_job_card',
                                    _jobCardNumber: jobCard?.job_card_number
                                },
                                newData: { ...issue, job_card_id: jobCardId },
                                changedFields: ['job_card_id']
                            }
                        )
                    }
                }
            }

            return { jobCardId, ticketIds: Array.from(ticketIds) }
        },
        onSuccess: (data) => {
            queryClient.invalidateQueries({ queryKey: ['job_cards'] })
            queryClient.invalidateQueries({ queryKey: ['issues'] })
            queryClient.invalidateQueries({ queryKey: ['tickets'] })
            // Invalidate individual ticket detail + audit logs for affected tickets
            if (data?.ticketIds) {
                data.ticketIds.forEach(ticketId => {
                    queryClient.invalidateQueries({ queryKey: ['ticket', ticketId] })
                    queryClient.invalidateQueries({ queryKey: ['audit_logs', ticketId] })
                })
            }
        },
    })
}

/**
 * Hook to create a Job Card and link issues to it
 * @param {object} options
 * @param {string} options.userId - User ID for audit logging
 * @param {array} options.issues - Full issue objects for audit logging
 */
export function useCreateJobCard() {
    const queryClient = useQueryClient()

    return useMutation({
        mutationFn: async ({ jobCardData, issueIds, userId, issues }) => {
            // 1. Create Job Card
            const { data: jobCard, error: jcError } = await supabase
                .from('job_cards')
                .insert([jobCardData])
                .select()
                .single()

            if (jcError) throw jcError

            // 2. Link Issues to this Job Card
            const ticketIds = new Set()
            if (issueIds && issueIds.length > 0) {
                const { error: linkError } = await supabase
                    .from('issues')
                    .update({ job_card_id: jobCard.id })
                    .in('id', issueIds)

                if (linkError) throw linkError

                // Log audit events for each issue being linked
                if (userId && issues) {
                    for (const issue of issues) {
                        if (issueIds.includes(issue.id)) {
                            ticketIds.add(issue.ticket_id)
                            await logAuditEvent(
                                issue.ticket_id,
                                'issues',
                                'UPDATE',
                                userId,
                                {
                                    oldData: {
                                        ...issue,
                                        _actionType: 'issue_linked_to_job_card',
                                        _jobCardNumber: jobCard.job_card_number
                                    },
                                    newData: { ...issue, job_card_id: jobCard.id },
                                    changedFields: ['job_card_id']
                                }
                            )
                        }
                    }
                }
            }

            return { ...jobCard, ticketIds: Array.from(ticketIds) }
        },
        onSuccess: (data) => {
            queryClient.invalidateQueries({ queryKey: ['job_cards'] })
            queryClient.invalidateQueries({ queryKey: ['issues'] })
            queryClient.invalidateQueries({ queryKey: ['tickets'] })
            // Invalidate individual ticket detail + audit logs for affected tickets
            if (data?.ticketIds) {
                data.ticketIds.forEach(ticketId => {
                    queryClient.invalidateQueries({ queryKey: ['ticket', ticketId] })
                    queryClient.invalidateQueries({ queryKey: ['audit_logs', ticketId] })
                })
            }
        },
    })
}

/**
 * Hook to update Job Card
 */
export function useUpdateJobCard() {
    const queryClient = useQueryClient()

    return useMutation({
        mutationFn: async ({ id, updates }) => {
            const { data, error } = await supabase
                .from('job_cards')
                .update(updates)
                .eq('id', id)
                .select()
                .single()

            if (error) throw error
            return data
        },
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ['job_card'] })
            queryClient.invalidateQueries({ queryKey: ['job_cards'] })
        },
    })
}

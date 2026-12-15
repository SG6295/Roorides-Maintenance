import { useQuery } from '@tanstack/react-query'
import { supabase } from '../lib/supabase'

/**
 * A ticket's History (MAIN-225): its change entries (audit_logs keyed by the ticket — ticket,
 * issue and job card link changes) and its SLA entries, each with the name of who made it.
 *
 * Read through get_ticket_history, which checks the caller may read the ticket and attaches
 * names — a supervisor cannot read other people's users rows, so an embed came back empty
 * ("Unknown User"). Kept under the ['audit_logs', ticketId] key every mutation already
 * refreshes.
 */
export function useTicketHistory(ticketId) {
    return useQuery({
        queryKey: ['audit_logs', ticketId],
        queryFn: async () => {
            const { data, error } = await supabase.rpc('get_ticket_history', { p_ticket_id: ticketId })
            if (error) throw error
            return { audit: data?.audit ?? [], sla: data?.sla ?? [] }
        },
        enabled: !!ticketId
    })
}

/**
 * The ticket's job cards as every role that may read the ticket may see them (MAIN-225):
 * number, type, status, dates, workshop, who did the work, and each issue's parts — never
 * value, invoice, amounts, prices, hours, odometer or remarks. Under ['issues', …] so every
 * issue and job card mutation refreshes it.
 */
export function useTicketJobCards(ticketId) {
    return useQuery({
        queryKey: ['issues', 'ticket_job_cards', ticketId],
        queryFn: async () => {
            const { data, error } = await supabase.rpc('get_ticket_job_cards', { p_ticket_id: ticketId })
            if (error) throw error
            return data ?? []
        },
        enabled: !!ticketId
    })
}

import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { supabase } from '../lib/supabase'

/**
 * Multi-vehicle outsource invoices (MAIN-99): one invoice, a line per vehicle and work
 * (MAIN-112). Since MAIN-223 saving raises a ticket and an outsourced job card for every
 * bus the exec leaves unlinked, with a Done issue per line. The batch, its lines and its
 * invoice are written only through save_batch_service_invoice; the tables have no client
 * write policies.
 */

// The batch functions raise { error_code, error_message } as JSON; show the message.
function readableError(error) {
    let parsed = null
    try { parsed = JSON.parse(error.message) } catch { /* not one of ours */ }
    if (!parsed?.error_message) return error
    const readable = new Error(parsed.error_message)
    readable.code = parsed.error_code
    return readable
}

// Everything that shows a batch, its lines or its invoice.
const BATCH_QUERY_KEYS = [
    ['batch_service'], ['vehicle_batch_services'], ['outsource_invoices'],
    ['outsource_invoice_history'], ['job_card_batch_lines'],
    // Saving and cancelling raise and delete tickets, job cards and issues (MAIN-223).
    ['tickets'], ['ticket'], ['issues'], ['job_cards'], ['job_card'], ['feedback_pending'],
    ['vehicle_work_history'], ['maintenance_cost'],
    // MAIN-237: a save or cancel writes the copied parts' scrap and part defaults.
    ['batch_scrap'], ['scrap_inventory'], ['parts'],
]

// A line's columns as every reader shows them; linked_job_card is the outsourced job
// card the line is on — one the exec picked, or the one the invoice raised (MAIN-223,
// source_batch_service_id set).
const LINE_COLUMNS = `id, vehicle_number, site, work_type, work_type_other, rate, quantity, amount, job_card_id,
    odometer, issue_category, severity, location_id,
    linked_job_card:job_cards!job_card_id(job_card_number, status, vehicle_number, site, source_batch_service_id, source_batch_number)`

/**
 * One batch, by its running number (MVI-12 → 12), with its supplier, vehicle lines and
 * invoice.
 */
export function useBatchService(batchNumber, { editing = false } = {}) {
    return useQuery({
        // MAIN-240: while Edit is open the invoice is not re-read behind the exec's back —
        // a newer version would quietly replace what they typed. useBatchFreshness says
        // when it has changed instead.
        refetchOnWindowFocus: !editing,
        queryKey: ['batch_service', batchNumber],
        queryFn: async () => {
            const { data, error } = await supabase
                .from('batch_services')
                .select(`*,
                    supplier:suppliers!supplier_id(id, supplier_number, entity_name),
                    vehicles:batch_service_vehicles(${LINE_COLUMNS}),
                    invoice:outsource_invoices(*)`)
                .eq('batch_number', batchNumber)
                .order('vehicle_number', { referencedTable: 'batch_service_vehicles' })
                .order('created_at', { referencedTable: 'batch_service_vehicles' })
                .maybeSingle()
            if (error) throw error
            if (!data) return data
            // MAIN-223: the issue each line raised, with its ticket and rating, so the form
            // shows "Ticket 5264 · JC-4558 — Not yet rated".
            const { data: raised, error: raisedError } = await supabase
                .from('issues')
                .select('id, source_batch_line_id, category, severity, rating, rated_by_name, ticket:tickets!inner(ticket_number, source_batch_service_id)')
                .eq('ticket.source_batch_service_id', data.id)
            if (raisedError) throw raisedError
            const raisedByLine = Object.fromEntries((raised ?? []).map(i => [i.source_batch_line_id, i]))
            return { ...data, raisedByLine }
        },
        enabled: !!batchNumber,
    })
}

/**
 * Has the invoice changed since its Edit page opened (MAIN-240)? Its updated_at, who last
 * saved it (saved_by, with the name), whether it is cancelled, and finance's status —
 * read every 30 s and when the exec comes back to the tab, while `enabled`. Keyed by the
 * updated_at the page opened with, so a new Edit never reads an older Edit's answer.
 */
export function useBatchFreshness(batchId, base, enabled) {
    return useQuery({
        queryKey: ['batch_freshness', batchId, base],
        queryFn: async () => {
            const { data, error } = await supabase
                .from('batch_services')
                .select('updated_at, saved_by, status, cancelled_at, invoice:outsource_invoices(finance_payment_status, accepted_at)')
                .eq('id', batchId)
                .single()
            if (error) throw error
            const invoice = Array.isArray(data.invoice) ? data.invoice[0] : data.invoice
            let savedByName = null
            if (data.saved_by && data.updated_at !== base) {
                const { data: who } = await supabase.from('users').select('name').eq('id', data.saved_by).maybeSingle()
                savedByName = who?.name ?? null
            }
            return {
                updated_at: data.updated_at,
                saved_by: data.saved_by,
                saved_by_name: savedByName,
                status: data.status,
                cancelled_at: data.cancelled_at,
                finance_payment_status: invoice?.finance_payment_status ?? null,
                accepted_at: invoice?.accepted_at ?? null,
            }
        },
        enabled: !!batchId && !!base && enabled,
        refetchInterval: 30_000,
        refetchOnWindowFocus: 'always',
        staleTime: 0,
    })
}

/** A batch's running number from its id — for links made before MVI numbers existed. */
export function useBatchNumberById(id) {
    return useQuery({
        queryKey: ['batch_number_by_id', id],
        queryFn: async () => {
            const { data, error } = await supabase
                .from('batch_services')
                .select('batch_number')
                .eq('id', id)
                .maybeSingle()
            if (error) throw error
            return data?.batch_number ?? null
        },
        enabled: !!id,
    })
}

/**
 * Creates (batchId null) or edits a batch. The database re-checks everything the form
 * does — lines add up to the approved amount, no vehicle twice with the same standard
 * work, Other lines name their work (and a category when the app raises its job card),
 * a site with no workshop gets one, nothing changes once finance has accepted it, and a
 * rated line can't change (MAIN-223) — and its refusal comes back as a readable message.
 * It then raises the tickets, job cards and issues of every unlinked line.
 *
 * batch:   { supplier_id, invoice_url, billed_to }
 * invoice: outsource_invoices columns (invoiceFormToRow)
 * lines:   [{ id?, vehicle_number, site, work_type, work_type_other, issue_category,
 *             odometer, location_id, rate, quantity, job_card_id }]
 *          — a line with an id is that saved line; the amount is worked out server-side.
 *
 * Resolves to the batch's running number, which its page is addressed by.
 */
export function useSaveBatchService() {
    const queryClient = useQueryClient()
    return useMutation({
        mutationFn: async ({ batchId, batch, invoice, lines }) => {
            const { data, error } = await supabase.rpc('save_batch_service_invoice', {
                p_batch_id: batchId ?? null,
                p_batch: batch,
                p_invoice: invoice,
                p_lines: lines,
            })
            if (error) throw readableError(error)
            // The function returns the batch's id; its page is addressed by number.
            const { data: row, error: numberError } = await supabase
                .from('batch_services')
                .select('batch_number')
                .eq('id', data)
                .single()
            if (numberError) throw numberError
            return row.batch_number
        },
        onSuccess: () => BATCH_QUERY_KEYS.forEach(queryKey => queryClient.invalidateQueries({ queryKey })),
    })
}

/**
 * Cancels a batch with a reason (MAIN-112). Refused while finance has accepted it, and
 * while a supervisor has rated any of the work it raised (MAIN-223). Deletes the tickets
 * and job cards it raised and releases the ones the exec linked. A cancelled batch can't
 * be restored (MAIN-223).
 */
export function useCancelBatchService() {
    const queryClient = useQueryClient()
    return useMutation({
        mutationFn: async ({ batchId, reason }) => {
            const { error } = await supabase.rpc('cancel_batch_service_invoice', { p_batch_id: batchId, p_reason: reason })
            if (error) throw readableError(error)
        },
        onSuccess: () => BATCH_QUERY_KEYS.forEach(queryKey => queryClient.invalidateQueries({ queryKey })),
    })
}

/** Every batch line for one vehicle, for its history page, with its invoice's bill lines and vehicles (MAIN-235). */
export function useVehicleBatchServices(vehicleNumber) {
    return useQuery({
        queryKey: ['vehicle_batch_services', vehicleNumber],
        queryFn: async () => {
            const { data, error } = await supabase
                .from('batch_service_vehicles')
                .select(`${LINE_COLUMNS},
                    batch:batch_services!batch_service_id(
                        id, batch_number, status, created_at,
                        supplier:suppliers!supplier_id(supplier_number, entity_name),
                        invoice:outsource_invoices(invoice_no, date_of_activity, invoice_lines, round_off),
                        vehicles:batch_service_vehicles(id, vehicle_number, amount)
                    )`)
                .eq('vehicle_number', vehicleNumber)
            if (error) throw error
            return data || []
        },
        enabled: !!vehicleNumber,
    })
}

/**
 * The multi-vehicle invoice lines linked to one job card, for its page (MAIN-112), with
 * their invoice's bill lines and vehicles, so a raised card shows what it was billed (MAIN-235).
 */
export function useJobCardBatchLines(jobCardId, { enabled = true } = {}) {
    return useQuery({
        queryKey: ['job_card_batch_lines', jobCardId],
        queryFn: async () => {
            const { data, error } = await supabase
                .from('batch_service_vehicles')
                .select(`id, vehicle_number, work_type, work_type_other, rate, quantity, amount,
                    batch:batch_services!batch_service_id(
                        id, batch_number, invoice_url,
                        invoice:outsource_invoices(invoice_no, date_of_activity, invoice_lines, round_off),
                        vehicles:batch_service_vehicles(id, vehicle_number, amount)
                    )`)
                .eq('job_card_id', jobCardId)
                .order('created_at')
            if (error) throw error
            return data || []
        },
        enabled: !!jobCardId && enabled,
    })
}

/**
 * The parts a multi-vehicle invoice copied onto its raised job cards, each with its scrap
 * decision and where its scrap is now (MAIN-237, get_batch_scrap). Exec, super admin and
 * finance.
 */
export function useBatchScrap(batchId) {
    return useQuery({
        queryKey: ['batch_scrap', batchId],
        queryFn: async () => {
            const { data, error } = await supabase.rpc('get_batch_scrap', { p_batch_id: batchId })
            if (error) throw error
            return data ?? []
        },
        enabled: !!batchId,
    })
}

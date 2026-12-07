import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { supabase } from '../lib/supabase'

/**
 * Fetches the outsource_invoices row for a job card (if any).
 * Returns null when no draft/invoice exists yet.
 */
export function useOutsourceInvoice(jobCardId) {
    return useQuery({
        queryKey: ['outsource_invoice', jobCardId],
        queryFn: async () => {
            const { data, error } = await supabase
                .from('outsource_invoices')
                .select('*')
                .eq('job_card_id', jobCardId)
                .maybeSingle()
            if (error) throw error
            return data
        },
        enabled: !!jobCardId,
    })
}

/**
 * A job card's work items, for the Work item picker on its invoice lines (MAIN-214) when
 * the Resubmit popup opens from the Invoices list.
 */
export function useJobCardIssues(jobCardId, { enabled = true } = {}) {
    return useQuery({
        queryKey: ['job_card_issues', jobCardId],
        queryFn: async () => {
            const { data, error } = await supabase
                .from('issues')
                .select('id, issue_number, description')
                .eq('job_card_id', jobCardId)
                .order('issue_number')
            if (error) throw error
            return data || []
        },
        enabled: enabled && !!jobCardId,
    })
}

/**
 * Upserts an outsource_invoices row.
 * On first save creates the row; on subsequent saves updates it.
 */
export function useUpsertOutsourceInvoice() {
    const queryClient = useQueryClient()
    return useMutation({
        mutationFn: async ({ jobCardId, userId, data }) => {
            const { data: result, error } = await supabase
                .from('outsource_invoices')
                .upsert(
                    { job_card_id: jobCardId, created_by: userId, ...data },
                    { onConflict: 'job_card_id' }
                )
                .select()
                .single()
            if (error) throw error
            return result
        },
        onSuccess: (_, { jobCardId }) => {
            queryClient.invalidateQueries({ queryKey: ['outsource_invoice', jobCardId] })
        },
    })
}

/**
 * Adds the GST breakdown to a job card invoice saved before MAIN-166, once its card is
 * Completed and its details are read-only. Writes only gst_breakdown; the database checks
 * it adds up to the Invoice Value and refuses it once finance has accepted or rejected
 * the invoice.
 */
export function useSaveInvoiceGstBreakdown() {
    const queryClient = useQueryClient()
    return useMutation({
        mutationFn: async ({ id, breakdown }) => {
            const { data, error } = await supabase
                .from('outsource_invoices')
                .update({ gst_breakdown: breakdown })
                .eq('id', id)
                .select()
                .single()
            if (error) throw error
            return data
        },
        onSuccess: () => {
            for (const queryKey of [
                ['outsource_invoice'], ['outsource_invoices'], ['outsource_invoice_history'], ['company_ledger'],
            ]) queryClient.invalidateQueries({ queryKey })
        },
    })
}

/**
 * Transitions a 'Completed - Invoice Pending' job card to 'Completed' once the
 * invoice file and all required details have been provided.
 */
export function useFinalizeOutsourceInvoice() {
    const queryClient = useQueryClient()
    return useMutation({
        mutationFn: async ({ jobCardId, remarks }) => {
            const { data, error } = await supabase.rpc('finalize_outsource_invoice', {
                p_job_card_id: jobCardId,
                p_remarks:     remarks || null,
            })
            if (error) throw error
            return data
        },
        onSuccess: (_, { jobCardId }) => {
            queryClient.invalidateQueries({ queryKey: ['job_card'] })
            queryClient.invalidateQueries({ queryKey: ['job_cards'] })
            queryClient.invalidateQueries({ queryKey: ['outsource_invoice', jobCardId] })
        },
    })
}

/**
 * Sets finance's own status and/or remark on an outsource invoice. Only finance and
 * super_admin may change these; the DB trigger rejects anyone else.
 *
 * Only the fields passed are written, so editing the remark in its table cell
 * cannot overwrite a status changed a moment earlier in the next cell, or the
 * reverse.
 */
export function useUpdateFinancePaymentStatus() {
    const queryClient = useQueryClient()
    return useMutation({
        mutationFn: async ({ id, financePaymentStatus, financeRemark }) => {
            const patch = {}
            if (financePaymentStatus !== undefined) patch.finance_payment_status = financePaymentStatus
            if (financeRemark !== undefined) patch.finance_remark = financeRemark?.trim() || null
            const { data, error } = await supabase
                .from('outsource_invoices')
                .update(patch)
                .eq('id', id)
                .select()
                .single()
            if (error) throw error
            return data
        },
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ['outsource_invoices'] })
            queryClient.invalidateQueries({ queryKey: ['outsource_invoice'] })
            queryClient.invalidateQueries({ queryKey: ['outsource_invoice_history'] })
        },
    })
}

/**
 * Resubmits a rejected invoice from the Resubmit popup (MAIN-120): its file, supplier
 * and invoice fields, with an optional note to finance, in one call. The database
 * refuses it unless something changed, the file is there, maintenance's status is
 * Approved or Hold, and any lines still add up to the Approved Amount.
 */
export function useResubmitOutsourceInvoice() {
    const queryClient = useQueryClient()
    return useMutation({
        mutationFn: async ({ id, resubmission }) => {
            const { error } = await supabase.rpc('resubmit_outsource_invoice', {
                p_invoice_id:    id,
                p_resubmission:  resubmission,
            })
            if (error) throw error
        },
        onSuccess: () => {
            for (const queryKey of [
                ['outsource_invoices'], ['outsource_invoice'],
                ['outsource_invoice_history'], ['job_card'], ['batch_service'],
                ['purchase_invoices'], ['supplier_ledger'],
            ]) queryClient.invalidateQueries({ queryKey })
        },
    })
}

/**
 * The dated "who changed what" history of one invoice (MAIN-96), newest first.
 * Entries come from database triggers, with names attached by
 * get_outsource_invoice_history because finance cannot read exec/finance profiles.
 */
export function useOutsourceInvoiceHistory(outsourceInvoiceId) {
    return useQuery({
        queryKey: ['outsource_invoice_history', outsourceInvoiceId],
        queryFn: async () => {
            const { data, error } = await supabase.rpc('get_outsource_invoice_history', {
                p_invoice_id: outsourceInvoiceId,
            })
            if (error) throw error
            return data || []
        },
        enabled: !!outsourceInvoiceId,
    })
}

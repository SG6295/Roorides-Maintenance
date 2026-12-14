import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { supabase } from '../lib/supabase'

/**
 * TDS on labour (MAIN-222). Every write goes through a database function that allows finance and
 * super admin only; every read through RLS (rates) or a function that checks exec/finance.
 * Saving anything here can change an invoice's TDS, a supplier's statement or the TDS to pay, so
 * each write refreshes those lists too.
 */

const TDS_KEYS = [['tds'], ['supplier_ledger'], ['outsource_invoices'], ['outsource_invoice'], ['outsource_invoice_history'], ['suppliers'], ['supplier']]

function useTdsMutation(mutationFn) {
    const queryClient = useQueryClient()
    return useMutation({
        mutationFn,
        onSuccess: () => {
            for (const key of TDS_KEYS) queryClient.invalidateQueries({ queryKey: key })
        },
    })
}

const rpc = async (name, args) => {
    const { data, error } = await supabase.rpc(name, args)
    if (error) throw error
    return data
}

// ── Settings → TDS Rates ─────────────────────────────────────────────────────────────────────
/** Every rate, NO_PAN included: [{ letter, rate }]. */
export function useTdsRates() {
    return useQuery({
        queryKey: ['tds', 'rates'],
        queryFn: async () => {
            const { data, error } = await supabase.from('tds_rates').select('letter, rate').order('letter')
            if (error) throw error
            return (data ?? []).map(r => ({ letter: r.letter, rate: Number(r.rate) }))
        },
    })
}

export function useTdsRateChanges() {
    return useQuery({
        queryKey: ['tds', 'rate_changes'],
        queryFn: async () => {
            const { data, error } = await supabase.from('tds_rate_changes')
                .select('id, changes, reason, performed_by_name, created_at').order('created_at', { ascending: false })
            if (error) throw error
            return data ?? []
        },
    })
}

/** change: { rates: [{ letter, rate }] — the whole list wanted, reason }. */
export const useSaveTdsRates = () => useTdsMutation(change => rpc('save_tds_rates', { p_change: change }))

// ── Supplier: PAN, TDS default, change history ───────────────────────────────────────────────
/** The PAN's problem as the database sees it ({ code, message }), or null. */
export async function checkSupplierPan(pan, supplierId = null) {
    return rpc('check_supplier_pan', { p_pan: pan, p_supplier_id: supplierId })
}

export const useSetSupplierPan = () =>
    useTdsMutation(({ supplierId, pan, reason }) => rpc('set_supplier_pan', { p_supplier_id: supplierId, p_change: { pan, reason } }))

export const useSetSupplierTdsDefault = () =>
    useTdsMutation(({ supplierId, tdsDefault, reason }) =>
        rpc('set_supplier_tds_default', { p_supplier_id: supplierId, p_change: { tds_default: tdsDefault, reason } }))

export function useSupplierChangeHistory(supplierId) {
    return useQuery({
        queryKey: ['suppliers', 'change_history', supplierId],
        queryFn: async () => (await rpc('get_supplier_change_history', { p_supplier_id: supplierId })) ?? [],
        enabled: !!supplierId,
    })
}

// ── Invoices: TDS applicable ─────────────────────────────────────────────────────────────────
export const useSetInvoiceTdsApplicable = () =>
    useTdsMutation(async ({ invoiceId, value }) => {
        const { error } = await supabase.from('outsource_invoices').update({ tds_applicable: value }).eq('id', invoiceId)
        if (error) throw error
    })

// ── TDS to pay the government ────────────────────────────────────────────────────────────────
const n = v => (v == null ? 0 : Number(v))

export function useTdsBalance(company) {
    return useQuery({
        queryKey: ['tds', 'balance', company],
        queryFn: async () => {
            const row = (await rpc('get_tds_balance', { p_company: company }))?.[0] ?? {}
            return { ...row, owed: n(row.owed), overdue: n(row.overdue), due_next: n(row.due_next), later: n(row.later) }
        },
    })
}

export function useTdsStatement(company) {
    return useQuery({
        queryKey: ['tds', 'statement', company],
        queryFn: async () => (await rpc('get_tds_statement', { p_company: company })) ?? [],
    })
}

export function useTdsPaymentChoices(company, enabled = true) {
    return useQuery({
        queryKey: ['tds', 'choices', company],
        queryFn: async () => (await rpc('get_tds_payment_choices', { p_company: company })) ?? [],
        enabled,
    })
}

/** payment: { company, challan_no, paid_on, payment_method, bank, utr, entries: [line id] }. */
export const useRecordTdsPayment = () => useTdsMutation(payment => rpc('record_tds_payment', { p_payment: payment }))

export const useCancelTdsPayment = () =>
    useTdsMutation(({ paymentId, reason }) => rpc('cancel_tds_payment', { p_payment_id: paymentId, p_reason: reason }))

/** reconciliation: { company, as_of, confirmed_against, confirmed_balance, reason }. */
export const useReconcileTdsBalance = () =>
    useTdsMutation(reconciliation => rpc('reconcile_tds_balance', { p_reconciliation: reconciliation }))

export const useReverseTdsAdjustment = () =>
    useTdsMutation(({ adjustmentId, reason }) => rpc('reverse_tds_adjustment', { p_adjustment_id: adjustmentId, p_reason: reason }))

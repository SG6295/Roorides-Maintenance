import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { supabase } from '../lib/supabase'

/**
 * The supplier ledger (MAIN-119). Every figure comes from database functions, which
 * check the caller is exec, super_admin or finance; every write goes through a function
 * that allows finance and super_admin only.
 *
 * Every reader and writer is for one company (MAIN-162): `company` is `nvs_travels` or
 * `nvs_travel_solutions`, and a supplier or person has a separate balance in each.
 */

const toNumber = v => (v == null ? 0 : Number(v))

function normaliseBalance(row) {
    return {
        ...row,
        outstanding:        toNumber(row.outstanding),
        overdue:            toNumber(row.overdue),
        due_this_wednesday: toNumber(row.due_this_wednesday),
        due_next_wednesday: toNumber(row.due_next_wednesday),
        later:              toNumber(row.later),
        awaiting_acceptance: toNumber(row.awaiting_acceptance),
    }
}

/** One row per supplier: outstanding and the Wednesday buckets. */
export function useSupplierBalances(company) {
    return useQuery({
        queryKey: ['supplier_ledger', 'balances', company],
        queryFn: async () => {
            const { data, error } = await supabase.rpc('get_supplier_balances', { p_company: company })
            if (error) throw error
            return (data ?? []).map(normaliseBalance)
        },
    })
}

export function useSupplierBalance(company, supplierId) {
    return useQuery({
        queryKey: ['supplier_ledger', 'balance', company, supplierId],
        queryFn: async () => {
            const { data, error } = await supabase.rpc('get_supplier_balances', { p_company: company, p_supplier_id: supplierId })
            if (error) throw error
            return data?.[0] ? normaliseBalance(data[0]) : null
        },
        enabled: !!supplierId,
    })
}

/** Every line, oldest first, with the running balance. */
export function useSupplierStatement(company, supplierId) {
    return useQuery({
        queryKey: ['supplier_ledger', 'statement', company, supplierId],
        queryFn: async () => {
            const { data, error } = await supabase.rpc('get_supplier_statement', { p_company: company, p_supplier_id: supplierId })
            if (error) throw error
            return data ?? []
        },
        enabled: !!supplierId,
    })
}

/** What is still open: each invoice after its own payments; untied credit clears the earliest-due first. */
export function useSupplierOpenItems(company, supplierId) {
    return useQuery({
        queryKey: ['supplier_ledger', 'open', company, supplierId],
        queryFn: async () => {
            const { data, error } = await supabase.rpc('get_supplier_open_items', { p_company: company, p_supplier_id: supplierId })
            if (error) throw error
            return data ?? []
        },
        enabled: !!supplierId,
    })
}

/**
 * What Record payment offers (MAIN-178): the supplier's open invoices with what is still
 * due on each, earliest due first, and its unadjusted advances with what is left.
 */
export function useSupplierPaymentChoices(company, supplierId, enabled = true) {
    return useQuery({
        queryKey: ['supplier_ledger', 'choices', company, supplierId],
        queryFn: async () => {
            const { data, error } = await supabase.rpc('get_supplier_payment_choices', { p_company: company, p_supplier_id: supplierId })
            if (error) throw error
            return data ?? { invoices: [], advances: [] }
        },
        enabled: !!supplierId && enabled,
    })
}

function useLedgerMutation(mutationFn, alsoInvalidate = []) {
    const queryClient = useQueryClient()
    return useMutation({
        mutationFn,
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ['supplier_ledger'] })
            for (const key of alsoInvalidate) queryClient.invalidateQueries({ queryKey: key })
        },
    })
}

/**
 * payment: { amount_paid, tds_amount, paid_on, payment_method, bank, utr, is_advance,
 * invoices: [{ invoice_id, amount }], advances_used: [{ id, amount }] } — always Bill accounted (MAIN-178).
 */
export function useRecordSupplierPayment() {
    return useLedgerMutation(async ({ company, supplierId, payment }) => {
        const { data, error } = await supabase.rpc('record_supplier_payment', {
            p_supplier_id: supplierId,
            p_payment: { ...payment, company },
        })
        if (error) throw error
        return data
    })
}

export function useCancelSupplierPayment() {
    return useLedgerMutation(async ({ paymentId, reason }) => {
        const { error } = await supabase.rpc('cancel_supplier_payment', {
            p_payment_id: paymentId,
            p_reason: reason,
        })
        if (error) throw error
    })
}

export function useReconcileSupplierBalance() {
    return useLedgerMutation(async ({ company, supplierId, asOf, confirmedAgainst, confirmedBalance, reason }) => {
        const { data, error } = await supabase.rpc('reconcile_supplier_balance', {
            p_company:           company,
            p_supplier_id:       supplierId,
            p_as_of:             asOf,
            p_confirmed_against: confirmedAgainst,
            p_confirmed_balance: confirmedBalance,
            p_reason:            reason,
        })
        if (error) throw error
        return data
    })
}

/** days: a whole number 0–365, or null to clear (counts as 0). */
export function useSetSupplierCreditDays() {
    return useLedgerMutation(async ({ supplierId, days }) => {
        const { error } = await supabase.rpc('set_supplier_credit_days', {
            p_supplier_id: supplierId,
            p_days: days,
        })
        if (error) throw error
    }, [['suppliers'], ['supplier']])
}

/** Undoes a reconciliation adjustment posted in error; it stays on the statement, struck through. */
export function useReverseAdjustment() {
    return useLedgerMutation(async ({ adjustmentId, reason }) => {
        const { error } = await supabase.rpc('reverse_ledger_adjustment', {
            p_adjustment_id: adjustmentId,
            p_reason: reason,
        })
        if (error) throw error
    })
}

// ── Advances to repay ───────────────────────────────────────────────────────────

/** One row per person who pays suppliers upfront (or is given money ahead): owed, and the Wednesday buckets. */
export function useAdvanceBalances(company) {
    return useQuery({
        queryKey: ['supplier_ledger', 'advances', company],
        queryFn: async () => {
            const { data, error } = await supabase.rpc('get_advance_balances', { p_company: company })
            if (error) throw error
            return (data ?? []).map(row => ({
                ...row,
                owed:               toNumber(row.owed),
                overdue:            toNumber(row.overdue),
                due_this_wednesday: toNumber(row.due_this_wednesday),
                due_next_wednesday: toNumber(row.due_next_wednesday),
                later:              toNumber(row.later),
            }))
        },
    })
}

export function useAdvanceStatement(company, person) {
    return useQuery({
        queryKey: ['supplier_ledger', 'advance_statement', company, person],
        queryFn: async () => {
            const { data, error } = await supabase.rpc('get_advance_statement', { p_company: company, p_person: person })
            if (error) throw error
            return data ?? []
        },
        enabled: !!person,
    })
}

export function useAdvanceOpenItems(company, person) {
    return useQuery({
        queryKey: ['supplier_ledger', 'advance_open', company, person],
        queryFn: async () => {
            const { data, error } = await supabase.rpc('get_advance_open_items', { p_company: company, p_person: person })
            if (error) throw error
            return data ?? []
        },
        enabled: !!person,
    })
}

/** What Record repayment offers (MAIN-178): the person's open advances, and money already given ahead. */
export function useAdvanceRepaymentChoices(company, person, enabled = true) {
    return useQuery({
        queryKey: ['supplier_ledger', 'advance_choices', company, person],
        queryFn: async () => {
            const { data, error } = await supabase.rpc('get_advance_repayment_choices', { p_company: company, p_person: person })
            if (error) throw error
            return data ?? { invoices: [], advances: [] }
        },
        enabled: !!person && enabled,
    })
}

/** payment: { amount, paid_on, payment_method, bank, utr, is_advance, invoices, advances_used } (MAIN-178) */
export function useRecordAdvanceRepayment() {
    return useLedgerMutation(async ({ company, person, payment }) => {
        const { data, error } = await supabase.rpc('record_advance_repayment', {
            p_person: person,
            p_payment: { ...payment, company },
        })
        if (error) throw error
        return data
    })
}

/** Reconciles a person's Advances to repay balance for one company (MAIN-179). */
export function useReconcileAdvanceBalance() {
    return useLedgerMutation(async ({ company, person, asOf, confirmedAgainst, confirmedBalance, reason }) => {
        const { data, error } = await supabase.rpc('reconcile_advance_balance', {
            p_person: person,
            p_reconciliation: {
                company,
                as_of: asOf,
                confirmed_against: confirmedAgainst,
                confirmed_balance: confirmedBalance,
                reason,
            },
        })
        if (error) throw error
        return data
    })
}

/** Undoes a person's reconciliation adjustment; it stays on the statement, struck through. */
export function useReverseAdvanceAdjustment() {
    return useLedgerMutation(async ({ adjustmentId, reason }) => {
        const { error } = await supabase.rpc('reverse_advance_adjustment', {
            p_adjustment_id: adjustmentId,
            p_reason: reason,
        })
        if (error) throw error
    })
}

export function useCancelAdvanceRepayment() {
    return useLedgerMutation(async ({ repaymentId, reason }) => {
        const { error } = await supabase.rpc('cancel_advance_repayment', {
            p_repayment_id: repaymentId,
            p_reason: reason,
        })
        if (error) throw error
    })
}

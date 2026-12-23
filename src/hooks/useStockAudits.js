import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { supabase } from '../lib/supabase'

/**
 * Physical stock counts (MAIN-30).
 *
 * Every write goes through a SECURITY DEFINER RPC — the tables themselves carry SELECT
 * policies only. That keeps the role rules, the "one audit open per workshop" rule and
 * the stock arithmetic in one place instead of spread across the browser.
 *
 * Kept in its own file rather than added to useInventory.js, which is already long.
 */

export const AUDIT_REASONS = [
    { value: 'missing', label: 'Missing' },
    { value: 'stolen', label: 'Stolen' },
    { value: 'damaged', label: 'Damaged' },
    { value: 'found', label: 'Found / excess' },
    { value: 'other', label: 'Other' },
]

export const AUDIT_REASON_LABELS = Object.fromEntries(
    AUDIT_REASONS.map(r => [r.value, r.label])
)

export const AUDIT_STATUS_LABELS = {
    counting: 'Counting',
    review: 'Under review',
    completed: 'Completed',
    cancelled: 'Cancelled',
}

export const AUDIT_STATUS_BADGE = {
    counting: 'bg-blue-100 text-blue-700',
    review: 'bg-yellow-100 text-yellow-700',
    completed: 'bg-green-100 text-green-700',
    cancelled: 'bg-gray-100 text-gray-500',
}

/** How an audit is referred to anywhere a human reads it. */
export const auditRef = audit =>
    audit?.audit_number ? `AUD-${audit.audit_number}` : 'AUD-?'

const AUDIT_SELECT = `
    id, audit_number, location_id, status, notes,
    started_by_name, started_at,
    counts_uploaded_by_name, counts_uploaded_at,
    completed_by_name, completed_at,
    cancelled_by_name, cancelled_at, cancel_reason,
    total_parts, variance_parts, net_units, net_value, unvalued_parts,
    location:workshop_locations!location_id(id, name)
`

/**
 * Postgres surfaces our RAISE EXCEPTION text as error.message, but a constraint violation
 * arrives as machine noise. Give the user the readable half and keep the rest for the
 * console.
 */
function auditError(error) {
    if (!error) return null
    const raw = error.message || 'Something went wrong.'
    if (/violates|constraint|duplicate key|syntax/i.test(raw)) {
        console.error('[stock audit]', error)
        if (/stock_audits_one_open_per_location/.test(raw)) {
            return 'An audit was just opened at this workshop by someone else. Refresh and try again.'
        }
        return 'The audit could not be saved. Please refresh and try again.'
    }
    return raw
}

async function callAuditRpc(fn, params) {
    const { data, error } = await supabase.rpc(fn, params)
    if (error) throw new Error(auditError(error))
    return data
}

// ─── Queries ──────────────────────────────────────────────────────────────────

/** Every audit, newest first. Used for the history list. */
export function useStockAudits(filters = {}) {
    return useQuery({
        queryKey: ['stock_audits', filters],
        queryFn: async () => {
            let query = supabase
                .from('stock_audits')
                .select(AUDIT_SELECT)
                .order('started_at', { ascending: false })

            if (filters.locationId) query = query.eq('location_id', filters.locationId)
            if (filters.status) query = query.eq('status', filters.status)

            const { data, error } = await query
            if (error) throw error
            return data || []
        },
    })
}

/**
 * The audit currently open at a workshop, if any. Returns null rather than throwing when
 * there is none — "no audit here yet" is the normal state, not an error.
 */
export function useOpenStockAudit(locationId) {
    return useQuery({
        queryKey: ['stock_audits', 'open', locationId],
        enabled: !!locationId,
        queryFn: async () => {
            const { data, error } = await supabase
                .from('stock_audits')
                .select(AUDIT_SELECT)
                .eq('location_id', locationId)
                .in('status', ['counting', 'review'])
                .maybeSingle()
            if (error) throw error
            return data || null
        },
    })
}

export function useStockAudit(auditId) {
    return useQuery({
        queryKey: ['stock_audits', auditId],
        enabled: !!auditId,
        queryFn: async () => {
            const { data, error } = await supabase
                .from('stock_audits')
                .select(AUDIT_SELECT)
                .eq('id', auditId)
                .single()
            if (error) throw error
            return data
        },
    })
}

export function useStockAuditItems(auditId) {
    return useQuery({
        queryKey: ['stock_audit_items', auditId],
        enabled: !!auditId,
        queryFn: async () => {
            const { data, error } = await supabase
                .from('stock_audit_items')
                .select(`
                    *,
                    last_price:stock_audit_item_last_price,
                    part:parts(part_code, default_exclude_from_scrap),
                    reason_lines:stock_audit_item_reasons(
                        id, quantity, reason, notes, sort_order,
                        scrap:scrap_inventory(id)
                    )
                `)
                .eq('audit_id', auditId)
                .order('part_name_snapshot')
                .order('company')
            if (error) throw error
            return (data || []).map(row => ({
                ...row,
                system_qty: Number(row.system_qty ?? 0),
                late_qty: Number(row.late_qty ?? 0),
                counted_qty: row.counted_qty === null ? null : Number(row.counted_qty),
                variance: row.variance === null ? null : Number(row.variance),
                found_unit_cost: row.found_unit_cost === null ? null : Number(row.found_unit_cost),
            }))
        },
    })
}

/**
 * Late entries (MAIN-248): every stock change at the workshop recorded after the audit
 * started, with its figure now and whether it is taken in. Read when the screen opens, when
 * the popup opens and on "Check for new entries" — never by itself, so a row can't appear
 * between two ticks (decision 13).
 */
export async function fetchAuditLateEntries(auditId) {
    const { data, error } = await supabase.rpc('get_audit_late_entries', { p_audit_id: auditId })
    if (error) throw new Error(auditError(error))
    const n = v => (v === null || v === undefined ? v : Number(v))
    return {
        checkedAt: data?.checked_at ?? null,
        entries: (data?.entries ?? []).map(e => ({
            ...e,
            quantity_now: n(e.quantity_now),
            quantity_taken: n(e.quantity_taken),
        })),
    }
}

export function useAuditLateEntries(auditId) {
    return useQuery({
        queryKey: ['stock_audit_late_entries', auditId],
        enabled: !!auditId,
        staleTime: Infinity,
        refetchOnWindowFocus: false,
        refetchOnReconnect: false,
        queryFn: () => fetchAuditLateEntries(auditId),
    })
}

/** A completed (or open) audit's record of late entries taken in and out, oldest first. */
export function useAuditLateRecord(auditId) {
    return useQuery({
        queryKey: ['stock_audit_late_record', auditId],
        enabled: !!auditId,
        queryFn: async () => {
            const cols = 'id, part_id, company, quantity, entry, taken_out_reason'
            const { data, error } = await supabase
                .from('stock_audit_late_updates')
                .select(`id, note, performed_by_name, created_at,
                    taken_in:stock_audit_late_entries!taken_in_update_id(${cols}),
                    taken_out:stock_audit_late_entries!taken_out_update_id(${cols})`)
                .eq('audit_id', auditId)
                .order('created_at')
            if (error) throw error
            return data || []
        },
    })
}

// ─── Mutations ────────────────────────────────────────────────────────────────

/**
 * Invalidate everything an audit can touch. Completion moves real stock, so the parts
 * catalog, the per-location tables and consumption history all go stale at once.
 */
function invalidateAudit(queryClient) {
    queryClient.invalidateQueries({ queryKey: ['stock_audits'] })
    queryClient.invalidateQueries({ queryKey: ['stock_audit_items'] })
    queryClient.invalidateQueries({ queryKey: ['stock_audit_late_entries'] })
    queryClient.invalidateQueries({ queryKey: ['stock_audit_late_record'] })
    queryClient.invalidateQueries({ queryKey: ['part_stock'] })
    queryClient.invalidateQueries({ queryKey: ['parts'] })
    queryClient.invalidateQueries({ queryKey: ['consumption_list'] })
    queryClient.invalidateQueries({ queryKey: ['scrap_inventory'] })
}

export function useStartStockAudit() {
    const queryClient = useQueryClient()
    return useMutation({
        mutationFn: ({ locationId, notes }) =>
            callAuditRpc('start_stock_audit', {
                p_location_id: locationId,
                p_notes: notes || null,
            }),
        onSuccess: () => invalidateAudit(queryClient),
    })
}

/** @param {Array<{part_id: string, company: string, counted_qty: number}>} counts */
export function useSubmitStockAuditCounts() {
    const queryClient = useQueryClient()
    return useMutation({
        mutationFn: ({ auditId, counts }) =>
            callAuditRpc('submit_stock_audit_counts', {
                p_audit_id: auditId,
                p_counts: counts.map(c => ({
                    part_id: c.part_id,
                    company: c.company,
                    counted_qty: Number(c.counted_qty),
                })),
            }),
        onSuccess: () => invalidateAudit(queryClient),
    })
}

/** @param {Array<{part_id: string, company: string, lines: Array<{quantity: number, reason: string, notes: string|null}>}>} items */
export function useSetStockAuditReasons() {
    const queryClient = useQueryClient()
    return useMutation({
        mutationFn: ({ auditId, items }) =>
            callAuditRpc('set_stock_audit_reasons', {
                p_audit_id: auditId,
                p_items: items,
            }),
        onSuccess: () => invalidateAudit(queryClient),
    })
}

/**
 * Which company a part's difference belongs to (MAIN-249): each company's share of a
 * shortage ({ part_id, losses: { nvs_travels, nvs_travel_solutions } }) or the one company
 * an extra goes to ({ part_id, company }). Clears reasons and cost where a company's
 * difference changed.
 */
export function useSetStockAuditSplit() {
    const queryClient = useQueryClient()
    return useMutation({
        mutationFn: ({ auditId, change }) =>
            callAuditRpc('set_stock_audit_split', { p_audit_id: auditId, p_change: change }),
        onSuccess: () => invalidateAudit(queryClient),
    })
}

export function useCompleteStockAudit() {
    const queryClient = useQueryClient()
    return useMutation({
        mutationFn: ({ auditId }) =>
            callAuditRpc('complete_stock_audit', { p_audit_id: auditId }),
        onSuccess: () => invalidateAudit(queryClient),
    })
}

/**
 * Update expected qty (MAIN-248): take entries in at their figure now, take entries out.
 * A refusal keeps its HINT so the popup can word it.
 */
export function useUpdateAuditLateEntries() {
    const queryClient = useQueryClient()
    return useMutation({
        mutationFn: async ({ auditId, takeIn, takeOut, note }) => {
            const { data, error } = await supabase.rpc('update_audit_late_entries', {
                p_audit_id: auditId,
                p_change: { take_in: takeIn, take_out: takeOut, note: note || null },
            })
            if (error) {
                const e = new Error(auditError(error))
                e.hint = error.hint
                throw e
            }
            return data
        },
        onSuccess: () => invalidateAudit(queryClient),
    })
}

export function useCancelStockAudit() {
    const queryClient = useQueryClient()
    return useMutation({
        mutationFn: ({ auditId, reason }) =>
            callAuditRpc('cancel_stock_audit', {
                p_audit_id: auditId,
                p_reason: reason || null,
            }),
        onSuccess: () => invalidateAudit(queryClient),
    })
}

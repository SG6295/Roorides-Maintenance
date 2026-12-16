import { useQuery, useMutation, useQueryClient, keepPreviousData } from '@tanstack/react-query'
import { supabase } from '../lib/supabase'
import { fetchAllRows } from '../utils/fetchAllRows'
import { toDate } from '../utils/datetime'
import { employeeKey } from '../utils/employeeId'
import { stockByCompany } from '../constants/vehicleCompanies'

/**
 * All parts with stock levels, ordered by name. `by_company` is each company's stock
 * across every workshop (MAIN-157).
 */
export function useParts(filters = {}) {
    return useQuery({
        queryKey: ['parts', filters],
        // Keep the current rows visible while a new search term loads — see useSuppliers.
        placeholderData: keepPreviousData,
        queryFn: async () => {
            // In batches past the API's 1,000-row cap (MAIN-188, MAIN-173).
            const data = await fetchAllRows(() => {
                let query = supabase
                    .from('parts')
                    .select('id, part_code, name, part_number, unit, quantity_in_stock, default_exclude_from_scrap, default_exclusion_reason, part_stock(company, quantity)')
                    .order('name')
                    .order('id')

                if (filters.search) {
                    query = query.or(
                        `name.ilike.%${filters.search}%,part_number.ilike.%${filters.search}%`
                    )
                }
                return query
            })
            return data.map(({ part_stock, ...part }) => ({
                ...part,
                by_company: stockByCompany(part_stock),
            }))
        },
    })
}

const PURCHASE_INVOICE_COLUMNS = `
    id,
    purchase_number,
    kind,
    invoice_number,
    supplier_id,
    supplier_name,
    supplier:suppliers!supplier_id(supplier_number),
    invoice_date,
    total_amount,
    notes,
    invoice_file_url,
    created_at,
    location_id,
    billed_to,
    location:workshop_locations!location_id(id, name, address),
    created_by_user:users!created_by(name),
    purchase_invoice_items(id),
    finance_invoice:outsource_invoices!purchase_invoice_id(
        id, invoice_no, date_of_activity, finance_payment_status, finance_remark, paid_by, maintenance_payment_status,
        invoice_value, approved_amount, advance_amount
    )
`

/**
 * All purchase invoices with item counts and created_by name.
 */
export function usePurchaseInvoices() {
    return useQuery({
        queryKey: ['purchase_invoices', 'all'],
        placeholderData: keepPreviousData,
        queryFn: async () => {
            // Every invoice, in batches past the API's 1,000-row cap; Purchase History sorts
            // and filters them in the browser (MAIN-173).
            const data = await fetchAllRows(() => supabase
                .from('purchase_invoices')
                .select(PURCHASE_INVOICE_COLUMNS)
                .order('invoice_date', { ascending: false })
                .order('created_at', { ascending: false })
                .order('id'))
            return data.map(inv => ({
                ...inv,
                item_count: inv.purchase_invoice_items?.length ?? 0,
            }))
        },
    })
}

/**
 * One purchase invoice by its PI number (MAIN-143), in the list's shape — for a link that opens it in Edit
 * Purchase whatever the list's filters (MAIN-123). Null when there is none to see.
 */
export function usePurchaseInvoiceByNumber(number) {
    return useQuery({
        queryKey: ['purchase_invoices', 'one', number],
        enabled: number != null,
        queryFn: async () => {
            const { data, error } = await supabase
                .from('purchase_invoices')
                .select(PURCHASE_INVOICE_COLUMNS)
                .eq('purchase_number', number)
                .maybeSingle()
            if (error) throw error
            return data && { ...data, item_count: data.purchase_invoice_items?.length ?? 0 }
        },
    })
}

/**
 * Line items for a single invoice (used in the history detail expand and edit modal).
 */
export function usePurchaseInvoiceItems(invoiceId) {
    return useQuery({
        queryKey: ['purchase_invoice_items', invoiceId],
        enabled: !!invoiceId,
        queryFn: async () => {
            const { data, error } = await supabase
                .from('purchase_invoice_items')
                .select('id, part_id, quantity, unit_price, gst_rate, discount_amount, line_total, part:parts(id, part_code, name, part_number, unit)')
                .eq('invoice_id', invoiceId)
            if (error) throw error
            return data || []
        },
    })
}

// The finance invoice's details, as save_purchase_invoice reads them from p_invoice
// (MAIN-129). Its number and date are the purchase invoice's own.
const toFinanceDetails = finance => finance ? {
    paid_by: finance.paid_by,
    maintenance_payment_status: finance.maintenance_payment_status,
    invoice_value: finance.invoice_value,
    approved_amount: finance.approved_amount,
    advance_amount: finance.advance_amount,
} : {}

// Purchases go to finance, so its views are stale after a save.
function invalidateFinance(queryClient) {
    queryClient.invalidateQueries({ queryKey: ['outsource_invoices'] })
    queryClient.invalidateQueries({ queryKey: ['supplier_ledger'] })
}

// Line items as save_purchase_invoice expects them. An id marks an existing line
// to update; a line without one is inserted.
const toInvoiceItem = item => ({
    ...(item.id ? { id: item.id } : {}),
    part_id: item.part_id,
    quantity: parseFloat(item.quantity),
    unit_price: parseFloat(item.unit_price),
    gst_rate: parseFloat(item.gst_rate) || 0,
    discount_amount: parseFloat(item.discount_amount) || 0,
})

/**
 * Update a purchase invoice header and its line items, adjusting inventory accordingly.
 *
 * One call to save_purchase_invoice, which applies the header, deletes the lines no
 * longer present, updates the kept ones, inserts the new ones and recomputes the total
 * in a single transaction (MAIN-97). It used to be five separate calls, so a stock
 * check failing on a later line left the earlier changes saved. The function writes
 * the header first, so a workshop change still moves the stock before any line
 * changes (MAIN-72). The function takes supplier_name from the chosen supplier; an
 * invoice recorded before suppliers came from the list has no supplier_id and keeps
 * its typed name when none is chosen (MAIN-128).
 *
 * `finance` carries the invoice details for an invoice that went to finance (MAIN-129);
 * an invoice recorded before then has none and saves without them. `resubmit` ({ note })
 * resubmits a rejected invoice in the same save (MAIN-120); it travels inside p_invoice.
 */
export function useUpdatePurchaseInvoice() {
    const queryClient = useQueryClient()

    return useMutation({
        mutationFn: async ({ invoiceId, invoiceData, lineItems, finance, resubmit = null }) => {
            const { error } = await supabase.rpc('save_purchase_invoice', {
                p_invoice_id: invoiceId,
                p_invoice: {
                    invoice_number: invoiceData.invoice_number,
                    supplier_id: invoiceData.supplier_id || null,
                    invoice_date: invoiceData.invoice_date,
                    notes: invoiceData.notes || null,
                    invoice_file_url: invoiceData.invoice_file_url || null,
                    location_id: invoiceData.location_id,
                    billed_to: invoiceData.billed_to || null,
                    ...toFinanceDetails(finance),
                    ...(resubmit ? { resubmit: true, resubmit_note: resubmit.note || null } : {}),
                },
                p_items: lineItems.map(toInvoiceItem),
            })
            if (error) throw error
        },
        onSuccess: (_data, { invoiceId }) => {
            queryClient.invalidateQueries({ queryKey: ['parts'] })
            // A workshop or Billed to change moves stock between locations or companies,
            // so the per-workshop views are stale too, not just the global quantity.
            queryClient.invalidateQueries({ queryKey: ['part_stock'] })
            queryClient.invalidateQueries({ queryKey: ['purchase_invoices'] })
            queryClient.invalidateQueries({ queryKey: ['purchase_invoice_items', invoiceId] })
            invalidateFinance(queryClient)
        },
    })
}

/**
 * Record a purchase: the invoice and all its line items in one call to
 * save_purchase_invoice, so a failing line leaves no empty invoice behind (MAIN-97).
 * The DB trigger on purchase_invoice_items restocks parts; created_by and
 * total_amount are set by the function. `finance` carries the invoice details, and the
 * invoice goes to finance in the same call — as New (invoice pending) when it has no
 * file yet (MAIN-129).
 */
export function useRecordPurchase() {
    const queryClient = useQueryClient()

    return useMutation({
        mutationFn: async ({ invoice, lineItems, finance }) => {
            const { data: id, error } = await supabase.rpc('save_purchase_invoice', {
                p_invoice_id: null,
                p_invoice: {
                    invoice_number: invoice.invoice_number,
                    supplier_id: invoice.supplier_id,
                    invoice_date: invoice.invoice_date,
                    notes: invoice.notes || null,
                    invoice_file_url: invoice.invoice_file_url || null,
                    location_id: invoice.location_id,
                    billed_to: invoice.billed_to || null,
                    ...toFinanceDetails(finance),
                },
                p_items: lineItems.map(toInvoiceItem),
            })
            if (error) throw error
            return { id }
        },
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ['parts'] })
            // The new stock lands at one workshop, so the per-workshop views are stale too.
            queryClient.invalidateQueries({ queryKey: ['part_stock'] })
            queryClient.invalidateQueries({ queryKey: ['purchase_invoices'] })
            invalidateFinance(queryClient)
        },
    })
}

/**
 * Update an existing part's name, part_number, and unit.
 */
export function useUpdatePart() {
    const queryClient = useQueryClient()

    return useMutation({
        mutationFn: async ({ id, name, part_number, unit }) => {
            const { data, error } = await supabase
                .from('parts')
                .update({ name, part_number, unit })
                .eq('id', id)
                .select()
                .single()
            if (error) throw error
            return data
        },
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ['parts'] })
        },
    })
}

/**
 * Sets or clears a part's "exclude from scrap by default" flag.
 *
 * The reason travels with the flag because the DB constraint requires them to
 * agree — set together, cleared together. Invalidates both parts lists, since
 * the Parts Catalog renders either one depending on the workshop drill-down.
 */
export function useSetPartScrapDefault() {
    const queryClient = useQueryClient()

    return useMutation({
        mutationFn: async ({ id, excludeByDefault, reason }) => {
            const { data, error } = await supabase
                .from('parts')
                .update({
                    default_exclude_from_scrap: excludeByDefault,
                    default_exclusion_reason:   excludeByDefault ? reason : null,
                })
                .eq('id', id)
                .select()
                .single()
            if (error) throw error
            return data
        },
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ['parts'] })
            queryClient.invalidateQueries({ queryKey: ['part_stock'] })
        },
    })
}

/**
 * Full maintenance history for a specific vehicle number.
 */
export function useVehicleHistory(vehicleNumber) {
    return useQuery({
        queryKey: ['vehicle_history', vehicleNumber],
        enabled: !!vehicleNumber,
        queryFn: async () => {
            const { data, error } = await supabase
                .from('job_cards')
                .select(`
                    id,
                    job_card_number,
                    vehicle_number,
                    status,
                    type,
                    created_at,
                    completed_at,
                    issues(id, description, status, labour_hours, issue_labour(id, hours, technician:technician_id(id, name, employee_id)))
                `)
                .eq('vehicle_number', vehicleNumber)
                .order('created_at', { ascending: false })
            if (error) throw error
            return data || []
        },
    })
}

/**
 * Parts used on a specific job card (lazy-loaded when expanding a row).
 * Queries via issues to stay within existing RLS policies.
 */
export function useJobCardParts(jobCardId) {
    return useQuery({
        queryKey: ['job_card_parts', jobCardId],
        enabled: !!jobCardId,
        queryFn: async () => {
            // First get issue IDs for this job card
            const { data: issues, error: issueErr } = await supabase
                .from('issues')
                .select('id')
                .eq('job_card_id', jobCardId)
            if (issueErr) throw issueErr

            const issueIds = (issues || []).map(i => i.id)
            if (issueIds.length === 0) return []

            const { data, error } = await supabase
                .from('issue_parts')
                .select('id, quantity_used, part:parts(part_code, name, unit)')
                .in('issue_id', issueIds)
            if (error) throw error
            return data || []
        },
    })
}

/**
 * A mechanic's profile by the employee ID in their address (MAIN-143) — matched on
 * users.employee_key, so /mechanics/NVS-1234 finds "NVS 1234". null when nobody has it.
 */
export function useMechanicProfile(employeeId) {
    return useQuery({
        queryKey: ['mechanic_profile', employeeKey(employeeId)],
        enabled: !!employeeId,
        queryFn: async () => {
            const { data, error } = await supabase
                .from('users')
                .select('id, name, role, site, employee_id, created_at')
                .eq('employee_key', employeeKey(employeeId))
                .maybeSingle()
            if (error) throw error
            return data
        },
    })
}

/**
 * The job cards a technician recorded labour on (MAIN-116), newest first. Each card's
 * `issues` holds only the work items they worked on, with `labour_hours` set to *their*
 * hours on that item rather than the item's total.
 */
export function useMechanicActivity(mechanicId) {
    return useQuery({
        queryKey: ['mechanic_activity', mechanicId],
        enabled: !!mechanicId,
        queryFn: async () => {
            const rows = await fetchAllRows(() => supabase
                .from('issue_labour')
                .select(`
                    id,
                    hours,
                    issue:issue_id(
                        id, description, status, completed_on,
                        job_card:job_card_id(id, job_card_number, vehicle_number, status, type, created_at, completed_at)
                    )
                `)
                .eq('technician_id', mechanicId)
                .order('id'))

            const cards = new Map()
            for (const row of rows) {
                const jc = row.issue?.job_card
                if (!jc) continue
                if (!cards.has(jc.id)) cards.set(jc.id, { ...jc, issues: [] })
                cards.get(jc.id).issues.push({
                    id: row.issue.id,
                    description: row.issue.description,
                    status: row.issue.status,
                    completed_on: row.issue.completed_on,
                    labour_hours: row.hours,
                })
            }
            return [...cards.values()].sort((a, b) => toDate(b.created_at) - toDate(a.created_at))
        },
    })
}

/**
 * Create a new part (used when a purchase or work item names a part that isn't in the catalog).
 */
export function useCreatePart() {
    const queryClient = useQueryClient()

    return useMutation({
        mutationFn: async (partData) => {
            const { data, error } = await supabase
                .from('parts')
                .insert([partData])
                .select()
                .single()
            if (error) throw error
            return data
        },
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ['parts'] })
        },
    })
}

// ─── Part Units ───────────────────────────────────────────────────────────────

export function usePartUnits() {
    return useQuery({
        queryKey: ['part_units'],
        queryFn: async () => {
            const { data, error } = await supabase
                .from('part_units')
                .select('id, name, counted_whole')
                .order('sort_order')
            if (error) throw error
            return data || []
        },
    })
}

export function useAddPartUnit() {
    const queryClient = useQueryClient()
    return useMutation({
        // MAIN-234: whether the new unit is counted in whole numbers is decided when it is added.
        mutationFn: async ({ name, countedWhole = false }) => {
            const { data, error } = await supabase
                .from('part_units')
                .insert([{ name: name.trim(), counted_whole: countedWhole }])
                .select()
                .single()
            if (error) throw error
            return data
        },
        onSuccess: () => queryClient.invalidateQueries({ queryKey: ['part_units'] }),
    })
}

/** MAIN-234: ticks or unticks a unit's "Counted in whole numbers". */
export function useSetPartUnitCountedWhole() {
    const queryClient = useQueryClient()
    return useMutation({
        mutationFn: async ({ id, countedWhole }) => {
            const { error } = await supabase
                .from('part_units')
                .update({ counted_whole: countedWhole })
                .eq('id', id)
            if (error) throw error
        },
        onSuccess: () => queryClient.invalidateQueries({ queryKey: ['part_units'] }),
    })
}

export function useDeletePartUnit() {
    const queryClient = useQueryClient()
    return useMutation({
        mutationFn: async (id) => {
            const { error } = await supabase
                .from('part_units')
                .delete()
                .eq('id', id)
            if (error) throw error
        },
        onSuccess: () => queryClient.invalidateQueries({ queryKey: ['part_units'] }),
    })
}

// ─── Per-location stock ───────────────────────────────────────────────────────

/**
 * Parts with their stock at one workshop location, in total (`quantity_here`) and per
 * company (`by_company`, MAIN-157).
 *
 * Deliberately a left join: every part is returned, with 0 where it has no stock at
 * this location. If we filtered to parts that have a part_stock row, a newly created
 * part would silently vanish from the list until its first purchase, which reads as
 * a bug rather than as "none here yet".
 */
export function usePartStock(locationId) {
    return useQuery({
        queryKey: ['part_stock', locationId],
        placeholderData: keepPreviousData,
        enabled: !!locationId,
        queryFn: async () => {
            // In batches past the API's 1,000-row cap (MAIN-188, MAIN-173).
            const data = await fetchAllRows(() => supabase
                .from('parts')
                .select('id, part_code, name, part_number, unit, quantity_in_stock, default_exclude_from_scrap, default_exclusion_reason, part_stock(location_id, company, quantity)')
                .eq('part_stock.location_id', locationId)
                .order('name')
                .order('id'))

            return data.map(part => {
                const by_company = stockByCompany(part.part_stock)
                return {
                    ...part,
                    by_company,
                    quantity_here: Object.values(by_company).reduce((a, b) => a + b, 0),
                    quantity_total: Number(part.quantity_in_stock ?? 0),
                }
            })
        },
    })
}

/**
 * Headline numbers per location for the inventory landing cards. A part held by both
 * companies at a workshop counts once there. Read through parts (one row each) so the
 * per-company stock rows never meet the API's 1,000-row cap.
 */
export function useLocationStockSummary() {
    return useQuery({
        queryKey: ['part_stock', 'summary'],
        queryFn: async () => {
            const { data, error } = await supabase
                .from('parts')
                .select('id, part_stock(location_id, quantity)')
            if (error) throw error

            const acc = {}
            for (const part of data || []) {
                const here = {}
                for (const row of part.part_stock || []) {
                    here[row.location_id] = (here[row.location_id] || 0) + Number(row.quantity ?? 0)
                }
                for (const [locationId, qty] of Object.entries(here)) {
                    const bucket = acc[locationId] || (acc[locationId] = { stocked: 0, low: 0, units: 0 })
                    if (qty > 0) {
                        bucket.stocked += 1
                        bucket.units += qty
                        if (qty <= 5) bucket.low += 1
                    }
                }
            }
            return acc
        },
    })
}

/**
 * Move parts between workshops. All lines move together — if the source is short of
 * any one part the whole transfer is rejected and nothing moves.
 *
 * @param {object} args
 * @param {string} args.fromLocationId
 * @param {string} args.toLocationId
 * @param {string} args.company  whose stock moves — it arrives under the same company (MAIN-157)
 * @param {Array<{part_id: string, quantity: number}>} args.items
 * @param {string} [args.notes]
 */
export function useTransferStock() {
    const queryClient = useQueryClient()
    return useMutation({
        mutationFn: async ({ fromLocationId, toLocationId, company, items, notes }) => {
            const { data, error } = await supabase.rpc('transfer_stock', {
                p_from: fromLocationId,
                p_to: toLocationId,
                p_items: items.map(i => ({ part_id: i.part_id, quantity: Number(i.quantity), company })),
                p_notes: notes || null,
            })
            if (error) throw error
            return data
        },
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ['part_stock'] })
            queryClient.invalidateQueries({ queryKey: ['parts'] })
            queryClient.invalidateQueries({ queryKey: ['stock_transfers'] })
        },
    })
}

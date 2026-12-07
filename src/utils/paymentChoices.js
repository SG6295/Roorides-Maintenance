import { toPaise, paiseToInput } from './settlement'

/**
 * Record payment / Record repayment (MAIN-178): which invoices a payment covers and which
 * unadjusted advances it uses. Everything is in whole paise so the sums are exact; the
 * database (record_supplier_payment / record_advance_repayment) makes the binding checks
 * in numeric and mirrors these rules:
 *
 *  - an invoice's amount is above 0 and at most what is still due on it;
 *  - an advance's amount is above 0 and at most what is left of it;
 *  - Paid value = invoices − TDS − advances used, worked out, never typed — so a payment
 *    can't overpay; it can't go below 0 either;
 *  - Is advance: no invoices, the amount typed freely;
 *  - Paid value ₹0 (advances cover the invoices): no method, bank or UTR.
 *
 * `choices` is get_supplier_payment_choices / get_advance_repayment_choices:
 * { invoices: [{ invoice_id, still_due, … }], advances: [{ id, left, … }] }.
 *
 * MAIN-209: a reconciliation entry is in these lists too (`kind: 'adjustment'`, `as_of`) —
 * one that raised what the company owes among `invoices` (its id as `invoice_id`), one
 * that lowered it among `advances`. It is ticked, capped and sent exactly like the rest;
 * the database tells them apart by the id.
 * `form`: { isAdvance, sel: { [invoice_id]: text }, adv: { [id]: text }, amount, tds,
 * method, bank, utr }.
 */

export const rupees = paise =>
    `₹${(paise / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

/** A reconciliation entry among the choices, rather than an invoice or an advance paid ahead (MAIN-209). */
export const isReconciliation = row => row?.kind === 'adjustment'

export function emptyPaymentForm(today) {
    return { isAdvance: false, sel: {}, adv: {}, amount: '', tds: '', paidOn: today, method: 'NEFT', bank: '', utr: '' }
}

function rowAmount(text, cap, capMessage, untickWhat) {
    const amount = toPaise(text)
    if (isNaN(amount)) return { amount, error: 'Enter an amount with at most two decimals' }
    if (amount <= 0) return { amount, error: `Enter an amount, or untick this ${untickWhat}` }
    if (amount > cap) return { amount, error: capMessage }
    return { amount, error: null }
}

/**
 * Everything the popup shows and checks. `withTds`: the supplier side. Returns the rows
 * with their amounts and errors, the totals, Paid value, and `errors` — field → message —
 * which is empty when the payment can be saved.
 */
export function computePayment(choices, form, { withTds = false } = {}) {
    const tds = withTds ? toPaise(form.tds) : 0
    const tdsOk = !isNaN(tds)

    const invoiceRows = (choices?.invoices ?? []).map(inv => {
        const due = toPaise(inv.still_due)
        const on = !form.isAdvance && form.sel[inv.invoice_id] !== undefined
        const r = on
            ? rowAmount(form.sel[inv.invoice_id], due, `Only ${rupees(due)} is due — the rest would be an overpayment. To pay more than is billed, record it separately with Is advance.`, isReconciliation(inv) ? 'reconciliation entry' : 'invoice')
            : { amount: 0, error: null }
        return { ...inv, due, on, text: form.sel[inv.invoice_id] ?? '', ...r }
    })
    const advanceRows = (choices?.advances ?? []).map(a => {
        const left = toPaise(a.left)
        const on = !form.isAdvance && form.adv[a.id] !== undefined
        const r = on
            ? rowAmount(form.adv[a.id], left, `Only ${rupees(left)} of this is left`, isReconciliation(a) ? 'reconciliation entry' : 'advance')
            : { amount: 0, error: null }
        // `total`: the advance as paid; `amount` below is what this payment uses of it.
        return { ...a, total: toPaise(a.amount), left, on, text: form.adv[a.id] ?? '', ...r }
    })

    const valid = r => r.on && !r.error
    const invoiceTotal = invoiceRows.filter(valid).reduce((s, r) => s + r.amount, 0)
    const advanceTotal = advanceRows.filter(valid).reduce((s, r) => s + r.amount, 0)
    const anyTicked = invoiceRows.some(r => r.on)
    const rowError = invoiceRows.some(r => r.on && r.error) || advanceRows.some(r => r.on && r.error)

    const errors = {}
    if (!tdsOk) errors.tds = 'Enter an amount with at most two decimals'

    let paid
    if (form.isAdvance) {
        paid = toPaise(form.amount)
        if (isNaN(paid)) errors.amount = 'Enter an amount with at most two decimals'
        else if (paid + (tdsOk ? tds : 0) <= 0) errors.amount = withTds ? 'Enter a paid value or TDS' : 'Enter the amount'
    } else {
        paid = invoiceTotal - (tdsOk ? tds : 0) - advanceTotal
        if (rowError) errors.rows = 'Correct the amounts marked in red'
        else if (!anyTicked) {
            errors.general = withTds
                ? 'Tick the invoices this payment covers, or tick Is advance to pay ahead of the bill.'
                : 'Tick the advances this repayment covers, or tick Is advance to give money ahead of time.'
        } else if (paid < 0) {
            errors.general = `${withTds ? 'TDS and the advances used' : 'The money already given'} come to ${rupees(-paid)} more than the ${withTds ? 'invoices' : 'advances'} ticked. Use less of the advance.`
        }
    }

    // Nothing paid out: an "Advance adjusted" entry needs no method, bank or UTR.
    const adjustmentOnly = !form.isAdvance && anyTicked && !rowError && tdsOk && paid === 0
    // Money leaving the bank needs a method; TDS alone does not (the database's rule).
    const needsMethod = !adjustmentOnly && paid > 0
    if (needsMethod && !form.method) errors.method = 'Required'
    if (needsMethod && form.method !== 'Cash' && !form.bank) errors.bank = 'Required'
    if (needsMethod && form.method !== 'Cash' && !String(form.utr ?? '').trim()) errors.utr = 'Required'

    return {
        invoiceRows, advanceRows, tds: tdsOk ? tds : 0, invoiceTotal, advanceTotal, paid,
        anyTicked, adjustmentOnly, needsMethod, errors,
    }
}

/**
 * The amount an advance fills in when ticked: what the ticked invoices still need after
 * TDS and the other advances, capped at what is left of it; all of it when nothing is
 * needed yet.
 */
export function advanceDefault(result, advanceId) {
    const row = result.advanceRows.find(r => r.id === advanceId)
    if (!row) return 0
    const others = result.advanceRows.filter(r => r.id !== advanceId && r.on && !r.error).reduce((s, r) => s + r.amount, 0)
    const needed = result.invoiceTotal - result.tds - others
    return needed > 0 ? Math.min(row.left, needed) : row.left
}

/** The amount an invoice fills in when ticked: all that is still due on it. */
export const invoiceDefault = row => paiseToInput(row.due)

/**
 * What the record function takes inside p_payment, amounts as two-decimal strings.
 * The caller adds the side's own amount keys (amount_paid + tds_amount, or amount).
 */
export function paymentPayload(result, form) {
    const needs = result.needsMethod
    return {
        is_advance: !!form.isAdvance,
        paid: paiseToInput(Math.max(result.paid, 0)),
        tds: paiseToInput(result.tds),
        paid_on: form.paidOn,
        payment_method: needs ? form.method : null,
        bank: needs && form.method !== 'Cash' ? form.bank : null,
        utr: needs && form.method !== 'Cash' ? String(form.utr).trim() : null,
        invoices: form.isAdvance ? [] : result.invoiceRows.filter(r => r.on).map(r => ({ invoice_id: r.invoice_id, amount: paiseToInput(r.amount) })),
        advances_used: form.isAdvance ? [] : result.advanceRows.filter(r => r.on).map(r => ({ id: r.id, amount: paiseToInput(r.amount) })),
    }
}

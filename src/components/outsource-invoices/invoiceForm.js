import {
    breakdownToGstRows,
    gstBreakdownProblem,
    gstRowsToBreakdown,
    isGstBreakdownEmpty,
} from '../../utils/gstBreakdown'
import {
    applyAgreed,
    filledLines,
    invoiceTotals,
    lineErrors,
    linesToSaved,
    roundOffProblem,
    savedToLines,
} from '../../utils/invoiceLines'
import { paiseToInput } from '../../utils/settlement'
import { advanceTdsProblem, tdsOnLabour } from '../../utils/tds'

/**
 * The outsource invoice form's values and rules — shared by the job card (one vehicle)
 * and the multi-vehicle invoice page (MAIN-99), so the two cannot drift apart. The form
 * holds the values as typed, in the camelCase shape below.
 */
export const EMPTY_INVOICE_FORM = {
    dateOfActivity: '',
    invoiceNo: '',
    paidBy: '',
    invoiceValue: '',
    approvedAmount: '',
    advanceAmount: '',
    maintenancePaymentStatus: '',
    // The GST breakdown (MAIN-166) — only job card and multi-vehicle invoices use it
    // (`{ gst: true }` below); purchases keep their GST on their lines.
    gstRows: [],
    // A job card or multi-vehicle invoice's lines (MAIN-214, MAIN-234; `{ lines: true }`
    // below): the bill line by line, its Round off, and which of Round off / Bill as printed
    // (`billAmount`) the exec typed. Approved Amount follows the bill until it is typed
    // (`approvedEntered`); the Invoice Value is the Approved Amount.
    lines: [],
    roundOff: '',
    billAmount: '',
    roundEntered: 'round',
    approvedEntered: true,
    // The discount agreed with the vendor, when it was typed rather than the Approved Amount.
    agreedAmount: '',
    agreedEntered: false,
}

/** A job card's empty invoice form: Approved Amount starts by following the bill. */
export const EMPTY_JOB_CARD_INVOICE_FORM = { ...EMPTY_INVOICE_FORM, approvedEntered: false }

/**
 * A new multi-vehicle invoice's form (MAIN-232): Approved Amount follows the bill, the
 * Advance starts at ₹0.00 and maintenance's status at Approved, as on every invoice so far;
 * Paid By and the date stay blank.
 */
export const EMPTY_MVI_INVOICE_FORM = { ...EMPTY_JOB_CARD_INVOICE_FORM, advanceAmount: '0.00', maintenancePaymentStatus: 'Approved' }

/** An outsource_invoices row as form values. */
export function invoiceFormFromRow(row) {
    const hasLines = Array.isArray(row.invoice_lines)
    // Bill as printed: saved since MAIN-234; before that the lines + Round off were the
    // Invoice Value.
    const bill = row.bill_amount != null ? Number(row.bill_amount) : (row.invoice_value != null ? Number(row.invoice_value) : null)
    return {
        dateOfActivity: row.date_of_activity || '',
        invoiceNo: row.invoice_no || '',
        paidBy: row.paid_by || '',
        invoiceValue: row.invoice_value != null ? String(row.invoice_value) : '',
        approvedAmount: row.approved_amount != null ? String(row.approved_amount) : '',
        advanceAmount: row.advance_amount != null ? String(row.advance_amount) : '',
        maintenancePaymentStatus: row.maintenance_payment_status || '',
        gstRows: breakdownToGstRows(row.gst_breakdown),
        lines: savedToLines(row.invoice_lines),
        roundOff: Number(row.round_off) ? Number(row.round_off).toFixed(2) : '',
        billAmount: bill != null ? bill.toFixed(2) : '',
        // An invoice saved before MAIN-214 has an Invoice Value and no lines: it keeps the
        // value as typed, as the bill, so the lines entered now are checked against it.
        roundEntered: !hasLines && row.invoice_value != null ? 'value' : 'round',
        approvedEntered: row.approved_amount != null && bill != null && Number(row.approved_amount) !== bill,
        agreedAmount: '',
        agreedEntered: false,
    }
}

/**
 * A bill-line invoice's form with its worked-out boxes filled in: Round off or Bill as
 * printed from the lines, Approved Amount where it still follows the bill, and the Invoice
 * Value, which is the Approved Amount (MAIN-234).
 */
export function resolveInvoiceForm(f) {
    const t = invoiceTotals(f)
    const text = paise => (Number.isNaN(paise) ? '' : paiseToInput(paise))
    const any = filledLines(f.lines).length > 0 || f.roundEntered === 'value'
    const approvedAmount = f.approvedEntered && !f.agreedEntered ? f.approvedAmount : (any ? text(t.approved) : '')
    return {
        ...f,
        roundOff: f.roundEntered === 'value' ? text(t.roundOff) : f.roundOff,
        billAmount: f.roundEntered === 'value' ? f.billAmount : (filledLines(f.lines).length ? text(t.bill) : ''),
        approvedAmount,
        invoiceValue: approvedAmount,
    }
}

/** The agreed discount in paise (Bill as printed − Approved Amount), or NaN. */
export function agreedDiscountPaise(f) {
    return invoiceTotals(f).agreed
}

/**
 * Form values as outsource_invoices columns. Call only once validateInvoiceForm passes.
 * `gst` adds the GST breakdown, for a job card or multi-vehicle invoice.
 */
export function invoiceFormToRow(f, { gst = false, lines = false, vehicles = false } = {}) {
    if (lines) f = resolveInvoiceForm(f)
    const t = lines ? invoiceTotals(f) : null
    return {
        ...(gst && !lines ? { gst_breakdown: gstRowsToBreakdown(f.gstRows) } : {}),
        // A bill-line invoice's GST is worked out from its lines by the database (MAIN-214),
        // after the agreed discount (MAIN-234).
        ...(lines ? {
            invoice_lines: linesToSaved(applyAgreed(f).lines, { vehicles }),
            round_off: t.roundOff / 100,
            bill_amount: t.bill / 100,
        } : {}),
        date_of_activity: f.dateOfActivity,
        invoice_no: f.invoiceNo.trim(),
        paid_by: f.paidBy,
        invoice_value: parseFloat(f.invoiceValue),
        approved_amount: parseFloat(f.approvedAmount),
        advance_amount: parseFloat(f.advanceAmount),
        maintenance_payment_status: f.maintenancePaymentStatus,
    }
}

/** True when nothing has been typed — a job card's invoice is optional until started. */
export function isInvoiceFormEmpty(f) {
    // eslint-disable-next-line no-unused-vars
    const { gstRows, lines, roundOff, roundEntered, approvedEntered, billAmount, agreedAmount, agreedEntered, ...fields } = f
    return isGstBreakdownEmpty(gstRows) && filledLines(lines).length === 0 && String(roundOff ?? '').trim() === ''
        && Object.values(fields).every(v => String(v).trim() === '')
}

/**
 * `gst` checks the GST breakdown too, for a multi-vehicle invoice; `lines` checks a job
 * card invoice's lines and Round off instead (MAIN-214) — `errors.lines` is then one
 * object per filled line, in order, and `errors.linesMessage` says when there are none.
 * `issueCount` is the job card's number of work items (a Part line must name one when
 * there are several, MAIN-216).
 * `tds` ({ pan, rates }: the supplier's PAN and the TDS rates) checks a job card invoice's Advance
 * leaves room for the TDS on its labour (MAIN-222); the message is `errors.advanceTds` as well as
 * `errors.advanceAmount`, so it can be shown in full under the totals.
 */
export function validateInvoiceForm(f, today, { gst = false, lines = false, issueCount = 0, tds = null, vehicles = false, lineProblems = null } = {}) {
    const errors = {}
    let billPaise = NaN
    if (lines) {
        const filled = filledLines(f.lines)
        if (filled.length === 0) errors.linesMessage = 'Add at least one invoice line.'
        // `lineProblems(line)` adds a multi-vehicle invoice's own checks (MAIN-234).
        const perLine = filled.map(l => ({ ...lineErrors(l, { issueCount, vehicles }), ...(lineProblems?.(l) ?? {}) }))
        if (perLine.some(e => Object.keys(e).length > 0)) errors.lines = perLine
        const round = roundOffProblem(f)
        if (round && filled.length > 0) errors.roundOff = round
        billPaise = invoiceTotals(f).bill
        f = resolveInvoiceForm(f)
    }
    if (!f.dateOfActivity) errors.dateOfActivity = 'Required'
    else if (f.dateOfActivity > today) errors.dateOfActivity = 'Cannot be in the future'
    if (!f.invoiceNo.trim()) errors.invoiceNo = 'Required'
    else if (f.invoiceNo.trim().length > 50) errors.invoiceNo = 'Max 50 characters'
    if (!f.paidBy) errors.paidBy = 'Required'
    const iv = parseFloat(f.invoiceValue)
    const aa = parseFloat(f.approvedAmount)
    if (lines) {
        // MAIN-234: the Invoice Value is the Approved Amount, more than ₹0 and never above
        // the bill — the database's words (invoice_bill_problem).
        if (f.approvedAmount === '' || isNaN(aa)) errors.approvedAmount = 'Required'
        else if (aa <= 0) errors.approvedAmount = APPROVED_ZERO
        else if (Number.isFinite(billPaise) && Math.round(aa * 100) > billPaise) errors.approvedAmount = approvedAboveBill(billPaise)
        else if (filledLines(f.lines).length > 0 && !applyAgreed(f).ok && !errors.lines) errors.approvedAmount = AGREED_TOO_LARGE
    } else {
        if (f.invoiceValue === '' || isNaN(iv) || iv <= 0) errors.invoiceValue = 'Must be > 0'
        if (f.approvedAmount === '' || isNaN(aa) || aa < 0) errors.approvedAmount = 'Must be ≥ 0'
        else if (!isNaN(iv) && aa > iv) errors.approvedAmount = 'Must be ≤ invoice value'
    }
    const adv = parseFloat(f.advanceAmount)
    if (f.advanceAmount === '' || isNaN(adv) || adv < 0) errors.advanceAmount = 'Must be ≥ 0'
    else if (!isNaN(aa) && adv > aa) errors.advanceAmount = 'Must be ≤ approved amount'
    else if (lines && tds?.rates) {
        const problem = advanceTdsProblem({ approved: f.approvedAmount, advance: f.advanceAmount, tds: tdsOnLabour({ lines: applyAgreed(f).lines, pan: tds.pan, rates: tds.rates }) })
        if (problem) errors.advanceAmount = errors.advanceTds = problem
    }
    if (!f.maintenancePaymentStatus) errors.maintenancePaymentStatus = 'Required'
    if (gst && !lines) {
        const problem = gstBreakdownProblem(f.gstRows, f.invoiceValue)
        if (problem) errors.gstBreakdown = problem
    }
    return errors
}

const rupeesText = paise => `₹${(paise / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

/** MAIN-234: the Approved Amount's refusals, worded as invoice_bill_problem words them. */
export const APPROVED_ZERO = 'Approved Amount must be more than ₹0. If nothing is payable, set the payment status reported by maintenance to Reject.'
export const approvedAboveBill = billPaise => `Approved Amount can't be more than the bill (${rupeesText(billPaise)}).`
export const AGREED_TOO_LARGE = 'The agreed discount would take a line to ₹0 or less. Check the Approved Amount.'

const HEADER_BOXES = [
    ['dateOfActivity', 'Date of Activity'],
    ['invoiceNo', 'Invoice No'],
    ['paidBy', 'Paid By'],
    ['maintenancePaymentStatus', 'Payment status reported by maintenance'],
]
const LINE_BOXES = {
    type: 'Type', description: 'Particulars', issueId: 'Work item', vehicles: 'Vehicles', hsn: 'HSN / SAC', quantity: 'Qty',
    rate: 'Rate before GST', discount: 'Discount', gstRate: 'GST', total: 'Line total',
}

/**
 * What a job card invoice still needs, in plain words and in the order of the form, from
 * validateInvoiceForm's `{ lines: true }` errors (MAIN-214) — shown under the job card's
 * Complete button, which stays off while the invoice is half filled. A box that is only
 * empty is named; one filled in wrongly says why.
 */
export function invoiceMissingList(errors) {
    const say = (label, msg) => (['Required', 'Required on a Part line', 'Must be > 0', 'Must be ≥ 0'].includes(msg) ? label : `${label} (${msg})`)
    // A sentence of its own (MAIN-234) is shown as it is.
    const sayFull = (label, msg) => (/[.]$/.test(msg) ? msg : say(label, msg))
    const out = HEADER_BOXES.filter(([f]) => errors[f]).map(([f, label]) => say(label, errors[f]))
    if (errors.linesMessage) out.push('At least one invoice line')
    ;(errors.lines ?? []).forEach((e, i) => {
        const boxes = Object.entries(e).map(([box, msg]) => sayFull(LINE_BOXES[box] ?? box, msg === 'Choose the part' ? 'Required' : msg))
        if (boxes.length) out.push(`Line ${i + 1}: ${boxes.join(', ')}`)
    })
    if (errors.roundOff) out.push(`Round off (${errors.roundOff})`)
    else if (errors.invoiceValue && !errors.linesMessage && !errors.lines) out.push(say('Invoice Value', errors.invoiceValue))
    if (errors.approvedAmount && !errors.linesMessage && !errors.lines) out.push(sayFull('Approved Amount', errors.approvedAmount))
    if (errors.advanceTds) out.push(errors.advanceTds)
    else if (errors.advanceAmount) out.push(say('Advance Amount', errors.advanceAmount))
    return out
}

import { formatDate } from '../../utils/datetime'
import CustomSelect from '../shared/CustomSelect'
import { PAID_BY_OPTIONS, MAINTENANCE_PAYMENT_STATUSES } from '../../constants/outsourceInvoices'
import GstBreakdownFields, { GstBreakdownReadOnly } from './GstBreakdownFields'
import { ACTIVITY_TIME_HINT, NOT_RECORDED, timeFromRow } from '../../utils/activityTime'

/**
 * The outsource invoice's details, editable and read-only — shared by the job card and
 * the multi-vehicle invoice page (MAIN-99). The form's values and rules are in
 * invoiceForm.js.
 */

const rupees = v => `₹${Number(v).toLocaleString('en-IN', { minimumFractionDigits: 2 })}`

/**
 * The saved invoice, read-only — after closure, or for anyone who may not edit it. `gst`
 * shows its GST breakdown (job card and multi-vehicle invoices, MAIN-166); `children`
 * render below it. `activityTime` (a multi-vehicle invoice's Time of Activity, MAIN-226)
 * adds that field — 'Not recorded' on an invoice saved before it existed.
 */
export function InvoiceDetailsReadOnly({ invoice, gst = false, activityTime, children }) {
    return (
        <div className="space-y-3 text-sm">
        <div className="grid grid-cols-2 gap-x-6 gap-y-3">
            {[
                ['Date of Activity', invoice?.date_of_activity
                    ? formatDate(invoice.date_of_activity)
                    : '—'],
                ...(activityTime === undefined ? [] : [
                    ['Time of Activity', timeFromRow(activityTime) || NOT_RECORDED],
                ]),
                ['Invoice No', invoice?.invoice_no || '—'],
                ['Paid By', invoice?.paid_by || '—'],
                ['Payment status reported by maintenance', invoice?.maintenance_payment_status || '—'],
                ['Finance status', invoice?.finance_payment_status || '—'],
                ['Invoice Value', invoice?.invoice_value != null
                    ? rupees(invoice.invoice_value)
                    : '—'],
                ['Approved Amount', invoice?.approved_amount != null
                    ? rupees(invoice.approved_amount)
                    : '—'],
                ['Advance Amount', invoice?.advance_amount != null
                    ? rupees(invoice.advance_amount)
                    : '—'],
                ['Payable Amount', (invoice?.approved_amount != null && invoice?.advance_amount != null)
                    ? rupees(invoice.approved_amount - invoice.advance_amount)
                    : '—'],
            ].map(([label, value]) => (
                <div key={label}>
                    <p className="text-xs text-gray-500 mb-0.5">{label}</p>
                    <p className={value === NOT_RECORDED ? 'font-medium text-gray-500 italic' : 'font-medium text-gray-900'}>{value}</p>
                </div>
            ))}
        </div>
            {gst && <GstBreakdownReadOnly breakdown={invoice?.gst_breakdown} />}
            {children}
        </div>
    )
}

/**
 * The editable invoice fields. `errors` comes from validateInvoiceForm and is shown
 * only once `showErrors` is set; `children` render below the fields. `optional` drops the
 * required marks — on a job card the invoice may come later, but once started it is
 * checked in full. `dateLabel` renames the date — a purchase invoice calls it Invoice Date.
 * `gst` adds the GST breakdown, for a job card or multi-vehicle invoice (MAIN-166).
 * `activityTime` ({ value, onChange, error }) adds the Time of Activity beside the date —
 * the multi-vehicle invoice page only (MAIN-226). `dateNote` shows the date without letting
 * it change, with the note under it (a multi-vehicle invoice in the Resubmit invoice window).
 */
export default function InvoiceDetailsFields({ form, setForm, errors, showErrors, todayStr, optional = false, dateLabel = 'Date of Activity', gst = false, activityTime, dateNote, children }) {
    const req = optional ? null : <span className="text-red-500">*</span>
    const payableAmount = (() => {
        const aa = parseFloat(form.approvedAmount)
        const adv = parseFloat(form.advanceAmount)
        return !isNaN(aa) && !isNaN(adv) ? aa - adv : null
    })()

    return (
        <div className="space-y-3">
            <div className="grid grid-cols-2 gap-3">
                <div>
                <div className={activityTime ? 'grid grid-cols-1 sm:grid-cols-2 gap-3' : undefined}>
                <div>
                    <label className="block text-xs font-medium text-gray-600 mb-1">
                        {dateLabel} {dateNote ? null : req}
                    </label>
                    {dateNote ? (
                        <p className="text-sm font-medium text-gray-900 py-2">
                            {form.dateOfActivity ? formatDate(form.dateOfActivity) : '—'}
                        </p>
                    ) : (
                    <input
                        type="date"
                        value={form.dateOfActivity}
                        max={todayStr}
                        onChange={e => setForm(f => ({ ...f, dateOfActivity: e.target.value }))}
                        className={`w-full text-sm border rounded-lg px-3 py-2 focus:outline-none focus:ring-2 focus:ring-blue-500 ${showErrors && errors.dateOfActivity ? 'border-red-400' : 'border-gray-300'}`}
                    />
                    )}
                    {showErrors && errors.dateOfActivity && (
                        <p className="text-xs text-red-600 mt-0.5">{errors.dateOfActivity}</p>
                    )}
                </div>
                {activityTime && (
                    <div>
                        <label htmlFor="activity-time" className="block text-xs font-medium text-gray-600 mb-1">
                            Time of Activity {req}
                        </label>
                        <input
                            id="activity-time"
                            type="time"
                            value={activityTime.value}
                            onChange={e => activityTime.onChange(e.target.value)}
                            className={`w-full text-sm border rounded-lg px-3 py-2 focus:outline-none focus:ring-2 focus:ring-blue-500 ${showErrors && activityTime.error ? 'border-red-400' : 'border-gray-300'}`}
                        />
                        {showErrors && activityTime.error && (
                            <p className="text-xs text-red-600 mt-0.5">{activityTime.error}</p>
                        )}
                    </div>
                )}
                </div>
                {activityTime && <p className="text-xs text-gray-500 mt-1">{ACTIVITY_TIME_HINT}</p>}
                {dateNote}
                </div>
                <div>
                    <label className="block text-xs font-medium text-gray-600 mb-1">
                        Invoice No {req}
                    </label>
                    <input
                        type="text"
                        value={form.invoiceNo}
                        maxLength={50}
                        onChange={e => setForm(f => ({ ...f, invoiceNo: e.target.value }))}
                        placeholder="e.g. INV-2024-001"
                        className={`w-full text-sm border rounded-lg px-3 py-2 focus:outline-none focus:ring-2 focus:ring-blue-500 ${showErrors && errors.invoiceNo ? 'border-red-400' : 'border-gray-300'}`}
                    />
                    {showErrors && errors.invoiceNo && (
                        <p className="text-xs text-red-600 mt-0.5">{errors.invoiceNo}</p>
                    )}
                </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
                <div>
                    <label className="block text-xs font-medium text-gray-600 mb-1">
                        Paid By {req}
                    </label>
                    <CustomSelect
                        value={form.paidBy}
                        onChange={paidBy => setForm(f => ({ ...f, paidBy }))}
                        options={PAID_BY_OPTIONS}
                        placeholder="Select…"
                        error={showErrors && errors.paidBy}
                    />
                    {showErrors && errors.paidBy && (
                        <p className="text-xs text-red-600 mt-0.5">{errors.paidBy}</p>
                    )}
                </div>
                <div>
                    <label className="block text-xs font-medium text-gray-600 mb-1">
                        Payment status reported by maintenance {req}
                    </label>
                    <CustomSelect
                        value={form.maintenancePaymentStatus}
                        onChange={maintenancePaymentStatus => setForm(f => ({ ...f, maintenancePaymentStatus }))}
                        options={MAINTENANCE_PAYMENT_STATUSES}
                        placeholder="Select…"
                        error={showErrors && errors.maintenancePaymentStatus}
                    />
                    {showErrors && errors.maintenancePaymentStatus && (
                        <p className="text-xs text-red-600 mt-0.5">{errors.maintenancePaymentStatus}</p>
                    )}
                </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
                <div>
                    <label className="block text-xs font-medium text-gray-600 mb-1">
                        Invoice Value (₹) {req}
                    </label>
                    <input
                        type="number"
                        min="0.01"
                        step="0.01"
                        value={form.invoiceValue}
                        onChange={e => setForm(f => ({ ...f, invoiceValue: e.target.value }))}
                        placeholder="0.00"
                        className={`w-full text-sm border rounded-lg px-3 py-2 focus:outline-none focus:ring-2 focus:ring-blue-500 ${showErrors && errors.invoiceValue ? 'border-red-400' : 'border-gray-300'}`}
                    />
                    {showErrors && errors.invoiceValue && (
                        <p className="text-xs text-red-600 mt-0.5">{errors.invoiceValue}</p>
                    )}
                </div>
                <div>
                    <label className="block text-xs font-medium text-gray-600 mb-1">
                        Approved Amount (₹) {req}
                    </label>
                    <input
                        type="number"
                        min="0"
                        step="0.01"
                        value={form.approvedAmount}
                        onChange={e => setForm(f => ({ ...f, approvedAmount: e.target.value }))}
                        placeholder="0.00"
                        className={`w-full text-sm border rounded-lg px-3 py-2 focus:outline-none focus:ring-2 focus:ring-blue-500 ${showErrors && errors.approvedAmount ? 'border-red-400' : 'border-gray-300'}`}
                    />
                    {showErrors && errors.approvedAmount && (
                        <p className="text-xs text-red-600 mt-0.5">{errors.approvedAmount}</p>
                    )}
                </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
                <div>
                    <label className="block text-xs font-medium text-gray-600 mb-1">
                        Advance Amount (₹) {req}
                    </label>
                    <input
                        type="number"
                        min="0"
                        step="0.01"
                        value={form.advanceAmount}
                        onChange={e => setForm(f => ({ ...f, advanceAmount: e.target.value }))}
                        placeholder="0.00"
                        className={`w-full text-sm border rounded-lg px-3 py-2 focus:outline-none focus:ring-2 focus:ring-blue-500 ${showErrors && errors.advanceAmount ? 'border-red-400' : 'border-gray-300'}`}
                    />
                    {showErrors && errors.advanceAmount && (
                        <p className="text-xs text-red-600 mt-0.5">{errors.advanceAmount}</p>
                    )}
                </div>
                <div>
                    <label className="block text-xs font-medium text-gray-600 mb-1">
                        Payable Amount (₹)
                    </label>
                    <div className="w-full text-sm border border-gray-200 rounded-lg px-3 py-2 bg-gray-50 font-medium text-gray-900 min-h-[38px]">
                        {payableAmount !== null
                            ? `₹${payableAmount.toLocaleString('en-IN', { minimumFractionDigits: 2 })}`
                            : <span className="text-gray-400 font-normal">Auto-computed</span>
                        }
                    </div>
                </div>
            </div>

            {gst && (
                <GstBreakdownFields
                    rows={form.gstRows ?? []}
                    onChange={gstRows => setForm(f => ({ ...f, gstRows }))}
                    invoiceValue={form.invoiceValue}
                    error={errors.gstBreakdown}
                    showErrors={showErrors}
                    required={!optional}
                />
            )}

            {children}
        </div>
    )
}

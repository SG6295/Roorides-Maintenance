import { useOutsourceInvoiceHistory } from '../../hooks/useOutsourceInvoices'
import { fmtMoney, fmtDate, fmtDateTime } from './format'
import { groupBatchLines } from './historyEntries'
import { workTypeLabel } from '../../constants/batchWorkTypes'
import { companyLabel } from '../../constants/vehicleCompanies'
import { breakdownLines } from '../../utils/gstBreakdown'
import { describeSavedLines } from '../../utils/invoiceLines'
import { supplierLabel } from '../../utils/codeLabels'
import { timeFromRow } from '../../utils/activityTime'

// A supplier change written since MAIN-196 carries the code; older entries keep the name only.
const historySupplier = (name, number) =>
    name == null ? '—' : number != null ? supplierLabel(name, number) : name

const FIELD_LABELS = {
    invoice_no:                 'Invoice No',
    date_of_activity:           'Date',
    maintenance_payment_status: 'Maintenance status',
    finance_payment_status:     'Finance status',
    finance_remark:             'Finance remark',
    paid_by:                    'Paid By',
    invoice_value:              'Invoice value',
    approved_amount:            'Approved amount',
    advance_amount:             'Advance',
    payby_date:                 'Pay-by date',
    submitted_on:               'Submitted to finance',
    gst_breakdown:              'GST breakdown',
    // A job card invoice's lines and Round off (MAIN-214).
    invoice_lines:              'Invoice lines',
    round_off:                  'Round off',
    bill_amount:                'Bill as printed',
    // Finance's switch (MAIN-222).
    tds_applicable:             'TDS applicable',
    // A multi-vehicle invoice's Time of Activity (MAIN-226).
    activity_time:              'Time of Activity',
}

const MONEY_FIELDS = ['invoice_value', 'approved_amount', 'advance_amount', 'bill_amount']

function fmtValue(field, value) {
    if (value == null || value === '') return '—'
    if (field === 'tds_applicable') return value ? 'Yes' : 'No'
    if (field === 'activity_time') return timeFromRow(value)
    if (field === 'gst_breakdown') return breakdownLines(value).join('; ') || '—'
    if (field === 'invoice_lines') return describeSavedLines(value)
    if (field === 'round_off') return `${Number(value) < 0 ? '−' : ''}${fmtMoney(Math.abs(Number(value)).toFixed(2))}`
    if (MONEY_FIELDS.includes(field)) return fmtMoney(value)
    if (field === 'payby_date' || field === 'submitted_on' || field === 'date_of_activity') return fmtDate(value)
    if (field === 'finance_remark') return `"${value}"`
    return value
}

// What one vehicle-line change on a multi-vehicle invoice did (MAIN-99, MAIN-112).
// Lines saved before sites, and then work types, moved onto them carry neither,
// hence the guards.
function lineChange(line) {
    const data = line.new_data ?? line.old_data ?? {}
    const work = d => (d?.work_type ? ` ${workTypeLabel(d)}` : '')
    const at = d => (d?.site ? ` (${d.site})` : '')
    // A vehicle's Amount since MAIN-234 is stored as Amount × 1, so only the Amount is named.
    const priced = d => (d?.rate != null && Number(d.quantity) !== 1 ? ` ${d.quantity} × ${fmtMoney(d.rate)}` : '')
    // MAIN-235: the Category and Severity of the vehicle's work item.
    const graded = d => (d?.issue_category && d?.severity ? ` ${d.issue_category} / ${d.severity}` : '')
    if (line.action === 'INSERT') {
        const linked = line.new_data?.job_card_id ? ', job card linked' : ''
        return `Added ${data.vehicle_number}${at(line.new_data)}${work(line.new_data)}${graded(line.new_data)}${priced(line.new_data)} — ${fmtMoney(line.new_data?.amount)}${linked}`
    }
    if (line.action === 'DELETE') {
        return `Removed ${data.vehicle_number}${at(line.old_data)}${work(line.old_data)} (was ${fmtMoney(line.old_data?.amount)})`
    }

    const which = `${line.new_data?.vehicle_number ?? line.old_data?.vehicle_number}${work(line.new_data)}`
    const changed = line.changed_fields ?? ['amount']
    const was = f => line.old_data?.[f]
    const now = f => line.new_data?.[f]
    const parts = []
    if (changed.includes('vehicle_number')) parts.push(`vehicle ${was('vehicle_number')} → ${now('vehicle_number')}`)
    if (changed.includes('site')) parts.push(`site ${was('site') ?? '—'} → ${now('site') ?? '—'}`)
    if (changed.includes('work_type') || changed.includes('work_type_other')) {
        // MAIN-235: a line saved again on the new page loses its type of work.
        parts.push(now('work_type')
            ? `work ${was('work_type') ? workTypeLabel(line.old_data) : '—'} → ${workTypeLabel(line.new_data)}`
            : `type of work ${workTypeLabel(line.old_data)} no longer recorded`)
    }
    if (changed.includes('rate') && Number(now('quantity')) === 1 && Number(was('quantity')) === 1) {
        parts.push(`${fmtMoney(was('rate'))} → ${fmtMoney(now('rate'))}`)
    } else if (changed.includes('rate')) parts.push(`rate ${fmtMoney(was('rate'))} → ${fmtMoney(now('rate'))}`)
    if (changed.includes('quantity')) parts.push(`qty ${was('quantity') ?? '—'} → ${now('quantity')}`)
    // The amount follows rate × quantity; it is named only when it changed on its own,
    // as it did before lines had a rate.
    if (changed.includes('amount') && !changed.includes('rate') && !changed.includes('quantity')) {
        parts.push(`${fmtMoney(was('amount'))} → ${fmtMoney(now('amount'))}`)
    }
    if (changed.includes('job_card_id')) {
        parts.push(!was('job_card_id') ? 'job card linked' : !now('job_card_id') ? 'job card removed' : 'job card changed')
    }
    // MAIN-223: what the raised ticket and job card take from the line.
    if (changed.includes('odometer')) parts.push(`odometer ${was('odometer') ?? '—'} → ${now('odometer') ?? '—'} km`)
    if (changed.includes('issue_category')) parts.push(`category ${was('issue_category') ?? '—'} → ${now('issue_category') ?? '—'}`)
    if (changed.includes('severity')) parts.push(`severity ${was('severity') ?? '—'} → ${now('severity') ?? '—'}`)
    if (changed.includes('location_id')) parts.push('workshop changed')
    return `${which}: ${parts.join(', ')}`
}

// A change to a multi-vehicle invoice's work details. The vendor and the file are
// stored as an id and a link, so they are named rather than shown.
function batchFieldChange(field, entry) {
    if (field === 'supplier_id') return 'Vendor changed'
    if (field === 'invoice_url') return 'Invoice file replaced'
    // MAIN-161.
    if (field === 'billed_to') return `Billed to: ${companyLabel(entry.old_data?.[field])} → ${companyLabel(entry.new_data?.[field])}`
    // MAIN-226.
    if (field === 'activity_time') return `Time of Activity: ${fmtValue(field, entry.old_data?.[field])} → ${fmtValue(field, entry.new_data?.[field])}`
    // 'description' and 'site' appear only in entries from before the work (MAIN-112)
    // and the site moved onto the vehicle lines.
    const label = field === 'description' ? 'Work' : 'Site'
    return `${label}: ${entry.old_data?.[field] ?? '—'} → ${entry.new_data?.[field] ?? '—'}`
}

// What finance's status became, and the submission date restarting with it.
const RESUBMISSION_OUTCOME = ['finance_payment_status', 'finance_remark', 'submitted_on']

// One resubmission (MAIN-120): every field changed in that save, the file, the lines and
// the note, then where it left the invoice. A batch's line changes come folded in.
function Resubmission({ entry, who }) {
    const was = f => entry.old_data?.[f]
    const now = f => entry.new_data?.[f]
    const changed = (entry.changed_fields ?? []).filter(f => !RESUBMISSION_OUTCOME.includes(f))
    return (
        <>
            <p className="text-sm text-indigo-800 font-medium">Resubmitted by {who}</p>
            {changed.map(f => {
                if (f === 'invoice_file') return <p key={f} className="text-xs text-gray-600">Invoice file replaced</p>
                // A purchase's Billed to (MAIN-157).
                if (f === 'billed_to') {
                    return <p key={f} className="text-xs text-gray-600">Billed to: {companyLabel(was(f))} → {companyLabel(now(f))}</p>
                }
                if (f === 'supplier_id') {
                    return <p key={f} className="text-xs text-gray-600">Supplier: {historySupplier(was('supplier_name'), was('supplier_number'))} → {historySupplier(now('supplier_name'), now('supplier_number'))}</p>
                }
                if (f === 'lines') {
                    return entry.lines.length > 0
                        ? entry.lines.map((line, i) => <p key={`line-${i}`} className="text-xs text-gray-600">{lineChange(line)}</p>)
                        : <p key={f} className="text-xs text-gray-600">Lines changed</p>
                }
                return (
                    <p key={f} className="text-xs text-gray-600">
                        {FIELD_LABELS[f] ?? f}: {fmtValue(f, was(f))} → {fmtValue(f, now(f))}
                    </p>
                )
            })}
            {now('note') && <p className="text-xs text-gray-800">Note to finance: "{now('note')}"</p>}
            <p className="text-xs text-gray-600">
                Finance status: {was('finance_payment_status') ?? '—'} → {now('finance_payment_status') ?? '—'}
                {now('finance_remark') && ` ("${now('finance_remark')}")`}
            </p>
            <p className="text-xs text-gray-600">
                Submitted to finance: {fmtValue('submitted_on', was('submitted_on'))} → {fmtValue('submitted_on', now('submitted_on'))}
            </p>
        </>
    )
}

function Entry({ entry }) {
    const who = entry.performed_by_name || 'Someone'

    if (entry.source === 'resubmission') return <Resubmission entry={entry} who={who} />

    if (entry.source === 'batch_lines') {
        return (
            <>
                <p className="text-sm text-gray-900">{who} changed the vehicles</p>
                {entry.lines.map((line, i) => (
                    <p key={i} className="text-xs text-gray-600">{lineChange(line)}</p>
                ))}
            </>
        )
    }

    if (entry.source === 'batch' && entry.changed_fields?.includes('status')) {
        // Cancelling and restoring a multi-vehicle invoice (MAIN-112).
        return entry.new_data?.status === 'Cancelled' ? (
            <>
                <p className="text-sm text-red-700 font-medium">{who} cancelled the invoice</p>
                <p className="text-xs text-gray-600">Reason: {entry.new_data?.cancel_reason ?? '—'}</p>
            </>
        ) : (
            <>
                <p className="text-sm text-gray-900">{who} restored the invoice</p>
                {entry.old_data?.cancel_reason && (
                    <p className="text-xs text-gray-600">It had been cancelled for: {entry.old_data.cancel_reason}</p>
                )}
            </>
        )
    }

    if (entry.source === 'batch') {
        return entry.action === 'INSERT' ? (
            <>
                <p className="text-sm text-gray-900">{who} recorded the work</p>
                {/* Only entries from before the work moved onto the lines carry these. */}
                {(entry.new_data?.description || entry.new_data?.site) && (
                    <p className="text-xs text-gray-600">
                        {entry.new_data?.description}{entry.new_data?.site && ` · ${entry.new_data.site}`}
                    </p>
                )}
                {entry.new_data?.activity_time && (
                    <p className="text-xs text-gray-600">Time of Activity: {fmtValue('activity_time', entry.new_data.activity_time)}</p>
                )}
            </>
        ) : (
            <>
                <p className="text-sm text-gray-900">{who} changed the work details</p>
                {(entry.changed_fields ?? []).map(f => (
                    <p key={f} className="text-xs text-gray-600">{batchFieldChange(f, entry)}</p>
                ))}
            </>
        )
    }

    if (entry.source === 'created') {
        return (
            <>
                <p className="text-sm text-gray-900">Created by {who}</p>
                <p className="text-xs text-gray-600">
                    Maintenance status {entry.new_data?.maintenance_payment_status ?? '—'}
                </p>
            </>
        )
    }

    if (entry.action === 'INSERT') {
        // A Round off of 0 is every invoice without one — not worth a line.
        const fields = Object.keys(FIELD_LABELS).filter(f => entry.new_data?.[f] != null && entry.new_data[f] !== ''
            && !(f === 'round_off' && Number(entry.new_data[f]) === 0))
        return (
            <>
                <p className="text-sm text-gray-900">{who} saved the invoice details</p>
                {fields.map(f => (
                    <p key={f} className="text-xs text-gray-600">{FIELD_LABELS[f]}: {fmtValue(f, entry.new_data[f])}</p>
                ))}
            </>
        )
    }

    return (
        <>
            <p className="text-sm text-gray-900">{who} changed</p>
            {(entry.changed_fields ?? []).map(f => (
                <p key={f} className="text-xs text-gray-600">
                    {FIELD_LABELS[f] ?? f}: {fmtValue(f, entry.old_data?.[f])} → {fmtValue(f, entry.new_data?.[f])}
                </p>
            ))}
        </>
    )
}

/**
 * Dated "who changed what" for one outsource invoice (MAIN-96), newest first.
 */
export default function InvoiceHistory({ invoiceId }) {
    const { data: entries = [], isLoading, error } = useOutsourceInvoiceHistory(invoiceId)

    if (isLoading) return <p className="text-sm text-gray-400">Loading history…</p>
    if (error) return <p className="text-sm text-red-600">Could not load history: {error.message}</p>
    if (entries.length === 0) return <p className="text-sm text-gray-400 italic">No history yet.</p>

    return (
        <ol className="space-y-3 border-l-2 border-gray-100 pl-4">
            {groupBatchLines(entries).map((e, i) => (
                <li key={`${e.performed_at}-${e.source}-${e.action}-${i}`}>
                    <p className="text-xs text-gray-400">{fmtDateTime(e.performed_at)}</p>
                    <Entry entry={e} />
                </li>
            ))}
        </ol>
    )
}

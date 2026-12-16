import { useState } from 'react'
import { PlusIcon, XMarkIcon } from '@heroicons/react/24/outline'
import CustomSelect from '../shared/CustomSelect'
import SearchableSelect from '../shared/SearchableSelect'
import NewPartInlineForm from '../inventory/NewPartInlineForm'
import { PAID_BY_OPTIONS, MAINTENANCE_PAYMENT_STATUSES } from '../../constants/outsourceInvoices'
import { gstRateOptions } from '../../constants/gstRates'
import { partLabel } from '../../utils/codeLabels'
import { formatDate } from '../../utils/datetime'
import { paiseToInput } from '../../utils/settlement'
import {
    LINE_TYPES,
    applyAgreed,
    changeLine,
    emptyLine,
    filledLines,
    formIssueShares,
    gstSummary,
    invoiceTotals,
    lineBoxValue,
    lineFinalPaise,
    agreedNote,
    lineTypeLabel,
    savedFinalLines,
    savedIssueShares,
} from '../../utils/invoiceLines'
import { fmtMoney, fmtPaise } from './format'
import VehiclesPick from './VehiclesPick'
import { ACTIVITY_TIME_HINT } from '../../utils/activityTime'

/**
 * An invoice entered line by line — an outsourced job card's (MAIN-214), shared by the job
 * card page and the Resubmit popup, and a multi-vehicle invoice's (MAIN-234). The form's
 * values and rules are in invoiceForm.js (`{ lines: true }`) and the arithmetic in
 * utils/invoiceLines.js.
 *
 * The exec types the supplier's bill as it is printed; the GST summary, Bill as printed and
 * each work item's cost are worked out. Typing a lower Approved Amount — or the discount
 * agreed with the vendor — spreads that discount over the lines (MAIN-234); the Invoice
 * Value is the Approved Amount. `issues` are the job card's work items and `parts` the Parts
 * Catalog. A multi-vehicle invoice passes `vehicles` ({ options(line), labelOf(key),
 * resolve(value) }) instead of `issues`, so each line names its vehicles, and
 * `activityTime` for its Time of Activity.
 */

const NEW_PART = '__new_part__'
// Which parts of the form are drawn: the bill's header, its lines, and the GST summary with
// the totals. A multi-vehicle invoice draws its header and totals apart, with its own Bill
// items between them (MAIN-235).
const ALL_SECTIONS = { header: true, lines: true, totals: true }
const NO_ISSUE = '__none__'

// Type, Particulars, Work item / Vehicles, HSN / SAC, Qty, Rate, Disc %, Discount, GST, Line total, remove.
const LINE_GRID = 'grid gap-2 grid-cols-2 lg:grid-cols-[5.5rem_minmax(0,1fr)_8.5rem_4.5rem_5rem_6rem_4.25rem_5.25rem_5rem_6.25rem_1.25rem]'
const BOX = 'w-full text-sm border rounded-lg px-2 py-1.5 focus:outline-none focus:ring-2 focus:ring-blue-500'
const NUM = `${BOX} no-spinner text-right tabular-nums`

const LINE_BOX_LABELS = {
    type: 'Type', description: 'Particulars', issueId: 'Work item', hsn: 'HSN / SAC', quantity: 'Qty',
    rate: 'Rate before GST', discount: 'Discount', gstRate: 'GST', total: 'Line total', vehicles: 'Vehicles',
}

const issueLabel = issue => `${issue.issue_number} · ${issue.description}`

/** The GST summary table: one row per rate and a Total row. `summary` is in paise. */
export function GstSummaryTable({ summary }) {
    if (summary.rows.length === 0) {
        return <p className="text-sm text-gray-400 italic">Filled in as the lines are typed.</p>
    }
    return (
        <table className="w-full max-w-md text-sm tabular-nums">
            <thead>
                <tr className="text-xs text-gray-500 text-right">
                    <th scope="col" className="py-1.5 pr-2 text-left font-medium">GST rate</th>
                    <th scope="col" className="py-1.5 px-2 font-medium">Amount before GST (₹)</th>
                    <th scope="col" className="py-1.5 px-2 font-medium">GST amount (₹)</th>
                    <th scope="col" className="py-1.5 pl-2 font-medium">Amount incl. GST (₹)</th>
                </tr>
            </thead>
            <tbody className="text-right">
                {summary.rows.map(r => (
                    <tr key={r.rate} className="border-t border-gray-200">
                        <td className="py-1.5 pr-2 text-left">{r.rate}%</td>
                        <td className="py-1.5 px-2">{paiseToInput(r.before)}</td>
                        <td className="py-1.5 px-2">{paiseToInput(r.gst)}</td>
                        <td className="py-1.5 pl-2">{paiseToInput(r.incl)}</td>
                    </tr>
                ))}
                <tr className="border-t-2 border-gray-300 font-semibold">
                    <td className="py-1.5 pr-2 text-left">Total</td>
                    <td className="py-1.5 px-2">{paiseToInput(summary.total.before)}</td>
                    <td className="py-1.5 px-2">{paiseToInput(summary.total.gst)}</td>
                    <td className="py-1.5 pl-2">{paiseToInput(summary.total.incl)}</td>
                </tr>
            </tbody>
        </table>
    )
}

/**
 * Each work item's cost. `shares` is a Map of issue id → paise (issueShares), or null
 * while it cannot be worked out yet.
 */
export function CostPerWorkItem({ issues, shares, approved, note }) {
    return (
        <div className="rounded-lg bg-gray-50 border border-gray-200 px-3 py-2.5 space-y-1.5">
            <p className="text-sm font-semibold text-gray-700">Cost per work item</p>
            {shares ? (
                <div className="flex flex-wrap gap-x-6 gap-y-1 text-sm tabular-nums">
                    {issues.map(i => (
                        <span key={i.id}>
                            <span className="text-blue-700">{i.issue_number}</span> {i.description} — <strong>{fmtPaise(shares.get(i.id) ?? 0)}</strong>
                        </span>
                    ))}
                </div>
            ) : (
                <p className="text-sm text-gray-400 italic">Shown once the lines and the Approved Amount are filled in.</p>
            )}
            <p className="text-xs text-gray-500">
                {note} {shares && approved != null && <>Adds up to the Approved Amount, {fmtPaise(approved)}.</>}
            </p>
        </div>
    )
}

const SHARE_NOTE = 'A line is charged to the work item picked on it, after the discount. Lines with no work item, and the Round off, are split evenly across the work items.'

function TotalRow({ label, hint, htmlFor, children, strong = false }) {
    return (
        <div className="grid grid-cols-[minmax(0,1fr)_9.5rem] gap-3 items-start">
            <label htmlFor={htmlFor} className={`text-sm pt-1.5 ${strong ? 'font-semibold text-gray-900' : 'text-gray-600'}`}>
                {label}
                {hint && <span className="block text-xs font-normal text-gray-500">{hint}</span>}
            </label>
            <div>{children}</div>
        </div>
    )
}

export default function JobCardInvoiceFields({ form, setForm, errors, showErrors, todayStr, optional = false, issues = [], parts = [], idPrefix = 'jc-invoice', vehicles = null, activityTime = null, title = 'Invoice lines', intro = "Type each line as it is printed on the supplier's bill.", sections = ALL_SECTIONS, children }) {
    const req = optional ? null : <span className="text-red-500">*</span>
    const star = <span className="text-red-500">*</span>
    const [newPartFor, setNewPartFor] = useState(null)

    // With no lines yet one empty line is shown, so an untouched form stays empty.
    const soleIssue = issues.length === 1 ? issues[0].id : ''
    const blankLine = () => ({ ...emptyLine(), issueId: soleIssue })
    const [placeholder] = useState(blankLine)
    const shown = form.lines.length ? form.lines : [placeholder]

    const setLines = lines => setForm(f => ({ ...f, lines }))
    const update = (i, patch) => setLines(shown.map((l, j) => (j === i ? changeLine(l, patch) : l)))
    const remove = i => setLines(shown.filter((_, j) => j !== i))
    const add = () => setLines([...shown, blankLine()])

    const partOptions = line => {
        const options = parts.map(p => ({
            value: p.id,
            label: `${partLabel(p.name, p.part_code)}${p.part_number ? ` (${p.part_number})` : ''} · ${p.unit}`,
        }))
        // A part added a moment ago, or one the list has not loaded, still shows as picked.
        if (line.partId && !parts.some(p => p.id === line.partId)) {
            options.unshift({ value: line.partId, label: partLabel(line.description, line.partCode) })
        }
        return options
    }
    const pickPart = (i, value) => {
        if (value === NEW_PART) return setNewPartFor(shown[i].key)
        const part = parts.find(p => p.id === value)
        update(i, { partId: value || '', description: part?.name ?? '', partCode: part?.part_code ?? null, unit: part?.unit ?? null })
    }

    const totals = invoiceTotals(form)
    const hasLines = filledLines(form.lines).length > 0
    const applied = applyAgreed(form)
    const finalOf = new Map(filledLines(applied.lines).map(l => [l.key, lineFinalPaise(l)]))
    const hasAgreed = totals.agreed > 0 && applied.ok
    const summary = gstSummary(applied.lines)
    const shares = hasLines && !vehicles ? formIssueShares(form, issues.map(i => i.id)) : null
    const text = paise => (Number.isNaN(paise) ? '' : paiseToInput(paise))
    const payable = !Number.isNaN(totals.approved) && form.advanceAmount !== '' && !Number.isNaN(parseFloat(form.advanceAmount))
        ? totals.approved - Math.round(parseFloat(form.advanceAmount) * 100)
        : null

    // errors.lines follows the filled lines, in order.
    const filledIndex = new Map(filledLines(shown).map((l, n) => [l.key, n]))
    const errorsOf = line => {
        const e = errors.lines?.[filledIndex.get(line.key)] || {}
        if (showErrors) return e
        // A multi-vehicle line's vehicle problem (a part shared unevenly, a vehicle removed)
        // is said at once, as the vehicles are picked (MAIN-234).
        return e.vehicles && ((line.vehicles?.length ?? 0) > 0 || line.allVehicles || line.removedVehicle) ? { vehicles: e.vehicles } : {}
    }
    const border = bad => (bad ? 'border-red-400' : 'border-gray-300')
    const fieldClass = bad => `${BOX} ${border(bad)}`

    const issueOptions = [{ value: NO_ISSUE, label: 'Split evenly' }, ...issues.map(i => ({ value: i.id, label: issueLabel(i) }))]

    // A typed Approved Amount below the bill is the discount agreed with the vendor; typing
    // that discount instead sets the Approved Amount (MAIN-234).
    // The box keeps what is typed; clearing it lets the Approved Amount follow the bill again.
    const typeAgreed = value => setForm(f => ({ ...f, agreedAmount: value, agreedEntered: value !== '', approvedEntered: false }))
    const approvedProblem = !!errors.approvedAmount && (showErrors || /[.]$/.test(errors.approvedAmount))
    const agreedText = form.agreedEntered
        ? form.agreedAmount
        : (Number.isNaN(totals.agreed) || !hasLines ? '' : paiseToInput(Math.max(totals.agreed, 0)))

    return (
        <div className="space-y-4">
            {/* ── The bill's header ── */}
            {sections.header && <>
            <div className={`grid grid-cols-2 gap-3 ${activityTime ? 'lg:grid-cols-5' : 'lg:grid-cols-4'}`}>
                <div>
                    <label htmlFor={`${idPrefix}-date`} className="block text-xs font-medium text-gray-600 mb-1">Date of Activity {req}</label>
                    <input
                        id={`${idPrefix}-date`}
                        type="date"
                        value={form.dateOfActivity}
                        max={todayStr}
                        onChange={e => setForm(f => ({ ...f, dateOfActivity: e.target.value }))}
                        className={`w-full text-sm border rounded-lg px-3 py-2 focus:outline-none focus:ring-2 focus:ring-blue-500 ${border(showErrors && errors.dateOfActivity)}`}
                    />
                    {showErrors && errors.dateOfActivity && <p className="text-xs text-red-600 mt-0.5">{errors.dateOfActivity}</p>}
                </div>
                {activityTime && (
                    <div>
                        <label htmlFor="activity-time" className="block text-xs font-medium text-gray-600 mb-1">Time of Activity {req}</label>
                        <input
                            id="activity-time"
                            type="time"
                            value={activityTime.value}
                            onChange={e => activityTime.onChange(e.target.value)}
                            className={`w-full text-sm border rounded-lg px-3 py-2 focus:outline-none focus:ring-2 focus:ring-blue-500 ${border(showErrors && activityTime.error)}`}
                        />
                        {showErrors && activityTime.error && <p className="text-xs text-red-600 mt-0.5">{activityTime.error}</p>}
                    </div>
                )}
                <div>
                    <label htmlFor={`${idPrefix}-no`} className="block text-xs font-medium text-gray-600 mb-1">Invoice No {req}</label>
                    <input
                        id={`${idPrefix}-no`}
                        type="text"
                        value={form.invoiceNo}
                        maxLength={50}
                        onChange={e => setForm(f => ({ ...f, invoiceNo: e.target.value }))}
                        placeholder="e.g. INV-2024-001"
                        className={`w-full text-sm border rounded-lg px-3 py-2 focus:outline-none focus:ring-2 focus:ring-blue-500 ${border(showErrors && errors.invoiceNo)}`}
                    />
                    {showErrors && errors.invoiceNo && <p className="text-xs text-red-600 mt-0.5">{errors.invoiceNo}</p>}
                </div>
                <div>
                    <p className="block text-xs font-medium text-gray-600 mb-1">Paid By {req}</p>
                    <CustomSelect
                        value={form.paidBy}
                        onChange={paidBy => setForm(f => ({ ...f, paidBy }))}
                        options={PAID_BY_OPTIONS}
                        placeholder="Select…"
                        error={showErrors && errors.paidBy}
                    />
                    {showErrors && errors.paidBy && <p className="text-xs text-red-600 mt-0.5">{errors.paidBy}</p>}
                </div>
                <div>
                    <p className="block text-xs font-medium text-gray-600 mb-1">Payment status reported by maintenance {req}</p>
                    <CustomSelect
                        value={form.maintenancePaymentStatus}
                        onChange={maintenancePaymentStatus => setForm(f => ({ ...f, maintenancePaymentStatus }))}
                        options={MAINTENANCE_PAYMENT_STATUSES}
                        placeholder="Select…"
                        error={showErrors && errors.maintenancePaymentStatus}
                    />
                    {showErrors && errors.maintenancePaymentStatus && <p className="text-xs text-red-600 mt-0.5">{errors.maintenancePaymentStatus}</p>}
                </div>
            </div>
            {activityTime && <p className="text-xs text-gray-500 -mt-2">{ACTIVITY_TIME_HINT}</p>}
            </>}

            {/* ── Invoice lines ── */}
            {sections.lines && <div className="space-y-2">
                <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                    <h3 className="text-sm font-semibold text-gray-700">{title} {req}</h3>
                    <p className="text-xs text-gray-500">{intro}</p>
                </div>
                <p className="text-xs text-blue-800 bg-blue-50 border border-blue-200 rounded-lg px-3 py-2">
                    Type <strong>either</strong> Rate before GST <strong>or</strong> Line total (incl. GST) — the other is worked out from Qty, Discount and GST.
                    Type a discount printed on the bill as Disc % or Discount (₹); blank counts as ₹0.
                    {vehicles
                        ? <> HSN / SAC is the only box that may be left empty.</>
                        : <> HSN / SAC and Work item are the only boxes that may be left empty{issues.length > 1 && <> — but a Part line needs its Work item, so the old part can get its scrap decision when the job card is closed</>}.</>}
                    {hasAgreed && <> The discount agreed with the vendor is spread over the lines, so their Disc % and Discount show it and can't be typed; clear the agreed discount to change a line's own discount.</>}
                </p>

                <div className={`hidden lg:grid ${LINE_GRID} items-end px-0.5 text-xs font-medium text-gray-500`}>
                    <span>Type {star}</span>
                    <span>Particulars {star}</span>
                    {vehicles ? <span>Vehicles {star}</span> : <span>Work item</span>}
                    <span>HSN / SAC</span>
                    <span className="text-right">Qty {star}</span>
                    <span className="text-right">Rate before GST (₹) {star}</span>
                    <span className="text-right">Disc %</span>
                    <span className="text-right">Discount (₹)</span>
                    <span>GST {star}</span>
                    <span className="text-right">Line total (₹) {star}</span>
                    <span />
                </div>

                {shown.map((line, i) => {
                    const e = errorsOf(line)
                    const problems = Object.entries(e).map(([box, msg]) => (/[.]$/.test(msg) ? msg : `${LINE_BOX_LABELS[box]}: ${msg}`))
                    const fin = finalOf.get(line.key)
                    // With an agreed discount the line shows its whole discount, read-only.
                    const gross = fin ? fin.before + fin.discount : null
                    const shownPct = hasAgreed && fin && gross > 0 ? (fin.discount * 100 / gross).toFixed(2) : line.discountMode === 'pct' ? line.discountPct : ''
                    const shownDiscount = hasAgreed && fin ? paiseToInput(fin.discount) : line.discountMode === 'pct' ? (fin && fin.discount ? paiseToInput(fin.discount) : '') : line.discount
                    return (
                        <div key={line.key} className="space-y-1">
                            <div className={`${LINE_GRID} items-start`}>
                                <CustomSelect
                                    compact
                                    value={line.type}
                                    onChange={type => update(i, { type })}
                                    options={LINE_TYPES}
                                    error={!!e.type}
                                />
                                {line.type === 'part' ? (
                                    newPartFor === line.key ? (
                                        <div className="col-span-full">
                                            <NewPartInlineForm
                                                parts={parts}
                                                withPictures={false}
                                                onCreated={part => {
                                                    update(i, { partId: part.id, description: part.name, partCode: part.part_code ?? null, unit: part.unit ?? null })
                                                    setNewPartFor(null)
                                                }}
                                                onCancel={() => setNewPartFor(null)}
                                            />
                                        </div>
                                    ) : (
                                        <SearchableSelect
                                            compact
                                            value={line.partId}
                                            onChange={value => pickPart(i, value)}
                                            options={partOptions(line)}
                                            placeholder="Part or its PRT code…"
                                            showAllOnFocus
                                            pinnedOption={{ value: NEW_PART, label: '+ Create new part…' }}
                                            error={!!e.description}
                                        />
                                    )
                                ) : (
                                    <input
                                        type="text"
                                        aria-label="Particulars"
                                        maxLength={200}
                                        value={line.description}
                                        onChange={ev => update(i, { description: ev.target.value })}
                                        placeholder={line.type === 'labour' ? 'e.g. Clutch overhaul labour' : 'e.g. Towing charges'}
                                        className={fieldClass(e.description)}
                                    />
                                )}
                                {/* Keeps the boxes under their headings below an open new-part form. */}
                                {line.type === 'part' && newPartFor === line.key && (
                                    <><span className="hidden lg:block" /><span className="hidden lg:block" /></>
                                )}
                                {vehicles ? (
                                    <VehiclesPick
                                        line={line}
                                        vehicles={vehicles}
                                        error={!!e.vehicles}
                                        onChange={patch => update(i, { ...patch, removedVehicle: null })}
                                    />
                                ) : (
                                    <CustomSelect
                                        compact
                                        value={line.issueId || NO_ISSUE}
                                        onChange={v => update(i, { issueId: v === NO_ISSUE ? '' : v })}
                                        options={issueOptions}
                                        error={!!e.issueId}
                                    />
                                )}
                                <input
                                    type="text"
                                    aria-label="HSN or SAC"
                                    maxLength={20}
                                    value={line.hsn}
                                    onChange={ev => update(i, { hsn: ev.target.value })}
                                    placeholder="Optional"
                                    className={fieldClass(e.hsn)}
                                />
                                <div className="relative">
                                    <input
                                        type="number"
                                        min="0"
                                        step="any"
                                        aria-label="Quantity"
                                        value={line.quantity}
                                        onChange={ev => update(i, { quantity: ev.target.value })}
                                        placeholder="0"
                                        className={`${NUM} ${border(e.quantity)} ${line.type === 'part' && line.unit ? 'pr-8' : ''}`}
                                    />
                                    {line.type === 'part' && line.unit && (
                                        <span className="absolute right-1.5 top-1/2 -translate-y-1/2 text-[10px] text-gray-500 pointer-events-none">{line.unit}</span>
                                    )}
                                </div>
                                <input
                                    type="number"
                                    min="0"
                                    step="0.01"
                                    aria-label="Rate before GST"
                                    value={lineBoxValue(line, 'rate')}
                                    onChange={ev => update(i, { rate: ev.target.value })}
                                    placeholder="0.00"
                                    className={`${NUM} ${border(e.rate)}`}
                                />
                                <input
                                    type="number"
                                    min="0"
                                    max="100"
                                    step="0.01"
                                    aria-label="Discount %"
                                    value={shownPct}
                                    readOnly={hasAgreed}
                                    onChange={ev => update(i, { discountPct: ev.target.value })}
                                    placeholder="0"
                                    title={hasAgreed ? 'Includes the discount agreed with the vendor' : undefined}
                                    className={`${NUM} ${border(e.discount)} ${hasAgreed ? 'bg-gray-50 text-gray-700' : ''}`}
                                />
                                <input
                                    type="number"
                                    min="0"
                                    step="0.01"
                                    aria-label="Discount"
                                    value={shownDiscount}
                                    readOnly={hasAgreed}
                                    onChange={ev => update(i, { discount: ev.target.value })}
                                    placeholder="0.00"
                                    title={hasAgreed && fin ? `${paiseToInput(fin.agreed)} of it is the line's share of the agreed discount` : undefined}
                                    className={`${NUM} ${border(e.discount)} ${hasAgreed ? 'bg-gray-50 text-gray-700' : ''}`}
                                />
                                <CustomSelect
                                    compact
                                    value={String(Number(line.gstRate))}
                                    onChange={gstRate => update(i, { gstRate })}
                                    options={gstRateOptions(line.gstRate)}
                                    error={!!e.gstRate}
                                />
                                <input
                                    type="number"
                                    min="0"
                                    step="0.01"
                                    aria-label="Line total including GST"
                                    value={hasAgreed && fin ? paiseToInput(fin.total) : lineBoxValue(line, 'total')}
                                    readOnly={hasAgreed}
                                    title={hasAgreed && fin ? `${paiseToInput(fin.total + fin.agreedTotal)} as printed, less the agreed discount` : undefined}
                                    onChange={ev => update(i, { total: ev.target.value })}
                                    placeholder="0.00"
                                    className={`${NUM} font-medium ${border(e.total)}`}
                                />
                                {shown.length > 1 ? (
                                    <button type="button" onClick={() => remove(i)} aria-label="Remove this line" className="pt-1.5 text-gray-500 hover:text-red-600">
                                        <XMarkIcon className="h-5 w-5" />
                                    </button>
                                ) : <span />}
                            </div>
                            {problems.length > 0 && <p className="text-xs text-red-600">{problems.join(' · ')}</p>}
                        </div>
                    )
                })}

                <div className="flex flex-wrap items-center justify-between gap-2">
                    <button type="button" onClick={add} className="flex items-center gap-1 text-sm text-blue-600 hover:text-blue-800">
                        <PlusIcon className="w-4 h-4" />
                        Add line
                    </button>
                    <p className="text-xs text-gray-500">
                        {vehicles && <>The Vehicles pick lists every active vehicle of the Billed to company, plus <strong>All vehicles on this invoice</strong>. </>}
                        A Part line records what the supplier fitted — it does not change our stock.
                    </p>
                </div>
                {showErrors && errors.linesMessage && <p className="text-xs text-red-600">{errors.linesMessage}</p>}
            </div>}

            {sections.lines && !vehicles && issues.length > 0 && (
                <CostPerWorkItem
                    issues={issues}
                    shares={shares}
                    approved={Number.isNaN(totals.approved) ? null : totals.approved}
                    note={SHARE_NOTE}
                />
            )}

            {/* ── GST summary and the bill's totals ── */}
            {sections.totals && <div className={`grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_24rem] gap-6 ${sections.lines ? 'border-t border-gray-200 pt-4' : ''}`}>
                <div className="space-y-2">
                    <div className="flex flex-wrap items-baseline gap-x-3">
                        <h3 className="text-sm font-semibold text-gray-700">GST summary</h3>
                        <p className="text-xs text-gray-500">Worked out from the lines, after the discount — nothing to type.</p>
                    </div>
                    <GstSummaryTable summary={summary} />
                    {hasAgreed && <p className="text-xs text-gray-600 max-w-xl">{agreedNote(totals)}</p>}
                </div>

                <div className="space-y-2.5">
                    <div className="grid grid-cols-[minmax(0,1fr)_9.5rem] gap-3 text-sm">
                        <span className="text-gray-600">Lines total, as printed</span>
                        <span className="text-right tabular-nums pr-2">{fmtPaise(totals.linesTotal)}</span>
                    </div>
                    <TotalRow label="Round off (₹)" hint="As on the bill, ₹1 at most; start with − when the bill rounds down" htmlFor={`${idPrefix}-round`}>
                        <input
                            id={`${idPrefix}-round`}
                            type="text"
                            inputMode="decimal"
                            value={form.roundEntered === 'value' ? text(totals.roundOff) : form.roundOff}
                            onChange={e => setForm(f => ({ ...f, roundOff: e.target.value, roundEntered: 'round' }))}
                            placeholder="0.00"
                            className={`${NUM} ${border(errors.roundOff)}`}
                        />
                    </TotalRow>
                    <TotalRow label={<>Bill as printed (₹) {req}</>} hint="Filled in from the lines. Or type the bill's printed total and the Round off is worked out." htmlFor={`${idPrefix}-bill`}>
                        <input
                            id={`${idPrefix}-bill`}
                            type="number"
                            min="0"
                            step="0.01"
                            value={form.roundEntered === 'value' ? form.billAmount : (hasLines ? text(totals.bill) : '')}
                            onChange={e => setForm(f => ({ ...f, billAmount: e.target.value, roundEntered: e.target.value === '' ? 'round' : 'value', roundOff: e.target.value === '' ? '' : f.roundOff }))}
                            placeholder="0.00"
                            className={`${NUM} ${border(errors.roundOff)}`}
                        />
                    </TotalRow>
                    {/* A Round off out of range is said at once: it means a line does not match the bill. */}
                    {errors.roundOff && <p className="text-xs text-red-600">{errors.roundOff}</p>}
                    <TotalRow label={<>Approved Amount (₹) {req}</>} hint="Starts equal to the bill. Type what the vendor agreed to take if it is less; it can't be more than the bill, or ₹0." htmlFor={`${idPrefix}-approved`}>
                        <input
                            id={`${idPrefix}-approved`}
                            type="number"
                            min="0"
                            step="0.01"
                            value={form.approvedEntered && !form.agreedEntered ? form.approvedAmount : (hasLines || form.roundEntered === 'value' ? text(totals.approved) : '')}
                            onChange={e => setForm(f => ({ ...f, approvedAmount: e.target.value, approvedEntered: e.target.value !== '', agreedAmount: '', agreedEntered: false }))}
                            placeholder="0.00"
                            className={`${NUM} ${border(approvedProblem)}`}
                        />
                    </TotalRow>
                    <TotalRow label="Discount agreed with the vendor (₹)" hint="Bill as printed − Approved Amount. Typing it moves the Approved Amount." htmlFor={`${idPrefix}-agreed`}>
                        <input
                            id={`${idPrefix}-agreed`}
                            type="number"
                            min="0"
                            step="0.01"
                            value={agreedText}
                            onChange={e => typeAgreed(e.target.value)}
                            placeholder="0.00"
                            disabled={!hasLines}
                            className={`${NUM} border-gray-300 disabled:bg-gray-50`}
                        />
                    </TotalRow>
                    {/* Above the bill, ₹0, or a discount too large for a line: said at once (MAIN-234). */}
                    {approvedProblem && <p className="text-xs text-red-600">{/[.]$/.test(errors.approvedAmount) ? errors.approvedAmount : `Approved Amount: ${errors.approvedAmount}`}</p>}
                    <div className="grid grid-cols-[minmax(0,1fr)_9.5rem] gap-3 text-sm items-center">
                        <span className="font-semibold text-gray-900">
                            Invoice Value (₹)
                            <span className="block text-xs font-normal text-gray-500">The lines after the discount, plus the Round off. Always equal to the Approved Amount.</span>
                        </span>
                        <div className="text-right tabular-nums border border-gray-200 rounded-lg px-2 py-1.5 bg-gray-50 font-semibold min-h-[34px]">
                            {!Number.isNaN(totals.approved) && (hasLines || form.approvedEntered) ? paiseToInput(totals.approved) : <span className="text-gray-400 font-normal">Auto-computed</span>}
                        </div>
                    </div>
                    <TotalRow label={<>Advance Amount (₹) {req}</>} htmlFor={`${idPrefix}-advance`}>
                        <input
                            id={`${idPrefix}-advance`}
                            type="number"
                            min="0"
                            step="0.01"
                            value={form.advanceAmount}
                            onChange={e => setForm(f => ({ ...f, advanceAmount: e.target.value }))}
                            placeholder="0.00"
                            className={`${NUM} ${border(errors.advanceTds || (showErrors && errors.advanceAmount))}`}
                        />
                        {showErrors && errors.advanceAmount && !errors.advanceTds && <p className="text-xs text-red-600 mt-0.5">{errors.advanceAmount}</p>}
                    </TotalRow>
                    {/* MAIN-222: the TDS on the labour is kept back from the supplier — said at once, in full. */}
                    {errors.advanceTds && <p className="text-xs text-red-600">{errors.advanceTds}</p>}
                    <div className="grid grid-cols-[minmax(0,1fr)_9.5rem] gap-3 text-sm items-center">
                        <span className="text-gray-600">Payable Amount (₹)</span>
                        <div className="text-right tabular-nums border border-gray-200 rounded-lg px-2 py-1.5 bg-gray-50 font-medium min-h-[34px]">
                            {payable !== null ? paiseToInput(payable) : <span className="text-gray-400 font-normal">Auto-computed</span>}
                        </div>
                    </div>
                </div>
            </div>}

            {children}
        </div>
    )
}

/**
 * The saved invoice with its lines, read-only — after closure, or for anyone who may not
 * edit it. `showCosts` adds each work item's cost (exec, super admin and finance). A
 * multi-vehicle invoice passes `vehicleLabel(key)` to show each line's vehicles instead of
 * its work item, and `activityTime` (MAIN-234).
 */
export function JobCardInvoiceReadOnly({ invoice, issues = [], showCosts = false, vehicleLabel = null, activityTime, children }) {
    const lines = savedFinalLines(invoice.invoice_lines)
    const summary = gstSummary(lines)
    // Bill as printed, saved since MAIN-234; before that the Invoice Value was the bill.
    const bill = invoice.bill_amount ?? invoice.invoice_value
    const agreed = bill != null && invoice.approved_amount != null ? Number(bill) - Number(invoice.approved_amount) : null
    const shares = showCosts ? savedIssueShares(invoice, issues.map(i => i.id)) : null
    const issueNumber = id => issues.find(i => i.id === id)?.issue_number
    const money = v => (v != null ? fmtMoney(v) : '—')
    const roundOff = Number(invoice.round_off ?? 0)

    return (
        <div className="space-y-4 text-sm">
            <div className="grid grid-cols-2 lg:grid-cols-5 gap-x-6 gap-y-3">
                {[
                    ['Date of Activity', invoice.date_of_activity ? formatDate(invoice.date_of_activity) : '—'],
                    ...(activityTime !== undefined ? [['Time of Activity', activityTime || 'Not recorded']] : []),
                    ['Invoice No', invoice.invoice_no || '—'],
                    ['Paid By', invoice.paid_by || '—'],
                    ['Payment status reported by maintenance', invoice.maintenance_payment_status || '—'],
                    ['Finance status', invoice.finance_payment_status || '—'],
                ].map(([label, value]) => (
                    <div key={label}>
                        <p className="text-xs text-gray-500 mb-0.5">{label}</p>
                        <p className="font-medium text-gray-900">{value}</p>
                    </div>
                ))}
            </div>

            <div>
                <h3 className="text-sm font-semibold text-gray-700 mb-1.5">{vehicleLabel ? 'Bill lines' : 'Invoice lines'}</h3>
                <div className="overflow-x-auto">
                    <table className="w-full text-sm tabular-nums">
                        <thead>
                            <tr className="bg-gray-50 text-xs text-gray-500 text-right">
                                <th scope="col" className="py-2 px-2 text-left font-medium">Type</th>
                                <th scope="col" className="py-2 px-2 text-left font-medium">Particulars</th>
                                <th scope="col" className="py-2 px-2 text-left font-medium">{vehicleLabel ? 'Vehicles' : 'Work item'}</th>
                                <th scope="col" className="py-2 px-2 text-left font-medium">HSN / SAC</th>
                                <th scope="col" className="py-2 px-2 font-medium">Qty</th>
                                <th scope="col" className="py-2 px-2 font-medium">Rate before GST (₹)</th>
                                <th scope="col" className="py-2 px-2 font-medium">Discount (₹)</th>
                                <th scope="col" className="py-2 px-2 font-medium">GST</th>
                                <th scope="col" className="py-2 px-2 font-medium">Line total (₹)</th>
                            </tr>
                        </thead>
                        <tbody className="text-right">
                            {lines.map(l => (
                                <tr key={l.key} className="border-t border-gray-200">
                                    <td className="py-2 px-2 text-left text-gray-600">{lineTypeLabel(l.type)}</td>
                                    <td className="py-2 px-2 text-left">{l.type === 'part' ? partLabel(l.description, l.partCode) : l.description}</td>
                                    <td className="py-2 px-2 text-left text-gray-600">
                                        {vehicleLabel
                                            ? (l.allVehicles ? 'All vehicles' : l.vehicles.map(vehicleLabel).join(', ') || '—')
                                            : (issueNumber(l.issueId) ?? <span className="text-gray-400">Split evenly</span>)}
                                    </td>
                                    <td className="py-2 px-2 text-left text-gray-600">{l.hsn || '—'}</td>
                                    <td className="py-2 px-2">{l.quantity}{l.type === 'part' && l.unit ? ` ${l.unit}` : ''}</td>
                                    <td className="py-2 px-2">{paiseToInput(l.final.rate)}</td>
                                    <td className="py-2 px-2" title={l.final.agreed ? `${paiseToInput(l.final.agreed)} of it is the line's share of the agreed discount` : undefined}>
                                        {l.final.discount ? paiseToInput(l.final.discount) : '—'}
                                    </td>
                                    <td className="py-2 px-2">{Number(l.gstRate)}%</td>
                                    <td className="py-2 px-2 font-medium">{paiseToInput(l.final.total)}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            </div>

            {showCosts && issues.length > 0 && (
                <CostPerWorkItem
                    issues={issues}
                    shares={shares}
                    approved={invoice.approved_amount != null ? Math.round(Number(invoice.approved_amount) * 100) : null}
                    note={SHARE_NOTE}
                />
            )}

            <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_22rem] gap-8 border-t border-gray-200 pt-4">
                <div>
                    <h3 className="text-sm font-semibold text-gray-700 mb-1.5">GST summary</h3>
                    <GstSummaryTable summary={summary} />
                </div>
                <dl className="space-y-1.5 tabular-nums">
                    {[
                        ['Lines total, after the discount', fmtPaise(summary.total.incl)],
                        ['Round off', `${roundOff < 0 ? '−' : ''}${fmtMoney(Math.abs(roundOff).toFixed(2))}`],
                        ['Bill as printed', money(bill)],
                        ['Discount agreed with the vendor', agreed != null ? fmtMoney(agreed.toFixed(2)) : '—'],
                        ['Approved Amount', money(invoice.approved_amount)],
                        ['Invoice Value', money(invoice.invoice_value), true],
                        ['Advance Amount', money(invoice.advance_amount)],
                    ].map(([label, value, strong]) => (
                        <div key={label} className={`flex justify-between ${strong ? 'font-semibold text-gray-900' : ''}`}>
                            <dt className={strong ? '' : 'text-gray-600'}>{label}</dt>
                            <dd>{value}</dd>
                        </div>
                    ))}
                    <div className="flex justify-between font-semibold text-gray-900 border-t border-gray-200 pt-1.5">
                        <dt>Payable Amount</dt>
                        <dd>{invoice.approved_amount != null && invoice.advance_amount != null ? fmtMoney(invoice.approved_amount - invoice.advance_amount) : '—'}</dd>
                    </div>
                </dl>
            </div>

            {children}
        </div>
    )
}

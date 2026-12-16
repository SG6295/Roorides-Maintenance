import { useState } from 'react'
import { useParams, useNavigate, Link, Navigate } from 'react-router-dom'
import { XMarkIcon } from '@heroicons/react/20/solid'
import { todayLocal } from '../utils/datetime'
import { useAuth } from '../hooks/useAuth'
import {
    useBatchService,
    useBatchNumberById,
    useSaveBatchService,
    useCancelBatchService,
    useOutsourceJobCardsForVehicles,
} from '../hooks/useBatchServices'
import { useSiteWorkshops } from '../hooks/useSiteWorkshops'
import { useWorkshopLocations } from '../hooks/useWorkshopLocations'
import { ISSUE_CATEGORIES } from '../constants/issueCategories'
import {
    raisesWork,
    categoryError,
    workshopError,
    needsNewCard,
    siteNeedsWorkshop,
    raisedStatusText,
    odometerError,
} from '../utils/batchRaise'
import { useApprovedSuppliers } from '../hooks/useSuppliers'
import { useActiveSites } from '../hooks/useSites'
import { useVehicles } from '../hooks/useVehicles'
import Navigation from '../components/shared/Navigation'
import { TicketDetailSkeleton } from '../components/shared/LoadingSkeleton'
import SearchableSelect from '../components/shared/SearchableSelect'
import CustomSelect from '../components/shared/CustomSelect'
import DocumentUpload from '../components/suppliers/DocumentUpload'
import { InvoiceDetailsReadOnly } from '../components/outsource-invoices/InvoiceDetailsFields'
import JobCardInvoiceFields, { JobCardInvoiceReadOnly } from '../components/outsource-invoices/JobCardInvoiceFields'
import {
    EMPTY_MVI_INVOICE_FORM,
    invoiceFormFromRow,
    invoiceFormToRow,
    validateInvoiceForm,
} from '../components/outsource-invoices/invoiceForm'
import { applyAgreed, filledLines, invoiceTotals, lineFinalPaise, lineTypeLabel } from '../utils/invoiceLines'
import { shareExplanation, unitCountedWhole, vehicleShares, wholeUnitProblem } from '../utils/batchShares'
import { useParts } from '../hooks/useParts'
import { usePartUnits } from '../hooks/useInventory'
import FormulaTip from '../components/shared/FormulaTip'
import { partLabel } from '../utils/codeLabels'
import { fmtMoney, fmtPaise, fmtDate } from '../components/outsource-invoices/format'
import { formatSiteLabel } from '../utils/siteLabel'
import { activityTimeError, timeFromRow } from '../utils/activityTime'
import { isUnassignedVehicle, unassignedVehicleMessage, companyLabel, companyShortLabel } from '../constants/vehicleCompanies'
import BilledToField from '../components/inventory/BilledToField'
import { wrongCompanyLines } from '../utils/batchCompany'
import { formatBatchNumber, batchPath, parseBatchNumber } from '../utils/batchNumber'
import { BATCH_WORK_TYPES, OTHER_WORK_TYPE, workTypeLabel } from '../constants/batchWorkTypes'
import { isLockedByFinance, isRejectedInvoice } from '../constants/outsourceInvoices'
import { useToast } from '../hooks/useFeedback'
import { supplierLabel } from '../utils/codeLabels'
import { SupplierName } from '../components/shared/CodeName'

const EXEC_ROLES = ['maintenance_exec', 'super_admin']

const WORK_TYPE_OPTIONS = BATCH_WORK_TYPES.map(t => ({ value: t, label: t === OTHER_WORK_TYPE ? 'Other (specify)' : t }))

// A key per vehicle row: a vehicle can have several rows, so its number does not identify
// one. A new row's key is the id it is saved under, so the bill lines can name it before it
// is saved (MAIN-234); a saved row's key is its id.
const newLine = fields => ({
    key: globalThis.crypto.randomUUID(),
    id: null,
    site: '',
    work_type: '',
    work_type_other: '',
    job_card_id: '',
    linked_job_card: null,
    // MAIN-223: what the raised ticket and job card take from the line.
    odometer: '',
    issue_category: '',
    location_id: '',
    ...fields,
})

// `padding` replaces py-2 rather than being appended after it — two py- classes both
// apply and the stylesheet's order, not the className's, decides which wins.
const inputClass = (hasError, padding = 'py-2') =>
    `w-full text-sm border rounded-lg px-3 ${padding} focus:outline-none focus:ring-2 focus:ring-blue-500 ${hasError ? 'border-red-400' : 'border-gray-300'}`

/**
 * A multi-vehicle outsource invoice (MAIN-99): one vendor invoice covering work on many
 * vehicles. The bill is typed line by line, each line naming the vehicles it is for, and
 * each vehicle row's Amount is worked out from them (MAIN-234). A row is one vehicle and
 * one kind of work (MAIN-112). Saving raises a ticket and an outsourced job card for every
 * vehicle the exec leaves unlinked, with a Done issue per row, so the site's supervisor can
 * rate the work (MAIN-223). `/multi-vehicle-invoices/new` creates one; `/multi-vehicle-invoices/MVI-12`
 * edits it until finance accepts it, and is read-only after that, once cancelled, and for
 * finance.
 */
export default function BatchServiceDetail() {
    const { number } = useParams()
    const isNew = number === 'new'
    const batchNumber = isNew ? null : parseBatchNumber(number)
    const { data: batch, isLoading, error } = useBatchService(batchNumber)

    if (!isNew && batchNumber && isLoading) return <TicketDetailSkeleton />
    const notFound = !isNew && (!batchNumber || batch === null)

    return (
        <div className="min-h-screen bg-gray-50">
            <Navigation breadcrumbs={[
                { label: 'Invoices', href: '/invoices' },
                { label: isNew ? 'New multi-vehicle invoice' : formatBatchNumber(batchNumber ?? number) },
            ]} />
            {/* Wide enough for the odometer and the raised ticket and job card on each line (MAIN-223). */}
            <div className="max-w-7xl mx-auto px-4 sm:px-6 py-6 space-y-4">
                {error ? (
                    <p className="text-sm text-red-600">Could not load this invoice: {error.message}</p>
                ) : notFound ? (
                    <p className="text-sm text-gray-600">There is no multi-vehicle invoice {number}.</p>
                ) : (
                    // Keyed by batch, its status and its lines' job cards, not by its updated_at:
                    // saving raises job cards for unlinked lines (MAIN-223) and cancelling
                    // releases links, both outside the form, so the form reloads to show them.
                    <BatchForm key={batch ? batchFormKey(batch) : 'new'} batch={isNew ? null : batch} />
                )}
            </div>
        </div>
    )
}


/** Changes whenever saving or cancelling changes the lines' job cards outside the form. */
function batchFormKey(batch) {
    const links = (batch.vehicles ?? []).map(v => `${v.id}:${v.job_card_id ?? ''}`).join(',')
    return `${batch.id}-${batch.status}-${links}`
}

function BatchForm({ batch }) {
    const toast = useToast()
    const navigate = useNavigate()
    const { userProfile } = useAuth()
    const save = useSaveBatchService()
    const { data: suppliers = [] } = useApprovedSuppliers()
    const { data: sites = [] } = useActiveSites()
    const { data: vehicles = [] } = useVehicles({ active: 'active' })
    const { data: parts = [] } = useParts()
    const { data: partUnits = [] } = usePartUnits()
    const todayStr = todayLocal()

    const [supplierId, setSupplierId] = useState(batch?.supplier_id ?? '')
    const [invoiceUrl, setInvoiceUrl] = useState(batch?.invoice_url ?? '')
    // Required, and empty on a new invoice (MAIN-161): every vehicle must belong to it.
    const [billedTo, setBilledTo] = useState(batch?.billed_to ?? '')
    // MAIN-232: a new invoice's Approved Amount follows the bill, its Advance starts at ₹0.00
    // and maintenance's status at Approved.
    const [invoiceForm, setInvoiceForm] = useState(batch?.invoice ? invoiceFormFromRow(batch.invoice) : EMPTY_MVI_INVOICE_FORM)
    // MAIN-226: when the work was done; every work item the invoice raises takes it.
    const [activityTime, setActivityTime] = useState(timeFromRow(batch?.activity_time))
    // The vehicle rows. A row is shown while a bill line names it (MAIN-234); one added with
    // "+ another type of work", or every row of an invoice saved before bill lines, is
    // `pinned` so it shows until it is removed.
    const savedHasLines = Array.isArray(batch?.invoice?.invoice_lines)
    const [rows, setRows] = useState(
        () => (batch?.vehicles ?? []).map(v => newLine({
            key: v.id,
            id: v.id,
            vehicle_number: v.vehicle_number,
            site: v.site ?? '',
            work_type: v.work_type ?? '',
            work_type_other: v.work_type_other ?? '',
            job_card_id: v.job_card_id ?? '',
            linked_job_card: v.linked_job_card,
            odometer: v.odometer != null ? String(v.odometer) : '',
            issue_category: v.issue_category ?? '',
            location_id: v.location_id ?? '',
            pinned: !savedHasLines,
        })),
    )
    const [showErrors, setShowErrors] = useState(false)
    const [saveError, setSaveError] = useState(null)
    // A rejected invoice is saved only by resubmitting it (MAIN-120), with an optional
    // note to finance.
    const [resubmitNote, setResubmitNote] = useState('')

    const { data: jobCards = [] } = useOutsourceJobCardsForVehicles(rows.map(l => l.vehicle_number))
    const { data: siteWorkshops = [] } = useSiteWorkshops()
    const { data: workshops = [] } = useWorkshopLocations()

    const isExec = EXEC_ROLES.includes(userProfile?.role)
    // Once finance has accepted the invoice it is in the supplier ledger (MAIN-118).
    const lockedByFinance = isLockedByFinance(batch?.invoice)
    const cancelled = batch?.status === 'Cancelled'
    const rejected = isRejectedInvoice(batch?.invoice)
    if (batch && (!isExec || lockedByFinance || cancelled)) {
        return <BatchReadOnly batch={batch} lockedByFinance={isExec && lockedByFinance && !cancelled} />
    }

    // ── The vehicles the bill lines name (MAIN-234) ──
    const billLines = filledLines(invoiceForm.lines)
    const named = new Set(billLines.flatMap(l => l.vehicles ?? []))
    // In registration order, as the database lists them, so a leftover paisa goes to the
    // same vehicle on the screen and when saved.
    const visibleRows = rows
        .filter(r => named.has(r.key) || r.pinned)
        .map((r, i) => ({ r, i }))
        .sort((a, b) => (a.r.vehicle_number < b.r.vehicle_number ? -1 : a.r.vehicle_number > b.r.vehicle_number ? 1 : a.i - b.i))
        .map(x => x.r)
    const rowKeys = visibleRows.map(r => r.key)
    const rowByKey = new Map(rows.map(r => [r.key, r]))
    const rowsOfVehicle = reg => visibleRows.filter(r => r.vehicle_number === reg)
    const rowLabel = key => {
        const r = rowByKey.get(key)
        if (!r) return 'Removed'
        return rowsOfVehicle(r.vehicle_number).length > 1 ? `${r.vehicle_number} · ${r.work_type ? workTypeLabel(r) : 'work?'}` : r.vehicle_number
    }

    // Each vehicle's Amount, worked out from the lines after the agreed discount.
    const totals = invoiceTotals(invoiceForm)
    const applied = applyAgreed(invoiceForm)
    const shareLines = filledLines(applied.lines).map(l => ({
        description: l.type === 'part' ? (l.description || 'Part') : (l.description || lineTypeLabel(l.type)),
        total: lineFinalPaise(l)?.total ?? 0,
        vehicles: (l.vehicles ?? []).filter(k => rowKeys.includes(k)),
        allVehicles: l.allVehicles,
    }))
    const roundOffPaise = Number.isNaN(totals.roundOff) ? 0 : totals.roundOff
    // Only vehicles a bill line names share the bill; a row just added with "+ another type
    // of work" gets its Amount once a line picks it (until then it can't be saved).
    const allLine = billLines.some(l => l.allVehicles)
    const shareKeys = rowKeys.filter(k => allLine || named.has(k))
    const amounts = applied.ok ? vehicleShares(shareLines, roundOffPaise, shareKeys) : new Map()
    const sharedTotal = [...amounts.values()].reduce((a, b) => a + b, 0)

    // A Part line counted in whole numbers shares only evenly (decision D1/D3).
    const partById = new Map(parts.map(p => [p.id, p]))
    const lineProblems = line => {
        if (line.type !== 'part' || !line.partId) return {}
        const part = partById.get(line.partId)
        const unit = part?.unit ?? line.unit
        const count = line.allVehicles ? rowKeys.length : (line.vehicles ?? []).length
        const problem = wholeUnitProblem({
            quantity: line.quantity,
            unit,
            label: partLabel(part?.name ?? line.description, part?.part_code ?? line.partCode),
            countedWhole: unitCountedWhole(unit, partUnits),
            vehicleCount: count,
        })
        return problem ? { vehicles: problem } : {}
    }

    const invoiceErrs = validateInvoiceForm(invoiceForm, todayStr, { lines: true, vehicles: true, lineProblems })
    const activityTimeErr = activityTimeError(invoiceForm.dateOfActivity, activityTime)
    const errors = {
        ...(supplierId ? {} : { supplier: 'Required' }),
        ...(invoiceUrl ? {} : { invoiceUrl: 'Upload the invoice' }),
        ...(billedTo ? {} : { billedTo: 'Required' }),
    }

    // What each vehicle row still lacks. The database checks the same things.
    const isOther = line => line.work_type === OTHER_WORK_TYPE
    const lacksWork = line => !line.work_type || (isOther(line) && !line.work_type_other.trim())
    // MAIN-223: a line whose job card the app raises needs a category for Other work, and
    // a workshop when its site has none in Workshop Hub Mapping.
    const batchId = batch?.id ?? null
    const siteNameById = new Map(sites.map(s => [s.id, s.name]))
    const mappedSites = new Set(siteWorkshops.map(m => siteNameById.get(m.site_id)).filter(Boolean))
    const lacksCategory = line => !!categoryError(line, batchId)
    const lacksWorkshop = line => !!workshopError(line, batchId, mappedSites, visibleRows)
    // A vehicle may have one row per standard work type; Other repeats freely.
    const duplicateKeys = new Set()
    const seen = new Map()
    for (const line of visibleRows) {
        if (!line.work_type || isOther(line)) continue
        const k = `${line.vehicle_number}|${line.work_type}`
        if (seen.has(k)) { duplicateKeys.add(seen.get(k)); duplicateKeys.add(line.key) }
        else seen.set(k, line.key)
    }
    // Vehicles of the other company (MAIN-161), checked as the database does.
    const companyOf = new Map(vehicles.map(v => [v.registration_number, v.company]))
    const wrongCompany = wrongCompanyLines({
        lines: visibleRows,
        billedTo,
        savedBilledTo: batch?.billed_to,
        savedVehicles: new Map((batch?.vehicles ?? []).map(v => [v.id, v.vehicle_number])),
        companyOf,
    })
    const onNoLine = visibleRows.filter(r => !named.has(r.key) && !billLines.some(l => l.allVehicles))
    const problems = {
        company: wrongCompany.size,
        work: visibleRows.filter(lacksWork).length,
        site: visibleRows.filter(l => !l.site).length,
        category: visibleRows.filter(lacksCategory).length,
        workshop: visibleRows.filter(lacksWorkshop).length,
        odometer: visibleRows.filter(l => odometerError(l.odometer)).length,
        duplicate: duplicateKeys.size,
        noLine: onNoLine.length,
    }
    const rowsReady = visibleRows.length > 0 && Object.values(problems).every(n => n === 0)
        && applied.ok && !Number.isNaN(totals.approved) && sharedTotal === totals.approved
    const isValid = Object.keys(invoiceErrs).length === 0 && !activityTimeErr && Object.keys(errors).length === 0 && rowsReady

    // Each vehicle's current site links. A row's site is fixed when its vehicle has one
    // site and a choice among them when it has several; the database only requires that
    // one is set, since these links are rebuilt nightly and a vehicle can move after the work.
    const vehicleSites = new Map(vehicles.map(v => [v.registration_number, (v.vehicle_sites ?? []).map(s => s.site_name)]))
    const siteByName = new Map(sites.map(s => [s.name, s]))
    const siteOptionsFor = line => {
        const own = vehicleSites.get(line.vehicle_number) ?? []
        // A vehicle with no site links can be at any active site.
        const names = own.length > 0 ? own : sites.map(s => s.name)
        const options = names.map(name => ({ value: name, label: siteByName.has(name) ? formatSiteLabel(siteByName.get(name)) : name }))
        // A saved site the vehicle has since moved away from stays selectable, so the row
        // still shows it and the invoice can be saved without re-choosing.
        if (line.site && !names.includes(line.site)) {
            options.unshift({ value: line.site, label: `${line.site} (former site)` })
        }
        return options
    }
    const unassignedVehicles = new Set(vehicles.filter(isUnassignedVehicle).map(v => v.registration_number))

    // The bill lines' Vehicles pick: every active vehicle of the Billed to company, in
    // registration order — one entry per row for a vehicle already on the invoice — so
    // nothing moves as vehicles are ticked. A vehicle finance has not assigned (MAIN-155), or
    // one of the other company (MAIN-161), isn't offered; one already on the invoice stays,
    // and its row says what is wrong.
    const vehiclePick = {
        options: () => {
            if (!billedTo) return [{ value: 'veh:', label: 'Choose Billed to first', disabled: true }]
            const regs = new Set(vehicles.map(v => v.registration_number))
            // A row whose vehicle has since left the active list keeps its place on top.
            const gone = visibleRows.filter(r => !regs.has(r.vehicle_number))
            return [
                ...gone.map(r => ({ value: r.key, label: rowLabel(r.key), badge: r.site || undefined })),
                ...vehicles.flatMap(v => {
                    const own = rowsOfVehicle(v.registration_number)
                    if (own.length > 0) return own.map(r => ({ value: r.key, label: rowLabel(r.key), badge: r.site || undefined }))
                    // Only the Billed to company's vehicles are offered (MAIN-234).
                    if (isUnassignedVehicle(v) || v.company !== billedTo) return []
                    return [{
                        value: `veh:${v.registration_number}`,
                        label: v.registration_number,
                        badge: v.vehicle_sites?.map(x => x.site_name).join(', ') || undefined,
                    }]
                }),
            ]
        },
        labelOf: rowLabel,
        // A vehicle not yet on the invoice gets its row; one dropped earlier gets its old row
        // back, with what was chosen on it.
        resolve: value => {
            if (!value.startsWith('veh:')) return value
            const reg = value.slice(4)
            if (!reg) return null
            const earlier = rows.find(r => r.vehicle_number === reg && !visibleRows.includes(r))
            if (earlier) return earlier.key
            const own = vehicleSites.get(reg) ?? []
            const row = newLine({ vehicle_number: reg, site: own.length === 1 ? own[0] : '' })
            setRows(prev => [...prev, row])
            return row.key
        },
    }

    const setLine = (key, fields) => setRows(prev => prev.map(l => (l.key === key ? { ...l, ...fields } : l)))
    // Removing a vehicle takes it off every bill line; a line left with none says so.
    const removeLine = key => {
        const reg = rowByKey.get(key)?.vehicle_number
        setRows(prev => prev.filter(l => l.key !== key))
        setInvoiceForm(f => ({
            ...f,
            lines: f.lines.map(l => {
                if (!(l.vehicles ?? []).includes(key)) return l
                const left = l.vehicles.filter(k => k !== key)
                return { ...l, vehicles: left, removedVehicle: left.length === 0 && !l.allVehicles ? reg : null }
            }),
        }))
    }
    const addWorkType = row => {
        const own = vehicleSites.get(row.vehicle_number) ?? []
        setRows(prev => [...prev, newLine({ vehicle_number: row.vehicle_number, site: row.site || (own.length === 1 ? own[0] : ''), pinned: true })])
    }

    const handleSave = async () => {
        setSaveError(null)
        if (!isValid) {
            setShowErrors(true)
            return
        }
        try {
            const savedNumber = await save.mutateAsync({
                batchId: batch?.id,
                batch: { supplier_id: supplierId, invoice_url: invoiceUrl, billed_to: billedTo, activity_time: activityTime },
                invoice: {
                    ...invoiceFormToRow(invoiceForm, { lines: true, vehicles: true }),
                    ...(rejected ? { resubmit: true, resubmit_note: resubmitNote.trim() || null } : {}),
                },
                lines: visibleRows.map(l => ({
                    id: l.id,
                    key: l.key,
                    vehicle_number: l.vehicle_number,
                    site: l.site,
                    work_type: l.work_type,
                    work_type_other: isOther(l) ? l.work_type_other.trim() : null,
                    issue_category: isOther(l) && raisesWork(l, batchId) ? (l.issue_category || null) : null,
                    odometer: l.odometer.trim() || null,
                    location_id: l.location_id || null,
                    job_card_id: l.job_card_id || null,
                })),
            })
            // The form reloads with the raised tickets and job cards (MAIN-223), so the
            // confirmation is a message that outlives it.
            if (batch) toast.success(`${formatBatchNumber(batch.batch_number)} ${rejected ? 'resubmitted to finance' : 'saved'}.`)
            else {
                // Same pattern as a new ticket: confirm, then back to the list (MAIN-126).
                toast.success(`Multi-vehicle invoice ${formatBatchNumber(savedNumber)} submitted successfully!`)
                navigate('/invoices', { replace: true })
            }
        } catch (e) {
            setSaveError(e.message)
        }
    }

    return (
        <>
            <h1 className="text-xl font-bold text-gray-900">
                {batch ? `Multi-vehicle invoice ${formatBatchNumber(batch.batch_number)}` : 'New multi-vehicle invoice'}
            </h1>
            <p className="text-sm text-gray-500 -mt-2">
                One vendor invoice covering several vehicles. Each vehicle gets a ticket and an outsourced job card, so its supervisor can rate the work. Link one that already exists, or leave it empty and one is raised when you save.
            </p>
            {rejected && (
                <p className="text-sm text-red-800 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
                    Rejected by finance: {batch.invoice.finance_remark || '—'}
                    <span className="block text-xs text-red-700 mt-0.5">
                        Correct it below and resubmit — the vendor, the bill lines, the vehicles, the invoice details or the file. Saving resubmits it to finance.
                    </span>
                </p>
            )}

            {/* ── Vendor ───────────────────────────────────────────────────── */}
            <section className="bg-white rounded-xl shadow-sm border border-gray-200 p-4">
                <label className="block text-xs font-medium text-gray-600 mb-1">
                    Vendor <span className="text-red-500">*</span>
                </label>
                <SearchableSelect
                    value={supplierId}
                    onChange={setSupplierId}
                    options={suppliers.map(s => ({ value: s.id, label: supplierLabel(s.entity_name, s.supplier_number) }))}
                    showAllOnFocus
                    placeholder="Search supplier or SUP code…"
                    error={showErrors && errors.supplier}
                />
                {showErrors && errors.supplier && <p className="text-xs text-red-600 mt-0.5">{errors.supplier}</p>}
                <div className="mt-3 sm:w-96">
                    <BilledToField
                        value={billedTo}
                        onChange={setBilledTo}
                        showError={showErrors}
                        hint="Every vehicle on this invoice must belong to this company."
                    />
                </div>
            </section>

            {/* ── Invoice details and bill lines (MAIN-234) ───────────────── */}
            <section className="bg-white rounded-xl shadow-sm border border-gray-200 p-4">
                <h2 className="text-sm font-semibold text-gray-600 uppercase tracking-wider mb-3">Invoice details</h2>
                <JobCardInvoiceFields
                    form={invoiceForm}
                    setForm={setInvoiceForm}
                    errors={invoiceErrs}
                    showErrors={showErrors}
                    todayStr={todayStr}
                    parts={parts}
                    idPrefix="mvi-invoice"
                    vehicles={vehiclePick}
                    activityTime={{ value: activityTime, onChange: setActivityTime, error: activityTimeErr }}
                    title="Bill lines"
                    intro="Type each line as it is printed on the supplier's bill, and pick the vehicles it is for."
                />
            </section>

            {/* ── Vehicles and work, filled in from the bill lines ─────────── */}
            <section className="bg-white rounded-xl shadow-sm border border-gray-200 p-4 space-y-3">
                <div>
                    <h2 className="text-sm font-semibold text-gray-600 uppercase tracking-wider">
                        Vehicles and work {visibleRows.length > 0 && <span className="text-gray-400 normal-case">({visibleRows.length})</span>}
                    </h2>
                    <p className="text-xs text-gray-500 mt-1">
                        A row appears when a vehicle is first picked on a bill line, and goes when no line names it. Site is filled in when the vehicle has one site; Type of work, Odometer and Job card are chosen here. Amount is worked out from the bill lines: each line's total after the discount is shared evenly between the vehicles it names, and the Round off evenly between all the vehicles, so they add up to the Approved Amount.
                    </p>
                </div>

                {visibleRows.length === 0 ? (
                    <p className={`text-xs ${showErrors ? 'text-red-600' : 'text-gray-400 italic'}`}>No vehicles yet — pick them on the bill lines above.</p>
                ) : (
                    <div className="overflow-x-auto">
                        <table className="min-w-full text-sm">
                            <thead>
                                <tr className="text-xs text-gray-500 uppercase tracking-wide">
                                    <th className="text-left font-medium py-1">Vehicle</th>
                                    <th className="text-left font-medium py-1 px-2">Site</th>
                                    <th className="text-left font-medium py-1 px-2">Type of work</th>
                                    <th className="text-right font-medium py-1 pl-2 pr-5">Odometer (km)</th>
                                    <th className="text-right font-medium py-1 px-2">Amount</th>
                                    <th className="text-left font-medium py-1 px-2">Job card</th>
                                    <th className="w-8" />
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-gray-100">
                                {visibleRows.map(line => {
                                    const amount = amounts.get(line.key)
                                    const own = vehicleSites.get(line.vehicle_number) ?? []
                                    const duplicate = duplicateKeys.has(line.key)
                                    const noLine = onNoLine.includes(line)
                                    return (
                                        <tr key={line.key} className="align-top">
                                            <td className="py-1.5 pt-3.5 font-mono text-gray-800 whitespace-nowrap">
                                                {line.vehicle_number}
                                                <button
                                                    type="button"
                                                    onClick={() => addWorkType(line)}
                                                    className="block font-sans text-xs text-blue-600 hover:underline mt-0.5"
                                                >
                                                    + another type of work
                                                </button>
                                                {wrongCompany.has(line.key) && (
                                                    <p className="font-sans text-xs text-red-600 whitespace-normal max-w-[12rem]">
                                                        {companyShortLabel(companyOf.get(line.vehicle_number))} vehicle — remove it or change Billed to
                                                    </p>
                                                )}
                                                {unassignedVehicles.has(line.vehicle_number) && (
                                                    <p className="font-sans text-xs text-red-600 whitespace-normal max-w-[12rem]">
                                                        {unassignedVehicleMessage(line.vehicle_number)}
                                                    </p>
                                                )}
                                                {noLine && (
                                                    <p className="font-sans text-xs text-red-600 whitespace-normal max-w-[12rem]">
                                                        {line.vehicle_number} is on no bill line. Pick it on a bill line, or remove it.
                                                    </p>
                                                )}
                                            </td>
                                            <td className="py-1.5 px-2">
                                                <div className="w-44">
                                                    {own.length === 1 && (!line.site || line.site === own[0]) ? (
                                                        // The vehicle's only site, filled in and not editable.
                                                        <span className="block pt-2 text-sm text-gray-700" title="This vehicle is linked to one site">
                                                            {line.site || own[0]}
                                                        </span>
                                                    ) : (
                                                        <CustomSelect
                                                            value={line.site}
                                                            onChange={site => setLine(line.key, { site })}
                                                            options={siteOptionsFor(line)}
                                                            placeholder="Select site…"
                                                            error={showErrors && !line.site}
                                                            compact
                                                        />
                                                    )}
                                                    {siteNeedsWorkshop(line.site, mappedSites) && needsNewCard(line, batchId, visibleRows) && (
                                                        <div className="mt-1 space-y-0.5">
                                                            <CustomSelect
                                                                value={line.location_id}
                                                                onChange={location_id => setLine(line.key, { location_id })}
                                                                options={workshops.map(w => ({ value: w.id, label: w.name }))}
                                                                placeholder="Choose workshop"
                                                                error={showErrors && lacksWorkshop(line)}
                                                                compact
                                                            />
                                                            {lacksWorkshop(line) && (
                                                                <p className={`text-xs ${showErrors ? 'text-red-600' : 'text-gray-500'}`}>
                                                                    {workshopError(line, batchId, mappedSites, visibleRows)}
                                                                </p>
                                                            )}
                                                        </div>
                                                    )}
                                                </div>
                                            </td>
                                            <td className="py-1.5 px-2 min-w-[10rem] space-y-1">
                                                <CustomSelect
                                                    value={line.work_type}
                                                    onChange={work_type => setLine(line.key, { work_type })}
                                                    options={WORK_TYPE_OPTIONS}
                                                    placeholder="Select work…"
                                                    error={(showErrors && !line.work_type) || duplicate}
                                                    compact
                                                />
                                                {isOther(line) && (
                                                    <input
                                                        type="text"
                                                        value={line.work_type_other}
                                                        maxLength={100}
                                                        onChange={e => setLine(line.key, { work_type_other: e.target.value })}
                                                        placeholder="What was done?"
                                                        aria-label={`Work done on ${line.vehicle_number}`}
                                                        className={`${inputClass(showErrors && !line.work_type_other.trim(), 'py-1.5')} text-xs`}
                                                    />
                                                )}
                                                {isOther(line) && raisesWork(line, batchId) && (
                                                    <>
                                                        <CustomSelect
                                                            value={line.issue_category}
                                                            onChange={issue_category => setLine(line.key, { issue_category })}
                                                            options={ISSUE_CATEGORIES.map(c => ({ value: c, label: c }))}
                                                            placeholder="Category"
                                                            error={showErrors && lacksCategory(line)}
                                                            compact
                                                        />
                                                        {showErrors && lacksCategory(line) && (
                                                            <p className="text-xs text-red-600">{categoryError(line, batchId)}</p>
                                                        )}
                                                    </>
                                                )}
                                                {duplicate && <p className="text-xs text-red-600">Already on this invoice for this vehicle</p>}
                                            </td>
                                            <td className="py-1.5 px-2 min-w-[6.5rem]">
                                                <input
                                                    type="text"
                                                    inputMode="numeric"
                                                    value={line.odometer}
                                                    onChange={e => setLine(line.key, { odometer: e.target.value })}
                                                    placeholder="Optional"
                                                    aria-label={`Odometer for ${line.vehicle_number}`}
                                                    className={`${inputClass(!!odometerError(line.odometer), 'py-1')} text-right mt-1`}
                                                />
                                                {odometerError(line.odometer) && (
                                                    <p className="text-xs text-red-600 text-right">{odometerError(line.odometer)}</p>
                                                )}
                                            </td>
                                            <td className="py-1.5 px-2 text-right text-gray-800 whitespace-nowrap pt-3.5">
                                                {amount != null ? (
                                                    <span className="inline-flex items-center gap-1">
                                                        {fmtPaise(amount)}
                                                        <FormulaTip
                                                            title={`${line.vehicle_number}: how its Amount was worked out`}
                                                            text={shareExplanation(line.key, shareLines, roundOffPaise, shareKeys, amount)}
                                                        />
                                                    </span>
                                                ) : '—'}
                                            </td>
                                            <td className="py-1.5 px-2 min-w-[15rem]">
                                                {line.job_card_id && raisesWork(line, batchId) ? (
                                                    <RaisedLinks line={line} issue={batch?.raisedByLine?.[line.id]} />
                                                ) : (
                                                    <JobCardPicker
                                                        line={line}
                                                        jobCards={jobCards}
                                                        onChange={job_card_id => setLine(line.key, { job_card_id })}
                                                    />
                                                )}
                                            </td>
                                            <td className="py-1.5 pt-3 pl-2">
                                                <button
                                                    type="button"
                                                    onClick={() => removeLine(line.key)}
                                                    aria-label={`Remove ${line.vehicle_number}`}
                                                    className="p-1 rounded text-gray-400 hover:text-red-600 hover:bg-red-50"
                                                >
                                                    <XMarkIcon className="w-4 h-4" />
                                                </button>
                                            </td>
                                        </tr>
                                    )
                                })}
                            </tbody>
                        </table>
                    </div>
                )}

                {visibleRows.length > 0 && (
                    <VehiclesTotal shared={sharedTotal} approved={totals.approved} problems={problems} worked={applied.ok} />
                )}
            </section>

            <section className="bg-white rounded-xl shadow-sm border border-gray-200 p-4">
                <h2 className="text-sm font-semibold text-gray-600 uppercase tracking-wider mb-3">Invoice</h2>
                <DocumentUpload
                    label=""
                    required
                    value={invoiceUrl}
                    onChange={url => setInvoiceUrl(url || '')}
                    accept=".pdf,.jpg,.jpeg,.png"
                />
                {showErrors && errors.invoiceUrl && <p className="mt-2 text-xs text-red-600">{errors.invoiceUrl}</p>}
            </section>

            {rejected && (
                <section className="bg-white rounded-xl shadow-sm border border-gray-200 p-4">
                    <label htmlFor="resubmit-note" className="block text-sm font-semibold text-gray-600 uppercase tracking-wider mb-2">
                        Note to finance <span className="text-gray-400 normal-case font-normal">(optional)</span>
                    </label>
                    <textarea
                        id="resubmit-note"
                        rows={2}
                        value={resubmitNote}
                        onChange={e => setResubmitNote(e.target.value)}
                        className="w-full text-sm border border-gray-300 rounded-lg px-3 py-2 focus:outline-none focus:ring-2 focus:ring-blue-500"
                    />
                </section>
            )}

            {saveError && <p className="text-sm text-red-600">{saveError}</p>}

            <button
                type="button"
                onClick={handleSave}
                disabled={save.isPending || !rowsReady}
                className="w-full py-3 rounded-xl text-sm font-semibold text-white bg-blue-600 hover:bg-blue-700 disabled:bg-gray-300 disabled:cursor-not-allowed"
            >
                {save.isPending ? 'Saving…' : rejected ? 'Resubmit to finance' : batch ? 'Save changes' : 'Save multi-vehicle invoice'}
            </button>
            {!rowsReady && (
                <p className="text-xs text-gray-500 text-center -mt-2">
                    Save is enabled once every vehicle belongs to the company billed, every bill line is complete and names its vehicles, every vehicle has a site, a type of work (and a category for Other, and a workshop where the site has none), and the amounts add up.
                </p>
            )}

            {batch && <CancelInvoice batch={batch} />}
        </>
    )
}

/**
 * Cancelling a multi-vehicle invoice, with a required reason (MAIN-112). Only offered
 * while finance has not accepted it — the page is read-only after that. It deletes the
 * tickets and job cards the invoice raised and releases the ones the exec linked; it is
 * refused while a supervisor has rated any of that work, and can't be undone (MAIN-223).
 */
function CancelInvoice({ batch }) {
    const cancel = useCancelBatchService()
    const [open, setOpen] = useState(false)
    const [reason, setReason] = useState('')
    const [error, setError] = useState(null)

    const handleCancel = async () => {
        setError(null)
        try {
            await cancel.mutateAsync({ batchId: batch.id, reason: reason.trim() })
        } catch (e) {
            setError(e.message)
        }
    }

    if (!open) {
        return (
            <div className="text-center">
                <button
                    type="button"
                    onClick={() => setOpen(true)}
                    className="text-sm text-red-600 hover:underline"
                >
                    Cancel this invoice…
                </button>
            </div>
        )
    }

    return (
        <section className="bg-white rounded-xl shadow-sm border border-red-200 p-4 space-y-2">
            <h2 className="text-sm font-semibold text-red-700">Cancel {formatBatchNumber(batch.batch_number)}</h2>
            <p className="text-xs text-gray-600">
                The invoice stays in the list, marked Cancelled, and can no longer be edited or restored. The tickets and job
                cards raised from it are deleted. Job cards you linked yourself are kept and only detached from the invoice.
            </p>
            <textarea
                value={reason}
                onChange={e => setReason(e.target.value)}
                rows={2}
                maxLength={500}
                placeholder="Reason for cancelling (required)"
                aria-label="Reason for cancelling"
                className={inputClass(false)}
            />
            {error && <p className="text-xs text-red-600">{error}</p>}
            <div className="flex gap-2 justify-end">
                <button
                    type="button"
                    onClick={() => { setOpen(false); setReason(''); setError(null) }}
                    className="text-sm px-3 py-1.5 rounded-lg border border-gray-300 text-gray-700 hover:bg-gray-50"
                >
                    Keep invoice
                </button>
                <button
                    type="button"
                    onClick={handleCancel}
                    disabled={!reason.trim() || cancel.isPending}
                    className="text-sm px-3 py-1.5 rounded-lg bg-red-600 text-white hover:bg-red-700 disabled:opacity-40 disabled:cursor-not-allowed"
                >
                    {cancel.isPending ? 'Cancelling…' : 'Cancel invoice'}
                </button>
            </div>
        </section>
    )
}

/**
 * The ticket and job card this invoice raised for a line (MAIN-223), with whether the
 * supervisor has rated the work yet — a rated line can't be changed or removed.
 */
function RaisedLinks({ line, issue }) {
    const card = line.linked_job_card
    return (
        <div className="pt-1.5 text-sm leading-snug">
            {issue?.ticket?.ticket_number && (
                <>
                    <Link to={`/tickets/${issue.ticket.ticket_number}`} className="text-blue-600 hover:underline">
                        Ticket {issue.ticket.ticket_number}
                    </Link>
                    {' · '}
                </>
            )}
            <Link to={`/job-cards/${card.job_card_number}`} className="text-blue-600 hover:underline">
                JC-{card.job_card_number}
            </Link>
            <p className={`text-xs ${issue?.rating ? 'text-green-700' : 'text-gray-500'}`}>{raisedStatusText(issue)}</p>
        </div>
    )
}

/**
 * An existing outsourced job card the exec links a line to — optional: left empty, saving
 * raises one (MAIN-223). Offers that vehicle's open cards and those completed in the last
 * 60 days, searchable by number or by issue text; a saved link outside that window is
 * kept as an option so the line still shows it.
 */
function JobCardPicker({ line, jobCards, onChange }) {
    const options = jobCards
        .filter(c => c.vehicle_number === line.vehicle_number)
        // Open (and invoice-pending) cards first, newest first within each.
        .sort((a, b) => (a.status === 'Completed') - (b.status === 'Completed'))
        .map(c => ({
            value: c.id,
            label: `#${c.job_card_number} · ${c.status}`,
            badge: c.status === 'Completed' ? `closed ${fmtDate(c.completed_at)}` : `opened ${fmtDate(c.created_at)}`,
            searchText: (c.issues ?? []).map(i => `${i.category ?? ''} ${i.description ?? ''}`).join(' '),
        }))
    if (line.job_card_id && !options.some(o => o.value === line.job_card_id) && line.linked_job_card) {
        options.unshift({
            value: line.job_card_id,
            label: `#${line.linked_job_card.job_card_number} · ${line.linked_job_card.status}`,
        })
    }

    if (options.length === 0) {
        return (
            <p className="text-xs pt-1.5 text-gray-400 italic">
                No outsourced job card for this vehicle — one is raised when you save
            </p>
        )
    }

    return (
        <SearchableSelect
            value={line.job_card_id}
            onChange={onChange}
            options={options}
            showAllOnFocus
            pinnedOption={line.job_card_id ? { value: '', label: 'No job card — raise a new one' } : null}
            placeholder="Optional — leave empty to raise a new one"
            compact
        />
    )
}

/**
 * The vehicles' Amounts against the Approved Amount (MAIN-232). They always add up once
 * every bill line names its vehicles; until then the rest is still to share. What the rows
 * still lack is named first.
 */
function VehiclesTotal({ shared, approved, problems, worked }) {
    const plural = n => `${n} vehicle${n === 1 ? '' : 's'}`
    const need = (n, what) => <span className="text-amber-700">{plural(n)} need{n === 1 ? 's' : ''} {what}</span>
    let status
    if (problems.company > 0) status = <span className="text-red-600">{plural(problems.company)} of the other company</span>
    else if (problems.duplicate > 0) status = <span className="text-red-600">The same vehicle has the same work twice</span>
    else if (problems.noLine > 0) status = <span className="text-red-600">{plural(problems.noLine)} on no bill line</span>
    else if (problems.work > 0) status = need(problems.work, 'a type of work')
    else if (problems.site > 0) status = need(problems.site, 'a site')
    else if (problems.category > 0) status = need(problems.category, 'a category')
    else if (problems.workshop > 0) status = need(problems.workshop, 'a workshop')
    else if (problems.odometer > 0) status = need(problems.odometer, 'a whole-km odometer')
    else if (!worked || !Number.isFinite(approved)) status = <span className="text-gray-500">Worked out once the bill lines and the Approved Amount are complete</span>
    else if (shared === approved) status = <span className="text-green-700">✓ Vehicles add up to the approved {fmtPaise(approved)}.</span>
    else status = <span className="text-amber-700">Vehicles add up to {fmtPaise(shared)} of {fmtPaise(approved)} approved. {fmtPaise(approved - shared)} still to share.</span>

    return <div className="border-t border-gray-100 pt-2 text-sm text-right">{status}</div>
}

function BatchReadOnly({ batch, lockedByFinance }) {
    // MAIN-234: an invoice with bill lines shows them, and each vehicle's worked-out Amount.
    const hasBill = Array.isArray(batch.invoice?.invoice_lines)
    const rowsOf = reg => batch.vehicles.filter(v => v.vehicle_number === reg)
    const vehicleLabel = key => {
        const v = batch.vehicles.find(x => x.id === key)
        if (!v) return 'Removed'
        return rowsOf(v.vehicle_number).length > 1 ? `${v.vehicle_number} · ${workTypeLabel(v)}` : v.vehicle_number
    }
    return (
        <>
            <h1 className="text-xl font-bold text-gray-900 flex items-center gap-2">
                Multi-vehicle invoice {formatBatchNumber(batch.batch_number)}
                {batch.status === 'Cancelled' && (
                    <span className="px-2 py-0.5 rounded text-xs font-semibold bg-red-100 text-red-700">Cancelled</span>
                )}
            </h1>
            {batch.status === 'Cancelled' && (
                <p className="text-sm text-red-800 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
                    Cancelled{batch.cancelled_at && ` on ${fmtDate(batch.cancelled_at)}`}. Reason: {batch.cancel_reason}
                    <span className="block text-xs text-red-700 mt-0.5">It cannot be edited or restored. The invoice history shows who cancelled it.</span>
                </p>
            )}
            {lockedByFinance && (
                <p className="text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
                    Finance has accepted this invoice, so it can no longer be edited or cancelled.
                    To change it, finance must first move it back to Hold; if it has been paid, that payment has to be cancelled first.
                </p>
            )}

            <section className="bg-white rounded-xl shadow-sm border border-gray-200 p-4">
                <div className="flex flex-wrap gap-x-10 gap-y-3">
                    <div>
                        <p className="text-xs text-gray-500 mb-0.5">Vendor</p>
                        <p className="text-sm font-medium text-gray-900">{batch.supplier ? <SupplierName name={batch.supplier.entity_name} number={batch.supplier.supplier_number} /> : '—'}</p>
                    </div>
                    <div>
                        <p className="text-xs text-gray-500 mb-0.5">Billed to</p>
                        <p className="text-sm font-medium text-gray-900">{companyLabel(batch.billed_to)}</p>
                    </div>
                </div>
            </section>

            <section className="bg-white rounded-xl shadow-sm border border-gray-200 p-4">
                <h2 className="text-sm font-semibold text-gray-600 uppercase tracking-wider mb-3">
                    Vehicles and work <span className="text-gray-400 normal-case">({batch.vehicles.length})</span>
                </h2>
                <div className="overflow-x-auto">
                    <table className="min-w-full text-sm">
                        <thead>
                            <tr className="text-xs text-gray-500 uppercase tracking-wide">
                                <th className="text-left font-medium py-1">Vehicle</th>
                                <th className="text-left font-medium py-1 px-2">Site</th>
                                <th className="text-left font-medium py-1 px-2">Type of work</th>
                                {!hasBill && <th className="text-right font-medium py-1 px-2">Rate × Qty</th>}
                                <th className="text-right font-medium py-1 px-2">Amount</th>
                                <th className="text-left font-medium py-1 px-2">Job card</th>
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-gray-100">
                            {batch.vehicles.map(v => (
                                <tr key={v.id}>
                                    <td className="py-1.5">
                                        <Link to={`/vehicles/${encodeURIComponent(v.vehicle_number)}`} className="font-mono text-blue-600 hover:underline">
                                            {v.vehicle_number}
                                        </Link>
                                    </td>
                                    <td className="py-1.5 px-2 text-gray-700">{v.site || '—'}</td>
                                    <td className="py-1.5 px-2 text-gray-700">{workTypeLabel(v)}</td>
                                    {!hasBill && (
                                        <td className="py-1.5 px-2 text-right text-gray-600 whitespace-nowrap">
                                            {v.rate != null ? `${fmtMoney(v.rate)} × ${v.quantity}` : '—'}
                                        </td>
                                    )}
                                    <td className="py-1.5 px-2 text-right text-gray-800">{fmtMoney(v.amount)}</td>
                                    <td className="py-1.5 px-2">
                                        {v.linked_job_card?.source_batch_service_id === batch.id ? (
                                            <RaisedLinks line={v} issue={batch.raisedByLine?.[v.id]} />
                                        ) : v.linked_job_card ? (
                                            <Link to={`/job-cards/${v.linked_job_card.job_card_number}`} className="text-blue-600 hover:underline">
                                                #{v.linked_job_card.job_card_number}
                                            </Link>
                                        ) : '—'}
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            </section>

            <section className="bg-white rounded-xl shadow-sm border border-gray-200 p-4">
                <h2 className="text-sm font-semibold text-gray-600 uppercase tracking-wider mb-3">Invoice Details</h2>
                {hasBill ? (
                    <JobCardInvoiceReadOnly invoice={batch.invoice} vehicleLabel={vehicleLabel} activityTime={timeFromRow(batch.activity_time) || null} />
                ) : (
                    <InvoiceDetailsReadOnly invoice={batch.invoice} gst activityTime={batch.activity_time ?? null} />
                )}
            </section>

            <section className="bg-white rounded-xl shadow-sm border border-gray-200 p-4">
                <h2 className="text-sm font-semibold text-gray-600 uppercase tracking-wider mb-3">Invoice</h2>
                <a
                    href={batch.invoice_url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 text-sm text-blue-600 hover:underline"
                >
                    View uploaded invoice →
                </a>
            </section>
        </>
    )
}

/**
 * `/batch-invoices/:id` — links made before multi-vehicle invoices had MVI numbers —
 * forwards to the numbered page.
 */
export function LegacyBatchRedirect() {
    const { id } = useParams()
    const isNew = id === 'new'
    const { data: batchNumber, isLoading } = useBatchNumberById(isNew ? null : id)
    if (isNew) return <Navigate to="/multi-vehicle-invoices/new" replace />
    if (isLoading) return <TicketDetailSkeleton />
    return <Navigate to={batchNumber ? batchPath(batchNumber) : '/invoices'} replace />
}

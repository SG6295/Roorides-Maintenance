import { useEffect, useRef, useState } from 'react'
import { useParams, useNavigate, useSearchParams, Link, Navigate } from 'react-router-dom'
import { todayLocal } from '../utils/datetime'
import { useAuth } from '../hooks/useAuth'
import {
    useBatchService,
    useBatchNumberById,
    useSaveBatchService,
    useCancelBatchService,
    useBatchScrap,
    useBatchFreshness,
} from '../hooks/useBatchServices'
import { useSiteWorkshops } from '../hooks/useSiteWorkshops'
import { useWorkshopLocations } from '../hooks/useWorkshopLocations'
import { workshopError, siteNeedsWorkshop, needsNewCard, raisedStatusText, odometerError } from '../utils/batchRaise'
import { useApprovedSuppliers } from '../hooks/useSuppliers'
import { useActiveSites } from '../hooks/useSites'
import { useVehicles } from '../hooks/useVehicles'
import Navigation from '../components/shared/Navigation'
import { TicketDetailSkeleton } from '../components/shared/LoadingSkeleton'
import SearchableSelect from '../components/shared/SearchableSelect'
import DocumentUpload from '../components/suppliers/DocumentUpload'
import { InvoiceDetailsReadOnly } from '../components/outsource-invoices/InvoiceDetailsFields'
import JobCardInvoiceFields, { JobCardInvoiceReadOnly } from '../components/outsource-invoices/JobCardInvoiceFields'
import {
    EMPTY_MVI_INVOICE_FORM,
    invoiceFormFromRow,
    invoiceFormToRow,
    resolveInvoiceForm,
    validateInvoiceForm,
} from '../components/outsource-invoices/invoiceForm'
import { applyAgreed, changeLine, filledLines, invoiceTotals } from '../utils/invoiceLines'
import { useParts } from '../hooks/useParts'
import { usePartUnits } from '../hooks/useInventory'
import { fmtMoney, fmtPaise, fmtDate } from '../components/outsource-invoices/format'
import { formatSiteLabel } from '../utils/siteLabel'
import { activityTimeError, timeFromRow } from '../utils/activityTime'
import { isUnassignedVehicle, companyLabel } from '../constants/vehicleCompanies'
import BilledToField from '../components/inventory/BilledToField'
import { wrongCompanyLines } from '../utils/batchCompany'
import { formatBatchNumber, batchPath, parseBatchNumber } from '../utils/batchNumber'
import { workTypeLabel } from '../constants/batchWorkTypes'
import { isLockedByFinance, isRejectedInvoice } from '../constants/outsourceInvoices'
import { useToast, useConfirm } from '../hooks/useFeedback'
import { supplierLabel } from '../utils/codeLabels'
import { SupplierName } from '../components/shared/CodeName'
import { linesForSave, linesFromSaved, newBillItem, newVehicleRow, rowsFromSaved, vehicleWorkText, workOut } from '../utils/batchForm'
import VehiclesSection from '../components/multi-vehicle/VehiclesSection'
import QuickCreateGrid from '../components/multi-vehicle/QuickCreateGrid'
import BillItemsTable from '../components/multi-vehicle/BillItemsTable'
import ScrapSection, { ScrapReadOnly } from '../components/multi-vehicle/ScrapSection'
import { removedNotes, scrapBlocks, scrapPayload, scrapProblems } from '../utils/batchScrap'
import { exclusionReasonLabel } from '../constants/scrapExclusion'
import {
    blankDraftState, readDraft, writeDraft, clearDraft, markSaved, savedKey, savedNumberFrom,
    filledInNote, CLEAR_FORM_CONFIRM, savedElsewhereMessage,
} from '../utils/mviDraft'
import { staleMessage } from '../utils/batchFreshness'
import { useTdsRates } from '../hooks/useTds'

const EXEC_ROLES = ['maintenance_exec', 'super_admin']
const SECTION = 'bg-white rounded-xl shadow-sm border border-gray-200 p-4'
const HEADING = 'text-sm font-semibold text-gray-600 uppercase tracking-wider'
const inputClass = hasError =>
    `w-full text-sm border rounded-lg px-3 py-2 focus:outline-none focus:ring-2 focus:ring-blue-500 ${hasError ? 'border-red-400' : 'border-gray-300'}`

/**
 * A multi-vehicle outsource invoice (MAIN-99): one vendor invoice covering work on many
 * vehicles. Since MAIN-235 the page goes Vendor → Invoice details → Vehicles (each picked
 * once, with its site) → Quick create job cards (each vehicle's Category, Severity,
 * Odometer and its quantity of every bill item) → Bill items (the bill's amounts, split
 * between the vehicles by quantity) → Invoice. Saving raises a ticket and an outsourced
 * job card for every vehicle, with one work item naming its bill items (MAIN-223), so the
 * site's supervisor can rate the work. `/multi-vehicle-invoices/new` creates one.
 * `/multi-vehicle-invoices/MVI-12` opens it read-only for everyone; exec and super admin
 * press Edit (`?edit=1`, also how Resubmit opens it) until finance accepts it or it is
 * cancelled, and Save or Discard changes returns to the read-only view (MAIN-235).
 */
export default function BatchServiceDetail() {
    const { number } = useParams()
    const isNew = number === 'new'
    const batchNumber = isNew ? null : parseBatchNumber(number)
    const [searchParams, setSearchParams] = useSearchParams()
    const editing = searchParams.get('edit') === '1'
    const { data: batch, isLoading, error, refetch } = useBatchService(batchNumber, { editing })
    // MAIN-239: Clear form starts the new invoice again from empty.
    const [resetCount, setResetCount] = useState(0)
    const setEditing = on => setSearchParams(prev => {
        const next = new URLSearchParams(prev)
        if (on) next.set('edit', '1')
        else next.delete('edit')
        return next
    }, { replace: true })

    if (!isNew && batchNumber && isLoading) return <TicketDetailSkeleton />
    const notFound = !isNew && (!batchNumber || batch === null)

    return (
        <div className="min-h-screen bg-gray-50">
            <Navigation breadcrumbs={[
                { label: 'Invoices', href: '/invoices' },
                { label: isNew ? 'New multi-vehicle invoice' : formatBatchNumber(batchNumber ?? number) },
            ]} />
            {/* Wide enough for the grid of vehicles and bill items (MAIN-235). */}
            <div className="max-w-[90rem] mx-auto px-4 sm:px-6 py-6 space-y-4">
                {error ? (
                    <p className="text-sm text-red-600">Could not load this invoice: {error.message}</p>
                ) : notFound ? (
                    <p className="text-sm text-gray-600">There is no multi-vehicle invoice {number}.</p>
                ) : (
                    // Keyed by batch, its status and its lines' job cards: saving raises job
                    // cards (MAIN-223) outside the form, so the form reloads to show them — and
                    // by Edit, so Discard changes leaves nothing behind.
                    <BatchForm
                        key={batch ? `${batchFormKey(batch)}-${editing}` : `new-${resetCount}`}
                        batch={isNew ? null : batch}
                        editing={isNew || editing}
                        setEditing={setEditing}
                        refetchBatch={refetch}
                        onReset={() => setResetCount(n => n + 1)}
                    />
                )}
            </div>
        </div>
    )
}

/** Changes whenever saving or cancelling changes the lines' job cards outside the form. */
function batchFormKey(batch) {
    const links = (batch.vehicles ?? []).map(v => `${v.id}:${v.job_card_id ?? ''}:${v.amount}`).join(',')
    return `${batch.id}-${batch.status}-${links}`
}

function BatchForm({ batch, editing, setEditing, refetchBatch, onReset }) {
    const toast = useToast()
    const confirm = useConfirm()
    const navigate = useNavigate()
    const { userProfile } = useAuth()
    const save = useSaveBatchService()
    const { data: suppliers = [] } = useApprovedSuppliers()
    const { data: tdsRates } = useTdsRates()
    const { data: sites = [] } = useActiveSites()
    const { data: vehicles = [] } = useVehicles({ active: 'active' })
    const { data: parts = [] } = useParts()
    const { data: partUnits = [] } = usePartUnits()
    const { data: siteWorkshops = [] } = useSiteWorkshops()
    const { data: workshops = [] } = useWorkshopLocations()
    const todayStr = todayLocal()
    const me = userProfile?.id

    // MAIN-239: a new invoice starts from what this person typed on this browser and
    // didn't save, if anything. Edit and Resubmit keep nothing (owner decision).
    const [draft] = useState(() => (batch ? null : readDraft(me)))
    const kept = draft?.state
    const [supplierId, setSupplierId] = useState(kept ? kept.supplierId : (batch?.supplier_id ?? ''))
    const [invoiceUrl, setInvoiceUrl] = useState(kept ? kept.invoiceUrl : (batch?.invoice_url ?? ''))
    // Required, and empty on a new invoice (MAIN-161): every vehicle must belong to it.
    const [billedTo, setBilledTo] = useState(kept ? kept.billedTo : (batch?.billed_to ?? ''))
    // MAIN-226: when the work was done; every work item the invoice raises takes it.
    const [activityTime, setActivityTime] = useState(kept ? kept.activityTime : timeFromRow(batch?.activity_time))
    // The vehicles, one row each, and the bill items naming them (MAIN-235).
    const [loaded] = useState(() => {
        if (kept) return { rows: kept.rows, form: kept.invoiceForm }
        const { rows, alias } = rowsFromSaved(batch)
        const form = batch?.invoice ? invoiceFormFromRow(batch.invoice) : EMPTY_MVI_INVOICE_FORM
        return { rows, form: { ...form, lines: linesFromSaved(batch?.invoice?.invoice_lines, alias, rows.map(r => r.key)) } }
    })
    const [rows, setRows] = useState(loaded.rows)
    // MAIN-232: a new invoice's Approved Amount follows the bill, its Advance starts at ₹0.00
    // and maintenance's status at Approved.
    const [invoiceForm, setInvoiceForm] = useState(loaded.form)
    const [copy, setCopyState] = useState(kept?.copy ?? { category: false, severity: false })
    const [showErrors, setShowErrors] = useState(false)
    const [saveError, setSaveError] = useState(null)
    // A rejected invoice is saved only by resubmitting it (MAIN-120), with an optional
    // note to finance.
    const [resubmitNote, setResubmitNote] = useState('')
    // MAIN-237: what was chosen in Scrap, per Part bill item, and the part defaults ticked.
    const [scrapChoices, setScrapChoices] = useState(kept?.scrapChoices ?? {})
    const [partDefaults, setPartDefaults] = useState(kept?.partDefaults ?? {})
    const { data: savedScrap = [], isLoading: scrapLoading } = useBatchScrap(batch?.id)
    // What the form opened with, to ask before discarding changes.
    const snapshot = () => JSON.stringify({ supplierId, invoiceUrl, billedTo, activityTime, rows, invoiceForm, resubmitNote, scrapChoices, partDefaults })
    const [opened] = useState(snapshot)

    // ── MAIN-239: keep a new invoice as it is typed ──
    const [blankJson] = useState(() => JSON.stringify(blankDraftState(EMPTY_MVI_INVOICE_FORM)))
    const draftJson = batch ? null : JSON.stringify({ supplierId, invoiceUrl, billedTo, activityTime, rows, invoiceForm, copy, scrapChoices, partDefaults })
    const typedAnything = !batch && draftJson !== blankJson
    // Once saved (here or in another tab) or cleared, nothing more is kept.
    const done = useRef(false)
    const lastKept = useRef(kept ? JSON.stringify(kept) : blankJson)
    const [savedElsewhere, setSavedElsewhere] = useState(null)
    useEffect(() => {
        if (batch || !me || savedElsewhere || done.current || draftJson === lastKept.current) return undefined
        const timer = setTimeout(() => {
            if (done.current) return
            if (draftJson === blankJson) clearDraft(me)
            else writeDraft(me, JSON.parse(draftJson))
            lastKept.current = draftJson
        }, 1000)
        return () => clearTimeout(timer)
    }, [batch, me, savedElsewhere, draftJson, blankJson])
    // Another tab saved this same kept invoice: stop, so the bill isn't saved twice.
    useEffect(() => {
        if (batch || !me) return undefined
        const onStorage = e => {
            if (e.key !== savedKey(me)) return
            const n = savedNumberFrom(e.newValue)
            if (n) { done.current = true; setSavedElsewhere(n) }
        }
        window.addEventListener('storage', onStorage)
        return () => window.removeEventListener('storage', onStorage)
    }, [batch, me])
    const startAgain = () => {
        done.current = true
        clearDraft(me)
        onReset()
    }
    const handleClear = async () => {
        if (!(await confirm(CLEAR_FORM_CONFIRM))) return
        startAgain()
    }

    // ── MAIN-240: stop when the invoice was saved, accepted or cancelled since Edit opened ──
    const [base] = useState(batch?.updated_at ?? null)
    const { data: fresh, refetch: refetchFresh } = useBatchFreshness(batch?.id, base, !!batch && editing)
    const [refusedAsChanged, setRefusedAsChanged] = useState(false)
    const staleText = batch && editing ? staleMessage({ label: formatBatchNumber(batch.batch_number), base, fresh, me }) : null
    const frozen = !!staleText || refusedAsChanged || !!savedElsewhere

    const isExec = EXEC_ROLES.includes(userProfile?.role)
    // Once finance has accepted the invoice it is in the supplier ledger (MAIN-118).
    const lockedByFinance = isLockedByFinance(batch?.invoice)
    const cancelled = batch?.status === 'Cancelled'
    const rejected = isRejectedInvoice(batch?.invoice)
    const canEdit = isExec && !lockedByFinance && !cancelled
    if (batch && (!canEdit || !editing)) {
        return (
            <BatchReadOnly
                batch={batch}
                lockedByFinance={isExec && lockedByFinance && !cancelled}
                rejected={rejected && !cancelled}
                // MAIN-240: Edit opens on the invoice as it is now, never an older copy.
                onEdit={canEdit ? async () => { await refetchBatch(); setEditing(true) } : null}
            />
        )
    }

    // ── What is worked out from the vehicles and the bill items ──
    const batchId = batch?.id ?? null
    const items = invoiceForm.lines
    const totals = invoiceTotals(invoiceForm)
    const applied = applyAgreed(invoiceForm)
    const work = workOut({ rows, lines: items, applied, roundOff: totals.roundOff, parts, partUnits })
    const rowName = key => rows.find(r => r.key === key)?.vehicle_number ?? 'Removed'

    // MAIN-241: the Advance leaves room for the TDS on the Labour lines, at the PAN rate of the
    // vendor picked on the page (MAIN-242) — as the database checks it when the invoice is saved.
    const pickedSupplier = suppliers.find(s => s.id === supplierId)
    const tdsRule = pickedSupplier && tdsRates ? { pan: pickedSupplier.pan_number, rates: tdsRates } : undefined
    const invoiceErrs = validateInvoiceForm(invoiceForm, todayStr, { lines: true, vehicles: true, tds: tdsRule })
    const activityTimeErr = activityTimeError(invoiceForm.dateOfActivity, activityTime)
    const errors = {
        ...(supplierId ? {} : { supplier: 'Required' }),
        ...(invoiceUrl ? {} : { invoiceUrl: 'Upload the invoice' }),
        ...(billedTo ? {} : { billedTo: 'Required' }),
    }

    // A site with no workshop in Workshop Hub Mapping needs one for a vehicle whose job card
    // is still to be raised (MAIN-223).
    const siteNameById = new Map(sites.map(s => [s.id, s.name]))
    const mappedSites = new Set(siteWorkshops.map(m => siteNameById.get(m.site_id)).filter(Boolean))
    const workshopNeed = row => (siteNeedsWorkshop(row.site, mappedSites) && needsNewCard(row, batchId, rows)
        ? workshopError(row, batchId, mappedSites, rows) : undefined)
    // Vehicles of the other company (MAIN-161), checked as the database does.
    const companyOf = new Map(vehicles.map(v => [v.registration_number, v.company]))
    const wrongCompany = wrongCompanyLines({
        lines: rows,
        billedTo,
        savedBilledTo: batch?.billed_to,
        savedVehicles: new Map((batch?.vehicles ?? []).map(v => [v.id, v.vehicle_number])),
        companyOf,
    })
    const unassigned = new Set(vehicles.filter(isUnassignedVehicle).map(v => v.registration_number))
    // Each vehicle's current site links: its only site is filled in; with several it picks
    // one. A saved site the vehicle has since left stays selectable (the links are rebuilt
    // nightly, and the work was done where it was).
    const vehicleSites = new Map(vehicles.map(v => [v.registration_number, (v.vehicle_sites ?? []).map(s => s.site_name)]))
    const siteByName = new Map(sites.map(s => [s.name, s]))
    const ownSites = reg => vehicleSites.get(reg) ?? []
    const siteOptionsFor = row => {
        const own = ownSites(row.vehicle_number)
        const names = own.length > 0 ? own : sites.map(s => s.name)
        const options = names.map(name => ({ value: name, label: siteByName.has(name) ? formatSiteLabel(siteByName.get(name)) : name }))
        if (row.site && !names.includes(row.site)) options.unshift({ value: row.site, label: `${row.site} (former site)` })
        return options
    }

    // MAIN-237: each Part bill item's scrap, per vehicle, against what was saved.
    const savedSites = new Map((batch?.vehicles ?? []).map(v => [v.id, v.site]))
    const scrap = scrapBlocks({ work, rows, parts, saved: savedScrap, savedSites })
    const scrapCheck = scrapProblems({ blocks: scrap.blocks, removed: scrap.removed, choices: scrapChoices })

    // What still stops the save, in plain words, in the order the page is filled in.
    const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`
    const blockers = [
        errors.supplier && 'Pick the vendor.',
        errors.billedTo && 'Choose Billed to.',
        (Object.keys(invoiceErrs).some(k => !['lines', 'linesMessage', 'roundOff', 'approvedAmount', 'advanceTds'].includes(k)
            && !(k === 'advanceAmount' && invoiceErrs.advanceTds)) || activityTimeErr) && 'Fill in every invoice detail.',
        invoiceErrs.advanceTds,
        rows.length === 0 && 'Add at least one vehicle.',
        wrongCompany.size > 0 && `${plural(wrongCompany.size, 'vehicle belongs', 'vehicles belong')} to the other company.`,
        rows.some(r => !r.site) && 'Pick the site of every vehicle.',
        rows.some(r => workshopNeed(r)) && 'Choose a workshop for every site with none in Workshop Hub Mapping.',
        rows.some(r => !r.issue_category || !r.severity) && 'Every vehicle needs a Category and a Severity.',
        rows.some(r => odometerError(r.odometer)) && 'An odometer reading is a whole number of km.',
        work.onNoItem.length > 0 && `${work.onNoItem.map(r => r.vehicle_number).join(', ')} ${work.onNoItem.length === 1 ? 'is' : 'are'} on no bill item. Add ${work.onNoItem.length === 1 ? 'it' : 'them'} to one, or remove ${work.onNoItem.length === 1 ? 'it' : 'them'}.`,
        filledLines(items).length === 0 && 'Add the bill items.',
        work.items.some(it => it.qtyProblem) && 'Fix the quantities marked in red in Quick create job cards.',
        (invoiceErrs.lines || work.items.some(it => it.amountProblem)) && 'Fix the lines marked in red in Bill items.',
        (invoiceErrs.roundOff || invoiceErrs.approvedAmount) && 'Fix the Round off or the Approved Amount.',
        errors.invoiceUrl && 'Upload the invoice.',
        batch && scrapLoading && 'Loading the saved scrap decisions…',
        ...scrapCheck.blockers,
    ].filter(Boolean)
    const sharedTotal = [...work.amounts.values()].reduce((a, b) => a + b, 0)

    // ── Changes ──
    const setRow = (key, fields) => setRows(prev => prev.map(r => {
        if (r.key === key) return { ...r, ...fields }
        // "Copy to all" keeps every row's Category / Severity the same.
        const copied = {}
        if ('issue_category' in fields && copy.category) copied.issue_category = fields.issue_category
        if ('severity' in fields && copy.severity) copied.severity = fields.severity
        return { ...r, ...copied }
    }))
    const setCopy = (what, on) => {
        setCopyState(c => ({ ...c, [what]: on }))
        const field = what === 'category' ? 'issue_category' : 'severity'
        if (on && rows.length) setRows(prev => prev.map(r => ({ ...r, [field]: prev[0][field] })))
    }
    const addVehicles = regs => setRows(prev => [
        ...prev,
        ...regs.map(reg => {
            const own = ownSites(reg)
            return newVehicleRow({
                vehicle_number: reg,
                site: own.length === 1 ? own[0] : '',
                issue_category: copy.category ? (prev[0]?.issue_category ?? '') : '',
                severity: copy.severity ? (prev[0]?.severity ?? '') : '',
            })
        }),
    ])
    const setLines = fn => setInvoiceForm(f => ({ ...f, lines: fn(f.lines) }))
    const onItem = (key, patch) => setLines(lines => lines.map(l => (l.key === key ? changeLine(l, patch) : l)))
    const without = (obj, k) => Object.fromEntries(Object.entries(obj ?? {}).filter(([x]) => x !== k))
    const removeVehicle = key => {
        setRows(prev => prev.filter(r => r.key !== key))
        setLines(lines => lines.map(l => ({ ...l, vehicles: (l.vehicles ?? []).filter(k => k !== key), qtyTyped: without(l.qtyTyped, key), amountTyped: without(l.amountTyped, key) })))
    }
    const gridHandlers = {
        onRow: setRow,
        onItem,
        onPart: onItem,
        onCell: (lineKey, rowKey, value) => setLines(lines => lines.map(l => (l.key === lineKey ? { ...l, qtyTyped: { ...l.qtyTyped, [rowKey]: value } } : l))),
        onUntype: (lineKey, rowKey) => setLines(lines => lines.map(l => (l.key === lineKey ? { ...l, qtyTyped: without(l.qtyTyped, rowKey) } : l))),
        onToggle: (lineKey, rowKey, on) => setLines(lines => lines.map(l => {
            if (l.key !== lineKey) return l
            return on
                ? { ...l, vehicles: [...(l.vehicles ?? []), rowKey] }
                : { ...l, vehicles: (l.vehicles ?? []).filter(k => k !== rowKey), qtyTyped: without(l.qtyTyped, rowKey), amountTyped: without(l.amountTyped, rowKey) }
        })),
        onAddItem: (type, fields) => setLines(lines => [...lines, newBillItem(type, fields)]),
    }

    const handleSave = async () => {
        setSaveError(null)
        if (blockers.length > 0) {
            setShowErrors(true)
            return
        }
        const resolved = resolveInvoiceForm(invoiceForm)
        // MAIN-237: the scrap decisions ride inside the invoice; a part default outlives
        // this invoice, so it is confirmed first, as at job card closure.
        const { decisions, directives } = scrapPayload({ blocks: scrap.blocks, choices: scrapChoices, partDefaults })
        if (directives.length > 0 && !(await confirm({
            title: 'Change part defaults?',
            message: `This applies to all future job cards and invoices, for all users — not just this one.\n\n${directives.map(d => (d.kind === 'set'
                ? `${d.partName} — excluded from scrap by default, reason ${exclusionReasonLabel(d.reason)}`
                : `${d.partName} — no longer excluded from scrap by default`)).join('\n')}`,
            confirmLabel: 'Change defaults and save',
            tone: 'primary',
        }))) return
        try {
            const savedNumber = await save.mutateAsync({
                batchId: batch?.id,
                batch: {
                    supplier_id: supplierId, invoice_url: invoiceUrl, billed_to: billedTo, activity_time: activityTime,
                    // MAIN-240: the invoice as this page opened it; the save refuses if it has changed.
                    ...(batch ? { base_updated_at: base } : {}),
                },
                invoice: {
                    ...invoiceFormToRow(invoiceForm, { lines: true, vehicles: true }),
                    invoice_lines: linesForSave(applyAgreed(resolved).lines, work),
                    scrap_decisions: decisions,
                    ...(rejected ? { resubmit: true, resubmit_note: resubmitNote.trim() || null } : {}),
                },
                lines: rows.map(r => ({
                    id: r.id,
                    key: r.key,
                    vehicle_number: r.vehicle_number,
                    site: r.site,
                    issue_category: r.issue_category,
                    severity: r.severity,
                    odometer: String(r.odometer).trim() || null,
                    location_id: r.location_id || null,
                    job_card_id: r.job_card_id || null,
                })),
            })
            // The form reloads with the raised tickets and job cards (MAIN-223), so the
            // confirmation is a message that outlives it.
            // Either way it then opens read-only (MAIN-235).
            if (batch) {
                toast.success(`${formatBatchNumber(batch.batch_number)} ${rejected ? 'resubmitted to finance' : 'saved'}.`)
                setEditing(false)
            } else {
                // MAIN-239: nothing more to keep; other tabs holding it are told.
                done.current = true
                markSaved(me, savedNumber)
                toast.success(`Multi-vehicle invoice ${formatBatchNumber(savedNumber)} submitted successfully!`)
                navigate(batchPath(savedNumber), { replace: true })
            }
        } catch (e) {
            setSaveError(e.message)
            if (e.code === 'BATCH_CHANGED') {
                setRefusedAsChanged(true)
                refetchFresh()
            }
        }
    }

    // Back to the read-only view, asking first if anything was changed (MAIN-235).
    const handleDiscard = async () => {
        if (snapshot() !== opened && !(await confirm({
            title: 'Discard your changes?',
            message: `What you changed on ${formatBatchNumber(batch.batch_number)} since pressing Edit will be lost. The invoice stays as it was last saved.`,
            confirmLabel: 'Discard changes',
        }))) return
        setEditing(false)
    }

    const step = n => (
        <span className="w-[22px] h-[22px] rounded-full bg-gray-900 text-white text-xs font-bold inline-flex items-center justify-center shrink-0">{n}</span>
    )

    return (
        <>
            <div className="flex flex-wrap items-center justify-between gap-3">
                <h1 className="text-xl font-bold text-gray-900">
                    {batch ? `Editing multi-vehicle invoice ${formatBatchNumber(batch.batch_number)}` : 'New multi-vehicle invoice'}
                </h1>
                {/* MAIN-239: start again from empty, whenever anything is typed. */}
                {typedAnything && !savedElsewhere && (
                    <button
                        type="button"
                        onClick={handleClear}
                        disabled={save.isPending}
                        className="px-4 py-2 rounded-lg text-sm font-semibold text-gray-700 bg-white border border-gray-300 hover:bg-gray-50 disabled:opacity-50"
                    >
                        Clear form
                    </button>
                )}
            </div>
            <p className="text-sm text-gray-500 -mt-2">
                One vendor invoice covering several vehicles. Each vehicle gets a ticket and an outsourced job card, so its supervisor can rate the work.
            </p>
            {draft && !savedElsewhere && <p className="text-xs text-gray-500 -mt-2">{filledInNote(draft.savedAt)}</p>}
            {savedElsewhere && (
                <div className="text-sm text-blue-900 bg-blue-50 border border-blue-200 rounded-lg px-3 py-3 space-y-2">
                    <p className="font-semibold">{savedElsewhereMessage(formatBatchNumber(savedElsewhere))}</p>
                    <div className="flex flex-wrap gap-2">
                        <Link to={batchPath(savedElsewhere)} className="px-4 py-2 rounded-lg text-sm font-semibold text-white bg-blue-600 hover:bg-blue-700">
                            Open {formatBatchNumber(savedElsewhere)}
                        </Link>
                        <button type="button" onClick={startAgain} className="px-4 py-2 rounded-lg text-sm font-semibold text-gray-700 bg-white border border-gray-300 hover:bg-gray-50">
                            Start a new invoice
                        </button>
                    </div>
                </div>
            )}
            {(staleText || refusedAsChanged) && (
                <div className="text-sm text-red-900 bg-red-50 border border-red-200 rounded-lg px-3 py-3 space-y-2">
                    <p className="font-semibold">{staleText ?? saveError}</p>
                    <button type="button" onClick={() => window.location.reload()} className="px-4 py-2 rounded-lg text-sm font-semibold text-white bg-red-600 hover:bg-red-700">
                        Refresh the page
                    </button>
                </div>
            )}
            {/* MAIN-239 / MAIN-240: nothing below can be changed or saved once this copy is out of date. */}
            <fieldset disabled={frozen} className={`contents ${frozen ? '[&_section]:opacity-60' : ''}`}>
            {rejected && (
                <p className="text-sm text-red-800 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
                    Rejected by finance: {batch.invoice.finance_remark || '—'}
                    <span className="block text-xs text-red-700 mt-0.5">
                        Correct it below and resubmit — the vendor, the vehicles, the bill items, the invoice details or the file. Saving resubmits it to finance.
                    </span>
                </p>
            )}

            {/* ── 1 Vendor ─────────────────────────────────────────────────── */}
            <section className={SECTION}>
                <div className="flex items-center gap-2 mb-2">{step(1)}<label className="text-xs font-medium text-gray-600">Vendor <span className="text-red-500">*</span></label></div>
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

            {/* ── 2 Invoice details ────────────────────────────────────────── */}
            <section className={SECTION}>
                <div className="flex items-center gap-2 mb-3">{step(2)}<h2 className={HEADING}>Invoice details</h2></div>
                <JobCardInvoiceFields
                    form={invoiceForm}
                    setForm={setInvoiceForm}
                    errors={invoiceErrs}
                    showErrors={showErrors}
                    todayStr={todayStr}
                    parts={parts}
                    idPrefix="mvi-invoice"
                    activityTime={{ value: activityTime, onChange: setActivityTime, error: activityTimeErr }}
                    sections={{ header: true }}
                />
            </section>

            {/* ── 3 Vehicles ───────────────────────────────────────────────── */}
            <section className={SECTION}>
                <div className="flex items-center gap-2 mb-2">
                    {step(3)}<h2 className={HEADING}>Vehicles {rows.length > 0 && <span className="text-gray-400 normal-case">({rows.length})</span>}</h2>
                </div>
                <VehiclesSection
                    rows={rows}
                    vehicles={vehicles}
                    billedTo={billedTo}
                    onAdd={addVehicles}
                    onRemove={removeVehicle}
                    onSite={(key, site) => setRow(key, { site })}
                    onWorkshop={(key, location_id) => setRow(key, { location_id })}
                    siteOptionsFor={siteOptionsFor}
                    ownSites={ownSites}
                    workshopNeed={workshopNeed}
                    workshops={workshops}
                    wrongCompany={wrongCompany}
                    companyOf={companyOf}
                    unassigned={unassigned}
                    showErrors={showErrors}
                />
            </section>

            {/* ── 4 Quick create job cards ─────────────────────────────────── */}
            <section className={SECTION}>
                <div className="flex items-center gap-2 mb-2">
                    {step(4)}<h2 className={HEADING}>Quick create job cards {rows.length > 0 && <span className="text-gray-400 normal-case">({rows.length})</span>}</h2>
                </div>
                <QuickCreateGrid
                    rows={rows}
                    items={items}
                    work={work}
                    parts={parts}
                    copy={copy}
                    setCopy={setCopy}
                    showErrors={showErrors}
                    {...gridHandlers}
                />
                {batch && <RaisedOnSave batch={batch} />}
            </section>

            {/* ── 5 Bill items, GST summary and amounts ────────────────────── */}
            <section className={`${SECTION} space-y-4`}>
                <div className="flex items-center gap-2">{step(5)}<h2 className={HEADING}>Bill items <span className="text-red-500">*</span></h2></div>
                <BillItemsTable
                    items={items}
                    work={work}
                    onItem={onItem}
                    onRemove={key => setLines(lines => lines.filter(l => l.key !== key))}
                    onAmount={(lineKey, rowKey, value) => setLines(lines => lines.map(l => (l.key === lineKey ? { ...l, amountTyped: { ...l.amountTyped, [rowKey]: value } } : l)))}
                    onUntypeAmount={(lineKey, rowKey) => setLines(lines => lines.map(l => (l.key === lineKey ? { ...l, amountTyped: without(l.amountTyped, rowKey) } : l)))}
                    rowName={rowName}
                    showErrors={showErrors}
                    lineErrors={i => invoiceErrs.lines?.[i] ?? {}}
                />
                <div className="text-sm text-right">
                    {work.ready && rows.length > 0 && work.onNoItem.length === 0 && !Number.isNaN(totals.approved) && sharedTotal === totals.approved ? (
                        <span className="text-green-700">✓ The vehicles' shares add up to the approved {fmtPaise(totals.approved)}.</span>
                    ) : work.ready && rows.length > 0 && work.onNoItem.length === 0 && !Number.isNaN(totals.approved) ? (
                        <span className="text-amber-700">The vehicles' shares add up to {fmtPaise(sharedTotal)} of {fmtPaise(totals.approved)} approved.</span>
                    ) : (
                        <span className="text-gray-500">The vehicles' shares are worked out once the quantities, the bill items and the Approved Amount are complete.</span>
                    )}
                </div>
                <JobCardInvoiceFields
                    form={invoiceForm}
                    setForm={setInvoiceForm}
                    errors={invoiceErrs}
                    showErrors={showErrors}
                    todayStr={todayStr}
                    parts={parts}
                    idPrefix="mvi-invoice"
                    sections={{ totals: true }}
                />
            </section>

            {/* ── 6 Invoice ────────────────────────────────────────────────── */}
            <section className={SECTION}>
                <div className="flex items-center gap-2 mb-3">{step(6)}<h2 className={HEADING}>Invoice</h2></div>
                <DocumentUpload
                    label=""
                    required
                    value={invoiceUrl}
                    onChange={url => setInvoiceUrl(url || '')}
                    accept=".pdf,.jpg,.jpeg,.png"
                />
                {showErrors && errors.invoiceUrl && <p className="mt-2 text-xs text-red-600">{errors.invoiceUrl}</p>}
            </section>

            {/* ── 7 Scrap (MAIN-237) ───────────────────────────────────────── */}
            <ScrapSection
                step={step(7)}
                blocks={scrap.blocks}
                removedNotes={removedNotes(scrap.removed)}
                choices={scrapChoices}
                setChoice={(lineId, fn) => setScrapChoices(c => ({ ...c, [lineId]: fn(c[lineId] ?? {}) }))}
                rowErrors={scrapCheck.rowErrors}
                showErrors={showErrors}
                partDefaults={partDefaults}
                onToggleDefault={offer => setPartDefaults(prev => {
                    const next = { ...prev }
                    const picked = prev[offer.partId]
                    if (picked?.kind === offer.kind && picked?.reason === offer.reason) delete next[offer.partId]
                    else next[offer.partId] = { kind: offer.kind, reason: offer.reason }
                    return next
                })}
                siteOf={key => rows.find(r => r.key === key)?.site ?? ''}
            />

            {rejected && (
                <section className={SECTION}>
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

            {saveError && (
                <p className="text-sm text-red-600">
                    {saveError}
                    {saveError.startsWith('The scrap of') && <> <Link to="/scrap" target="_blank" className="underline">See it on the Scrap page</Link></>}
                </p>
            )}
            <div className="flex gap-3">
                {batch && (
                    <button
                        type="button"
                        onClick={handleDiscard}
                        disabled={save.isPending}
                        className="px-5 py-3 rounded-xl text-sm font-semibold text-gray-700 bg-white border border-gray-300 hover:bg-gray-50 disabled:opacity-50"
                    >
                        Discard changes
                    </button>
                )}
                <button
                    type="button"
                    onClick={handleSave}
                    disabled={save.isPending || frozen}
                    className="flex-1 py-3 rounded-xl text-sm font-semibold text-white bg-blue-600 hover:bg-blue-700 disabled:bg-gray-300 disabled:cursor-not-allowed"
                >
                    {save.isPending ? 'Saving…' : rejected ? 'Resubmit to finance' : batch ? 'Save changes' : 'Save multi-vehicle invoice'}
                </button>
            </div>
            {showErrors && blockers.length > 0 ? (
                <ul className="text-sm text-red-600 -mt-2 list-disc pl-5 space-y-0.5">
                    {blockers.map(b => <li key={b}>{b}</li>)}
                </ul>
            ) : (
                <p className="text-xs text-gray-500 text-center -mt-2">
                    Saving raises a ticket and an outsourced job card for each vehicle in Quick create job cards{batch ? ' that has none yet' : ''}, and records the scrap decisions above on each vehicle&apos;s job card.
                </p>
            )}
            </fieldset>
        </>
    )
}

/**
 * Raised on save (MAIN-235): each vehicle's ticket and job card, and its Amount, as saved —
 * read-only, under the grid once the invoice has been saved.
 */
function RaisedOnSave({ batch }) {
    const rows = (batch.vehicles ?? []).filter(v => v.linked_job_card?.source_batch_service_id === batch.id)
    if (rows.length === 0) return null
    return (
        <div className="mt-4 space-y-1">
            <h3 className="text-sm font-semibold text-gray-700">Raised on save <span className="text-xs font-normal text-gray-500">— as last saved</span></h3>
            <table className="min-w-full text-sm">
                <thead>
                    <tr className="text-xs text-gray-500 uppercase tracking-wide">
                        <th className="text-left font-medium py-1">Vehicle</th>
                        <th className="text-left font-medium py-1 px-2">Site</th>
                        <th className="text-left font-medium py-1 px-2">Ticket and job card</th>
                        <th className="text-right font-medium py-1 px-2">Amount</th>
                    </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                    {rows.map(v => (
                        <tr key={v.id}>
                            <td className="py-1.5 font-mono">{v.vehicle_number}</td>
                            <td className="py-1.5 px-2 text-gray-700">{v.site || '—'}</td>
                            <td className="py-1 px-2"><RaisedLinks line={v} issue={batch.raisedByLine?.[v.id]} /></td>
                            <td className="py-1.5 px-2 text-right tabular-nums">{fmtMoney(v.amount)}</td>
                        </tr>
                    ))}
                </tbody>
            </table>
        </div>
    )
}

/**
 * Cancelling a multi-vehicle invoice, with a required reason (MAIN-112). Opened from Cancel
 * invoice on the read-only view, only while finance has not accepted it (MAIN-235). It deletes the
 * tickets and job cards the invoice raised and releases any the exec linked before MAIN-235
 * (only then does the box mention them); it is
 * refused while a supervisor has rated any of that work, and can't be undone (MAIN-223).
 */
function CancelInvoice({ batch, onClose }) {
    const cancel = useCancelBatchService()
    const [reason, setReason] = useState('')
    const [error, setError] = useState(null)
    // Only invoices saved before MAIN-235 can still have a job card linked by hand.
    const handLinked = (batch.vehicles ?? []).some(v => v.job_card_id && v.linked_job_card?.source_batch_service_id !== batch.id)

    const handleCancel = async () => {
        setError(null)
        try {
            await cancel.mutateAsync({ batchId: batch.id, reason: reason.trim() })
        } catch (e) {
            setError(e.message)
        }
    }

    return (
        <section className="bg-white rounded-xl shadow-sm border border-red-200 p-4 space-y-2">
            <h2 className="text-sm font-semibold text-red-700">Cancel {formatBatchNumber(batch.batch_number)}</h2>
            <p className="text-xs text-gray-600">
                The invoice stays in the list, marked Cancelled, and can no longer be edited or restored. The tickets and job
                cards raised from it are deleted, and their scrap still in storage is removed from the Scrap page.{handLinked && ' Job cards you linked yourself are kept and only detached from the invoice.'}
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
            {error && (
                <p className="text-xs text-red-600">
                    {error}
                    {error.includes('can\'t be cancelled: the scrap of') && <> <Link to="/scrap" target="_blank" className="underline">See it on the Scrap page</Link></>}
                </p>
            )}
            <div className="flex gap-2 justify-end">
                <button
                    type="button"
                    onClick={onClose}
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
 * The invoice read-only — how every saved invoice opens; exec and super admin get Edit and
 * Cancel invoice (`onEdit`) until finance accepts it or it is cancelled (MAIN-235).
 * Since MAIN-235 it follows the page's order: vendor, invoice details, each vehicle with
 * its Category, Severity, Odometer, bill items and quantities, Amount and raised ticket
 * and job card, then the bill items with the GST summary and amounts. A line saved before
 * MAIN-235 shows its type of work.
 */
function BatchReadOnly({ batch, lockedByFinance, rejected, onEdit }) {
    const [cancelling, setCancelling] = useState(false)
    // MAIN-237: what happened to each vehicle's old parts.
    const { data: scrapEntries = [] } = useBatchScrap(batch.id)
    const hasPartLines = (batch.invoice?.invoice_lines ?? []).some(l => l.type === 'part')
    const hasBill = Array.isArray(batch.invoice?.invoice_lines)
    const vehicleLabel = key => batch.vehicles.find(x => x.id === key)?.vehicle_number ?? 'Removed'
    return (
        <>
            <div className="flex flex-wrap items-center justify-between gap-3">
                <h1 className="text-xl font-bold text-gray-900 flex items-center gap-2">
                    Multi-vehicle invoice {formatBatchNumber(batch.batch_number)}
                    {batch.status === 'Cancelled' && (
                        <span className="px-2 py-0.5 rounded text-xs font-semibold bg-red-100 text-red-700">Cancelled</span>
                    )}
                </h1>
                {onEdit && (
                    <div className="flex gap-2">
                        <button
                            type="button"
                            onClick={() => setCancelling(true)}
                            className="text-sm px-4 py-2 rounded-lg border border-red-300 text-red-700 bg-white hover:bg-red-50"
                        >
                            Cancel invoice
                        </button>
                        <button
                            type="button"
                            onClick={onEdit}
                            className="text-sm px-5 py-2 rounded-lg font-semibold text-white bg-blue-600 hover:bg-blue-700"
                        >
                            {rejected ? 'Edit and resubmit' : 'Edit'}
                        </button>
                    </div>
                )}
            </div>
            {cancelling && <CancelInvoice batch={batch} onClose={() => setCancelling(false)} />}
            {rejected && (
                <p className="text-sm text-red-800 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
                    Rejected by finance: {batch.invoice.finance_remark || '—'}
                    {onEdit && <span className="block text-xs text-red-700 mt-0.5">Press Edit and resubmit to correct it and send it back to finance.</span>}
                </p>
            )}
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

            <section className={SECTION}>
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

            <section className={SECTION}>
                <h2 className={`${HEADING} mb-3`}>
                    Vehicles and job cards <span className="text-gray-400 normal-case">({batch.vehicles.length})</span>
                </h2>
                <div className="overflow-x-auto">
                    <table className="min-w-full text-sm">
                        <thead>
                            <tr className="text-xs text-gray-500 uppercase tracking-wide">
                                <th className="text-left font-medium py-1">Vehicle</th>
                                <th className="text-left font-medium py-1 px-2">Site</th>
                                <th className="text-left font-medium py-1 px-2">Category</th>
                                <th className="text-left font-medium py-1 px-2">Severity</th>
                                <th className="text-right font-medium py-1 px-2">Odometer (km)</th>
                                <th className="text-left font-medium py-1 px-2">Bill items</th>
                                <th className="text-right font-medium py-1 px-2">Amount</th>
                                <th className="text-left font-medium py-1 px-2">Ticket and job card</th>
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-gray-100">
                            {batch.vehicles.map(v => (
                                <tr key={v.id} className="align-top">
                                    <td className="py-1.5">
                                        <Link to={`/vehicles/${encodeURIComponent(v.vehicle_number)}`} className="font-mono text-blue-600 hover:underline">
                                            {v.vehicle_number}
                                        </Link>
                                    </td>
                                    <td className="py-1.5 px-2 text-gray-700">{v.site || '—'}</td>
                                    <td className="py-1.5 px-2 text-gray-700">{v.issue_category ?? batch.raisedByLine?.[v.id]?.category ?? '—'}</td>
                                    <td className="py-1.5 px-2 text-gray-700">{v.severity ?? batch.raisedByLine?.[v.id]?.severity ?? '—'}</td>
                                    <td className="py-1.5 px-2 text-right text-gray-700">{v.odometer ?? '—'}</td>
                                    <td className="py-1.5 px-2 text-gray-700">
                                        {v.work_type ? workTypeLabel(v) : (vehicleWorkText(batch.invoice?.invoice_lines, v.id) || '—')}
                                    </td>
                                    <td className="py-1.5 px-2 text-right text-gray-800 tabular-nums">{fmtMoney(v.amount)}</td>
                                    <td className="py-1 px-2">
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

            <section className={SECTION}>
                <h2 className={`${HEADING} mb-3`}>Invoice details and bill items</h2>
                {hasBill ? (
                    <JobCardInvoiceReadOnly invoice={batch.invoice} vehicleLabel={vehicleLabel} activityTime={timeFromRow(batch.activity_time) || null} />
                ) : (
                    <InvoiceDetailsReadOnly invoice={batch.invoice} gst activityTime={batch.activity_time ?? null} />
                )}
            </section>

            {batch.status !== 'Cancelled' && <ScrapReadOnly entries={scrapEntries} hasPartLines={hasPartLines} heading={`${HEADING} mb-1`} />}

            <section className={SECTION}>
                <h2 className={`${HEADING} mb-3`}>Invoice</h2>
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

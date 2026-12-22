import { Fragment, useMemo, useState, useRef } from 'react'
import {
    XMarkIcon,
    ArrowUpTrayIcon,
    ExclamationTriangleIcon,
    CheckCircleIcon,
} from '@heroicons/react/24/outline'
import { parseCountSheet, validateCountSheet } from '../../../utils/auditSheet'
import { auditRef, useSubmitStockAuditCounts } from '../../../hooks/useStockAudits'
import { usePartUnits } from '../../../hooks/useInventory'
import { useToast } from '../../../hooks/useFeedback'
import { companyShortLabel } from '../../../constants/vehicleCompanies'
import { formatPartCode, partRowLabel } from '../../../utils/codeLabels'
import { partNameKey } from '../../../utils/partName'
import NewPartInlineForm from '../NewPartInlineForm'

const STEPS = { UPLOAD: 'upload', VALIDATE: 'validate' }

/**
 * Upload the filled count sheet.
 *
 * Everything is checked here before anything is sent, because the failure the user cares
 * about is "row 47 says 'twelve'", not "the request failed". The same rules are enforced
 * again in submit_stock_audit_counts() — this pass exists to point at the row.
 *
 * @param {object} props
 * @param {object} props.audit  the open audit
 * @param {Array}  props.items  its stock_audit_items
 * @param {Array}  props.parts  the parts catalogue, for resolving found rows
 * @param {boolean} [props.replacing]  a corrected sheet for an audit under review (MAIN-133)
 * @param {Function} props.onClose
 *
 * A found row naming a part the catalogue doesn't have offers "+ Add as new part" (MAIN-133):
 * the New part form opens under the row, filled from it, and once the part is added the
 * sheet already read is checked again — every row naming that part then matches.
 */
export default function UploadCountSheetModal({ audit, items, parts, replacing = false, onClose }) {
    const submitCounts = useSubmitStockAuditCounts()
    const { data: partUnits = [] } = usePartUnits()
    const toast = useToast()

    const [step, setStep] = useState(STEPS.UPLOAD)
    const [dragging, setDragging] = useState(false)
    const [parseError, setParseError] = useState(null)
    const [rows, setRows] = useState(null)
    const [submitError, setSubmitError] = useState(null)
    const [addingRow, setAddingRow] = useState(null)
    const [addedParts, setAddedParts] = useState([])
    // Sheet row index → the code of the part added (or picked as "use that one") from it.
    const [chosen, setChosen] = useState({})
    const fileRef = useRef()

    // Parts added here count at once, before the catalogue has been fetched again.
    const catalogue = useMemo(() => {
        const known = new Set(parts.map(p => p.id))
        return [...parts, ...addedParts.filter(p => !known.has(p.id))]
    }, [parts, addedParts])
    const addedIds = useMemo(() => new Set(addedParts.map(p => p.id)), [addedParts])

    // A row a part was added from is matched to that part by its code, even if the name was
    // changed in the form or an existing part was picked instead.
    const checkedRows = useMemo(() => {
        if (!rows) return null
        const codeCol = rows[0].map(h => String(h).trim().toLowerCase().replace(/\s+/g, '_')).indexOf('part_code')
        if (codeCol < 0) return rows
        return rows.map((r, i) => {
            if (!chosen[i]) return r
            const copy = [...r]
            copy[codeCol] = chosen[i]
            return copy
        })
    }, [rows, chosen])

    const result = useMemo(
        () => (checkedRows ? validateCountSheet(checkedRows, { audit, items, parts: catalogue, replacing }) : null),
        [checkedRows, audit, items, catalogue, replacing],
    )
    const printedCount = items.filter(i => !i.was_found_row).length

    async function processFile(file) {
        setParseError(null)
        try {
            setRows(await parseCountSheet(file))
            setChosen({})
            setAddingRow(null)
            setStep(STEPS.VALIDATE)
        } catch (err) {
            setParseError(err.message)
        }
    }

    // The sheet's unit, as a Part Unit when one matches it ignoring capitals; else pcs and a note.
    function unitFor(raw) {
        const match = raw ? partUnits.find(u => u.name.toLowerCase() === raw.trim().toLowerCase()) : null
        return { unit: match?.name ?? 'pcs', unknown: raw && !match ? raw : null }
    }

    function partAdded(rowIndex, part) {
        const isNew = !parts.some(p => p.id === part.id)
        if (isNew) setAddedParts(prev => [...prev, part])
        // _rowIndex counts from 1 past the header; rows[] counts the header as 0.
        setChosen(prev => ({ ...prev, [rowIndex - 1]: formatPartCode(part.part_code) }))
        setAddingRow(null)
        if (isNew) toast.success(`${partRowLabel(part)} added to the parts catalogue`)
    }

    function handleDrop(e) {
        e.preventDefault()
        setDragging(false)
        const file = e.dataTransfer.files?.[0]
        if (file) processFile(file)
    }

    const rowErrors = result?.records.filter(r => r._errors.length > 0) ?? []
    const foundRows = result?.records.filter(r => r._isFound && r._errors.length === 0) ?? []
    // One part may be written on several rows (one per company): count the parts.
    const newPartCount = new Set(
        (result?.records ?? []).filter(r => r._newPart).map(r => partNameKey(r._newPart.name) || r._newPart.part_number.toLowerCase())
    ).size
    const mismatches = result?.records.filter(r => r._errors.length === 0 && r._variance !== 0) ?? []
    const blocked = !result || result.fatal.length > 0 || rowErrors.length > 0

    async function handleSubmit() {
        if (blocked) return
        setSubmitError(null)
        try {
            await submitCounts.mutateAsync({ auditId: audit.id, counts: result.counts })
            if (replacing) toast.success(`${auditRef(audit)} counts replaced`)
            onClose()
        } catch (err) {
            setSubmitError(err.message)
        }
    }

    return (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
            <div className="bg-white rounded-xl shadow-2xl w-full max-w-5xl max-h-[90vh] flex flex-col">

                <div className="flex items-center justify-between px-6 py-4 border-b flex-shrink-0">
                    <div>
                        <h2 className="text-lg font-semibold text-gray-900">{replacing ? 'Upload Corrected Sheet' : 'Upload Count Sheet'}</h2>
                        <p className="text-xs text-gray-500 mt-0.5">
                            {step === STEPS.UPLOAD
                                ? `${audit.location?.name} — ${printedCount} line${printedCount === 1 ? '' : 's'} to count (one per part per company)`
                                : `${result?.records.length ?? 0} rows read`}
                        </p>
                    </div>
                    <button onClick={onClose} className="text-gray-400 hover:text-gray-600">
                        <XMarkIcon className="w-5 h-5" />
                    </button>
                </div>

                <div className="flex-1 overflow-y-auto px-6 py-5">

                    {step === STEPS.UPLOAD && (
                        <div className="space-y-5">
                            <div
                                className={`border-2 border-dashed rounded-xl p-12 text-center cursor-pointer transition-colors ${
                                    dragging ? 'border-blue-500 bg-blue-50' : 'border-gray-300 hover:border-blue-400'
                                }`}
                                onDragOver={e => { e.preventDefault(); setDragging(true) }}
                                onDragLeave={() => setDragging(false)}
                                onDrop={handleDrop}
                                onClick={() => fileRef.current?.click()}
                            >
                                <ArrowUpTrayIcon className="w-10 h-10 text-gray-400 mx-auto mb-3" />
                                <p className="text-sm font-medium text-gray-700">
                                    Drop the filled count sheet here, or click to browse
                                </p>
                                <p className="text-xs text-gray-500 mt-1">
                                    The .xlsx downloaded for this audit — .csv works too
                                </p>
                                <input
                                    ref={fileRef}
                                    type="file"
                                    accept=".xlsx,.xls,.csv"
                                    className="hidden"
                                    onChange={e => {
                                        const file = e.target.files?.[0]
                                        if (file) processFile(file)
                                    }}
                                />
                            </div>

                            {parseError && (
                                <p className="text-sm text-red-600 bg-red-50 px-3 py-2 rounded-lg">{parseError}</p>
                            )}

                            <div className="text-xs text-gray-500 space-y-1">
                                <p>Every printed row needs a number in <span className="font-mono">counted_qty</span> — a blank row is rejected rather than treated as zero.</p>
                                <p>Anything found on the shelf but not listed goes on the blank rows at the foot of the sheet: write the part's code (e.g. PRT-57) or its name, Belongs to and the quantity. The sheet's Part catalogue tab lists every part with its code. A part that isn't in the catalogue at all can be added while you upload.</p>
                                {replacing && (
                                    <p>The counts uploaded {audit.counts_uploaded_by_name ? `by ${audit.counts_uploaded_by_name}` : 'earlier'} are replaced by this sheet. Reasons stay on lines whose count doesn't change.</p>
                                )}
                            </div>
                        </div>
                    )}

                    {step === STEPS.VALIDATE && result && (
                        <div className="space-y-4">
                            <div className="flex gap-2 flex-wrap">
                                <span className="text-xs px-2 py-1 bg-gray-100 rounded-full text-gray-600">
                                    {result.records.length} rows
                                </span>
                                {rowErrors.length > 0 && (
                                    <span className="text-xs px-2 py-1 bg-red-100 rounded-full text-red-700 flex items-center gap-1">
                                        <ExclamationTriangleIcon className="w-3 h-3" />
                                        {rowErrors.length} to fix
                                    </span>
                                )}
                                {foundRows.length > 0 && (
                                    <span className="text-xs px-2 py-1 bg-blue-100 rounded-full text-blue-700">
                                        {foundRows.length} found on shelf
                                    </span>
                                )}
                                {newPartCount > 0 && (
                                    <span className="text-xs px-2 py-1 bg-purple-100 rounded-full text-purple-700">
                                        {newPartCount} new part{newPartCount === 1 ? '' : 's'} to add
                                    </span>
                                )}
                                {!blocked && (
                                    <>
                                        <span className="text-xs px-2 py-1 bg-yellow-100 rounded-full text-yellow-700">
                                            {mismatches.length} mismatch{mismatches.length === 1 ? '' : 'es'}
                                        </span>
                                        <span className="text-xs px-2 py-1 bg-green-100 rounded-full text-green-700 flex items-center gap-1">
                                            <CheckCircleIcon className="w-3 h-3" />
                                            Ready to upload
                                        </span>
                                    </>
                                )}
                            </div>

                            {result.fatal.map((msg, i) => (
                                <p key={i} className="text-sm text-red-700 bg-red-50 border border-red-200 px-3 py-2 rounded-lg">
                                    {msg}
                                </p>
                            ))}

                            <div className="overflow-x-auto border rounded-lg max-h-[45vh]">
                                <table className="min-w-full text-xs">
                                    <thead className="bg-gray-50 text-gray-600 text-left sticky top-0">
                                        <tr>
                                            <th className="px-3 py-2 font-medium w-10">Row</th>
                                            <th className="px-3 py-2 font-medium">Part</th>
                                            <th className="px-3 py-2 font-medium">Belongs to</th>
                                            <th className="px-3 py-2 font-medium text-right w-24">{replacing ? 'Expected' : 'System'}</th>
                                            <th className="px-3 py-2 font-medium text-right w-24">Counted</th>
                                            <th className="px-3 py-2 font-medium text-right w-24">Difference</th>
                                            <th className="px-3 py-2 font-medium min-w-64">Status</th>
                                        </tr>
                                    </thead>
                                    <tbody className="divide-y divide-gray-100">
                                        {result.records.map(rec => {
                                            const hasErr = rec._errors.length > 0
                                            const adding = addingRow === rec._rowIndex
                                            return (
                                                <Fragment key={rec._rowIndex}>
                                                <tr className={hasErr ? 'bg-red-50' : rec._isFound ? 'bg-blue-50' : ''}>
                                                    <td className="px-3 py-1.5 text-gray-400">{rec._rowIndex}</td>
                                                    <td className="px-3 py-1.5 text-gray-900">
                                                        {rec._partLabel}
                                                        {rec._isFound && !hasErr && (
                                                            <span className="ml-2 text-blue-600">found on shelf</span>
                                                        )}
                                                        {rec._partId && addedIds.has(rec._partId) && (
                                                            <span className="ml-1 text-purple-700">· new part</span>
                                                        )}
                                                    </td>
                                                    <td className="px-3 py-1.5 text-gray-700 whitespace-nowrap">
                                                        {rec._company ? companyShortLabel(rec._company) : '—'}
                                                    </td>
                                                    <td className="px-3 py-1.5 text-right text-gray-500">
                                                        {hasErr ? '—' : rec._systemQty}
                                                    </td>
                                                    <td className="px-3 py-1.5 text-right text-gray-900">
                                                        {rec._countedQty ?? '—'}
                                                    </td>
                                                    <td className={`px-3 py-1.5 text-right font-medium ${
                                                        hasErr || rec._variance === null ? 'text-gray-400'
                                                            : rec._variance < 0 ? 'text-red-600'
                                                            : rec._variance > 0 ? 'text-green-700' : 'text-gray-400'
                                                    }`}>
                                                        {hasErr || rec._variance === null
                                                            ? '—'
                                                            : rec._variance > 0 ? `+${rec._variance}` : rec._variance}
                                                    </td>
                                                    <td className="px-3 py-1.5">
                                                        {hasErr ? (
                                                            <div className="text-red-600 space-y-0.5">
                                                                {rec._errors.map((e, i) => (
                                                                    <div key={i} className="flex items-start gap-1">
                                                                        <ExclamationTriangleIcon className="w-3 h-3 mt-0.5 shrink-0" />
                                                                        {e}
                                                                    </div>
                                                                ))}
                                                                {rec._newPart && !adding && (
                                                                    <button
                                                                        type="button"
                                                                        onClick={() => setAddingRow(rec._rowIndex)}
                                                                        disabled={addingRow !== null}
                                                                        className="mt-1 px-2 py-1 text-xs bg-blue-600 text-white rounded hover:bg-blue-700 disabled:opacity-50"
                                                                    >
                                                                        + Add as new part
                                                                    </button>
                                                                )}
                                                            </div>
                                                        ) : (
                                                            <div>
                                                                <span className="text-green-600 flex items-center gap-1">
                                                                    <CheckCircleIcon className="w-3 h-3" /> OK
                                                                </span>
                                                                {rec._change && <div className="text-amber-700">{rec._change}</div>}
                                                            </div>
                                                        )}
                                                    </td>
                                                </tr>
                                                {adding && (
                                                    <tr className="bg-red-50">
                                                        <td colSpan={7} className="pl-12 pr-3 pb-3">
                                                            <NewPartRowForm
                                                                rec={rec}
                                                                parts={catalogue}
                                                                unit={unitFor(rec._newPart.unit)}
                                                                onCreated={part => partAdded(rec._rowIndex, part)}
                                                                onCancel={() => setAddingRow(null)}
                                                            />
                                                        </td>
                                                    </tr>
                                                )}
                                                </Fragment>
                                            )
                                        })}
                                    </tbody>
                                </table>
                            </div>

                            {result.dropped.length > 0 && (
                                <p className="text-sm text-amber-800 bg-amber-50 border border-amber-200 px-3 py-2 rounded-lg">
                                    Found on the shelf in the last upload but not on this sheet — will be dropped: {result.dropped.join(', ')}
                                </p>
                            )}

                            {submitError && (
                                <p className="text-sm text-red-600 bg-red-50 px-3 py-2 rounded-lg">{submitError}</p>
                            )}
                        </div>
                    )}
                </div>

                <div className="px-6 py-4 border-t bg-gray-50 rounded-b-xl flex justify-between items-center flex-shrink-0">
                    <div>
                        {step === STEPS.VALIDATE && (
                            <button
                                type="button"
                                onClick={() => { setStep(STEPS.UPLOAD); setRows(null); setChosen({}); setAddingRow(null); setSubmitError(null) }}
                                className="text-sm text-gray-600 hover:text-gray-900"
                            >
                                ← Choose another file
                            </button>
                        )}
                    </div>
                    <div className="flex gap-3">
                        <button
                            type="button"
                            onClick={onClose}
                            className="px-4 py-2 text-sm text-gray-700 border rounded-lg hover:bg-gray-100"
                        >
                            Cancel
                        </button>
                        {step === STEPS.VALIDATE && (
                            <button
                                type="button"
                                onClick={handleSubmit}
                                disabled={blocked || submitCounts.isPending}
                                className="px-5 py-2 text-sm bg-blue-600 text-white rounded-lg hover:bg-blue-700 disabled:opacity-50"
                            >
                                {submitCounts.isPending
                                    ? (replacing ? 'Replacing…' : 'Uploading…')
                                    : (replacing ? 'Replace counts' : 'Upload counts')}
                            </button>
                        )}
                    </div>
                </div>
            </div>
        </div>
    )
}

/** The New part form under a found row, filled from it (MAIN-133). No pictures: finance can't add them (MAIN-177). */
function NewPartRowForm({ rec, parts, unit, onCreated, onCancel }) {
    return (
        <div className="max-w-xl">
            <NewPartInlineForm
                parts={parts}
                withPictures={false}
                title={`New part — filled from row ${rec._rowIndex}`}
                initial={{ name: rec._newPart.name, part_number: rec._newPart.part_number, unit: unit.unit }}
                note={
                    <div className="space-y-1">
                        {unit.unknown && (
                            <p className="text-xs text-amber-800">
                                The sheet says unit “{unit.unknown}”, which isn't in Part Units — check the unit.
                            </p>
                        )}
                        <p className="text-xs text-gray-600">
                            The part is added to the catalogue straight away, even if this sheet is not uploaded. Its Expected is 0; Counted is what the row says.
                        </p>
                    </div>
                }
                onCreated={onCreated}
                onCancel={onCancel}
            />
        </div>
    )
}

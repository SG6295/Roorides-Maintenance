import { useState } from 'react'
import { createPortal } from 'react-dom'
import { Link } from 'react-router-dom'
import { XMarkIcon } from '@heroicons/react/24/outline'
import InvoiceDetailsFields from './InvoiceDetailsFields'
import JobCardInvoiceFields from './JobCardInvoiceFields'
import DocumentUpload from '../suppliers/DocumentUpload'
import SupplierPicker from '../suppliers/SupplierPicker'
import { validateInvoiceForm } from './invoiceForm'
import { useTdsRates } from '../../hooks/useTds'
import {
    resubmissionStart,
    resubmissionChanges,
    resubmissionProblem,
    resubmissionPayload,
    rejectionEntry,
} from './resubmission'
import { fmtDateTime } from './format'
import { useOutsourceInvoiceHistory, useResubmitOutsourceInvoice, useJobCardIssues } from '../../hooks/useOutsourceInvoices'
import { useParts } from '../../hooks/useParts'
import { useApprovedSuppliers } from '../../hooks/useSuppliers'
import { formatBatchNumber, batchPath } from '../../utils/batchNumber'
import { formatPurchaseNumber, purchaseInvoicePath } from '../../utils/purchaseInvoice'
import { todayLocal } from '../../utils/datetime'
import { supplierLabel } from '../../utils/codeLabels'
import { useToast } from '../../hooks/useFeedback'
import { linesToSaved, scrapBlockLink } from '../../utils/invoiceLines'

/**
 * Corrects and resubmits a rejected invoice (MAIN-120), from the Invoices list
 * or the job card page: the file, the supplier and the invoice fields, with an optional
 * note to finance. `invoice` is a row in the list's shape (invoice_list_rows, MAIN-172).
 *
 * A multi-vehicle invoice's or purchase's lines change only on its own page, which
 * resubmits in the same save; when the Approved Amount no longer matches them the popup
 * says so and links there. Rendered in a portal, as the list's cells are no-wrap.
 *
 * A job card invoice's lines (MAIN-214) are corrected here, in the same form the job card
 * has. `issues` are the job card's work items when the caller already has them (the job
 * card page); from the Invoices list they are fetched.
 */
export default function ResubmitInvoiceModal({ invoice, onClose, issues: givenIssues = null, onResubmitted }) {
    const toast = useToast()
    const resubmit = useResubmitOutsourceInvoice()
    const { data: history = [] } = useOutsourceInvoiceHistory(invoice.id)
    const { data: suppliers = [] } = useApprovedSuppliers()
    const todayStr = todayLocal()

    const [start] = useState(() => resubmissionStart(invoice))
    const [supplierId, setSupplierId] = useState(start.supplierId)
    const [fileUrl, setFileUrl] = useState(start.fileUrl)
    const [form, setForm] = useState(start.form)
    const [note, setNote] = useState('')
    const [showErrors, setShowErrors] = useState(false)

    const batch = invoice.batch_service
    const purchase = invoice.purchase_invoice
    const refurbishment = purchase?.kind === 'refurbishment'
    const owner = batch ?? purchase ?? invoice.job_card
    const currentSupplier = owner?.supplier ? { id: owner.supplier.id, name: owner.supplier.entity_name, number: owner.supplier.supplier_number } : null
    const supplierName = id => {
        const s = suppliers.find(sp => sp.id === id)
        if (s) return supplierLabel(s.entity_name, s.supplier_number)
        return id === currentSupplier?.id ? supplierLabel(currentSupplier.name, currentSupplier.number) : ''
    }

    const current = { supplierId, fileUrl, form }
    // A purchase's GST is on its lines; a multi-vehicle invoice carries its GST breakdown
    // (MAIN-166); a job card invoice its own lines (MAIN-214).
    const jobCardInvoice = !batch && !purchase
    const gst = !!batch
    const rules = { gst, lines: jobCardInvoice }
    const { data: fetchedIssues = [] } = useJobCardIssues(invoice.job_card?.id, { enabled: jobCardInvoice && !givenIssues })
    const { data: parts = [] } = useParts()
    const issues = givenIssues ?? fetchedIssues
    // MAIN-222: the Advance must leave room for the TDS on the labour, at the chosen supplier's PAN rate.
    const { data: tdsRates } = useTdsRates()
    const tds = jobCardInvoice && suppliers.length ? { pan: suppliers.find(sp => sp.id === supplierId)?.pan_number ?? null, rates: tdsRates } : null
    const errors = validateInvoiceForm(form, todayStr, { ...rules, issueCount: issues.length, tds })
    const changes = resubmissionChanges(start, current, supplierName, rules)
    const problem = resubmissionProblem(invoice, start, current, {
        invalid: Object.keys(errors).length > 0,
        changes,
    })
    const rejection = rejectionEntry(history)

    const submit = () => {
        setShowErrors(true)
        if (problem) return
        // MAIN-216: changed Part lines change the job card's parts, which then need their
        // scrap decision. The job card page asks for it (onResubmitted); from the Invoices
        // list the exec is told where to go.
        const partsOf = lines => JSON.stringify(linesToSaved(lines).filter(l => l.type === 'part').map(l => [l.id, l.part_id, l.issue_id, l.quantity]))
        const partsChanged = jobCardInvoice && partsOf(start.form.lines) !== partsOf(form.lines)
        resubmit.mutate(
            { id: invoice.id, resubmission: resubmissionPayload(current, note, rules) },
            {
                onSuccess: () => {
                    onClose()
                    if (onResubmitted) onResubmitted()
                    else if (partsChanged) {
                        toast.success(`Resubmitted. The invoice's parts changed — open job card #${invoice.job_card?.job_card_number ?? ''} to decide their scrap.`)
                    }
                },
            },
        )
    }

    return createPortal(
        <div className="fixed inset-0 z-50 overflow-y-auto whitespace-normal text-left">
            <div className="fixed inset-0 bg-black bg-opacity-50" onClick={onClose} />

            <div className="flex min-h-full items-end justify-center sm:items-center sm:p-4">
                <div role="dialog" aria-labelledby="resubmit-invoice-title" className={`relative bg-white rounded-t-2xl sm:rounded-2xl shadow-xl w-full ${jobCardInvoice ? 'max-w-6xl' : 'max-w-2xl'}`}>
                    <div className="flex items-center justify-between p-5 border-b">
                        <h3 id="resubmit-invoice-title" className="text-lg font-semibold text-gray-900">
                            Resubmit invoice {invoice.invoice_no}
                        </h3>
                        <button type="button" onClick={onClose} aria-label="Close" className="text-gray-500 hover:text-gray-600 p-1">
                            <XMarkIcon className="w-6 h-6" />
                        </button>
                    </div>

                    <div className="p-5 space-y-5">
                        {/* ── Why it was rejected ── */}
                        <div className="text-sm bg-red-50 border border-red-200 rounded-lg p-3">
                            <p className="font-medium text-red-800">Rejected: {invoice.finance_remark || '—'}</p>
                            {rejection && (
                                <p className="text-xs text-red-700 mt-0.5">
                                    {rejection.performed_by_name || 'Someone'}, {fmtDateTime(rejection.performed_at)}
                                </p>
                            )}
                        </div>

                        {/* ── File ── */}
                        <div>
                            <p className="text-sm font-medium text-gray-700 mb-1.5">
                                Invoice file <span className="text-red-500">*</span>
                            </p>
                            <DocumentUpload label="" required value={fileUrl} onChange={url => setFileUrl(url || '')} />
                        </div>

                        {/* ── Supplier ── */}
                        <div>
                            <p className="text-sm font-medium text-gray-700 mb-1.5">
                                Supplier {start.supplierId && <span className="text-red-500">*</span>}
                            </p>
                            <SupplierPicker value={supplierId} onChange={setSupplierId} current={currentSupplier} />
                        </div>

                        {/* ── Invoice fields ── */}
                        {jobCardInvoice ? (
                            <JobCardInvoiceFields
                                form={form}
                                setForm={setForm}
                                errors={errors}
                                showErrors={showErrors}
                                todayStr={todayStr}
                                issues={issues}
                                parts={parts}
                                idPrefix="resubmit-invoice"
                            />
                        ) : (
                            <InvoiceDetailsFields
                                form={form}
                                setForm={setForm}
                                errors={errors}
                                showErrors={showErrors}
                                todayStr={todayStr}
                                dateLabel={purchase ? 'Invoice Date' : 'Date of Activity'}
                                gst={gst}
                                // MAIN-226: a multi-vehicle invoice's date and time change on its own
                                // page, which moves the work items it raised with them.
                                dateNote={batch ? (
                                    <Link to={`${batchPath(batch.batch_number)}?edit=1`} className="text-xs text-blue-600 hover:underline mt-1 inline-block">
                                        Change the date, time or lines on {formatBatchNumber(batch.batch_number)} and resubmit from there →
                                    </Link>
                                ) : undefined}
                            />
                        )}

                        {/* ── Note ── */}
                        <div>
                            <label htmlFor="resubmit-note" className="block text-sm font-medium text-gray-700 mb-1">
                                Note to finance <span className="text-gray-400 font-normal">(optional)</span>
                            </label>
                            <textarea
                                id="resubmit-note"
                                rows={2}
                                value={note}
                                onChange={e => setNote(e.target.value)}
                                className="w-full text-sm border border-gray-300 rounded-lg px-3 py-2 focus:outline-none focus:ring-2 focus:ring-blue-500"
                            />
                        </div>

                        {/* ── What has changed ── */}
                        <div>
                            <p className="text-sm font-medium text-gray-700 mb-1">Changes</p>
                            {changes.length === 0 ? (
                                <p className="text-sm text-gray-400 italic">Nothing changed yet.</p>
                            ) : (
                                <ul className="text-sm text-gray-700 list-disc pl-5 space-y-0.5">
                                    {changes.map(c => <li key={c}>{c}</li>)}
                                </ul>
                            )}
                        </div>

                        {problem && (showErrors || problem.linesMismatch) && (
                            <div className="text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded-lg p-3">
                                <p>{problem.message}</p>
                                {problem.linesMismatch && (
                                    refurbishment ? (
                                        <p className="text-xs mt-1">A refurbishment's lines cannot change, so the Approved Amount must match them.</p>
                                    ) : batch ? (
                                        <Link to={`${batchPath(batch.batch_number)}?edit=1`} className="text-xs text-blue-600 hover:underline mt-1 inline-block">
                                            Change the lines on {formatBatchNumber(batch.batch_number)} and resubmit from there →
                                        </Link>
                                    ) : (
                                        <Link to={purchaseInvoicePath(purchase.purchase_number)} className="text-xs text-blue-600 hover:underline mt-1 inline-block">
                                            Change the lines on {formatPurchaseNumber(purchase.purchase_number)} in Edit Purchase and resubmit from there →
                                        </Link>
                                    )
                                )}
                            </div>
                        )}
                        {resubmit.error && (
                            <p className="text-sm text-red-600">
                                {resubmit.error.message}
                                {scrapBlockLink(resubmit.error) && (
                                    <>
                                        {' '}
                                        <a href={scrapBlockLink(resubmit.error).href} target="_blank" rel="noreferrer" className="font-medium underline">
                                            {scrapBlockLink(resubmit.error).label}
                                        </a>
                                    </>
                                )}
                            </p>
                        )}
                    </div>

                    <div className="flex justify-end gap-3 p-5 border-t">
                        <button
                            type="button"
                            onClick={onClose}
                            className="px-4 py-2 text-sm text-gray-700 border border-gray-300 rounded-lg hover:bg-gray-50"
                        >
                            Cancel
                        </button>
                        <button
                            type="button"
                            onClick={submit}
                            disabled={changes.length === 0 || resubmit.isPending}
                            className="px-4 py-2 text-sm font-medium text-white bg-blue-600 rounded-lg hover:bg-blue-700 disabled:opacity-50 disabled:cursor-not-allowed"
                        >
                            {resubmit.isPending ? 'Resubmitting…' : 'Resubmit to finance'}
                        </button>
                    </div>
                </div>
            </div>
        </div>,
        document.body,
    )
}

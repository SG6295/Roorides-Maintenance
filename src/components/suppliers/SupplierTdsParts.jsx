import { useState } from 'react'
import LedgerModal, { SecondaryButton } from '../supplier-ledger/LedgerModal'
import CustomSelect from '../shared/CustomSelect'
import { useConfirm, useToast } from '../../hooks/useFeedback'
import { checkSupplierPan, useSetSupplierPan, useSetSupplierTdsDefault, useSupplierChangeHistory } from '../../hooks/useTds'
import { PAN_HOLDER_TYPES, normalizePan, panLetter, panProblem } from '../../utils/tds'
import { supplierLabel } from '../../utils/codeLabels'
import { formatDateTime } from '../../utils/datetime'

/**
 * The supplier page's TDS parts (MAIN-222): the PAN's rate, Edit PAN, TDS applicable by default
 * and the Change history card. Only finance and super admin change the PAN or the default; the
 * database refuses anyone else and checks the PAN itself (format, 4th letter, not another supplier's).
 */

export function EditPanModal({ supplier, rates, onClose }) {
    const toast = useToast()
    const setPan = useSetSupplierPan()
    const [pan, setPanText] = useState(supplier.pan_number ?? '')
    const [reason, setReason] = useState('')
    const [errors, setErrors] = useState({})

    const submit = async () => {
        const e = {}
        const typed = normalizePan(pan)
        const local = panProblem(typed, rates)
        if (local) e.pan = local
        else if (typed === normalizePan(supplier.pan_number)) e.pan = "That is already this supplier's PAN."
        if (!reason.trim()) e.reason = 'Required'
        if (!e.pan && typed) {
            try {
                const problem = await checkSupplierPan(typed, supplier.id)
                if (problem) e.pan = problem.message
            } catch (err) {
                e.pan = err.message
            }
        }
        setErrors(e)
        if (Object.keys(e).length) return
        try {
            await setPan.mutateAsync({ supplierId: supplier.id, pan: typed, reason: reason.trim() })
            toast.success(typed ? 'PAN saved.' : 'PAN removed.')
            onClose()
        } catch (err) {
            setErrors({ pan: err.message })
        }
    }

    const typedLetter = panLetter(pan)
    return (
        <LedgerModal
            title="Edit PAN"
            subtitle={supplierLabel(supplier.entity_name, supplier.supplier_number)}
            onClose={onClose}
            footer={<>
                <SecondaryButton onClick={onClose}>Cancel</SecondaryButton>
                <button type="button" onClick={submit} disabled={setPan.isPending}
                    className="px-4 py-2 text-sm font-medium text-white bg-blue-600 rounded-lg hover:bg-blue-700 disabled:opacity-50">
                    {setPan.isPending ? 'Saving…' : 'Save PAN'}
                </button>
            </>}
        >
            <div>
                <label htmlFor="edit-pan" className="block text-sm font-medium text-gray-700 mb-1">PAN</label>
                <input id="edit-pan" value={pan} maxLength={12} autoFocus
                    onChange={ev => { setPanText(ev.target.value.toUpperCase()); setErrors(x => ({ ...x, pan: undefined })) }}
                    className={`w-full font-mono text-sm border rounded-lg px-3 py-2 focus:outline-none focus:ring-2 focus:ring-blue-500 ${errors.pan ? 'border-red-400' : 'border-gray-300'}`} />
                {errors.pan
                    ? <p className="text-xs text-red-600 mt-1">{errors.pan}</p>
                    : <p className="text-xs text-gray-500 mt-1">
                        {normalizePan(pan)
                            ? `4th letter ${typedLetter ?? '—'}${typedLetter && PAN_HOLDER_TYPES[typedLetter] ? ` (${PAN_HOLDER_TYPES[typedLetter]})` : ''}.`
                            : 'Leave it blank to remove the PAN. Without a PAN, TDS on this supplier\'s labour is the No PAN recorded rate.'}
                    </p>}
            </div>
            <div>
                <label htmlFor="edit-pan-reason" className="block text-sm font-medium text-gray-700 mb-1">
                    Reason <span className="text-red-500">*</span>
                </label>
                <input id="edit-pan-reason" value={reason} placeholder="e.g. Copied from the PAN card"
                    onChange={ev => { setReason(ev.target.value); setErrors(x => ({ ...x, reason: undefined })) }}
                    className={`w-full text-sm border rounded-lg px-3 py-2 focus:outline-none focus:ring-2 focus:ring-blue-500 ${errors.reason ? 'border-red-400' : 'border-gray-300'}`} />
                {errors.reason && <p className="text-xs text-red-600 mt-1">{errors.reason}</p>}
            </div>
        </LedgerModal>
    )
}

export function TdsDefaultControl({ supplier, canEdit }) {
    const toast = useToast()
    const confirm = useConfirm()
    const setDefault = useSetSupplierTdsDefault()
    const current = supplier.tds_default ? 'Yes' : 'No'

    const change = async (value) => {
        if (value === current) return
        const reason = await confirm({
            title: `Change TDS applicable by default to ${value}?`,
            message: `Invoices of ${supplier.entity_name} that reach finance from now on will start at TDS applicable = ${value}. Invoices already with finance keep their own setting.`,
            confirmLabel: 'Save',
            tone: 'primary',
            reason: { label: 'Reason', required: true },
        })
        if (reason == null) return
        try {
            await setDefault.mutateAsync({ supplierId: supplier.id, tdsDefault: value === 'Yes', reason })
            toast.success(`TDS applicable by default is now ${value}.`)
        } catch (err) {
            toast.error(err.message)
        }
    }

    return (
        <div className="flex flex-col sm:flex-row sm:items-start gap-1 py-2.5 border-b border-gray-100 last:border-0">
            <span className="text-xs font-medium text-gray-500 sm:w-56 flex-shrink-0">TDS applicable by default</span>
            <div>
                {canEdit ? (
                    <div className="w-28">
                        <CustomSelect value={current} onChange={change} options={['Yes', 'No']} disabled={setDefault.isPending} compact />
                    </div>
                ) : (
                    <span className="text-sm text-gray-900">{current}</span>
                )}
                <p className="text-xs text-gray-500 mt-1">Pre-fills TDS applicable on this supplier's new invoices</p>
            </div>
        </div>
    )
}

const FIELD_LABELS = { pan_number: 'PAN', tds_default: 'TDS applicable by default', payment_terms_days: 'Credit days' }

function historyValue(field, v) {
    if (v == null) return field === 'pan_number' ? 'None' : '—'
    if (field === 'tds_default') return v ? 'Yes' : 'No'
    if (field === 'payment_terms_days') return `${v} days`
    return String(v)
}

export function SupplierChangeHistory({ supplierId }) {
    const { data: rows = [], isLoading } = useSupplierChangeHistory(supplierId)
    return (
        <div className="bg-white rounded-xl border border-gray-200 p-4 mb-8">
            <h3 className="text-sm font-semibold text-gray-900 mb-2">Change history</h3>
            {isLoading ? (
                <p className="text-sm text-gray-500">Loading…</p>
            ) : rows.length === 0 ? (
                <p className="text-sm text-gray-500">No changes to the PAN, TDS applicable by default or credit days yet.</p>
            ) : (
                <div className="overflow-x-auto">
                    <table className="min-w-full text-sm">
                        <thead className="text-xs uppercase tracking-wide text-gray-600 bg-gray-50">
                            <tr>
                                <th className="text-left px-3 py-2 font-medium">When</th>
                                <th className="text-left px-3 py-2 font-medium">Who</th>
                                <th className="text-left px-3 py-2 font-medium">Change</th>
                                <th className="text-left px-3 py-2 font-medium">Reason</th>
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-gray-100">
                            {rows.map((r, i) => (
                                <tr key={i}>
                                    <td className="px-3 py-2 whitespace-nowrap text-gray-700">{formatDateTime(r.performed_at)}</td>
                                    <td className="px-3 py-2 text-gray-700">{r.performed_by_name ?? '—'}</td>
                                    <td className="px-3 py-2 text-gray-900">
                                        {FIELD_LABELS[r.field]}: {historyValue(r.field, r.old_value)} → {historyValue(r.field, r.new_value)}
                                    </td>
                                    <td className="px-3 py-2 text-gray-700">{r.reason || '—'}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            )}
        </div>
    )
}

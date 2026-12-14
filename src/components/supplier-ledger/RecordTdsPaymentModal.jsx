import { useState } from 'react'
import LedgerModal, { CompanyLine, PrimaryButton, SecondaryButton } from './LedgerModal'
import CustomSelect from '../shared/CustomSelect'
import { BANK_OPTIONS, PAYMENT_METHODS } from '../../constants/outsourceInvoices'
import { fmtBalance } from '../../utils/supplierLedger'
import { supplierLabel } from '../../utils/codeLabels'
import { todayLocal, formatDate } from '../../utils/datetime'
import { rupeesFull } from '../../utils/tds'

/**
 * Record TDS payment (MAIN-222): one challan paid to the government, covering whole TDS entries
 * (and any reconciliation difference that raised what is owed). The amount is the total of the
 * entries ticked — never typed. record_tds_payment holds the same rules.
 *
 * `choices`: useTdsPaymentChoices — [{ id, kind, amount, due_date, bucket, ref, supplier, … }].
 */
export default function RecordTdsPaymentModal({ company, balance, choices, mutation, onSubmit, onClose }) {
    const today = todayLocal()
    const [ticked, setTicked] = useState({})
    const [form, setForm] = useState({ challanNo: '', paidOn: today, method: 'NEFT', bank: '', utr: '' })
    const [showErrors, setShowErrors] = useState(false)
    const set = patch => setForm(f => ({ ...f, ...patch }))

    const rows = choices.data ?? []
    const chosen = rows.filter(r => ticked[r.id])
    const totalPaise = chosen.reduce((s, r) => s + Math.round(Number(r.amount) * 100), 0)

    const errors = {}
    if (chosen.length === 0) errors.entries = 'Tick the TDS entries this payment covers.'
    if (!form.challanNo.trim()) errors.challanNo = 'Required'
    if (!form.paidOn) errors.paidOn = 'Required'
    else if (form.paidOn > today) errors.paidOn = 'Cannot be in the future'
    if (!form.method) errors.method = 'Required'
    if (form.method !== 'Cash' && !form.bank) errors.bank = 'Required'
    if (form.method !== 'Cash' && !form.utr.trim()) errors.utr = 'Required'
    const err = k => showErrors && errors[k] && <p className="text-xs text-red-600 mt-1">{errors[k]}</p>

    const submit = () => {
        if (Object.keys(errors).length) { setShowErrors(true); return }
        onSubmit({
            company,
            challan_no: form.challanNo.trim(),
            paid_on: form.paidOn,
            payment_method: form.method,
            bank: form.method === 'Cash' ? null : form.bank,
            utr: form.method === 'Cash' ? null : form.utr.trim(),
            entries: chosen.map(r => r.id),
        })
    }

    const inputClass = 'w-full text-sm border border-gray-300 rounded-lg px-3 py-2 focus:outline-none focus:ring-2 focus:ring-blue-500'
    const label = (text, htmlFor) => (
        <label htmlFor={htmlFor} className="block text-xs font-medium text-gray-600 mb-1">{text} <span className="text-red-500">*</span></label>
    )
    const after = Math.round(Number(balance ?? 0) * 100) - totalPaise

    return (
        <LedgerModal
            wide
            title="Record TDS payment"
            subtitle={`TDS to pay the government · balance ${fmtBalance(balance, 'tds')}`}
            onClose={onClose}
            footer={<>
                <SecondaryButton onClick={onClose}>Cancel</SecondaryButton>
                <PrimaryButton onClick={submit} disabled={mutation.isPending || choices.isLoading}>
                    {mutation.isPending ? 'Saving…' : 'Record TDS payment'}
                </PrimaryButton>
            </>}
        >
            <CompanyLine company={company} what="TDS payment" />

            <section className="space-y-2">
                <div>
                    <h4 className="text-sm font-semibold text-gray-800">TDS entries this pays</h4>
                    <p className="text-xs text-gray-500">Earliest due first. Each entry is paid whole.</p>
                </div>
                {choices.isLoading ? (
                    <p className="text-sm text-gray-500">Loading…</p>
                ) : choices.error ? (
                    <p className="text-sm text-red-600">Could not load the TDS to pay: {choices.error.message}</p>
                ) : rows.length === 0 ? (
                    <p className="text-sm text-gray-500 rounded-lg border border-dashed border-gray-300 px-3 py-3">No TDS is waiting to be paid.</p>
                ) : rows.map(r => (
                    <label key={r.id} className={`flex flex-wrap items-center gap-3 rounded-lg border px-3 py-2 cursor-pointer ${ticked[r.id] ? 'border-blue-300 bg-blue-50/60' : 'border-gray-200'}`}>
                        <input type="checkbox" checked={!!ticked[r.id]} onChange={() => setTicked(t => ({ ...t, [r.id]: !t[r.id] }))} />
                        <span className="flex-1 min-w-[14rem]">
                            <span className="block text-sm font-medium text-gray-900">
                                {r.kind === 'adjustment'
                                    ? `Reconciliation of ${formatDate(r.as_of)}`
                                    : <>{String(r.ref ?? '').replace(/^JC #/, 'Job card #')}<span className="font-normal text-gray-500"> · {supplierLabel(r.supplier, r.supplier_number)} · {Number(r.rate)}%</span></>}
                            </span>
                            <span className="block text-xs text-gray-500">
                                {r.kind === 'adjustment' ? `${r.reason ?? ''} · due ${formatDate(r.due_date)}` : `${r.pan ? `PAN ${r.pan}` : 'No PAN recorded'} · due ${formatDate(r.due_date)}`}
                            </span>
                        </span>
                        <span className={`text-[11px] font-semibold px-2 py-0.5 rounded-full whitespace-nowrap ${r.bucket === 'overdue' ? 'bg-red-100 text-red-800' : 'bg-gray-100 text-gray-700'}`}>
                            {r.bucket === 'overdue' ? 'Overdue' : `Due ${formatDate(r.due_date)}`}
                        </span>
                        <span className="w-28 text-right text-sm font-semibold tabular-nums">{rupeesFull(Math.round(Number(r.amount) * 100))}</span>
                    </label>
                ))}
                {err('entries')}
            </section>

            <div className="grid grid-cols-2 gap-3">
                <div>
                    {label('Challan No', 'tds-challan')}
                    <input id="tds-challan" value={form.challanNo} onChange={e => set({ challanNo: e.target.value })} className={inputClass} />
                    {err('challanNo')}
                </div>
                <div>
                    {label('Date paid', 'tds-date')}
                    <input id="tds-date" type="date" max={today} value={form.paidOn} onChange={e => set({ paidOn: e.target.value })} className={inputClass} />
                    {err('paidOn')}
                </div>
                <div>
                    <span className="block text-xs font-medium text-gray-600 mb-1">Method <span className="text-red-500">*</span></span>
                    <CustomSelect value={form.method} onChange={v => set({ method: v })} options={PAYMENT_METHODS} />
                    {err('method')}
                </div>
                {form.method !== 'Cash' && (
                    <div>
                        <span className="block text-xs font-medium text-gray-600 mb-1">Bank <span className="text-red-500">*</span></span>
                        <CustomSelect value={form.bank} onChange={v => set({ bank: v })} options={BANK_OPTIONS} placeholder="Choose bank" error={showErrors && errors.bank} />
                        {err('bank')}
                    </div>
                )}
                {form.method !== 'Cash' && (
                    <div className="col-span-2">
                        {label('UTR', 'tds-utr')}
                        <input id="tds-utr" value={form.utr} onChange={e => set({ utr: e.target.value })} className={inputClass} />
                        {err('utr')}
                    </div>
                )}
            </div>

            <div className="rounded-lg border border-gray-200 px-3 py-2.5 grid grid-cols-[1fr_auto] gap-y-1 text-sm">
                <span className="font-semibold text-gray-900">Paid value — worked out ({chosen.length} {chosen.length === 1 ? 'entry' : 'entries'})</span>
                <span className="text-right tabular-nums font-semibold text-gray-900">{rupeesFull(totalPaise)}</span>
                <span className="text-gray-500">Balance now</span>
                <span className="text-right tabular-nums">{fmtBalance(balance, 'tds')}</span>
                <span className="text-gray-500">After this TDS payment</span>
                <span className="text-right tabular-nums font-semibold">{fmtBalance(after / 100, 'tds')}</span>
            </div>

            {mutation.error && <p className="text-sm text-red-600">{mutation.error.message}</p>}
        </LedgerModal>
    )
}

import { useState } from 'react'
import CustomSelect from '../shared/CustomSelect'
import LedgerModal, { CompanyLine, PrimaryButton, SecondaryButton } from './LedgerModal'
import { PAYMENT_METHODS, BANK_OPTIONS } from '../../constants/outsourceInvoices'
import { paiseToInput, toPaise } from '../../utils/settlement'
import { todayLocal } from '../../utils/datetime'
import { invoiceOwner, fmtBalance } from '../../utils/supplierLedger'
import { computePayment, advanceDefault, invoiceDefault, paymentPayload, emptyPaymentForm, isReconciliation, rupees } from '../../utils/paymentChoices'
import { fmtMoney, fmtDate } from '../outsource-invoices/format'
import { supplierLabel } from '../../utils/codeLabels'

/**
 * Records money going out (MAIN-119, MAIN-178): a Bill accounted payment to a supplier
 * (with TDS), or a repayment to a person who paid a supplier upfront (no TDS).
 *
 * Finance ticks the invoices it covers — each filled with what is still due, lowered for
 * a part payment, never raised above it — and any unadjusted advances it uses; Paid value
 * is worked out from those, so a payment can't overpay. **Is advance** records money paid
 * ahead instead (the supplier before the bill; the person ahead of time), with no
 * invoices. When advances cover the invoices, nothing is paid out and no method, bank or
 * UTR is asked: an "Advance adjusted" entry. The arithmetic is paymentChoices.js; the
 * database function behind `onSubmit` makes the binding checks.
 *
 * A reconciliation entry is ticked here too (MAIN-209): one the company owes sits with
 * the invoices and is paid like one; one in the company's favour sits with the advances
 * and is used like one.
 *
 * side: 'supplier' | 'person'. choices: the useSupplierPaymentChoices /
 * useAdvanceRepaymentChoices query. onSubmit(paymentPayload) — the caller maps `paid` /
 * `tds` to its function's keys. `company` is the tab's (MAIN-162), shown fixed.
 */
export default function RecordPaymentModal({ title, subtitle, company, balance, side, personName, choices, mutation, onSubmit, onClose }) {
    const withTds = side === 'supplier'
    const today = todayLocal()
    const [form, setForm] = useState(() => emptyPaymentForm(today))
    const [showErrors, setShowErrors] = useState(false)
    const set = patch => setForm(f => ({ ...f, ...patch }))

    const data = choices.data ?? { invoices: [], advances: [] }
    const r = computePayment(data, form, { withTds })
    const errors = { ...r.errors }
    if (!form.paidOn) errors.paidOn = 'Required'
    else if (form.paidOn > today) errors.paidOn = 'Cannot be in the future'
    const blocked = Object.keys(errors).length > 0

    const balancePaise = Math.round(Number(balance ?? 0) * 100)
    const goesOut = Math.max(isNaN(r.paid) ? 0 : r.paid, 0) + r.tds
    const after = balancePaise - goesOut

    const toggleInvoice = row => setForm(f => {
        const sel = { ...f.sel }
        if (sel[row.invoice_id] !== undefined) delete sel[row.invoice_id]
        else sel[row.invoice_id] = invoiceDefault(row)
        return { ...f, sel }
    })
    const toggleAdvance = row => setForm(f => {
        const adv = { ...f.adv }
        if (adv[row.id] !== undefined) delete adv[row.id]
        else adv[row.id] = paiseToInput(advanceDefault(r, row.id))
        return { ...f, adv }
    })

    const submit = () => {
        if (blocked) {
            setShowErrors(true)
            return
        }
        onSubmit(paymentPayload(r, form))
    }

    const words = withTds
        ? {
            what: 'payment',
            advanceHint: 'Paying before the bill is accepted. No invoice is chosen; it stays on the statement as an unadjusted advance until a later payment uses it. Also the way to pay a bill that is still New or on Hold.',
            invoicesHeading: 'Invoices this pays',
            invoicesNote: 'Accepted by finance, earliest due first.',
            advancesHeading: 'Unadjusted advances — tick to use against the invoices above',
            advancesNote: 'The Wednesday figures on the statement already count these against the earliest-due invoices. Tick them here to record which invoice they settle.',
            none: 'No invoices are open. To pay ahead of the bill, tick Is advance.',
            amountLabel: 'Paid value (₹)',
            ticked: 'Invoices ticked',
            advanceWord: 'Advance paid',
        }
        : {
            what: 'repayment',
            advanceHint: `Money handed to ${personName} ahead of time, such as a float for upcoming work. No advance is chosen; it stays unadjusted until a later repayment uses it.`,
            invoicesHeading: 'Advances this repays',
            invoicesNote: `${personName}'s advance on each accepted invoice, earliest due first.`,
            advancesHeading: `Money already given to ${personName} — tick to use against the advances above`,
            advancesNote: `The Wednesday figures on the statement already count this against ${personName}'s earliest-due advances. Tick it here to record which advance it settles.`,
            none: `No advances are open. To give ${personName} money ahead of time, tick Is advance.`,
            amountLabel: 'Amount (₹)',
            ticked: 'Advances ticked',
            advanceWord: 'Given ahead',
        }

    const saveLabel = form.isAdvance ? 'Record advance' : r.adjustmentOnly ? 'Adjust advance' : title
    const inputClass = 'w-full text-sm border border-gray-300 rounded-lg px-3 py-2 focus:outline-none focus:ring-2 focus:ring-blue-500'
    const err = k => showErrors && errors[k] && <p className="text-xs text-red-600 mt-1">{errors[k]}</p>
    const label = (text, htmlFor, required = true) => (
        <label htmlFor={htmlFor} className="block text-xs font-medium text-gray-600 mb-1">
            {text} {required && <span className="text-red-500">*</span>}
        </label>
    )

    return (
        <LedgerModal
            wide
            title={title}
            subtitle={`${subtitle} · balance ${fmtBalance(balance, side)}`}
            onClose={onClose}
            footer={<>
                <SecondaryButton onClick={onClose}>Cancel</SecondaryButton>
                <PrimaryButton onClick={submit} disabled={mutation.isPending || choices.isLoading}>
                    {mutation.isPending ? 'Saving…' : saveLabel}
                </PrimaryButton>
            </>}
        >
            <CompanyLine company={company} what={words.what} />

            <label className={`flex gap-3 items-start rounded-lg border px-3 py-2.5 cursor-pointer ${form.isAdvance ? 'border-amber-300 bg-amber-50' : 'border-gray-200'}`}>
                <input type="checkbox" className="mt-0.5" checked={form.isAdvance} onChange={e => { set({ isAdvance: e.target.checked }); setShowErrors(false) }} />
                <span>
                    <span className="block text-sm font-medium text-gray-900">Is advance</span>
                    <span className="block text-xs text-gray-600 mt-0.5">{words.advanceHint}</span>
                </span>
            </label>

            {!form.isAdvance && (
                <>
                    <section className="space-y-2">
                        <div>
                            <h4 className="text-sm font-semibold text-gray-800">{words.invoicesHeading}</h4>
                            <p className="text-xs text-gray-500">
                                {words.invoicesNote}
                                {r.invoiceRows.some(isReconciliation) && ' A reconciliation difference the company owes is listed here too, and is paid the same way.'}
                            </p>
                        </div>
                        {choices.isLoading ? (
                            <p className="text-sm text-gray-500">Loading…</p>
                        ) : choices.error ? (
                            <p className="text-sm text-red-600">Could not load the open invoices: {choices.error.message}</p>
                        ) : r.invoiceRows.length === 0 ? (
                            <p className="text-sm text-gray-500 rounded-lg border border-dashed border-gray-300 px-3 py-3">{words.none}</p>
                        ) : (
                            r.invoiceRows.map(row => (
                                <ChoiceRow
                                    key={row.invoice_id}
                                    row={row}
                                    title={isReconciliation(row) ? reconciliationTitle(row) : <InvoiceTitle row={row} />}
                                    sub={isReconciliation(row) ? reconciliationSub(row, withTds ? 'paid' : 'repaid', `due ${fmtDate(row.due_date)}`) : invoiceSub(row, withTds)}
                                    chip={<RunChip row={row} />}
                                    figureLabel={withTds ? 'Still due' : 'Still to repay'}
                                    figure={rupees(row.due)}
                                    onToggle={() => toggleInvoice(row)}
                                    onAmount={v => setForm(f => ({ ...f, sel: { ...f.sel, [row.invoice_id]: v } }))}
                                    ariaLabel={`Amount for ${isReconciliation(row) ? reconciliationTitle(row) : invoiceOwner(asLine(row))?.label ?? row.invoice_no}`}
                                />
                            ))
                        )}
                    </section>

                    {r.advanceRows.length > 0 && (
                        <section className="space-y-2">
                            <div>
                                <h4 className="text-sm font-semibold text-gray-800">{words.advancesHeading}</h4>
                                <p className="text-xs text-gray-500">
                                    {words.advancesNote}
                                    {r.advanceRows.some(isReconciliation) && " A reconciliation difference in the company's favour is listed here too, and is used the same way."}
                                </p>
                            </div>
                            {r.advanceRows.map(row => (
                                <ChoiceRow
                                    key={row.id}
                                    row={row}
                                    title={isReconciliation(row) ? reconciliationTitle(row) : `${words.advanceWord} · ${fmtDate(row.paid_on)}`}
                                    sub={isReconciliation(row)
                                        ? reconciliationSub({ ...row, payable: paiseToInput(row.total), paid: row.used }, 'used', "in the company's favour")
                                        : [rupees(row.total), row.payment_method, row.utr && `UTR ${row.utr}`, Number(row.used) > 0 && `${fmtMoney(row.used)} already used`].filter(Boolean).join(' · ')}
                                    figureLabel="Not yet used"
                                    figure={rupees(row.left)}
                                    onToggle={() => toggleAdvance(row)}
                                    onAmount={v => setForm(f => ({ ...f, adv: { ...f.adv, [row.id]: v } }))}
                                    ariaLabel={isReconciliation(row) ? `Amount of the ${reconciliationTitle(row)} to use` : `Amount of the ${fmtDate(row.paid_on)} advance to use`}
                                />
                            ))}
                        </section>
                    )}
                </>
            )}

            <div className="grid grid-cols-2 gap-3">
                {form.isAdvance && (
                    <div>
                        {label(words.amountLabel, 'pm-amount')}
                        <input id="pm-amount" inputMode="decimal" value={form.amount} onChange={e => set({ amount: e.target.value })} className={inputClass} />
                        {err('amount')}
                    </div>
                )}
                {withTds && (
                    <div>
                        {label('TDS (₹)', 'pm-tds', false)}
                        <input id="pm-tds" inputMode="decimal" value={form.tds} onChange={e => set({ tds: e.target.value })} className={inputClass} />
                        {errors.tds && <p className="text-xs text-red-600 mt-1">{errors.tds}</p>}
                    </div>
                )}
                <div>
                    {label(r.adjustmentOnly ? 'Date' : 'Date paid', 'pm-date')}
                    <input id="pm-date" type="date" max={today} value={form.paidOn} onChange={e => set({ paidOn: e.target.value })} className={inputClass} />
                    {err('paidOn')}
                </div>
            </div>

            {!form.isAdvance && (
                <div className="rounded-lg border border-gray-200 px-3 py-2.5 grid grid-cols-[1fr_auto] gap-y-1 text-sm">
                    <span className="text-gray-500">{words.ticked} ({r.invoiceRows.filter(x => x.on).length})</span>
                    <span className="text-right tabular-nums">{rupees(r.invoiceTotal)}</span>
                    {withTds && <><span className="text-gray-500">Less TDS</span><span className="text-right tabular-nums">{r.tds ? `− ${rupees(r.tds)}` : '₹0.00'}</span></>}
                    <span className="text-gray-500">Less advances used</span>
                    <span className="text-right tabular-nums">{r.advanceTotal ? `− ${rupees(r.advanceTotal)}` : '₹0.00'}</span>
                    <span className="font-semibold text-gray-900 border-t border-gray-200 pt-1.5 mt-0.5">{words.amountLabel.replace(' (₹)', '')} — worked out</span>
                    <span className={`text-right tabular-nums font-semibold border-t border-gray-200 pt-1.5 mt-0.5 ${r.paid < 0 ? 'text-red-600' : 'text-gray-900'}`}>
                        {r.paid < 0 ? '—' : rupees(r.paid)}
                    </span>
                </div>
            )}

            {r.adjustmentOnly && (
                <p className="text-sm text-green-800 bg-green-50 border border-green-200 rounded-lg px-3 py-2">
                    The advances cover these {withTds ? 'invoices' : 'advances'}, so no money goes out: no method, bank or UTR is needed. This is recorded as <b>Advance adjusted</b>.
                </p>
            )}

            {r.needsMethod && (
                <div className="grid grid-cols-2 gap-3">
                    <div>
                        <span className="block text-xs font-medium text-gray-600">Method <span className="text-red-500">*</span></span>
                        <CustomSelect value={form.method} onChange={v => set({ method: v })} options={PAYMENT_METHODS} />
                        {err('method')}
                    </div>
                    {form.method !== 'Cash' && (
                        <div>
                            <span className="block text-xs font-medium text-gray-600">Bank <span className="text-red-500">*</span></span>
                            <CustomSelect value={form.bank} onChange={v => set({ bank: v })} options={BANK_OPTIONS} placeholder="Choose bank" error={showErrors && errors.bank} />
                            {err('bank')}
                        </div>
                    )}
                    {form.method !== 'Cash' && (
                        <div className="col-span-2">
                            {label('UTR', 'pm-utr')}
                            <input id="pm-utr" value={form.utr} onChange={e => set({ utr: e.target.value })} className={inputClass} />
                            {err('utr')}
                        </div>
                    )}
                </div>
            )}

            <div className="border-t border-gray-100 pt-3 grid grid-cols-2 gap-y-1 text-sm">
                <span className="text-gray-500">Balance now</span>
                <span className="text-right tabular-nums">{fmtBalance(balance, side)}</span>
                <span className="text-gray-500">After this {words.what}</span>
                <span className="text-right tabular-nums font-semibold">{fmtBalance(paiseToInput(after), side)}</span>
            </div>

            {errors.general && (showErrors || r.paid < 0) && <p className="text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">{errors.general}</p>}
            {showErrors && errors.rows && <p className="text-sm text-red-600">{errors.rows}</p>}
            {mutation.error && <p className="text-sm text-red-600">{mutation.error.message}</p>}
        </LedgerModal>
    )
}

/** A choice row: tick box, what it is, the figure it is capped at, and the amount box when ticked. */
function ChoiceRow({ row, title, sub, chip, figureLabel, figure, onToggle, onAmount, ariaLabel }) {
    return (
        <div className={`rounded-lg border px-3 py-2 ${row.on ? 'border-blue-300 bg-blue-50/60' : 'border-gray-200'}`}>
            <div className="flex flex-wrap items-center gap-3">
                <label className="flex items-center gap-3 flex-1 min-w-[14rem] cursor-pointer">
                    <input type="checkbox" checked={row.on} onChange={onToggle} />
                    <span className="min-w-0">
                        <span className="block text-sm font-medium text-gray-900">{title}</span>
                        {sub && <span className="block text-xs text-gray-500">{sub}</span>}
                    </span>
                </label>
                {chip}
                <span className="w-28 text-right">
                    <span className="block text-[11px] text-gray-500">{figureLabel}</span>
                    <span className="block text-sm font-semibold tabular-nums">{figure}</span>
                </span>
                <span className="w-32">
                    {row.on && (
                        <input
                            aria-label={ariaLabel}
                            inputMode="decimal"
                            value={row.text}
                            onChange={e => onAmount(e.target.value)}
                            className={`w-full text-sm text-right tabular-nums border rounded-lg px-2 py-1.5 focus:outline-none focus:ring-2 focus:ring-blue-500 ${row.error ? 'border-red-500' : 'border-gray-300'}`}
                        />
                    )}
                </span>
            </div>
            {row.on && row.error && <p className="text-xs text-red-600 mt-1 ml-7">{row.error}</p>}
        </div>
    )
}

/** The choice row as a ledger line, so invoiceOwner can name it. */
const asLine = row => ({
    job_card_number: row.job_card_number,
    batch_number: row.batch_number,
    detail: {
        purchase_invoice_id: row.purchase_invoice_id,
        purchase_invoice_number: row.purchase_invoice_number,
        purchase_invoice_kind: row.purchase_invoice_kind,
    },
})

function InvoiceTitle({ row }) {
    const owner = invoiceOwner(asLine(row))
    return <>{owner?.label ?? 'Invoice'}<span className="font-normal text-gray-500"> · Inv {row.invoice_no || '—'}</span></>
}

const RECONCILED_AGAINST = { Tally: 'Tally', 'Vendor statement': "the vendor's statement", "Person's statement": "the person's statement" }

/** A reconciliation entry among the choices (MAIN-209): "Reconciliation of 07 Dec 2026". */
const reconciliationTitle = row => `Reconciliation of ${fmtDate(row.as_of)}`

/** "₹20,000.00 against Tally · Opening balance · ₹12,000.00 already paid · due 07 Dec 2026" */
function reconciliationSub(row, doneWord, tail) {
    const done = toPaise(row.paid)
    return [
        `${fmtMoney(row.payable)} against ${RECONCILED_AGAINST[row.confirmed_against] ?? 'a statement'}`,
        row.reason,
        done > 0 && `${rupees(done)} already ${doneWord}`,
        tail,
    ].filter(Boolean).join(' · ')
}

function invoiceSub(row, withTds) {
    const paid = toPaise(row.paid)
    const paidNote = paid > 0 ? ` · ${rupees(paid)} already ${withTds ? 'paid' : 'repaid'}` : ''
    if (!withTds) return `${supplierLabel(row.supplier, row.supplier_number) ?? ''} · advance ${fmtMoney(row.payable)}${paidNote}`
    const advance = Number(row.advance ?? 0)
    return `Approved ${fmtMoney(row.approved)}${advance > 0 ? ` − advance ${fmtMoney(advance)} (${row.paid_by})` : ''}${paidNote} · due ${fmtDate(row.due_date)}`
}

function RunChip({ row }) {
    const overdue = row.bucket === 'overdue'
    return (
        <span className={`text-[11px] font-semibold px-2 py-0.5 rounded-full whitespace-nowrap ${overdue ? 'bg-red-100 text-red-800' : row.bucket === 'this_wednesday' ? 'bg-amber-100 text-amber-800' : 'bg-gray-100 text-gray-700'}`}>
            {overdue ? 'Overdue' : `Wed ${fmtDate(row.run_date)}`}
        </span>
    )
}

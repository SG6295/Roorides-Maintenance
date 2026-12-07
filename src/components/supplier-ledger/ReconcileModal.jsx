import { useState } from 'react'
import LedgerModal, { CompanyLine, PrimaryButton, SecondaryButton } from './LedgerModal'
import { balanceAsOf, signedConfirmedPaise, balanceWords } from '../../utils/supplierLedger'
import { paiseToInput } from '../../utils/settlement'
import { todayLocal, formatDate } from '../../utils/datetime'
import { fmtMoney } from '../outsource-invoices/format'

/**
 * Reconciles a supplier's balance (MAIN-119) or a person's Advances to repay balance
 * (MAIN-179), stock-audit style: finance enters the balance confirmed as of a date; the
 * app's own figure on that date is frozen and the difference posted as an adjustment
 * line. The figure shown here is from the statement; the database recomputes it when posting.
 *
 * The confirmed balance is typed without a minus sign, with a choice of who owes whom
 * (MAIN-179): `owesLabel` is the usual way round (the company owes), `heldLabel` the other.
 *
 * One company's balance (MAIN-162): `company` is the statement's and can't be changed here.
 * `onSubmit({ asOf, confirmedAgainst, confirmedBalance, reason })` saves through `mutation`.
 */
export default function ReconcileModal({ company, subtitle, lines, sources, defaultSource, sourcePhrase, owesLabel, heldLabel, mutation, onSubmit, onClose }) {
    const today = todayLocal()
    const [asOf, setAsOf] = useState(today)
    const [source, setSource] = useState(defaultSource ?? sources[0])
    const [confirmed, setConfirmed] = useState('')
    const [direction, setDirection] = useState('owes')
    const [reason, setReason] = useState('')
    const [showErrors, setShowErrors] = useState(false)

    const system = Math.round(balanceAsOf(lines, asOf) * 100)
    const confirmedText = confirmed.trim()
    const confirmedPaise = signedConfirmedPaise(confirmedText, direction)
    const difference = isNaN(confirmedPaise) ? null : confirmedPaise - system
    const labels = { owes: owesLabel, held: heldLabel }

    const errors = {}
    if (!asOf) errors.asOf = 'Required'
    else if (asOf > today) errors.asOf = 'Cannot be in the future'
    if (confirmedText.startsWith('-')) errors.confirmed = 'Type the amount without a minus sign, then choose who owes whom below'
    else if (isNaN(confirmedPaise)) errors.confirmed = 'Enter an amount with at most two decimals'
    if (!reason.trim()) errors.reason = 'Required'
    const err = k => showErrors && errors[k] && <p className="text-xs text-red-600 mt-1">{errors[k]}</p>

    const submit = () => {
        if (Object.keys(errors).length > 0) {
            setShowErrors(true)
            return
        }
        onSubmit({
            asOf,
            confirmedAgainst: source,
            confirmedBalance: paiseToInput(confirmedPaise),
            reason: reason.trim(),
        })
    }

    const inputClass = 'w-full text-sm border border-gray-300 rounded-lg px-3 py-2 focus:outline-none focus:ring-2 focus:ring-blue-500'
    const choiceClass = on => `flex-1 text-sm px-2 py-2 rounded-lg border ${on ? 'border-blue-600 bg-blue-50 text-blue-800 font-medium' : 'border-gray-300 text-gray-600 hover:bg-gray-50'}`

    return (
        <LedgerModal
            title="Reconcile balance"
            subtitle={subtitle}
            onClose={onClose}
            footer={<>
                <SecondaryButton onClick={onClose}>Cancel</SecondaryButton>
                <PrimaryButton onClick={submit} disabled={mutation.isPending}>
                    {mutation.isPending ? 'Saving…' : difference === 0 ? 'Record reconciliation' : 'Post adjustment'}
                </PrimaryButton>
            </>}
        >
            <CompanyLine company={company} what="reconciliation" />
            <p className="text-sm text-gray-600">
                Enter the balance you confirmed {sourcePhrase}. The app counts everything
                entered up to the end of that day (up to now, for today), keeps its own figure, and posts the
                difference as an adjustment line. Posted one by mistake? Reverse it from the statement.
            </p>

            <div className="grid grid-cols-2 gap-3">
                <div>
                    <label htmlFor="rc-date" className="block text-xs font-medium text-gray-600 mb-1">Balance as of <span className="text-red-500">*</span></label>
                    <input id="rc-date" type="date" max={today} value={asOf} onChange={e => setAsOf(e.target.value)} className={inputClass} />
                    {err('asOf')}
                </div>
                <fieldset>
                    <legend className="block text-xs font-medium text-gray-600 mb-1">Confirmed against <span className="text-red-500">*</span></legend>
                    <div className="flex flex-wrap gap-1.5">
                        {sources.map(s => (
                            <button key={s} type="button" aria-pressed={source === s} onClick={() => setSource(s)} className={`${choiceClass(source === s)} whitespace-nowrap`}>
                                {s}
                            </button>
                        ))}
                    </div>
                </fieldset>
            </div>

            <div className="bg-gray-50 border border-gray-200 rounded-lg p-3 grid grid-cols-2 gap-y-2 items-center text-sm">
                <span className="text-gray-500">App balance at the end of {formatDate(asOf)}</span>
                <span className="text-right">
                    <span className="font-semibold tabular-nums">{fmtMoney(paiseToInput(Math.abs(system)))}</span>
                    {system !== 0 && <span className="block text-xs text-gray-500">{balanceWords(system, labels)}</span>}
                </span>
                <label htmlFor="rc-confirmed" className="text-gray-700 font-medium">Confirmed balance (₹) <span className="text-red-500">*</span></label>
                <div>
                    <input id="rc-confirmed" inputMode="decimal" value={confirmed} onChange={e => setConfirmed(e.target.value)} className={`${inputClass} text-right tabular-nums`} />
                    {err('confirmed')}
                </div>
                <fieldset className="col-span-2">
                    <legend className="sr-only">Who owes whom</legend>
                    <div className="flex gap-1.5">
                        {['owes', 'held'].map(d => (
                            <button key={d} type="button" aria-pressed={direction === d} onClick={() => setDirection(d)} className={choiceClass(direction === d)}>
                                {labels[d]}
                            </button>
                        ))}
                    </div>
                </fieldset>
                <span className="text-gray-500 border-t border-gray-200 pt-2">Adjustment to post</span>
                <span className={`text-right font-bold tabular-nums border-t border-gray-200 pt-2 ${difference ? 'text-orange-800' : 'text-gray-700'}`}>
                    {difference == null ? '—' : difference === 0 ? 'None — balances agree'
                        : `${difference < 0 ? '−' : '+'} ${fmtMoney(paiseToInput(Math.abs(difference)))}`}
                    {!!difference && (
                        <span className="block text-xs font-normal text-gray-500">
                            {difference > 0 ? 'Raises what the company owes' : 'Lowers what the company owes'}
                        </span>
                    )}
                </span>
            </div>

            <div>
                <label htmlFor="rc-reason" className="block text-xs font-medium text-gray-600 mb-1">Reason <span className="text-red-500">*</span></label>
                <textarea id="rc-reason" rows={3} value={reason} onChange={e => setReason(e.target.value)} className={inputClass} />
                {err('reason')}
            </div>
            <p className="text-xs text-gray-500">Recorded with your name and the time. Reconcile again whenever needed; nothing already entered is changed.</p>
            {mutation.error && <p className="text-sm text-red-600">{mutation.error.message}</p>}
        </LedgerModal>
    )
}

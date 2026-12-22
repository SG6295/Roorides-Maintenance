import { useEffect, useMemo, useState } from 'react'
import { XMarkIcon, ArrowPathIcon } from '@heroicons/react/24/outline'
import { auditRef, useUpdateAuditLateEntries } from '../../../hooks/useStockAudits'
import { useToast } from '../../../hooks/useFeedback'
import { companyShortLabel } from '../../../constants/vehicleCompanies'
import { istWhen } from '../../../utils/istClock'
import { toDate } from '../../../utils/datetime'
import {
    NOTE_REQUIRED_TEXT,
    beforeStartNote,
    enteredText,
    entryAction,
    entryKey,
    entryLineKey,
    entryName,
    entryPart,
    happenedText,
    initialTicks,
    lastCheckedText,
    lateEntryError,
    planChange,
    signedQty,
    takenText,
    updateLabel,
} from '../../../utils/auditLateEntries'

/**
 * "Late entries for AUD-7" (MAIN-248): every stock change at the workshop recorded after the
 * audit started. Finance ticks the ones that happened before the count — every entry starts
 * unticked, entries already taken in start ticked — and presses Update expected qty. Expected
 * changes only then. Finance and super admin only.
 *
 * @param {object} props
 * @param {object} props.audit
 * @param {{checkedAt: string, entries: object[]}} props.data  the list as last read
 * @param {Function} props.onCheck   re-read the list ("Check for new entries")
 * @param {boolean} props.checking
 * @param {string|null} [props.focusLine]  a review line's key, to put its entries first
 * @param {Function} props.onClose
 */
export default function LateEntriesModal({ audit, data, onCheck, checking, focusLine = null, onClose }) {
    const toast = useToast()
    const update = useUpdateAuditLateEntries()
    const entries = useMemo(() => {
        const list = data?.entries ?? []
        if (!focusLine) return list
        return [...list.filter(e => entryLineKey(e) === focusLine), ...list.filter(e => entryLineKey(e) !== focusLine)]
    }, [data, focusLine])

    const [ticked, setTicked] = useState(() => initialTicks(entries))
    const [note, setNote] = useState('')
    const [noteError, setNoteError] = useState(null)
    const [error, setError] = useState(null)

    // A re-read keeps finance's ticks on rows already shown; new rows start unticked and
    // rows taken in start ticked.
    const [shown, setShown] = useState(() => new Set(entries.map(entryKey)))
    useEffect(() => {
        setTicked(prev => {
            const next = new Set()
            for (const e of entries) {
                const k = entryKey(e)
                if (shown.has(k) ? prev.has(k) : e.taken) next.add(k)
            }
            return next
        })
        setShown(new Set(entries.map(entryKey)))
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [entries])

    const plan = planChange(entries, ticked)
    const started = toDate(audit.started_at)

    function toggle(e) {
        setError(null)
        setTicked(prev => {
            const next = new Set(prev)
            const k = entryKey(e)
            if (next.has(k)) next.delete(k)
            else next.add(k)
            return next
        })
    }

    async function handleUpdate() {
        setError(null)
        if (plan.needsNote && !note.trim()) {
            setNoteError(NOTE_REQUIRED_TEXT)
            return
        }
        try {
            await update.mutateAsync({ auditId: audit.id, takeIn: plan.take_in, takeOut: plan.take_out, note: note.trim() })
            toast.success(`Expected qty updated for ${auditRef(audit)}`)
            onClose()
        } catch (err) {
            if (err.hint === 'LATE_ENTRY_NOTE_REQUIRED') setNoteError(NOTE_REQUIRED_TEXT)
            else setError(lateEntryError(err))
        }
    }

    return (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
            <div className="bg-white rounded-xl shadow-2xl w-full max-w-6xl max-h-[90vh] flex flex-col" role="dialog" aria-labelledby="late-entries-title">

                <div className="flex items-start justify-between gap-4 px-6 py-4 border-b flex-shrink-0">
                    <div>
                        <h2 id="late-entries-title" className="text-lg font-semibold text-gray-900">Late entries for {auditRef(audit)}</h2>
                        <p className="text-xs text-gray-500 mt-0.5">
                            {audit.location?.name} · audit started {started ? istWhen(started, { on: true }).replace(/^at /, 'today at ') : '—'}
                            {' · '}{entries.length} {entries.length === 1 ? 'entry' : 'entries'} recorded since then
                        </p>
                    </div>
                    <div className="flex items-center gap-2">
                        <button
                            type="button"
                            onClick={onCheck}
                            disabled={checking}
                            className="flex items-center gap-2 px-3 py-2 text-sm border border-blue-300 text-blue-700 rounded-lg bg-white hover:bg-blue-50 disabled:opacity-50"
                        >
                            <ArrowPathIcon className={`w-4 h-4 ${checking ? 'animate-spin' : ''}`} />
                            Check for new entries · {checking ? 'checking…' : lastCheckedText(data?.checkedAt)}
                        </button>
                        <button type="button" onClick={onClose} aria-label="Close" className="text-gray-400 hover:text-gray-600 p-1">
                            <XMarkIcon className="w-5 h-5" />
                        </button>
                    </div>
                </div>

                <div className="flex-1 overflow-y-auto">
                    {entries.length === 0 ? (
                        <p className="px-6 py-12 text-center text-sm text-gray-500">
                            Nothing has been recorded at {audit.location?.name ?? 'this workshop'} since the audit started.
                        </p>
                    ) : (
                        <table className="min-w-full divide-y divide-gray-100 text-sm">
                            <thead className="bg-gray-50 text-xs font-medium text-gray-500 uppercase tracking-wide sticky top-0">
                                <tr>
                                    <th className="px-4 py-3 text-left">Before the count?</th>
                                    <th className="px-4 py-3 text-left">When it happened</th>
                                    <th className="px-4 py-3 text-left">Entry</th>
                                    <th className="px-4 py-3 text-left">Part</th>
                                    <th className="px-4 py-3 text-left">Belongs to</th>
                                    <th className="px-4 py-3 text-right">Qty</th>
                                    <th className="px-4 py-3 text-left">Taken in?</th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-gray-50">
                                {entries.map(e => {
                                    const k = entryKey(e)
                                    const isTicked = ticked.has(k)
                                    const removed = e.taken && Number(e.quantity_now) === 0
                                    const qty = removed ? e.quantity_taken : e.quantity_now
                                    const tone = e.taken && e.changed ? 'bg-orange-50' : e.taken ? 'bg-green-50/60' : ''
                                    const id = `late-${k}`
                                    return (
                                        <tr key={k} className={`align-top ${tone}`}>
                                            <td className="px-4 py-3">
                                                <input
                                                    id={id}
                                                    type="checkbox"
                                                    checked={isTicked && !removed}
                                                    disabled={removed}
                                                    onChange={() => toggle(e)}
                                                    aria-label={`Before the count: ${entryName(e)}, ${entryPart(e)}`}
                                                    className="w-4 h-4 rounded border-gray-300"
                                                />
                                            </td>
                                            <td className="px-4 py-3 text-gray-700 whitespace-nowrap">
                                                {happenedText(e)}
                                                {beforeStartNote(e) && <div className="text-xs text-gray-500 whitespace-normal">{beforeStartNote(e)}</div>}
                                            </td>
                                            <td className="px-4 py-3">
                                                <label htmlFor={id} className="font-medium text-gray-900">{entryName(e)}</label>
                                                <span className="text-gray-500"> · {entryAction(e)}</span>
                                                <div className="text-xs text-gray-500">{enteredText(e)}</div>
                                            </td>
                                            <td className="px-4 py-3 text-gray-700">{entryPart(e)}</td>
                                            <td className="px-4 py-3 text-gray-700 whitespace-nowrap">{companyShortLabel(e.company)}</td>
                                            <td className={`px-4 py-3 text-right font-semibold ${Number(qty) < 0 ? 'text-red-600' : 'text-green-700'}`}>
                                                {signedQty(qty)}
                                            </td>
                                            <td className={`px-4 py-3 text-xs ${e.changed ? 'text-orange-800' : 'text-green-800'}`}>
                                                {takenText(e)}
                                                {removed && <div className="text-gray-600 mt-0.5">It will be taken out when you update.</div>}
                                            </td>
                                        </tr>
                                    )
                                })}
                            </tbody>
                        </table>
                    )}
                </div>

                <div className="px-6 py-3 border-t flex-shrink-0 space-y-1">
                    <label htmlFor="late-note" className="text-sm font-medium text-gray-700">
                        Note
                        {plan.needsNote
                            ? <span className="text-red-600"> *</span>
                            : <span className="font-normal text-gray-500"> (optional)</span>}
                        {plan.needsNote && (
                            <span className="font-normal text-gray-500"> — required because a job card is being taken in</span>
                        )}
                    </label>
                    <input
                        id="late-note"
                        type="text"
                        value={note}
                        onChange={e => { setNote(e.target.value); setNoteError(null) }}
                        placeholder="e.g. JC-3362's relays were fitted on 3 Nov; the spare was typed in today"
                        className={`w-full border rounded-lg px-3 py-2 text-sm focus:ring-2 focus:ring-blue-500 ${noteError ? 'border-red-400' : ''}`}
                    />
                    {noteError && <p className="text-xs text-red-600">{noteError}</p>}
                </div>

                {error && <p className="mx-6 mb-2 text-sm text-red-600 bg-red-50 px-3 py-2 rounded-lg">{error}</p>}

                <div className="flex items-center justify-between gap-3 px-6 py-4 border-t bg-gray-50 rounded-b-xl flex-shrink-0">
                    <span className="text-xs text-gray-500">
                        Expected changes only when you press Update.
                    </span>
                    <div className="flex gap-3">
                        <button type="button" onClick={onClose} className="px-4 py-2 text-sm text-gray-700 border rounded-lg hover:bg-gray-100 bg-white">
                            Cancel
                        </button>
                        <button
                            type="button"
                            onClick={handleUpdate}
                            disabled={plan.count === 0 || update.isPending}
                            className="px-5 py-2 text-sm bg-blue-600 text-white rounded-lg hover:bg-blue-700 disabled:opacity-50"
                        >
                            {update.isPending ? 'Updating…' : updateLabel(plan.count)}
                        </button>
                    </div>
                </div>
            </div>
        </div>
    )
}

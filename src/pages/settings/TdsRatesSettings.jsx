import { useMemo, useState } from 'react'
import { PlusIcon, XMarkIcon } from '@heroicons/react/24/outline'
import { useAuth } from '../../hooks/useAuth'
import { useConfirm, useToast } from '../../hooks/useFeedback'
import { useSuppliers } from '../../hooks/useSuppliers'
import { useSaveTdsRates, useTdsRateChanges, useTdsRates } from '../../hooks/useTds'
import {
    NO_PAN, PAN_HOLDER_TYPES, describeRateChange, panLetter, rateChanges, rateProblem,
} from '../../utils/tds'
import { formatDateTime } from '../../utils/datetime'

const WRITERS = ['finance', 'super_admin']
const inputClass = 'w-20 text-right text-sm border border-gray-300 rounded-lg px-2 py-1.5 focus:outline-none focus:ring-2 focus:ring-blue-500 disabled:bg-gray-50 disabled:text-gray-700'

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`
const EMPTY = []
const toRows = list => list.map(r => ({ letter: r.letter, rate: String(r.rate) }))

/**
 * Settings → TDS Rates (MAIN-222). One rate per PAN 4th letter plus the No PAN recorded rate.
 * Finance and super admin edit; maintenance execs view. Every save goes through save_tds_rates,
 * which needs a reason, logs the change and refuses removing a letter that suppliers use.
 */
export default function TdsRatesSettings() {
    const { userProfile } = useAuth()
    const canEdit = WRITERS.includes(userProfile?.role)
    const toast = useToast()
    const confirm = useConfirm()
    const { data: savedData, isLoading } = useTdsRates()
    const saved = savedData ?? EMPTY
    const { data: history = [] } = useTdsRateChanges()
    const { data: suppliers = [] } = useSuppliers()
    const save = useSaveTdsRates()

    // The form: { letter, rate (text) }; new rows also carry `isNew`.
    const [rows, setRows] = useState([])
    const [errors, setErrors] = useState({})
    const reset = () => { setRows(toRows(saved)); setErrors({}) }
    // The form starts again from the saved rates whenever they change (after a save).
    const [base, setBase] = useState(null)
    if (savedData && savedData !== base) {
        setBase(savedData)
        setRows(toRows(savedData))
        setErrors({})
    }

    const counts = useMemo(() => {
        const c = {}
        for (const s of suppliers) {
            const l = panLetter(s.pan_number)
            c[l ?? NO_PAN] = (c[l ?? NO_PAN] ?? 0) + 1
        }
        return c
    }, [suppliers])

    const letters = rows.filter(r => r.letter !== NO_PAN)
    const noPan = rows.find(r => r.letter === NO_PAN)
    const edited = rows.map(r => ({ letter: r.letter.trim().toUpperCase(), rate: Number(r.rate) }))
    const changes = rateChanges(saved, edited.filter(r => r.letter))
    const dirty = changes.length > 0 || rows.some(r => r.isNew)

    const setRow = (i, patch) => {
        setRows(rs => rs.map((r, j) => (j === i ? { ...r, ...patch } : r)))
        setErrors({})
    }

    const validate = () => {
        const e = {}
        rows.forEach((r, i) => {
            const letter = r.letter.trim().toUpperCase()
            if (r.isNew) {
                if (!/^[A-Z]$/.test(letter)) e[`l${i}`] = 'One letter, A to Z'
                else if (rows.some((o, j) => j !== i && o.letter.trim().toUpperCase() === letter)) e[`l${i}`] = 'Already listed'
            }
            const p = rateProblem(r.rate)
            if (p) e[`r${i}`] = p
        })
        setErrors(e)
        return Object.keys(e).length === 0
    }

    const sendRates = async (list, reason) => {
        try {
            await save.mutateAsync({ rates: list, reason })
            toast.success('TDS rates saved.')
            return true
        } catch (err) {
            toast.error(err.message)
            return false
        }
    }

    const handleSave = async () => {
        if (!validate()) return
        if (changes.length === 0) { reset(); return }
        const reason = await confirm({
            title: 'Save TDS rate changes?',
            message: `These rates apply to every invoice finance hasn't accepted yet. Accepted invoices keep their rate.\n\n${changes.map(c => c.text).join('\n')}`,
            confirmLabel: 'Save rates',
            tone: 'primary',
            reason: { label: 'Reason', required: true },
        })
        if (reason == null) return
        await sendRates(edited, reason)
    }

    const handleRemove = async (i) => {
        const row = rows[i]
        if (row.isNew) { setRows(rs => rs.filter((_, j) => j !== i)); return }
        const used = counts[row.letter] ?? 0
        if (used > 0) {
            toast.error(`${plural(used, 'supplier has', 'suppliers have')} ${row.letter} as their PAN's 4th letter — change their PAN first.`)
            return
        }
        const reason = await confirm({
            title: `Remove letter ${row.letter}?`,
            message: `0 suppliers have ${row.letter} as their PAN's 4th letter. Once removed, a PAN with ${row.letter} can't be saved until it is added back.`,
            confirmLabel: 'Remove',
            tone: 'danger',
            reason: { label: 'Reason', required: true },
        })
        if (reason == null) return
        // Only this removal is saved; other unsaved edits stay on the form.
        if (await sendRates(saved.filter(r => r.letter !== row.letter), reason)) {
            setRows(rs => rs.filter((_, j) => j !== i))
        }
    }

    if (isLoading) return <p className="text-sm text-gray-500">Loading…</p>

    const indexOf = r => rows.indexOf(r)

    return (
        <div className="space-y-8">
            <div>
                <h2 className="text-lg font-semibold text-gray-900">TDS Rates</h2>
                <p className="text-sm text-gray-600 mt-1">
                    TDS on a bill's labour lines uses the rate for the 4th letter of the supplier's PAN.
                    For example ABC<b>P</b>R1234K uses the rate for P.
                    {!canEdit && ' Only finance can change these rates.'}
                </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {letters.map(r => {
                    const i = indexOf(r)
                    const letter = r.letter.trim().toUpperCase()
                    return (
                        <div key={r.isNew ? `new-${i}` : r.letter} className="border border-gray-200 rounded-xl p-3 flex items-start gap-3">
                            {r.isNew ? (
                                <div>
                                    <label htmlFor={`tds-letter-${i}`} className="sr-only">Letter</label>
                                    <input id={`tds-letter-${i}`} value={r.letter} maxLength={1} placeholder="?"
                                        onChange={e => setRow(i, { letter: e.target.value.toUpperCase() })}
                                        className="w-10 text-center text-lg font-bold border border-gray-300 rounded-lg py-1 focus:outline-none focus:ring-2 focus:ring-blue-500" />
                                    {errors[`l${i}`] && <p className="text-xs text-red-600 mt-1">{errors[`l${i}`]}</p>}
                                </div>
                            ) : (
                                <span className="w-10 text-center text-lg font-bold text-gray-900 py-1">{r.letter}</span>
                            )}
                            <div className="flex-1 min-w-0">
                                <div className="flex items-center gap-1.5">
                                    <label htmlFor={`tds-rate-${i}`} className="sr-only">Rate for {letter || 'the new letter'}</label>
                                    <input id={`tds-rate-${i}`} inputMode="decimal" value={r.rate} disabled={!canEdit}
                                        onChange={e => setRow(i, { rate: e.target.value })} className={inputClass} />
                                    <span className="text-sm text-gray-600">%</span>
                                </div>
                                {errors[`r${i}`] && <p className="text-xs text-red-600 mt-1">{errors[`r${i}`]}</p>}
                                <p className="text-xs text-gray-600 mt-1">{PAN_HOLDER_TYPES[letter] ?? (r.isNew ? 'New letter' : '')}</p>
                                {!r.isNew && <p className="text-xs text-gray-500">{plural(counts[r.letter] ?? 0, 'supplier', 'suppliers')}</p>}
                            </div>
                            {canEdit && (
                                <button type="button" onClick={() => handleRemove(i)} title={`Remove ${letter || 'this letter'}`}
                                    className="text-gray-400 hover:text-red-600 p-1">
                                    <XMarkIcon className="w-4 h-4" />
                                    <span className="sr-only">Remove {letter}</span>
                                </button>
                            )}
                        </div>
                    )
                })}
            </div>

            {canEdit && (
                <button type="button" onClick={() => setRows(rs => [...rs.filter(r => r.letter !== NO_PAN), { letter: '', rate: '', isNew: true }, ...rs.filter(r => r.letter === NO_PAN)])}
                    className="inline-flex items-center gap-1.5 text-sm text-blue-600 hover:text-blue-800">
                    <PlusIcon className="w-4 h-4" /> Add a letter
                </button>
            )}

            {noPan && (
                <div className="border border-gray-200 rounded-xl p-4 flex items-center justify-between gap-4 bg-gray-50">
                    <div>
                        <p className="text-sm font-semibold text-gray-900">No PAN recorded</p>
                        <p className="text-xs text-gray-600 mt-0.5">
                            Used for any supplier without a PAN · {plural(counts[NO_PAN] ?? 0, 'supplier', 'suppliers')} today
                        </p>
                    </div>
                    <div>
                        <div className="flex items-center gap-1.5">
                            <label htmlFor="tds-rate-no-pan" className="sr-only">No PAN recorded rate</label>
                            <input id="tds-rate-no-pan" inputMode="decimal" value={noPan.rate} disabled={!canEdit}
                                onChange={e => setRow(indexOf(noPan), { rate: e.target.value })} className={inputClass} />
                            <span className="text-sm text-gray-600">%</span>
                        </div>
                        {errors[`r${indexOf(noPan)}`] && <p className="text-xs text-red-600 mt-1">{errors[`r${indexOf(noPan)}`]}</p>}
                    </div>
                </div>
            )}

            {canEdit && (
                <div className="flex justify-end gap-3">
                    <button type="button" onClick={reset} disabled={!dirty || save.isPending}
                        className="px-4 py-2 text-sm text-gray-700 border border-gray-300 rounded-lg hover:bg-gray-50 disabled:opacity-50">
                        Discard changes
                    </button>
                    <button type="button" onClick={handleSave} disabled={!dirty || save.isPending}
                        className="px-4 py-2 text-sm font-medium text-white bg-blue-600 rounded-lg hover:bg-blue-700 disabled:opacity-50">
                        {save.isPending ? 'Saving…' : 'Save changes…'}
                    </button>
                </div>
            )}

            <div>
                <h3 className="text-base font-semibold text-gray-900 mb-2">Change history</h3>
                <div className="overflow-x-auto border border-gray-200 rounded-xl">
                    <table className="min-w-full text-sm">
                        <thead className="bg-gray-50 text-xs uppercase tracking-wide text-gray-600">
                            <tr>
                                <th className="text-left px-4 py-2 font-medium">When</th>
                                <th className="text-left px-4 py-2 font-medium">Who</th>
                                <th className="text-left px-4 py-2 font-medium">Change</th>
                                <th className="text-left px-4 py-2 font-medium">Reason</th>
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-gray-100">
                            {history.length === 0 && (
                                <tr><td colSpan={4} className="px-4 py-3 text-gray-500">No changes yet.</td></tr>
                            )}
                            {history.map((h, idx) => (
                                <tr key={h.id}>
                                    <td className="px-4 py-2 whitespace-nowrap text-gray-700">{formatDateTime(h.created_at)}</td>
                                    <td className="px-4 py-2 text-gray-700">{h.performed_by_name ?? '—'}</td>
                                    <td className="px-4 py-2 text-gray-900">{describeRateChange(h.changes, { first: idx === history.length - 1 })}</td>
                                    <td className="px-4 py-2 text-gray-700">{h.reason}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
                <p className="text-xs text-gray-500 mt-2">
                    A rate change applies to invoices finance hasn't accepted yet; an accepted invoice keeps the rate it was accepted with.
                </p>
            </div>
        </div>
    )
}


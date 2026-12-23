import { Fragment, useState, useMemo } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { formatDate } from '../../../utils/datetime'
import {
    ArrowUpTrayIcon,
    ArrowPathIcon,
    ExclamationTriangleIcon,
    PlusIcon,
    TrashIcon,
} from '@heroicons/react/24/outline'
import CustomSelect from '../../shared/CustomSelect'
import {
    AUDIT_REASONS,
    fetchAuditLateEntries,
    useAuditLateEntries,
    useSetStockAuditReasons,
    useSetStockAuditSplit,
    useCompleteStockAudit,
} from '../../../hooks/useStockAudits'
import {
    initialAuditLines,
    unallocatedQty,
    lineNeedsNote,
    isMismatchExplained,
    savableAuditLines,
} from '../../../utils/auditReasons'
import {
    FOUND_COST_LABEL,
    isFoundLine,
    initialCost,
    costError,
    costMissing,
    costValue,
    costSourceText,
    missingCostHint,
} from '../../../utils/auditFoundCost'
import { useConfirm } from '../../../hooks/useFeedback'
import { auditLineKey, partsOfAudit } from '../../../utils/auditSheet'
import { STOCK_COMPANIES, companyLabel } from '../../../constants/vehicleCompanies'
import { partLabel } from '../../../utils/codeLabels'
import {
    companyHeading,
    fmtQty,
    holderNote,
    initialLosses,
    linesWithDifference,
    showsCompanyPick,
    showsSplit,
    splitChanged,
    splitErrors,
    splitHeading,
    splitMarker,
    splitNoteText,
    splitPayload,
    splitView,
} from '../../../utils/auditSplit'
import { PartName } from '../../shared/CodeName'
import CancelAuditButton from './CancelAuditButton'
import UploadCountSheetModal from './UploadCountSheetModal'
import LateEntriesModal from './LateEntriesModal'
import {
    entriesByLine,
    expectedNote,
    lastCheckedText,
    lineChips,
    summaryText,
    unreviewed,
    unreviewedMessage,
    unreviewedTitle,
} from '../../../utils/auditLateEntries'

// One line of the audit is one part's stock for one company (MAIN-157); the screen shows
// one row per part (MAIN-249).
const lineKey = item => auditLineKey(item.part_id, item.company)

const COMPANY_OPTIONS = STOCK_COMPANIES.map(c => ({ value: c.value, label: c.label }))

// A shortfall and a surplus are not explained by the same words.
function reasonsFor(variance) {
    if (variance > 0) return AUDIT_REASONS.filter(r => r.value === 'found' || r.value === 'other')
    return AUDIT_REASONS.filter(r => r.value !== 'found')
}

function fmt(n) {
    const v = Number(n ?? 0)
    return Number.isInteger(v) ? String(v) : v.toFixed(2)
}

function signed(n) {
    const v = Number(n ?? 0)
    return v > 0 ? `+${fmt(v)}` : fmt(v)
}

/**
 * The mismatches an uploaded count produced, and what to do about them.
 *
 * One row per part (MAIN-249): the store counts a part once, and the difference is split by
 * company here — a box per company for a shortage on a part both hold, filled in oldest
 * stock first; a company dropdown for an extra. Reasons and cost are asked per company that
 * the split gives a difference.
 *
 * Expected = the sheet's figure + the late entries finance took in (MAIN-248): job cards and
 * bills recorded after the audit started that happened before the count. Each row's
 * "Late entries" chips say which were taken in, which weren't, and which changed since.
 */
export default function AuditReviewTable({ audit, items, parts = [], header = null }) {
    const confirm = useConfirm()
    const queryClient = useQueryClient()
    const late = useAuditLateEntries(audit.id)
    const lateEntries = useMemo(() => late.data?.entries ?? [], [late.data])
    const lateByLine = useMemo(() => entriesByLine(lateEntries), [lateEntries])
    const [lateOpen, setLateOpen] = useState(false)
    const [lateFocus, setLateFocus] = useState(null)
    const saveReasons = useSetStockAuditReasons()
    const saveSplit = useSetStockAuditSplit()
    const completeAudit = useCompleteStockAudit()

    const [showAll, setShowAll] = useState(false)
    const [edits, setEdits] = useState({})
    // Cost per unit of stock found (MAIN-245), as typed; a line not typed into shows initialCost.
    const [costs, setCosts] = useState({})
    // Each company's share of a shortage as typed, by part (MAIN-249).
    const [splits, setSplits] = useState({})
    const [error, setError] = useState(null)
    const [replacing, setReplacing] = useState(false)

    const groups = useMemo(
        () => partsOfAudit(items).map(p => ({ ...p, view: splitView(p) })),
        [items],
    )
    const hasDifference = g => g.lines.some(l => l.variance !== 0)
    const lateFor = g => g.lines.flatMap(l => (lateByLine.get(lineKey(l)) ?? []).map(e => ({ e, line: l })))

    const mismatches = groups.filter(hasDifference)
    // Parts with late entries stay in view even once they match, so what was taken in shows.
    const rows = showAll ? groups : groups.filter(g => hasDifference(g) || lateFor(g).length > 0)

    // What the row shows: local edits if there are any, otherwise what is saved.
    const linesFor = item => edits[lineKey(item)] ?? initialAuditLines(item)

    function setLines(item, lines) {
        setError(null)
        setEdits(prev => ({ ...prev, [lineKey(item)]: lines }))
    }

    function setLineField(item, index, field, value) {
        setLines(item, linesFor(item).map((l, i) => (i === index ? { ...l, [field]: value } : l)))
    }

    // A new line starts with whatever is left, so the common case needs no typing.
    function addLine(item) {
        const lines = linesFor(item)
        const left = Math.max(unallocatedQty(item.variance, lines), 0)
        setLines(item, [...lines, { quantity: left > 0 ? String(left) : '', reason: '', notes: '' }])
    }

    function removeLine(item, index) {
        setLines(item, linesFor(item).filter((_, i) => i !== index))
    }

    const costFor = item => costs[lineKey(item)] ?? initialCost(item)

    function setCost(item, text) {
        setError(null)
        setCosts(prev => ({ ...prev, [lineKey(item)]: text }))
    }

    // ─── The split (MAIN-249) ───────────────────────────────────────────────────

    const draftFor = g => splits[g.part_id] ?? initialLosses(g.view)
    const splitPending = g => showsSplit(g.view) && !!splits[g.part_id] && splitChanged(g.view, splits[g.part_id])
    const pendingSplits = groups.filter(splitPending)

    function setShare(g, company, text) {
        setError(null)
        setSplits(prev => ({ ...prev, [g.part_id]: { ...draftFor(g), [company]: text } }))
    }

    // Typed reasons and costs belong to the old split: a saved split drops them (decision 7).
    function forgetPart(g) {
        const keys = g.lines.map(lineKey)
        const keep = obj => Object.fromEntries(Object.entries(obj).filter(([k]) => !keys.includes(k)))
        setEdits(keep)
        setCosts(keep)
        setSplits(prev => {
            const next = { ...prev }
            delete next[g.part_id]
            return next
        })
    }

    async function applySplit(g) {
        setError(null)
        const check = splitErrors(g.view, draftFor(g), g)
        if (!check.ok) return
        try {
            await saveSplit.mutateAsync({ auditId: audit.id, change: splitPayload(g, g.view, draftFor(g)) })
            forgetPart(g)
        } catch (err) {
            setError(err.message)
        }
    }

    function resetSplit(g) {
        setSplits(prev => {
            const next = { ...prev }
            delete next[g.part_id]
            return next
        })
    }

    const partHasReasons = g => g.lines.some(l =>
        (l.reason_lines?.length ?? 0) > 0 || l.found_unit_cost !== null || edits[lineKey(l)] || costs[lineKey(l)] !== undefined)

    async function pickCompany(g, company) {
        if (company === g.view.extraTo) return
        setError(null)
        if (partHasReasons(g) && !(await confirm({
            title: `Move the extra to ${companyLabel(company)}?`,
            message: `The reasons and cost per unit given for ${partLabel(g.name, g.code)} are cleared, and asked again for ${companyLabel(company)}.`,
            confirmLabel: 'Move it',
            tone: 'primary',
        }))) return
        try {
            await saveSplit.mutateAsync({ auditId: audit.id, change: { part_id: g.part_id, company } })
            forgetPart(g)
        } catch (err) {
            setError(err.message)
        }
    }

    // ─── Reasons and cost ───────────────────────────────────────────────────────

    const diffLines = mismatches.flatMap(linesWithDifference)
    const foundLines = diffLines.filter(isFoundLine)

    // Found lines whose box differs from what is saved — a prefill not yet saved counts, so Save
    // progress and Complete keep it. A wrong figure is never sent; an emptied box clears it.
    const costChanges = foundLines.flatMap(item => {
        const text = costFor(item)
        if (costError(text)) return []
        const value = costValue(text)
        return value === (item.found_unit_cost ?? null) ? [] : [{ item, value }]
    })

    const dirty = Object.keys(edits).length > 0 || costChanges.length > 0

    const lineUnexplained = l => !isMismatchExplained(l.variance, linesFor(l))
    const unexplained = mismatches.filter(g => linesWithDifference(g).some(lineUnexplained))
    const needCost = foundLines.filter(i => costMissing(costFor(i)))
    const badSplits = pendingSplits.map(g => ({ g, check: splitErrors(g.view, splits[g.part_id], g) }))
        .filter(x => !x.check.ok)

    function pendingItems() {
        const byKey = {}
        for (const [key, lines] of Object.entries(edits)) {
            const [part_id, company] = key.split('|')
            byKey[key] = { part_id, company, lines: savableAuditLines(lines) }
        }
        for (const { item, value } of costChanges) {
            const key = lineKey(item)
            byKey[key] = { ...(byKey[key] ?? { part_id: item.part_id, company: item.company }), unit_cost: value }
        }
        return Object.values(byKey)
    }

    async function persistReasons() {
        if (!dirty) return
        const sentCosts = costChanges.map(c => lineKey(c.item))
        await saveReasons.mutateAsync({ auditId: audit.id, items: pendingItems() })
        setEdits({})
        setCosts(prev => Object.fromEntries(Object.entries(prev).filter(([k]) => !sentCosts.includes(k))))
    }

    // Save progress also keeps a changed split that adds up.
    async function persistSplits() {
        for (const g of pendingSplits) {
            if (!splitErrors(g.view, splits[g.part_id], g).ok) continue
            await saveSplit.mutateAsync({ auditId: audit.id, change: splitPayload(g, g.view, splits[g.part_id]) })
            forgetPart(g)
        }
    }

    async function handleSave() {
        setError(null)
        try {
            await persistReasons()
            await persistSplits()
        } catch (err) {
            setError(err.message)
        }
    }

    // A corrected sheet (MAIN-133). Reasons typed but not saved are saved first, so "reasons
    // stay on parts whose count doesn't change" holds for them too.
    async function handleReplace() {
        setError(null)
        const who = audit.counts_uploaded_by_name || 'finance'
        const when = audit.counts_uploaded_at ? ` on ${formatDate(audit.counts_uploaded_at)}` : ''
        if (!(await confirm({
            title: 'Replace the uploaded count?',
            message: `The counts ${who} uploaded${when} are replaced by the new sheet and every difference is worked out again. Where a part's count doesn't change, its split between the companies, reasons and costs per unit stay; where it does, the split is filled in again and they're cleared. Found rows not on the new sheet are dropped. Stock doesn't change until the audit is completed.`,
            confirmLabel: 'Choose the corrected sheet',
            tone: 'primary',
        }))) return
        try {
            await persistReasons()
            await persistSplits()
            setReplacing(true)
        } catch (err) {
            setError(err.message)
        }
    }

    function openLate(focus = null) {
        setLateFocus(focus)
        setLateOpen(true)
        late.refetch()
    }

    async function handleComplete() {
        setError(null)
        // Decision 7: entries recorded since the last check are asked about first.
        let fresh
        try {
            fresh = await fetchAuditLateEntries(audit.id)
        } catch (err) {
            setError(err.message)
            return
        }
        const unseen = unreviewed(lateEntries, fresh.entries)
        const checkedBefore = late.data?.checkedAt
        queryClient.setQueryData(['stock_audit_late_entries', audit.id], fresh)
        if (unseen.length > 0) {
            const anyway = await confirm({
                title: unreviewedTitle(unseen.length),
                message: unreviewedMessage(unseen, checkedBefore),
                confirmLabel: 'Complete anyway',
                cancelLabel: 'Review late entries',
                tone: 'primary',
            })
            if (!anyway) {
                setLateFocus(null)
                setLateOpen(true)
                return
            }
            try {
                await persistReasons()
                await completeAudit.mutateAsync({ auditId: audit.id })
            } catch (err) {
                setError(err.message)
            }
            return
        }
        if (!(await confirm({
            title: 'Complete audit?',
            message: 'Completing this audit corrects stock at this workshop and cannot be undone.',
            confirmLabel: 'Complete audit',
            tone: 'primary',
        }))) return
        try {
            await persistReasons()
            await completeAudit.mutateAsync({ auditId: audit.id })
        } catch (err) {
            setError(err.message)
        }
    }

    const busy = saveReasons.isPending || saveSplit.isPending || completeAudit.isPending
    const completeHint = badSplits.length > 0
        ? (badSplits[0].check.sum ?? `Check the split for ${partLabel(badSplits[0].g.name, badSplits[0].g.code)}.`)
        : pendingSplits.length > 0
            ? `Use the new split for ${partLabel(pendingSplits[0].name, pendingSplits[0].code)}, then give its reasons.`
            : needCost.length > 0 ? missingCostHint(needCost.length) : null

    return (
        <div className="space-y-4">
            {header && (
                <div className="bg-white rounded-lg shadow-sm p-4 flex items-center gap-3 flex-wrap">
                    {header}
                    <button
                        type="button"
                        onClick={handleReplace}
                        disabled={busy}
                        className="ml-auto flex items-center gap-2 px-3 py-2 text-sm border rounded-lg bg-white text-gray-700 hover:bg-gray-50 shadow-sm disabled:opacity-50"
                    >
                        <ArrowUpTrayIcon className="w-4 h-4" />
                        Upload a corrected sheet
                    </button>
                </div>
            )}


            <LateEntriesBox
                entries={lateEntries}
                checkedAt={late.data?.checkedAt}
                loading={late.isLoading}
                checking={late.isFetching}
                error={late.error}
                onReview={() => openLate(null)}
                onCheck={() => late.refetch()}
            />

            <div className="flex items-center justify-between flex-wrap gap-3">
                <div className="flex items-center gap-3 text-sm">
                    <span className="text-gray-700">
                        <span className="font-semibold">{mismatches.length}</span> mismatch{mismatches.length === 1 ? '' : 'es'}
                        {' '}of {groups.length} counted
                    </span>
                    {unexplained.length > 0 && (
                        <span className="text-xs px-2 py-1 bg-yellow-100 text-yellow-700 rounded-full">
                            {unexplained.length} still need reasons
                        </span>
                    )}
                    {needCost.length > 0 && (
                        <span className="text-xs px-2 py-1 bg-yellow-100 text-yellow-700 rounded-full">
                            {needCost.length} still need{needCost.length === 1 ? 's' : ''} a cost
                        </span>
                    )}
                </div>
                <label className="flex items-center gap-2 text-sm text-gray-600">
                    <input
                        type="checkbox"
                        checked={showAll}
                        onChange={e => setShowAll(e.target.checked)}
                        className="rounded border-gray-300"
                    />
                    Show parts that matched
                </label>
            </div>

            {rows.length === 0 ? (
                <div className="bg-white rounded-lg shadow-sm p-12 text-center text-gray-500 text-sm">
                    Every counted part matched the system. Complete the audit to close it off.
                </div>
            ) : (
                // No overflow wrapper here on purpose: the reason dropdown is a popup, and
                // any overflow-hidden/auto ancestor clips it. Matches ConsumptionHistory.
                <div className="bg-white rounded-lg shadow-sm">
                    <div>
                        <table className="min-w-full divide-y divide-gray-100 text-sm">
                            <thead className="bg-gray-50 text-xs font-medium text-gray-500 uppercase tracking-wide">
                                <tr>
                                    <th className="px-4 py-3 text-left">Part</th>
                                    <th className="px-4 py-3 text-right">Expected</th>
                                    <th className="px-4 py-3 text-right">Counted</th>
                                    <th className="px-4 py-3 text-right">Difference</th>
                                    <th className="px-4 py-3 text-left">Late entries</th>
                                    <th colSpan={2} className="px-4 py-3 text-left min-w-[28rem]">Qty, reason and comment</th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-gray-50">
                                {rows.map(g => {
                                    const v = g.view
                                    const late = lateFor(g)
                                    const withDiff = linesWithDifference(g)
                                    const pending = splitPending(g)
                                    const needsWork = pending
                                        || withDiff.some(l => lineUnexplained(l) || (isFoundLine(l) && costMissing(costFor(l))))
                                    const note = (showsSplit(v) || (showsCompanyPick(v) && v.holders.length > 1)) ? splitNoteText(v.note) : ''

                                    return (
                                        <Fragment key={g.part_id}>
                                            <tr className={`align-top ${needsWork ? 'bg-yellow-50/50' : 'hover:bg-gray-50'}`}>
                                                <td className="px-4 py-3">
                                                    <div className="font-medium text-gray-900"><PartName name={g.name} code={g.code} /></div>
                                                    <div className="text-xs text-gray-400">
                                                        {g.part_number && (
                                                            <span className="font-mono">{g.part_number} · </span>
                                                        )}
                                                        {g.unit}
                                                        {g.was_found_row && (
                                                            <span className="ml-1 text-blue-600">found on shelf</span>
                                                        )}
                                                        {g.added_from_late_entry && (
                                                            <span className="ml-1 text-blue-600">added from late entry</span>
                                                        )}
                                                    </div>
                                                </td>
                                                <td className="px-4 py-3 text-right text-gray-700">
                                                    {fmt(v.expected)}
                                                    {expectedNote(g) && (
                                                        <div className="text-xs text-gray-500 whitespace-nowrap">{expectedNote(g)}</div>
                                                    )}
                                                </td>
                                                <td className="px-4 py-3 text-right text-gray-900">{fmt(v.total)}</td>
                                                <td className={`px-4 py-3 text-right font-semibold ${
                                                    v.variance < 0 ? 'text-red-600'
                                                        : v.variance > 0 ? 'text-green-700' : 'text-gray-400'
                                                }`}>
                                                    {signed(v.variance)}
                                                </td>
                                                <td className="px-4 py-3">
                                                    {late.length === 0 ? (
                                                        <span className="text-xs text-gray-400">—</span>
                                                    ) : (
                                                        <div className="flex flex-col items-start gap-1">
                                                            {late.map(({ e, line }) => lineChips([e]).map(c => (
                                                                <button
                                                                    key={c.key}
                                                                    type="button"
                                                                    onClick={() => openLate(lineKey(line))}
                                                                    className={`text-left text-xs rounded-full px-2 py-1 border ${CHIP_TONES[c.tone]}`}
                                                                >
                                                                    {c.text}
                                                                </button>
                                                            )))}
                                                        </div>
                                                    )}
                                                </td>
                                                <td colSpan={2} className="px-4 py-3">
                                                    {!hasDifference(g) ? (
                                                        <span className="text-xs text-gray-400">Matched</span>
                                                    ) : (
                                                        <div className="space-y-3">
                                                            {showsSplit(v) && (
                                                                <SplitBoxes
                                                                    part={g}
                                                                    view={v}
                                                                    draft={draftFor(g)}
                                                                    pending={pending}
                                                                    busy={busy}
                                                                    onChange={(c, text) => setShare(g, c, text)}
                                                                    onApply={() => applySplit(g)}
                                                                    onReset={() => resetSplit(g)}
                                                                />
                                                            )}
                                                            {showsCompanyPick(v) && (
                                                                <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                                                                    <span className="text-xs font-medium text-gray-700">Goes to</span>
                                                                    <div className="w-64">
                                                                        <CustomSelect
                                                                            value={v.extraTo}
                                                                            onChange={c => pickCompany(g, c)}
                                                                            options={COMPANY_OPTIONS}
                                                                            disabled={busy}
                                                                            compact
                                                                        />
                                                                    </div>
                                                                    <span className="text-xs text-gray-500">{holderNote(v)}</span>
                                                                </div>
                                                            )}
                                                            {note && <p className="text-xs text-amber-700">{note}</p>}
                                                            {pending ? (
                                                                <p className="text-xs text-gray-500">Use this split, then give the reasons for each company.</p>
                                                            ) : withDiff.map(item => (
                                                                <ReasonLines
                                                                    key={lineKey(item)}
                                                                    item={item}
                                                                    heading={withDiff.length > 1 || showsSplit(v) ? companyHeading(item) : null}
                                                                    lines={linesFor(item)}
                                                                    cost={costFor(item)}
                                                                    onField={(i, field, value) => setLineField(item, i, field, value)}
                                                                    onAdd={() => addLine(item)}
                                                                    onRemove={i => removeLine(item, i)}
                                                                    onCost={text => setCost(item, text)}
                                                                />
                                                            ))}
                                                        </div>
                                                    )}
                                                </td>
                                            </tr>

                                        </Fragment>
                                    )
                                })}
                            </tbody>
                        </table>
                    </div>
                </div>
            )}

            <p className="flex items-start gap-1.5 text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
                <ExclamationTriangleIcon className="w-4 h-4 flex-shrink-0 mt-px" />
                <span>
                    Completing the audit corrects stock and cannot be undone. If a count is wrong or the
                    wrong sheet was uploaded, upload a corrected sheet; to start again from scratch, cancel
                    this audit (stock stays as it is). To fix a wrong count after completing, run another audit.
                </span>
            </p>

            {error && <p className="text-sm text-red-600 bg-red-50 px-3 py-2 rounded-lg">{error}</p>}

            <div className="flex items-center justify-end gap-2">
                <div className="mr-auto">
                    <CancelAuditButton audit={audit} disabled={busy} onError={setError} />
                </div>
                <button
                    onClick={handleSave}
                    disabled={(!dirty && pendingSplits.length === badSplits.length) || busy}
                    className="px-4 py-2 border text-gray-600 text-sm rounded-lg hover:bg-gray-50 disabled:opacity-40"
                >
                    {saveReasons.isPending || saveSplit.isPending ? 'Saving…' : 'Save progress'}
                </button>
                <button
                    onClick={handleComplete}
                    disabled={unexplained.length > 0 || needCost.length > 0 || pendingSplits.length > 0 || busy}
                    className="px-5 py-2 bg-blue-600 text-white text-sm rounded-lg hover:bg-blue-700 disabled:opacity-50"
                >
                    {completeAudit.isPending ? 'Completing…' : 'Accept losses & complete'}
                </button>
            </div>
            {completeHint && (
                <p className="text-xs text-red-600 text-right -mt-2">{completeHint}</p>
            )}

            {lateOpen && (
                <LateEntriesModal
                    audit={audit}
                    data={late.data}
                    onCheck={() => late.refetch()}
                    checking={late.isFetching}
                    focusLine={lateFocus}
                    onClose={() => setLateOpen(false)}
                />
            )}

            {replacing && (
                <UploadCountSheetModal
                    audit={audit}
                    items={items}
                    parts={parts}
                    replacing
                    onClose={() => setReplacing(false)}
                />
            )}
        </div>
    )
}

/**
 * A shortage on a part both companies hold here (MAIN-249): a box per company with what it
 * holds, filled in oldest stock first; finance can change them and uses the new split.
 */
function SplitBoxes({ part, view, draft, pending, busy, onChange, onApply, onReset }) {
    const check = splitErrors(view, draft, part)
    return (
        <div className="rounded-lg border border-gray-200 bg-white px-3 py-2 space-y-1.5">
            <div className="text-xs font-medium text-gray-700">
                {splitHeading(view)}{' '}
                <span className="font-normal text-gray-500">{pending ? '(not saved yet)' : splitMarker(view.byHand)}</span>
            </div>
            {view.holders.map(c => (
                <div key={c}>
                    <div className="flex items-center gap-2 text-sm">
                        <span className="text-gray-800 w-56">{companyLabel(c)}</span>
                        <span className="text-xs text-gray-500 w-20">holds {fmtQty(view.holds[c])}</span>
                        <label htmlFor={`share-${part.part_id}-${c}`} className="text-xs text-gray-500">loses</label>
                        <input
                            id={`share-${part.part_id}-${c}`}
                            type="text"
                            inputMode="decimal"
                            value={draft[c]}
                            onChange={e => onChange(c, e.target.value)}
                            className={`w-20 border rounded-lg px-2 py-1 text-sm text-right focus:ring-2 focus:ring-blue-500 ${
                                check.fields[c] ? 'border-red-400' : ''
                            }`}
                        />
                    </div>
                    {check.fields[c] && <p className="text-xs text-red-600 mt-0.5 ml-56 pl-2">{check.fields[c]}</p>}
                </div>
            ))}
            {pending && check.sum && <p className="text-xs text-red-600">{check.sum}</p>}
            {pending && (
                <div className="flex items-center gap-3 pt-1">
                    <button
                        type="button"
                        onClick={onApply}
                        disabled={!check.ok || busy}
                        className="px-3 py-1 text-xs bg-blue-600 text-white rounded-lg hover:bg-blue-700 disabled:opacity-50"
                    >
                        Use this split
                    </button>
                    <button type="button" onClick={onReset} className="text-xs text-gray-500 hover:text-gray-800">
                        Undo
                    </button>
                </div>
            )}
        </div>
    )
}

/** The reasons (and, for stock found, the cost per unit) for one company's difference. */
function ReasonLines({ item, heading, lines, cost, onField, onAdd, onRemove, onCost }) {
    const left = unallocatedQty(item.variance, lines)
    const key = lineKey(item)
    return (
        <div className="space-y-2">
            {heading && <div className="text-xs font-semibold text-gray-700">{heading}</div>}
            {lines.map((line, i) => (
                <div key={i}>
                    <div className="grid grid-cols-[4.5rem_10rem_minmax(0,1fr)_1.25rem] gap-2 items-center">
                        <input
                            type="number"
                            min="0"
                            step="any"
                            aria-label="Quantity"
                            value={line.quantity}
                            onChange={e => onField(i, 'quantity', e.target.value)}
                            className="w-full border rounded-lg px-2 py-1.5 text-sm text-right focus:ring-2 focus:ring-blue-500"
                        />
                        <CustomSelect
                            value={line.reason}
                            onChange={v => onField(i, 'reason', v)}
                            options={reasonsFor(item.variance)}
                            placeholder="Choose a reason…"
                            compact
                        />
                        <input
                            type="text"
                            aria-label="Comment"
                            value={line.notes}
                            onChange={e => onField(i, 'notes', e.target.value)}
                            placeholder={line.reason === 'other' ? 'Required' : 'Optional'}
                            className={`w-full border rounded-lg px-2 py-1.5 text-sm focus:ring-2 focus:ring-blue-500 ${
                                lineNeedsNote(line) ? 'border-yellow-400 bg-yellow-50' : ''
                            }`}
                        />
                        {lines.length > 1 ? (
                            <button
                                type="button"
                                onClick={() => onRemove(i)}
                                aria-label="Remove line"
                                className="text-gray-400 hover:text-red-500"
                            >
                                <TrashIcon className="w-4 h-4" />
                            </button>
                        ) : <span />}
                    </div>
                    {line.reason === 'damaged' && (
                        <p className="text-xs text-gray-400 mt-1">
                            {item.part?.default_exclude_from_scrap
                                ? 'Will not go to scrap — this part is set to skip it.'
                                : 'Will go to scrap when the audit completes.'}
                        </p>
                    )}
                </div>
            ))}
            <div className="flex items-center justify-between">
                <button
                    type="button"
                    onClick={onAdd}
                    className="flex items-center gap-1 text-xs text-blue-600 hover:text-blue-800"
                >
                    <PlusIcon className="w-3 h-3" />
                    Add another reason
                </button>
                {left !== 0 && (
                    <span className={`text-xs ${left < 0 ? 'text-red-600' : 'text-yellow-700'}`}>
                        {left > 0
                            ? `${fmt(left)} still to explain`
                            : `${fmt(-left)} more than the difference`}
                    </span>
                )}
            </div>
            {isFoundLine(item) && (
                <FoundCost
                    id={`found-cost-${key}`}
                    item={item}
                    text={cost}
                    onChange={onCost}
                />
            )}
        </div>
    )
}

/** The cost per unit of stock found on one line (MAIN-245): required, prefilled, sourced. */
function FoundCost({ id, item, text, onChange }) {
    const error = costError(text)
    return (
        <div className="pt-1">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <label htmlFor={id} className="text-xs font-medium text-gray-700">{FOUND_COST_LABEL}</label>
                <div className={`flex items-center border rounded-lg bg-white focus-within:ring-2 focus-within:ring-blue-500 ${
                    error ? 'border-red-400' : costMissing(text) ? 'border-yellow-400' : ''
                }`}>
                    <span className="pl-2 text-sm text-gray-500">₹</span>
                    <input
                        id={id}
                        type="text"
                        inputMode="decimal"
                        value={text}
                        onChange={e => onChange(e.target.value)}
                        placeholder="Required"
                        className="w-28 px-2 py-1.5 text-sm text-right rounded-lg focus:outline-none"
                    />
                </div>
                <span className="text-xs text-gray-500">{costSourceText(item, text)}</span>
            </div>
            {error && <p className="text-xs text-red-600 mt-1">{error}</p>}
        </div>
    )
}

const CHIP_TONES = {
    taken: 'bg-green-50 text-green-800 border-green-200 hover:bg-green-100',
    changed: 'bg-orange-50 text-orange-800 border-orange-200 hover:bg-orange-100',
    not_taken: 'bg-gray-50 text-gray-600 border-gray-200 hover:bg-gray-100',
}

/** The review screen's late entries box (MAIN-248). Nothing in it updates by itself. */
function LateEntriesBox({ entries, checkedAt, loading, checking, error, onReview, onCheck }) {
    const s = summaryText(entries)
    return (
        <div className="bg-blue-50 border border-blue-200 rounded-lg px-4 py-3 flex items-center gap-3 flex-wrap text-sm">
            <span className="text-gray-800">
                <span className="font-semibold">Late entries:</span>{' '}
                {loading ? 'reading…' : error ? <span className="text-red-600">{error.message}</span> : (
                    <>
                        {s.recorded} · <span className="font-semibold">{s.taken}</span>
                        {s.changed && (
                            <span className="text-orange-700"> · {s.changed} — update expected qty again before completing</span>
                        )}
                    </>
                )}
            </span>
            <button
                type="button"
                onClick={onReview}
                className="ml-auto px-3 py-2 text-sm bg-blue-600 text-white rounded-lg hover:bg-blue-700"
            >
                Review late entries…
            </button>
            <button
                type="button"
                onClick={onCheck}
                disabled={checking}
                className="flex items-center gap-2 px-3 py-2 text-sm border border-blue-300 text-blue-700 rounded-lg bg-white hover:bg-blue-50 disabled:opacity-50"
            >
                <ArrowPathIcon className={`w-4 h-4 ${checking ? 'animate-spin' : ''}`} />
                Check for new entries · {checking ? 'checking…' : lastCheckedText(checkedAt)}
            </button>
        </div>
    )
}

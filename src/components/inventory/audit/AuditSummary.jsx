import { formatDate } from '../../../utils/datetime'
import * as XLSX from 'xlsx'
import { ArrowDownTrayIcon } from '@heroicons/react/24/outline'
import { AUDIT_REASON_LABELS, auditRef, useAuditLateRecord, useStockAuditItems } from '../../../hooks/useStockAudits'
import { TicketListSkeleton } from '../../shared/LoadingSkeleton'
import { companyLabel, companyShortLabel } from '../../../constants/vehicleCompanies'
import { PartName } from '../../shared/CodeName'
import { formatPartCode } from '../../../utils/codeLabels'
import { valueBasis } from '../../../utils/auditFoundCost'
import { expectedNote, expectedOf, recordRows, recordSheetRows, signedQty } from '../../../utils/auditLateEntries'
import { partsOfAudit } from '../../../utils/auditSheet'
import { companyHeading, splitSummary } from '../../../utils/auditSplit'
import { istWhen } from '../../../utils/istClock'

const rupees = n =>
    `₹${Math.abs(Number(n ?? 0)).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

const fmt = n => {
    const v = Number(n ?? 0)
    return Number.isInteger(v) ? String(v) : v.toFixed(2)
}

const signed = n => (Number(n ?? 0) > 0 ? `+${fmt(n)}` : fmt(n))

const reasonLabel = reason => AUDIT_REASON_LABELS[reason] ?? reason

const sortedLines = item => [...(item.reason_lines ?? [])].sort((a, b) => a.sort_order - b.sort_order)

const skippedScrap = line => line.reason === 'damaged' && (line.scrap?.length ?? 0) === 0

/** One cell's worth of text for the spreadsheet, e.g. "3 Missing; 1 Damaged (by Mr. Ram)". */
const reasonsText = item =>
    sortedLines(item)
        .map(l => {
            const detail = [l.notes, skippedScrap(l) ? 'not sent to scrap' : null].filter(Boolean).join(', ')
            return `${fmt(l.quantity)} ${reasonLabel(l.reason)}${detail ? ` (${detail})` : ''}`
        })
        .join('; ')

/** A part's figures added up across its company lines (MAIN-249). */
function summaryOf(g) {
    const diffLines = g.lines.filter(l => Number(l.variance) !== 0)
    const valued = diffLines.filter(l => l.variance_value !== null)
    return {
        ...g,
        diffLines,
        expected: g.lines.reduce((s, l) => s + expectedOf(l), 0),
        variance: g.lines.reduce((s, l) => s + Number(l.variance ?? 0), 0),
        moved: g.lines.reduce((s, l) => s + Number(l.moved_during_audit ?? 0), 0),
        final: g.lines.reduce((s, l) => s + Number(l.final_qty ?? 0), 0),
        value: valued.length === 0 ? null : valued.reduce((s, l) => s + Number(l.variance_value), 0),
        basis: diffLines.map(l => valueBasis(l)).filter(Boolean).join(' · '),
    }
}

function Stat({ label, value, hint, tone = 'text-gray-900' }) {
    return (
        <div className="bg-white rounded-lg shadow-sm p-4">
            <div className="text-xs text-gray-500">{label}</div>
            <div className={`text-xl font-semibold mt-1 ${tone}`}>{value}</div>
            {hint && <div className="text-xs text-gray-400 mt-0.5">{hint}</div>}
        </div>
    )
}

/**
 * What a completed audit found. Read-only by definition — the audit is closed and the
 * stock correction has already been posted.
 */
export default function AuditSummary({ audit }) {
    const { data: items = [], isLoading } = useStockAuditItems(audit.id)
    const { data: lateUpdates = [] } = useAuditLateRecord(audit.id)

    // One row per part (MAIN-249); the export keeps a row per company line.
    const groups = partsOfAudit(items).map(g => summaryOf(g))
    const variances = groups.filter(g => g.lines.some(l => Number(l.variance) !== 0))
    const shortfalls = variances.filter(g => g.variance < 0)
    const surpluses = variances.filter(g => g.variance > 0)

    function handleExport() {
        if (items.length === 0) return
        const rows = items.map(i => ({
            'Part Code': formatPartCode(i.part?.part_code) ?? '',
            'Part Name': i.part_name_snapshot,
            'Part Number': i.part_number_snapshot ?? '',
            'Unit': i.unit_snapshot ?? '',
            'Belongs To': companyLabel(i.company),
            'Expected': expectedOf(i),
            'Counted': Number(i.counted_qty ?? 0),
            'Difference': Number(i.variance ?? 0),
            'Not Taken In': Number(i.moved_during_audit ?? 0),
            'Stock After': Number(i.final_qty ?? 0),
            'Reasons': reasonsText(i),
            'Unit Value': i.unit_value_snapshot === null ? '' : Number(i.unit_value_snapshot),
            'Value': i.variance_value === null ? '' : Number(i.variance_value),
            'Value Basis': valueBasis(i),
            'Found On Shelf': i.was_found_row ? 'Yes' : '',
        }))
        const ws = XLSX.utils.json_to_sheet(rows)
        const wb = XLSX.utils.book_new()
        XLSX.utils.book_append_sheet(wb, ws, 'Stock Audit')
        // MAIN-248: every late entry taken in or out, per update.
        const record = recordSheetRows(lateUpdates)
        const recordWs = record.length > 0
            ? XLSX.utils.json_to_sheet(record)
            : XLSX.utils.aoa_to_sheet([['No late entries were taken in.']])
        XLSX.utils.book_append_sheet(wb, recordWs, 'Late entries taken in')
        const slug = (audit.location?.name || 'workshop').toLowerCase().replace(/[^a-z0-9]+/g, '_')
        const date = audit.completed_at ? audit.completed_at.slice(0, 10) : audit.started_at.slice(0, 10)
        XLSX.writeFile(wb, `${auditRef(audit)}_stock_audit_${slug}_${date}.xlsx`)
    }

    if (isLoading) return <TicketListSkeleton />

    return (
        <div className="space-y-4">
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                <Stat label="Parts counted" value={groups.length} />
                <Stat
                    label="Mismatches"
                    value={variances.length}
                    hint={`${shortfalls.length} short · ${surpluses.length} extra`}
                />
                <Stat
                    label="Net units"
                    value={signed(audit.net_units)}
                    tone={Number(audit.net_units) < 0 ? 'text-red-600' : Number(audit.net_units) > 0 ? 'text-green-700' : 'text-gray-900'}
                />
                <Stat
                    label={Number(audit.net_value) < 0 ? 'Value written off' : 'Value adjusted'}
                    value={rupees(audit.net_value)}
                    tone={Number(audit.net_value) < 0 ? 'text-red-600' : 'text-gray-900'}
                    hint={audit.unvalued_parts > 0
                        ? `${audit.unvalued_parts} part${audit.unvalued_parts === 1 ? '' : 's'} never purchased — not valued`
                        : undefined}
                />
            </div>

            <div className="bg-white rounded-lg shadow-sm p-4 text-sm text-gray-600 flex flex-wrap gap-x-8 gap-y-1">
                <span>Started {formatDate(audit.started_at)} by {audit.started_by_name || '—'}</span>
                {audit.counts_uploaded_at && (
                    <span>Counted {formatDate(audit.counts_uploaded_at)} by {audit.counts_uploaded_by_name || '—'}</span>
                )}
                {audit.completed_at && (
                    <span>Completed {formatDate(audit.completed_at)} by {audit.completed_by_name || '—'}</span>
                )}
                {audit.notes && <span className="text-gray-500">“{audit.notes}”</span>}
            </div>

            <div className="flex justify-end">
                <button
                    onClick={handleExport}
                    disabled={items.length === 0}
                    className="flex items-center gap-2 px-3 py-1.5 text-sm border rounded-lg bg-white text-gray-700 hover:bg-gray-50 disabled:opacity-40 shadow-sm"
                >
                    <ArrowDownTrayIcon className="w-4 h-4" />
                    Export to Excel
                </button>
            </div>

            {variances.length === 0 ? (
                <div className="bg-white rounded-lg shadow-sm p-12 text-center text-gray-400 text-sm">
                    Every counted part matched the system.
                </div>
            ) : (
                <div className="bg-white rounded-lg shadow-sm overflow-hidden">
                    <div className="overflow-x-auto">
                        <table className="min-w-full divide-y divide-gray-100 text-sm">
                            <thead className="bg-gray-50 text-xs font-medium text-gray-500 uppercase tracking-wide">
                                <tr>
                                    <th className="px-4 py-3 text-left">Part</th>
                                    <th className="px-4 py-3 text-right">Expected</th>
                                    <th className="px-4 py-3 text-right">Counted</th>
                                    <th className="px-4 py-3 text-right">Difference</th>
                                    <th className="px-4 py-3 text-right" title="Changes at the workshop after the audit started that weren't taken in — they stay as they are">Not taken in</th>
                                    <th className="px-4 py-3 text-right">Stock after</th>
                                    <th className="px-4 py-3 text-right">Value</th>
                                    <th className="px-4 py-3 text-left">Reason</th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-gray-50">
                                {variances.map(g => (
                                    <tr key={g.part_id} className="hover:bg-gray-50 align-top">
                                        <td className="px-4 py-3">
                                            <div className="font-medium text-gray-900"><PartName name={g.name} code={g.code} /></div>
                                            <div className="text-xs text-gray-400">
                                                {g.part_number && (
                                                    <span className="font-mono">{g.part_number} · </span>
                                                )}
                                                {g.unit}
                                                {g.was_found_row && <span className="ml-1 text-blue-600">found on shelf</span>}
                                                {g.added_from_late_entry && <span className="ml-1 text-blue-600">added from late entry</span>}
                                            </div>
                                            {splitSummary(g) && <div className="text-xs text-gray-600 mt-0.5">{splitSummary(g)}</div>}
                                        </td>
                                        <td className="px-4 py-3 text-right text-gray-500">
                                            {fmt(g.expected)}
                                            {expectedNote(g) && <div className="text-xs text-gray-400 whitespace-nowrap">{expectedNote(g)}</div>}
                                        </td>
                                        <td className="px-4 py-3 text-right text-gray-900">{fmt(g.counted_qty)}</td>
                                        <td className={`px-4 py-3 text-right font-semibold ${
                                            g.variance < 0 ? 'text-red-600' : g.variance > 0 ? 'text-green-700' : 'text-gray-400'
                                        }`}>
                                            {signed(g.variance)}
                                        </td>
                                        <td className="px-4 py-3 text-right text-gray-500">
                                            {g.moved === 0 ? '—' : signed(g.moved)}
                                        </td>
                                        <td className="px-4 py-3 text-right text-gray-900">{fmt(g.final)}</td>
                                        <td className="px-4 py-3 text-right text-gray-600" title={g.basis || 'Never purchased — not valued'}>
                                            {g.value === null ? (
                                                <span className="text-xs text-gray-400">not valued</span>
                                            ) : (
                                                <span className={g.value < 0 ? 'text-red-600' : ''}>
                                                    {rupees(g.value)}
                                                </span>
                                            )}
                                            {g.diffLines.filter(i => Number(i.variance) > 0 && i.unit_value_snapshot !== null).map(i => (
                                                <div key={i.id} className="text-xs text-gray-400 whitespace-nowrap">
                                                    {fmt(i.variance)} × {rupees(i.unit_value_snapshot)} entered (incl. GST)
                                                </div>
                                            ))}
                                        </td>
                                        <td className="px-4 py-3 space-y-2">
                                            {g.diffLines.map(i => (
                                                <div key={i.id} className="space-y-1">
                                                    {g.diffLines.length > 1 && (
                                                        <div className="text-xs font-semibold text-gray-700">{companyHeading(i)}</div>
                                                    )}
                                                    {sortedLines(i).length === 0 && <span className="text-gray-700">—</span>}
                                                    {sortedLines(i).map(l => (
                                                        <div key={l.id}>
                                                            <div className="text-gray-700">
                                                                <span className="font-medium">{fmt(l.quantity)}</span> {reasonLabel(l.reason)}
                                                            </div>
                                                            {l.notes && <div className="text-xs text-gray-400">{l.notes}</div>}
                                                            {skippedScrap(l) && (
                                                                <div className="text-xs text-amber-700">Not sent to scrap</div>
                                                            )}
                                                        </div>
                                                    ))}
                                                </div>
                                            ))}
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                    <div className="px-4 py-2 bg-gray-50 text-xs text-gray-400 border-t">
                        {variances.length} mismatch{variances.length === 1 ? '' : 'es'} of {groups.length} counted
                    </div>
                </div>
            )}

            <LateEntriesRecord updates={lateUpdates} />
        </div>
    )
}

/** "Late entries taken in" (MAIN-248): each Update expected qty, with what it took in and out. */
function LateEntriesRecord({ updates }) {
    const rows = recordRows(updates)
    return (
        <div className="bg-white rounded-lg shadow-sm p-4 space-y-3">
            <div className="flex items-baseline gap-2">
                <h3 className="text-sm font-semibold text-gray-900">Late entries taken in</h3>
                <span className="text-xs text-gray-500">Expected = the sheet + these</span>
            </div>
            {updates.length === 0 ? (
                <p className="text-sm text-gray-500">No late entries were taken in.</p>
            ) : updates.map(u => (
                <div key={u.id} className="text-sm space-y-1">
                    <div className="text-gray-900">
                        <span className="font-medium">{istWhen(u.created_at, { on: true }).replace(/^at /, 'today at ')} · {u.performed_by_name || '—'}</span>
                        {u.note && <span className="text-gray-600"> — “{u.note}”</span>}
                    </div>
                    <ul className="pl-4 space-y-0.5">
                        {rows.filter(r => r.updateId === u.id).map((r, idx) => (
                            <li key={idx} className="text-gray-700">
                                <span className={r.action === 'Taken in' ? 'text-green-800' : 'text-gray-500'}>{r.action}:</span>{' '}
                                {r.entry} · {r.partCode} {r.part} ({companyShortLabel(r.company)}){' '}
                                <span className="font-medium">{signedQty(r.quantity)}</span>
                                <span className="text-gray-500"> · {r.happened}</span>
                            </li>
                        ))}
                    </ul>
                </div>
            ))}
        </div>
    )
}

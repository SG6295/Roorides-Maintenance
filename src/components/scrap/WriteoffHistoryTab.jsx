import { useState } from 'react'
import { formatDate } from '../../utils/datetime'
import { istDayOf } from '../../utils/maintenanceCost'
import * as XLSX from 'xlsx'
import { ChevronDownIcon, ChevronUpIcon, ArrowDownTrayIcon } from '@heroicons/react/24/outline'
import { useScrapWriteoffs, useScrapWriteoffItems } from '../../hooks/useScrap'
import { useLocalList } from '../../hooks/useLocalList'
import DataTable, { ActiveFilters, ListSearch } from '../shared/table/DataTable'
import { PartName } from '../shared/CodeName'

const REASON_LABEL = {
    lost:                   'Lost',
    damaged_unsaleable:     'Damaged / Unsaleable',
    hazmat_disposal:        'Hazmat Disposal',
    stocktake_adjustment:   'Stocktake Adjustment',
    donated:                'Donated',
    other:                  'Other',
}

const EMPTY = []
const DEFAULTS = { sort: 'writeoff_date', dir: 'desc' }

// MAIN-174. The write-off date is the date typed on the form; Recorded is an instant, filtered by its Indian day.
const OPTIONS = {
    fields: {
        item_count: r => (r.item_count === null || r.item_count === undefined ? null : Number(r.item_count)),
        recorded_on: r => istDayOf(r.recorded_at),
    },
    search: r => [r.description, r.notes, REASON_LABEL[r.reason] || r.reason],
}

/** The parts, evidence photos and notes of one write-off, under its row. */
function WriteoffDetails({ writeoff }) {
    const { data: items = [], isLoading } = useScrapWriteoffItems(writeoff.id)
    return (
        <div className="px-6 py-4 bg-orange-50 border-b border-orange-100">
            {isLoading ? (
                <p className="text-sm text-gray-500">Loading items…</p>
            ) : (
                <div className="space-y-3">
                    {(writeoff.evidence_photos?.length > 0) && (
                        <div className="flex flex-wrap gap-2">
                            {writeoff.evidence_photos.map((url, i) => (
                                <a
                                    key={i}
                                    href={url}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="text-xs text-orange-700 hover:underline border border-orange-200 bg-white px-2 py-1 rounded"
                                >
                                    Evidence photo {i + 1}
                                </a>
                            ))}
                        </div>
                    )}
                    {writeoff.notes && (
                        <p className="text-xs text-gray-600 whitespace-normal">Notes: {writeoff.notes}</p>
                    )}
                    <table className="min-w-full text-xs bg-white rounded border border-gray-200">
                        <thead>
                            <tr className="bg-gray-50 text-gray-500 uppercase text-xs">
                                <th className="px-3 py-2 text-left">Part</th>
                                <th className="px-3 py-2 text-right">Qty</th>
                                <th className="px-3 py-2 text-left">Unit</th>
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-gray-100">
                            {items.map(item => (
                                <tr key={item.id}>
                                    <td className="px-3 py-2 text-gray-800"><PartName name={item.part_name_snapshot} code={item.scrap?.part_code} /></td>
                                    <td className="px-3 py-2 text-right text-gray-700">{item.quantity_snapshot}</td>
                                    <td className="px-3 py-2 text-gray-500">{item.unit_snapshot}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            )}
        </div>
    )
}

export default function WriteoffHistoryTab() {
    const { data, isLoading } = useScrapWriteoffs()
    const writeoffs = data ?? EMPTY
    const local = useLocalList(writeoffs, DEFAULTS, OPTIONS)
    const [open, setOpen] = useState(() => new Set())
    const toggle = id => setOpen(prev => {
        const next = new Set(prev)
        if (next.has(id)) next.delete(id)
        else next.add(id)
        return next
    })

    const columns = [
        {
            key: 'writeoff_date', label: 'Date', sortKey: 'writeoff_date', filter: 'date',
            formatValue: v => formatDate(v),
            render: w => <span className="text-gray-700">{formatDate(w.writeoff_date)}</span>,
        },
        {
            key: 'reason', label: 'Reason', sortKey: 'reason', filter: 'values',
            formatValue: v => REASON_LABEL[v] || v,
            render: w => <span className="text-gray-700">{REASON_LABEL[w.reason] || w.reason}</span>,
        },
        {
            key: 'description', label: 'Description', sortKey: 'description',
            cellClassName: 'max-w-xs truncate text-gray-600',
            render: w => <span title={w.description}>{w.description}</span>,
        },
        {
            key: 'item_count', label: 'Items', sortKey: 'item_count', filter: 'number', align: 'right',
            render: w => <span className="text-gray-600">{w.item_count}</span>,
        },
        {
            key: 'recorded', label: 'Recorded', sortKey: 'recorded_at', filter: 'date', filterKey: 'recorded_on',
            formatValue: v => formatDate(v),
            render: w => (
                <span className="text-gray-500 text-xs">
                    {formatDate(w.recorded_at)}
                    {w.recorded_by_user?.name ? ` · ${w.recorded_by_user.name}` : ''}
                </span>
            ),
        },
        {
            key: 'expand', label: '',
            render: w => (open.has(w.id)
                ? <ChevronUpIcon className="w-4 h-4 text-gray-400" aria-label="Hide items" />
                : <ChevronDownIcon className="w-4 h-4 text-gray-400" aria-label="Show items" />),
        },
    ]

    // Exports every write-off the filters show, in their order — not just this page.
    function exportToExcel() {
        const rows = local.all.map(w => ({
            'Write-off Date': w.writeoff_date,
            'Reason':         REASON_LABEL[w.reason] || w.reason,
            'Description':    w.description,
            'Items':          w.item_count,
            'Notes':          w.notes || '',
            'Recorded At':    w.recorded_at,
            'Recorded By':    w.recorded_by_user?.name || '',
        }))
        const ws = XLSX.utils.json_to_sheet(rows)
        const wb = XLSX.utils.book_new()
        XLSX.utils.book_append_sheet(wb, ws, 'Write-off History')
        XLSX.writeFile(wb, 'scrap-writeoff-history.xlsx')
    }

    return (
        <div className="space-y-4">
            <div className="flex flex-wrap gap-2 items-center">
                <ListSearch list={local.list} placeholder="Search description, reason or notes…" />
                <button
                    onClick={exportToExcel}
                    disabled={local.all.length === 0}
                    className="sm:ml-auto flex items-center gap-2 px-3.5 min-h-[44px] text-sm text-gray-700 border border-gray-300 rounded-lg bg-white hover:bg-gray-50 disabled:opacity-40"
                >
                    <ArrowDownTrayIcon className="w-4 h-4" />
                    Export
                </button>
            </div>
            <ActiveFilters list={local.list} columns={columns} defaults={local.defaults} />
            <DataTable
                list={local.list}
                columns={columns}
                rows={local.rows}
                total={local.total}
                loading={isLoading}
                onRowClick={w => toggle(w.id)}
                expandedRow={w => (open.has(w.id) ? <WriteoffDetails writeoff={w} /> : null)}
                emptyText={writeoffs.length ? 'No write-offs match these filters.' : 'No write-off records found.'}
            />
        </div>
    )
}

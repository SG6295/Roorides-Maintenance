import { useState } from 'react'
import { formatDate } from '../../utils/datetime'
import { istDayOf } from '../../utils/maintenanceCost'
import * as XLSX from 'xlsx'
import { ChevronDownIcon, ChevronUpIcon, ArrowDownTrayIcon } from '@heroicons/react/24/outline'
import { useScrapDisposals, useScrapDisposalItems } from '../../hooks/useScrap'
import { useLocalList } from '../../hooks/useLocalList'
import DataTable, { ActiveFilters, ListSearch } from '../shared/table/DataTable'
import { PartName } from '../shared/CodeName'

const PAYMENT_LABEL = {
    cash:          'Cash',
    upi:           'UPI',
    bank_transfer: 'Bank Transfer',
    cheque:        'Cheque',
    other:         'Other',
}

const EMPTY = []
const DEFAULTS = { sort: 'disposal_date', dir: 'desc' }

// MAIN-174. The sale date is the date typed on the form; Recorded is an instant, filtered by its Indian day.
const OPTIONS = {
    fields: {
        total_value: r => (r.total_value === null || r.total_value === undefined ? null : Number(r.total_value)),
        item_count: r => (r.item_count === null || r.item_count === undefined ? null : Number(r.item_count)),
        recorded_on: r => istDayOf(r.recorded_at),
        recorded_by: r => r.recorded_by_user?.name,
    },
    search: r => [r.buyer_name, r.buyer_contact, r.payment_reference, r.notes],
}

/** The parts, receipt photos and payment details of one sale, under its row. */
function DisposalDetails({ disposal }) {
    const { data: items = [], isLoading } = useScrapDisposalItems(disposal.id)
    return (
        <div className="px-6 py-4 bg-blue-50 border-b border-blue-100">
            {isLoading ? (
                <p className="text-sm text-gray-500">Loading items…</p>
            ) : (
                <div className="space-y-3">
                    {(disposal.receipt_photos?.length > 0) && (
                        <div className="flex flex-wrap gap-2">
                            {disposal.receipt_photos.map((url, i) => (
                                <a
                                    key={i}
                                    href={url}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="text-xs text-blue-600 hover:underline border border-blue-200 bg-white px-2 py-1 rounded"
                                >
                                    Receipt photo {i + 1}
                                </a>
                            ))}
                        </div>
                    )}
                    {disposal.payment_reference && (
                        <p className="text-xs text-gray-600">
                            Payment ref: <span className="font-mono">{disposal.payment_reference}</span>
                        </p>
                    )}
                    {disposal.buyer_contact && (
                        <p className="text-xs text-gray-600">Contact: {disposal.buyer_contact}</p>
                    )}
                    {disposal.notes && (
                        <p className="text-xs text-gray-600 whitespace-normal">Notes: {disposal.notes}</p>
                    )}
                    <table className="min-w-full text-xs bg-white rounded border border-gray-200">
                        <thead>
                            <tr className="bg-gray-50 text-gray-500 uppercase text-xs">
                                <th className="px-3 py-2 text-left">Part</th>
                                <th className="px-3 py-2 text-right">Qty</th>
                                <th className="px-3 py-2 text-left">Unit</th>
                                <th className="px-3 py-2 text-right">Value</th>
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-gray-100">
                            {items.map(item => (
                                <tr key={item.id}>
                                    <td className="px-3 py-2 text-gray-800"><PartName name={item.part_name_snapshot} code={item.scrap?.part_code} /></td>
                                    <td className="px-3 py-2 text-right text-gray-700">{item.quantity_snapshot}</td>
                                    <td className="px-3 py-2 text-gray-500">{item.unit_snapshot}</td>
                                    <td className="px-3 py-2 text-right font-medium text-gray-900">
                                        ₹{Number(item.value_allocated).toFixed(2)}
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            )}
        </div>
    )
}

export default function SaleHistoryTab() {
    const { data, isLoading } = useScrapDisposals()
    const disposals = data ?? EMPTY
    const local = useLocalList(disposals, DEFAULTS, OPTIONS)
    const [open, setOpen] = useState(() => new Set())
    const toggle = id => setOpen(prev => {
        const next = new Set(prev)
        if (next.has(id)) next.delete(id)
        else next.add(id)
        return next
    })

    const columns = [
        {
            key: 'disposal_date', label: 'Date', sortKey: 'disposal_date', filter: 'date',
            formatValue: v => formatDate(v),
            render: d => <span className="text-gray-700">{formatDate(d.disposal_date)}</span>,
        },
        {
            key: 'buyer_name', label: 'Buyer', sortKey: 'buyer_name', filter: 'values',
            render: d => <span className="font-medium text-gray-900">{d.buyer_name}</span>,
        },
        {
            key: 'payment_mode', label: 'Payment', sortKey: 'payment_mode', filter: 'values',
            formatValue: v => PAYMENT_LABEL[v] || v,
            render: d => <span className="text-gray-600">{PAYMENT_LABEL[d.payment_mode] || d.payment_mode}</span>,
        },
        {
            key: 'total_value', label: 'Total Value', sortKey: 'total_value', filter: 'number', align: 'right',
            render: d => <span className="font-semibold text-gray-900">₹{Number(d.total_value).toFixed(2)}</span>,
        },
        {
            key: 'item_count', label: 'Items', sortKey: 'item_count', filter: 'number', align: 'right',
            render: d => <span className="text-gray-600">{d.item_count}</span>,
        },
        {
            key: 'recorded', label: 'Recorded', sortKey: 'recorded_at', filter: 'date', filterKey: 'recorded_on',
            formatValue: v => formatDate(v),
            render: d => (
                <span className="text-gray-500 text-xs">
                    {formatDate(d.recorded_at)}
                    {d.recorded_by_user?.name ? ` · ${d.recorded_by_user.name}` : ''}
                </span>
            ),
        },
        {
            key: 'expand', label: '',
            render: d => (open.has(d.id)
                ? <ChevronUpIcon className="w-4 h-4 text-gray-400" aria-label="Hide items" />
                : <ChevronDownIcon className="w-4 h-4 text-gray-400" aria-label="Show items" />),
        },
    ]

    // Exports every sale the filters show, in their order — not just this page.
    function exportToExcel() {
        const rows = local.all.map(d => ({
            'Disposal Date':  d.disposal_date,
            'Buyer':          d.buyer_name,
            'Contact':        d.buyer_contact || '',
            'Payment Mode':   PAYMENT_LABEL[d.payment_mode] || d.payment_mode,
            'Payment Ref':    d.payment_reference || '',
            'Total Value':    d.total_value,
            'Items':          d.item_count,
            'Notes':          d.notes || '',
            'Recorded At':    d.recorded_at,
            'Recorded By':    d.recorded_by_user?.name || '',
        }))
        const ws = XLSX.utils.json_to_sheet(rows)
        const wb = XLSX.utils.book_new()
        XLSX.utils.book_append_sheet(wb, ws, 'Sale History')
        XLSX.writeFile(wb, 'scrap-sale-history.xlsx')
    }

    return (
        <div className="space-y-4">
            <div className="flex flex-wrap gap-2 items-center">
                <ListSearch list={local.list} placeholder="Search buyer, contact, payment ref or notes…" />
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
                onRowClick={d => toggle(d.id)}
                expandedRow={d => (open.has(d.id) ? <DisposalDetails disposal={d} /> : null)}
                emptyText={disposals.length ? 'No sales match these filters.' : 'No disposal records found.'}
            />
        </div>
    )
}

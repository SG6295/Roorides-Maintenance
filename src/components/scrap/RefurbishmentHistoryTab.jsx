import { formatDate } from '../../utils/datetime'
import { istDayOf } from '../../utils/maintenanceCost'
import { useRefurbishments, scrapSourceLabel } from '../../hooks/useScrap'
import { scrapTransferNote } from '../../utils/refurbishment'
import { companyLabel } from '../../constants/vehicleCompanies'
import { useLocalList } from '../../hooks/useLocalList'
import DataTable, { ActiveFilters, ListSearch } from '../shared/table/DataTable'

const rupees = n =>
    `₹${Number(n ?? 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

const EMPTY = []
const DEFAULTS = { sort: 'created_at', dir: 'desc' }
const MISSING_SOURCE = 'Scrap source details missing'

// MAIN-174. Recorded is an instant, filtered by its Indian day.
const OPTIONS = {
    fields: {
        refurbished_part: r => r.refurbished?.name,
        quantity: r => (r.quantity === null || r.quantity === undefined ? null : Number(r.quantity)),
        cost: r => (r.line?.line_total === null || r.line?.line_total === undefined ? null : Number(r.line.line_total)),
        invoice: r => r.line?.invoice?.invoice_number,
        workshop: r => r.line?.invoice?.location?.name,
        source: r => (r.scrap_inventory_id ? scrapSourceLabel(r.scrap) : MISSING_SOURCE),
        recorded_on: r => istDayOf(r.created_at),
    },
    search: r => [r.original?.name, r.refurbished?.name, r.line?.invoice?.invoice_number, r.line?.invoice?.supplier_name, r.comment],
}

const COLUMNS = [
    {
        key: 'refurbished_part', label: 'Refurbished Part', sortKey: 'refurbished_part',
        cellClassName: 'align-top',
        render: r => (
            <>
                <div className="font-medium text-gray-900">{r.refurbished?.name}</div>
                <div className="text-xs text-gray-500">from {r.original?.name}</div>
            </>
        ),
    },
    {
        key: 'quantity', label: 'Qty', sortKey: 'quantity', filter: 'number', align: 'right',
        render: r => <span className="text-gray-700">{Number(r.quantity)} {r.original?.unit}</span>,
    },
    {
        key: 'cost', label: 'Cost', sortKey: 'cost', filter: 'number', align: 'right',
        render: r => <span className="text-gray-700">{rupees(r.line?.line_total)}</span>,
    },
    {
        key: 'invoice', label: 'Invoice', sortKey: 'invoice',
        render: r => {
            const invoice = r.line?.invoice
            return (
                <>
                    {invoice?.invoice_file_url ? (
                        <a
                            href={invoice.invoice_file_url}
                            target="_blank"
                            rel="noopener noreferrer"
                            onClick={e => e.stopPropagation()}
                            className="text-blue-600 hover:underline"
                        >
                            {invoice.invoice_number}
                        </a>
                    ) : (
                        <span className="text-gray-700">{invoice?.invoice_number}</span>
                    )}
                    <div className="text-xs text-gray-500">
                        {invoice?.supplier_name} · {formatDate(invoice?.invoice_date)}
                    </div>
                </>
            )
        },
    },
    {
        key: 'workshop', label: 'Workshop', sortKey: 'workshop', filter: 'values',
        render: r => <span className="text-gray-700">{r.line?.invoice?.location?.name || '—'}</span>,
    },
    {
        key: 'source', label: 'Source', sortKey: 'source',
        cellClassName: 'whitespace-normal',
        render: r => (r.scrap_inventory_id ? (
            <>
                <span className="text-gray-600 font-mono text-xs">{scrapSourceLabel(r.scrap)}</span>
                {scrapTransferNote(r, companyLabel) && (
                    <div className="text-xs text-amber-800 mt-1">{scrapTransferNote(r, companyLabel)}</div>
                )}
            </>
        ) : (
            <>
                <span className="px-2 py-0.5 text-xs rounded-full bg-amber-100 text-amber-800 whitespace-nowrap">
                    {MISSING_SOURCE}
                </span>
                <div className="text-xs text-gray-500 mt-1">{r.comment}</div>
            </>
        )),
    },
    {
        key: 'recorded', label: 'Recorded', sortKey: 'created_at', filter: 'date', filterKey: 'recorded_on',
        formatValue: v => formatDate(v),
        render: r => (
            <span className="text-gray-500 text-xs">
                {formatDate(r.created_at)}
                {r.created_by_user?.name ? ` · ${r.created_by_user.name}` : ''}
            </span>
        ),
    },
]

export default function RefurbishmentHistoryTab() {
    const { data, isLoading } = useRefurbishments()
    const rows = data ?? EMPTY
    const local = useLocalList(rows, DEFAULTS, OPTIONS)

    return (
        <div className="space-y-4">
            <div className="flex flex-wrap gap-2 items-center">
                <ListSearch list={local.list} placeholder="Search part, invoice, vendor or comment…" />
            </div>
            <ActiveFilters list={local.list} columns={COLUMNS} defaults={local.defaults} />
            <DataTable
                list={local.list}
                columns={COLUMNS}
                rows={local.rows}
                total={local.total}
                loading={isLoading}
                emptyText={rows.length ? 'No refurbishments match these filters.' : 'No refurbishments found.'}
            />
        </div>
    )
}

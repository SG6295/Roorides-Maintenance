import { formatDate } from '../../utils/datetime'
import { istDayOf } from '../../utils/maintenanceCost'
import { useScrapInventory, scrapSourceLabel } from '../../hooks/useScrap'
import { useLocalList } from '../../hooks/useLocalList'
import { companyShortLabel } from '../../constants/vehicleCompanies'
import DataTable, { ActiveFilters, ListSearch } from '../shared/table/DataTable'
import { PartCode } from '../shared/CodeName'
import { formatPartCode } from '../../utils/codeLabels'

const STATUS_BADGE = {
    in_storage:  'bg-green-100 text-green-700',
    refurbished: 'bg-blue-100 text-blue-700',
    sold:        'bg-gray-100 text-gray-600',
    written_off: 'bg-red-100 text-red-700',
    reversed:    'bg-amber-100 text-amber-800',
}

const STATUS_LABEL = {
    in_storage:  'In Storage',
    refurbished: 'Refurbished',
    sold:        'Sold',
    written_off: 'Written Off',
    // Taken back when its job card was reopened.
    reversed:    'Reversed',
}

const EMPTY = []
const DEFAULTS = { sort: 'created_at', dir: 'desc' }

// How each sort and filter key reads a row (MAIN-174). Date Added filters by the Indian day.
const OPTIONS = {
    fields: {
        part_name: r => r.part_name_snapshot,
        part_number: r => r.part_number_snapshot,
        quantity: r => (r.quantity_snapshot === null || r.quantity_snapshot === undefined ? null : Number(r.quantity_snapshot)),
        unit: r => r.unit_snapshot,
        vehicle: r => r.source_vehicle_number,
        source: r => (scrapSourceLabel(r) === '—' ? null : scrapSourceLabel(r)),
        workshop: r => r.location?.name,
        added_on: r => istDayOf(r.created_at),
    },
    search: r => [formatPartCode(r.part_code), r.part_name_snapshot, r.part_number_snapshot, r.source_vehicle_number, scrapSourceLabel(r)],
}

const COLUMNS = [
    // The part's code (MAIN-196).
    {
        key: 'part_code', label: 'Code', sortKey: 'part_code', filter: 'values', formatValue: formatPartCode,
        render: r => <PartCode code={r.part_code} />,
    },
    {
        key: 'part_name', label: 'Part Name', sortKey: 'part_name',
        render: r => <span className="font-medium text-gray-900">{r.part_name_snapshot}</span>,
    },
    {
        key: 'part_number', label: 'Part Number', sortKey: 'part_number',
        render: r => <span className="text-gray-600 font-mono text-xs">{r.part_number_snapshot || '—'}</span>,
    },
    {
        key: 'quantity', label: 'Qty', sortKey: 'quantity', filter: 'number', align: 'right',
        render: r => <span className="text-gray-700">{r.quantity_snapshot}</span>,
    },
    {
        key: 'unit', label: 'Unit', sortKey: 'unit', filter: 'values',
        render: r => <span className="text-gray-600">{r.unit_snapshot}</span>,
    },
    {
        key: 'vehicle', label: 'Source Vehicle', sortKey: 'vehicle', filter: 'values',
        render: r => <span className="text-gray-700">{r.source_vehicle_number || '—'}</span>,
    },
    {
        key: 'source', label: 'Source', sortKey: 'source',
        render: r => <span className="text-gray-600 font-mono text-xs">{scrapSourceLabel(r)}</span>,
    },
    {
        key: 'workshop', label: 'Workshop', sortKey: 'workshop', filter: 'values',
        render: r => <span className="text-gray-700">{r.location?.name || '—'}</span>,
    },
    {
        key: 'company', label: 'Company', sortKey: 'company', filter: 'values',
        formatValue: v => companyShortLabel(v),
        render: r => <span className="text-gray-700">{companyShortLabel(r.company)}</span>,
    },
    {
        key: 'status', label: 'Status', sortKey: 'status', filter: 'values',
        formatValue: v => STATUS_LABEL[v] || v,
        render: r => (
            <span className={`px-2 py-0.5 text-xs rounded-full ${STATUS_BADGE[r.status] || 'bg-gray-100 text-gray-600'}`}>
                {STATUS_LABEL[r.status] || r.status}
            </span>
        ),
    },
    {
        key: 'added', label: 'Date Added', sortKey: 'created_at', filter: 'date', filterKey: 'added_on',
        formatValue: v => formatDate(v),
        render: r => <span className="text-gray-600 text-xs">{formatDate(r.created_at)}</span>,
    },
]

export default function ScrapInventoryTab() {
    const { data, isLoading } = useScrapInventory()
    const items = data ?? EMPTY
    const local = useLocalList(items, DEFAULTS, OPTIONS)

    return (
        <div className="space-y-4">
            <div className="flex flex-wrap gap-2 items-center">
                <ListSearch list={local.list} placeholder="Search part, code, vehicle, job card or audit…" />
            </div>
            <ActiveFilters list={local.list} columns={COLUMNS} defaults={local.defaults} />
            <DataTable
                list={local.list}
                columns={COLUMNS}
                rows={local.rows}
                total={local.total}
                loading={isLoading}
                emptyText={items.length ? 'No scrap items match these filters.' : 'No scrap items found.'}
            />
        </div>
    )
}

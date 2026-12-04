import { useMemo, useState } from 'react'
import { format, startOfMonth, endOfMonth } from 'date-fns'
import { formatDate, formatDateTime } from '../utils/datetime'
import { formatPurchaseNumber, parsePurchaseNumber } from '../utils/purchaseInvoice'
import { mechanicPath } from '../utils/employeeId'
import { withOtherParams } from '../utils/listQuery'
import { fetchAllRows } from '../utils/fetchAllRows'
import { Link, useSearchParams } from 'react-router-dom'
import * as XLSX from 'xlsx'
import Navigation from '../components/shared/Navigation'
import { TicketListSkeleton } from '../components/shared/LoadingSkeleton'
import PurchaseModal from '../components/inventory/PurchaseModal'
import EditPartModal from '../components/inventory/EditPartModal'
import ScrapDefaultCell from '../components/inventory/ScrapDefaultCell'
import PurchaseInvoiceEditor from '../components/inventory/PurchaseInvoiceEditor'
import MoveStockModal from '../components/inventory/MoveStockModal'
import StockAuditTab from '../components/inventory/audit/StockAuditTab'
import DateRangeFilter from '../components/tickets/DateRangeFilter'
import DataTable, { ActiveFilters, ListSearch } from '../components/shared/table/DataTable'
import {
    useParts,
    usePurchaseInvoices,
    usePurchaseInvoiceByNumber,
    usePurchaseInvoiceItems,
    usePartStock,
    useLocationStockSummary,
} from '../hooks/useInventory'
import { useLocalList } from '../hooks/useLocalList'
import { PartCode, SupplierCode } from '../components/shared/CodeName'
import { formatPartCode, partLabel, supplierCode, NO_SUPPLIER_CODE } from '../utils/codeLabels'
import { formatSupplierNumber } from '../utils/supplierNumber'
import { useListState, useServerList, fetchAllListRows } from '../hooks/useServerList'
import { useWorkshopLocations } from '../hooks/useWorkshopLocations'
import { AUDIT_REASON_LABELS } from '../hooks/useStockAudits'
import { useAuth } from '../hooks/useAuth'
import { supabase } from '../lib/supabase'
import {
    PlusIcon,
    ArrowDownTrayIcon,
    ChevronDownIcon,
    ChevronUpIcon,
    ChevronLeftIcon,
    PencilSquareIcon,
    BuildingOffice2Icon,
    Squares2X2Icon,
    ArrowsRightLeftIcon,
} from '@heroicons/react/24/outline'
import { useToast } from '../hooks/useFeedback'
import { STOCK_COMPANIES } from '../constants/vehicleCompanies'
import { exclusionReasonLabel } from '../constants/scrapExclusion'
import PartThumb from '../components/parts/PartThumb'
import { usePartPictureSummary } from '../hooks/usePartPictures'
import { partPath } from '../utils/partPictures'

const EMPTY_ROWS = []

// Sentinel for the all-workshops roll-up card, which is not a real location id.
const ALL_LOCATIONS = '__all__'

// ── Parts Tab ─────────────────────────────────────────────────────────────────

function stockBadge(qty) {
    if (qty <= 0) return <span className="px-2 py-0.5 text-xs rounded-full bg-red-100 text-red-700">Out of stock</span>
    if (qty <= 5) return <span className="px-2 py-0.5 text-xs rounded-full bg-yellow-100 text-yellow-700">Low ({qty})</span>
    return <span className="px-2 py-0.5 text-xs rounded-full bg-green-100 text-green-700">{qty}</span>
}

/**
 * Level 1: pick a workshop (or the all-workshops roll-up).
 */
function LocationPicker({ locations, onSelect }) {
    const { data: summary = {} } = useLocationStockSummary()

    const totals = Object.values(summary).reduce(
        (acc, s) => ({ stocked: acc.stocked + s.stocked, low: acc.low + s.low }),
        { stocked: 0, low: 0 }
    )

    return (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {locations.map(location => {
                const s = summary[location.id] || { stocked: 0, low: 0 }
                return (
                    <button
                        key={location.id}
                        onClick={() => onSelect(location.id)}
                        className="text-left bg-white border rounded-lg shadow-sm p-5 hover:border-blue-400 hover:shadow transition-all"
                    >
                        <div className="flex items-start gap-2">
                            <BuildingOffice2Icon className="w-5 h-5 text-blue-600 flex-shrink-0 mt-0.5" />
                            <div className="min-w-0">
                                <div className="font-semibold text-gray-900 truncate">{location.name}</div>
                                <div className="text-xs text-gray-400 truncate">
                                    {location.address || 'No address recorded'}
                                </div>
                            </div>
                        </div>
                        <div className="mt-4 flex items-center gap-4 text-sm">
                            <span className="text-gray-700">
                                <span className="font-semibold">{s.stocked}</span> parts stocked
                            </span>
                            {s.low > 0 && (
                                <span className="text-yellow-700">
                                    <span className="font-semibold">{s.low}</span> low
                                </span>
                            )}
                        </div>
                    </button>
                )
            })}

            <button
                onClick={() => onSelect(ALL_LOCATIONS)}
                className="text-left bg-white border rounded-lg shadow-sm p-5 hover:border-blue-400 hover:shadow transition-all"
            >
                <div className="flex items-start gap-2">
                    <Squares2X2Icon className="w-5 h-5 text-gray-500 flex-shrink-0 mt-0.5" />
                    <div className="min-w-0">
                        <div className="font-semibold text-gray-900">All Locations</div>
                        <div className="text-xs text-gray-400">Totals across every workshop</div>
                    </div>
                </div>
                <div className="mt-4 flex items-center gap-4 text-sm">
                    <span className="text-gray-700">
                        <span className="font-semibold">{totals.stocked}</span> parts stocked
                    </span>
                    {totals.low > 0 && (
                        <span className="text-yellow-700">
                            <span className="font-semibold">{totals.low}</span> low
                        </span>
                    )}
                </div>
            </button>
        </div>
    )
}

// MAIN-173: both stock tables sort and filter in the browser, on the shared column menus.
const PARTS_DEFAULTS = { sort: 'name', dir: 'asc' }
const NOT_EXCLUDED = 'no'

const scrapDefaultValue = p => (p.default_exclude_from_scrap ? (p.default_exclusion_reason || NOT_EXCLUDED) : NOT_EXCLUDED)
const companyKey = c => `co_${c.value}`

const HAS_PICTURE = 'yes'
const NO_PICTURE = 'no'

/** Each part with its number of pictures in use (MAIN-177), for the Picture column's sort and filter. */
function useWithPictureCounts(parts) {
    const { data: summary } = usePartPictureSummary()
    return useMemo(
        () => (summary ? parts.map(p => ({ ...p, picture_count: summary.get(p.id)?.count ?? 0 })) : parts),
        [parts, summary],
    )
}

const PARTS_OPTIONS = {
    fields: {
        picture_count: p => Number(p.picture_count ?? 0),
        has_picture: p => (p.picture_count > 0 ? HAS_PICTURE : NO_PICTURE),
        ...Object.fromEntries(STOCK_COMPANIES.map(c => [companyKey(c), p => Number(p.by_company?.[c.value] ?? 0)])),
        quantity_in_stock: p => Number(p.quantity_in_stock ?? 0),
        scrap_default: scrapDefaultValue,
    },
    search: p => [formatPartCode(p.part_code), p.name, p.part_number],
}

/** The columns both stock tables share; `stockColumns` go between the companies and the scrap default. */
function partColumns({ stockColumns, onEdit, selectColumn }) {
    return [
        ...(selectColumn ? [selectColumn] : []),
        // The part's own code (MAIN-196); Part Number is the maker's.
        {
            key: 'part_code', label: 'Code', sortKey: 'part_code', filter: 'values', formatValue: formatPartCode,
            render: p => <PartCode code={p.part_code} />,
        },
        // The Main picture and the number in use (MAIN-177). Pictures are added on purchases and the Part page.
        {
            key: 'picture', label: 'Picture', sortKey: 'picture_count', filter: 'values', filterKey: 'has_picture',
            formatValue: v => (v === HAS_PICTURE ? 'Has picture' : 'No picture'),
            sortLabels: ['Fewest pictures first', 'Most pictures first'],
            render: p => <PartThumb part={p} size="sm" />,
        },
        // The name opens the Part page (MAIN-177).
        {
            key: 'name', label: 'Part Name', sortKey: 'name',
            render: p => (
                <Link to={partPath(p.part_code)} className="font-medium text-gray-900 hover:text-blue-600 hover:underline">
                    {p.name}
                </Link>
            ),
        },
        {
            key: 'part_number', label: 'Part Number', sortKey: 'part_number',
            render: p => <span className="text-gray-500 font-mono text-xs">{p.part_number || '—'}</span>,
        },
        {
            key: 'unit', label: 'Unit', sortKey: 'unit', filter: 'values',
            render: p => <span className="text-gray-500">{p.unit}</span>,
        },
        // Each company's share of the stock (MAIN-157): stock belongs to whoever paid for it.
        ...STOCK_COMPANIES.map(c => ({
            key: companyKey(c), label: c.short, sortKey: companyKey(c), filter: 'number', align: 'right',
            render: p => {
                const qty = Number(p.by_company?.[c.value] ?? 0)
                return <span className={qty > 0 ? 'text-gray-900' : 'text-gray-300'}>{qty > 0 ? qty : '—'}</span>
            },
        })),
        ...stockColumns,
        {
            key: 'scrap_default', label: 'Exclude from scrap by default', sortKey: 'scrap_default', filter: 'values',
            formatValue: v => (v === NOT_EXCLUDED ? 'Not excluded' : exclusionReasonLabel(v)),
            cellClassName: '',
            render: p => <ScrapDefaultCell part={p} />,
        },
        {
            key: 'edit', label: '',
            render: p => (
                <button
                    onClick={() => onEdit(p)}
                    className="opacity-0 group-hover:opacity-100 focus:opacity-100 text-gray-400 hover:text-blue-600 transition-opacity"
                    title="Edit part"
                >
                    <PencilSquareIcon className="w-4 h-4" />
                </button>
            ),
        },
    ]
}

/**
 * Level 2: one workshop's stock, with the checkbox selection that drives a move.
 */
function LocationPartsTable({ location, locations, canMove }) {
    const { data, isLoading } = usePartStock(location.id)
    const parts = useWithPictureCounts(data ?? EMPTY_ROWS)
    const local = useLocalList(parts, PARTS_DEFAULTS, PARTS_OPTIONS)
    const [editingPart, setEditingPart] = useState(null)
    const [selectedIds, setSelectedIds] = useState(new Set())
    const [showMoveModal, setShowMoveModal] = useState(false)

    // Only parts actually held here can be moved; "select all" takes those the filters show.
    const movableParts = local.all.filter(p => p.quantity_here > 0)
    const allMovableSelected = movableParts.length > 0 && movableParts.every(p => selectedIds.has(p.id))
    const selectedParts = parts.filter(p => selectedIds.has(p.id))

    function toggleOne(id) {
        setSelectedIds(prev => {
            const next = new Set(prev)
            if (next.has(id)) next.delete(id)
            else next.add(id)
            return next
        })
    }

    function toggleAll() {
        setSelectedIds(allMovableSelected ? new Set() : new Set(movableParts.map(p => p.id)))
    }

    const selectColumn = canMove ? {
        key: 'select',
        label: (
            <input
                type="checkbox"
                checked={allMovableSelected}
                onChange={toggleAll}
                disabled={movableParts.length === 0}
                className="rounded border-gray-300 text-blue-600 focus:ring-blue-500"
                title="Select all parts held here that the filters show"
                aria-label="Select all parts held here"
            />
        ),
        headerClassName: 'w-10',
        render: p => (
            <input
                type="checkbox"
                checked={selectedIds.has(p.id)}
                onChange={() => toggleOne(p.id)}
                disabled={p.quantity_here <= 0}
                className="rounded border-gray-300 text-blue-600 focus:ring-blue-500 disabled:opacity-30"
                title={p.quantity_here <= 0 ? 'None held at this workshop' : undefined}
                aria-label={`Select ${partLabel(p.name, p.part_code)}`}
            />
        ),
    } : null

    const columns = partColumns({
        selectColumn,
        onEdit: setEditingPart,
        stockColumns: [
            {
                key: 'quantity_here', label: `At ${location.name}`, sortKey: 'quantity_here', filter: 'number', align: 'right',
                render: p => stockBadge(p.quantity_here),
            },
            {
                key: 'quantity_total', label: 'All Locations', sortKey: 'quantity_total', filter: 'number', align: 'right',
                render: p => <span className="text-gray-400">{p.quantity_total}</span>,
            },
        ],
    })

    return (
        <div className="space-y-4">
            <div className="flex flex-wrap gap-2 items-center">
                <ListSearch list={local.list} placeholder="Search by PRT code, part name or part number…" />
            </div>

            {/* Selection action bar */}
            {canMove && selectedIds.size > 0 && (
                <div className="flex items-center justify-between bg-blue-50 border border-blue-200 rounded-lg px-4 py-3">
                    <span className="text-sm text-blue-900">
                        {selectedIds.size} part{selectedIds.size !== 1 ? 's' : ''} selected
                    </span>
                    <div className="flex gap-2">
                        <button
                            onClick={() => setSelectedIds(new Set())}
                            className="px-3 py-1.5 text-sm text-blue-700 hover:text-blue-900"
                        >
                            Clear
                        </button>
                        <button
                            onClick={() => setShowMoveModal(true)}
                            className="flex items-center gap-1.5 px-4 py-1.5 bg-blue-600 text-white text-sm rounded-lg hover:bg-blue-700"
                        >
                            <ArrowsRightLeftIcon className="w-4 h-4" />
                            Move Selected
                        </button>
                    </div>
                </div>
            )}

            <ActiveFilters list={local.list} columns={columns} defaults={local.defaults} />
            <DataTable
                list={local.list}
                columns={columns}
                rows={local.rows}
                total={local.total}
                loading={isLoading}
                rowClassName={() => 'group'}
                emptyText={parts.length ? 'No parts match these filters.' : 'No parts found. Record a purchase to add inventory.'}
            />

            {editingPart && (
                <EditPartModal part={editingPart} onClose={() => setEditingPart(null)} />
            )}

            {showMoveModal && (
                <MoveStockModal
                    fromLocation={location}
                    locations={locations}
                    parts={selectedParts}
                    onClose={() => {
                        setShowMoveModal(false)
                        setSelectedIds(new Set())
                    }}
                />
            )}
        </div>
    )
}

/**
 * The all-workshops roll-up, split by company like each workshop's table.
 */
function AllLocationsTable() {
    const { data, isLoading } = useParts()
    const parts = useWithPictureCounts(data ?? EMPTY_ROWS)
    const local = useLocalList(parts, PARTS_DEFAULTS, PARTS_OPTIONS)
    const [editingPart, setEditingPart] = useState(null)

    const columns = partColumns({
        onEdit: setEditingPart,
        stockColumns: [{
            key: 'quantity_in_stock', label: 'In Stock', sortKey: 'quantity_in_stock', filter: 'number', align: 'right',
            render: p => stockBadge(Number(p.quantity_in_stock ?? 0)),
        }],
    })

    return (
        <div className="space-y-4">
            <div className="flex flex-wrap gap-2 items-center">
                <ListSearch list={local.list} placeholder="Search by PRT code, part name or part number…" />
            </div>
            <ActiveFilters list={local.list} columns={columns} defaults={local.defaults} />
            <DataTable
                list={local.list}
                columns={columns}
                rows={local.rows}
                total={local.total}
                loading={isLoading}
                rowClassName={() => 'group'}
                emptyText={parts.length ? 'No parts match these filters.' : 'No parts found. Record a purchase to add inventory.'}
            />

            {editingPart && (
                <EditPartModal
                    part={editingPart}
                    onClose={() => setEditingPart(null)}
                />
            )}
        </div>
    )
}

/**
 * Parts Catalog tab: pick a workshop, then work inside it.
 */
function PartsTab() {
    const { userProfile } = useAuth()
    const { data: locations = [], isLoading } = useWorkshopLocations()
    const [selectedId, setSelectedIdState] = useState(null)
    const [, setSearchParams] = useSearchParams()
    // Another workshop starts afresh: page 1, no filters (MAIN-173); the table remounts, so it can't tell.
    const setSelectedId = id => {
        setSelectedIdState(id)
        setSearchParams(prev => withOtherParams(prev, new URLSearchParams()), { replace: true })
    }

    // Finance can see stock everywhere but does not move it.
    const canMove = ['maintenance_exec', 'super_admin'].includes(userProfile?.role)

    if (isLoading) return <TicketListSkeleton />

    // A single workshop means the drill-down is just an extra click.
    const effectiveId = selectedId || (locations.length === 1 ? locations[0].id : null)

    if (!effectiveId) {
        return <LocationPicker locations={locations} onSelect={setSelectedId} />
    }

    const location = locations.find(l => l.id === effectiveId)

    return (
        <div className="space-y-4">
            {locations.length > 1 && (
                <button
                    onClick={() => setSelectedId(null)}
                    className="flex items-center gap-1 text-sm text-gray-500 hover:text-gray-900"
                >
                    <ChevronLeftIcon className="w-4 h-4" />
                    All workshops
                </button>
            )}

            <div>
                <h2 className="text-lg font-semibold text-gray-900">
                    {effectiveId === ALL_LOCATIONS ? 'All Locations' : location?.name}
                </h2>
                <p className="text-xs text-gray-500">
                    {effectiveId === ALL_LOCATIONS
                        ? 'Totals across every workshop, by company.'
                        : location?.address || 'No address recorded'}
                </p>
            </div>

            {effectiveId === ALL_LOCATIONS ? (
                <AllLocationsTable />
            ) : (
                <LocationPartsTable location={location} locations={locations} canMove={canMove} />
            )}
        </div>
    )
}

// ── Purchase History Tab ───────────────────────────────────────────────────────

/** The lines, notes and file of one invoice, under its row. */
function InvoiceDetails({ invoice }) {
    const { data: items, isLoading } = usePurchaseInvoiceItems(invoice.id)
    return (
        <div className="bg-gray-50 px-6 py-3">
            {isLoading ? (
                <p className="text-xs text-gray-400">Loading…</p>
            ) : (
                <table className="w-full text-xs">
                    <thead>
                        <tr className="text-gray-500">
                            <th className="text-left pb-1 font-medium">Code</th>
                            <th className="text-left pb-1 font-medium">Part</th>
                            <th className="text-left pb-1 font-medium">Part No.</th>
                            <th className="text-right pb-1 font-medium">Qty</th>
                            <th className="text-right pb-1 font-medium">Unit</th>
                            <th className="text-right pb-1 font-medium">Unit Price</th>
                            <th className="text-right pb-1 font-medium">Discount</th>
                            <th className="text-right pb-1 font-medium">GST</th>
                            <th className="text-right pb-1 font-medium">Line Total</th>
                        </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-200">
                        {items?.map(item => (
                            <tr key={item.id}>
                                <td className="py-1.5 pr-4"><PartCode code={item.part?.part_code} /></td>
                                <td className="py-1.5 pr-4 text-gray-700">{item.part?.name}</td>
                                <td className="py-1.5 pr-4 text-gray-400 font-mono">{item.part?.part_number || '—'}</td>
                                <td className="py-1.5 text-right text-gray-700">{item.quantity}</td>
                                <td className="py-1.5 text-right text-gray-500">{item.part?.unit}</td>
                                <td className="py-1.5 text-right text-gray-700">{Number(item.unit_price).toFixed(2)}</td>
                                <td className="py-1.5 text-right text-gray-500">
                                    {Number(item.discount_amount) > 0 ? Number(item.discount_amount).toFixed(2) : '—'}
                                </td>
                                <td className="py-1.5 text-right text-gray-500">
                                    {item.gst_rate > 0 ? `${item.gst_rate}%` : '—'}
                                </td>
                                <td className="py-1.5 text-right font-medium text-gray-900">{Number(item.line_total).toFixed(2)}</td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            )}
            {invoice.notes && (
                <p className="text-xs text-gray-500 mt-2 italic whitespace-normal">Note: {invoice.notes}</p>
            )}
            {invoice.invoice_file_url && (
                <a
                    href={invoice.invoice_file_url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 mt-2 text-xs text-blue-600 hover:underline"
                >
                    <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15.172 7l-6.586 6.586a2 2 0 102.828 2.828l6.414-6.586a4 4 0 00-5.656-5.656l-6.415 6.585a6 6 0 108.486 8.486L20.5 13" /></svg>
                    View Invoice Document
                </a>
            )}
        </div>
    )
}

// MAIN-173: sorted and filtered in the browser. The invoice date is the date on the bill,
// already a plain day, so it filters as it is.
const PURCHASE_DEFAULTS = { sort: 'invoice_date', dir: 'desc' }
const PURCHASE_OPTIONS = {
    fields: {
        supplier: inv => inv.supplier_name,
        // No supplier record (typed before MAIN-128) → NA (MAIN-196).
        supplier_code: inv => (inv.supplier_id ? inv.supplier?.supplier_number ?? null : null),
        workshop: inv => inv.location?.name,
        total_amount: inv => (inv.total_amount === null || inv.total_amount === undefined ? null : Number(inv.total_amount)),
        recorded_by: inv => inv.created_by_user?.name,
    },
    search: inv => [formatPurchaseNumber(inv.purchase_number), inv.invoice_number, supplierCode(inv.supplier?.supplier_number), inv.supplier_name],
}

function PurchaseHistory() {
    const toast = useToast()
    const { data, isLoading } = usePurchaseInvoices()
    const invoices = data ?? EMPTY_ROWS
    const local = useLocalList(invoices, PURCHASE_DEFAULTS, PURCHASE_OPTIONS)
    const [editingInvoice, setEditingInvoice] = useState(null)
    const [exporting, setExporting] = useState(false)
    const [open, setOpen] = useState(() => new Set())
    const toggle = id => setOpen(prev => {
        const next = new Set(prev)
        if (next.has(id)) next.delete(id)
        else next.add(id)
        return next
    })

    // ?invoice=PI-257 opens that invoice — Invoices and the supplier ledger link
    // to a purchase or refurbishment this way (MAIN-123, MAIN-130, MAIN-143).
    const [searchParams, setSearchParams] = useSearchParams()
    const linkedId = searchParams.get('invoice')
    const { data: linkedInvoice } = usePurchaseInvoiceByNumber(parsePurchaseNumber(linkedId))
    const openInvoice = editingInvoice ?? linkedInvoice ?? null

    function closeInvoice() {
        setEditingInvoice(null)
        if (linkedId) {
            setSearchParams(prev => {
                const next = new URLSearchParams(prev)
                next.delete('invoice')
                return next
            }, { replace: true })
        }
    }

    const columns = [
        {
            key: 'purchase_number', label: 'PI No.', sortKey: 'purchase_number',
            render: inv => <span className="font-medium text-gray-900">{formatPurchaseNumber(inv.purchase_number)}</span>,
        },
        {
            key: 'invoice_number', label: 'Invoice #', sortKey: 'invoice_number',
            render: inv => <span className="font-mono text-xs text-gray-700">{inv.invoice_number}</span>,
        },
        {
            key: 'invoice_date', label: 'Date', sortKey: 'invoice_date', filter: 'date',
            formatValue: v => formatDate(v),
            render: inv => <span className="text-gray-700">{inv.invoice_date ? formatDate(inv.invoice_date) : '—'}</span>,
        },
        {
            key: 'supplier_code', label: 'Code', sortKey: 'supplier_code', filter: 'values',
            formatValue: formatSupplierNumber, blankLabel: NO_SUPPLIER_CODE,
            render: inv => <SupplierCode name={inv.supplier_name} number={inv.supplier?.supplier_number} />,
        },
        {
            key: 'supplier', label: 'Supplier', sortKey: 'supplier', filter: 'values',
            render: inv => <span className="text-gray-700">{inv.supplier_name}</span>,
        },
        {
            key: 'workshop', label: 'Workshop', sortKey: 'workshop', filter: 'values',
            render: inv => <span className="text-gray-700">{inv.location?.name || '—'}</span>,
        },
        {
            key: 'total_amount', label: 'Total', sortKey: 'total_amount', filter: 'number', align: 'right',
            render: inv => (
                <span className="text-gray-900 font-medium">
                    {inv.total_amount === null || inv.total_amount === undefined ? '—' : Number(inv.total_amount).toFixed(2)}
                </span>
            ),
        },
        {
            key: 'item_count', label: 'Items', sortKey: 'item_count', filter: 'number', align: 'right',
            render: inv => <span className="text-gray-500">{inv.item_count}</span>,
        },
        {
            key: 'recorded_by', label: 'Recorded by', sortKey: 'recorded_by', filter: 'values',
            render: inv => <span className="text-gray-400 text-xs">{inv.created_by_user?.name || '—'}</span>,
        },
        {
            key: 'actions', label: '',
            render: inv => (
                <div className="flex items-center justify-center gap-2">
                    <button
                        onClick={e => { e.stopPropagation(); setEditingInvoice(inv) }}
                        className="opacity-0 group-hover:opacity-100 focus:opacity-100 text-gray-400 hover:text-blue-600 transition-opacity"
                        title="Edit invoice"
                    >
                        <PencilSquareIcon className="w-4 h-4" />
                    </button>
                    <span className="text-gray-400">
                        {open.has(inv.id)
                            ? <ChevronUpIcon className="w-4 h-4" aria-label="Hide lines" />
                            : <ChevronDownIcon className="w-4 h-4" aria-label="Show lines" />}
                    </span>
                </div>
            ),
        },
    ]

    // Every invoice the filters show, in their order — not just this page — one row per line.
    async function handleExport() {
        const shown = local.all
        if (shown.length === 0) return
        setExporting(true)
        try {
            // Every line, fetched in batches past the 1,000-row cap (MAIN-188), then kept
            // to the invoices shown.
            const invoiceMap = new Map(shown.map(inv => [inv.id, inv]))
            const allItems = await fetchAllRows(() => supabase
                .from('purchase_invoice_items')
                .select('id, invoice_id, quantity, unit_price, gst_rate, discount_amount, line_total, part:parts(part_code, name, part_number, unit)')
                .order('id'))
            const order = new Map(shown.map((inv, i) => [inv.id, i]))
            const items = allItems
                .filter(item => invoiceMap.has(item.invoice_id))
                .sort((a, b) => order.get(a.invoice_id) - order.get(b.invoice_id))

            const exportRows = items.map(item => {
                const subtotal = Number(item.quantity) * Number(item.unit_price)
                const discount = Number(item.discount_amount) || 0
                const taxable = subtotal - discount
                const gstAmount = taxable * (Number(item.gst_rate) / 100)
                const inv = invoiceMap.get(item.invoice_id)
                return {
                    'PI No.': formatPurchaseNumber(inv.purchase_number),
                    'Invoice #': inv.invoice_number ?? '',
                    'Date': inv.invoice_date ? formatDate(inv.invoice_date) : '',
                    'Supplier Code': supplierCode(inv.supplier?.supplier_number),
                    'Supplier': inv.supplier_name ?? '',
                    'Workshop': inv.location?.name ?? '',
                    'Part Code': formatPartCode(item.part?.part_code) ?? '',
                    'Part Name': item.part?.name ?? '',
                    'Part Number': item.part?.part_number ?? '',
                    'Unit': item.part?.unit ?? '',
                    'Quantity': item.quantity,
                    'Unit Price': item.unit_price,
                    'Subtotal': Number(subtotal.toFixed(2)),
                    'Discount': Number(discount.toFixed(2)),
                    'Taxable Value': Number(taxable.toFixed(2)),
                    'GST Rate (%)': item.gst_rate ?? 0,
                    'GST Amount': Number(gstAmount.toFixed(2)),
                    'Line Total (incl. GST)': item.line_total,
                    'Notes': inv.notes ?? '',
                    'Recorded By': inv.created_by_user?.name ?? '',
                }
            })

            const ws = XLSX.utils.json_to_sheet(exportRows)
            const wb = XLSX.utils.book_new()
            XLSX.utils.book_append_sheet(wb, ws, 'Purchase History')
            const dateSuffix = new Date().toISOString().slice(0, 10)
            XLSX.writeFile(wb, `purchase_history_${dateSuffix}.xlsx`)
        } catch (err) {
            toast.error('Export failed: ' + err.message)
        } finally {
            setExporting(false)
        }
    }

    return (
        <div className="space-y-4">
            <div className="flex flex-wrap gap-2 items-center">
                <ListSearch list={local.list} placeholder="Search PI no., invoice #, supplier or SUP code…" />
                <button
                    onClick={handleExport}
                    disabled={exporting || local.all.length === 0}
                    className="sm:ml-auto flex items-center gap-2 px-3.5 min-h-[44px] text-sm text-gray-700 border border-gray-300 rounded-lg bg-white hover:bg-gray-50 disabled:opacity-40"
                >
                    <ArrowDownTrayIcon className="w-4 h-4" />
                    {exporting ? 'Exporting…' : 'Export to Excel'}
                </button>
            </div>
            <ActiveFilters list={local.list} columns={columns} defaults={local.defaults} />
            <DataTable
                list={local.list}
                columns={columns}
                rows={local.rows}
                total={local.total}
                loading={isLoading}
                onRowClick={inv => toggle(inv.id)}
                rowClassName={() => 'group'}
                expandedRow={inv => (open.has(inv.id) ? <InvoiceDetails invoice={inv} /> : null)}
                emptyText={invoices.length ? 'No purchases match these filters.' : 'No purchase records found.'}
            />

            {openInvoice && (
                <PurchaseInvoiceEditor
                    key={openInvoice.id}
                    invoice={openInvoice}
                    onClose={closeInvoice}
                />
            )}
        </div>
    )
}

// ── Consumption History Tab ────────────────────────────────────────────────────
// MAIN-173: sorted, filtered and paged by the database (get_consumption_list), opening on
// the current month like Tickets, Issues and Job Cards. Dates are Indian days.
const JC_STATUS_BADGE = {
    Completed: 'bg-green-100 text-green-700',
    Open: 'bg-blue-100 text-blue-700',
    'In Progress': 'bg-yellow-100 text-yellow-700',
}
const SOURCE_LABELS = { job_card: 'Job card usage', audit: 'Stock audit' }
const CONSUMPTION_RPC = 'get_consumption_list'
const CONSUMPTION_KEY = 'consumption_list'

const CONSUMPTION_COLUMNS = [
    {
        key: 'created_at', label: 'Date Used', sortKey: 'created_at', filter: 'date', filterKey: 'used_on',
        formatValue: v => formatDate(v),
        render: r => <span className="text-gray-500 text-xs">{r.created_at ? formatDateTime(r.created_at) : '—'}</span>,
    },
    // The part's code (MAIN-196); the search box finds it too ("PRT-57").
    {
        key: 'part_code', label: 'Code', sortKey: 'part_code', filter: 'values', formatValue: formatPartCode,
        render: r => <PartCode code={r.part_code} />,
    },
    {
        key: 'part_name', label: 'Part', sortKey: 'part_name', filter: 'values',
        render: r => <span className="font-medium text-gray-900">{r.part_name}</span>,
    },
    {
        key: 'part_number', label: 'Part No.', sortKey: 'part_number',
        render: r => <span className="text-gray-400 font-mono text-xs">{r.part_number || '—'}</span>,
    },
    {
        key: 'quantity_used', label: 'Qty Used', sortKey: 'quantity_used', filter: 'number', align: 'right',
        render: r => (
            <span className={Number(r.quantity_used) < 0 ? 'text-green-700' : 'text-gray-700'}>
                {Number(r.quantity_used)} <span className="text-gray-400 text-xs">{r.unit}</span>
            </span>
        ),
    },
    {
        key: 'source', label: 'Source', sortKey: 'source', filter: 'values',
        formatValue: v => SOURCE_LABELS[v] || v,
        render: r => <span className="text-gray-600">{SOURCE_LABELS[r.source] || r.source}</span>,
    },
    {
        key: 'reference', label: 'Reference', sortKey: 'job_card_number',
        render: r => (r.source === 'audit' ? (
            <Link
                to={`/inventory?tab=audit&audit=${r.audit_id}`}
                className="font-mono text-xs text-purple-700 hover:text-purple-900 hover:underline"
                title="Open this stock audit"
            >
                AUD-{r.audit_number}
            </Link>
        ) : r.job_card_number ? (
            <Link to={`/job-cards/${r.job_card_number}`} className="font-mono text-xs text-blue-600 hover:text-blue-800 hover:underline">
                JC-{r.job_card_number}
            </Link>
        ) : '—'),
    },
    {
        key: 'vehicle_number', label: 'Vehicle', sortKey: 'vehicle_number', filter: 'values',
        render: r => (r.vehicle_number ? (
            <Link
                to={`/vehicles/${encodeURIComponent(r.vehicle_number)}`}
                className="text-blue-600 hover:text-blue-800 hover:underline text-sm"
            >
                {r.vehicle_number}
            </Link>
        ) : '—'),
    },
    {
        key: 'workshop', label: 'Workshop', sortKey: 'workshop', filter: 'values',
        render: r => <span className="text-gray-700">{r.workshop || '—'}</span>,
    },
    {
        key: 'mechanic', label: 'Mechanic', sortKey: 'mechanic', filter: 'values',
        render: r => (r.mechanic_employee_id ? (
            <Link to={mechanicPath(r.mechanic_employee_id)} className="text-blue-600 hover:text-blue-800 hover:underline text-sm">
                {r.mechanic}
            </Link>
        ) : <span className="text-gray-700">{r.mechanic || '—'}</span>),
    },
    {
        // A job card's status, or the reason a stock audit gave.
        key: 'status', label: 'Status', sortKey: 'status', filter: 'values',
        formatValue: v => AUDIT_REASON_LABELS[v] ?? v,
        render: r => (r.source === 'audit' ? (
            <span
                className="px-2 py-0.5 text-xs rounded-full bg-purple-50 text-purple-700 whitespace-nowrap"
                title={r.audit_reason_notes || undefined}
            >
                {AUDIT_REASON_LABELS[r.status] ?? r.status ?? 'Adjustment'}
            </span>
        ) : r.status ? (
            <span className={`px-2 py-0.5 text-xs rounded-full ${JC_STATUS_BADGE[r.status] || 'bg-gray-100 text-gray-600'}`}>
                {r.status}
            </span>
        ) : '—'),
    },
]

function ConsumptionHistory() {
    const toast = useToast()
    const defaults = useMemo(() => ({
        sort: 'created_at',
        dir: 'desc',
        from: format(startOfMonth(new Date()), 'yyyy-MM-dd'),
        to: format(endOfMonth(new Date()), 'yyyy-MM-dd'),
    }), [])
    const list = { ...useListState(defaults), rpc: CONSUMPTION_RPC, keyBase: CONSUMPTION_KEY }
    const { data, isLoading, isPlaceholderData, error } = useServerList(CONSUMPTION_RPC, CONSUMPTION_KEY, list.state)
    const rows = data?.rows ?? EMPTY_ROWS
    const total = data?.total ?? 0
    const [exporting, setExporting] = useState(false)

    // Every row the view matches, not only the page on screen.
    async function handleExport() {
        setExporting(true)
        try {
            const all = await fetchAllListRows(CONSUMPTION_RPC, list.state)
            const exportRows = all.map(row => ({
                'Date Used': row.created_at ? formatDateTime(row.created_at) : '',
                'Source': SOURCE_LABELS[row.source] ?? row.source,
                'Part Code': formatPartCode(row.part_code) ?? '',
                'Part Name': row.part_name ?? '',
                'Part Number': row.part_number ?? '',
                'Unit': row.unit ?? '',
                'Qty Used': Number(row.quantity_used),
                'Job Card #': row.job_card_number ? `JC-${row.job_card_number}` : '',
                'Audit #': row.audit_number ? `AUD-${row.audit_number}` : '',
                'Vehicle': row.vehicle_number ?? '',
                'Workshop': row.workshop ?? '',
                'Mechanic': row.mechanic ?? '',
                'JC Status': row.source === 'job_card' ? (row.status ?? '') : '',
                'Audit Reason': row.source === 'audit' ? (AUDIT_REASON_LABELS[row.status] ?? row.status ?? '') : '',
            }))
            const ws = XLSX.utils.json_to_sheet(exportRows)
            const wb = XLSX.utils.book_new()
            XLSX.utils.book_append_sheet(wb, ws, 'Consumption History')
            XLSX.writeFile(wb, `consumption_history_${list.state.from || 'all'}_to_${list.state.to || 'all'}.xlsx`)
        } catch (err) {
            toast.error('Export failed: ' + err.message)
        } finally {
            setExporting(false)
        }
    }

    return (
        <div className="space-y-4">
            <div className="flex flex-wrap gap-2 items-center">
                <DateRangeFilter dateRange={{ start: list.state.from, end: list.state.to }} onDateRangeChange={list.setDateRange} />
                <ListSearch list={list} placeholder="Search part, PRT code, vehicle, mechanic, JC or AUD number…" />
                <button
                    onClick={handleExport}
                    disabled={exporting || total === 0}
                    className="sm:ml-auto flex items-center gap-2 px-3.5 min-h-[44px] text-sm text-gray-700 border border-gray-300 rounded-lg bg-white hover:bg-gray-50 disabled:opacity-40"
                >
                    <ArrowDownTrayIcon className="w-4 h-4" />
                    {exporting ? 'Exporting…' : 'Export to Excel'}
                </button>
            </div>
            <ActiveFilters list={list} columns={CONSUMPTION_COLUMNS} defaults={defaults} />
            {error ? (
                <div className="bg-white rounded-xl border border-red-200 p-6 text-sm text-red-700">
                    Could not load consumption history: {error.message}
                </div>
            ) : (
                <DataTable
                    list={list}
                    columns={CONSUMPTION_COLUMNS}
                    rows={rows}
                    total={total}
                    loading={isLoading}
                    stale={isPlaceholderData}
                    emptyText="No consumption records match these filters."
                />
            )}
        </div>
    )
}

// ── Main Page ─────────────────────────────────────────────────────────────────
export default function Inventory() {
    const { userProfile } = useAuth()

    // The tab lives in the URL so Consumption History can link straight to a specific
    // audit, and so the back button steps between tabs rather than off the page.
    const [searchParams, setSearchParams] = useSearchParams()
    const tab = searchParams.get('tab') || 'parts'
    const setTab = key => setSearchParams(key === 'parts' ? {} : { tab: key })

    const [showPurchaseModal, setShowPurchaseModal] = useState(false)

    // The audit belongs to finance. maintenance_exec can see what an audit did to stock —
    // its write-offs show up in Consumption History — but takes no part in running one.
    const canAudit = ['finance', 'super_admin'].includes(userProfile?.role)
    // Purchases go to finance for review, so finance does not record them (MAIN-129).
    const canPurchase = userProfile?.role !== 'finance'

    return (
        <div className="min-h-screen bg-gray-50">
            <Navigation breadcrumbs={[{ label: 'Inventory' }]} />

            <div className="max-w-7xl mx-auto px-4 sm:px-6 py-8">
                {/* Header row */}
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-6">
                    <h1 className="text-2xl font-bold text-gray-900">Inventory</h1>
                    {canPurchase && (
                    <div className="flex gap-3">
                        <button
                            onClick={() => setShowPurchaseModal(true)}
                            className="flex items-center gap-2 px-4 py-2 text-sm bg-blue-600 text-white rounded-lg hover:bg-blue-700 shadow-sm"
                        >
                            <PlusIcon className="w-4 h-4" />
                            Record Purchase
                        </button>
                    </div>
                    )}
                </div>

                {/* Tabs */}
                <div className="flex gap-1 bg-white border rounded-lg p-1 mb-6 w-fit shadow-sm">
                    {[
                        { key: 'parts', label: 'Parts Catalog' },
                        { key: 'history', label: 'Purchase History' },
                        { key: 'consumption', label: 'Consumption History' },
                        { key: 'audit', label: 'Stock Audit' },
                    ].map(t => (
                        <button
                            key={t.key}
                            onClick={() => setTab(t.key)}
                            className={`px-4 py-1.5 text-sm rounded-md transition-colors ${
                                tab === t.key
                                    ? 'bg-blue-600 text-white font-medium'
                                    : 'text-gray-600 hover:text-gray-900'
                            }`}
                        >
                            {t.label}
                        </button>
                    ))}
                </div>

                {tab === 'parts' && <PartsTab />}
                {tab === 'history' && <PurchaseHistory />}
                {tab === 'consumption' && <ConsumptionHistory />}
                {tab === 'audit' && <StockAuditTab canAudit={canAudit} />}
            </div>

            {showPurchaseModal && (
                <PurchaseModal onClose={() => setShowPurchaseModal(false)} />
            )}
        </div>
    )
}

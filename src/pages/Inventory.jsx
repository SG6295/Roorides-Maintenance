import { useState } from 'react'
import { formatDate, formatDateTime } from '../utils/datetime'
import { formatPurchaseNumber, parsePurchaseNumber } from '../utils/purchaseInvoice'
import { mechanicPath } from '../utils/employeeId'
import { Link, useSearchParams } from 'react-router-dom'
import * as XLSX from 'xlsx'
import Navigation from '../components/shared/Navigation'
import FilterSelect from '../components/shared/FilterSelect'
import { TicketListSkeleton } from '../components/shared/LoadingSkeleton'
import PurchaseModal from '../components/inventory/PurchaseModal'
import EditPartModal from '../components/inventory/EditPartModal'
import ScrapDefaultCell from '../components/inventory/ScrapDefaultCell'
import PurchaseInvoiceEditor from '../components/inventory/PurchaseInvoiceEditor'
import MoveStockModal from '../components/inventory/MoveStockModal'
import StockAuditTab from '../components/inventory/audit/StockAuditTab'
import {
    useParts,
    usePurchaseInvoices,
    usePurchaseInvoiceByNumber,
    usePurchaseInvoiceItems,
    usePartConsumption,
    usePartStock,
    useLocationStockSummary,
} from '../hooks/useInventory'
import { useDebouncedValue } from '../hooks/useDebouncedValue'
import { useWorkshopLocations } from '../hooks/useWorkshopLocations'
import { AUDIT_REASON_LABELS } from '../hooks/useStockAudits'
import { useAuth } from '../hooks/useAuth'
import { supabase } from '../lib/supabase'
import {
    MagnifyingGlassIcon,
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
import { usePagedRows } from '../hooks/usePagedRows'
import { Pagination } from '../components/shared/table/DataTable'
import { STOCK_COMPANIES } from '../constants/vehicleCompanies'

// Sentinel for the all-workshops roll-up card, which is not a real location id.
const ALL_LOCATIONS = '__all__'

// ── Parts Tab ─────────────────────────────────────────────────────────────────

// Each company's share of a stock figure (MAIN-157): stock belongs to whoever paid for it.
function CompanyStockHeaders() {
    return STOCK_COMPANIES.map(c => (
        <th key={c.value} className="px-4 py-3 text-right whitespace-nowrap" title={c.label}>{c.short}</th>
    ))
}

function CompanyStockCells({ byCompany }) {
    return STOCK_COMPANIES.map(c => {
        const qty = byCompany?.[c.value] ?? 0
        return (
            <td key={c.value} className={`px-4 py-3 text-right ${qty > 0 ? 'text-gray-900' : 'text-gray-300'}`}>
                {qty > 0 ? qty : '—'}
            </td>
        )
    })
}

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

/**
 * Level 2: one workshop's stock, with the checkbox selection that drives a move.
 */
function LocationPartsTable({ location, locations, canMove }) {
    const [filters, setFilters] = useState({ search: '', stockStatus: '' })
    const search = useDebouncedValue(filters.search)
    const { data: parts = [], isLoading } = usePartStock(location.id, { ...filters, search })
    const [editingPart, setEditingPart] = useState(null)
    const paged = usePagedRows(parts, { resetKey: filters })   // MAIN-183
    const [selectedIds, setSelectedIds] = useState(new Set())
    const [showMoveModal, setShowMoveModal] = useState(false)

    // Only parts actually held here can be moved.
    const movableParts = parts.filter(p => p.quantity_here > 0)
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

    return (
        <div className="space-y-4">
            {/* Filters */}
            <div className="bg-white p-4 rounded-lg shadow-sm">
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                    <div className="relative sm:col-span-2">
                        <input
                            type="text"
                            placeholder="Search by part name or part number…"
                            className="w-full pl-10 pr-4 py-2 border rounded-lg text-sm focus:ring-2 focus:ring-blue-500"
                            value={filters.search}
                            onChange={e => setFilters(p => ({ ...p, search: e.target.value }))}
                        />
                        <MagnifyingGlassIcon className="w-4 h-4 text-gray-400 absolute left-3 top-2.5" />
                    </div>
                    <FilterSelect
                        value={filters.stockStatus}
                        onChange={v => setFilters(p => ({ ...p, stockStatus: v }))}
                        placeholder="All Stock Levels"
                        options={[
                            { value: 'low', label: 'Low / Out (≤ 5)' },
                            { value: 'out', label: 'Out of Stock (0)' },
                        ]}
                    />
                </div>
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

            {isLoading ? (
                <TicketListSkeleton />
            ) : parts.length === 0 ? (
                <div className="bg-white rounded-lg shadow-sm p-12 text-center text-gray-400 text-sm">
                    No parts found. Record a purchase to add inventory.
                </div>
            ) : (
                <div className="bg-white rounded-lg shadow-sm overflow-hidden">
                    <table className="min-w-full divide-y divide-gray-100 text-sm">
                        <thead className="bg-gray-50 text-xs font-medium text-gray-500 uppercase tracking-wide">
                            <tr>
                                {canMove && (
                                    <th className="px-4 py-3 w-10">
                                        <input
                                            type="checkbox"
                                            checked={allMovableSelected}
                                            onChange={toggleAll}
                                            disabled={movableParts.length === 0}
                                            className="rounded border-gray-300 text-blue-600 focus:ring-blue-500"
                                            title="Select all parts held here"
                                        />
                                    </th>
                                )}
                                <th className="px-4 py-3 text-left">Part Name</th>
                                <th className="px-4 py-3 text-left">Part Number</th>
                                <th className="px-4 py-3 text-left">Unit</th>
                                <CompanyStockHeaders />
                                <th className="px-4 py-3 text-right">At {location.name}</th>
                                <th className="px-4 py-3 text-right">All Locations</th>
                                <th className="px-4 py-3 text-left">Exclude from scrap by default</th>
                                <th className="px-4 py-3 w-10"></th>
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-gray-50">
                            {paged.rows.map(part => (
                                <tr key={part.id} className="hover:bg-gray-50 group">
                                    {canMove && (
                                        <td className="px-4 py-3">
                                            <input
                                                type="checkbox"
                                                checked={selectedIds.has(part.id)}
                                                onChange={() => toggleOne(part.id)}
                                                disabled={part.quantity_here <= 0}
                                                className="rounded border-gray-300 text-blue-600 focus:ring-blue-500 disabled:opacity-30"
                                                title={part.quantity_here <= 0 ? 'None held at this workshop' : undefined}
                                            />
                                        </td>
                                    )}
                                    <td className="px-4 py-3 font-medium text-gray-900">{part.name}</td>
                                    <td className="px-4 py-3 text-gray-500 font-mono text-xs">{part.part_number || '—'}</td>
                                    <td className="px-4 py-3 text-gray-500">{part.unit}</td>
                                    <CompanyStockCells byCompany={part.by_company} />
                                    <td className="px-4 py-3 text-right">{stockBadge(part.quantity_here)}</td>
                                    <td className="px-4 py-3 text-right text-gray-400">{part.quantity_total}</td>
                                    <td className="px-4 py-3"><ScrapDefaultCell part={part} /></td>
                                    <td className="px-4 py-3 text-center">
                                        <button
                                            onClick={() => setEditingPart(part)}
                                            className="opacity-0 group-hover:opacity-100 text-gray-400 hover:text-blue-600 transition-opacity"
                                            title="Edit part"
                                        >
                                            <PencilSquareIcon className="w-4 h-4" />
                                        </button>
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                    <Pagination {...paged.pagination} />
                </div>
            )}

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
    const [filters, setFilters] = useState({ search: '', stockStatus: '' })
    const search = useDebouncedValue(filters.search)
    const { data: parts = [], isLoading } = useParts({ ...filters, search })
    const [editingPart, setEditingPart] = useState(null)
    const paged = usePagedRows(parts, { resetKey: filters })   // MAIN-183

    return (
        <div className="space-y-4">
            {/* Filters */}
            <div className="bg-white p-4 rounded-lg shadow-sm">
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                    <div className="relative sm:col-span-2">
                        <input
                            type="text"
                            placeholder="Search by part name or part number…"
                            className="w-full pl-10 pr-4 py-2 border rounded-lg text-sm focus:ring-2 focus:ring-blue-500"
                            value={filters.search}
                            onChange={e => setFilters(p => ({ ...p, search: e.target.value }))}
                        />
                        <MagnifyingGlassIcon className="w-4 h-4 text-gray-400 absolute left-3 top-2.5" />
                    </div>
                    <FilterSelect
                        value={filters.stockStatus}
                        onChange={v => setFilters(p => ({ ...p, stockStatus: v }))}
                        placeholder="All Stock Levels"
                        options={[
                            { value: 'low', label: 'Low / Out (≤ 5)' },
                            { value: 'out', label: 'Out of Stock (0)' },
                        ]}
                    />
                </div>
            </div>

            {isLoading ? (
                <TicketListSkeleton />
            ) : parts.length === 0 ? (
                <div className="bg-white rounded-lg shadow-sm p-12 text-center text-gray-400 text-sm">
                    No parts found. Record a purchase to add inventory.
                </div>
            ) : (
                <div className="bg-white rounded-lg shadow-sm overflow-hidden">
                    <table className="min-w-full divide-y divide-gray-100 text-sm">
                        <thead className="bg-gray-50 text-xs font-medium text-gray-500 uppercase tracking-wide">
                            <tr>
                                <th className="px-4 py-3 text-left">Part Name</th>
                                <th className="px-4 py-3 text-left">Part Number</th>
                                <th className="px-4 py-3 text-left">Unit</th>
                                <CompanyStockHeaders />
                                <th className="px-4 py-3 text-right">In Stock</th>
                                <th className="px-4 py-3 text-left">Exclude from scrap by default</th>
                                <th className="px-4 py-3 w-10"></th>
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-gray-50">
                            {paged.rows.map(part => (
                                <tr key={part.id} className="hover:bg-gray-50 group">
                                    <td className="px-4 py-3 font-medium text-gray-900">{part.name}</td>
                                    <td className="px-4 py-3 text-gray-500 font-mono text-xs">{part.part_number || '—'}</td>
                                    <td className="px-4 py-3 text-gray-500">{part.unit}</td>
                                    <CompanyStockCells byCompany={part.by_company} />
                                    <td className="px-4 py-3 text-right">{stockBadge(part.quantity_in_stock)}</td>
                                    <td className="px-4 py-3"><ScrapDefaultCell part={part} /></td>
                                    <td className="px-4 py-3 text-center">
                                        <button
                                            onClick={() => setEditingPart(part)}
                                            className="opacity-0 group-hover:opacity-100 text-gray-400 hover:text-blue-600 transition-opacity"
                                            title="Edit part"
                                        >
                                            <PencilSquareIcon className="w-4 h-4" />
                                        </button>
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                    <Pagination {...paged.pagination} />
                </div>
            )}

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
    // Another workshop starts at page 1 (MAIN-183); the table remounts, so it can't tell.
    const setSelectedId = id => {
        setSelectedIdState(id)
        setSearchParams(prev => {
            const next = new URLSearchParams(prev)
            next.delete('page')
            return next
        }, { replace: true })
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

// ── Invoice row (expandable) ───────────────────────────────────────────────────
function InvoiceRow({ invoice, onEdit }) {
    const [expanded, setExpanded] = useState(false)
    const { data: items, isLoading } = usePurchaseInvoiceItems(expanded ? invoice.id : null)

    const invoiceTotal = typeof invoice.total_amount === 'number'
        ? invoice.total_amount.toFixed(2)
        : '—'

    return (
        <>
            <tr
                className="hover:bg-gray-50 cursor-pointer group"
                onClick={() => setExpanded(p => !p)}
            >
                <td className="px-4 py-3 font-medium text-gray-900 whitespace-nowrap">{formatPurchaseNumber(invoice.purchase_number)}</td>
                <td className="px-4 py-3 font-mono text-xs text-gray-700">{invoice.invoice_number}</td>
                <td className="px-4 py-3 text-gray-700">
                    {invoice.invoice_date
                        ? formatDate(invoice.invoice_date)
                        : '—'}
                </td>
                <td className="px-4 py-3 text-gray-700">{invoice.supplier_name}</td>
                <td className="px-4 py-3 text-gray-700">{invoice.location?.name || '—'}</td>
                <td className="px-4 py-3 text-right text-gray-900 font-medium">{invoiceTotal}</td>
                <td className="px-4 py-3 text-center text-gray-500">{invoice.item_count}</td>
                <td className="px-4 py-3 text-gray-400 text-xs">
                    {invoice.created_by_user?.name || '—'}
                </td>
                <td className="px-4 py-3 text-center">
                    <div className="flex items-center justify-center gap-2">
                        <button
                            onClick={e => { e.stopPropagation(); onEdit(invoice) }}
                            className="opacity-0 group-hover:opacity-100 text-gray-400 hover:text-blue-600 transition-opacity"
                            title="Edit invoice"
                        >
                            <PencilSquareIcon className="w-4 h-4" />
                        </button>
                        <span className="text-gray-400">
                            {expanded
                                ? <ChevronUpIcon className="w-4 h-4" />
                                : <ChevronDownIcon className="w-4 h-4" />}
                        </span>
                    </div>
                </td>
            </tr>
            {expanded && (
                <tr>
                    <td colSpan={9} className="bg-gray-50 px-6 py-3">
                        {isLoading ? (
                            <p className="text-xs text-gray-400">Loading…</p>
                        ) : (
                            <table className="w-full text-xs">
                                <thead>
                                    <tr className="text-gray-500">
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
                            <p className="text-xs text-gray-500 mt-2 italic">Note: {invoice.notes}</p>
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
                    </td>
                </tr>
            )}
        </>
    )
}

// ── Purchase History Tab ───────────────────────────────────────────────────────
function PurchaseHistory() {
    const toast = useToast()
    const [filters, setFilters] = useState({ search: '', dateFrom: '', dateTo: '' })
    const search = useDebouncedValue(filters.search)
    const { data: invoices = [], isLoading } = usePurchaseInvoices({ ...filters, search })
    const paged = usePagedRows(invoices, { resetKey: filters })   // MAIN-183
    const [editingInvoice, setEditingInvoice] = useState(null)
    const [exporting, setExporting] = useState(false)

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

    async function handleExport() {
        if (invoices.length === 0) return
        setExporting(true)
        try {
            const invoiceIds = invoices.map(inv => inv.id)
            const { data: items, error } = await supabase
                .from('purchase_invoice_items')
                .select('invoice_id, quantity, unit_price, gst_rate, discount_amount, line_total, part:parts(name, part_number, unit)')
                .in('invoice_id', invoiceIds)
            if (error) throw error

            const invoiceMap = Object.fromEntries(invoices.map(inv => [inv.id, inv]))
            const exportRows = (items || []).map(item => {
                const subtotal = Number(item.quantity) * Number(item.unit_price)
                const discount = Number(item.discount_amount) || 0
                const taxable = subtotal - discount
                const gstAmount = taxable * (Number(item.gst_rate) / 100)
                const inv = invoiceMap[item.invoice_id]
                return {
                    'PI No.': inv ? formatPurchaseNumber(inv.purchase_number) : '',
                    'Invoice #': inv?.invoice_number ?? '',
                    'Date': inv?.invoice_date ? formatDate(inv.invoice_date) : '',
                    'Supplier': inv?.supplier_name ?? '',
                    'Workshop': inv?.location?.name ?? '',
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
                    'Notes': inv?.notes ?? '',
                    'Recorded By': inv?.created_by_user?.name ?? '',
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
            <div className="bg-white p-4 rounded-lg shadow-sm">
                <div className="grid grid-cols-1 sm:grid-cols-4 gap-4">
                    <div className="relative sm:col-span-2">
                        <input
                            type="text"
                            placeholder="Search PI no., invoice # or supplier…"
                            className="w-full pl-10 pr-4 py-2 border rounded-lg text-sm focus:ring-2 focus:ring-blue-500"
                            value={filters.search}
                            onChange={e => setFilters(p => ({ ...p, search: e.target.value }))}
                        />
                        <MagnifyingGlassIcon className="w-4 h-4 text-gray-400 absolute left-3 top-2.5" />
                    </div>
                    <input
                        type="date"
                        className="border rounded-lg px-3 py-2 text-sm focus:ring-2 focus:ring-blue-500"
                        value={filters.dateFrom}
                        onChange={e => setFilters(p => ({ ...p, dateFrom: e.target.value }))}
                    />
                    <input
                        type="date"
                        className="border rounded-lg px-3 py-2 text-sm focus:ring-2 focus:ring-blue-500"
                        value={filters.dateTo}
                        onChange={e => setFilters(p => ({ ...p, dateTo: e.target.value }))}
                    />
                </div>
                <div className="flex justify-end mt-3">
                    <button
                        onClick={handleExport}
                        disabled={exporting || invoices.length === 0}
                        className="flex items-center gap-2 px-3 py-1.5 text-sm border rounded-lg bg-white text-gray-700 hover:bg-gray-50 disabled:opacity-40 shadow-sm"
                    >
                        <ArrowDownTrayIcon className="w-4 h-4" />
                        {exporting ? 'Exporting…' : 'Export to Excel'}
                    </button>
                </div>
            </div>

            {isLoading ? (
                <TicketListSkeleton />
            ) : invoices.length === 0 ? (
                <div className="bg-white rounded-lg shadow-sm p-12 text-center text-gray-400 text-sm">
                    No purchase records found.
                </div>
            ) : (
                <div className="bg-white rounded-lg shadow-sm overflow-hidden">
                    <table className="min-w-full divide-y divide-gray-100 text-sm">
                        <thead className="bg-gray-50 text-xs font-medium text-gray-500 uppercase tracking-wide">
                            <tr>
                                <th className="px-4 py-3 text-left">PI No.</th>
                                <th className="px-4 py-3 text-left">Invoice #</th>
                                <th className="px-4 py-3 text-left">Date</th>
                                <th className="px-4 py-3 text-left">Supplier</th>
                                <th className="px-4 py-3 text-left">Workshop</th>
                                <th className="px-4 py-3 text-right">Total</th>
                                <th className="px-4 py-3 text-center">Items</th>
                                <th className="px-4 py-3 text-left">Recorded by</th>
                                <th className="px-4 py-3 w-16"></th>
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-gray-50">
                            {paged.rows.map(inv => (
                                <InvoiceRow key={inv.id} invoice={inv} onEdit={setEditingInvoice} />
                            ))}
                        </tbody>
                    </table>
                    <Pagination {...paged.pagination} />
                </div>
            )}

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
const JC_STATUS_BADGE = {
    Completed: 'bg-green-100 text-green-700',
    Open: 'bg-blue-100 text-blue-700',
    'In Progress': 'bg-yellow-100 text-yellow-700',
}

function ConsumptionHistory() {
    const [filters, setFilters] = useState({ search: '', dateFrom: '', dateTo: '', source: '' })
    const search = useDebouncedValue(filters.search)
    const { data: rows = [], isLoading } = usePartConsumption({ ...filters, search })
    const paged = usePagedRows(rows, { resetKey: filters })   // MAIN-183

    function handleExport() {
        if (rows.length === 0) return
        const exportRows = rows.map(row => ({
            'Date Used': row.added_at ? formatDateTime(row.added_at) : '',
            'Source': row.source === 'audit' ? 'Stock audit' : 'Job card',
            'Part Name': row.part_name ?? '',
            'Part Number': row.part_number ?? '',
            'Unit': row.unit ?? '',
            'Qty Used': row.quantity_used,
            'Job Card #': row.job_card_number ? `JC-${row.job_card_number}` : '',
            'Audit #': row.audit_number ? `AUD-${row.audit_number}` : '',
            'Vehicle': row.vehicle_number ?? '',
            'Workshop': row.location_name ?? '',
            'Mechanic': row.mechanic_name ?? '',
            'JC Status': row.job_card_status ?? '',
            'Audit Reason': row.audit_reason ? AUDIT_REASON_LABELS[row.audit_reason] ?? row.audit_reason : '',
        }))
        const ws = XLSX.utils.json_to_sheet(exportRows)
        const wb = XLSX.utils.book_new()
        XLSX.utils.book_append_sheet(wb, ws, 'Consumption History')
        const dateSuffix = new Date().toISOString().slice(0, 10)
        XLSX.writeFile(wb, `consumption_history_${dateSuffix}.xlsx`)
    }

    return (
        <div className="space-y-4">
            <div className="bg-white p-4 rounded-lg shadow-sm">
                <div className="grid grid-cols-1 sm:grid-cols-5 gap-4">
                    <div className="relative sm:col-span-2">
                        <input
                            type="text"
                            placeholder="Search part, vehicle or mechanic…"
                            className="w-full pl-10 pr-4 py-2 border rounded-lg text-sm focus:ring-2 focus:ring-blue-500"
                            value={filters.search}
                            onChange={e => setFilters(p => ({ ...p, search: e.target.value }))}
                        />
                        <MagnifyingGlassIcon className="w-4 h-4 text-gray-400 absolute left-3 top-2.5" />
                    </div>
                    <FilterSelect
                        value={filters.source}
                        onChange={v => setFilters(p => ({ ...p, source: v }))}
                        placeholder="All sources"
                        options={[
                            { value: 'job_card', label: 'Job card usage' },
                            { value: 'audit', label: 'Stock audit' },
                        ]}
                    />
                    <input
                        type="date"
                        className="border rounded-lg px-3 py-2 text-sm focus:ring-2 focus:ring-blue-500"
                        value={filters.dateFrom}
                        onChange={e => setFilters(p => ({ ...p, dateFrom: e.target.value }))}
                    />
                    <input
                        type="date"
                        className="border rounded-lg px-3 py-2 text-sm focus:ring-2 focus:ring-blue-500"
                        value={filters.dateTo}
                        onChange={e => setFilters(p => ({ ...p, dateTo: e.target.value }))}
                    />
                </div>
                <div className="flex justify-end mt-3">
                    <button
                        onClick={handleExport}
                        disabled={rows.length === 0}
                        className="flex items-center gap-2 px-3 py-1.5 text-sm border rounded-lg bg-white text-gray-700 hover:bg-gray-50 disabled:opacity-40 shadow-sm"
                    >
                        <ArrowDownTrayIcon className="w-4 h-4" />
                        Export to Excel
                    </button>
                </div>
            </div>

            {isLoading ? (
                <TicketListSkeleton />
            ) : rows.length === 0 ? (
                <div className="bg-white rounded-lg shadow-sm p-12 text-center text-gray-400 text-sm">
                    No consumption records found.
                </div>
            ) : (
                <div className="bg-white rounded-lg shadow-sm overflow-hidden">
                    <table className="min-w-full divide-y divide-gray-100 text-sm">
                        <thead className="bg-gray-50 text-xs font-medium text-gray-500 uppercase tracking-wide">
                            <tr>
                                <th className="px-4 py-3 text-left">Date Used</th>
                                <th className="px-4 py-3 text-left">Part</th>
                                <th className="px-4 py-3 text-left">Part No.</th>
                                <th className="px-4 py-3 text-right">Qty Used</th>
                                <th className="px-4 py-3 text-left">Reference</th>
                                <th className="px-4 py-3 text-left">Vehicle</th>
                                <th className="px-4 py-3 text-left">Workshop</th>
                                <th className="px-4 py-3 text-left">Mechanic</th>
                                <th className="px-4 py-3 text-left">Status</th>
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-gray-50">
                            {paged.rows.map(row => (
                                <tr key={row.id} className="hover:bg-gray-50">
                                    <td className="px-4 py-3 text-gray-500 text-xs whitespace-nowrap">
                                        {row.added_at
                                            ? formatDateTime(row.added_at)
                                            : '—'}
                                    </td>
                                    <td className="px-4 py-3 font-medium text-gray-900">{row.part_name}</td>
                                    <td className="px-4 py-3 text-gray-400 font-mono text-xs">{row.part_number || '—'}</td>
                                    <td className={`px-4 py-3 text-right ${row.quantity_used < 0 ? 'text-green-700' : 'text-gray-700'}`}>
                                        {row.quantity_used} <span className="text-gray-400 text-xs">{row.unit}</span>
                                    </td>
                                    <td className="px-4 py-3 font-mono text-xs">
                                        {row.source === 'audit' ? (
                                            <Link
                                                to={`/inventory?tab=audit&audit=${row.audit_id}`}
                                                className="text-purple-700 hover:text-purple-900 hover:underline"
                                                title="Open this stock audit"
                                            >
                                                AUD-{row.audit_number}
                                            </Link>
                                        ) : row.job_card_number ? (
                                            <Link
                                                to={`/job-cards/${row.job_card_number}`}
                                                className="text-blue-600 hover:text-blue-800 hover:underline"
                                            >
                                                JC-{row.job_card_number}
                                            </Link>
                                        ) : '—'}
                                    </td>
                                    <td className="px-4 py-3">
                                        {row.vehicle_number ? (
                                            <Link
                                                to={`/vehicles/${encodeURIComponent(row.vehicle_number)}`}
                                                className="text-blue-600 hover:text-blue-800 hover:underline text-sm"
                                            >
                                                {row.vehicle_number}
                                            </Link>
                                        ) : '—'}
                                    </td>
                                    <td className="px-4 py-3 text-gray-700">{row.location_name || '—'}</td>
                                    <td className="px-4 py-3">
                                        {row.mechanic_employee_id ? (
                                            <Link
                                                to={mechanicPath(row.mechanic_employee_id)}
                                                className="text-blue-600 hover:text-blue-800 hover:underline text-sm"
                                            >
                                                {row.mechanic_name}
                                            </Link>
                                        ) : (row.mechanic_name || '—')}
                                    </td>
                                    <td className="px-4 py-3">
                                        {row.source === 'audit' ? (
                                            <span
                                                className="px-2 py-0.5 text-xs rounded-full bg-purple-50 text-purple-700 whitespace-nowrap"
                                                title={row.audit_reason_notes || undefined}
                                            >
                                                {AUDIT_REASON_LABELS[row.audit_reason] ?? row.audit_reason ?? 'Adjustment'}
                                            </span>
                                        ) : row.job_card_status ? (
                                            <span className={`px-2 py-0.5 text-xs rounded-full ${JC_STATUS_BADGE[row.job_card_status] || 'bg-gray-100 text-gray-600'}`}>
                                                {row.job_card_status}
                                            </span>
                                        ) : '—'}
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                    <Pagination {...paged.pagination} />
                </div>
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

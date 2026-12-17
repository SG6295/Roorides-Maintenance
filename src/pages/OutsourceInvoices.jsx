import { useMemo, useState } from 'react'
import { Link, Navigate, useLocation, useSearchParams } from 'react-router-dom'
import * as XLSX from 'xlsx'
import { todayLocal } from '../utils/datetime'
import { useAuth } from '../hooks/useAuth'
import { useToast } from '../hooks/useFeedback'
import { useListState, useServerList, fetchAllListRows } from '../hooks/useServerList'
import Navigation from '../components/shared/Navigation'
import DataTable, { ActiveFilters, ColumnsButton, ListSearch } from '../components/shared/table/DataTable'
import HistoryDrawer from '../components/outsource-invoices/HistoryDrawer'
import ResubmitInvoiceModal from '../components/outsource-invoices/ResubmitInvoiceModal'
import InvoiceCell from '../components/outsource-invoices/InvoiceCell'
import { COLUMNS, DEFAULT_COLUMN_KEYS } from '../components/outsource-invoices/columns'
import { enrichInvoice } from '../components/outsource-invoices/invoiceRows'
import { FINANCE_ROLES } from '../components/outsource-invoices/format'
import { isRejectedInvoice } from '../constants/outsourceInvoices'
import { batchPath } from '../utils/batchNumber'
import {
    INVOICE_LIST_RPC, INVOICE_LIST_KEY, INVOICE_LIST_DEFAULTS, FINANCE_STATUS_KEY,
    legacyInvoiceParams, tileActive, tileCounts, invoiceExportRows,
} from '../utils/invoiceList'

// The summary tiles, each a shortcut to its Finance Status filter. Resubmitted invoices
// wait for review with New (MAIN-120); Reject lists everything waiting to be fixed.
// Each counts under every filter but Finance status itself (MAIN-172).
const TILES = [
    { label: 'New',             key: 'newCount',      statuses: ['New', 'Resubmitted'],   color: 'text-gray-900' },
    // A purchase saved without its file (MAIN-129).
    { label: 'Invoice pending', key: 'pendingCount',  statuses: ['New (invoice pending)'], color: 'text-orange-600' },
    { label: 'Hold',            key: 'holdCount',     statuses: ['Hold'],                  color: 'text-amber-600' },
    { label: 'Reject',          key: 'rejectCount',   statuses: ['Reject'],                color: 'text-red-600' },
    { label: 'Accepted',        key: 'acceptedCount', statuses: ['Accepted'],              color: 'text-blue-600' },
]

/**
 * Invoices (MAIN-172): sorted, filtered and paged by the database. An address in the
 * format used before (`fs=Hold&co=…&p=2`) is translated once, so old links and Supplier
 * Ledger's bookmarks open the same view.
 */
export default function OutsourceInvoices() {
    const [searchParams] = useSearchParams()
    const translated = legacyInvoiceParams(searchParams)
    if (translated) return <Navigate to={`/invoices?${translated.toString()}`} replace />
    return <InvoiceList />
}

function InvoiceList() {
    const { userProfile } = useAuth()
    const toast = useToast()
    const [openedInvoice, setOpenedInvoice] = useState(null)
    const [resubmitting, setResubmitting] = useState(null)
    const canEdit = FINANCE_ROLES.includes(userProfile?.role)
    const canCreateBatch = ['maintenance_exec', 'super_admin'].includes(userProfile?.role)
    // Only maintenance resubmits a rejected invoice (MAIN-120).
    const canResubmit = canCreateBatch
    // Supervisors see their own sites' invoices (MAIN-141) but have no job card or
    // multi-vehicle invoice page to open.
    const canOpenRecords = userProfile?.role !== 'supervisor'

    const list = { ...useListState(INVOICE_LIST_DEFAULTS), rpc: INVOICE_LIST_RPC, keyBase: INVOICE_LIST_KEY }
    const { data, isLoading, isPlaceholderData, error } = useServerList(INVOICE_LIST_RPC, INVOICE_LIST_KEY, list.state)
    const invoices = useMemo(() => (data?.rows || []).map(enrichInvoice), [data])
    const total = data?.total ?? 0
    const summary = data?.summary ? tileCounts(data.summary) : null

    // Not saved: a reload returns everyone to the default set (MAIN-98).
    const [visibleKeys, setVisibleKeys] = useState(DEFAULT_COLUMN_KEYS)

    // Re-read from the list so the drawer shows fresh values after an inline edit
    // refetches it. Falls back to the row as opened, in case that edit moved it out of
    // the current filters.
    const selectedInvoice = openedInvoice
        ? invoices.find(inv => inv.id === openedInvoice.id) ?? openedInvoice
        : null

    const columns = useMemo(() => [
        ...COLUMNS.filter(c => visibleKeys.includes(c.key)).map(c => ({
            ...c,
            cellClassName: 'whitespace-nowrap align-top',
            render: inv => (
                <InvoiceCell columnKey={c.key} invoice={inv} canEdit={canEdit && !inv.cancelled} canOpen={canOpenRecords} />
            ),
        })),
        {
            key: 'actions',
            label: '',
            cellClassName: 'whitespace-nowrap align-top',
            render: inv => (
                <div className="flex items-center gap-2">
                    {/* MAIN-232: a multi-vehicle invoice is resubmitted on its own page, which shows
                        finance's reason and every detail, opened ready to edit (MAIN-235); the others in the popup. */}
                    {canResubmit && isRejectedInvoice(inv) && !inv.cancelled && (inv.batch_service ? (
                        <Link
                            to={`${batchPath(inv.batch_service.batch_number)}?edit=1`}
                            className="text-xs px-2.5 py-1 text-white bg-blue-600 rounded-lg hover:bg-blue-700 transition-colors"
                        >
                            Resubmit
                        </Link>
                    ) : (
                        <button
                            onClick={() => setResubmitting(inv)}
                            className="text-xs px-2.5 py-1 text-white bg-blue-600 rounded-lg hover:bg-blue-700 transition-colors"
                        >
                            Resubmit
                        </button>
                    ))}
                    <button
                        onClick={() => setOpenedInvoice(inv)}
                        className="text-xs px-2.5 py-1 text-blue-600 border border-blue-200 rounded-lg hover:bg-blue-50 transition-colors"
                    >
                        View history
                    </button>
                </div>
            ),
        },
    ], [visibleKeys, canEdit, canOpenRecords, canResubmit])

    // A tile sets the Finance Status filter to its statuses; clicking it again clears it.
    const fsSpec = list.state.filters[FINANCE_STATUS_KEY]
    const toggleTile = statuses =>
        list.setFilter(FINANCE_STATUS_KEY, tileActive(fsSpec, statuses) ? null : { values: statuses })

    // Local, not UTC: toISOString() would still say yesterday until 05:30 IST, which caps
    // the date pickers a day short.
    const todayStr = todayLocal()
    const { from, to } = list.state

    // Every invoice the view matches, not only the page on screen.
    const [exporting, setExporting] = useState(false)
    const handleExport = async () => {
        setExporting(true)
        try {
            const all = await fetchAllListRows(INVOICE_LIST_RPC, list.state)
            const wb = XLSX.utils.book_new()
            XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(invoiceExportRows(all)), 'Invoices')
            XLSX.writeFile(wb, `invoices_${from || 'all'}_to_${to || 'all'}.xlsx`)
        } catch (err) {
            toast.error('Export failed: ' + err.message)
        } finally {
            setExporting(false)
        }
    }

    return (
        <div className="min-h-screen bg-gray-50">
            <Navigation breadcrumbs={[{ label: 'Invoices' }]} />

            <div className="max-w-7xl mx-auto px-4 sm:px-6 py-6 space-y-5">

                <div className="flex flex-wrap items-center justify-between gap-4">
                    <div>
                        <h1 className="text-2xl font-bold text-gray-900">Invoices</h1>
                        <p className="text-sm text-gray-600 mt-1">
                            {isLoading ? 'Loading…' : `${total.toLocaleString('en-IN')} invoice${total !== 1 ? 's' : ''} found`}
                        </p>
                    </div>
                    <div className="flex items-center gap-2">
                    {/* Accepted invoices are paid from the supplier ledger (MAIN-119). */}
                    {['maintenance_exec', 'super_admin', 'finance'].includes(userProfile?.role) && (
                        <Link
                            to="/supplier-ledger"
                            className="text-sm px-3 py-2 text-gray-700 bg-white border border-gray-300 rounded-lg hover:bg-gray-50 whitespace-nowrap"
                        >
                            Supplier ledger
                        </Link>
                    )}
                    {/* One invoice for work on many vehicles, without a job card each (MAIN-99). */}
                    {canCreateBatch && (
                        <Link
                            to="/multi-vehicle-invoices/new"
                            className="text-sm px-3 py-2 text-white bg-blue-600 rounded-lg hover:bg-blue-700 whitespace-nowrap"
                        >
                            + Multi-vehicle invoice
                        </Link>
                    )}
                    </div>
                </div>

                {/* ── Summary tiles — counts by finance status (MAIN-118), shortcuts to its filter ── */}
                <div className="grid grid-cols-2 sm:grid-cols-5 gap-4">
                    {TILES.map(({ label, key, statuses, color }) => {
                        const count = summary?.[key]
                        const active = tileActive(fsSpec, statuses)
                        return (
                            <button
                                key={label}
                                type="button"
                                onClick={() => toggleTile(statuses)}
                                aria-pressed={active}
                                className={`text-left bg-white rounded-xl border shadow-sm p-4 transition-colors ${
                                    active ? 'border-blue-500 ring-1 ring-blue-500' : 'border-gray-200 hover:border-gray-300'
                                }`}
                            >
                                <p className="text-xs font-medium text-gray-500 uppercase tracking-wide mb-1">{label}</p>
                                <p className={`text-2xl font-bold ${count > 0 ? color : 'text-gray-900'}`}>
                                    {count ?? '—'}
                                </p>
                            </button>
                        )
                    })}
                </div>

                <div className="flex flex-wrap gap-2 items-center">
                    <div className="flex flex-wrap items-center gap-2 text-sm">
                        <span className="text-gray-600">Activity Date</span>
                        <span className="inline-flex items-center gap-2">
                        <input
                            type="date"
                            aria-label="Activity Date from"
                            value={from}
                            max={to || todayStr}
                            onChange={e => list.setDateRange({ start: e.target.value, end: to })}
                            className="min-h-[44px] border border-gray-300 rounded-lg px-2 focus:outline-none focus:ring-2 focus:ring-blue-500"
                        />
                        <span className="text-gray-500">to</span>
                        <input
                            type="date"
                            aria-label="Activity Date to"
                            value={to}
                            min={from || undefined}
                            max={todayStr}
                            onChange={e => list.setDateRange({ start: from, end: e.target.value })}
                            className="min-h-[44px] border border-gray-300 rounded-lg px-2 focus:outline-none focus:ring-2 focus:ring-blue-500"
                        />
                        </span>
                    </div>
                    <ListSearch list={list} placeholder="Search invoice no, JC #, MVI-, PI-, vehicle, supplier, SUP-…" />
                    <div className="flex items-center gap-2 sm:ml-auto">
                        <ColumnsButton
                            columns={COLUMNS}
                            visibleKeys={visibleKeys}
                            onChange={setVisibleKeys}
                            defaultKeys={DEFAULT_COLUMN_KEYS}
                        />
                        <button
                            type="button"
                            onClick={handleExport}
                            disabled={exporting || total === 0}
                            className="px-3.5 min-h-[44px] text-sm text-gray-700 border border-gray-300 rounded-lg bg-white hover:bg-gray-50 disabled:opacity-50 whitespace-nowrap"
                        >
                            {exporting ? 'Exporting…' : 'Export to Excel'}
                        </button>
                    </div>
                </div>

                <ActiveFilters
                    list={list}
                    columns={COLUMNS}
                    defaults={INVOICE_LIST_DEFAULTS}
                    extra={(from || to) ? (
                        <button
                            type="button"
                            onClick={() => list.setDateRange({ start: '', end: '' })}
                            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border border-blue-200 bg-blue-50 text-blue-800 text-xs hover:bg-blue-100"
                            aria-label="Remove the Activity Date range"
                        >
                            Activity Date: {from || '…'} – {to || '…'} ✕
                        </button>
                    ) : null}
                />

                {error ? (
                    <div className="p-8 text-center text-sm text-red-600 bg-white rounded-lg border border-gray-200">Could not load the invoices: {error.message}</div>
                ) : (
                    <DataTable
                        list={list}
                        columns={columns}
                        rows={invoices}
                        total={total}
                        loading={isLoading}
                        stale={isPlaceholderData}
                        rowClassName={inv => (inv.cancelled ? 'bg-gray-50 text-gray-400' : 'text-gray-700')}
                        emptyText="No invoices match these filters."
                    />
                )}
            </div>

            {/* ── Resubmit popup (MAIN-120) ───────────────────────────────── */}
            {resubmitting && (
                <ResubmitInvoiceModal
                    invoice={resubmitting}
                    onClose={() => setResubmitting(null)}
                />
            )}

            {/* ── History drawer ──────────────────────────────────────────── */}
            {selectedInvoice && (
                <HistoryDrawer
                    invoice={selectedInvoice}
                    onClose={() => setOpenedInvoice(null)}
                />
            )}
        </div>
    )
}

/**
 * `/outsource-invoices` — the page's address until MAIN-142 renamed it Invoices —
 * forwards to `/invoices`, keeping the filters in the query string.
 */
export function LegacyInvoicesRedirect() {
    const { search } = useLocation()
    return <Navigate to={`/invoices${search}`} replace />
}

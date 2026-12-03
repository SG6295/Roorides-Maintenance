import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useSuppliers } from '../hooks/useSuppliers'
import { useAuth } from '../hooks/useAuth'
import Navigation from '../components/shared/Navigation'
import QuickAddSupplierModal from '../components/suppliers/QuickAddSupplierModal'
import { formatSupplierNumber, supplierPath } from '../utils/supplierNumber'
import { formatDate } from '../utils/datetime'
import { istDayOf } from '../utils/maintenanceCost'
import { useLocalList } from '../hooks/useLocalList'
import DataTable, { ActiveFilters, ListSearch } from '../components/shared/table/DataTable'

const STATUS_COLORS = {
  pending: 'bg-yellow-100 text-yellow-800',
  approved: 'bg-green-100 text-green-800',
  rejected: 'bg-red-100 text-red-800',
}
const STATUS_LABELS = { pending: 'Pending', approved: 'Approved', rejected: 'Rejected' }

const EMPTY = []
const DEFAULTS = { sort: 'created_at', dir: 'desc' }

// Sorted and filtered in the browser (MAIN-175). The search looks in the name, SUP number
// ("SUP-5" or "5"), PAN and email, as it did in the database before.
const OPTIONS = {
  fields: {
    entity: s => s.entity_name,
    submitted_on: s => istDayOf(s.created_at),
  },
  search: s => [s.entity_name, s.pan_number, s.email, formatSupplierNumber(s.supplier_number), s.supplier_number],
}

const COLUMNS = [
  {
    key: 'entity', label: 'Entity', sortKey: 'entity',
    render: s => (
      <>
        <Link to={supplierPath(s.supplier_number)} className="font-medium text-blue-600 hover:underline">{s.entity_name}</Link>
        <p className="text-xs text-gray-500 mt-0.5">{formatSupplierNumber(s.supplier_number)}</p>
      </>
    ),
  },
  { key: 'entity_type', label: 'Type', sortKey: 'entity_type', filter: 'values', render: s => <span className="text-gray-700">{s.entity_type ?? '—'}</span> },
  { key: 'pan_number', label: 'PAN', sortKey: 'pan_number', render: s => <span className="font-mono text-xs text-gray-700">{s.pan_number ?? '—'}</span> },
  {
    key: 'nature_of_work', label: 'Nature of Work', sortKey: 'nature_of_work', filter: 'values', cellClassName: 'max-w-[260px]',
    render: s => <span className="text-gray-600">{s.nature_of_work || '—'}</span>,
  },
  {
    key: 'submitted', label: 'Submitted', sortKey: 'created_at', filter: 'date', filterKey: 'submitted_on',
    formatValue: d => formatDate(d),
    render: s => <span className="text-gray-600 text-xs">{formatDate(s.created_at)}</span>,
  },
  {
    key: 'status', label: 'Status', sortKey: 'status', filter: 'values',
    formatValue: v => STATUS_LABELS[v] || v,
    render: s => (
      <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium ${STATUS_COLORS[s.status]}`}>
        {STATUS_LABELS[s.status] || s.status}
      </span>
    ),
  },
  {
    key: 'view', label: '', align: 'right',
    render: s => <Link to={supplierPath(s.supplier_number)} className="text-blue-600 hover:text-blue-800 text-xs font-medium">View →</Link>,
  },
]

export default function Suppliers() {
  const { userProfile } = useAuth()
  const [copied, setCopied] = useState(false)
  const [showQuickAddModal, setShowQuickAddModal] = useState(false)

  const isExec = ['maintenance_exec', 'super_admin'].includes(userProfile?.role)

  const { data, isLoading } = useSuppliers()
  const suppliers = data ?? EMPTY
  const local = useLocalList(suppliers, DEFAULTS, OPTIONS)
  const { list } = local

  const registrationUrl = `${window.location.origin}/supplier-registration`

  const handleCopy = () => {
    navigator.clipboard.writeText(registrationUrl)
    setCopied(true)
    setTimeout(() => setCopied(false), 2000)
  }

  // The tiles count under every other filter and the search; each status tile is a
  // shortcut to the Status filter, Total clears it (MAIN-175).
  const statusCounts = Object.fromEntries(list.facet('status').map(f => [f.value, f.n]))
  const statusTicks = list.state.filters.status?.values
  const onlyStatus = statusTicks?.length === 1 ? statusTicks[0] : null
  const total = Object.values(statusCounts).reduce((a, b) => a + b, 0)

  return (
    <div className="min-h-screen bg-gray-50">
      <Navigation
        breadcrumbs={[{ label: 'Suppliers' }]}
        actions={
          <div className="flex items-center gap-2">
            {isExec && (
              <button
                onClick={() => setShowQuickAddModal(true)}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-sm font-medium text-blue-700 border border-blue-300 rounded-lg hover:bg-blue-50 transition-colors"
              >
                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v16m8-8H4" />
                </svg>
                Quick Add
              </button>
            )}
            <Link
              to="/supplier-registration"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 px-3 py-2 text-sm font-medium text-white bg-blue-600 rounded-lg hover:bg-blue-700 transition-colors"
            >
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v16m8-8H4" />
              </svg>
              Add Supplier
            </Link>
          </div>
        }
      />

      <div className="max-w-7xl mx-auto px-4 sm:px-6 py-6 space-y-5">

        {/* Shareable link banner */}
        <div className="bg-blue-50 border border-blue-200 rounded-xl p-4 flex flex-col sm:flex-row sm:items-center gap-3">
          <div className="flex-1 min-w-0">
            <p className="text-xs font-semibold text-blue-700 mb-0.5">Shareable Registration Link</p>
            <p className="text-sm text-blue-600 truncate">{registrationUrl}</p>
          </div>
          <button
            onClick={handleCopy}
            className="flex items-center gap-1.5 px-3 py-2 text-sm font-medium text-blue-700 border border-blue-300 rounded-lg hover:bg-blue-100 transition-colors whitespace-nowrap self-start sm:self-auto"
          >
            {copied ? (
              <>
                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
                </svg>
                Copied!
              </>
            ) : (
              <>
                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z" />
                </svg>
                Copy Link
              </>
            )}
          </button>
        </div>

        {/* Stats */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          {[
            { key: null, label: 'Total', value: total, color: 'text-gray-900' },
            { key: 'pending', label: 'Pending', value: statusCounts.pending ?? 0, color: 'text-yellow-700' },
            { key: 'approved', label: 'Approved', value: statusCounts.approved ?? 0, color: 'text-green-700' },
            { key: 'rejected', label: 'Rejected', value: statusCounts.rejected ?? 0, color: 'text-red-700' },
          ].map(({ key, label, value, color }) => {
            const active = key ? onlyStatus === key : !statusTicks
            return (
              <button
                key={label}
                type="button"
                aria-pressed={active}
                onClick={() => list.setFilter('status', key && onlyStatus !== key ? { values: [key] } : null)}
                className={`text-left bg-white rounded-xl border p-4 transition-colors ${active ? 'border-blue-500 ring-1 ring-blue-500' : 'border-gray-200 hover:border-gray-300'}`}
              >
                <p className="text-xs text-gray-500">{label}</p>
                <p className={`text-2xl font-bold mt-1 ${color}`}>{isLoading ? '…' : value}</p>
              </button>
            )
          })}
        </div>

        <div className="flex flex-wrap gap-2 items-center">
          <ListSearch list={list} placeholder="Search by name, SUP code, PAN or email…" />
        </div>
        <ActiveFilters list={list} columns={COLUMNS} defaults={local.defaults} />
        <DataTable
          list={list}
          columns={COLUMNS}
          rows={local.rows}
          total={local.total}
          loading={isLoading}
          emptyText={suppliers.length ? 'No suppliers match these filters.' : 'No suppliers yet — share the registration link to get started.'}
        />
      </div>

      <QuickAddSupplierModal
        isOpen={showQuickAddModal}
        onClose={() => setShowQuickAddModal(false)}
        onSuccess={() => setShowQuickAddModal(false)}
      />
    </div>
  )
}

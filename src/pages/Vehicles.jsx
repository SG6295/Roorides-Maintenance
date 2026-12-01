import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { formatDate } from '../utils/datetime'
import { istDayOf } from '../utils/maintenanceCost'
import Navigation from '../components/shared/Navigation'
import { useVehicles, useUpdateVehicle } from '../hooks/useVehicles'
import { useAuth } from '../hooks/useAuth'
import { useLocalList } from '../hooks/useLocalList'
import DataTable, { ActiveFilters, ListSearch } from '../components/shared/table/DataTable'
import { PencilSquareIcon, XMarkIcon } from '@heroicons/react/24/outline'

// ── Edit Modal ────────────────────────────────────────────────────────────────
// Edit only — there is no add path. Vehicles come from the Roorides feed (MAIN-68).
// Only year and notes are offered: the sync rewrites registration_number, make, model,
// type and is_active on every run, so editing one of those here would be reverted
// within 24 hours. is_active is shown read-only for the same reason (MAIN-69).
function EditVehicleModal({ vehicle, onClose }) {
    const updateVehicle = useUpdateVehicle()

    const [form, setForm] = useState({
        year: vehicle.year || '',
        notes: vehicle.notes || '',
    })
    const [error, setError] = useState(null)

    const set = (field, value) => setForm(p => ({ ...p, [field]: value }))

    async function handleSubmit(e) {
        e.preventDefault()
        setError(null)
        try {
            await updateVehicle.mutateAsync({
                id: vehicle.id,
                year: form.year ? parseInt(form.year) : null,
                notes: form.notes,
            })
            onClose()
        } catch (err) {
            setError(err.message)
        }
    }

    return (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
            <div className="bg-white rounded-xl shadow-2xl w-full max-w-md">
                <div className="flex items-center justify-between px-6 py-4 border-b">
                    <div>
                        <h2 className="text-base font-semibold text-gray-900">Edit Vehicle</h2>
                        <p className="text-xs text-gray-500 font-mono mt-0.5">
                            {vehicle.registration_number}
                        </p>
                    </div>
                    <button onClick={onClose} className="text-gray-400 hover:text-gray-600">
                        <XMarkIcon className="w-5 h-5" />
                    </button>
                </div>

                <form onSubmit={handleSubmit} className="px-6 py-5 space-y-4">
                    {/* Feed-owned fields, shown for context only */}
                    <div className="bg-gray-50 rounded-lg px-3 py-2.5 space-y-1.5">
                        <div className="flex items-center justify-between text-xs">
                            <span className="text-gray-500">Make / Model</span>
                            <span className="text-gray-700">
                                {[vehicle.make, vehicle.model].filter(Boolean).join(' ') || '—'}
                            </span>
                        </div>
                        <div className="flex items-center justify-between text-xs">
                            <span className="text-gray-500">Site</span>
                            <span className="text-gray-700">
                                {vehicle.vehicle_sites?.map(vs => vs.site_name).join(', ') || '—'}
                            </span>
                        </div>
                        <div className="flex items-center justify-between text-xs">
                            <span className="text-gray-500">Status</span>
                            {vehicle.is_active
                                ? <span className="px-2 py-0.5 text-xs rounded-full bg-green-100 text-green-700">Active</span>
                                : <span className="px-2 py-0.5 text-xs rounded-full bg-gray-100 text-gray-500">Inactive</span>
                            }
                        </div>
                        <p className="text-xs text-gray-400 pt-1 border-t border-gray-200">
                            Set by the Roorides sync — change these at source in Roorides.
                        </p>
                    </div>

                    <div>
                        <label className="block text-xs font-medium text-gray-600 mb-1">Year</label>
                        <input
                            autoFocus
                            type="number"
                            min="1990"
                            max="2099"
                            className="w-full border rounded-lg px-3 py-2 text-sm focus:ring-2 focus:ring-blue-500"
                            value={form.year}
                            onChange={e => set('year', e.target.value)}
                            placeholder="e.g. 2022"
                        />
                    </div>

                    <div>
                        <label className="block text-xs font-medium text-gray-600 mb-1">Notes</label>
                        <textarea
                            rows={2}
                            className="w-full border rounded-lg px-3 py-2 text-sm focus:ring-2 focus:ring-blue-500 resize-none"
                            value={form.notes}
                            onChange={e => set('notes', e.target.value)}
                            placeholder="Optional"
                        />
                    </div>

                    {error && (
                        <p className="text-sm text-red-600 bg-red-50 px-3 py-2 rounded-lg">{error}</p>
                    )}

                    <div className="flex justify-end gap-3 pt-2">
                        <button
                            type="button"
                            onClick={onClose}
                            className="px-4 py-2 text-sm text-gray-700 border rounded-lg hover:bg-gray-100"
                        >
                            Cancel
                        </button>
                        <button
                            type="submit"
                            disabled={updateVehicle.isPending}
                            className="px-5 py-2 text-sm bg-blue-600 text-white rounded-lg hover:bg-blue-700 disabled:opacity-50"
                        >
                            {updateVehicle.isPending ? 'Saving…' : 'Save Changes'}
                        </button>
                    </div>
                </form>
            </div>
        </div>
    )
}

// ── Main Page ─────────────────────────────────────────────────────────────────
const EMPTY = []
const statusLabel = v => (v.is_active ? 'Active' : 'Inactive')
const makeModel = v => [v.make, v.model].filter(Boolean).join(' ') || null
const siteNames = v => (v.vehicle_sites ?? []).map(vs => vs.site_name)

// Opens on active vehicles, as it always has (MAIN-175); removing the chip shows all.
const DEFAULTS = { sort: 'registration', dir: 'asc', filters: { status: { values: ['Active'] } } }

// Sorted and filtered in the browser (MAIN-175). Search ignores spaces and hyphens, so
// "KA 51 B" finds KA51B5997.
const OPTIONS = {
    fields: {
        registration: v => v.registration_number,
        make_model: makeModel,
        year: v => v.year ?? null,
        site: siteNames,
        status: statusLabel,
        added_on: v => istDayOf(v.created_at),
    },
    search: v => [v.registration_number, v.make, v.model, makeModel(v)],
    normalize: s => s.toLowerCase().replace(/[\s-]/g, ''),
}

function columns(canEdit, onEdit) {
    return [
        {
            key: 'registration', label: 'Registration', sortKey: 'registration',
            render: v => (
                <Link to={`/vehicles/${encodeURIComponent(v.registration_number)}`} className="text-blue-600 hover:underline font-mono font-medium">
                    {v.registration_number}
                </Link>
            ),
        },
        { key: 'make_model', label: 'Make / Model', sortKey: 'make_model', filter: 'values', render: v => <span className="text-gray-700">{makeModel(v) || '—'}</span> },
        { key: 'year', label: 'Year', sortKey: 'year', filter: 'number', render: v => <span className="text-gray-600">{v.year || '—'}</span> },
        {
            key: 'site', label: 'Site', sortKey: 'site', filter: 'values', cellClassName: '',
            render: v => <span className="text-gray-600">{siteNames(v).join(', ') || '—'}</span>,
        },
        {
            key: 'status', label: 'Status', sortKey: 'status', filter: 'values',
            render: v => v.is_active
                ? <span className="px-2 py-0.5 text-xs rounded-full bg-green-100 text-green-700">Active</span>
                : <span className="px-2 py-0.5 text-xs rounded-full bg-gray-100 text-gray-600">Inactive</span>,
        },
        {
            key: 'added', label: 'Added', sortKey: 'created_at', filter: 'date', filterKey: 'added_on',
            formatValue: d => formatDate(d),
            render: v => <span className="text-gray-600 text-xs">{formatDate(v.created_at)}</span>,
        },
        ...(canEdit ? [{
            key: 'edit', label: '', headerClassName: 'w-10',
            render: v => (
                <button onClick={() => onEdit(v)} className="text-gray-400 hover:text-blue-600" title={`Edit ${v.registration_number}`}>
                    <PencilSquareIcon className="w-4 h-4" />
                    <span className="sr-only">Edit</span>
                </button>
            ),
        }] : []),
    ]
}

export default function Vehicles() {
    const { userProfile } = useAuth()
    const canEdit = ['maintenance_exec', 'super_admin', 'finance'].includes(userProfile?.role)

    const { data, isLoading } = useVehicles({})
    const vehicles = data ?? EMPTY
    const local = useLocalList(vehicles, DEFAULTS, OPTIONS)

    const [editingVehicle, setEditingVehicle] = useState(null)
    const cols = useMemo(() => columns(canEdit, setEditingVehicle), [canEdit])

    return (
        <div className="min-h-screen bg-gray-50">
            <Navigation breadcrumbs={[{ label: 'Vehicles' }]} />

            <div className="max-w-7xl mx-auto px-4 sm:px-6 py-8 space-y-4">
                <div>
                    <h1 className="text-2xl font-bold text-gray-900">Vehicles</h1>
                    <p className="text-xs text-gray-500 mt-1">
                        Synced nightly from Roorides — add or retire a vehicle at source.
                    </p>
                </div>

                <div className="flex flex-wrap gap-2 items-center">
                    <ListSearch list={local.list} placeholder="Search by reg. number, make or model…" />
                </div>
                <ActiveFilters list={local.list} columns={cols} defaults={local.defaults} />
                <DataTable
                    list={local.list}
                    columns={cols}
                    rows={local.rows}
                    total={local.total}
                    loading={isLoading}
                    emptyText={vehicles.length ? 'No vehicles match these filters.' : 'No vehicles found.'}
                />
            </div>

            {editingVehicle && (
                <EditVehicleModal vehicle={editingVehicle} onClose={() => setEditingVehicle(null)} />
            )}
        </div>
    )
}

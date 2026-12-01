import { useMemo, useState } from 'react'
import { ClockIcon } from '@heroicons/react/24/outline'
import ChangeCompanyModal from '../../components/vehicles/ChangeCompanyModal'
import VehicleCompanyHistory from '../../components/vehicles/VehicleCompanyHistory'
import { useVehicles } from '../../hooks/useVehicles'
import { useAuth } from '../../hooks/useAuth'
import { useLocalList } from '../../hooks/useLocalList'
import DataTable, { ActiveFilters, ListSearch } from '../../components/shared/table/DataTable'
import { VEHICLE_COMPANIES, companyColor, companyLabel } from '../../constants/vehicleCompanies'

const EMPTY = []
const makeModel = v => [v.make, v.model].filter(Boolean).join(' ') || null
const siteNames = v => (v.vehicle_sites ?? []).map(vs => vs.site_name)

// Opens on active vehicles, as it always has (MAIN-175); removing the chip shows all.
const DEFAULTS = { sort: 'registration', dir: 'asc', filters: { status: { values: ['Active'] } } }

// Sorted and filtered in the browser (MAIN-175). "KA 51 B 5997", "ka51b5997" and
// "KA51B5997" are one search.
const OPTIONS = {
    fields: {
        registration: v => v.registration_number,
        make_model: makeModel,
        site: siteNames,
        status: v => (v.is_active ? 'Active' : 'Inactive'),
    },
    search: v => [v.registration_number, makeModel(v), ...siteNames(v)],
    normalize: s => s.toLowerCase().replace(/[\s-]/g, ''),
}

function columns(canEdit, setChanging, setHistoryFor) {
    return [
        {
            key: 'registration', label: 'Registration', sortKey: 'registration',
            render: v => <span className="font-mono font-medium text-gray-900">{v.registration_number}</span>,
        },
        {
            key: 'make_model', label: 'Make / Model', sortKey: 'make_model', filter: 'values', cellClassName: '',
            render: v => <span className="text-gray-700">{makeModel(v) || '—'}</span>,
        },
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
            key: 'company', label: 'Company', sortKey: 'company', filter: 'values',
            formatValue: companyLabel,
            render: v => (
                <span className={`px-2 py-0.5 text-xs rounded-full whitespace-nowrap ${companyColor(v.company)}`}>
                    {companyLabel(v.company)}
                </span>
            ),
        },
        {
            key: 'actions', label: '', headerClassName: 'w-px',
            render: v => (
                <div className="flex items-center justify-end gap-2">
                    <button
                        type="button"
                        onClick={() => setHistoryFor(v)}
                        title="Show this vehicle's history"
                        className="text-gray-400 hover:text-blue-600"
                    >
                        <ClockIcon className="w-4 h-4" />
                        <span className="sr-only">History</span>
                    </button>
                    {canEdit && (
                        <button
                            type="button"
                            onClick={() => setChanging(v)}
                            className="text-xs px-2.5 py-1 text-blue-600 border border-blue-200 rounded-lg hover:bg-blue-50 whitespace-nowrap"
                        >
                            {v.company === 'unknown' ? 'Assign' : 'Change'}
                        </button>
                    )}
                </div>
            ),
        },
    ]
}

/**
 * Vehicle Registration Master (MAIN-155): which company each vehicle is registered to.
 * Everyone can view; finance and super_admin assign Unknown vehicles and move vehicles
 * between the companies (set_vehicle_company). The list is small (under 1,000 rows), so it
 * is loaded once and sorted and filtered here (MAIN-175).
 */
export default function VehicleRegistrationMaster() {
    const { userProfile } = useAuth()
    const canEdit = ['finance', 'super_admin'].includes(userProfile?.role)

    const { data, isLoading } = useVehicles({})
    const vehicles = data ?? EMPTY
    const local = useLocalList(vehicles, DEFAULTS, OPTIONS)
    const { list } = local

    const [changing, setChanging] = useState(null)
    const [historyFor, setHistoryFor] = useState(null)
    const cols = useMemo(() => columns(canEdit, setChanging, setHistoryFor), [canEdit])

    // Each tile counts its company under every other filter and the search, and is a
    // shortcut to the Company filter.
    const companyCounts = Object.fromEntries(list.facet('company').map(f => [f.value, f.n]))
    const companyFilter = list.state.filters.company?.values
    const onlyCompany = companyFilter?.length === 1 ? companyFilter[0] : null

    return (
        <div>
            <div className="mb-5">
                <h2 className="text-lg font-medium text-gray-900">Vehicle Registration Master</h2>
                <p className="text-sm text-gray-500 mt-1">
                    The company each vehicle is registered to. Work on an Unknown vehicle is blocked until
                    finance assigns it.{!canEdit && ' Only finance can change a company.'}
                </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 mb-5">
                {VEHICLE_COMPANIES.map(c => (
                    <button
                        key={c.value}
                        type="button"
                        aria-pressed={onlyCompany === c.value}
                        onClick={() => list.setFilter('company', onlyCompany === c.value ? null : { values: [c.value] })}
                        className={`text-left rounded-lg border px-4 py-3 transition-colors ${onlyCompany === c.value ? 'border-blue-500 ring-1 ring-blue-500' : 'border-gray-200 hover:border-gray-300'}`}
                    >
                        <p className="text-xs text-gray-500">{c.label}</p>
                        <p className="text-2xl font-semibold text-gray-900">{isLoading ? '…' : (companyCounts[c.value] ?? 0)}</p>
                    </button>
                ))}
            </div>

            <div className="space-y-4">
                <div className="flex flex-wrap gap-2 items-center">
                    <ListSearch list={list} placeholder="Search by reg. number, make, model or site…" />
                </div>
                <ActiveFilters list={list} columns={cols} defaults={local.defaults} />
                <DataTable
                    list={list}
                    columns={cols}
                    rows={local.rows}
                    total={local.total}
                    loading={isLoading}
                    emptyText={vehicles.length ? 'No vehicles match these filters.' : 'No vehicles found.'}
                />
            </div>

            <VehicleCompanyHistory vehicle={historyFor} onShowAll={() => setHistoryFor(null)} />

            {changing && <ChangeCompanyModal vehicle={changing} onClose={() => setChanging(null)} />}
        </div>
    )
}

import { useMemo, useState } from 'react'
import CustomSelect from '../../components/shared/CustomSelect'
import { useAllSites } from '../../hooks/useSites'
import { useWorkshopLocations } from '../../hooks/useWorkshopLocations'
import { useSiteWorkshops, useSetSiteWorkshop } from '../../hooks/useSiteWorkshops'
import { formatSiteLabel } from '../../utils/siteLabel'
import { useLocalList } from '../../hooks/useLocalList'
import DataTable, { ActiveFilters, ListSearch } from '../../components/shared/table/DataTable'

// CustomSelect matches options on a truthy value, so "Not assigned" needs one.
const NOT_ASSIGNED = 'none'
const EMPTY = []
const DEFAULTS = { sort: 'site', dir: 'asc' }

/**
 * Settings › Workshop Hub Mapping (MAIN-131). Assigns each site to the workshop that
 * serves it; Analytics uses this to tick a workshop's sites in its site filter.
 * Every site is listed, inactive ones too — Analytics still reports on them.
 */
export default function WorkshopHubMappingSettings() {
    // All sites, not just active — a departed site's history is still filterable.
    const { data: siteData, isLoading: sitesLoading } = useAllSites()
    const { data: locationData } = useWorkshopLocations()
    const { data: mappingData, isLoading: mappingLoading } = useSiteWorkshops()
    const sites = siteData ?? EMPTY
    const locations = locationData ?? EMPTY
    const mapping = mappingData ?? EMPTY
    const setSiteWorkshop = useSetSiteWorkshop()
    const [error, setError] = useState(null)

    const locationBySite = useMemo(() => new Map(mapping.map(m => [m.site_id, m.location_id])), [mapping])
    const nameByLocation = useMemo(() => new Map(locations.map(l => [l.id, l.name])), [locations])

    // Sorted and filtered in the browser (MAIN-189); the Workshop tick list is by name.
    const listOptions = useMemo(() => ({
        fields: {
            site: s => formatSiteLabel(s),
            status: s => (s.is_active ? 'Active' : 'Inactive'),
            workshop: s => nameByLocation.get(locationBySite.get(s.id)) ?? 'Not assigned',
        },
        search: s => [formatSiteLabel(s)],
    }), [locationBySite, nameByLocation])
    const local = useLocalList(sites, DEFAULTS, listOptions)
    const options = [
        ...locations.map(l => ({ value: l.id, label: l.name })),
        { value: NOT_ASSIGNED, label: 'Not assigned' },
    ]

    const counts = locations.map(l => ({
        name: l.name,
        count: mapping.filter(m => m.location_id === l.id).length,
    }))
    const unassigned = sites.filter(s => !locationBySite.has(s.id)).length

    async function pick(siteId, value) {
        setError(null)
        try {
            await setSiteWorkshop.mutateAsync({ siteId, locationId: value === NOT_ASSIGNED ? null : value })
        } catch (err) {
            setError(err.message)
        }
    }

    const columns = [
        { key: 'site', label: 'Site', sortKey: 'site', cellClassName: '', render: site => <span className="text-sm text-gray-900">{formatSiteLabel(site)}</span> },
        {
            key: 'status', label: 'Status', sortKey: 'status', filter: 'values',
            render: site => site.is_active
                ? <span className="px-2 py-0.5 text-xs rounded-full bg-green-100 text-green-700">Active</span>
                : <span className="px-2 py-0.5 text-xs rounded-full bg-gray-100 text-gray-600">Inactive</span>,
        },
        {
            key: 'workshop', label: 'Workshop', sortKey: 'workshop', filter: 'values', headerClassName: 'w-56',
            render: site => (
                <div className="w-48">
                    <CustomSelect
                        value={locationBySite.get(site.id) ?? NOT_ASSIGNED}
                        onChange={value => pick(site.id, value)}
                        options={options}
                        disabled={setSiteWorkshop.isPending}
                        compact
                    />
                </div>
            ),
        },
    ]

    return (
        <div>
            <div className="mb-6">
                <h2 className="text-lg font-semibold text-gray-900">Workshop Hub Mapping</h2>
                <p className="text-sm text-gray-500 mt-1">
                    The workshop that serves each site. Picking a workshop in an Analytics site filter
                    selects the sites mapped to it here. Changes save as soon as you pick.
                </p>
                {!sitesLoading && !mappingLoading && (
                    <p className="text-sm text-gray-700 mt-3">
                        {counts.map(c => `${c.name}: ${c.count}`).join(' · ')}
                        {counts.length > 0 && ' · '}Not assigned: {unassigned}
                    </p>
                )}
            </div>

            {error && <p className="text-sm text-red-600 mb-4">{error}</p>}

            <div className="space-y-4">
                <div className="flex flex-wrap gap-2 items-center">
                    <ListSearch list={local.list} placeholder="Search site…" />
                </div>
                <ActiveFilters list={local.list} columns={columns} defaults={local.defaults} />
                <DataTable
                    list={local.list}
                    columns={columns}
                    rows={local.rows}
                    total={local.total}
                    loading={sitesLoading || mappingLoading}
                    emptyText={sites.length ? 'No sites match these filters.' : 'No sites yet.'}
                />
            </div>
        </div>
    )
}

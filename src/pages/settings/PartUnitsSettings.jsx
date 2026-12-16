import { useState } from 'react'
import { PlusIcon, TrashIcon } from '@heroicons/react/24/outline'
import { usePartUnits, useAddPartUnit, useDeletePartUnit, useSetPartUnitCountedWhole } from '../../hooks/useInventory'
import { useConfirm } from '../../hooks/useFeedback'
import { useLocalList } from '../../hooks/useLocalList'
import DataTable, { ActiveFilters, ListSearch } from '../../components/shared/table/DataTable'

const EMPTY = []
const DEFAULTS = { sort: 'name', dir: 'asc' }
// Sorted and searched in the browser (MAIN-189).
const OPTIONS = { search: u => [u.name], fields: { counted_whole: u => (u.counted_whole ? 'Yes' : 'No') } }

// MAIN-234: on a multi-vehicle invoice a part in a unit counted in whole numbers can be
// shared between vehicles only evenly — 2 tyre tubes can't go to 3 vehicles.
const WHOLE_HINT = 'A part in a unit counted in whole numbers (pcs, set…) can be shared between the vehicles of a multi-vehicle invoice only evenly. Measured units (kg, litre, metre…) share freely.'

export default function PartUnitsSettings() {
    const confirm = useConfirm()
    const { data, isLoading } = usePartUnits()
    const units = data ?? EMPTY
    const addUnit = useAddPartUnit()
    const deleteUnit = useDeletePartUnit()
    const setWhole = useSetPartUnitCountedWhole()
    const [newName, setNewName] = useState('')
    const [newWhole, setNewWhole] = useState(true)
    const [error, setError] = useState(null)
    const local = useLocalList(units, DEFAULTS, OPTIONS)

    async function handleAdd(e) {
        e.preventDefault()
        const trimmed = newName.trim()
        if (!trimmed) return
        if (units.some(u => u.name.toLowerCase() === trimmed.toLowerCase())) {
            setError('Unit already exists.')
            return
        }
        setError(null)
        try {
            await addUnit.mutateAsync({ name: trimmed, countedWhole: newWhole })
            setNewName('')
            setNewWhole(true)
        } catch (err) {
            setError(err.message)
        }
    }

    async function handleDelete(unit) {
        if (!(await confirm({
            title: `Remove "${unit.name}"?`,
            message: 'Parts already using this unit are unaffected.',
            confirmLabel: 'Remove',
        }))) return
        try {
            await deleteUnit.mutateAsync(unit.id)
        } catch (err) {
            setError(err.message)
        }
    }

    const columns = [
        { key: 'name', label: 'Unit', sortKey: 'name', render: unit => <span className="text-sm text-gray-800">{unit.name}</span> },
        {
            key: 'counted_whole', label: 'Counted in whole numbers', sortKey: 'counted_whole', filter: 'values',
            render: unit => (
                <input
                    type="checkbox"
                    checked={!!unit.counted_whole}
                    disabled={setWhole.isPending}
                    onChange={async e => {
                        setError(null)
                        try {
                            await setWhole.mutateAsync({ id: unit.id, countedWhole: e.target.checked })
                        } catch (err) {
                            setError(err.message)
                        }
                    }}
                    aria-label={`${unit.name} is counted in whole numbers`}
                    className="h-4 w-4 rounded border-gray-300 text-blue-600 focus:ring-blue-500"
                />
            ),
        },
        {
            key: 'remove', label: '', align: 'right',
            render: unit => (
                <button
                    onClick={() => handleDelete(unit)}
                    className="text-gray-400 hover:text-red-500 transition-colors"
                    title={`Remove ${unit.name}`}
                >
                    <TrashIcon className="w-4 h-4" />
                </button>
            ),
        },
    ]

    return (
        <div>
            <div className="mb-6">
                <h2 className="text-lg font-semibold text-gray-900">Part Units</h2>
                <p className="text-sm text-gray-500 mt-1">
                    Manage the units of measure available when creating inventory parts.
                </p>
                <p className="text-xs text-gray-500 mt-1">{WHOLE_HINT}</p>
            </div>

            {/* Add new unit */}
            <form onSubmit={handleAdd} className="flex gap-2 mb-6">
                <input
                    type="text"
                    placeholder="e.g. dozen"
                    value={newName}
                    onChange={e => { setNewName(e.target.value); setError(null) }}
                    className="flex-1 max-w-xs border rounded-lg px-3 py-2 text-sm focus:ring-2 focus:ring-blue-500"
                />
                <label className="flex items-center gap-1.5 text-sm text-gray-700">
                    <input
                        type="checkbox"
                        checked={newWhole}
                        onChange={e => setNewWhole(e.target.checked)}
                        className="h-4 w-4 rounded border-gray-300 text-blue-600 focus:ring-blue-500"
                    />
                    Counted in whole numbers
                </label>
                <button
                    type="submit"
                    disabled={addUnit.isPending || !newName.trim()}
                    className="flex items-center gap-1 px-4 py-2 bg-blue-600 text-white text-sm rounded-lg hover:bg-blue-700 disabled:opacity-50"
                >
                    <PlusIcon className="w-4 h-4" />
                    Add Unit
                </button>
            </form>
            {error && <p className="text-sm text-red-600 mb-4">{error}</p>}

            {/* Units list */}
            <div className="max-w-md space-y-4">
                <div className="flex flex-wrap gap-2 items-center">
                    <ListSearch list={local.list} placeholder="Search unit…" />
                </div>
                <ActiveFilters list={local.list} columns={columns} defaults={local.defaults} />
                <DataTable
                    list={local.list}
                    columns={columns}
                    rows={local.rows}
                    total={local.total}
                    loading={isLoading}
                    emptyText={units.length ? 'No units match.' : 'No units defined yet.'}
                />
            </div>
        </div>
    )
}

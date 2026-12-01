import { useState } from 'react'
import { PlusIcon, TrashIcon } from '@heroicons/react/24/outline'
import { usePartUnits, useAddPartUnit, useDeletePartUnit } from '../../hooks/useInventory'
import { useConfirm } from '../../hooks/useFeedback'
import { useLocalList } from '../../hooks/useLocalList'
import DataTable, { ActiveFilters, ListSearch } from '../../components/shared/table/DataTable'

const EMPTY = []
const DEFAULTS = { sort: 'name', dir: 'asc' }
// Sorted and searched in the browser (MAIN-189).
const OPTIONS = { search: u => [u.name] }

export default function PartUnitsSettings() {
    const confirm = useConfirm()
    const { data, isLoading } = usePartUnits()
    const units = data ?? EMPTY
    const addUnit = useAddPartUnit()
    const deleteUnit = useDeletePartUnit()
    const [newName, setNewName] = useState('')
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
            await addUnit.mutateAsync(trimmed)
            setNewName('')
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

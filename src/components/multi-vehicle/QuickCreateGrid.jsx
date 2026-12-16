import { useState } from 'react'
import { XMarkIcon, ArrowUturnLeftIcon } from '@heroicons/react/20/solid'
import CustomSelect from '../shared/CustomSelect'
import SearchableSelect from '../shared/SearchableSelect'
import NewPartInlineForm from '../inventory/NewPartInlineForm'
import { ISSUE_CATEGORIES } from '../../constants/issueCategories'
import { LINE_TYPES } from '../../utils/invoiceLines'
import { qtyText } from '../../utils/batchShares'
import { partLabel } from '../../utils/codeLabels'
import { SEVERITIES } from '../../utils/batchForm'
import { odometerError } from '../../utils/batchRaise'

const NEW_PART = '__new_part__'
const QTY = 'box-border w-16 border rounded-md px-1.5 py-1 text-sm text-right tabular-nums no-spinner focus:outline-none focus:ring-2 focus:ring-blue-500'
const HEAD = 'w-full text-xs border border-gray-300 rounded-md px-1.5 py-1 focus:outline-none focus:ring-2 focus:ring-blue-500'
// The four left columns stay in place when the grid scrolls sideways.
const STICKY = ['left-0 min-w-[8rem] w-[8rem]', 'left-[8rem] min-w-[9rem] w-[9rem]', 'left-[17rem] min-w-[7.5rem] w-[7.5rem]', 'left-[24.5rem] min-w-[6.5rem] w-[6.5rem] border-r-2 border-gray-300']

/**
 * Quick create job cards (MAIN-235, was "Vehicles and work"): one row per vehicle with its
 * Category, Severity and Odometer — its ticket and outsourced job card are raised when the
 * invoice is saved — and one column per bill item holding each vehicle's quantity.
 * Set total shares the quantity evenly; a typed cell keeps its figure (darker border, ↺ to
 * share evenly again). New bill items are added in the empty column at the end.
 */
export default function QuickCreateGrid({
    rows, items, work, parts, copy, setCopy, onRow, onItem, onCell, onUntype, onToggle, onAddItem, onPart,
    showErrors,
}) {
    const [newType, setNewType] = useState('part')
    const [newName, setNewName] = useState('')
    const [newPartFor, setNewPartFor] = useState(null)
    const byKey = new Map(work.items.map(it => [it.line.key, it]))
    const partOptions = line => {
        const options = parts.map(p => ({ value: p.id, label: `${partLabel(p.name, p.part_code)} · ${p.unit}` }))
        if (line?.partId && !parts.some(p => p.id === line.partId)) options.unshift({ value: line.partId, label: partLabel(line.description, line.partCode) })
        return options
    }
    const addNamed = () => {
        if (!newName.trim()) return
        onAddItem(newType, { description: newName.trim() })
        setNewName('')
    }
    const pickNewPart = value => {
        if (value === NEW_PART) return setNewPartFor('new')
        const p = parts.find(x => x.id === value)
        if (p) onAddItem('part', { partId: p.id, description: p.name, partCode: p.part_code ?? null, unit: p.unit ?? null })
    }

    return (
        <div className="space-y-2">
            <p className="text-xs text-gray-500">
                One row per vehicle: its ticket and outsourced job card are raised when you save. Each column is a bill item — add one by typing in the empty column at the end; change a column's type or name in its heading.
                Type how much in <strong>Set total</strong> — hours for Labour, the part's unit for a Part (kg, pcs…), a count for Other — and it is shared evenly between the vehicles in that column; type a vehicle's own quantity and the rest is shared again between the others. A typed cell has a darker border and a ↺ to share evenly again.
                Hours split in hundredths and kg, litres and the like in thousandths; pcs, set, pkts and counts in whole numbers only. Rupees are typed in Bill items below. <strong>+ add</strong> puts a vehicle in a column, <strong>×</strong> takes it out.
            </p>
            <div className="overflow-x-auto border border-gray-200 rounded-lg">
                <table className="min-w-full text-sm border-separate border-spacing-0">
                    <thead className="bg-gray-50 text-xs text-gray-500">
                        <tr>
                            <th className={`sticky z-10 bg-gray-50 ${STICKY[0]} text-left font-medium px-2 py-1.5 uppercase tracking-wide`} rowSpan={2}>Vehicle</th>
                            <th className={`sticky z-10 bg-gray-50 ${STICKY[1]} text-left font-medium px-2 py-1.5 uppercase tracking-wide`} rowSpan={2}>Category <span className="text-red-500">*</span></th>
                            <th className={`sticky z-10 bg-gray-50 ${STICKY[2]} text-left font-medium px-2 py-1.5 uppercase tracking-wide`} rowSpan={2}>Severity <span className="text-red-500">*</span></th>
                            <th className={`sticky z-10 bg-gray-50 ${STICKY[3]} text-left font-medium px-2 py-1.5 uppercase tracking-wide`} rowSpan={2}>Odometer (km)</th>
                            {items.map(line => (
                                <th key={line.key} className="min-w-[9.5rem] px-2 pt-1.5 font-normal border-l border-gray-100">
                                    <CustomSelect
                                        compact
                                        value={line.type}
                                        onChange={type => {
                                            onItem(line.key, { type, unit: null, qtyTyped: {} })
                                            // Between Labour and Other the name stays; to or from a Part it is picked again.
                                            if (type !== 'part' && line.type !== 'part') onItem(line.key, { description: line.description })
                                        }}
                                        options={LINE_TYPES}
                                    />
                                </th>
                            ))}
                            <th rowSpan={3} className="min-w-[12rem] px-2 py-1.5 font-normal text-left align-top border-l border-dashed border-gray-300 bg-gray-50">
                                <CustomSelect compact value={newType} onChange={setNewType} options={LINE_TYPES} />
                                <div className="mt-1">
                                    {newType === 'part' ? (
                                        <SearchableSelect
                                            compact
                                            value=""
                                            onChange={pickNewPart}
                                            options={partOptions(null)}
                                            placeholder="Next bill item: a part…"
                                            showAllOnFocus
                                            pinnedOption={{ value: NEW_PART, label: '+ Create new part…' }}
                                        />
                                    ) : (
                                        <input
                                            type="text"
                                            maxLength={200}
                                            value={newName}
                                            onChange={e => setNewName(e.target.value)}
                                            onBlur={addNamed}
                                            onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); addNamed() } }}
                                            placeholder={newType === 'labour' ? 'Next bill item, e.g. Greasing labour' : 'Next bill item, e.g. Towing'}
                                            aria-label="Next bill item name"
                                            className={HEAD}
                                        />
                                    )}
                                </div>
                                <span className="block text-[10px] text-gray-500 mt-1 whitespace-normal">
                                    {newType === 'part' ? 'Pick a part; its column is added at once.' : 'Type a name; the column is added when you leave the box.'}
                                </span>
                            </th>
                        </tr>
                        <tr>
                            {items.map(line => (
                                <th key={line.key} className="px-2 pb-1.5 font-normal border-l border-gray-100">
                                    {line.type === 'part' ? (
                                        <SearchableSelect
                                            compact
                                            value={line.partId}
                                            onChange={value => {
                                                if (value === NEW_PART) return setNewPartFor(line.key)
                                                const p = parts.find(x => x.id === value)
                                                onItem(line.key, { partId: value || '', description: p?.name ?? '', partCode: p?.part_code ?? null, unit: p?.unit ?? null, qtyTyped: {} })
                                            }}
                                            options={partOptions(line)}
                                            placeholder="Part or its PRT code…"
                                            showAllOnFocus
                                            pinnedOption={{ value: NEW_PART, label: '+ Create new part…' }}
                                            error={showErrors && !line.partId}
                                        />
                                    ) : (
                                        <input
                                            type="text"
                                            maxLength={200}
                                            value={line.description}
                                            onChange={e => onItem(line.key, { description: e.target.value })}
                                            aria-label="Bill item name"
                                            className={`${HEAD} font-medium ${showErrors && !line.description.trim() ? 'border-red-400' : ''}`}
                                        />
                                    )}
                                </th>
                            ))}
                        </tr>
                        <tr className="bg-violet-50">
                            <td className={`sticky z-10 bg-violet-50 ${STICKY[0]} px-2 py-1.5 text-xs font-semibold text-violet-800`}>Copy to all / Set total</td>
                            <td className={`sticky z-10 bg-violet-50 ${STICKY[1]} px-2 py-1.5`}>
                                <label className="flex items-center gap-1.5 text-xs text-gray-700">
                                    <input type="checkbox" checked={copy.category} onChange={e => setCopy('category', e.target.checked)} /> Copy to all
                                </label>
                            </td>
                            <td className={`sticky z-10 bg-violet-50 ${STICKY[2]} px-2 py-1.5`}>
                                <label className="flex items-center gap-1.5 text-xs text-gray-700">
                                    <input type="checkbox" checked={copy.severity} onChange={e => setCopy('severity', e.target.checked)} /> Copy to all
                                </label>
                            </td>
                            <td className={`sticky z-10 bg-violet-50 ${STICKY[3]}`} />
                            {items.map(line => {
                                const it = byKey.get(line.key)
                                return (
                                    <td key={line.key} className="px-2 py-1.5 text-right whitespace-nowrap border-l border-violet-100 align-top">
                                        <span className="text-[11px] text-gray-500">Set total </span>
                                        <input
                                            type="text"
                                            inputMode="decimal"
                                            value={line.quantity}
                                            onChange={e => onItem(line.key, { quantity: e.target.value })}
                                            aria-label={`Set total for ${it?.name ?? 'this bill item'}`}
                                            className={`${QTY} ${it?.qtyProblem && (showErrors || line.quantity) ? 'border-red-400' : 'border-gray-300'}`}
                                        />
                                        <span className="text-[11px] text-gray-500"> {it?.rule.unit}</span>
                                        {it?.qtyProblem && (showErrors || line.quantity !== '') && (
                                            <span className="block text-[11px] text-red-600 whitespace-normal text-right max-w-[12rem] ml-auto">{it.qtyProblem}</span>
                                        )}
                                    </td>
                                )
                            })}
                        </tr>
                    </thead>
                    <tbody>
                        {rows.map(r => (
                            <tr key={r.key} className="align-top">
                                <td className={`sticky z-10 bg-white ${STICKY[0]} px-2 py-1.5 border-t border-gray-100`}>
                                    <span className="font-mono">{r.vehicle_number}</span>
                                    <span className="block text-[11px] text-gray-500">{r.site || 'Site?'}</span>
                                    {work.onNoItem.includes(r) && <span className="block text-[11px] text-red-600">On no bill item</span>}
                                </td>
                                <td className={`sticky z-10 bg-white ${STICKY[1]} px-2 py-1.5 border-t border-gray-100`}>
                                    <CustomSelect
                                        compact
                                        value={r.issue_category}
                                        onChange={v => onRow(r.key, { issue_category: v })}
                                        options={ISSUE_CATEGORIES.map(c => ({ value: c, label: c }))}
                                        placeholder="Pick"
                                        error={showErrors && !r.issue_category}
                                    />
                                    {showErrors && !r.issue_category && <span className="block text-[11px] text-red-600">Pick a category</span>}
                                </td>
                                <td className={`sticky z-10 bg-white ${STICKY[2]} px-2 py-1.5 border-t border-gray-100`}>
                                    <CustomSelect
                                        compact
                                        value={r.severity}
                                        onChange={v => onRow(r.key, { severity: v })}
                                        options={SEVERITIES.map(s => ({ value: s, label: s }))}
                                        placeholder="Pick"
                                        error={showErrors && !r.severity}
                                    />
                                    {showErrors && !r.severity && <span className="block text-[11px] text-red-600">Pick a severity</span>}
                                </td>
                                <td className={`sticky z-10 bg-white ${STICKY[3]} px-2 py-1.5 border-t border-gray-100`}>
                                    <input
                                        type="text"
                                        inputMode="numeric"
                                        value={r.odometer}
                                        onChange={e => onRow(r.key, { odometer: e.target.value })}
                                        placeholder="Optional"
                                        aria-label={`Odometer for ${r.vehicle_number}`}
                                        className={`w-full text-sm border rounded-md px-1.5 py-1 text-right focus:outline-none focus:ring-2 focus:ring-blue-500 ${odometerError(r.odometer) ? 'border-red-400' : 'border-gray-300'}`}
                                    />
                                    {odometerError(r.odometer) && <span className="block text-[11px] text-red-600">{odometerError(r.odometer)}</span>}
                                </td>
                                {items.map(line => {
                                    const it = byKey.get(line.key)
                                    const on = (line.vehicles ?? []).includes(r.key)
                                    const typedCell = line.qtyTyped?.[r.key] != null
                                    const q = it?.qty.get(r.key)
                                    return (
                                        <td key={line.key} className="px-2 py-1.5 text-right whitespace-nowrap border-t border-l border-gray-100">
                                            {on ? (
                                                <span className="inline-flex items-center gap-0.5">
                                                    <input
                                                        type="text"
                                                        inputMode="decimal"
                                                        value={typedCell ? line.qtyTyped[r.key] : (Number.isFinite(q) ? qtyText(q) : '')}
                                                        onChange={e => onCell(line.key, r.key, e.target.value)}
                                                        aria-label={`Quantity of ${it?.name ?? 'this bill item'} for ${r.vehicle_number}`}
                                                        className={`${QTY} ${typedCell ? 'border-gray-600 border-[1.5px]' : 'border-gray-300'}`}
                                                    />
                                                    <span className="text-[10px] text-gray-500 w-6 text-left">{it?.rule.unit}</span>
                                                    {typedCell ? (
                                                        <button type="button" onClick={() => onUntype(line.key, r.key)} title="Share evenly again" aria-label="Share evenly again" className="text-blue-600 hover:text-blue-800">
                                                            <ArrowUturnLeftIcon className="w-3.5 h-3.5" />
                                                        </button>
                                                    ) : <span className="w-3.5" />}
                                                    <button type="button" onClick={() => onToggle(line.key, r.key, false)} title="Take this vehicle out of this bill item" aria-label={`Take ${r.vehicle_number} out of ${it?.name ?? 'this bill item'}`} className="text-gray-400 hover:text-red-600">
                                                        <XMarkIcon className="w-3.5 h-3.5" />
                                                    </button>
                                                </span>
                                            ) : (
                                                <button type="button" onClick={() => onToggle(line.key, r.key, true)} className="border border-dashed border-gray-300 rounded-md px-2 py-0.5 text-[11px] text-gray-500 hover:text-blue-700 hover:border-blue-400">
                                                    + add
                                                </button>
                                            )}
                                        </td>
                                    )
                                })}
                                <td className="border-t border-l border-dashed border-gray-300 bg-gray-50" />
                            </tr>
                        ))}
                    </tbody>
                </table>
            </div>
            {rows.length === 0 && <p className="text-xs text-gray-400 italic">No vehicles yet — add them in Vehicles above.</p>}
            {newPartFor && (
                <div className="border border-gray-200 rounded-lg p-3">
                    <NewPartInlineForm
                        parts={parts}
                        withPictures={false}
                        onCreated={part => {
                            const fields = { partId: part.id, description: part.name, partCode: part.part_code ?? null, unit: part.unit ?? null }
                            if (newPartFor === 'new') onAddItem('part', fields)
                            else onPart(newPartFor, { ...fields, qtyTyped: {} })
                            setNewPartFor(null)
                        }}
                        onCancel={() => setNewPartFor(null)}
                    />
                </div>
            )}
        </div>
    )
}

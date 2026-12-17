import { useState } from 'react'
import { XMarkIcon, ArrowUturnLeftIcon, ChevronRightIcon } from '@heroicons/react/20/solid'
import CustomSelect from '../shared/CustomSelect'
import { lineBoxValue, lineTypeLabel } from '../../utils/invoiceLines'
import { gstRateOptions } from '../../constants/gstRates'
import { lineFractions, qtyText } from '../../utils/batchShares'
import { paiseToInput } from '../../utils/settlement'

const BOX = 'text-sm border rounded-md px-1.5 py-1 focus:outline-none focus:ring-2 focus:ring-blue-500'
const NUM = `${BOX} text-right tabular-nums no-spinner`
const GREY = 'block text-right tabular-nums text-gray-600 bg-gray-50 border border-gray-200 rounded-md px-1.5 py-1'
const GREY_TEXT = 'block text-left text-gray-700 bg-gray-50 border border-gray-200 rounded-md px-1.5 py-1'
// A share that can't be worked out (typed amounts over the line) shows as a dash, never below ₹0.
const money = v => (Number.isFinite(v) && v >= 0 ? (v / 100).toFixed(2) : '—')

/**
 * Bill items (MAIN-235, was "Bill lines"): one line per column of Quick create job cards,
 * in step with it. Type either the Amount before GST or the Line total as printed; the
 * other is worked out, with GST between them. The agreed discount's share of each line is
 * shown in grey. A line on several vehicles has one grey row per vehicle — its quantity and
 * its part of the line, split by quantity or typed (↺ splits again) — folded away until its
 * "N vehicles" is clicked (owner, 17 Dec 2026). A line with a typed vehicle amount says so
 * while folded.
 */
export default function BillItemsTable({ items, work, onItem, onRemove, onAmount, onUntypeAmount, rowName, showErrors, lineErrors }) {
    const [open, setOpen] = useState(() => new Set())
    const toggle = key => setOpen(prev => {
        const next = new Set(prev)
        if (next.has(key)) next.delete(key)
        else next.add(key)
        return next
    })
    const byKey = new Map(work.items.map(it => [it.line.key, it]))
    return (
        <div className="space-y-2">
            <p className="text-xs text-gray-500">
                The items and quantities come from Quick create job cards — the two stay in step, so a change in either shows in both.
                Once a line's amount is entered, it is split between its vehicles in the ratio of their part units (Part) or hours spent (Labour) from the grid;
                a vehicle's amount can still be typed in its row, and the rest is split again.
                Type <strong>either</strong> the Amount (before GST) <strong>or</strong> the Line total as printed (incl. GST): the other is worked out, GST in the middle.
                The discount agreed with the vendor is then spread over every line as the same % before GST (grey — worked out). Click a line's vehicles to see each vehicle's quantity and share, or to type a vehicle's amount.
            </p>
            <div className="overflow-x-auto">
                <table className="min-w-full text-sm">
                    <thead>
                        <tr className="text-[11px] text-gray-500 uppercase tracking-wide">
                            <th className="text-left font-medium py-1 px-1">Type</th>
                            <th className="text-left font-medium py-1 px-1">Particulars</th>
                            <th className="text-left font-medium py-1 px-1">Vehicles</th>
                            <th className="text-left font-medium py-1 px-1">HSN / SAC</th>
                            <th className="text-right font-medium py-1 px-1">Qty <span className="text-red-500">*</span></th>
                            <th className="text-right font-medium py-1 px-1">Amount before GST (₹) <span className="text-red-500">*</span></th>
                            <th className="text-left font-medium py-1 px-1">GST <span className="text-red-500">*</span></th>
                            <th className="text-right font-medium py-1 px-1">Line total as printed (₹) <span className="text-red-500">*</span></th>
                            <th className="text-right font-medium py-1 px-1">Agreed disc %</th>
                            <th className="text-right font-medium py-1 px-1">Discount (₹)</th>
                            <th className="text-right font-medium py-1 px-1">After discount (₹)</th>
                            <th />
                        </tr>
                    </thead>
                    <tbody>
                        {items.map((line, i) => {
                            const it = byKey.get(line.key)
                            const fin = it?.final
                            const printed = it?.printed
                            const e = lineErrors(i)
                            const pct = fin && printed && printed.before > 0 ? (fin.agreed * 100 / printed.before).toFixed(2) : ''
                            const keys = it?.keys ?? []
                            const fractions = it && printed ? lineFractions({
                                printed: printed.before,
                                amounts: it.amounts,
                                qty: Object.fromEntries(keys.map(k => [k, it.qty.get(k) ?? 0])),
                            }, keys) : new Map()
                            return [
                                <tr key={line.key} className="align-top border-t border-gray-100">
                                    <td className="py-1.5 px-1 w-20"><span className={GREY_TEXT}>{lineTypeLabel(line.type)}</span></td>
                                    <td className="py-1.5 px-1 min-w-[10rem]"><span className={GREY_TEXT}>{it?.name ?? line.description}</span></td>
                                    <td className={`py-1.5 px-1 whitespace-nowrap text-xs pt-2.5 ${keys.length === 0 ? 'text-red-600' : 'text-gray-700'}`}>
                                        {keys.length === 0 ? 'None yet' : keys.length === 1 ? rowName(keys[0]) : (
                                            <button
                                                type="button"
                                                onClick={() => toggle(line.key)}
                                                aria-expanded={open.has(line.key)}
                                                title={open.has(line.key) ? 'Hide each vehicle\'s share' : 'Show each vehicle\'s share'}
                                                className="inline-flex items-center gap-0.5 text-blue-700 hover:underline"
                                            >
                                                <ChevronRightIcon className={`w-4 h-4 transition-transform ${open.has(line.key) ? 'rotate-90' : ''}`} />
                                                {keys.length} vehicles
                                                {!open.has(line.key) && keys.some(k => line.amountTyped?.[k] != null) && (
                                                    <span className="ml-1 text-gray-500 no-underline">· amount typed</span>
                                                )}
                                            </button>
                                        )}
                                    </td>
                                    <td className="py-1.5 px-1 w-24">
                                        <input type="text" maxLength={20} value={line.hsn} onChange={ev => onItem(line.key, { hsn: ev.target.value })} placeholder="Optional" aria-label="HSN or SAC" className={`${BOX} w-full border-gray-300`} />
                                    </td>
                                    <td className="py-1.5 px-1 whitespace-nowrap">
                                        <span className="inline-flex items-center gap-1">
                                            <input type="text" inputMode="decimal" value={line.quantity} onChange={ev => onItem(line.key, { quantity: ev.target.value })} aria-label="Qty" className={`${NUM} w-16 ${showErrors && e.quantity ? 'border-red-400' : 'border-gray-300'}`} />
                                            <span className="text-[11px] text-gray-500 w-6">{it?.rule.unit}</span>
                                        </span>
                                    </td>
                                    <td className="py-1.5 px-1 w-28">
                                        <input type="text" inputMode="decimal" value={lineBoxValue(line, 'amount')} onChange={ev => onItem(line.key, { amount: ev.target.value })} placeholder="0.00" aria-label={`Amount before GST of ${it?.name ?? 'this line'}`} className={`${NUM} w-full ${showErrors && e.amount ? 'border-red-400' : 'border-gray-300'}`} />
                                    </td>
                                    <td className="py-1.5 px-1 w-20">
                                        <CustomSelect compact value={String(Number(line.gstRate))} onChange={gstRate => onItem(line.key, { gstRate })} options={gstRateOptions(line.gstRate)} />
                                    </td>
                                    <td className="py-1.5 px-1 w-28">
                                        <input type="text" inputMode="decimal" value={lineBoxValue(line, 'total')} onChange={ev => onItem(line.key, { total: ev.target.value })} placeholder="0.00" aria-label={`Line total as printed of ${it?.name ?? 'this line'}`} className={`${NUM} w-full font-medium ${showErrors && e.total ? 'border-red-400' : 'border-gray-300'}`} />
                                    </td>
                                    <td className="py-1.5 px-1 w-20"><span className={GREY}>{pct || '—'}</span></td>
                                    <td className="py-1.5 px-1 w-24"><span className={GREY}>{fin ? paiseToInput(fin.agreed) : '—'}</span></td>
                                    <td className="py-1.5 px-1 w-28"><span className={GREY}>{fin ? paiseToInput(fin.total) : '—'}</span></td>
                                    <td className="py-1.5 px-1">
                                        <button type="button" onClick={() => onRemove(line.key)} title="Remove this line — its column in Quick create job cards goes too" aria-label={`Remove ${it?.name ?? 'this line'}`} className="pt-1 text-gray-400 hover:text-red-600">
                                            <XMarkIcon className="w-4 h-4" />
                                        </button>
                                    </td>
                                </tr>,
                                (it?.amountProblem || (showErrors && Object.keys(e).length > 0)) && (
                                    <tr key={`${line.key}-err`}>
                                        <td colSpan={12} className="px-1 pb-1 text-xs text-red-600">
                                            {[it?.amountProblem, showErrors && Object.keys(e).length > 0 ? `${it?.name ?? 'This line'}: ${Object.values(e).join(' · ')}` : null].filter(Boolean).join(' ')}
                                        </td>
                                    </tr>
                                ),
                                ...(keys.length > 1 && open.has(line.key) ? keys.map(k => {
                                    const f = fractions.get(k) ?? 0
                                    const typed = line.amountTyped?.[k] != null
                                    const q = it.qty.get(k)
                                    return (
                                        <tr key={`${line.key}-${k}`} className="bg-gray-50 text-xs text-gray-600">
                                            <td /><td />
                                            <td className="py-1 px-1 pl-3 font-mono whitespace-nowrap">↳ {rowName(k)}</td>
                                            <td />
                                            <td className="py-1 px-1 text-right whitespace-nowrap">{Number.isFinite(q) ? `${qtyText(q)} ${it.rule.unit}` : '—'}</td>
                                            <td className="py-1 px-1">
                                                <span className="inline-flex items-center gap-0.5 w-full">
                                                    <input
                                                        type="text"
                                                        inputMode="decimal"
                                                        value={typed ? line.amountTyped[k] : (printed && f >= 0 ? money(printed.before * f) : '')}
                                                        onChange={ev => onAmount(line.key, k, ev.target.value)}
                                                        aria-label={`Amount for ${rowName(k)}`}
                                                        className={`${NUM} w-full text-xs py-0.5 ${typed ? 'border-gray-600 border-[1.5px]' : 'border-gray-300'}`}
                                                    />
                                                    {typed && (
                                                        <button type="button" onClick={() => onUntypeAmount(line.key, k)} title="Split by units or hours again" aria-label="Split by units or hours again" className="text-blue-600 hover:text-blue-800">
                                                            <ArrowUturnLeftIcon className="w-3.5 h-3.5" />
                                                        </button>
                                                    )}
                                                </span>
                                            </td>
                                            <td className="py-1 px-1">{Number(line.gstRate)}%</td>
                                            <td className="py-1 px-1 text-right tabular-nums">{printed ? money(printed.total * f) : ''}</td>
                                            <td />
                                            <td className="py-1 px-1 text-right tabular-nums">{fin ? money(fin.agreed * f) : ''}</td>
                                            <td className="py-1 px-1 text-right tabular-nums">{fin ? money(fin.total * f) : ''}</td>
                                            <td />
                                        </tr>
                                    )
                                }) : []),
                            ]
                        })}
                    </tbody>
                </table>
            </div>
            {items.length === 0 && <p className={`text-xs ${showErrors ? 'text-red-600' : 'text-gray-400 italic'}`}>No bill items yet — add them in the empty column at the end of Quick create job cards.</p>}
            <p className="text-xs text-gray-500">
                Add a line by typing in the empty column at the end of the grid above. Qty and its unit come from Set total in the grid (hours for Labour, the part's unit for a Part, a count for Other). A Part line records what the supplier fitted — it does not change our stock.
            </p>
        </div>
    )
}

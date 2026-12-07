import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import * as XLSX from 'xlsx'
import DataTable, { ActiveFilters, ColumnsButton, ListSearch } from '../shared/table/DataTable'
import FormulaTip from '../shared/FormulaTip'
import { SupplierName } from '../shared/CodeName'
import { usePartHistory } from '../../hooks/usePartHistory'
import { useLocalList } from '../../hooks/useLocalList'
import { AUDIT_REASON_LABELS } from '../../hooks/useStockAudits'
import { istToday } from '../../utils/maintenanceCost'
import { formatPartCode } from '../../utils/codeLabels'
import {
    HISTORY_TYPES, SHORTCUT_TYPES, HISTORY_FIELDS, PERIOD_PRESETS, STOCK_AFTER_HIDDEN_NOTE,
    historySearch, isNarrowed, presetRange, presetOf, stockAtStart, supplierColours, pricePoints,
    priceLegend, priceTiles, priceChart, fmtChange, fmtPrice, fmtQty, dayLabel, rowDateLabel,
    rowReference, rowWorkshop, rowCompany, typeLabel, historyExportRows,
} from '../../utils/partHistory'

const REF_OPTIONS = { reasonLabels: AUDIT_REASON_LABELS }

/**
 * The Part page's History tab (MAIN-197): a period, the price tiles, one dot per purchase,
 * and "Purchases and use" — every row that moved the part's stock, newest first, on the
 * shared list controls. The period is the list's date range, so it lives in the address.
 */
export default function PartHistoryTab({ part }) {
    const today = istToday()
    const defaults = useMemo(
        () => Object.freeze({ sort: 'order', dir: 'desc', from: presetRange('12m', today).start, to: today }),
        [today],
    )
    const options = useMemo(() => ({
        fields: HISTORY_FIELDS,
        dateField: r => r._day,
        search: r => historySearch(r, REF_OPTIONS),
    }), [])

    const { data, isLoading, error } = usePartHistory(part.id)
    const history = useMemo(() => data?.rows ?? [], [data])
    const { list, rows, total, all: matching } = useLocalList(history, defaults, options)
    const { from, to } = list.state
    const unit = part.unit || 'unit'

    const colours = useMemo(() => supplierColours(history), [history])
    const points = useMemo(() => pricePoints(history, from, to, colours), [history, from, to, colours])
    const tiles = useMemo(() => priceTiles(history, from, to), [history, from, to])
    // While the history loads the tiles say so, rather than "No purchase in this period".
    const none = isLoading ? 'Loading…' : 'No purchase in this period'
    const narrowed = isNarrowed(list.state)
    const opening = stockAtStart(history, from)

    const columns = useMemo(() => buildColumns(unit, narrowed), [unit, narrowed])
    const defaultKeys = useMemo(() => columns.map(c => c.key), [columns])
    const [visibleKeys, setVisibleKeys] = useState(null)
    const shown = columns.filter(c => (visibleKeys ?? defaultKeys).includes(c.key))

    if (error) {
        return <p className="p-8 text-center text-sm text-red-600">The history could not be loaded: {error.message}</p>
    }

    const exportRows = () => {
        const wb = XLSX.utils.book_new()
        const sheet = XLSX.utils.json_to_sheet(historyExportRows(matching, { unit: part.unit, narrowed, reasonLabels: AUDIT_REASON_LABELS }))
        XLSX.utils.book_append_sheet(wb, sheet, 'Purchases and use')
        XLSX.writeFile(wb, `${formatPartCode(part.part_code) || 'part'}_history_${from || 'start'}_to_${to || today}.xlsx`)
    }

    return (
        <div className="space-y-5">
            <PeriodPicker from={from} to={to} today={today} onChange={list.setDateRange} />

            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
                <PriceTile
                    label="Latest price"
                    value={tiles.latest ? fmtPrice(tiles.latest.price) : '—'}
                    note={tiles.latest ? `per ${unit}, incl. GST · ${dayLabel(tiles.latest.day)}` : none}
                    tip={`The price per ${unit} on the latest purchase in the period: (quantity × price − discount) × (1 + GST %) ÷ quantity.`}
                />
                <PriceTile
                    label="Change in period"
                    value={fmtChange(tiles.change)}
                    tone={tiles.change > 0 ? 'text-orange-700' : tiles.change < 0 ? 'text-green-700' : 'text-gray-900'}
                    note={isLoading ? 'Loading…' : tiles.change === null ? 'Needs two purchases in the period' : 'first to latest purchase'}
                    tip={tiles.change === null
                        ? 'The change from the first purchase in the period to the latest. With fewer than two purchases there is nothing to compare.'
                        : `(latest price − first price) ÷ first price. First: ${fmtPrice(points[0].price)} on ${dayLabel(points[0].day)}. Latest: ${fmtPrice(tiles.latest.price)} on ${dayLabel(tiles.latest.day)}.`}
                />
                <PriceTile
                    label="Lowest"
                    value={tiles.lowest ? fmtPrice(tiles.lowest.price) : '—'}
                    note={tiles.lowest ? `${tiles.lowest.supplier} · ${dayLabel(tiles.lowest.day)}` : none}
                />
                <PriceTile
                    label="Highest"
                    value={tiles.highest ? fmtPrice(tiles.highest.price) : '—'}
                    note={tiles.highest ? `${tiles.highest.supplier} · ${dayLabel(tiles.highest.day)}` : none}
                />
                <PriceTile
                    label="Bought"
                    value={`${fmtQty(tiles.bought)} ${unit}`}
                    note={`on ${tiles.purchases} purchase${tiles.purchases === 1 ? '' : 's'}`}
                    tip={`Every quantity bought in the period, on ${tiles.purchases} purchase invoice${tiles.purchases === 1 ? '' : 's'}.${tiles.unpriced > 0
                        ? ` ${tiles.unpriced} line${tiles.unpriced === 1 ? ' was' : 's were'} entered at ₹0: counted here, but left out of the prices and the graph.` : ''}`}
                />
            </div>

            <PriceGraph points={points} from={from} to={to} unit={unit} loading={isLoading} everBought={colours.size > 0} />

            <section className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-3">
                    <h2 className="text-base font-semibold text-gray-900">Purchases and use</h2>
                    <div className="flex flex-wrap items-center gap-2">
                        <ColumnsButton columns={columns} visibleKeys={visibleKeys ?? defaultKeys} onChange={setVisibleKeys} defaultKeys={defaultKeys} />
                        <button type="button" onClick={exportRows} disabled={matching.length === 0}
                            className="inline-flex items-center px-3.5 min-h-[44px] text-sm text-gray-700 border border-gray-300 rounded-lg bg-white hover:bg-gray-50 disabled:opacity-50">
                            Export to Excel
                        </button>
                    </div>
                </div>

                <TypeShortcuts list={list} />

                <ListSearch list={list} placeholder="Search reference, vehicle, supplier, workshop…" />
                <ActiveFilters list={list} columns={columns} defaults={defaults} />

                <DataTable
                    list={list}
                    columns={shown}
                    rows={rows}
                    total={total}
                    loading={isLoading}
                    emptyText={history.length === 0
                        ? 'Nothing has moved this part’s stock yet.'
                        : narrowed ? 'Nothing matches these filters.' : 'Nothing moved this part’s stock in this period.'}
                />

                <div className="text-xs text-gray-600 space-y-1">
                    <p>
                        Stock after is the stock across all workshops and both companies once that row had happened.
                        It counts from the part&rsquo;s first row, so the period does not change it.
                        {from && !isLoading && <> Stock at the start of the period ({dayLabel(from)}): <span className="font-semibold text-gray-900">{fmtQty(opening)} {unit}</span>.</>}
                    </p>
                    {narrowed && <p>{STOCK_AFTER_HIDDEN_NOTE}</p>}
                    <p>A purchase is dated by its invoice date. Export to Excel gives every row matching the period, filters and search, not just this page.</p>
                </div>
            </section>
        </div>
    )
}

function buildColumns(unit, narrowed) {
    const top = 'align-top whitespace-nowrap'
    return [
        {
            key: 'date', label: 'Date', sortKey: 'order', sortLabels: ['Oldest first', 'Newest first'],
            filter: 'date', filterKey: 'day', cellClassName: `${top} text-gray-600`,
            render: r => rowDateLabel(r),
        },
        {
            key: 'kind', label: 'Type', sortKey: 'kind', filter: 'values', formatValue: typeLabel, cellClassName: top,
            render: r => (
                <span className={`inline-block text-xs font-medium rounded-full px-2 py-0.5 ${HISTORY_TYPES[r.kind]?.className ?? ''}`}>
                    {typeLabel(r.kind)}
                </span>
            ),
        },
        {
            key: 'reference', label: 'Reference', sortKey: 'reference', cellClassName: 'align-top',
            render: r => {
                const ref = rowReference(r, REF_OPTIONS)
                return (
                    <>
                        {ref.href
                            ? <Link to={ref.href} className="font-medium text-blue-700 hover:underline whitespace-nowrap">{ref.text}</Link>
                            : <span className="font-medium text-gray-900 whitespace-nowrap">{ref.text}</span>}
                        {ref.note && <span className="block text-xs text-gray-600 min-w-[6rem] max-w-xs">{ref.note}</span>}
                    </>
                )
            },
        },
        {
            key: 'who', label: 'Vehicle / Supplier', sortKey: 'who', filter: 'values', blankLabel: '—', cellClassName: 'align-top',
            render: r => {
                if (r.kind === 'purchase') return <SupplierName name={r.supplier_name} number={r.supplier_number} />
                if (r.vehicle_number) {
                    return <Link to={`/vehicles/${encodeURIComponent(r.vehicle_number)}`} className="font-mono text-blue-700 hover:underline">{r.vehicle_number}</Link>
                }
                return <span className="text-gray-400">—</span>
            },
        },
        {
            key: 'workshop', label: 'Workshop', sortKey: 'workshop', filter: 'values', blankLabel: 'All workshops', cellClassName: 'align-top text-gray-700',
            render: r => rowWorkshop(r) ?? <span className="text-gray-500" title="Opening stock is not held per workshop">All workshops</span>,
        },
        {
            key: 'company', label: 'Company', sortKey: 'company', filter: 'values', cellClassName: 'align-top text-gray-700',
            render: r => rowCompany(r) ?? <span className="text-gray-400">—</span>,
        },
        {
            key: 'qty_in', label: 'In', sortKey: 'qty_in', filter: 'number', align: 'right',
            headerClassName: '!px-2', cellClassName: `${top} !px-2 tabular-nums font-medium text-green-700`,
            render: r => (r.qty_in > 0 ? fmtQty(r.qty_in) : ''),
        },
        {
            key: 'qty_out', label: 'Out', sortKey: 'qty_out', filter: 'number', align: 'right',
            headerClassName: '!px-2', cellClassName: `${top} !px-2 tabular-nums font-medium text-red-700`,
            render: r => (r.qty_out > 0 ? fmtQty(r.qty_out) : ''),
        },
        {
            key: 'unit_cost', label: `Cost / ${unit}`, sortKey: 'unit_cost', filter: 'number', align: 'right',
            formatValue: v => fmtPrice(v), cellClassName: `${top} tabular-nums`,
            render: r => {
                if (r.unit_cost !== null) return fmtPrice(r.unit_cost)
                if (r.kind === 'used' || r.kind === 'returned') return <span className="text-xs text-gray-500">Price missing</span>
                return ''
            },
        },
        {
            key: 'stock_after', label: 'Stock after', align: 'right', cellClassName: `${top} tabular-nums text-gray-700`,
            render: r => (narrowed ? <span className="text-gray-400" title={STOCK_AFTER_HIDDEN_NOTE}>—</span> : fmtQty(r.stock_after)),
        },
    ]
}

// ---------------------------------------------------------------------------
// Period
// ---------------------------------------------------------------------------

function PeriodPicker({ from, to, today, onChange }) {
    const preset = presetOf(from, to, today)
    const [customOpen, setCustomOpen] = useState(false)
    const custom = preset === 'custom' || customOpen
    const pill = on => `px-3.5 min-h-[40px] rounded-full border text-sm ${on
        ? 'bg-blue-700 border-blue-700 text-white'
        : 'bg-white border-gray-300 text-gray-700 hover:bg-gray-50'}`
    return (
        <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Period">
            <span className="text-sm text-gray-600 mr-1">Period</span>
            {PERIOD_PRESETS.map(p => (
                <button key={p.value} type="button" aria-pressed={!custom && preset === p.value} className={pill(!custom && preset === p.value)}
                    onClick={() => { setCustomOpen(false); onChange(presetRange(p.value, today)) }}>
                    {p.label}
                </button>
            ))}
            <button type="button" aria-pressed={custom} className={pill(custom)} onClick={() => setCustomOpen(true)}>Custom…</button>
            {custom && (
                <span className="flex flex-wrap items-center gap-2 text-sm text-gray-600">
                    <label className="flex items-center gap-1.5">From
                        <input type="date" value={from} max={to || today}
                            onChange={e => onChange({ start: e.target.value, end: to })}
                            className="min-h-[40px] border border-gray-300 rounded-lg px-2 focus:outline-none focus:ring-2 focus:ring-blue-500" />
                    </label>
                    <label className="flex items-center gap-1.5">To
                        <input type="date" value={to} min={from || undefined} max={today}
                            onChange={e => onChange({ start: from, end: e.target.value })}
                            className="min-h-[40px] border border-gray-300 rounded-lg px-2 focus:outline-none focus:ring-2 focus:ring-blue-500" />
                    </label>
                    <span className="text-xs text-gray-500">Leave From empty to start at the part&rsquo;s first row.</span>
                </span>
            )}
        </div>
    )
}

// ---------------------------------------------------------------------------
// Tiles
// ---------------------------------------------------------------------------

function PriceTile({ label, value, note, tip, tone = 'text-gray-900' }) {
    return (
        <div className="bg-white rounded-xl border border-gray-200 p-4">
            <div className="flex items-start justify-between gap-2">
                <span className="text-xs text-gray-600">{label}</span>
                {tip && <FormulaTip text={tip} />}
            </div>
            <div className={`text-xl font-semibold mt-1 tabular-nums ${tone}`}>{value}</div>
            <div className="text-xs text-gray-600 mt-1 break-words">{note}</div>
        </div>
    )
}

// ---------------------------------------------------------------------------
// Shortcuts by type
// ---------------------------------------------------------------------------

function TypeShortcuts({ list }) {
    const counts = new Map(list.facet('kind').map(f => [f.value, f.n]))
    const all = [...counts.values()].reduce((a, b) => a + b, 0)
    const picked = list.state.filters.kind?.values
    const only = picked?.length === 1 ? picked[0] : null
    const btn = on => `inline-flex items-center gap-1.5 px-3 min-h-[40px] rounded-lg border text-sm ${on
        ? 'border-blue-600 bg-blue-50 text-blue-800'
        : 'border-gray-300 bg-white text-gray-700 hover:bg-gray-50'}`
    return (
        <div className="flex flex-wrap gap-2" role="group" aria-label="Show one type">
            <button type="button" aria-pressed={!picked} className={btn(!picked)} onClick={() => list.setFilter('kind', null)}>
                All <span className="font-semibold">{all}</span>
            </button>
            {SHORTCUT_TYPES.filter(k => k !== 'opening' || counts.get(k)).map(k => (
                <button key={k} type="button" aria-pressed={only === k} className={btn(only === k)}
                    onClick={() => list.setFilter('kind', only === k ? null : { values: [k] })}>
                    {typeLabel(k)} <span className="font-semibold">{counts.get(k) ?? 0}</span>
                </button>
            ))}
        </div>
    )
}

// ---------------------------------------------------------------------------
// Price graph
// ---------------------------------------------------------------------------

function PriceGraph({ points, from, to, unit, loading, everBought }) {
    const chart = useMemo(() => priceChart(points, from, to), [points, from, to])
    const legend = useMemo(() => priceLegend(points), [points])
    const [activeId, setActiveId] = useState(null)
    const active = chart.points.find(p => p.id === activeId) ?? null
    const path = chart.points.map((p, i) => `${i ? 'L' : 'M'}${(p.x * 10).toFixed(1)} ${(p.y * 10).toFixed(1)}`).join(' ')

    return (
        <section className="bg-white rounded-xl border border-gray-200 p-4 sm:p-5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
                <h2 className="text-base font-semibold text-gray-900">Price per {unit}, incl. GST — each purchase</h2>
                <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-gray-700" aria-label="Suppliers">
                    {legend.map(l => (
                        <li key={l.label} className="inline-flex items-center gap-1.5">
                            <span className="w-2.5 h-2.5 rounded-full" style={{ background: l.colour }} aria-hidden="true" />
                            {l.label}
                        </li>
                    ))}
                </ul>
            </div>

            {chart.points.length === 0 ? (
                <p className="py-10 text-center text-sm text-gray-600">
                    {loading ? 'Loading…'
                        : everBought ? 'No purchases in this period. Choose a longer period to see earlier prices.'
                        : 'No purchase of this part has been recorded in the app, so there is no price to show.'}
                </p>
            ) : (
                <>
                    <div className="flex gap-2">
                        <div className="w-16 h-64 flex flex-col justify-between text-[11px] text-gray-600 text-right tabular-nums" aria-hidden="true">
                            {chart.ticks.map((t, i) => <span key={i}>{fmtPrice(t)}</span>)}
                        </div>
                        <div className="relative flex-1 h-64 border-l border-b border-gray-300" onMouseLeave={() => setActiveId(null)}>
                            {[25, 50, 75].map(y => (
                                <div key={y} className="absolute inset-x-0 border-t border-dashed border-gray-200" style={{ top: `${y}%` }} />
                            ))}
                            <svg viewBox="0 0 1000 1000" preserveAspectRatio="none" className="absolute inset-0 w-full h-full" aria-hidden="true">
                                <path d={path} fill="none" stroke="#9ca3af" strokeWidth="2" vectorEffect="non-scaling-stroke" />
                            </svg>
                            {chart.points.map(p => {
                                const on = p.id === activeId
                                return (
                                    <button
                                        key={p.id}
                                        type="button"
                                        aria-label={`${dayLabel(p.day)}, PI-${p.purchaseNumber}, ${p.supplier}, ${fmtQty(p.quantity)} ${unit}, ${fmtPrice(p.price)} per ${unit}`}
                                        onMouseEnter={() => setActiveId(p.id)}
                                        onFocus={() => setActiveId(p.id)}
                                        onBlur={() => setActiveId(null)}
                                        onClick={() => setActiveId(p.id)}
                                        className="absolute rounded-full border-2 border-white p-0 focus:outline-none focus:ring-2 focus:ring-blue-500"
                                        style={{
                                            left: `${p.x}%`, top: `${p.y}%`,
                                            width: on ? 16 : 12, height: on ? 16 : 12,
                                            marginLeft: on ? -8 : -6, marginTop: on ? -8 : -6,
                                            background: p.colour, boxShadow: `0 0 0 1px ${p.colour}`,
                                        }}
                                    />
                                )
                            })}
                            {active && (
                                <div
                                    role="status"
                                    className="absolute z-10 bg-gray-900 text-white rounded-lg px-2.5 py-2 text-xs leading-5 whitespace-nowrap pointer-events-none"
                                    style={{
                                        left: `${active.x}%`, top: `${active.y}%`,
                                        transform: `translate(${active.x > 70 ? '-100%' : active.x < 15 ? '0' : '-50%'}, ${active.y < 30 ? '14px' : 'calc(-100% - 12px)'})`,
                                    }}
                                >
                                    <div className="font-semibold">{fmtPrice(active.price)} / {unit}</div>
                                    <div>{dayLabel(active.day)} · PI-{active.purchaseNumber}</div>
                                    <div>{active.supplier} · {fmtQty(active.quantity)} {unit}</div>
                                </div>
                            )}
                        </div>
                    </div>
                    <div className="flex justify-between ml-[4.5rem] text-[11px] text-gray-600" aria-hidden="true">
                        {chart.axis.map((label, i) => <span key={i}>{label}</span>)}
                    </div>
                    <p className="text-xs text-gray-600">
                        One dot per purchase line, placed on its invoice date. Hover over or tap a dot for its purchase.
                    </p>
                </>
            )}
        </section>
    )
}

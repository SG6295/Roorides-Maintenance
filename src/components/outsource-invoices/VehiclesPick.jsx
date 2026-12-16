import { useEffect, useMemo, useRef, useState } from 'react'
import { CheckIcon, MagnifyingGlassIcon } from '@heroicons/react/24/outline'

/**
 * The vehicles a multi-vehicle invoice's bill line is for (MAIN-234): chips of the picked
 * vehicles, and a list to tick them in, with "All vehicles on this invoice" on top. Picking
 * a vehicle not yet on the invoice adds its row to Vehicles and work below.
 *
 * `vehicles` comes from the page:
 *   options(line)   — [{ value, label, badge?, disabled? }]: a row key for a vehicle already
 *                     on the invoice (one per type of work), or 'veh:<registration>' for one
 *                     not yet on it
 *   labelOf(key)    — a row key as the chip shows it ("KA51AH1037 · Puncture")
 *   resolve(value)  — the row key a picked option stands for, adding the row when needed
 * `onChange({ vehicles, allVehicles })` sets the line.
 */
export const ALL_VEHICLES = '__all__'

export default function VehiclesPick({ line, vehicles, error = false, onChange }) {
    const [open, setOpen] = useState(false)
    const [query, setQuery] = useState('')
    const ref = useRef(null)
    const searchRef = useRef(null)

    useEffect(() => {
        const close = e => {
            if (ref.current && !ref.current.contains(e.target)) {
                setOpen(false)
                setQuery('')
            }
        }
        const escape = e => {
            if (e.key === 'Escape') {
                setOpen(false)
                setQuery('')
            }
        }
        document.addEventListener('mousedown', close)
        document.addEventListener('keydown', escape)
        return () => {
            document.removeEventListener('mousedown', close)
            document.removeEventListener('keydown', escape)
        }
    }, [])
    useEffect(() => {
        if (open) searchRef.current?.focus()
    }, [open])

    const picked = useMemo(() => new Set(line.vehicles ?? []), [line.vehicles])
    const options = vehicles.options(line)
    const shown = query.trim()
        ? options.filter(o => `${o.label} ${o.badge ?? ''}`.toLowerCase().includes(query.trim().toLowerCase()))
        : options

    const toggle = value => {
        if (value === ALL_VEHICLES) {
            onChange({ allVehicles: !line.allVehicles, vehicles: [] })
            return
        }
        const key = vehicles.resolve(value)
        if (!key) return
        const next = new Set(line.allVehicles ? [] : picked)
        if (next.has(key)) next.delete(key)
        else next.add(key)
        onChange({ allVehicles: false, vehicles: [...next] })
    }
    const unpick = key => onChange({ allVehicles: false, vehicles: [...picked].filter(k => k !== key) })

    const chips = line.allVehicles ? [{ key: ALL_VEHICLES, label: 'All vehicles' }] : [...picked].map(k => ({ key: k, label: vehicles.labelOf(k) }))
    // The box stays one line high, so the list under it doesn't move while ticking: the first
    // vehicle as a chip, the rest counted (all of them named on mouse-over).
    const shownChips = chips.slice(0, 1)
    const more = chips.length - shownChips.length

    return (
        <div className="relative" ref={ref}>
            <button
                type="button"
                onClick={() => setOpen(o => !o)}
                aria-label="Vehicles this line is for"
                title={chips.map(c => c.label).join(', ') || undefined}
                className={`w-full h-[34px] flex flex-nowrap items-center gap-1 overflow-hidden text-left text-sm border rounded-lg px-1.5 py-1 bg-white hover:bg-gray-50 focus:outline-none focus:ring-2 focus:ring-blue-500 ${error ? 'border-red-400' : 'border-gray-300'}`}
            >
                {chips.length === 0 && <span className="px-0.5 text-gray-400">Pick…</span>}
                {shownChips.map(c => (
                    <span key={c.key} title={c.label} className="inline-flex min-w-0 max-w-full items-center gap-0.5 rounded bg-blue-50 text-blue-800 text-xs px-1.5 py-0.5 font-mono whitespace-nowrap">
                        {/* One line, cut short: a second type of work can make the label long. */}
                        <span className="truncate">{c.label}</span>
                        <span
                            role="button"
                            tabIndex={-1}
                            aria-label={`Remove ${c.label}`}
                            onClick={e => { e.stopPropagation(); c.key === ALL_VEHICLES ? toggle(ALL_VEHICLES) : unpick(c.key) }}
                            className="ml-0.5 text-blue-500 hover:text-red-600 cursor-pointer"
                        >
                            ×
                        </span>
                    </span>
                ))}
                {more > 0 && <span className="shrink-0 text-xs text-gray-600 whitespace-nowrap">+{more}</span>}
            </button>
            {open && (
                <div className="absolute left-0 mt-1 w-72 bg-white rounded-lg shadow-lg border border-gray-200 z-30">
                    <div className="relative border-b border-gray-100 p-2">
                        <MagnifyingGlassIcon className="pointer-events-none absolute left-4 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" />
                        <input
                            ref={searchRef}
                            type="text"
                            value={query}
                            onChange={e => setQuery(e.target.value)}
                            placeholder="Registration number…"
                            autoComplete="off"
                            className="w-full rounded border border-gray-300 py-1.5 pl-8 pr-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
                        />
                    </div>
                    <div className="p-1 max-h-72 overflow-y-auto">
                        <Row label="All vehicles on this invoice" checked={!!line.allVehicles} onClick={() => toggle(ALL_VEHICLES)} strong />
                        <div className="my-1 border-t border-gray-200" />
                        {shown.length === 0 && <p className="px-3 py-2 text-sm text-gray-500">No matches.</p>}
                        {shown.map(o => {
                            const key = o.value.startsWith('veh:') ? null : o.value
                            return (
                                <Row
                                    key={o.value}
                                    label={o.label}
                                    badge={o.badge}
                                    disabled={o.disabled}
                                    checked={!line.allVehicles && key != null && picked.has(key)}
                                    onClick={() => !o.disabled && toggle(o.value)}
                                />
                            )
                        })}
                    </div>
                </div>
            )}
        </div>
    )
}

function Row({ label, badge, checked, disabled = false, strong = false, onClick }) {
    return (
        <button
            type="button"
            role="menuitemcheckbox"
            aria-checked={checked}
            disabled={disabled}
            onClick={onClick}
            className={`w-full flex items-center gap-2.5 text-left px-3 py-2 text-sm rounded transition-colors ${
                disabled ? 'text-gray-400 cursor-not-allowed' : 'hover:bg-gray-100'
            } ${checked ? 'text-blue-700 font-medium' : strong ? 'text-gray-900 font-medium' : 'text-gray-700'}`}
        >
            <span className={`flex h-4 w-4 flex-shrink-0 items-center justify-center rounded border ${checked ? 'border-blue-600 bg-blue-600' : 'border-gray-300 bg-white'}`}>
                {checked && <CheckIcon className="h-3 w-3 text-white" strokeWidth={3} />}
            </span>
            <span className={strong ? '' : 'font-mono'}>{label}</span>
            {badge && <span className="ml-auto text-xs text-gray-500 truncate">{badge}</span>}
        </button>
    )
}

import { useState } from 'react'
import { XMarkIcon } from '@heroicons/react/20/solid'
import CustomSelect from '../shared/CustomSelect'
import { isUnassignedVehicle, unassignedVehicleMessage, companyLabel, companyShortLabel } from '../../constants/vehicleCompanies'

// Registration numbers are matched ignoring capitals, spaces and hyphens.
const normal = s => String(s ?? '').toUpperCase().replace(/[\s-]/g, '')

/**
 * The Vehicles section of a multi-vehicle invoice (MAIN-235): every vehicle on the bill,
 * picked once, with its site. Only active vehicles of the Billed to company are offered.
 * Type a number and press Enter, or several separated by commas; matching vehicles are
 * listed under the box while typing.
 */
export default function VehiclesSection({
    rows, vehicles, billedTo, onAdd, onRemove, onSite, onWorkshop, siteOptionsFor, ownSites,
    workshopNeed, workshops, wrongCompany, companyOf, unassigned, showErrors,
}) {
    const [text, setText] = useState('')
    const [notFound, setNotFound] = useState([])
    const onInvoice = new Set(rows.map(r => r.vehicle_number))
    const offered = vehicles.filter(v => !isUnassignedVehicle(v) && v.company === billedTo && !onInvoice.has(v.registration_number))
    const byNormal = new Map(offered.map(v => [normal(v.registration_number), v]))
    const typed = normal(text.split(/[,\n]/).pop())
    const suggestions = typed.length >= 2 ? offered.filter(v => normal(v.registration_number).includes(typed)).slice(0, 8) : []

    const add = regs => {
        const missing = []
        const found = []
        for (const raw of regs) {
            const n = normal(raw)
            if (!n) continue
            const v = byNormal.get(n)
            if (v) found.push(v.registration_number)
            else if (![...onInvoice].some(r => normal(r) === n)) missing.push(raw.trim().toUpperCase())
        }
        if (found.length) onAdd([...new Set(found)])
        setNotFound(missing)
        setText('')
    }

    return (
        <div className="space-y-3">
            <p className="text-xs text-gray-500">
                Pick every vehicle on the bill first. Only {billedTo ? companyLabel(billedTo) : 'the Billed to company\'s'} vehicles are offered{billedTo ? ' (the Billed to company)' : ''}. Site is filled in when the vehicle has one site; pick it when it has several.
            </p>
            <div className="relative sm:w-[26rem]">
                <input
                    type="text"
                    value={text}
                    disabled={!billedTo}
                    onChange={e => { setText(e.target.value); setNotFound([]) }}
                    onKeyDown={e => {
                        if (e.key === 'Enter') { e.preventDefault(); add(text.split(/[,\n]/)) }
                    }}
                    placeholder={billedTo ? 'Type a vehicle number to add it…' : 'Choose Billed to first'}
                    aria-label="Add a vehicle"
                    className={`w-full text-sm border rounded-lg px-3 py-2 focus:outline-none focus:ring-2 focus:ring-blue-500 disabled:bg-gray-50 ${showErrors && rows.length === 0 ? 'border-red-400' : 'border-gray-300'}`}
                />
                {suggestions.length > 0 && (
                    <ul className="absolute z-20 mt-1 w-full bg-white border border-gray-200 rounded-lg shadow-lg max-h-64 overflow-auto text-sm">
                        {suggestions.map(v => (
                            <li key={v.registration_number}>
                                <button
                                    type="button"
                                    onClick={() => add([...text.split(/[,\n]/).slice(0, -1), v.registration_number])}
                                    className="w-full text-left px-3 py-1.5 hover:bg-blue-50 flex justify-between gap-3"
                                >
                                    <span className="font-mono">{v.registration_number}</span>
                                    <span className="text-xs text-gray-500">{(v.vehicle_sites ?? []).map(s => s.site_name).join(', ')}</span>
                                </button>
                            </li>
                        ))}
                    </ul>
                )}
            </div>
            <p className="text-xs text-gray-500 -mt-2">Press Enter to add · type several numbers separated by commas to add them all at once</p>
            {notFound.length > 0 && (
                <p className="text-xs text-red-600">
                    {notFound.join(', ')} {notFound.length === 1 ? 'is not an active vehicle' : 'are not active vehicles'} of {companyLabel(billedTo)}, or {notFound.length === 1 ? 'has' : 'have'} no company assigned yet.
                </p>
            )}
            {showErrors && rows.length === 0 && <p className="text-xs text-red-600">Add at least one vehicle.</p>}

            {rows.length > 0 && (
                <div className="flex flex-wrap gap-2">
                    {rows.map(r => {
                        const own = ownSites(r.vehicle_number)
                        const fixedSite = own.length === 1 && (!r.site || r.site === own[0])
                        const wsError = workshopNeed(r)
                        return (
                            <div key={r.key} className="inline-flex flex-col gap-1 border border-blue-200 bg-blue-50 rounded-lg px-2 py-1.5 text-sm">
                                <span className="inline-flex items-center gap-1.5">
                                    <span className="font-mono text-blue-900">{r.vehicle_number}</span>
                                    {fixedSite ? (
                                        <span className="text-xs text-gray-500" title="This vehicle is linked to one site">· {r.site || own[0]}</span>
                                    ) : (
                                        <span className="w-40">
                                            <CustomSelect
                                                compact
                                                value={r.site}
                                                onChange={site => onSite(r.key, site)}
                                                options={siteOptionsFor(r)}
                                                placeholder="Pick its site…"
                                                error={showErrors && !r.site}
                                            />
                                        </span>
                                    )}
                                    <button
                                        type="button"
                                        onClick={() => onRemove(r.key)}
                                        aria-label={`Remove ${r.vehicle_number}`}
                                        title="Remove this vehicle from the invoice"
                                        className="text-gray-400 hover:text-red-600"
                                    >
                                        <XMarkIcon className="w-4 h-4" />
                                    </button>
                                </span>
                                {wsError !== undefined && (
                                    <span className="w-56">
                                        <CustomSelect
                                            compact
                                            value={r.location_id}
                                            onChange={location_id => onWorkshop(r.key, location_id)}
                                            options={workshops.map(w => ({ value: w.id, label: w.name }))}
                                            placeholder="Choose workshop"
                                            error={showErrors && !!wsError}
                                        />
                                        {wsError && <span className={`block text-xs mt-0.5 ${showErrors ? 'text-red-600' : 'text-gray-500'}`}>{wsError}</span>}
                                    </span>
                                )}
                                {wrongCompany.has(r.key) && (
                                    <span className="text-xs text-red-600 max-w-[16rem]">{companyShortLabel(companyOf.get(r.vehicle_number))} vehicle — remove it or change Billed to</span>
                                )}
                                {unassigned.has(r.vehicle_number) && (
                                    <span className="text-xs text-red-600 max-w-[16rem]">{unassignedVehicleMessage(r.vehicle_number)}</span>
                                )}
                            </div>
                        )
                    })}
                </div>
            )}
        </div>
    )
}

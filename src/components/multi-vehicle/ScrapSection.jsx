import { Link } from 'react-router-dom'
import CustomSelect from '../shared/CustomSelect'
import { partLabel } from '../../utils/codeLabels'
import { EXCLUSION_REASON_OPTIONS, exclusionReasonLabel } from '../../constants/scrapExclusion'
import {
    OUTSOURCE_DISPOSITION_OPTIONS,
    PERMANENT_SCRAP_STATUSES,
    changedNote,
    decisionText,
    defaultOffer,
    movedOnMessage,
    resolveBlock,
    savedDecision,
    scrapNowText,
    scrapStatusWords,
} from '../../utils/batchScrap'

const fmtQty = (qty, unit) => `${Number(qty).toLocaleString('en-IN', { maximumFractionDigits: 3 })} ${unit}`

/**
 * Step 7 of the multi-vehicle invoice page (MAIN-237): what happened to the old part each
 * vehicle gave up, for every Part bill item. A block opens as one decision for all its
 * vehicles, and can be decided vehicle by vehicle. `choices` / `setChoice(lineId, fn)`
 * hold what was chosen; `partDefaults` / `onToggleDefault` the "Always exclude … in
 * future" ticks.
 */
export default function ScrapSection({ blocks, removedNotes, choices, setChoice, rowErrors, showErrors, partDefaults, onToggleDefault, siteOf, step }) {
    const anyParts = blocks.length > 0
    return (
        <section className="bg-white rounded-xl shadow-sm border border-gray-200 p-4">
            <div className="flex items-center gap-2 mb-1">{step}<h2 className="text-sm font-semibold text-gray-600 uppercase tracking-wider">Scrap {anyParts && <span className="text-red-500">*</span>}</h2></div>
            {!anyParts ? (
                <p className="text-sm text-gray-500">No parts on the bill, so there is no scrap to decide.</p>
            ) : (
                <p className="text-xs text-gray-500 mb-2">
                    For every part on the bill, say what happened to the old part each vehicle gave up — as when a job card is closed.
                    Scrap goes to the scrap room of that vehicle&apos;s job card&apos;s workshop, under the vehicle&apos;s company, and shows on the Scrap page with its job card number. Nothing here changes stock.
                </p>
            )}
            {removedNotes.map(note => <p key={note} className="text-xs text-amber-700 mb-1">{note}</p>)}
            <div className="space-y-3">
                {blocks.map(b => (
                    <ScrapBlock
                        key={b.lineId}
                        block={b}
                        choice={choices[b.lineId] ?? {}}
                        setChoice={fn => setChoice(b.lineId, fn)}
                        rowErrors={rowErrors}
                        showErrors={showErrors}
                        partDefaults={partDefaults}
                        onToggleDefault={onToggleDefault}
                        siteOf={siteOf}
                    />
                ))}
            </div>
        </section>
    )
}

function ScrapBlock({ block, choice, setChoice, rowErrors, showErrors, partDefaults, onToggleDefault, siteOf }) {
    const n = block.vehicles.length
    const header = (
        <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 bg-gray-50 border-b border-gray-200 rounded-t-lg">
            <span className="text-sm font-semibold text-gray-800">
                {block.name} — {block.ready ? `${fmtQty(block.vehicles.reduce((a, v) => a + v.qty, 0), block.unit)} on ${n} ${n === 1 ? 'vehicle' : 'vehicles'}` : block.unit}
            </span>
        </div>
    )
    if (!block.ready) {
        return (
            <div className="border border-gray-200 rounded-lg">
                {header}
                <p className="px-3 py-3 text-sm text-gray-500">Scrap is decided once each vehicle&apos;s quantity of {block.name} is set in Quick create job cards.</p>
            </div>
        )
    }
    const r = resolveBlock(block, choice)
    const setShared = d => setChoice(c => ({ ...c, shared: d }))
    const setEach = (key, d) => setChoice(c => ({ ...c, each: { ...(c.each ?? {}), [key]: d } }))
    const split = () => setChoice(c => ({
        ...c,
        mode: 'each',
        each: Object.fromEntries(block.vehicles.map(v => [v.key, { ...r.shared }])),
    }))
    const together = () => setChoice(c => ({ ...c, mode: 'shared' }))
    const startChange = key => setChoice(c => ({ ...c, changing: { ...(c.changing ?? {}), [key]: true } }))

    return (
        <div className="border border-gray-200 rounded-lg">
            {header}
            {r.mode === 'shared' ? (
                <div className="grid grid-cols-1 md:grid-cols-[13rem_minmax(0,1fr)] gap-3 px-3 py-3">
                    <div className="text-sm font-semibold text-gray-800">
                        All {n} vehicles
                        <span className="block text-xs font-normal text-gray-500">{block.vehicles.map(v => `${v.vehicle_number} ${fmtQty(v.qty, block.unit)}`).join(' · ')}</span>
                    </div>
                    <div>
                        <DecisionEditor
                            id={`${block.lineId}-all`}
                            part={block.part}
                            decision={r.shared}
                            onChange={setShared}
                            error={showErrors ? rowErrors[`${block.lineId}|shared`] : null}
                            partDefaults={partDefaults}
                            onToggleDefault={onToggleDefault}
                            changedNotes={block.vehicles.filter(v => v.change).map(v => `${v.vehicle_number}: ${changedNote(v, block.unit)}`)}
                            creditLabel="Vendor credit amount for each vehicle (₹)"
                        />
                        <p className="text-xs text-gray-500 mt-2">
                            The same for every vehicle.{' '}
                            <button type="button" onClick={split} className="font-medium text-blue-600 hover:text-blue-800">Decide each vehicle separately</button>
                        </p>
                    </div>
                </div>
            ) : (
                <>
                    {block.vehicles.map(v => {
                        const permanent = PERMANENT_SCRAP_STATUSES.includes(v.saved?.scrap?.status)
                        const kept = r.keeps(v)
                        return (
                            <div key={v.key} className="grid grid-cols-1 md:grid-cols-[13rem_minmax(0,1fr)] gap-3 px-3 py-3 border-t border-gray-100 first:border-t-0">
                                <div className="text-sm font-semibold text-gray-800">
                                    {v.vehicle_number} · {fmtQty(v.qty, block.unit)}
                                    <span className="block text-xs font-normal text-gray-500">
                                        {[siteOf(v.key), v.change === 'quantity' && v.saved ? `was ${fmtQty(v.saved.quantity, block.unit)}` : null, v.saved ? `JC-${v.saved.job_card_number}` : null].filter(Boolean).join(' · ')}
                                    </span>
                                </div>
                                <div>
                                    {permanent ? (
                                        <div>
                                            <span className="px-2 py-0.5 rounded-full text-xs font-medium bg-green-100 text-green-800">{decisionText(savedDecision(v.saved))}</span>{' '}
                                            <span className="px-2 py-0.5 rounded-full text-xs font-medium bg-red-100 text-red-700">Already {scrapStatusWords(v.saved.scrap.status)}</span>
                                            {v.change && (
                                                <p className="text-xs text-red-600 mt-1">
                                                    {movedOnMessage(v.saved, v.change)}{' '}
                                                    <Link to="/scrap" target="_blank" className="underline">See it on the Scrap page</Link>
                                                </p>
                                            )}
                                        </div>
                                    ) : kept ? (
                                        <div className="flex flex-wrap items-center gap-2">
                                            <span className={`px-2 py-0.5 rounded-full text-xs font-medium ${v.saved.excluded ? 'bg-orange-100 text-orange-700' : 'bg-green-100 text-green-800'}`}>{decisionText(savedDecision(v.saved))}</span>
                                            <span className="px-2 py-0.5 rounded-full text-xs font-medium bg-gray-200 text-gray-600">Saved · {scrapNowText(v.saved)}</span>
                                            <button type="button" onClick={() => startChange(v.key)} className="text-xs font-medium text-blue-600 hover:text-blue-800">Change</button>
                                        </div>
                                    ) : (
                                        <DecisionEditor
                                            id={`${block.lineId}-${v.key}`}
                                            part={block.part}
                                            decision={r.each(v.key)}
                                            onChange={d => setEach(v.key, d)}
                                            error={showErrors ? rowErrors[`${block.lineId}|${v.key}`] : null}
                                            partDefaults={partDefaults}
                                            onToggleDefault={onToggleDefault}
                                            changedNotes={v.change ? [changedNote(v, block.unit)] : []}
                                        />
                                    )}
                                </div>
                            </div>
                        )
                    })}
                    {r.canShare && (
                        <div className="px-3 pb-3">
                            <button type="button" onClick={together} className="text-xs font-medium text-blue-600 hover:text-blue-800">Decide them together again</button>
                        </div>
                    )}
                </>
            )}
        </div>
    )
}

function DecisionEditor({ id, part, decision, onChange, error, partDefaults, onToggleDefault, changedNotes = [], creditLabel = 'Vendor credit amount (₹)' }) {
    const set = fields => onChange({ ...decision, ...fields, fromDefault: false, collapsed: false })
    const offer = defaultOffer(part, decision)
    const picked = offer && partDefaults[offer.partId]?.kind === offer.kind && partDefaults[offer.partId]?.reason === offer.reason

    if (decision.fromDefault && decision.collapsed !== false) {
        return (
            <div className="flex flex-wrap items-center gap-2">
                <span className="px-2 py-0.5 rounded-full text-xs font-medium bg-orange-100 text-orange-700">Excluded — {exclusionReasonLabel(decision.reason)}</span>
                <span className="px-2 py-0.5 rounded-full text-xs font-medium bg-gray-200 text-gray-600">Default</span>
                <button type="button" onClick={() => onChange({ ...decision, collapsed: false })} className="text-xs font-medium text-blue-600 hover:text-blue-800">Change</button>
                {changedNotes.map(t => <p key={t} className="basis-full text-xs text-amber-700">{t}</p>)}
            </div>
        )
    }
    return (
        <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-6">
                <label className="flex items-center gap-2 cursor-pointer">
                    <input type="radio" name={`action-${id}`} checked={decision.action === 'scrap'} onChange={() => set({ action: 'scrap' })} className="accent-green-600" />
                    <span className="text-sm text-gray-700">Generate scrap</span>
                </label>
                <label className="flex items-center gap-2 cursor-pointer">
                    <input type="radio" name={`action-${id}`} checked={decision.action === 'exclude'} onChange={() => set({ action: 'exclude' })} className="accent-orange-500" />
                    <span className="text-sm text-gray-700">Exclude from scrap</span>
                </label>
            </div>
            {changedNotes.map(t => <p key={t} className="text-xs text-amber-700">{t}</p>)}
            {decision.action === 'scrap' ? (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-w-2xl">
                    <div>
                        <CustomSelect
                            label="Outsource disposition"
                            value={decision.disposition}
                            onChange={v => set({ disposition: v })}
                            options={OUTSOURCE_DISPOSITION_OPTIONS}
                            placeholder="Select disposition…"
                            error={Boolean(error) && !decision.disposition}
                        />
                    </div>
                    {decision.disposition === 'retained_by_vendor_with_credit' && (
                        <div>
                            <label htmlFor={`credit-${id}`} className="block text-sm font-medium text-gray-700 mb-1">{creditLabel}</label>
                            <input
                                id={`credit-${id}`}
                                type="text"
                                inputMode="decimal"
                                value={decision.credit}
                                onChange={e => set({ credit: e.target.value })}
                                placeholder="0.00"
                                className={`w-full rounded-lg border px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 ${error && decision.disposition ? 'border-red-400' : 'border-gray-300'}`}
                            />
                        </div>
                    )}
                </div>
            ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-w-2xl">
                    <div>
                        <CustomSelect
                            label="Exclusion reason"
                            value={decision.reason ?? ''}
                            onChange={v => set({ reason: v })}
                            options={EXCLUSION_REASON_OPTIONS}
                            placeholder="Select reason…"
                            error={Boolean(error) && !decision.reason}
                        />
                    </div>
                    <div>
                        <label htmlFor={`notes-${id}`} className="block text-sm font-medium text-gray-700 mb-1">
                            {decision.reason === 'other' ? 'Notes (required)' : 'Notes (optional)'}
                        </label>
                        <input
                            id={`notes-${id}`}
                            type="text"
                            value={decision.notes}
                            onChange={e => set({ notes: e.target.value })}
                            placeholder={decision.reason === 'other' ? 'Explain why this part is excluded…' : 'Additional details…'}
                            className={`w-full rounded-lg border px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 ${error && decision.reason === 'other' ? 'border-red-400' : 'border-gray-300'}`}
                        />
                    </div>
                </div>
            )}
            {error && <p className="text-xs text-red-600">{error}</p>}
            {offer && (
                <label className="flex items-start gap-2 cursor-pointer pt-2 border-t border-gray-100">
                    <input type="checkbox" checked={Boolean(picked)} onChange={() => onToggleDefault(offer)} className="mt-0.5 rounded border-gray-300 text-blue-600 focus:ring-blue-500 shrink-0" />
                    <span className="text-sm text-gray-700">
                        {offer.kind === 'set'
                            ? <>Always exclude <span className="font-medium">{offer.partName}</span> from scrap in future</>
                            : <>Stop excluding <span className="font-medium">{offer.partName}</span> from scrap by default</>}
                    </span>
                </label>
            )}
        </div>
    )
}

/** The read-only Scrap block (MAIN-237): each copied part, its decision and where its scrap is now. */
export function ScrapReadOnly({ entries, hasPartLines, heading }) {
    if (!hasPartLines) return null
    return (
        <section className="bg-white rounded-xl shadow-sm border border-gray-200 p-4">
            <h2 className={heading}>Scrap</h2>
            {entries.length === 0 ? (
                <p className="text-sm text-gray-500 mt-2">No scrap decision recorded — saved before scrap was decided on multi-vehicle invoices.</p>
            ) : (
                <div className="overflow-x-auto mt-2">
                    <table className="min-w-full text-sm">
                        <thead>
                            <tr className="text-left text-xs uppercase tracking-wider text-gray-500">
                                <th scope="col" className="px-2 py-2 font-semibold">Part</th>
                                <th scope="col" className="px-2 py-2 font-semibold">Vehicle · job card</th>
                                <th scope="col" className="px-2 py-2 font-semibold text-right">Qty</th>
                                <th scope="col" className="px-2 py-2 font-semibold">Decision</th>
                                <th scope="col" className="px-2 py-2 font-semibold">Now</th>
                            </tr>
                        </thead>
                        <tbody>
                            {entries.map(e => (
                                <tr key={e.issue_part_id} className="border-t border-gray-100">
                                    <td className="px-2 py-2">{partLabel(e.part_name, e.part_code)}</td>
                                    <td className="px-2 py-2">
                                        <Link to={`/vehicles/${encodeURIComponent(e.vehicle_number)}`} className="text-blue-600 hover:underline">{e.vehicle_number}</Link>
                                        {' · '}
                                        <Link to={`/job-cards/${e.job_card_number}`} className="text-blue-600 hover:underline">JC-{e.job_card_number}</Link>
                                    </td>
                                    <td className="px-2 py-2 text-right whitespace-nowrap">{fmtQty(e.quantity, e.unit ?? '')}</td>
                                    <td className="px-2 py-2">{decisionText(savedDecision(e))}</td>
                                    <td className="px-2 py-2">{scrapNowText(e)}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            )}
        </section>
    )
}

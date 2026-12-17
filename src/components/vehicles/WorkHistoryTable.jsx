import { useMemo, useState } from 'react'
import { vehicleBillItems } from '../../utils/batchForm'
import { Link } from 'react-router-dom'
import FormulaTip from '../shared/FormulaTip'
import FilterSelect from '../shared/FilterSelect'
import { mechanicPath } from '../../utils/employeeId'
import { batchPath, formatBatchNumber } from '../../utils/batchNumber'
import { workTypeLabel } from '../../constants/batchWorkTypes'
import SourceBadge from '../shared/SourceBadge'
import { companyShortLabel } from '../../constants/vehicleCompanies'
import { issueLabourHours, formatHours } from '../../utils/labour'
import { inr, inrExact, istDayOf, explainSplit } from '../../utils/maintenanceCost'
import { format, parseISO } from 'date-fns'
import { usePagedRows } from '../../hooks/usePagedRows'
import { Pagination } from '../shared/table/DataTable'
import { partLabel, supplierLabel } from '../../utils/codeLabels'
import { PartName, SupplierName } from '../shared/CodeName'
import { savedIssueShares } from '../../utils/invoiceLines'

const ACCEPTED = ['Accepted', 'GST reconciled & closed', 'GST not applicable & closed']

const STATUS_BADGE = {
    Completed: 'bg-green-100 text-green-800',
    Open: 'bg-blue-100 text-blue-800',
    'Completed - Invoice Pending': 'bg-amber-100 text-amber-800',
}

const Badge = ({ className, children }) => (
    <span className={`inline-block px-2 py-0.5 rounded-full text-[11px] whitespace-nowrap ${className}`}>{children}</span>
)

/** An embedded one-to-one row arrives as an object or a one-item array. */
const one = v => (Array.isArray(v) ? v[0] ?? null : v ?? null)

// day is an Indian date 'YYYY-MM-DD'; parseISO reads it as a calendar date, no zone shift.
const dateText = day => (day ? format(parseISO(day), 'd MMM yyyy') : '—')

/**
 * One work history row from a job card. `billedLines` are the multi-vehicle invoice lines
 * linked to it (MAIN-223): shown inside its row, never as rows of their own, so the work
 * and its value appear once.
 */
function jobCardRow(jc, billedLines = [], awaitingMvi = new Set()) {
    const issues = [...(jc.issues || [])].sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)))
    const tickets = [...new Set(issues.map(i => i.ticket?.ticket_number).filter(Boolean))].sort((a, b) => a - b)
    const invoice = one(jc.invoice)
    const spares = issues.flatMap(i => (i.issue_parts || []).map(p => ({ ...p, issueId: i.id })))
    const searchText = [
        ...issues.map(i => i.description),
        ...spares.map(p => p.part && partLabel(p.part.name, p.part.part_code)),
        ...issues.flatMap(i => (i.issue_labour || []).map(l => l.technician?.name)),
        jc.supplier && supplierLabel(jc.supplier.entity_name, jc.supplier.supplier_number),
        ...billedLines.map(l => formatBatchNumber(l.batch.batch_number)),
    ].filter(Boolean).join(' ').toLowerCase()
    return {
        kind: 'job_card',
        key: jc.id,
        day: istDayOf(jc.created_at),
        jc, issues, tickets, invoice, spares, searchText, billedLines,
        billedAwaiting: billedLines.some(l => awaitingMvi.has(l.id)),
        categories: new Set(issues.map(i => i.category)),
    }
}

/**
 * What a job card raised from a multi-vehicle invoice was billed (MAIN-235): its vehicle's
 * bill items, quantities and shares, from the invoice lines linked to it. Null for an
 * invoice without bill lines.
 */
function raisedBillItems(billedLines) {
    const batch = billedLines[0]?.batch
    if (!batch) return null
    const invoice = one(batch.invoice)
    return vehicleBillItems({
        invoiceLines: invoice?.invoice_lines,
        roundOff: invoice?.round_off ?? 0,
        vehicles: batch.vehicles,
        rowIds: billedLines.filter(l => l.batch?.id === batch.id).map(l => l.id),
    })
}

/** One work history row from a multi-vehicle invoice line. */
function mviRow(line, awaiting) {
    const b = line.batch
    return {
        kind: 'mvi',
        key: line.id,
        day: one(b.invoice)?.date_of_activity ?? istDayOf(b.created_at),
        line, batch: b, awaiting,
        searchText: [workTypeLabel(line), b.supplier && supplierLabel(b.supplier.entity_name, b.supplier.supplier_number)].filter(Boolean).join(' ').toLowerCase(),
        categories: new Set([`Multi-vehicle: ${workTypeLabel(line)}`]),
    }
}

/**
 * The vehicle's work history (MAIN-164): every job card and multi-vehicle invoice line in
 * the period, newest first, with every detail in its row — nothing to open.
 * `awaitingMvi` is the set of MVI line ids finance has not yet accepted (from the cost lines).
 */
export default function WorkHistoryTable({ jobCards, batchLines, period, awaitingMvi, category, onCategoryChange, categoryOptions }) {
    const [search, setSearch] = useState('')
    const [type, setType] = useState('')

    const rows = useMemo(() => {
        // MAIN-223: a line linked to one of this vehicle's job cards is shown in that card's
        // row; only an unlinked line keeps a row of its own.
        const live = batchLines.filter(l => l.batch?.status !== 'Cancelled')
        const cardIds = new Set(jobCards.map(jc => jc.id))
        const byCard = new Map()
        for (const l of live) {
            if (l.job_card_id && cardIds.has(l.job_card_id)) {
                byCard.set(l.job_card_id, [...(byCard.get(l.job_card_id) ?? []), l])
            }
        }
        const all = [
            ...jobCards.map(jc => jobCardRow(jc, byCard.get(jc.id) ?? [], awaitingMvi)),
            ...live.filter(l => !(l.job_card_id && cardIds.has(l.job_card_id))).map(l => mviRow(l, awaitingMvi.has(l.id))),
        ]
        return all
            .filter(r => r.day && r.day >= period.start && r.day <= period.end)
            .sort((a, b) => b.day.localeCompare(a.day) || String(b.key).localeCompare(String(a.key)))
    }, [jobCards, batchLines, period, awaitingMvi])

    const filtered = useMemo(() => {
        const q = search.trim().toLowerCase()
        return rows.filter(r =>
            // A job card billed on a multi-vehicle invoice shows under that filter too (MAIN-223).
            (!type || r.kind === type || (type === 'mvi' && r.billedLines?.length > 0)) &&
            (!category || r.categories.has(category)) &&
            (!q || r.searchText.includes(q))
        )
    }, [rows, search, type, category])

    const paged = usePagedRows(filtered, { resetKey: [search, type, category, period] })   // MAIN-183
    const listedValue = filtered.reduce((s, r) => s + Number(r.kind === 'mvi' ? r.line.amount : r.jc.value ?? 0), 0)
    const cardCount = filtered.filter(r => r.kind === 'job_card').length
    const mviCount = filtered.length - cardCount

    return (
        <section className="bg-white rounded-xl border border-gray-200 overflow-hidden" aria-label="Work history">
            <div className="px-5 py-4 flex flex-wrap gap-3 justify-between items-center border-b border-gray-200">
                <div>
                    <h2 className="text-base font-semibold text-gray-900">Work history</h2>
                    <p className="text-xs text-gray-600 mt-0.5">
                        Everything on each job card, with nothing to open. Odometer: the reading typed on the job card, and
                        Roorides' reading when the card was created (from MAIN-169).
                    </p>
                </div>
                <div className="flex flex-wrap gap-2 items-center">
                    <label className="flex items-center gap-1.5 text-sm text-gray-600">
                        Search
                        <input
                            type="search"
                            value={search}
                            onChange={e => setSearch(e.target.value)}
                            placeholder="Issue, part, PRT or SUP code, or technician"
                            className="border border-gray-300 rounded-lg px-2.5 py-1.5 text-sm w-52"
                        />
                    </label>
                    <FilterSelect value={category ?? ''} onChange={v => onCategoryChange(v || null)} placeholder="All categories" options={categoryOptions.map(c => ({ value: c, label: c }))} />
                    <FilterSelect
                        value={type}
                        onChange={setType}
                        placeholder="Job cards + multi-vehicle invoices"
                        options={[{ value: 'job_card', label: 'Job cards' }, { value: 'mvi', label: 'Multi-vehicle invoices' }]}
                    />
                </div>
            </div>

            {filtered.length === 0 ? (
                <p className="p-10 text-center text-sm text-gray-500">
                    {rows.length ? 'Nothing matches these filters.' : 'No job cards or multi-vehicle invoices in this period.'}
                </p>
            ) : (
                <div className="overflow-x-auto">
                    <table className="w-full text-sm min-w-[1150px]">
                        <thead>
                            <tr className="bg-gray-50 text-[11px] text-gray-600 uppercase tracking-wide text-left">
                                <th scope="col" className="pl-5 pr-2 py-2.5 font-semibold w-[100px]">Date</th>
                                <th scope="col" className="px-2 py-2.5 font-semibold w-[96px]">Job card</th>
                                <th scope="col" className="px-2 py-2.5 font-semibold w-[118px]">Status</th>
                                <th scope="col" className="px-2 py-2.5 font-semibold w-[120px]">Workshop</th>
                                <th scope="col" className="px-2 py-2.5 font-semibold w-[160px]">Odometer (km)</th>
                                <th scope="col" className="px-2 py-2.5 font-semibold">Work done &amp; labour</th>
                                <th scope="col" className="px-2 py-2.5 font-semibold">Spares / vendor (cost incl. GST)</th>
                                <th scope="col" className="pl-2 pr-5 py-2.5 font-semibold text-right w-[96px]">Value</th>
                            </tr>
                        </thead>
                        <tbody>
                            {paged.rows.map(r => (r.kind === 'job_card' ? <JobCardRow key={r.key} row={r} /> : <MviRow key={r.key} row={r} />))}
                        </tbody>
                    </table>
                </div>
            )}

            <div className="px-5 py-3 border-t border-gray-200 text-sm text-gray-600">
                {cardCount} job card{cardCount === 1 ? '' : 's'}
                {mviCount > 0 && ` · ${mviCount} multi-vehicle invoice line${mviCount === 1 ? '' : 's'}`} · value of all listed {inr(listedValue)}
            </div>
            <Pagination {...paged.pagination} />
        </section>
    )
}

function JobCardRow({ row }) {
    const { jc, issues, tickets, invoice, spares, billedLines } = row
    const outsourced = jc.type === 'Outsource'
    const awaiting = outsourced && (invoice?.approved_amount != null
        ? !ACCEPTED.includes(invoice.finance_payment_status)
        : row.billedAwaiting)
    const splitCount = issues.length
    // MAIN-214: an invoice entered line by line is shared by its lines, not equally.
    const shares = outsourced ? savedIssueShares(invoice, issues.map(i => i.id)) : null
    const split = outsourced && !shares && invoice?.approved_amount != null && splitCount > 1
        ? { approved: Number(invoice.approved_amount), count: splitCount, share: Number(invoice.approved_amount) / splitCount, jobCardNumber: jc.job_card_number }
        : null

    return (
        <tr className="border-t border-gray-200 align-top">
            <td className="pl-5 pr-2 py-3 font-semibold whitespace-nowrap">{dateText(row.day)}</td>
            <td className="px-2 py-3 leading-relaxed">
                <Link to={`/job-cards/${jc.job_card_number}`} className="text-blue-700 hover:underline">JC-{jc.job_card_number}</Link>
                {tickets.map(t => (
                    <div key={t}><Link to={`/tickets/${t}`} className="text-xs text-blue-700 hover:underline">Ticket {t}</Link></div>
                ))}
                {jc.source_batch_number && (
                    <div className="mt-0.5"><SourceBadge batchNumber={jc.source_batch_number} canOpen className="text-[11px] px-1.5" /></div>
                )}
            </td>
            <td className="px-2 py-3 space-y-1">
                <div><Badge className={STATUS_BADGE[jc.status] ?? 'bg-gray-100 text-gray-700'}>{jc.status}</Badge></div>
                {awaiting && <div><Badge className="bg-amber-100 text-amber-900">Awaiting finance</Badge></div>}
            </td>
            <td className="px-2 py-3 leading-relaxed">
                <div>{outsourced ? 'Outsourced' : 'In-house'}</div>
                <div className="text-gray-600">{outsourced ? (jc.supplier ? <SupplierName name={jc.supplier.entity_name} number={jc.supplier.supplier_number} /> : 'Vendor not set') : (jc.location?.name || '—')}</div>
            </td>
            <td className="px-2 py-3 text-xs leading-relaxed whitespace-nowrap">
                <div>
                    {jc.odometer != null
                        ? <strong className="text-gray-900">{Number(jc.odometer).toLocaleString('en-IN')}</strong>
                        : <span className="text-gray-500">Not recorded</span>}{' '}
                    <span className="text-gray-600">(job card)</span>
                </div>
                <div><span className="text-gray-500">—</span> <span className="text-gray-600">(Roorides)</span></div>
            </td>
            <td className="px-2 py-3 leading-relaxed">
                {issues.length === 0 && <span className="text-gray-500">No work items</span>}
                {issues.map(i => {
                    const labour = issueLabourHours(i)
                    const techs = (i.issue_labour || []).filter(l => l.technician)
                    return (
                        <div key={i.id} className="mb-1.5 last:mb-0">
                            <div>
                                <Badge className="bg-gray-100 text-gray-800 mr-1.5">{i.category}</Badge>
                                <strong>{i.description || 'No description'}</strong>{' '}
                                <span className={i.status === 'Done' ? 'text-green-800' : 'text-gray-600'}>· {i.status}</span>
                            </div>
                            <div className="text-gray-600 text-xs">
                                {outsourced
                                    ? 'Done by vendor'
                                    : techs.length
                                        ? techs.map((l, idx) => (
                                            <span key={l.id}>
                                                {idx > 0 && ', '}
                                                <Link to={mechanicPath(l.technician.employee_id)} className="text-blue-700 hover:underline">{l.technician.name}</Link>
                                                {' '}· {formatHours(Number(l.hours))} h
                                            </span>
                                        ))
                                        : labour.hours > 0 ? `${formatHours(labour.hours)} h · no technician recorded` : 'No labour recorded'}
                            </div>
                        </div>
                    )
                })}
            </td>
            <td className="px-2 py-3 leading-relaxed">
                {outsourced ? (
                    invoice?.approved_amount != null ? (
                        <>
                            <div>Invoice {invoice.invoice_no || '—'} · Approved {inrExact(invoice.approved_amount)}</div>
                            {split && (
                                <div className="flex items-center gap-1.5 text-xs text-blue-800 mt-1">
                                    <FormulaTip title="How the categories were split" label="How the categories were split" text={explainSplit(split)} align="left" />
                                    Split across {split.count} categories
                                </div>
                            )}
                            {shares && issues.length > 1 && (
                                <div className="text-xs text-gray-700 mt-1" title="Each work item's invoice lines, plus an even share of the lines with no work item and the Round off, scaled to the Approved Amount.">
                                    <div className="text-gray-500">By work item, from the invoice lines:</div>
                                    {issues.map(i => (
                                        <div key={i.id} className="flex justify-between gap-3">
                                            <span>{i.description || 'No description'}</span>
                                            <span className="whitespace-nowrap">{inrExact((shares.get(i.id) ?? 0) / 100)}</span>
                                        </div>
                                    ))}
                                </div>
                            )}
                        </>
                    ) : billedLines.length === 0 && <span className="text-gray-500">Invoice pending</span>
                ) : spares.length === 0 ? (
                    <span className="text-gray-500">No spares used</span>
                ) : (
                    spares.map(p => {
                        const qty = Number(p.quantity_used)
                        const unitCost = p.cost != null && qty > 1 ? Number(p.cost) / qty : null
                        return (
                            <div key={p.id} className="flex justify-between gap-3">
                                <span>
                                    <PartName name={p.part?.name} code={p.part?.part_code} /> · {qty.toLocaleString('en-IN')} {p.part?.unit}
                                    {unitCost != null && ` × ${inrExact(unitCost)}`}
                                    {p.transfer && p.transfer.status !== 'Reversed' && (
                                        <span className="block text-xs text-purple-800">Transferred from {companyShortLabel(p.transfer.from_company)}</span>
                                    )}
                                </span>
                                <span className="whitespace-nowrap">{p.cost != null ? inrExact(p.cost) : <span className="text-amber-800">Price missing</span>}</span>
                            </div>
                        )
                    })
                )}
                {/* MAIN-223: the multi-vehicle invoice lines a card linked by hand is billed on. A card
                    the invoice raised shows its work and Value like any other, with its "From MVI-n"
                    badge, and no invoice line under it (MAIN-235). */}
                {/* MAIN-235: a card the invoice raised lists what its vehicle was billed, item by item. */}
                {jc.source_batch_number && raisedBillItems(billedLines)?.map(item => (
                    <div key={item.key} className="flex justify-between gap-3">
                        <span>
                            {item.type === 'round_off' ? 'Round off' : item.label}
                            {item.quantity && ` · ${item.quantity} ${item.unit}`}
                        </span>
                        <span className="whitespace-nowrap">{item.paise < 0 ? `−${inrExact(-item.paise / 100)}` : inrExact(item.paise / 100)}</span>
                    </div>
                ))}
                {!jc.source_batch_number && billedLines.map(l => (
                    <div key={l.id} className={invoice?.approved_amount != null ? 'mt-1.5' : ''}>
                        <div>
                            Billed on <Link to={batchPath(l.batch.batch_number)} className="text-blue-700 hover:underline">{formatBatchNumber(l.batch.batch_number)}</Link>
                            {' '}· Invoice {one(l.batch.invoice)?.invoice_no || '—'}
                        </div>
                        {/* A vehicle's share of a bill-line invoice is stored as Amount × 1 (MAIN-234). */}
                        {l.rate != null && <div className="text-xs text-gray-700">{workTypeLabel(l)} · {Number(l.quantity) === 1 ? inrExact(l.amount ?? l.rate) : `${l.quantity} × ${inrExact(l.rate)}`} for this vehicle</div>}
                    </div>
                ))}
            </td>
            <td className="pl-2 pr-5 py-3 text-right font-bold whitespace-nowrap">
                {jc.value != null ? inr(jc.value) : <span className="font-normal text-gray-500">{outsourced ? 'Invoice pending' : 'Price missing'}</span>}
            </td>
        </tr>
    )
}

function MviRow({ row }) {
    const { line, batch, awaiting } = row
    return (
        <tr className="border-t border-gray-200 align-top">
            <td className="pl-5 pr-2 py-3 font-semibold whitespace-nowrap">{dateText(row.day)}</td>
            <td className="px-2 py-3">
                <Link to={batchPath(batch.batch_number)} className="px-2 py-0.5 rounded-full bg-indigo-50 text-indigo-800 text-xs hover:underline">
                    {formatBatchNumber(batch.batch_number)}
                </Link>
            </td>
            <td className="px-2 py-3">{awaiting ? <Badge className="bg-amber-100 text-amber-900">Awaiting finance</Badge> : <Badge className="bg-green-100 text-green-800">Accepted</Badge>}</td>
            <td className="px-2 py-3 leading-relaxed">
                <div>Multi-vehicle invoice</div>
                <div className="text-gray-600">{batch.supplier ? <SupplierName name={batch.supplier.entity_name} number={batch.supplier.supplier_number} /> : '—'}</div>
            </td>
            <td className="px-2 py-3 text-xs text-gray-500">No job card</td>
            <td className="px-2 py-3 leading-relaxed">
                <div><Badge className="bg-gray-100 text-gray-800 mr-1.5">{workTypeLabel(line)}</Badge>{line.site && <span className="text-gray-600">Site {line.site}</span>}</div>
                {line.linked_job_card && (
                    <div className="text-xs">Linked to <Link to={`/job-cards/${line.linked_job_card.job_card_number}`} className="text-blue-700 hover:underline">JC-{line.linked_job_card.job_card_number}</Link></div>
                )}
            </td>
            <td className="px-2 py-3 leading-relaxed">
                <div>Invoice {one(batch.invoice)?.invoice_no || '—'}</div>
                {line.rate != null && <div>{Number(line.quantity) === 1 ? inrExact(line.amount ?? line.rate) : `${line.quantity} × ${inrExact(line.rate)}`} for this vehicle</div>}
            </td>
            <td className="pl-2 pr-5 py-3 text-right font-bold">{inr(line.amount)}</td>
        </tr>
    )
}

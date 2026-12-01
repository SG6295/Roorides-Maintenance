import { useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import Navigation from '../components/shared/Navigation'
import CreditDaysEditor from '../components/supplier-ledger/CreditDaysEditor'
import { Tile } from '../components/supplier-ledger/LedgerParts'
import { useAuth } from '../hooks/useAuth'
import { useSupplierBalances, useAdvanceBalances } from '../hooks/useSupplierLedger'
import { LEDGER_WRITE_ROLES, ADVANCE_PEOPLE, advancePeopleNames } from '../constants/supplierLedger'
import { upcomingRuns } from '../utils/paymentRuns'
import { exportSupplierBalances } from '../utils/supplierLedgerExport'
import { todayLocal, formatAs } from '../utils/datetime'
import { fmtMoney, fmtDate } from '../components/outsource-invoices/format'
import { formatSupplierNumber, supplierLedgerPath } from '../utils/supplierNumber'
import { LEDGER_COMPANIES, companyLedgerPath } from '../utils/companyLedger'
import { ledgerCompanyFrom, supplierLedgerHome, advanceStatementPath, possessive } from '../utils/ledgerCompany'
import { companyLabel } from '../constants/vehicleCompanies'
import { usePagedRows } from '../hooks/usePagedRows'
import { Pagination } from '../components/shared/table/DataTable'

const FILTERS = [
    { key: 'balance', label: 'With a balance', test: r => r.outstanding !== 0 },
    { key: 'overdue', label: 'Overdue', test: r => r.overdue > 0 },
    { key: 'all',     label: 'All',     test: () => true },
]

const money = v => (v ? fmtMoney(v) : '—')

/**
 * The supplier ledger (MAIN-119): what each supplier is owed for accepted invoices, less
 * advances and payments, split by Wednesday payment run. Finance and super_admin set
 * credit days here; exec reads.
 *
 * One tab per company (MAIN-162): each company owes its suppliers and repays its people
 * separately, so every figure on a tab is that company's. The tab is `?co=` in the address.
 */
export default function SupplierLedger() {
    const [searchParams] = useSearchParams()
    const company = ledgerCompanyFrom(searchParams)
    return <Ledger key={company} company={company} />
}

function Ledger({ company }) {
    const { userProfile } = useAuth()
    const canWrite = LEDGER_WRITE_ROLES.includes(userProfile?.role)
    const { data: rows = [], isLoading, error } = useSupplierBalances(company)
    const [search, setSearch] = useState('')
    const [filter, setFilter] = useState('balance')

    const today = todayLocal()
    const { thisRun, nextRun } = upcomingRuns(today)
    const runLabel = iso => formatAs(iso, 'dd MMM')

    // Summed in paise so the totals add up exactly.
    const sum = key => rows.reduce((s, r) => s + Math.round(r[key] * 100), 0) / 100
    const totals = {
        outstanding: sum('outstanding'),
        overdue: sum('overdue'),
        thisWed: sum('due_this_wednesday'),
        nextWed: sum('due_next_wednesday'),
        awaiting: rows.reduce((s, r) => s + r.awaiting_acceptance, 0),
    }

    const test = FILTERS.find(f => f.key === filter).test
    const visible = rows
        .filter(test)
        .filter(r => !search || r.entity_name.toLowerCase().includes(search.toLowerCase()))
    const paged = usePagedRows(visible, { resetKey: [search, filter, company] })   // MAIN-183

    return (
        <div className="min-h-screen bg-gray-50">
            <Navigation breadcrumbs={[{ label: 'Supplier ledger', href: supplierLedgerHome(company) }, { label: companyLabel(company) }]} />

            <div className="max-w-7xl mx-auto px-4 sm:px-6 py-6 space-y-5">
                <div className="flex flex-wrap items-end justify-between gap-4">
                    <div>
                        <h1 className="text-2xl font-bold text-gray-900">Supplier ledger</h1>
                        <div className="mt-2 inline-flex rounded-lg border border-gray-300 bg-white p-0.5" role="tablist">
                            {LEDGER_COMPANIES.map(c => (
                                <Link
                                    key={c.value}
                                    to={supplierLedgerHome(c.value)}
                                    role="tab"
                                    aria-selected={c.value === company}
                                    className={`px-3 py-1.5 text-sm rounded-md ${c.value === company ? 'bg-blue-600 text-white font-medium' : 'text-gray-700 hover:bg-gray-50'}`}
                                >
                                    {c.label}
                                </Link>
                            ))}
                        </div>
                        <p className="text-sm text-gray-500 mt-2">
                            What {companyLabel(company)} owes each supplier for its accepted invoices, less advances and payments.
                            Payments go out every Wednesday. Each company's own spending is in
                            the <Link to={companyLedgerPath(company)} className="text-blue-600 hover:underline">Company ledger</Link>.
                        </p>
                    </div>
                    <button
                        type="button"
                        onClick={() => exportSupplierBalances(visible, { company, thisRun, nextRun, today })}
                        disabled={visible.length === 0}
                        className="text-sm px-3 py-2 text-gray-700 bg-white border border-gray-300 rounded-lg hover:bg-gray-50 disabled:opacity-50"
                    >
                        Export to Excel
                    </button>
                </div>

                <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                    <Tile label="Total outstanding" value={fmtMoney(totals.outstanding)} />
                    <Tile label="Overdue" value={fmtMoney(totals.overdue)} tone={totals.overdue > 0 ? 'text-red-700' : ''} note="Missed a past Wednesday run" />
                    <Tile label="Due this Wednesday" value={fmtMoney(totals.thisWed)} tone={totals.thisWed > 0 ? 'text-amber-700' : ''} note={`Run of ${fmtDate(thisRun)}`} highlight />
                    <Tile label="Due next Wednesday" value={fmtMoney(totals.nextWed)} note={`Run of ${fmtDate(nextRun)}`} />
                </div>

                <div className="flex flex-wrap items-center gap-3">
                    <input
                        type="text"
                        value={search}
                        onChange={e => setSearch(e.target.value)}
                        placeholder="Search supplier…"
                        aria-label="Search suppliers"
                        className="flex-1 min-w-[16rem] text-sm border border-gray-300 rounded-lg px-3 py-2 focus:outline-none focus:ring-2 focus:ring-blue-500"
                    />
                    <div className="flex gap-1.5">
                        {FILTERS.map(f => (
                            <button
                                key={f.key}
                                type="button"
                                onClick={() => setFilter(f.key)}
                                className={`px-3 py-1 text-xs rounded-full border transition-colors ${filter === f.key
                                    ? 'bg-blue-600 text-white border-blue-600'
                                    : 'bg-white text-gray-600 border-gray-300 hover:border-gray-400'}`}
                            >
                                {f.label}
                            </button>
                        ))}
                    </div>
                </div>

                <div className="bg-white rounded-xl border border-gray-200 shadow-sm overflow-x-auto">
                    {isLoading ? (
                        <div className="p-8 text-center text-sm text-gray-500">Loading…</div>
                    ) : error ? (
                        <div className="p-8 text-center text-sm text-red-600">Could not load the ledger: {error.message}</div>
                    ) : visible.length === 0 ? (
                        <div className="p-8 text-center text-sm text-gray-400">No suppliers match.</div>
                    ) : (
                        <table className="min-w-full divide-y divide-gray-200 text-sm">
                            <thead className="bg-gray-50">
                                <tr>
                                    <Th>Supplier</Th>
                                    <Th>Credit days</Th>
                                    <Th right>Outstanding</Th>
                                    <Th right>Overdue</Th>
                                    <Th right className="bg-amber-50">Wed {runLabel(thisRun)}</Th>
                                    <Th right>Wed {runLabel(nextRun)}</Th>
                                    <Th right>Later</Th>
                                    <Th>Last payment</Th>
                                    <Th>Last reconciled</Th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-gray-100">
                                {paged.rows.map(r => (
                                    <tr key={r.supplier_id} className="hover:bg-gray-50">
                                        <td className="px-3 py-3 whitespace-nowrap">
                                            <Link to={supplierLedgerPath(r.supplier_number, company)} className="font-semibold text-blue-600 hover:underline">
                                                {r.entity_name}
                                            </Link>
                                            <span className="ml-1.5 text-xs text-gray-500">{formatSupplierNumber(r.supplier_number)}</span>
                                            {r.awaiting_acceptance > 0 && (
                                                <span className="block text-xs text-gray-500">
                                                    {r.awaiting_acceptance} invoice{r.awaiting_acceptance === 1 ? '' : 's'} awaiting acceptance
                                                </span>
                                            )}
                                        </td>
                                        <td className="px-3 py-3 whitespace-nowrap">
                                            <CreditDaysEditor supplierId={r.supplier_id} value={r.credit_days} canEdit={canWrite} />
                                        </td>
                                        <Td right strong>{fmtMoney(r.outstanding)}</Td>
                                        <Td right className={r.overdue > 0 ? 'text-red-700 font-semibold' : ''}>{money(r.overdue)}</Td>
                                        <Td right className={`bg-amber-50/60 ${r.due_this_wednesday > 0 ? 'text-amber-800 font-semibold' : ''}`}>{money(r.due_this_wednesday)}</Td>
                                        <Td right>{money(r.due_next_wednesday)}</Td>
                                        <Td right>{money(r.later)}</Td>
                                        <Td className={r.last_payment_on ? '' : 'text-gray-400'}>{r.last_payment_on ? fmtDate(r.last_payment_on) : 'None yet'}</Td>
                                        <Td className={r.last_reconciled_on ? '' : 'text-gray-400'}>{r.last_reconciled_on ? fmtDate(r.last_reconciled_on) : 'Never'}</Td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    )}
                    {!isLoading && !error && <Pagination {...paged.pagination} />}
                </div>

                <AdvancesPanel company={company} thisRun={thisRun} nextRun={nextRun} />

                <p className="text-xs text-gray-500">
                    An invoice is due its submission date plus the supplier's credit days (blank counts as 0) and goes
                    in the first Wednesday run on or after that; it is overdue once that run has passed. The due figures
                    assume payments clear the oldest invoices first — nothing is stored against an invoice.
                    {totals.awaiting > 0 && <> {totals.awaiting} submitted invoice{totals.awaiting === 1 ? ' is' : 's are'} waiting for finance to accept {totals.awaiting === 1 ? 'it' : 'them'} and {totals.awaiting === 1 ? 'is' : 'are'} not counted — see <Link to={`/invoices?fs=New&fs=Hold&co=${company}`} className="text-blue-600 hover:underline">Invoices</Link>.</>}
                </p>
            </div>
        </div>
    )
}

/**
 * What NVS owes the people who paid suppliers upfront (MAIN-119). Accounts pays each
 * supplier Approved − Advance and repays the advance to whoever paid it, so its total
 * outflow is the approved value and each person's balance keeps returning to zero.
 */
function AdvancesPanel({ company, thisRun, nextRun }) {
    const { data: rows = [], isLoading, error } = useAdvanceBalances(company)
    const runLabel = iso => formatAs(iso, 'dd MMM')

    return (
        <section id="advances" className="space-y-2">
            <div>
                <h2 className="text-lg font-semibold text-gray-900">Advances to repay</h2>
                <p className="text-sm text-gray-500">Advances {advancePeopleNames()} paid to suppliers on {possessive(companyLabel(company))} accepted invoices, less what it has repaid them.</p>
            </div>
            <div className="bg-white rounded-xl border border-gray-200 shadow-sm overflow-x-auto">
                {isLoading ? (
                    <div className="p-6 text-center text-sm text-gray-500">Loading…</div>
                ) : error ? (
                    <div className="p-6 text-center text-sm text-red-600">Could not load advances: {error.message}</div>
                ) : (
                    <table className="min-w-full divide-y divide-gray-200 text-sm">
                        <thead className="bg-gray-50">
                            <tr>
                                <Th>Person</Th>
                                <Th>Ledger</Th>
                                <Th right>Owed</Th>
                                <Th right>Overdue</Th>
                                <Th right className="bg-amber-50">Wed {runLabel(thisRun)}</Th>
                                <Th right>Wed {runLabel(nextRun)}</Th>
                                <Th right>Later</Th>
                                <Th>Last repaid</Th>
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-gray-100">
                            {rows.map(r => {
                                const p = ADVANCE_PEOPLE.find(x => x.ledger === r.person)
                                return (
                                    <tr key={r.person} className="hover:bg-gray-50">
                                        <td className="px-3 py-3 whitespace-nowrap">
                                            <Link to={advanceStatementPath(r.person, company)} className="font-semibold text-blue-600 hover:underline">
                                                {p?.name ?? r.person}
                                            </Link>
                                        </td>
                                        <Td className="text-gray-500">{r.person}</Td>
                                        <Td right strong>{fmtMoney(r.owed)}</Td>
                                        <Td right className={r.overdue > 0 ? 'text-red-700 font-semibold' : ''}>{money(r.overdue)}</Td>
                                        <Td right className={`bg-amber-50/60 ${r.due_this_wednesday > 0 ? 'text-amber-800 font-semibold' : ''}`}>{money(r.due_this_wednesday)}</Td>
                                        <Td right>{money(r.due_next_wednesday)}</Td>
                                        <Td right>{money(r.later)}</Td>
                                        <Td className={r.last_repaid_on ? '' : 'text-gray-400'}>{r.last_repaid_on ? fmtDate(r.last_repaid_on) : 'None yet'}</Td>
                                    </tr>
                                )
                            })}
                        </tbody>
                    </table>
                )}
            </div>
        </section>
    )
}

function Th({ children, right = false, className = '' }) {
    return (
        <th className={`px-3 py-3 text-xs font-semibold text-gray-500 uppercase tracking-wide whitespace-nowrap ${right ? 'text-right' : 'text-left'} ${className}`}>
            {children}
        </th>
    )
}

function Td({ children, right = false, strong = false, className = '' }) {
    return (
        <td className={`px-3 py-3 whitespace-nowrap ${right ? 'text-right tabular-nums' : ''} ${strong ? 'font-semibold text-gray-900' : 'text-gray-700'} ${className}`}>
            {children}
        </td>
    )
}

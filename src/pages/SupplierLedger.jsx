import { Link, useSearchParams } from 'react-router-dom'
import Navigation from '../components/shared/Navigation'
import CreditDaysEditor from '../components/supplier-ledger/CreditDaysEditor'
import { Tile } from '../components/supplier-ledger/LedgerParts'
import { WEDNESDAY_TIP, fmtBalance } from '../utils/supplierLedger'
import { useAuth } from '../hooks/useAuth'
import { useSupplierBalances, useAdvanceBalances } from '../hooks/useSupplierLedger'
import { LEDGER_WRITE_ROLES, ADVANCE_PEOPLE, advancePeopleNames } from '../constants/supplierLedger'
import { upcomingRuns } from '../utils/paymentRuns'
import { exportSupplierBalances } from '../utils/supplierLedgerExport'
import { todayLocal, formatAs } from '../utils/datetime'
import { fmtMoney, fmtDate } from '../components/outsource-invoices/format'
import { formatSupplierNumber, supplierLedgerPath } from '../utils/supplierNumber'
import { LEDGER_COMPANIES, companyLedgerPath } from '../utils/companyLedger'
import { ledgerCompanyFrom, supplierLedgerHome, advanceStatementPath, possessive, tdsPayablePath } from '../utils/ledgerCompany'
import { useTdsBalance } from '../hooks/useTds'
import { companyLabel } from '../constants/vehicleCompanies'
import { invoicesHref } from '../utils/invoiceList'
import { useLocalList } from '../hooks/useLocalList'
import DataTable, { ActiveFilters, ListSearch } from '../components/shared/table/DataTable'
import { Code } from '../components/shared/CodeName'

// The statuses get_supplier_balances counts as awaiting acceptance, so the Invoices link
// lists exactly the invoices the sentence counts.
const AWAITING_ACCEPTANCE = ['New', 'New (invoice pending)', 'Resubmitted', 'Hold']

const EMPTY = []
const money = v => (v ? fmtMoney(v) : '—')
const num = v => (v === null || v === undefined ? null : Number(v))

// Sorted and filtered in the browser (MAIN-189). The dates come from the database as Indian
// dates already. "With a balance" has no column of its own: it is a shortcut and the
// filter the list opens with.
const WITH_BALANCE = 'With a balance'
const SUPPLIER_DEFAULTS = { sort: 'entity', dir: 'asc', filters: { balance: { values: [WITH_BALANCE] } } }
const SUPPLIER_OPTIONS = {
    fields: {
        entity: r => r.entity_name,
        balance: r => (num(r.outstanding) !== 0 ? WITH_BALANCE : 'Settled'),
        credit_days: r => num(r.credit_days),
        outstanding: r => num(r.outstanding),
        overdue: r => num(r.overdue),
        due_this_wednesday: r => num(r.due_this_wednesday),
        due_next_wednesday: r => num(r.due_next_wednesday),
        later: r => num(r.later),
    },
    search: r => [r.entity_name, formatSupplierNumber(r.supplier_number)],
}
const BALANCE_FILTER_COLUMN = { key: 'balance', label: 'Balance' }

const SHORTCUTS = [
    { key: 'balance', label: 'With a balance', filters: { balance: { values: [WITH_BALANCE] } } },
    { key: 'overdue', label: 'Overdue', filters: { overdue: { min: '0.01' } } },
    { key: 'all', label: 'All', filters: {} },
]

/** Money columns: right-aligned, a number "between" filter. */
const moneyColumn = (key, label, extra = {}) => ({
    key, label, sortKey: key, filter: 'number', align: 'right',
    cellClassName: `whitespace-nowrap tabular-nums ${extra.cellClassName || ''}`,
    headerClassName: extra.headerClassName,
    sortLabels: ['Smallest first', 'Largest first'],
    render: extra.render || (r => <span className="text-gray-700">{money(r[key])}</span>),
})

const dateColumn = (key, label, empty) => ({
    key, label, sortKey: key, filter: 'date',
    formatValue: d => fmtDate(d),
    render: r => (r[key] ? <span className="text-gray-700">{fmtDate(r[key])}</span> : <span className="text-gray-400">{empty}</span>),
})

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
    const { data, isLoading, error } = useSupplierBalances(company)
    const rows = data ?? EMPTY
    const local = useLocalList(rows, SUPPLIER_DEFAULTS, SUPPLIER_OPTIONS)
    const { list } = local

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

    const columns = [
        // The supplier's code in a column of its own (MAIN-196).
        {
            key: 'supplier_number', label: 'Code', sortKey: 'supplier_number', filter: 'values', formatValue: formatSupplierNumber,
            render: r => <Code>{formatSupplierNumber(r.supplier_number)}</Code>,
        },
        {
            key: 'entity', label: 'Supplier', sortKey: 'entity',
            render: r => (
                <>
                    <Link to={supplierLedgerPath(r.supplier_number, company)} className="font-semibold text-blue-600 hover:underline">
                        {r.entity_name}
                    </Link>
                    {r.awaiting_acceptance > 0 && (
                        <span className="block text-xs text-gray-500">
                            {r.awaiting_acceptance} invoice{r.awaiting_acceptance === 1 ? '' : 's'} awaiting acceptance
                        </span>
                    )}
                </>
            ),
        },
        {
            key: 'credit_days', label: 'Credit days', sortKey: 'credit_days', filter: 'number',
            sortLabels: ['Smallest first', 'Largest first'],
            render: r => <CreditDaysEditor supplierId={r.supplier_id} value={r.credit_days} canEdit={canWrite} />,
        },
        moneyColumn('outstanding', 'Outstanding', { render: r => <span className="font-semibold text-gray-900">{fmtBalance(r.outstanding, 'supplier')}</span> }),
        moneyColumn('overdue', 'Overdue', { render: r => <span className={r.overdue > 0 ? 'text-red-700 font-semibold' : 'text-gray-700'}>{money(r.overdue)}</span> }),
        moneyColumn('due_this_wednesday', `Wed ${runLabel(thisRun)}`, {
            headerClassName: 'bg-amber-50', cellClassName: 'bg-amber-50/60',
            render: r => <span className={r.due_this_wednesday > 0 ? 'text-amber-800 font-semibold' : 'text-gray-700'}>{money(r.due_this_wednesday)}</span>,
        }),
        moneyColumn('due_next_wednesday', `Wed ${runLabel(nextRun)}`),
        moneyColumn('later', 'Later'),
        dateColumn('last_payment_on', 'Last payment', 'None yet'),
        dateColumn('last_reconciled_on', 'Last reconciled', 'Never'),
    ]
    const filterColumns = [...columns, BALANCE_FILTER_COLUMN]

    // Which shortcut matches the filters as they stand, if any.
    const f = list.state.filters
    const activeShortcut = SHORTCUTS.find(sc =>
        JSON.stringify(Object.fromEntries(Object.entries(f).filter(([k]) => k === 'balance' || k === 'overdue')))
        === JSON.stringify(sc.filters))?.key
    const applyShortcut = sc => list.setFilters({ balance: sc.filters.balance ?? null, overdue: sc.filters.overdue ?? null })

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
                        onClick={() => exportSupplierBalances(local.all, { company, thisRun, nextRun, today })}
                        disabled={local.all.length === 0}
                        className="text-sm px-3 py-2 text-gray-700 bg-white border border-gray-300 rounded-lg hover:bg-gray-50 disabled:opacity-50"
                    >
                        Export to Excel
                    </button>
                </div>

                <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                    <Tile label="Total outstanding" value={fmtBalance(totals.outstanding, 'supplier')} />
                    <Tile label="Overdue" value={fmtMoney(totals.overdue)} tone={totals.overdue > 0 ? 'text-red-700' : ''} note="Missed a past Wednesday run" tip={WEDNESDAY_TIP.supplier} />
                    <Tile label="Due this Wednesday" value={fmtMoney(totals.thisWed)} tone={totals.thisWed > 0 ? 'text-amber-700' : ''} note={`Run of ${fmtDate(thisRun)}`} tip={WEDNESDAY_TIP.supplier} highlight />
                    <Tile label="Due next Wednesday" value={fmtMoney(totals.nextWed)} note={`Run of ${fmtDate(nextRun)}`} tip={WEDNESDAY_TIP.supplier} />
                </div>

                <div className="flex flex-wrap items-center gap-3">
                    <ListSearch list={list} placeholder="Search supplier or SUP code…" />
                    <div className="flex gap-1.5">
                        {SHORTCUTS.map(sc => (
                            <button
                                key={sc.key}
                                type="button"
                                aria-pressed={activeShortcut === sc.key}
                                onClick={() => applyShortcut(sc)}
                                className={`px-3 py-1 text-xs rounded-full border transition-colors ${activeShortcut === sc.key
                                    ? 'bg-blue-600 text-white border-blue-600'
                                    : 'bg-white text-gray-600 border-gray-300 hover:border-gray-400'}`}
                            >
                                {sc.label}
                            </button>
                        ))}
                    </div>
                </div>
                <ActiveFilters list={list} columns={filterColumns} defaults={local.defaults} />

                {error ? (
                    <div className="bg-white rounded-xl border border-gray-200 p-8 text-center text-sm text-red-600">Could not load the ledger: {error.message}</div>
                ) : (
                    <DataTable
                        list={list}
                        columns={columns}
                        rows={local.rows}
                        total={local.total}
                        loading={isLoading}
                        rowKey={r => r.supplier_id}
                        emptyText="No suppliers match."
                    />
                )}

                <AdvancesPanel company={company} thisRun={thisRun} nextRun={nextRun} />

                <TdsPanel company={company} />

                <p className="text-xs text-gray-500">
                    An invoice is due its submission date plus the supplier's credit days (blank counts as 0) and goes
                    in the first Wednesday run on or after that; it is overdue once that run has passed. Payments count
                    against the invoices they were recorded for; money not tied to an invoice — advances not yet adjusted
                    and reconciliation differences — is taken off the earliest-due invoices first.
                    {totals.awaiting > 0 && <> {totals.awaiting} submitted invoice{totals.awaiting === 1 ? ' is' : 's are'} waiting for finance to accept {totals.awaiting === 1 ? 'it' : 'them'} and {totals.awaiting === 1 ? 'is' : 'are'} not counted — see <Link to={invoicesHref({ financeStatuses: AWAITING_ACCEPTANCE, company })} className="text-blue-600 hover:underline">Invoices</Link>.</>}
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
// The panel is a second list on the screen, so its address parameters carry the prefix
// "a" (asort, af.person, …). It keeps the people in their usual order until sorted.
const ADVANCE_DEFAULTS = { sort: '', dir: 'asc', prefix: 'a' }
const personName = r => ADVANCE_PEOPLE.find(x => x.ledger === r.person)?.name ?? r.person
const ADVANCE_OPTIONS = {
    fields: {
        name: personName,
        owed: r => num(r.owed),
        overdue: r => num(r.overdue),
        due_this_wednesday: r => num(r.due_this_wednesday),
        due_next_wednesday: r => num(r.due_next_wednesday),
        later: r => num(r.later),
    },
    search: r => [personName(r), r.person],
}

function AdvancesPanel({ company, thisRun, nextRun }) {
    const { data, isLoading, error } = useAdvanceBalances(company)
    const local = useLocalList(data ?? EMPTY, ADVANCE_DEFAULTS, ADVANCE_OPTIONS)
    const runLabel = iso => formatAs(iso, 'dd MMM')

    const columns = [
        {
            key: 'name', label: 'Person', sortKey: 'name',
            render: r => (
                <Link to={advanceStatementPath(r.person, company)} className="font-semibold text-blue-600 hover:underline">
                    {personName(r)}
                </Link>
            ),
        },
        { key: 'person', label: 'Ledger', sortKey: 'person', filter: 'values', render: r => <span className="text-gray-500">{r.person}</span> },
        moneyColumn('owed', 'Owed', { render: r => <span className="font-semibold text-gray-900">{fmtBalance(r.owed, 'person')}</span> }),
        moneyColumn('overdue', 'Overdue', { render: r => <span className={r.overdue > 0 ? 'text-red-700 font-semibold' : 'text-gray-700'}>{money(r.overdue)}</span> }),
        moneyColumn('due_this_wednesday', `Wed ${runLabel(thisRun)}`, {
            headerClassName: 'bg-amber-50', cellClassName: 'bg-amber-50/60',
            render: r => <span className={r.due_this_wednesday > 0 ? 'text-amber-800 font-semibold' : 'text-gray-700'}>{money(r.due_this_wednesday)}</span>,
        }),
        moneyColumn('due_next_wednesday', `Wed ${runLabel(nextRun)}`),
        moneyColumn('later', 'Later'),
        dateColumn('last_repaid_on', 'Last repaid', 'None yet'),
        dateColumn('last_reconciled_on', 'Last reconciled', 'Never'),
    ]

    return (
        <section id="advances" className="space-y-2">
            <div>
                <h2 className="text-lg font-semibold text-gray-900">Advances to repay</h2>
                <p className="text-sm text-gray-500">Advances {advancePeopleNames()} paid to suppliers on {possessive(companyLabel(company))} accepted invoices, less what it has repaid them, including money given to them ahead of time and any difference posted by reconciling a balance.</p>
            </div>
            <ActiveFilters list={local.list} columns={columns} defaults={local.defaults} />
            {error ? (
                <div className="bg-white rounded-xl border border-gray-200 p-6 text-center text-sm text-red-600">Could not load advances: {error.message}</div>
            ) : (
                <DataTable
                    list={local.list}
                    columns={columns}
                    rows={local.rows}
                    total={local.total}
                    loading={isLoading}
                    rowKey={r => r.person}
                    emptyText="No one matches."
                />
            )}
        </section>
    )
}

/**
 * TDS to pay the government (MAIN-222): what this company has deducted from suppliers' labour on
 * accepted invoices, less the TDS payments it has made. One row; the name opens its statement.
 */
function TdsPanel({ company }) {
    const { data: b, isLoading, error } = useTdsBalance(company)
    const th = 'px-3 py-2 text-xs font-semibold text-gray-500 uppercase tracking-wide whitespace-nowrap'
    const td = 'px-3 py-3 whitespace-nowrap'
    return (
        <section id="tds" className="space-y-2">
            <div>
                <h2 className="text-lg font-semibold text-gray-900">TDS to pay the government</h2>
                <p className="text-sm text-gray-500">
                    TDS {companyLabel(company)} has deducted from suppliers&apos; labour on accepted invoices, less the TDS payments it has made.
                    Each month&apos;s TDS is due by the 7th of the next month.
                </p>
            </div>
            {error ? (
                <div className="bg-white rounded-xl border border-gray-200 p-6 text-center text-sm text-red-600">Could not load the TDS to pay: {error.message}</div>
            ) : (
                <div className="bg-white rounded-xl border border-gray-200 overflow-x-auto">
                    <table className="min-w-full text-sm">
                        <thead className="bg-gray-50">
                            <tr>
                                <th className={`${th} text-left`}>Account</th>
                                <th className={`${th} text-right`}>To pay</th>
                                <th className={`${th} text-right`}>Overdue</th>
                                <th className={`${th} text-right bg-amber-50`}>{b ? `Due ${formatAs(b.next_due_date, 'dd MMM')}` : 'Due'}</th>
                                <th className={`${th} text-right`}>Later</th>
                                <th className={`${th} text-left`}>Last TDS payment</th>
                                <th className={`${th} text-left`}>Last reconciled</th>
                            </tr>
                        </thead>
                        <tbody>
                            {isLoading || !b ? (
                                <tr><td colSpan={7} className={`${td} text-gray-500`}>Loading…</td></tr>
                            ) : (
                                <tr>
                                    <td className={td}>
                                        <Link to={tdsPayablePath(company)} className="font-semibold text-blue-600 hover:underline">TDS payable</Link>
                                    </td>
                                    <td className={`${td} text-right tabular-nums font-semibold text-gray-900`}>{fmtBalance(b.owed, 'tds')}</td>
                                    <td className={`${td} text-right tabular-nums ${b.overdue > 0 ? 'text-red-700 font-semibold' : 'text-gray-700'}`}>{money(b.overdue)}</td>
                                    <td className={`${td} text-right tabular-nums bg-amber-50/60 ${b.due_next > 0 ? 'text-amber-800 font-semibold' : 'text-gray-700'}`}>{money(b.due_next)}</td>
                                    <td className={`${td} text-right tabular-nums text-gray-700`}>{money(b.later)}</td>
                                    <td className={td}>{b.last_paid_on ? fmtDate(b.last_paid_on) : <span className="text-gray-400">None yet</span>}</td>
                                    <td className={td}>{b.last_reconciled_on ? fmtDate(b.last_reconciled_on) : <span className="text-gray-400">Never</span>}</td>
                                </tr>
                            )}
                        </tbody>
                    </table>
                </div>
            )}
        </section>
    )
}

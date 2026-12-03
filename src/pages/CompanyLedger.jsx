import { useMemo, useState } from 'react'
import { Link, Navigate, useParams } from 'react-router-dom'
import Navigation from '../components/shared/Navigation'
import DataTable, { ActiveFilters, ListSearch } from '../components/shared/table/DataTable'
import { Tile } from '../components/supplier-ledger/LedgerParts'
import ReasonModal from '../components/supplier-ledger/ReasonModal'
import ReconcileCompanyModal from '../components/company-ledger/ReconcileCompanyModal'
import { useCompanyLedger, useReverseCompanyLedgerAdjustment } from '../hooks/useCompanyLedger'
import { useLocalList } from '../hooks/useLocalList'
import { useAuth } from '../hooks/useAuth'
import { useToast } from '../hooks/useFeedback'
import {
    LEDGER_COMPANIES, ENTRY_TAGS, GST_STATUSES, RECONCILE_FIGURES, companyFromSlug, companyLedgerPath,
    describeEntry, owedWording, ledgerTotals, isAdjustment, isSigned, isVoided, lineAmount, lastReconciled, entryIstDay,
} from '../utils/companyLedger'
import { companyLabel } from '../constants/vehicleCompanies'
import { LEDGER_WRITE_ROLES } from '../constants/supplierLedger'
import { exportCompanyLedger } from '../utils/companyLedgerExport'
import { isActiveFilter } from '../utils/listQuery'
import { todayLocal } from '../utils/datetime'
import { fmtMoney, fmtDate, fmtDateTime } from '../components/outsource-invoices/format'
import { SupplierCode } from '../components/shared/CodeName'
import { NO_SUPPLIER_CODE } from '../utils/codeLabels'
import { formatSupplierNumber } from '../utils/supplierNumber'

// Oldest first, as recorded; no date range until one is chosen (MAIN-186).
const LEDGER_DEFAULTS = Object.freeze({ sort: 'order', dir: 'asc', from: '', to: '' })

// How each sort and filter key reads a line (useLocalList). Only the ledger order sorts:
// the running totals mean nothing in any other order.
const LIST_OPTIONS = {
    fields: {
        order: l => l._order,
        kind: l => l.kind,
        gst_status: l => (isAdjustment(l) ? null : l.gst_status),
        amount: l => lineAmount(l),
        gst: l => (isAdjustment(l) || l.gst == null ? null : Number(l.gst)),
        // MAIN-196: the supplier's code; NA for a purchase with only a typed supplier,
        // blank for a line with no supplier (sales, transfers, adjustments).
        supplier_code: l => (l.detail?.supplier_number != null ? Number(l.detail.supplier_number)
            : l.detail?.supplier ? NO_SUPPLIER_CODE : null),
    },
    dateField: entryIstDay,
}

/**
 * One company's ledger (MAIN-156, epic MAIN-154): every purchase and accepted invoice
 * billed to it, and every vehicle sale between the two companies, in the order recorded.
 * Two running columns — spent to date, and owed between the companies — because adding
 * them together would mean nothing. Every line is derived, except the reconciliation
 * adjustments finance and super_admin post against Tally (MAIN-163) — each figure on its own.
 */
export default function CompanyLedger() {
    const { company: slug } = useParams()
    const company = companyFromSlug(slug)
    if (!company) return <Navigate to={companyLedgerPath('nvs_travels')} replace />
    return <Ledger key={company} company={company} />
}

function Ledger({ company }) {
    const { data: lines = [], isLoading, error } = useCompanyLedger(company)
    const today = todayLocal()
    const name = companyLabel(company)
    const { userProfile } = useAuth()
    const canWrite = LEDGER_WRITE_ROLES.includes(userProfile?.role)
    const reverse = useReverseCompanyLedgerAdjustment()
    const toast = useToast()
    const [dialog, setDialog] = useState(null)
    const close = () => setDialog(null)
    const reconciledNote = balance => {
        const day = lastReconciled(lines, balance)
        return day ? `Last reconciled as of ${fmtDate(day)}` : 'Not reconciled yet'
    }

    // Each line keeps its place in the ledger, which is the only order offered.
    const ordered = useMemo(() => lines.map((l, i) => ({ ...l, _order: i })), [lines])
    const options = useMemo(() => ({
        ...LIST_OPTIONS,
        search: l => {
            const { title, sub, link } = describeEntry(l, company)
            return [ENTRY_TAGS[l.kind]?.label, title, sub, link?.label]
        },
    }), [company])
    const { list, rows, total, all: matching } = useLocalList(ordered, LEDGER_DEFAULTS, options)
    const { from, to } = list.state
    // A column filter or the search leaves entries out; the date range alone does not break
    // the running order, so the last entry's totals are still the balance at its end.
    const narrowed = !!list.state.search?.trim() || Object.values(list.state.filters).some(isActiveFilter)

    const all = ledgerTotals(lines)
    const last = lines[lines.length - 1]
    const shown = ledgerTotals(matching)
    const lastShown = [...matching].sort((x, y) => x._order - y._order).at(-1)

    const columns = useMemo(() => [
        {
            key: 'entered', label: 'Entered', sortKey: 'order', sortLabels: ['Oldest first', 'Newest first'],
            cellClassName: 'whitespace-nowrap align-top',
            render: l => fmtDateTime(l.entry_at),
        },
        {
            key: 'entry', label: 'Entry', filter: 'values', filterKey: 'kind',
            formatValue: v => ENTRY_TAGS[v]?.label ?? v,
            cellClassName: 'align-top min-w-[22rem]',
            render: l => (
                <EntryCell
                    line={l}
                    company={company}
                    onReverse={canWrite && l.kind === 'adjustment' ? () => setDialog({ type: 'reverse', line: l }) : null}
                />
            ),
        },
        {
            key: 'supplier_code', label: 'Supplier code', filter: 'values', blankLabel: '—',
            formatValue: v => (v === NO_SUPPLIER_CODE ? v : formatSupplierNumber(v)),
            cellClassName: 'whitespace-nowrap align-top',
            render: l => (l.detail?.supplier
                ? <SupplierCode name={l.detail.supplier} number={l.detail.supplier_number} />
                : <span className="text-gray-300">—</span>),
        },
        {
            key: 'amount', label: 'Amount', filter: 'number', align: 'right', formatValue: v => fmtMoney(v),
            cellClassName: 'whitespace-nowrap align-top tabular-nums',
            render: l => {
                const amount = lineAmount(l)
                return (
                    <span className={isVoided(l) ? 'line-through text-gray-400' : ''}>
                        {isSigned(l) ? signedMoney(amount) : fmtMoney(amount)}
                        {isAdjustment(l) && <span className="block text-[11px] font-normal text-gray-500 no-underline">{RECONCILE_FIGURES[l.detail?.balance]?.label}</span>}
                    </span>
                )
            },
        },
        {
            key: 'gst', label: 'GST', filter: 'number', align: 'right', formatValue: v => fmtMoney(v),
            cellClassName: 'whitespace-nowrap align-top tabular-nums',
            render: l => (isAdjustment(l) ? <span className="text-gray-400">—</span>
                : l.gst == null ? <span className="text-xs text-gray-400">Not recorded</span>
                : isSigned(l) ? signedMoney(Number(l.gst)) : fmtMoney(l.gst)),
        },
        {
            key: 'gst_status', label: 'GST status', filter: 'values',
            formatValue: v => GST_STATUSES[v]?.label ?? v,
            cellClassName: 'whitespace-nowrap align-top',
            render: l => {
                if (isAdjustment(l)) return ''
                const status = GST_STATUSES[l.gst_status]
                return <span className={`text-xs font-medium ${status?.className ?? ''}`}>{status?.label ?? l.gst_status}</span>
            },
        },
        {
            key: 'spent_to_date', label: 'Spent to date', align: 'right',
            cellClassName: 'whitespace-nowrap align-top tabular-nums font-semibold text-gray-900',
            render: l => fmtMoney(l.spent_to_date),
        },
        {
            key: 'owed_balance', label: 'Owed between companies', align: 'right',
            cellClassName: 'whitespace-nowrap align-top tabular-nums font-semibold text-gray-900',
            render: l => <Owed value={l.owed_balance} company={company} />,
        },
    ], [company, canWrite])

    const footer = (
        <tr className="border-t-2 border-gray-200 font-semibold text-gray-900">
            <td className="px-4 py-3" colSpan={2}>
                {total} entr{total === 1 ? 'y' : 'ies'}{narrowed ? ' matching the filters' : ''}{to ? `, to end of ${fmtDate(to)}` : ''}
                <span className="block text-xs font-normal text-gray-500">Amount and GST totals: spending only, with its adjustments — every matching entry, not just this page</span>
            </td>
            <td className="px-4 py-3 text-right tabular-nums whitespace-nowrap">{signedTotal(shown.spent)}</td>
            <td className="px-4 py-3 text-right tabular-nums whitespace-nowrap">{signedTotal(shown.spendGst)}</td>
            <td />
            {narrowed || !lastShown ? (
                <td colSpan={2} className="px-4 py-3 text-right text-xs font-normal text-gray-500">No closing figure while entries are filtered out</td>
            ) : (
                <>
                    <td className="px-4 py-3 text-right tabular-nums whitespace-nowrap font-bold">{fmtMoney(lastShown.spent_to_date)}</td>
                    <td className="px-4 py-3 text-right tabular-nums whitespace-nowrap font-bold"><Owed value={lastShown.owed_balance} company={company} /></td>
                </>
            )}
        </tr>
    )

    return (
        <div className="min-h-screen bg-gray-50">
            <Navigation breadcrumbs={[{ label: 'Company ledger', href: '/company-ledger' }, { label: name }]} />
            <div className="max-w-7xl mx-auto px-4 sm:px-6 py-6 space-y-5">
                <div className="flex flex-wrap items-start justify-between gap-4">
                    <div>
                        <h1 className="text-2xl font-bold text-gray-900">Company ledger</h1>
                        <div className="mt-2 inline-flex rounded-lg border border-gray-300 bg-white p-0.5" role="tablist">
                            {LEDGER_COMPANIES.map(c => (
                                <Link
                                    key={c.value}
                                    to={companyLedgerPath(c.value)}
                                    role="tab"
                                    aria-selected={c.value === company}
                                    className={`px-3 py-1.5 text-sm rounded-md ${c.value === company ? 'bg-blue-600 text-white font-medium' : 'text-gray-700 hover:bg-gray-50'}`}
                                >
                                    {c.label}
                                </Link>
                            ))}
                        </div>
                    </div>
                    <div className="flex flex-col items-start sm:items-end gap-1">
                        <div className="flex flex-wrap gap-2">
                            {canWrite && (
                                <button
                                    type="button"
                                    onClick={() => setDialog({ type: 'reconcile' })}
                                    disabled={isLoading || !!error}
                                    className="text-sm px-3 py-2 text-white bg-blue-600 rounded-lg hover:bg-blue-700 disabled:opacity-50"
                                >
                                    Reconcile with Tally
                                </button>
                            )}
                            <button
                                type="button"
                                onClick={() => exportCompanyLedger(company, lines, { from, to, today })}
                                disabled={lines.length === 0}
                                className="text-sm px-3 py-2 text-gray-700 bg-white border border-gray-300 rounded-lg hover:bg-gray-50 disabled:opacity-50"
                            >
                                Export statement
                            </button>
                        </div>
                        <p className="text-xs text-gray-500 max-w-xs sm:text-right">
                            The export is a statement for the date range — opening balance, every entry oldest first, closing balance.
                            Column filters and search are not applied to it.
                        </p>
                    </div>
                </div>

                {error ? (
                    <div className="p-8 text-center text-sm text-red-600">Could not load the ledger: {error.message}</div>
                ) : (
                    <>
                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                            <Tile label="Spent to date" value={fmtMoney(all.spent)} note={`Purchases and invoices, incl. GST · ${reconciledNote('spent')}`} />
                            <Tile label="GST in spending" value={fmtMoney(all.spendGst)} note={all.gstNotRecorded > 0 ? `+ ${all.gstNotRecorded} invoice${all.gstNotRecorded === 1 ? '' : 's'} with GST not recorded` : 'Included in Spent to date'} />
                            <Tile
                                label="Owed between companies"
                                value={fmtMoney(Math.abs(Number(last?.owed_balance ?? 0)))}
                                note={`${owedWording(last?.owed_balance, company)} · ${reconciledNote('owed')}`}
                                highlight
                            />
                        </div>

                        <GstBreakdown totals={all} />

                        <div className="flex flex-wrap gap-2 items-center">
                            <div className="flex flex-wrap items-center gap-2 text-sm">
                                <span className="text-gray-600">Entered from</span>
                                <span className="inline-flex items-center gap-2">
                                <input type="date" aria-label="From date" value={from} max={to || today}
                                    onChange={e => list.setDateRange({ start: e.target.value, end: to })}
                                    className="min-h-[44px] border border-gray-300 rounded-lg px-2 focus:outline-none focus:ring-2 focus:ring-blue-500" />
                                <span className="text-gray-500">to</span>
                                <input type="date" aria-label="To date" value={to} min={from || undefined} max={today}
                                    onChange={e => list.setDateRange({ start: from, end: e.target.value })}
                                    className="min-h-[44px] border border-gray-300 rounded-lg px-2 focus:outline-none focus:ring-2 focus:ring-blue-500" />
                                </span>
                            </div>
                            <ListSearch list={list} placeholder="Search invoice no, supplier, SUP or PRT code, vehicle, PI-, MVI-, job card…" />
                        </div>

                        <ActiveFilters
                            list={list}
                            columns={columns}
                            defaults={LEDGER_DEFAULTS}
                            extra={(from || to) ? (
                                <button
                                    type="button"
                                    onClick={() => list.setDateRange({ start: '', end: '' })}
                                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border border-blue-200 bg-blue-50 text-blue-800 text-xs hover:bg-blue-100"
                                    aria-label="Remove the date range"
                                >
                                    Entered: {from ? fmtDate(from) : '…'} – {to ? fmtDate(to) : '…'} ✕
                                </button>
                            ) : null}
                        />

                        <DataTable
                            list={list}
                            columns={columns}
                            rows={rows}
                            total={total}
                            loading={isLoading}
                            rowKey={l => l.kind + l.line_id}
                            footer={footer}
                            rowClassName={() => 'text-gray-700'}
                            emptyText={lines.length === 0 ? `Nothing in ${name}'s ledger yet.` : 'No entries match.'}
                        />
                        {(from || to || narrowed) && total > 0 && (
                            <p className="text-xs text-gray-500">
                                {narrowed ? 'Some entries are filtered out. ' : ''}
                                Spent to date and Owed between companies are running totals over every entry from the first
                                in the ledger, whatever is filtered. The Amount and GST totals cover the spending in the entries shown.
                            </p>
                        )}

                        <p className="text-xs text-gray-500">
                            An invoice enters when finance accepts it, and leaves again if it goes back to Hold or on to Reject.
                            A purchase recorded before purchases went to finance counts from when it was recorded. Spares used on
                            an in-house job card are not entered: their cost was counted when the stock was bought. A vehicle bought
                            from the other company counts in Owed between companies, not in Spent. A spare transferred from the other
                            company&apos;s stock to this company&apos;s vehicle adds to this company&apos;s Spent and to what it owes; one
                            transferred to the other company&apos;s vehicle takes it off this company&apos;s Spent and is owed back. Removing
                            the spare reverses it on the day it was removed. Spares used before transfers were recorded are
                            transferred on the day they were used, at their current cost. A job card invoice from before go-live
                            stays with NVS Travels; if the card belongs to Pvt Ltd, an invoice transfer moves its Approved Amount
                            across once finance accepts it. The other company&apos;s scrap used on a refurbishment is a scrap
                            transfer at the value the exec gave, and works like a spare transfer. A reconciliation adjustment
                            moves only the figure it reconciles, and has no GST.
                        </p>
                    </>
                )}
            </div>

            {dialog?.type === 'reconcile' && (
                <ReconcileCompanyModal
                    company={company}
                    lines={lines}
                    onClose={close}
                    onDone={agree => {
                        close()
                        toast.success(agree ? 'Reconciliation recorded — the figures agree.' : 'Adjustment posted.')
                    }}
                />
            )}
            {dialog?.type === 'reverse' && (
                <ReasonModal
                    title="Reverse adjustment"
                    subtitle={`${RECONCILE_FIGURES[dialog.line.detail?.balance]?.label ?? ''} · as of ${fmtDate(dialog.line.detail?.as_of)} · ${signedMoney(lineAmount(dialog.line))}`}
                    intro="For an adjustment posted in error. It stays on the ledger, struck through, and the figure goes back to what it was without it."
                    keepLabel="Keep adjustment"
                    confirmLabel="Reverse adjustment"
                    mutation={reverse}
                    onConfirm={reason => reverse.mutate({ adjustmentId: dialog.line.line_id, reason }, {
                        onSuccess: () => { close(); toast.success('Adjustment reversed.') },
                    })}
                    onClose={close}
                />
            )}
        </div>
    )
}

const signedMoney = v => (v === 0 ? fmtMoney(0) : `${v < 0 ? '−' : '+'} ${fmtMoney(Math.abs(v))}`)
// A total is shown plain, with a minus only when it is below zero.
const signedTotal = v => (v < 0 ? signedMoney(v) : fmtMoney(v))

function GstBreakdown({ totals }) {
    const parts = Object.entries(GST_STATUSES).filter(([k]) => totals.gstByStatus[k] !== 0)
    if (parts.length === 0 && totals.gstNotRecorded === 0) return null
    return (
        <section className="bg-white rounded-xl border border-gray-200 shadow-sm p-4">
            <h2 className="text-sm font-semibold text-gray-600 uppercase tracking-wider mb-3">GST by status</h2>
            <dl className="flex flex-wrap gap-x-8 gap-y-3 text-sm">
                {parts.map(([k, s]) => (
                    <div key={k}>
                        <dt className={`text-xs font-medium ${s.className}`}>{s.label}</dt>
                        <dd className="font-semibold text-gray-900 tabular-nums">{fmtMoney(totals.gstByStatus[k])}</dd>
                    </div>
                ))}
                {totals.gstNotRecorded > 0 && (
                    <div>
                        <dt className="text-xs font-medium text-gray-500">Not recorded</dt>
                        <dd className="text-gray-700">
                            {totals.gstNotRecorded} job card / multi-vehicle invoice{totals.gstNotRecorded === 1 ? '' : 's'} ({fmtMoney(totals.gstNotRecordedAmount)})
                        </dd>
                    </div>
                )}
            </dl>
            <p className="text-xs text-gray-500 mt-3">
                Claimed = GST reconciled &amp; closed · No GST = GST not applicable &amp; closed · Not yet reconciled = still Accepted ·
                Unknown = a purchase recorded before purchases went to finance.
                A job card or multi-vehicle invoice counts its bill&apos;s GST in proportion to the Approved Amount
                (GST × Approved ÷ Invoice Value); Not recorded = an invoice saved without a GST breakdown.
            </p>
        </section>
    )
}

function EntryCell({ line, company, onReverse }) {
    const { title, sub, link } = describeEntry(line, company)
    const tag = ENTRY_TAGS[line.kind]
    return (
        <>
            <span className={`inline-block text-[11px] font-semibold px-2 py-0.5 rounded-full mr-2 ${tag?.className ?? 'bg-gray-100 text-gray-700'}`}>{tag?.label ?? line.kind}</span>
            <span className={isVoided(line) ? 'line-through text-gray-400' : ''}>{title}</span>
            {link && <> · <Link to={link.to} className="text-blue-600 hover:underline">{link.label}</Link></>}
            {sub && <span className="block text-xs text-gray-500 mt-0.5">{sub}</span>}
            {onReverse && (
                <button type="button" onClick={onReverse} className="block text-xs text-red-600 hover:underline mt-1">Reverse</button>
            )}
        </>
    )
}

function Owed({ value, company }) {
    return (
        <>
            {fmtMoney(Math.abs(Number(value ?? 0)))}
            <span className="block text-[11px] font-normal text-gray-500">{owedWording(value, company)}</span>
        </>
    )
}

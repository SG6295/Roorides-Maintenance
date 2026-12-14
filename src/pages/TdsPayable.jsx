import { useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import Navigation from '../components/shared/Navigation'
import RecordTdsPaymentModal from '../components/supplier-ledger/RecordTdsPaymentModal'
import ReconcileModal from '../components/supplier-ledger/ReconcileModal'
import ReasonModal from '../components/supplier-ledger/ReasonModal'
import { LedgerTable, Tile } from '../components/supplier-ledger/LedgerParts'
import { useAuth } from '../hooks/useAuth'
import {
    useTdsBalance, useTdsStatement, useTdsPaymentChoices, useRecordTdsPayment, useCancelTdsPayment,
    useReconcileTdsBalance, useReverseTdsAdjustment,
} from '../hooks/useTds'
import { LEDGER_WRITE_ROLES } from '../constants/supplierLedger'
import { fmtBalance } from '../utils/supplierLedger'
import { TDS_RECONCILE_SOURCES, asTdsLine, describeTdsLine, quarterOf } from '../utils/tdsLedger'
import { exportTdsReturn, exportTdsStatement } from '../utils/supplierLedgerExport'
import { todayLocal } from '../utils/datetime'
import { istToday } from '../utils/maintenanceCost'
import { fmtMoney, fmtDate } from '../components/outsource-invoices/format'
import { ledgerCompanyFrom, supplierLedgerHome, possessive } from '../utils/ledgerCompany'
import { companyLabel } from '../constants/vehicleCompanies'

/**
 * TDS to pay the government (MAIN-222), one company's (`?co=`): each accepted invoice's TDS as
 * owed, due by the 7th of the month after it was accepted; each TDS payment (a challan) as paid;
 * reconciliations against Tally or TRACES. Built like a person's Advances to repay page: finance
 * and super admin record, cancel and reconcile; maintenance execs view.
 */
export default function TdsPayable() {
    const [searchParams] = useSearchParams()
    const company = ledgerCompanyFrom(searchParams)
    const companyName = companyLabel(company)
    const { userProfile } = useAuth()
    const canWrite = LEDGER_WRITE_ROLES.includes(userProfile?.role)
    const { data: bal, isLoading } = useTdsBalance(company)
    const { data: rawLines = [], isLoading: linesLoading } = useTdsStatement(company)
    const lines = rawLines.map(asTdsLine)
    const [dialog, setDialog] = useState(null)
    const choices = useTdsPaymentChoices(company, dialog?.type === 'pay')
    const record = useRecordTdsPayment()
    const cancel = useCancelTdsPayment()
    const reconcile = useReconcileTdsBalance()
    const reverse = useReverseTdsAdjustment()
    const today = todayLocal()
    const [exporting, setExporting] = useState(false)
    const [period, setPeriod] = useState(() => quarterOf(istToday()))

    if (isLoading || !bal) return <Page company={company}><div className="p-8 text-center text-sm text-gray-500">Loading…</div></Page>

    const close = () => setDialog(null)
    const actionFor = line => {
        if (!canWrite) return null
        if (line.kind === 'payment') return { label: 'Cancel', onClick: () => setDialog({ type: 'cancel', line }) }
        if (line.kind === 'adjustment') return { label: 'Reverse', onClick: () => setDialog({ type: 'reverse', line }) }
        return null
    }

    return (
        <Page company={company}>
            <div className="flex flex-wrap items-start justify-between gap-4">
                <div>
                    <h1 className="text-2xl font-bold text-gray-900">TDS to pay the government</h1>
                    <p className="text-sm text-gray-600 mt-1">
                        <span className="font-medium text-gray-800">{companyName}</span> · TDS deducted from suppliers' labour on {possessive(companyName)} accepted invoices.
                        Due by the 7th of the month after the invoice was accepted.
                    </p>
                    <p className="text-sm text-gray-600 mt-1">
                        {bal.last_reconciled_on ? `Last reconciled as of ${fmtDate(bal.last_reconciled_on)}` : 'Not reconciled yet'}
                    </p>
                </div>
                <div className="flex flex-wrap gap-2 relative">
                    <button type="button" onClick={() => setExporting(x => !x)} disabled={lines.length === 0}
                        className="text-sm px-3 py-2 text-gray-700 bg-white border border-gray-300 rounded-lg hover:bg-gray-50 disabled:opacity-50">
                        Export to Excel ▾
                    </button>
                    {canWrite && (
                        <>
                            <button type="button" onClick={() => setDialog({ type: 'reconcile' })} className="text-sm px-3 py-2 text-gray-700 bg-white border border-gray-300 rounded-lg hover:bg-gray-50">
                                Reconcile balance
                            </button>
                            <button type="button" onClick={() => setDialog({ type: 'pay' })} className="text-sm px-3 py-2 font-medium text-white bg-blue-600 rounded-lg hover:bg-blue-700">
                                Record TDS payment
                            </button>
                        </>
                    )}
                    {exporting && (
                        <div className="absolute right-0 top-11 z-20 w-80 bg-white border border-gray-200 rounded-xl shadow-lg p-4 space-y-3">
                            <p className="text-xs text-gray-600">Period (Indian dates). It starts on this quarter.</p>
                            <div className="grid grid-cols-2 gap-2">
                                <label className="text-xs text-gray-600">From
                                    <input type="date" value={period.from} onChange={e => setPeriod(p => ({ ...p, from: e.target.value }))}
                                        className="mt-1 w-full text-sm border border-gray-300 rounded-lg px-2 py-1.5" />
                                </label>
                                <label className="text-xs text-gray-600">To
                                    <input type="date" value={period.to} onChange={e => setPeriod(p => ({ ...p, to: e.target.value }))}
                                        className="mt-1 w-full text-sm border border-gray-300 rounded-lg px-2 py-1.5" />
                                </label>
                            </div>
                            <button type="button" onClick={() => { exportTdsStatement(company, lines, period, today); setExporting(false) }}
                                className="w-full text-left text-sm px-3 py-2 rounded-lg border border-gray-200 hover:bg-gray-50">
                                <span className="font-medium text-gray-900">Statement</span>
                                <span className="block text-xs text-gray-500">Opening balance, entries oldest first, closing balance</span>
                            </button>
                            <button type="button" onClick={() => { exportTdsReturn(company, lines, period, today); setExporting(false) }}
                                className="w-full text-left text-sm px-3 py-2 rounded-lg border border-gray-200 hover:bg-gray-50">
                                <span className="font-medium text-gray-900">TDS return sheet</span>
                                <span className="block text-xs text-gray-500">One row per TDS entry accepted in the period, for the quarterly TDS filing</span>
                            </button>
                        </div>
                    )}
                </div>
            </div>

            <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                <Tile label="To pay" value={fmtBalance(bal.owed, 'tds')} />
                <Tile label="Overdue" value={fmtMoney(bal.overdue)} tone={bal.overdue > 0 ? 'text-red-700' : ''} note="Past its 7th" />
                <Tile label={`Due by ${fmtDate(bal.next_due_date)}`} value={fmtMoney(bal.due_next)} tone={bal.due_next > 0 ? 'text-amber-700' : ''} highlight />
                <Tile label="Later" value={fmtMoney(bal.later)} />
            </div>

            <LedgerTable
                lines={lines}
                loading={linesLoading}
                describe={describeTdsLine}
                side="tds"
                actionFor={actionFor}
                hasActions={canWrite}
                emptyText={`No TDS on ${possessive(companyName)} accepted invoices yet.`}
            />

            <p className="text-xs text-gray-500">
                Entries are in the order they were recorded. Only {possessive(companyName)} TDS is here; the other company's is on its own tab.
                A TDS payment recorded by mistake is cancelled with a reason, and its entries go back to "to pay".
            </p>

            {dialog?.type === 'pay' && (
                <RecordTdsPaymentModal
                    company={company}
                    balance={bal.owed}
                    choices={choices}
                    mutation={record}
                    onSubmit={payment => record.mutate(payment, { onSuccess: close })}
                    onClose={close}
                />
            )}
            {dialog?.type === 'cancel' && (
                <ReasonModal
                    title="Cancel TDS payment"
                    subtitle={`Challan ${dialog.line.detail?.challan_no} · ${fmtMoney(-Number(dialog.line.amount))}`}
                    intro="For a payment that failed or was recorded wrongly. It stays on the statement, marked cancelled, and the TDS entries it covered are to pay again."
                    keepLabel="Keep TDS payment"
                    confirmLabel="Cancel TDS payment"
                    mutation={cancel}
                    onConfirm={reason => cancel.mutate({ paymentId: dialog.line.line_id, reason }, { onSuccess: close })}
                    onClose={close}
                />
            )}
            {dialog?.type === 'reconcile' && (
                <ReconcileModal
                    company={company}
                    subtitle="TDS to pay the government"
                    lines={lines}
                    sources={TDS_RECONCILE_SOURCES}
                    sourcePhrase="in Tally or on TRACES (the TDS portal)"
                    owesLabel="Company owes the government"
                    heldLabel="Company has paid ahead"
                    mutation={reconcile}
                    onSubmit={r => reconcile.mutate({
                        company, as_of: r.asOf, confirmed_against: r.confirmedAgainst,
                        confirmed_balance: r.confirmedBalance, reason: r.reason,
                    }, { onSuccess: close })}
                    onClose={close}
                />
            )}
            {dialog?.type === 'reverse' && (
                <ReasonModal
                    title="Reverse adjustment"
                    subtitle={`TDS · as of ${fmtDate(dialog.line.detail?.as_of)} · ${Number(dialog.line.amount) < 0 ? '−' : '+'} ${fmtMoney(Math.abs(Number(dialog.line.amount)))}`}
                    intro="For an adjustment posted in error. It stays on the statement, struck through, and the balance goes back to what it was without it."
                    keepLabel="Keep adjustment"
                    confirmLabel="Reverse adjustment"
                    mutation={reverse}
                    onConfirm={reason => reverse.mutate({ adjustmentId: dialog.line.line_id, reason }, { onSuccess: close })}
                    onClose={close}
                />
            )}
        </Page>
    )
}

function Page({ company, children }) {
    return (
        <div className="min-h-screen bg-gray-50">
            <Navigation breadcrumbs={[
                { label: 'Supplier ledger', href: supplierLedgerHome(company) },
                { label: companyLabel(company), href: supplierLedgerHome(company) },
                { label: 'TDS to pay the government' },
            ]} />
            <div className="max-w-7xl mx-auto px-4 sm:px-6 py-6 space-y-5">{children}</div>
        </div>
    )
}

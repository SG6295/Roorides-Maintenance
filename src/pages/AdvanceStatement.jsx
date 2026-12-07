import { useState } from 'react'
import { useParams, useSearchParams } from 'react-router-dom'
import Navigation from '../components/shared/Navigation'
import RecordPaymentModal from '../components/supplier-ledger/RecordPaymentModal'
import ReconcileModal from '../components/supplier-ledger/ReconcileModal'
import ReasonModal from '../components/supplier-ledger/ReasonModal'
import { LedgerTable, OpenItems, Tile } from '../components/supplier-ledger/LedgerParts'
import { useAuth } from '../hooks/useAuth'
import {
    useAdvanceBalances, useAdvanceStatement, useAdvanceOpenItems, useAdvanceRepaymentChoices,
    useRecordAdvanceRepayment, useCancelAdvanceRepayment, useReconcileAdvanceBalance, useReverseAdvanceAdjustment,
} from '../hooks/useSupplierLedger'
import { ADVANCE_PEOPLE, ADVANCE_RECONCILE_SOURCES, LEDGER_WRITE_ROLES } from '../constants/supplierLedger'
import { describeAdvanceLine, WEDNESDAY_TIP } from '../utils/supplierLedger'
import { upcomingRuns } from '../utils/paymentRuns'
import { exportAdvanceStatement } from '../utils/supplierLedgerExport'
import { todayLocal } from '../utils/datetime'
import { fmtMoney, fmtDate } from '../components/outsource-invoices/format'
import { ledgerCompanyFrom, supplierLedgerHome, possessive } from '../utils/ledgerCompany'
import { companyLabel } from '../constants/vehicleCompanies'

/**
 * What NVS owes one person for advances they paid suppliers upfront (MAIN-119): each
 * advance on an accepted invoice, each repayment, in recording order with the running
 * balance; what is still open and which Wednesday it goes in. Finance records and
 * cancels repayments, and reconciles the balance against Tally or the person's own
 * statement (MAIN-179: an adjustment line, reversible with a reason); exec reads.
 *
 * One company's (MAIN-162, `?co=` in the address; none = NVS Travels): a person has a
 * balance in each company. A repayment recorded here is this company's and can't be
 * switched; one recorded under the wrong company is cancelled and recorded on the other.
 */
export default function AdvanceStatement() {
    const { person: personParam } = useParams()
    const [searchParams] = useSearchParams()
    const company = ledgerCompanyFrom(searchParams)
    const companyName = companyLabel(company)
    const person = ADVANCE_PEOPLE.find(p => p.ledger === decodeURIComponent(personParam))
    const { userProfile } = useAuth()
    const canWrite = LEDGER_WRITE_ROLES.includes(userProfile?.role)
    const { data: balances = [], isLoading } = useAdvanceBalances(company)
    const { data: lines = [], isLoading: linesLoading } = useAdvanceStatement(company, person?.ledger)
    const { data: openItems = [] } = useAdvanceOpenItems(company, person?.ledger)
    const [dialog, setDialog] = useState(null)
    const repaymentChoices = useAdvanceRepaymentChoices(company, person?.ledger, dialog?.type === 'repay')
    const record = useRecordAdvanceRepayment()
    const cancel = useCancelAdvanceRepayment()
    const reconcile = useReconcileAdvanceBalance()
    const reverseAdjustment = useReverseAdvanceAdjustment()
    const today = todayLocal()
    const { thisRun } = upcomingRuns(today)

    if (!person) return <Page company={company}><div className="p-8 text-center text-sm text-red-600">Unknown person.</div></Page>
    if (isLoading) return <Page company={company} name={person.name}><div className="p-8 text-center text-sm text-gray-500">Loading…</div></Page>

    const bal = balances.find(b => b.person === person.ledger) ?? { owed: 0, overdue: 0, due_this_wednesday: 0, due_next_wednesday: 0, later: 0 }
    const close = () => setDialog(null)
    const actionFor = line => {
        if (!canWrite) return null
        if (line.kind === 'repayment' || line.kind === 'advance_paid') return { label: 'Cancel', onClick: () => setDialog({ type: 'cancel', line }) }
        if (line.kind === 'adjustment') return { label: 'Reverse', onClick: () => setDialog({ type: 'reverse', line }) }
        return null
    }

    return (
        <Page company={company} name={person.name}>
            <div className="flex flex-wrap items-start justify-between gap-4">
                <div>
                    <h1 className="text-2xl font-bold text-gray-900">Advances to repay — {person.name}</h1>
                    <p className="text-sm text-gray-600 mt-1">
                        <span className="font-medium text-gray-800">{companyName}</span> · ledger <span className="font-medium">{person.ledger}</span> · advances paid to suppliers upfront on {possessive(companyName)} accepted invoices.
                        Money given to {person.name} ahead of time is here too, and any difference posted by reconciling the balance.
                        Each advance is due on the first Wednesday on or after its invoice reached finance.
                    </p>
                    <p className="text-sm text-gray-600 mt-1">
                        {bal.last_reconciled_on ? `Last reconciled as of ${fmtDate(bal.last_reconciled_on)}` : 'Not reconciled yet'}
                    </p>
                </div>
                <div className="flex flex-wrap gap-2">
                    <button
                        type="button"
                        onClick={() => exportAdvanceStatement(person.name, company, lines, today)}
                        disabled={lines.length === 0}
                        className="text-sm px-3 py-2 text-gray-700 bg-white border border-gray-300 rounded-lg hover:bg-gray-50 disabled:opacity-50"
                    >
                        Export to Excel
                    </button>
                    {canWrite && (
                        <>
                            <button type="button" onClick={() => setDialog({ type: 'reconcile' })} className="text-sm px-3 py-2 text-gray-700 bg-white border border-gray-300 rounded-lg hover:bg-gray-50">
                                Reconcile balance
                            </button>
                            <button type="button" onClick={() => setDialog({ type: 'repay' })} className="text-sm px-3 py-2 font-medium text-white bg-blue-600 rounded-lg hover:bg-blue-700">
                                Record repayment
                            </button>
                        </>
                    )}
                </div>
            </div>

            <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                <Tile label="Owed" value={fmtMoney(bal.owed)} note={bal.owed < 0 ? `${person.name} holds company money` : null} />
                <Tile label="Overdue" value={fmtMoney(bal.overdue)} tone={bal.overdue > 0 ? 'text-red-700' : ''} tip={WEDNESDAY_TIP.person} />
                <Tile label="Due this Wednesday" value={fmtMoney(bal.due_this_wednesday)} tone={bal.due_this_wednesday > 0 ? 'text-amber-700' : ''} note={`Run of ${fmtDate(thisRun)}`} tip={WEDNESDAY_TIP.person} highlight />
                <Tile label="Next Wednesday" value={fmtMoney(bal.due_next_wednesday)} note={bal.later > 0 ? `+ ${fmtMoney(bal.later)} later` : 'Nothing later'} tip={WEDNESDAY_TIP.person} />
            </div>

            <OpenItems items={openItems} showSupplier />

            <LedgerTable
                lines={lines}
                loading={linesLoading}
                describe={describeAdvanceLine}
                actionFor={actionFor}
                hasActions={canWrite}
                emptyText={`No advances by ${person.name} on ${possessive(companyName)} accepted invoices yet.`}
            />

            <p className="text-xs text-gray-500">
                Entries are in the order they were recorded. Only {possessive(companyName)} advances, repayments and
                reconciliations are here — the other company's are on its own tab.
            </p>

            {dialog?.type === 'reconcile' && (
                <ReconcileModal
                    company={company}
                    subtitle={`${person.name} · ${person.ledger}`}
                    lines={lines}
                    sources={ADVANCE_RECONCILE_SOURCES}
                    sourcePhrase="in Tally or against the person's own statement"
                    owesLabel={`Company owes ${person.name}`}
                    heldLabel={`${person.name} holds company money`}
                    mutation={reconcile}
                    onSubmit={r => reconcile.mutate({ company, person: person.ledger, ...r }, { onSuccess: close })}
                    onClose={close}
                />
            )}
            {dialog?.type === 'reverse' && (
                <ReasonModal
                    title="Reverse adjustment"
                    subtitle={`${person.name} · as of ${fmtDate(dialog.line.detail?.as_of)} · ${Number(dialog.line.amount) < 0 ? '−' : '+'} ${fmtMoney(Math.abs(Number(dialog.line.amount)))}`}
                    intro="For an adjustment posted in error. It stays on the statement, struck through, and the balance goes back to what it was without it."
                    keepLabel="Keep adjustment"
                    confirmLabel="Reverse adjustment"
                    mutation={reverseAdjustment}
                    onConfirm={reason => reverseAdjustment.mutate({ adjustmentId: dialog.line.line_id, reason }, { onSuccess: close })}
                    onClose={close}
                />
            )}

            {dialog?.type === 'repay' && (
                <RecordPaymentModal
                    title="Record repayment"
                    subtitle={`${person.name} · ${person.ledger}`}
                    company={company}
                    balance={bal.owed}
                    side="person"
                    personName={person.name}
                    choices={repaymentChoices}
                    mutation={record}
                    onSubmit={({ paid, ...p }) => record.mutate({
                        company,
                        person: person.ledger,
                        payment: { ...p, tds: undefined, amount: paid },   // a repayment has no TDS
                    }, { onSuccess: close })}
                    onClose={close}
                />
            )}
            {dialog?.type === 'cancel' && (
                <ReasonModal
                    title={dialog.line.kind === 'advance_paid' ? 'Cancel money given ahead' : 'Cancel repayment'}
                    subtitle={`${person.name} · ${fmtMoney(-Number(dialog.line.amount))}`}
                    intro="For a transaction that failed and was refunded, or one recorded wrongly. It stays on the statement, marked cancelled; the advances it repaid and any money given it used are open again."
                    keepLabel={dialog.line.kind === 'advance_paid' ? 'Keep it' : 'Keep repayment'}
                    confirmLabel={dialog.line.kind === 'advance_paid' ? 'Cancel money given' : 'Cancel repayment'}
                    mutation={cancel}
                    onConfirm={reason => cancel.mutate({ repaymentId: dialog.line.line_id, reason }, { onSuccess: close })}
                    onClose={close}
                />
            )}
        </Page>
    )
}

function Page({ company, name, children }) {
    return (
        <div className="min-h-screen bg-gray-50">
            <Navigation breadcrumbs={[{ label: 'Supplier ledger', href: supplierLedgerHome(company) }, { label: companyLabel(company), href: supplierLedgerHome(company) }, { label: name ? `Advances — ${name}` : 'Advances' }]} />
            <div className="max-w-7xl mx-auto px-4 sm:px-6 py-6 space-y-5">{children}</div>
        </div>
    )
}

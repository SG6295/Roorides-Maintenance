import { useState } from 'react'
import { Link, useParams, useSearchParams } from 'react-router-dom'
import Navigation from '../components/shared/Navigation'
import CreditDaysEditor from '../components/supplier-ledger/CreditDaysEditor'
import RecordPaymentModal from '../components/supplier-ledger/RecordPaymentModal'
import ReconcileModal from '../components/supplier-ledger/ReconcileModal'
import ReasonModal from '../components/supplier-ledger/ReasonModal'
import { LedgerTable, OpenItems, Tile } from '../components/supplier-ledger/LedgerParts'
import { useAuth } from '../hooks/useAuth'
import {
    useSupplierBalance, useSupplierStatement, useSupplierOpenItems, useSupplierPaymentChoices,
    useRecordSupplierPayment, useCancelSupplierPayment, useReverseAdjustment, useReconcileSupplierBalance,
} from '../hooks/useSupplierLedger'
import { LEDGER_WRITE_ROLES, RECONCILE_SOURCES, advancePeopleNames } from '../constants/supplierLedger'
import { describeLine, fmtBalance, WEDNESDAY_TIP } from '../utils/supplierLedger'
import { formatSupplierNumber } from '../utils/supplierNumber'
import { useSupplierIdByNumber } from '../hooks/useSuppliers'
import { exportSupplierStatement } from '../utils/supplierLedgerExport'
import { todayLocal } from '../utils/datetime'
import { fmtMoney, fmtDate } from '../components/outsource-invoices/format'
import { ledgerCompanyFrom, supplierLedgerHome, withLedgerCompany, possessive } from '../utils/ledgerCompany'
import { companyLabel } from '../constants/vehicleCompanies'
import { supplierLabel } from '../utils/codeLabels'

/**
 * One supplier's ledger statement (MAIN-119): every invoice, advance, payment and
 * adjustment in the order it was recorded, with the running balance; what is still open
 * and which Wednesday it goes in; and finance's actions — record or cancel a payment,
 * reconcile or reverse an adjustment, set credit days. Exec reads only.
 *
 * One company's statement (MAIN-162, `?co=` in the address; none = NVS Travels). A payment
 * or reconciliation recorded here is that company's — the forms show it and don't let it
 * change; one recorded under the wrong company is cancelled and recorded on the other.
 */
export default function SupplierStatement() {
    const { supplierNumber } = useParams()
    const [searchParams] = useSearchParams()
    const company = ledgerCompanyFrom(searchParams)
    const companyName = companyLabel(company)
    const { userProfile } = useAuth()
    const canWrite = LEDGER_WRITE_ROLES.includes(userProfile?.role)
    // The address carries SUP-<n> (MAIN-143); the ledger readers take the id.
    const { data: supplierId, isLoading: resolving } = useSupplierIdByNumber(supplierNumber)
    const { data: supplier, isLoading: loadingBalance, error } = useSupplierBalance(company, supplierId)
    const isLoading = resolving || loadingBalance
    const { data: lines = [], isLoading: linesLoading } = useSupplierStatement(company, supplierId)
    const { data: openItems = [] } = useSupplierOpenItems(company, supplierId)
    const [dialog, setDialog] = useState(null)
    const paymentChoices = useSupplierPaymentChoices(company, supplierId, dialog?.type === 'payment')
    const recordPayment = useRecordSupplierPayment()
    const cancelPayment = useCancelSupplierPayment()
    const reverseAdjustment = useReverseAdjustment()
    const reconcile = useReconcileSupplierBalance()
    const today = todayLocal()

    if (isLoading) return <Page company={company}><div className="p-8 text-center text-sm text-gray-500">Loading…</div></Page>
    if (error || !supplier) {
        return <Page company={company}><div className="p-8 text-center text-sm text-red-600">{error ? `Could not load the ledger: ${error.message}` : 'Supplier not found.'}</div></Page>
    }

    const close = () => setDialog(null)
    const actionFor = line => {
        if (!canWrite) return null
        if (line.kind === 'payment' || line.kind === 'advance_paid') return { label: 'Cancel', onClick: () => setDialog({ type: 'cancel', line }) }
        if (line.kind === 'adjustment') return { label: 'Reverse', onClick: () => setDialog({ type: 'reverse', line }) }
        return null
    }

    return (
        <Page company={company} name={supplierLabel(supplier.entity_name, supplier.supplier_number)}>
            <div className="flex flex-wrap items-start justify-between gap-4">
                <div>
                    <h1 className="text-2xl font-bold text-gray-900">
                        {supplier.entity_name}
                        <span className="ml-2 text-base font-medium text-gray-500">{formatSupplierNumber(supplier.supplier_number)}</span>
                    </h1>
                    <p className="text-sm text-gray-600 mt-1 flex flex-wrap items-center gap-x-1">
                        <span className="font-medium text-gray-800">{companyName}</span>
                        <span className="text-gray-400">·</span>
                        Credit period <CreditDaysEditor supplierId={supplier.supplier_id} value={supplier.credit_days} canEdit={canWrite} /> days
                        <span className="text-gray-400">·</span>
                        {supplier.last_reconciled_on ? `Last reconciled as of ${fmtDate(supplier.last_reconciled_on)}` : 'Not reconciled yet'}
                    </p>
                </div>
                <div className="flex flex-wrap gap-2">
                    <ExportButton onClick={() => exportSupplierStatement(supplier.entity_name, company, lines, today)} disabled={lines.length === 0} />
                    {canWrite && (
                        <>
                            <button type="button" onClick={() => setDialog({ type: 'reconcile' })} className="text-sm px-3 py-2 text-gray-700 bg-white border border-gray-300 rounded-lg hover:bg-gray-50">
                                Reconcile balance
                            </button>
                            <button type="button" onClick={() => setDialog({ type: 'payment' })} className="text-sm px-3 py-2 font-medium text-white bg-blue-600 rounded-lg hover:bg-blue-700">
                                Record payment
                            </button>
                        </>
                    )}
                </div>
            </div>

            <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                <Tile label="Outstanding" value={fmtBalance(supplier.outstanding, 'supplier')} />
                <Tile label="Overdue" value={fmtMoney(supplier.overdue)} tone={supplier.overdue > 0 ? 'text-red-700' : ''} tip={WEDNESDAY_TIP.supplier} />
                <Tile label="Due this Wednesday" value={fmtMoney(supplier.due_this_wednesday)} tone={supplier.due_this_wednesday > 0 ? 'text-amber-700' : ''} note={`Run of ${fmtDate(supplier.this_wednesday)}`} tip={WEDNESDAY_TIP.supplier} highlight />
                <Tile label="Next Wednesday" value={fmtMoney(supplier.due_next_wednesday)} note={supplier.later > 0 ? `+ ${fmtMoney(supplier.later)} later` : 'Nothing later'} tip={WEDNESDAY_TIP.supplier} />
            </div>

            <OpenItems items={openItems} />

            <LedgerTable
                lines={lines}
                loading={linesLoading}
                describe={describeLine}
                actionFor={actionFor}
                hasActions={canWrite}
                emptyText={`Nothing in ${possessive(companyName)} ledger for this supplier yet. Invoices appear once finance accepts them.`}
            />

            <p className="text-xs text-gray-500">
                Entries are in the order they were recorded. An invoice enters when finance accepts it; its due date
                still counts from the day it reached finance. Advances paid by {advancePeopleNames('or')} are
                repaid to them under <Link to={withLedgerCompany('/supplier-ledger#advances', company)} className="text-blue-600 hover:underline">Advances to repay</Link>.
                Only {possessive(companyName)} invoices, payments and reconciliations are here — the other company's are on its own tab.
            </p>

            {dialog?.type === 'payment' && (
                <RecordPaymentModal
                    title="Record payment"
                    subtitle={`${supplierLabel(supplier.entity_name, supplier.supplier_number)} · Bill accounted`}
                    company={company}
                    balance={supplier.outstanding}
                    side="supplier"
                    choices={paymentChoices}
                    mutation={recordPayment}
                    onSubmit={({ paid, tds, ...p }) => recordPayment.mutate({
                        company,
                        supplierId: supplier.supplier_id,
                        payment: { ...p, amount_paid: paid, tds_amount: tds },
                    }, { onSuccess: close })}
                    onClose={close}
                />
            )}
            {dialog?.type === 'reconcile' && (
                <ReconcileModal
                    company={company}
                    subtitle={supplierLabel(supplier.entity_name, supplier.supplier_number)}
                    lines={lines}
                    sources={RECONCILE_SOURCES}
                    defaultSource="Vendor statement"
                    sourcePhrase="in Tally or the vendor's statement"
                    owesLabel="Company owes the supplier"
                    heldLabel="Supplier owes the company"
                    mutation={reconcile}
                    onSubmit={r => reconcile.mutate({ company, supplierId: supplier.supplier_id, ...r }, { onSuccess: close })}
                    onClose={close}
                />
            )}
            {dialog?.type === 'cancel' && (
                <ReasonModal
                    title={dialog.line.kind === 'advance_paid' ? 'Cancel advance' : 'Cancel payment'}
                    subtitle={`${describeLine(dialog.line).title} · ${fmtMoney(-Number(dialog.line.amount))}`}
                    intro="For a transaction that failed and was refunded, or one recorded wrongly. It stays on the statement, marked cancelled; the invoices it paid and any advance it used are open again."
                    keepLabel={dialog.line.kind === 'advance_paid' ? 'Keep advance' : 'Keep payment'}
                    confirmLabel={dialog.line.kind === 'advance_paid' ? 'Cancel advance' : 'Cancel payment'}
                    mutation={cancelPayment}
                    onConfirm={reason => cancelPayment.mutate({ paymentId: dialog.line.line_id, reason }, { onSuccess: close })}
                    onClose={close}
                />
            )}
            {dialog?.type === 'reverse' && (
                <ReasonModal
                    title="Reverse adjustment"
                    subtitle={`As of ${fmtDate(dialog.line.detail?.as_of)} · ${Number(dialog.line.amount) < 0 ? '−' : '+'} ${fmtMoney(Math.abs(Number(dialog.line.amount)))}`}
                    intro="For an adjustment posted in error. It stays on the statement, struck through, and the balance goes back to what it was without it."
                    keepLabel="Keep adjustment"
                    confirmLabel="Reverse adjustment"
                    mutation={reverseAdjustment}
                    onConfirm={reason => reverseAdjustment.mutate({ adjustmentId: dialog.line.line_id, reason }, { onSuccess: close })}
                    onClose={close}
                />
            )}
        </Page>
    )
}

function Page({ company, name, children }) {
    return (
        <div className="min-h-screen bg-gray-50">
            <Navigation breadcrumbs={[{ label: 'Supplier ledger', href: supplierLedgerHome(company) }, { label: companyLabel(company), href: supplierLedgerHome(company) }, ...(name ? [{ label: name }] : [])]} />
            <div className="max-w-7xl mx-auto px-4 sm:px-6 py-6 space-y-5">{children}</div>
        </div>
    )
}

function ExportButton({ onClick, disabled }) {
    return (
        <button type="button" onClick={onClick} disabled={disabled} className="text-sm px-3 py-2 text-gray-700 bg-white border border-gray-300 rounded-lg hover:bg-gray-50 disabled:opacity-50">
            Export to Excel
        </button>
    )
}

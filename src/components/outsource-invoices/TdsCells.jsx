import { useEffect, useState } from 'react'
import CustomSelect from '../shared/CustomSelect'
import { useSetInvoiceTdsApplicable } from '../../hooks/useTds'
import { supplierDefaultHint, tdsCell, tdsCellTitle } from '../../utils/tds'

/**
 * The Invoices list's TDS cells (MAIN-222). `invoice.tds` is invoice_tds(): live until finance
 * accepts the invoice, then the figures fixed on Accept.
 */

// TDS applicable can change while the invoice waits for finance; Accepted, GST-closed and Reject
// lock it like the other details (the database refuses it too).
const EDITABLE_STATUSES = ['New', 'Hold', 'Resubmitted']

export function TdsApplicableCell({ invoice, canEdit }) {
    const update = useSetInvoiceTdsApplicable()
    const [saved, setSaved] = useState(false)
    useEffect(() => {
        if (!saved) return
        const t = setTimeout(() => setSaved(false), 2000)
        return () => clearTimeout(t)
    }, [saved])

    if (invoice.purchase_invoice || invoice.tds_applicable == null) return <span className="text-gray-400">—</span>

    const value = invoice.tds_applicable ? 'Yes' : 'No'
    const hint = supplierDefaultHint(invoice.tds)
    const editable = canEdit && !invoice.cancelled && EDITABLE_STATUSES.includes(invoice.finance_payment_status)

    return (
        <div className="min-w-[6.5rem]">
            {editable ? (
                <CustomSelect
                    value={value}
                    onChange={next => next !== value && update.mutate(
                        { invoiceId: invoice.id, value: next === 'Yes' },
                        { onSuccess: () => setSaved(true) },
                    )}
                    options={['Yes', 'No']}
                    disabled={update.isPending}
                    compact
                />
            ) : (
                <span>{value}</span>
            )}
            {hint && <p className="text-xs text-gray-500 mt-0.5 whitespace-nowrap">{hint}</p>}
            {saved && <p className="text-xs text-green-700 mt-0.5">Saved ✓</p>}
            {update.error && <p className="text-xs text-red-600 mt-0.5 whitespace-normal">{update.error.message}</p>}
        </div>
    )
}

export function TdsAmountCell({ invoice }) {
    const { amount, note } = tdsCell(invoice.tds, { hasLines: Array.isArray(invoice.invoice_lines) })
    return (
        <div className="text-right" title={tdsCellTitle(invoice.tds) || undefined}>
            {amount && <div className={amount === '—' ? 'text-gray-400' : 'tabular-nums'}>{amount}</div>}
            {note && <div className={`text-xs whitespace-nowrap ${amount ? 'text-gray-500' : 'text-gray-400'}`}>{note}</div>}
        </div>
    )
}

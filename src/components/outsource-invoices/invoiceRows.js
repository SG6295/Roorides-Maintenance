import { toPaise } from '../../utils/settlement'

/**
 * Adds what the list's calculated columns need to one invoice row, in paise.
 */
export function enrichInvoice(inv) {
    return {
        ...inv,
        // A cancelled multi-vehicle invoice (MAIN-112) stays listed but is owed nothing.
        cancelled: inv.batch_service?.status === 'Cancelled',
        // A purchase invoice records whether it is a refurbishment (MAIN-130).
        refurbishment: inv.purchase_invoice?.kind === 'refurbishment',
        payable: toPaise(inv.approved_amount ?? 0) - toPaise(inv.advance_amount ?? 0),
        // Discount = the discount agreed with the vendor: Bill as printed − Approved (MAIN-234);
        // for an invoice from before, Invoice value − Approved (MAIN-95) — as invoice_list_rows.
        discount: toPaise(inv.bill_amount ?? inv.invoice_value ?? 0) - toPaise(inv.approved_amount ?? 0),
    }
}

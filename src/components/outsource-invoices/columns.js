import { INVOICE_TYPE_LABELS } from '../../constants/outsourceInvoices'
import { companyShortLabel } from '../../constants/vehicleCompanies'
import { fmtMoney, fmtDate } from './format'
import { NO_SUPPLIER_CODE } from '../../utils/codeLabels'
import { formatSupplierNumber } from '../../utils/supplierNumber'

/**
 * Every column the Invoices list can show (MAIN-98), with its column menu (MAIN-172):
 * `sortKey` / `filter` / `filterKey` name fields of invoice_list_rows, which the database
 * sorts and filters on. `default` marks the set everyone sees on load; the Columns button
 * changes it only until the page is reloaded. The defaults are the set the finance exec chose.
 *
 * How each column's cell is drawn lives in InvoiceCell.jsx, keyed by `key`.
 */
const money = v => fmtMoney(v)

export const COLUMNS = [
    { key: 'type',               label: 'Type',               default: true, sortKey: 'type', filter: 'values', formatValue: v => INVOICE_TYPE_LABELS[v] ?? v },
    // Whose invoice it is (MAIN-161) — outsource_invoices.company.
    { key: 'company',            label: 'Company',            default: true, sortKey: 'company', filter: 'values', formatValue: v => companyShortLabel(v) },
    // Job card number, MVI number or Purchase/Refurbishment, linked (MAIN-142 renamed it).
    // Sorted by kind, then number; the search box finds a number.
    { key: 'job_card',           label: 'Reference',          default: true, sortKey: 'reference_key', sortLabels: ['Sort A → Z', 'Sort Z → A'] },
    // A multi-vehicle invoice has many vehicles, so no tick list: the search box finds any of them.
    { key: 'vehicle',            label: 'Vehicle',            default: true, sortKey: 'vehicle' },
    // The supplier's code (MAIN-196), beside its name; the search box finds it too.
    { key: 'supplier_code',      label: 'Code',               default: true, sortKey: 'supplier_number', filter: 'values', filterKey: 'supplier_number', formatValue: formatSupplierNumber, blankLabel: NO_SUPPLIER_CODE },
    { key: 'supplier',           label: 'Supplier',           default: true, sortKey: 'supplier', filter: 'values' },
    { key: 'invoice_no',         label: 'Invoice No',         default: true, sortKey: 'invoice_no_key', sortLabels: ['Sort A → Z', 'Sort Z → A'] },
    { key: 'invoice_link',       label: 'Invoice Link',       default: false },
    { key: 'activity_date',      label: 'Activity Date',      default: true, sortKey: 'date_of_activity', filter: 'date', filterKey: 'date_of_activity', formatValue: fmtDate },
    { key: 'completed',          label: 'Completed',          default: false, sortKey: 'completed_on', filter: 'date', filterKey: 'completed_on', formatValue: fmtDate },
    { key: 'submitted',          label: 'Invoice Submitted',  default: true, sortKey: 'submitted_on', filter: 'date', filterKey: 'submitted_on', formatValue: fmtDate },
    { key: 'paid_by',            label: 'Paid By',            default: true, sortKey: 'paid_by', filter: 'values' },
    { key: 'invoice_value',      label: 'Invoice Value',      default: false, align: 'right', sortKey: 'invoice_value', filter: 'number', formatValue: money },
    // The bill's GST (MAIN-166); the company ledger scales it to the Approved Amount.
    { key: 'gst',                label: 'GST',                default: true,  align: 'right', sortKey: 'gst', filter: 'number', formatValue: money },
    { key: 'discount',           label: 'Discount',           default: false, align: 'right', sortKey: 'discount', filter: 'number', formatValue: money },
    { key: 'approved',           label: 'Approved',           default: true,  align: 'right', sortKey: 'approved_amount', filter: 'number', filterKey: 'approved_amount', formatValue: money },
    // MAIN-222: finance's switch, and the TDS it gives (live until accepted, then fixed).
    { key: 'tds_applicable',     label: 'TDS applicable',     default: true, sortKey: 'tds_applicable_label', filter: 'values', filterKey: 'tds_applicable_label', blankLabel: '—' },
    { key: 'tds',                label: 'TDS',                default: true, align: 'right', sortKey: 'tds_value', filter: 'number', filterKey: 'tds_value', formatValue: money },
    { key: 'advance',            label: 'Advance',            default: false, align: 'right', sortKey: 'advance_amount', filter: 'number', filterKey: 'advance_amount', formatValue: money },
    { key: 'payable',            label: 'Payable',            default: false, align: 'right', sortKey: 'payable', filter: 'number', formatValue: money },
    { key: 'maintenance_status', label: 'Maintenance Status', default: false, sortKey: 'maintenance_payment_status', filter: 'values', filterKey: 'maintenance_payment_status' },
    { key: 'finance_status',     label: 'Finance Status',     default: true, sortKey: 'finance_payment_status', filter: 'values', filterKey: 'finance_payment_status' },
    { key: 'finance_remark',     label: 'Finance Remark',     default: true, sortKey: 'finance_remark' },
]

export const DEFAULT_COLUMN_KEYS = COLUMNS.filter(c => c.default).map(c => c.key)

import { istExcelSerial } from './listExport'
import { sourceExportText } from './issueExport'
import { jobCardValueLabel } from './jobCardValue'
import { formatSupplierNumber } from './supplierNumber'

/**
 * The Job Cards export (MAIN-224): every column of the Job Cards list, in its order,
 * written plainly. The supplier's code gets its own column before Assignee (the screen
 * shows "SUP-5 · Name" in one cell).
 */

export const JOB_CARD_DATE_COLUMNS = ['Created']

const TYPE_LABELS = { InHouse: 'In House', Outsource: 'Outsource' }
const STATUS_LABELS = { 'Completed - Invoice Pending': 'Invoice Pending' }

const blank = v => (v === null || v === undefined ? '' : v)

/** As on screen: the supplier, the technicians, or "No labour yet" on an in-house card. */
function assigneeText(r) {
    if (r.assignee) return r.assignee
    return r.type === 'InHouse' ? 'No labour yet' : ''
}

/** A number; the screen's words ("Invoice pending", "Price missing") when it has none. */
function valueCell(r) {
    if (r.value !== null && r.value !== undefined) return Number(r.value)
    return jobCardValueLabel(r).text
}

/** @param {object[]} rows  get_job_card_list rows */
export function buildJobCardExportRows(rows) {
    return rows.map(r => ({
        'Job Card': blank(r.job_card_number),
        'Created': istExcelSerial(r.created_at),
        'Vehicle': blank(r.vehicle_number),
        'Site': blank(r.site),
        'Type': TYPE_LABELS[r.type] || blank(r.type),
        'Supplier Code': r.type !== 'InHouse' && r.supplier_number ? formatSupplierNumber(r.supplier_number) : '',
        'Assignee': assigneeText(r),
        'Workshop': blank(r.workshop),
        'Status': STATUS_LABELS[r.status] || blank(r.status),
        'Open Issues': Number(r.open_issues ?? 0),
        'Source': sourceExportText(r.source_batch_number),
        'Value': valueCell(r),
    }))
}

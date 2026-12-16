import { istExcelSerial } from './listExport'
import { SLA_STATUS_LABELS } from './slaStatus'
import { ISSUE_JOB_CARD_TYPE_LABELS } from './analyticsDrill'

/**
 * The Issues export (MAIN-224): every column of the Issues list, in its order, hidden
 * ones included, written plainly — the words the screen shows, without badges.
 */

export const ISSUE_DATE_COLUMNS = ['Raised', 'SLA Due']

/** "Multi-vehicle invoice (MVI-8)" / "Raised by hand" — Source in the export files. */
export function sourceExportText(batchNumber) {
    return batchNumber ? `Multi-vehicle invoice (MVI-${batchNumber})` : 'Raised by hand'
}

const blank = v => (v === null || v === undefined ? '' : v)

/** @param {object[]} rows  get_issue_list rows */
export function buildIssueExportRows(rows) {
    return rows.map(r => ({
        'Issue': blank(r.issue_number),
        'Raised': istExcelSerial(r.created_at),
        'Vehicle': blank(r.vehicle_number),
        'Ticket': blank(r.ticket_number),
        'Site': blank(r.site),
        'Description': blank(r.description),
        'Category': blank(r.category),
        'Severity': blank(r.severity),
        'Status': blank(r.status),
        'SLA': SLA_STATUS_LABELS[r.sla_status] || blank(r.sla_status),
        'SLA Due': istExcelSerial(r.sla_end_date),
        'Source': sourceExportText(r.source_batch_number),
        'Rating': r.rating || 'Not rated',
        'Job Card': blank(r.job_card_number),
        'Job card type': ISSUE_JOB_CARD_TYPE_LABELS[r.job_card_type] || blank(r.job_card_type),
    }))
}

import * as XLSX from 'xlsx'
import { toDate } from './datetime'

/**
 * Shared pieces of the Issues and Job Cards exports (MAIN-224): the file name, the date
 * range it is named after, Indian date-times and the workbook itself.
 */

/** Who may export the Tickets, Issues and Job Cards lists (MAIN-224); supervisors may not. */
export const LIST_EXPORT_ROLES = ['maintenance_exec', 'super_admin', 'finance']

export function canExportLists(role) {
    return LIST_EXPORT_ROLES.includes(role)
}

export const DATE_TIME_FORMAT = 'dd-mmm-yyyy hh:mm'

// Excel's day zero. Its serial dates count days from here, with the time as the fraction.
const EXCEL_EPOCH_MS = Date.UTC(1899, 11, 30)
const IST_OFFSET_MS = 330 * 60_000

/**
 * An instant as an Excel serial date in Indian time, whatever zone the computer is set to.
 * Accepts the database's zone-less UTC values ("2026-08-31 18:45:00") and timestamptz
 * values alike (`toDate` reads both). Blank → null, so the cell stays empty.
 */
export function istExcelSerial(value) {
    const d = toDate(value)
    if (!d || Number.isNaN(d.getTime())) return null
    return (d.getTime() + IST_OFFSET_MS - EXCEL_EPOCH_MS) / 86_400_000
}

/**
 * The range a list's file is named after: the Analytics period when the list was opened
 * from an Analytics number, else the list's own date range.
 */
export function exportRange(state) {
    const range = state?.analytics || state || {}
    return { from: range.from || 'all', to: range.to || 'all' }
}

/** "issues_2026-12-01_to_2026-12-31.xlsx"; an open side reads "all". */
export function exportFileName(prefix, state) {
    const { from, to } = exportRange(state)
    return `${prefix}_${from}_to_${to}.xlsx`
}

/** The rows as a worksheet, the named columns formatted as date-times. */
export function buildListWorksheet(rows, dateColumns = []) {
    const ws = XLSX.utils.json_to_sheet(rows)
    if (!ws['!ref'] || rows.length === 0) return ws

    const headers = Object.keys(rows[0])
    const range = XLSX.utils.decode_range(ws['!ref'])
    for (const name of dateColumns) {
        const col = headers.indexOf(name)
        if (col === -1) continue
        for (let r = range.s.r + 1; r <= range.e.r; r++) {
            const cell = ws[XLSX.utils.encode_cell({ r, c: col })]
            if (cell && cell.t === 'n') cell.z = DATE_TIME_FORMAT
        }
    }
    return ws
}

/** Download the rows as a one-sheet .xlsx file. */
export function downloadListWorkbook(rows, { sheetName, fileName, dateColumns = [] }) {
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, buildListWorksheet(rows, dateColumns), sheetName)
    XLSX.writeFile(wb, fileName)
}

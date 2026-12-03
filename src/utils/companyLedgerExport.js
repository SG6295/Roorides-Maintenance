import * as XLSX from 'xlsx'
import {
    describeEntry, ENTRY_TAGS, GST_STATUSES, isAdjustment, isVoided, lineAmount, companyLedgerStatement, otherCompany,
} from './companyLedger'
import { companyLabel, companyShortLabel } from '../constants/vehicleCompanies'
import { toDate } from './datetime'
import { supplierCode } from './codeLabels'

const IST = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false,
})
const IST_DAY = new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', day: '2-digit', month: 'short', year: 'numeric' })

/** A timestamp in Indian time, `01 Dec 2026, 14:05`. */
const istDateTime = v => {
    const d = toDate(v)
    return d ? IST.format(d) : ''
}
/** A `yyyy-MM-dd` day as `01 Dec 2026` (the day itself, no time zone involved). */
const dayLabel = iso => (iso ? IST_DAY.format(new Date(`${iso}T00:00:00Z`)) : '')

export const STATEMENT_COLUMNS = [
    'Entered (IST)', 'Type', 'Entry', 'Supplier code', 'Detail', 'Amount (incl. GST)', 'GST', 'GST status',
    'Spent to date', 'Owed between companies',
]

/**
 * A company ledger statement (MAIN-186) as sheet rows, in bank-statement form whatever the
 * screen shows: a header, an Opening balance row, every entry in the period oldest first with
 * both running totals, and a Closing balance row. Only the date range applies — column
 * filters and search would leave a statement that doesn't add up row to row.
 *
 * @param {string} company
 * @param {object[]} lines  get_company_ledger's, in ledger order
 * @param {{ from?: string, to?: string, producedAt?: Date }} period  IST days (`yyyy-MM-dd`)
 * @returns {any[][]}
 */
export function companyLedgerStatementRows(company, lines, { from = '', to = '', producedAt = new Date() } = {}) {
    const { opening, entries, closing } = companyLedgerStatement(lines, from, to)
    const owedNote = `Owed between companies: a positive figure means ${companyShortLabel(otherCompany(company))} owes ${companyShortLabel(company)}; negative, the other way round.`
    const balanceRow = (label, totals) => ['', label, '', '', '', '', '', '', totals.spent, totals.owed]

    return [
        [`${companyLabel(company)} — company ledger statement`],
        [`Period: ${from ? dayLabel(from) : 'the first entry'} to ${to ? dayLabel(to) : 'today'}`],
        [`Produced: ${istDateTime(producedAt)} IST`],
        [owedNote],
        [],
        STATEMENT_COLUMNS,
        balanceRow(from ? `Opening balance as at the start of ${dayLabel(from)}` : 'Opening balance', opening),
        ...entries.map(l => {
            const { title, sub, link } = describeEntry(l, company)
            const adj = isAdjustment(l)
            return [
                istDateTime(l.entry_at),
                ENTRY_TAGS[l.kind]?.label ?? l.kind,
                [title, link?.label].filter(Boolean).join(' · '),
                l.detail?.supplier ? supplierCode(l.detail.supplier_number) : '',  // MAIN-196
                isVoided(l) ? `${sub} — adds nothing` : sub,
                lineAmount(l),
                adj ? '' : l.gst == null ? 'Not recorded' : Number(l.gst),  // a transfer's is signed
                adj ? '' : GST_STATUSES[l.gst_status]?.label ?? l.gst_status,
                Number(l.spent_to_date),
                Number(l.owed_balance),
            ]
        }),
        balanceRow(to ? `Closing balance at the end of ${dayLabel(to)}` : 'Closing balance', closing),
    ]
}

/** Writes the statement for the date range to an .xlsx file. */
export function exportCompanyLedger(company, lines, { from = '', to = '', today }) {
    const sheet = XLSX.utils.aoa_to_sheet(companyLedgerStatementRows(company, lines, { from, to }))
    sheet['!cols'] = [{ wch: 20 }, { wch: 22 }, { wch: 40 }, { wch: 50 }, { wch: 16 }, { wch: 12 }, { wch: 18 }, { wch: 16 }, { wch: 22 }]
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, sheet, 'Statement')
    const name = companyLabel(company).replace(/[^A-Za-z0-9]+/g, '_').replace(/^_|_$/g, '')
    XLSX.writeFile(wb, `company_ledger_${name}_${from || 'start'}_to_${to || today}.xlsx`)
}

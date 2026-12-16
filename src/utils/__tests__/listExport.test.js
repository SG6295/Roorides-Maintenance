/**
 * MAIN-224: the Issues and Job Cards exports. Dates must be Indian time whatever zone the
 * computer is set to — run with TZ=UTC (as CI does) and TZ=Asia/Kolkata.
 */
import { describe, it, expect, vi } from 'vitest'
import * as XLSX from 'xlsx'

vi.mock('../../lib/supabase', () => ({ supabase: {} }))

import { canExportLists, istExcelSerial, exportFileName, buildListWorksheet, DATE_TIME_FORMAT } from '../listExport'
import { buildIssueExportRows, ISSUE_DATE_COLUMNS, sourceExportText } from '../issueExport'
import { buildJobCardExportRows, JOB_CARD_DATE_COLUMNS } from '../jobCardExport'

/** The serial as Excel would show it: yyyy-mm-dd hh:mm, no zone involved. */
function wallClock(serial) {
    const ms = Math.round(serial * 86_400_000) + Date.UTC(1899, 11, 30)
    return new Date(ms).toISOString().slice(0, 16).replace('T', ' ')
}

describe('istExcelSerial', () => {
    it('reads a zone-less database value as UTC and writes Indian time', () => {
        // 00:15 IST on 1 Sep, stored as naive UTC.
        expect(wallClock(istExcelSerial('2026-08-31 18:45:00'))).toBe('2026-09-01 00:15')
    })
    it('writes a timestamptz in Indian time', () => {
        expect(wallClock(istExcelSerial('2026-12-03T18:29:59.999+00:00'))).toBe('2026-12-03 23:59')
        expect(wallClock(istExcelSerial('2026-12-04T10:00:00+05:30'))).toBe('2026-12-04 10:00')
    })
    it('leaves a blank blank', () => {
        expect(istExcelSerial(null)).toBeNull()
        expect(istExcelSerial('')).toBeNull()
    })
})

describe('canExportLists', () => {
    it('exec, super admin and finance; never a supervisor', () => {
        expect(['maintenance_exec', 'super_admin', 'finance'].every(canExportLists)).toBe(true)
        expect(canExportLists('supervisor')).toBe(false)
        expect(canExportLists(undefined)).toBe(false)
    })
})

describe('exportFileName', () => {
    it('names the file after the date range, "all" for an open side', () => {
        expect(exportFileName('issues', { from: '2026-12-01', to: '2026-12-31' })).toBe('issues_2026-12-01_to_2026-12-31.xlsx')
        expect(exportFileName('job_cards', { from: '', to: '2026-12-31' })).toBe('job_cards_all_to_2026-12-31.xlsx')
        expect(exportFileName('issues', { from: '2026-01-01' })).toBe('issues_2026-01-01_to_all.xlsx')
    })
    it('uses the Analytics period when the list was opened from Analytics', () => {
        const state = { from: '2026-12-01', to: '2026-12-31', analytics: { from: '2026-10-01', to: '2026-10-31' } }
        expect(exportFileName('issues', state)).toBe('issues_2026-10-01_to_2026-10-31.xlsx')
    })
})

const issue = (o = {}) => ({
    issue_number: 'T-5277-01', created_at: '2026-12-14 21:00:00', vehicle_number: 'KA51AE8430',
    ticket_number: 5277, site: 'AECS', description: 'Greasing (MVI-8)', category: 'Mechanical',
    severity: 'Minor', status: 'Done', sla_status: 'NA', sla_end_date: null,
    source_batch_number: 8, rating: null, job_card_number: 4571, job_card_type: 'Outsource', ...o,
})

describe('buildIssueExportRows', () => {
    it('has every list column, in the list order', () => {
        expect(Object.keys(buildIssueExportRows([issue()])[0])).toEqual([
            'Issue', 'Raised', 'Vehicle', 'Ticket', 'Site', 'Description', 'Category', 'Severity',
            'Status', 'SLA', 'SLA Due', 'Source', 'Rating', 'Job Card', 'Job card type',
        ])
    })
    it('writes the screen words', () => {
        const [r] = buildIssueExportRows([issue()])
        expect(r.SLA).toBe('Not applicable')
        expect(r.Source).toBe('Multi-vehicle invoice (MVI-8)')
        expect(r.Rating).toBe('Not rated')
        expect(r['Job card type']).toBe('Outsource')
        expect(r['SLA Due']).toBeNull()
        expect(wallClock(r.Raised)).toBe('2026-12-15 02:30')
    })
    it('a hand-raised issue with no job card yet', () => {
        const [r] = buildIssueExportRows([issue({ source_batch_number: null, rating: 'Good', job_card_number: null, job_card_type: 'None', sla_status: 'Pending', sla_end_date: '2026-12-20T18:29:59+00:00' })])
        expect(r.Source).toBe('Raised by hand')
        expect(r.Rating).toBe('Good')
        expect(r['Job Card']).toBe('')
        expect(r['Job card type']).toBe('No job card yet')
        expect(wallClock(r['SLA Due'])).toBe('2026-12-20 23:59')
    })
})

const card = (o = {}) => ({
    job_card_number: 4574, created_at: '2026-12-15 06:30:00', vehicle_number: 'KA51AE8430', site: 'AECS',
    type: 'Outsource', assignee: 'Hub Greasers', supplier_number: 5, workshop: 'Bannerghatta',
    status: 'Completed', open_issues: 0, source_batch_number: 9, value: 600, ...o,
})

describe('buildJobCardExportRows', () => {
    it('has every list column, in the list order, with the supplier code before Assignee', () => {
        expect(Object.keys(buildJobCardExportRows([card()])[0])).toEqual([
            'Job Card', 'Created', 'Vehicle', 'Site', 'Type', 'Supplier Code', 'Assignee', 'Workshop',
            'Status', 'Open Issues', 'Source', 'Value',
        ])
    })
    it('an outsourced card raised from a multi-vehicle invoice', () => {
        const [r] = buildJobCardExportRows([card()])
        expect(r['Supplier Code']).toBe('SUP-5')
        expect(r.Assignee).toBe('Hub Greasers')
        expect(r.Source).toBe('Multi-vehicle invoice (MVI-9)')
        expect(r.Value).toBe(600)
        expect(r['Open Issues']).toBe(0)
        expect(wallClock(r.Created)).toBe('2026-12-15 12:00')
    })
    it('Invoice Pending reads as on screen, and its value in words', () => {
        const [r] = buildJobCardExportRows([card({ status: 'Completed - Invoice Pending', value: null, source_batch_number: null })])
        expect(r.Status).toBe('Invoice Pending')
        expect(r.Value).toBe('Invoice pending')
        expect(r.Source).toBe('Raised by hand')
    })
    it('an in-house card: no supplier code; technicians or "No labour yet"', () => {
        const [a, b] = buildJobCardExportRows([
            card({ type: 'InHouse', assignee: 'Raju, Suresh', supplier_number: null, value: '1234.50', open_issues: 2 }),
            card({ type: 'InHouse', assignee: null, supplier_number: null, value: null }),
        ])
        expect(a.Type).toBe('In House')
        expect(a['Supplier Code']).toBe('')
        expect(a.Assignee).toBe('Raju, Suresh')
        expect(a.Value).toBe(1234.5)
        expect(a['Open Issues']).toBe(2)
        expect(b.Assignee).toBe('No labour yet')
        expect(b.Value).toBe('Price missing')
    })
})

describe('buildListWorksheet', () => {
    it('formats the date columns as date-times and leaves blanks empty', () => {
        const rows = buildIssueExportRows([issue(), issue({ created_at: null })])
        const ws = buildListWorksheet(rows, ISSUE_DATE_COLUMNS)
        expect(ws.B2.z).toBe(DATE_TIME_FORMAT)
        expect(ws.B3?.v ?? null).toBeNull()
        const back = XLSX.utils.sheet_to_json(ws, { header: 1 })
        expect(back[0][11]).toBe('Source')
        expect(JOB_CARD_DATE_COLUMNS).toEqual(['Created'])
    })
    it('Source text matches the ticket wording', () => {
        expect(sourceExportText(12)).toBe('Multi-vehicle invoice (MVI-12)')
        expect(sourceExportText(null)).toBe('Raised by hand')
    })
})

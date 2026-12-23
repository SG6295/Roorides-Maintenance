/**
 * MAIN-249: the count sheet has one row per part — the store can't tell which company owns
 * what is on the shelf. A sheet from before (MAIN-157), with a Belongs to column and a row
 * per company, still uploads: rows of the same part are added together.
 */
import { describe, it, expect } from 'vitest'
import * as XLSX from 'xlsx'
import {
    validateCountSheet, parseBelongsTo, SHEET_COLUMNS, CATALOGUE_COLUMNS, catalogueRows,
    countSheetRows, COUNT_SHEET_NAME, CATALOGUE_SHEET_NAME, countSheetWorkbook, partsOfAudit,
} from '../auditSheet'

const audit = { id: 'audit-1' }
// PRT-1 Alternator: NVS Travels holds 5, Pvt Ltd 2 — Expected 7.
const items = [
    { part_id: 'p1', company: 'nvs_travels', part_name_snapshot: 'Alternator', part: { part_code: 1 }, system_qty: 5 },
    { part_id: 'p1', company: 'nvs_travel_solutions', part_name_snapshot: 'Alternator', part: { part_code: 1 }, system_qty: 2 },
]
const parts = [
    { id: 'p1', part_code: 1, name: 'Alternator', part_number: 'ALT-1' },
    { id: 'p2', part_code: 2, name: 'Brake Pad', part_number: 'BP-9' },
]

// A sheet row in SHEET_COLUMNS order.
const row = ({ partId = '', code = '', name = '', number = '', counted = '' }) =>
    ['audit-1', partId, code, name, number, 'pcs', '', counted]
const sheet = (...rows) => [SHEET_COLUMNS, ...rows]
const printed = counted => row({ partId: 'p1', code: 'PRT-1', name: 'Alternator', counted })

// A sheet downloaded before MAIN-249.
const OLD_COLUMNS = ['audit_id', 'part_id', 'part_code', 'part_name', 'part_number', 'unit', 'belongs_to', 'system_qty', 'counted_qty']
const oldRow = ({ partId = '', code = '', name = '', belongsTo = '', counted = '' }) =>
    ['audit-1', partId, code, name, '', 'pcs', belongsTo, '', counted]
const oldSheet = (...rows) => [OLD_COLUMNS, ...rows]

describe('the count sheet, one row per part (MAIN-249)', () => {
    it('has no Belongs to column', () => {
        expect(SHEET_COLUMNS).not.toContain('belongs_to')
        expect(SHEET_COLUMNS.slice(0, 4)).toEqual(['audit_id', 'part_id', 'part_code', 'part_name'])
    })

    it('prints a part both companies hold once, Expected both added together', () => {
        const wb = countSheetWorkbook({ audit, items, parts })
        const rows = XLSX.utils.sheet_to_json(wb.Sheets[COUNT_SHEET_NAME], { header: 1, defval: '' })
        expect(rows[0]).toEqual(SHEET_COLUMNS)
        expect(rows[1]).toEqual(['audit-1', 'p1', 'PRT-1', 'Alternator', '', '', 7, ''])
        expect(rows.filter(r => r[1] === 'p1')).toHaveLength(1)
    })

    it('sends one count per part, and works out the difference against both companies', () => {
        const { fatal, counts, records } = validateCountSheet(sheet(printed(4)), { audit, items, parts })
        expect(fatal).toEqual([])
        expect(counts).toEqual([{ part_id: 'p1', counted_qty: 4 }])
        expect(records[0]._systemQty).toBe(7)
        expect(records[0]._variance).toBe(-3)
    })

    it('takes a found row with only a code and a quantity', () => {
        const { counts, records } = validateCountSheet(
            sheet(printed(7), row({ code: 'PRT-2', counted: 3 })),
            { audit, items, parts },
        )
        expect(records[1]._errors).toEqual([])
        expect(counts).toContainEqual({ part_id: 'p2', counted_qty: 3 })
    })

    it('refuses a found row for a part already printed, without naming a company', () => {
        const { records } = validateCountSheet(
            sheet(printed(7), row({ number: 'ALT-1', counted: 1 })),
            { audit, items, parts },
        )
        expect(records[1]._errors[0]).toBe('Already listed higher up the sheet — write the count on that row instead')
    })

    it('refuses a part written twice on found rows', () => {
        const { records, counts } = validateCountSheet(
            sheet(printed(7), row({ code: 'PRT-2', counted: 1 }), row({ name: 'Brake Pad', counted: 2 })),
            { audit, items, parts },
        )
        expect(records[2]._errors).toContain('This part appears twice on the sheet')
        expect(counts).toContainEqual({ part_id: 'p2', counted_qty: 1 })
    })

    it('never mentions Belongs to or a company in its messages', () => {
        const { records, fatal } = validateCountSheet(
            sheet(row({ name: 'Nope', counted: 1 }), row({ code: 'PRT-1', counted: 1 })),
            { audit, items, parts },
        )
        const text = [...fatal, ...records.flatMap(r => r._errors)].join(' ')
        expect(text).not.toMatch(/Belongs to|company/i)
    })
})

describe('a sheet from before MAIN-249, with Belongs to', () => {
    it('adds the rows of one part together and ignores Belongs to', () => {
        const { fatal, counts, records } = validateCountSheet(
            oldSheet(
                oldRow({ partId: 'p1', name: 'Alternator', belongsTo: 'NVS Travels', counted: 3 }),
                oldRow({ partId: 'p1', name: 'Alternator', belongsTo: 'Some other words', counted: 1 }),
            ),
            { audit, items, parts },
        )
        expect(fatal).toEqual([])
        expect(counts).toEqual([{ part_id: 'p1', counted_qty: 4 }])
        expect(records[0]._countedQty).toBe(4)
        expect(records[0]._variance).toBe(-3)
        expect(records[1]._addedTo).toBe(2)
        expect(records[1]._errors).toEqual([])
    })

    it('adds a found row of a printed part, written for the other company, to it', () => {
        const { counts } = validateCountSheet(
            oldSheet(
                oldRow({ partId: 'p1', name: 'Alternator', belongsTo: 'NVS Travels', counted: 5 }),
                oldRow({ partId: 'p1', name: 'Alternator', belongsTo: 'NVS Travel Solutions Pvt Ltd', counted: 0 }),
                oldRow({ code: 'PRT-1', belongsTo: 'NVS Travel Solutions Pvt Ltd', counted: 2 }),
            ),
            { audit, items, parts },
        )
        expect(counts).toEqual([{ part_id: 'p1', counted_qty: 7 }])
    })

    it('still reads a found row whose Belongs to is blank', () => {
        const { counts, records } = validateCountSheet(
            oldSheet(oldRow({ partId: 'p1', name: 'Alternator', counted: 7 }), oldRow({ code: 'PRT-2', counted: 1 })),
            { audit, items, parts },
        )
        expect(records.every(r => r._errors.length === 0)).toBe(true)
        expect(counts).toContainEqual({ part_id: 'p2', counted_qty: 1 })
    })

    it('still knows the two company names, for the Late entries popup and older records', () => {
        expect(parseBelongsTo('  nvs   travel solutions pvt ltd ')).toBe('nvs_travel_solutions')
        expect(parseBelongsTo('Pvt Ltd')).toBeNull()
    })
})

describe('part codes (MAIN-196)', () => {
    it('matches a found row on its code, whatever case it is written in', () => {
        const { counts, records } = validateCountSheet(sheet(printed(7), row({ code: 'prt-2', counted: 3 })), { audit, items, parts })
        expect(counts).toContainEqual({ part_id: 'p2', counted_qty: 3 })
        expect(records.at(-1)._partLabel).toBe('PRT-2 · Brake Pad')
    })

    it('prefers the code to a name for another part, and says so', () => {
        const { counts, records } = validateCountSheet(sheet(printed(7), row({ code: 'PRT-2', name: 'Alternator', counted: 3 })), { audit, items, parts })
        expect(counts.find(c => c.part_id === 'p2')).toBeUndefined()
        expect(records.at(-1)._errors[0]).toMatch(/PRT-2 is PRT-2 · Brake Pad, but the name or part number on this row is PRT-1 · Alternator/)
    })

    it('refuses a code that is not in the catalogue', () => {
        const { records } = validateCountSheet(sheet(printed(7), row({ code: 'PRT-99', counted: 3 })), { audit, items, parts })
        expect(records.at(-1)._errors[0]).toMatch(/Code “PRT-99” is not in the parts catalogue/)
    })

    it('still matches a found row on its name when no code is written', () => {
        const { counts } = validateCountSheet(sheet(printed(7), row({ name: 'Brake Pad', counted: 1 })), { audit, items, parts })
        expect(counts).toContainEqual({ part_id: 'p2', counted_qty: 1 })
    })

    it('refuses a printed row whose code was changed', () => {
        const changed = row({ partId: 'p1', code: 'PRT-2', name: 'Alternator', counted: 5 })
        const { records } = validateCountSheet(sheet(changed), { audit, items, parts })
        expect(records[0]._errors[0]).toMatch(/Code "PRT-2" is not this row's part \(PRT-1 · Alternator\)/)
    })

    it('says every printed part must come back', () => {
        const { fatal } = validateCountSheet(sheet(row({ code: 'PRT-2', counted: 1 })), { audit, items, parts })
        expect(fatal[0]).toBe('1 part from the sheet is not in the uploaded file: PRT-1 · Alternator. Every printed row must be counted.')
    })
})

describe('Part catalogue tab and parts not in the catalogue (MAIN-133)', () => {
    it('lists every part A→Z by name with the Count Sheet\'s first columns', () => {
        expect(CATALOGUE_COLUMNS).toEqual(SHEET_COLUMNS.slice(2, 6))
        const rows = catalogueRows([
            { part_code: 9, name: 'wiper', part_number: null, unit: 'pcs' },
            { part_code: 3, name: 'Alternator', part_number: 'ALT-1', unit: 'No\'s' },
        ])
        expect(rows).toEqual([['PRT-3', 'Alternator', 'ALT-1', 'No\'s'], ['PRT-9', 'wiper', '', 'pcs']])
    })

    it('reads the Count Sheet tab by name, whatever order the tabs are in', () => {
        const wb = XLSX.utils.book_new()
        XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([CATALOGUE_COLUMNS]), CATALOGUE_SHEET_NAME)
        XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([SHEET_COLUMNS, printed(7)]), COUNT_SHEET_NAME)
        expect(countSheetRows(wb)[0]).toEqual(SHEET_COLUMNS)
    })

    it('matches a found row\'s name ignoring capitals and extra spaces', () => {
        const { counts } = validateCountSheet(sheet(printed(7), row({ name: '  BRAKE   pad ', counted: 2 })), { audit, items, parts })
        expect(counts).toContainEqual({ part_id: 'p2', counted_qty: 2 })
    })

    it('offers a part the catalogue does not have as a new part, filled from the row', () => {
        const found = ['audit-1', '', '', 'Wiper Motor 24V', 'WM-2401', 'No\'s', '', 2]
        const { records } = validateCountSheet(sheet(printed(7), found), { audit, items, parts })
        expect(records.at(-1)._errors).toEqual(['“Wiper Motor 24V” (WM-2401) is not in the parts catalogue.'])
        expect(records.at(-1)._newPart).toEqual({ name: 'Wiper Motor 24V', part_number: 'WM-2401', unit: 'No\'s' })
    })

    it('never offers a code that is not in the catalogue as a new part', () => {
        const { records } = validateCountSheet(sheet(printed(7), row({ code: 'PRT-99', name: 'Wiper', counted: 1 })), { audit, items, parts })
        expect(records.at(-1)._newPart).toBeNull()
    })
})

describe('a corrected sheet (MAIN-133, by part since MAIN-249)', () => {
    const uploaded = [
        { ...items[0], counted_qty: 5, reason_lines: [] },
        { ...items[1], counted_qty: 1, reason_lines: [{ id: 'r1' }] },
        { part_id: 'p2', company: 'nvs_travels', part_name_snapshot: 'Brake Pad', part: { part_code: 2 }, system_qty: 0, counted_qty: 3, was_found_row: true, reason_lines: [] },
    ]

    it('does not require the earlier found rows, and lists them as dropped', () => {
        const result = validateCountSheet(sheet(printed(6)), { audit, items: uploaded, parts, replacing: true })
        expect(result.fatal).toEqual([])
        expect(result.dropped).toEqual(['PRT-2 · Brake Pad'])
    })

    it('says nothing changes when the part\'s count is the same, whatever the company lines said', () => {
        const { records } = validateCountSheet(sheet(printed(6), row({ code: 'PRT-2', counted: 3 })), { audit, items: uploaded, parts, replacing: true })
        expect(records.map(r => r._change)).toEqual([null, null])
    })

    it('says what a changed count does to the part', () => {
        const { records } = validateCountSheet(sheet(printed(7), row({ code: 'PRT-2', counted: 4 })), { audit, items: uploaded, parts, replacing: true })
        expect(records.map(r => r._change)).toEqual(['count changed 6 → 7 — its reasons are cleared', 'count changed 3 → 4'])
    })

    it('marks a found row that is new on the corrected sheet', () => {
        const { records } = validateCountSheet(sheet(printed(6), row({ code: 'PRT-2', counted: 3 })), { audit, items: [uploaded[0], uploaded[1]], parts, replacing: true })
        expect(records.at(-1)._change).toBe('found row added')
    })

    it('leaves a first upload without change notes', () => {
        const { records, dropped } = validateCountSheet(sheet(printed(7)), { audit, items, parts })
        expect(records.every(r => r._change === null)).toBe(true)
        expect(dropped).toEqual([])
    })
})

describe('partsOfAudit', () => {
    it('adds up a part\'s company lines and keeps them', () => {
        const [p] = partsOfAudit([{ ...items[0], counted_qty: 4, late_qty: -1 }, { ...items[1], counted_qty: 2 }])
        expect(p).toMatchObject({ part_id: 'p1', code: 1, system_qty: 7, late_qty: -1, counted_qty: 6, printed: true })
        expect(p.lines).toHaveLength(2)
    })

    it('leaves the count blank until every line is counted', () => {
        expect(partsOfAudit(items)[0].counted_qty).toBeNull()
    })
})

describe('the downloaded count sheet (MAIN-133)', () => {
    it('has the Count Sheet tab first and the Part catalogue tab with every part', () => {
        const written = countSheetWorkbook({
            audit: { id: 'audit-1', audit_number: 3 },
            items: [{ part_id: 'p1', part: { part_code: 1 }, part_name_snapshot: 'Alternator', company: 'nvs_travels', system_qty: 5 }],
            parts: [...parts, { id: 'p3', part_code: 3, name: 'axle bush', part_number: null, unit: 'set' }],
        })
        expect(written.SheetNames).toEqual([COUNT_SHEET_NAME, CATALOGUE_SHEET_NAME])
        const cat = XLSX.utils.sheet_to_json(written.Sheets[CATALOGUE_SHEET_NAME], { header: 1 })
        expect(cat).toEqual([
            CATALOGUE_COLUMNS,
            ['PRT-1', 'Alternator', 'ALT-1', ''],
            ['PRT-3', 'axle bush', '', 'set'],
            ['PRT-2', 'Brake Pad', 'BP-9', ''],
        ])
    })
})

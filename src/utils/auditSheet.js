import * as XLSX from 'xlsx'
import { STOCK_COMPANIES } from '../constants/vehicleCompanies'
import { formatPartCode, parsePartCode, partLabel } from './codeLabels'
import { partNameKey } from './partName'

/**
 * The stock-audit count sheet (MAIN-30).
 *
 * Finance downloads this, writes the physical count on it away from a screen, and uploads
 * it again. Everything here is about surviving that round trip through Excel and a
 * clipboard.
 *
 * audit_id and part_id are repeated on every row on purpose. A second metadata worksheet
 * would be tidier to look at but does not survive a save-as-CSV, and the machine keys are
 * what make "is this even the right sheet?" answerable without guessing.
 *
 * One row per part (MAIN-249): the store can't tell which company owns what is on the
 * shelf, so a part is counted once and its Expected is both companies' stock added
 * together. The review screen splits the difference by company. A sheet from before
 * (MAIN-157) has a Belongs to column and a row per company: it still uploads, its rows of
 * the same part are added together and Belongs to is ignored.
 *
 * Part code (MAIN-196): every printed row carries the part's PRT code, and a found row
 * is matched on the code when one is written — then part number, then name. A code that
 * points at a different part than the row's part_id, name or number is refused rather
 * than guessed at.
 *
 * Part catalogue (MAIN-133): the file carries a second, read-only tab listing every part
 * with the same first columns, so a found row is filled by copying one across. The upload
 * reads only the Count Sheet tab. A found row naming a part the catalogue doesn't have
 * comes back with `_newPart` (name, part number, unit) so the upload can offer to add it.
 *
 * A corrected sheet (MAIN-133): while the audit is under review the count can be replaced.
 * The parts found on the shelf in the earlier upload are then not printed parts — the new
 * sheet may leave them out, and they are listed as dropped — and each row says what the
 * replacement does to its part.
 */

export const SHEET_COLUMNS = [
    'audit_id',
    'part_id',
    'part_code',
    'part_name',
    'part_number',
    'unit',
    'system_qty',
    'counted_qty',
]

const COLUMN_WIDTHS = [38, 38, 10, 34, 18, 8, 12, 12]

export const COUNT_SHEET_NAME = 'Count Sheet'
export const CATALOGUE_SHEET_NAME = 'Part catalogue'
export const CATALOGUE_COLUMNS = ['part_code', 'part_name', 'part_number', 'unit']
const CATALOGUE_WIDTHS = [10, 34, 18, 8]

/** Every part, A→Z by name, as the Part catalogue tab lists it. */
export function catalogueRows(parts) {
    return [...parts]
        .sort((a, b) => String(a.name).localeCompare(String(b.name), 'en', { sensitivity: 'base' }) || (a.part_code ?? 0) - (b.part_code ?? 0))
        .map(p => [formatPartCode(p.part_code) ?? '', p.name, p.part_number || '', p.unit || ''])
}

/** The same line of an audit: one part, one company. */
export const auditLineKey = (partId, company) => `${partId}|${company}`

const normalise = v => String(v ?? '').trim().replace(/\s+/g, ' ').toLowerCase()
const COMPANY_BY_LABEL = new Map(STOCK_COMPANIES.map(c => [normalise(c.label), c.value]))

/** The company a Belongs to cell of a sheet from before MAIN-249 names, or null. */
export const parseBelongsTo = v => COMPANY_BY_LABEL.get(normalise(v)) ?? null

/** Blank rows at the foot of the sheet for stock found on the shelf but not listed. */
export const FOUND_ROW_COUNT = 20

const num = v => Number(v ?? 0)

/**
 * An audit's lines grouped by part (MAIN-249), in the order the lines come. Each group has
 * the part's figures added up across both companies; a part is printed when any of its
 * lines was printed on the sheet.
 */
export function partsOfAudit(items) {
    const groups = new Map()
    for (const item of items) {
        if (!groups.has(item.part_id)) groups.set(item.part_id, { part_id: item.part_id, lines: [] })
        groups.get(item.part_id).lines.push(item)
    }
    // NVS Travels' line first, then Pvt Ltd's, whatever order the lines came in.
    const order = c => STOCK_COMPANIES.findIndex(s => s.value === c)
    return [...groups.values()].map(g => {
        g.lines.sort((a, b) => order(a.company) - order(b.company))
        const first = g.lines[0]
        const counted = g.lines.some(l => l.counted_qty === null || l.counted_qty === undefined)
            ? null
            : g.lines.reduce((s, l) => s + num(l.counted_qty), 0)
        const notPrinted = g.lines.every(l => l.was_found_row || l.added_from_late_entry)
        return {
            ...g,
            name: first.part_name_snapshot,
            code: first.part?.part_code ?? null,
            part_number: first.part_number_snapshot ?? null,
            unit: first.unit_snapshot ?? '',
            system_qty: g.lines.reduce((s, l) => s + num(l.system_qty), 0),
            late_qty: g.lines.reduce((s, l) => s + num(l.late_qty), 0),
            counted_qty: counted,
            printed: !notPrinted,
            was_found_row: g.lines.every(l => l.was_found_row),
            added_from_late_entry: g.lines.every(l => l.added_from_late_entry),
            reasonCount: g.lines.reduce((s, l) => s + (l.reason_lines?.length ?? 0), 0),
        }
    })
}

// ─── Build ────────────────────────────────────────────────────────────────────

/** The count sheet workbook: the Count Sheet tab, then the Part catalogue tab (MAIN-133). */
export function countSheetWorkbook({ audit, items, parts = [] }) {
    const header = [...SHEET_COLUMNS]

    const printed = partsOfAudit(items).map(p => [
        audit.id,
        p.part_id,
        formatPartCode(p.code) ?? '',
        p.name,
        p.part_number || '',
        p.unit || '',
        p.system_qty,
        p.counted_qty === null ? '' : p.counted_qty,
    ])

    // Found rows carry the audit id so an upload can still tell which audit they belong
    // to, and nothing else — the counter fills in the code (or part number or name) and
    // the quantity.
    const found = Array.from({ length: FOUND_ROW_COUNT }, () => [audit.id, '', '', '', '', '', '', ''])

    const ws = XLSX.utils.aoa_to_sheet([header, ...printed, ...found])
    ws['!cols'] = COLUMN_WIDTHS.map(wch => ({ wch }))

    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, ws, COUNT_SHEET_NAME)

    const cat = XLSX.utils.aoa_to_sheet([CATALOGUE_COLUMNS, ...catalogueRows(parts)])
    cat['!cols'] = CATALOGUE_WIDTHS.map(wch => ({ wch }))
    XLSX.utils.book_append_sheet(wb, cat, CATALOGUE_SHEET_NAME)
    return wb
}

export function buildCountSheet({ audit, items, parts = [], locationName }) {
    const wb = countSheetWorkbook({ audit, items, parts })

    const ref = audit.audit_number ? `AUD-${audit.audit_number}_` : ''
    const slug = (locationName || 'workshop').toLowerCase().replace(/[^a-z0-9]+/g, '_')
    const dateSuffix = new Date().toISOString().slice(0, 10)
    XLSX.writeFile(wb, `${ref}stock_count_${slug}_${dateSuffix}.xlsx`)
}

// ─── Parse ────────────────────────────────────────────────────────────────────

/** The Count Sheet tab's rows — by name, so moving the Part catalogue tab first is harmless. */
export function countSheetRows(wb) {
    const ws = wb.Sheets[COUNT_SHEET_NAME] ?? wb.Sheets[wb.SheetNames[0]]
    return XLSX.utils.sheet_to_json(ws, { header: 1, defval: '' })
}

export function parseCountSheet(file) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = e => {
            try {
                resolve(countSheetRows(XLSX.read(e.target.result, { type: 'array' })))
            } catch {
                reject(new Error('Could not read that file. Upload the .xlsx count sheet that was downloaded for this audit.'))
            }
        }
        reader.onerror = () => reject(new Error('Failed to read the file.'))
        reader.readAsArrayBuffer(file)
    })
}

function rowsToRecords(rows) {
    if (rows.length < 2) return []
    const header = rows[0].map(h => String(h).trim().toLowerCase().replace(/\s+/g, '_'))
    return rows.slice(1).map((row, idx) => {
        const rec = {}
        header.forEach((h, i) => { rec[h] = row[i] ?? '' })
        rec._rowIndex = idx + 2 // 1-based, past the header
        return rec
    })
}

const str = v => String(v ?? '').trim()

function toNumber(v) {
    if (v === '' || v === null || v === undefined) return null
    const n = typeof v === 'number' ? v : Number(str(v))
    return Number.isFinite(n) ? n : NaN
}

/**
 * Turn raw sheet rows into something submittable, or into errors precise enough to fix.
 *
 * A printed row left blank is a hard error rather than a skip: a physical count that
 * quietly omits half the shelves would write off stock nobody actually looked for.
 * Untouched found rows at the foot of the sheet are ignored, since they are blank by
 * design.
 *
 * One count per part (MAIN-249). On a sheet from before, with a Belongs to column, the
 * rows of one part are added together and Belongs to is ignored; on a sheet from now, a
 * part written twice is refused.
 *
 * @param {Array} rows      raw arrays from parseCountSheet
 * @param {object} ctx
 * @param {object} ctx.audit  the open audit
 * @param {Array}  ctx.items  its stock_audit_items
 * @param {Array}  ctx.parts  the parts catalogue, for resolving found rows
 * @param {boolean} [ctx.replacing]  a corrected sheet for an audit under review
 */
export function validateCountSheet(rows, { audit, items, parts, replacing = false }) {
    const records = rowsToRecords(rows)
    const fatal = []

    if (records.length === 0) {
        return { records: [], counts: [], fatal: ['That sheet has no rows below the header.'], missing: [], dropped: [] }
    }

    // Parts found on the shelf in an earlier upload are not printed parts: a corrected
    // sheet may leave them out. Nor are parts added for a late entry taken in (MAIN-248).
    const auditParts = partsOfAudit(items)
    const printedParts = new Map(auditParts.filter(p => p.printed).map(p => [p.part_id, p]))
    const earlierFound = new Map(auditParts.filter(p => !p.printed).map(p => [p.part_id, p]))
    const byNumber = new Map(
        parts.filter(p => p.part_number).map(p => [str(p.part_number).toLowerCase(), p])
    )
    // Capitals and extra spaces ignored, as the catalogue's own duplicate check does (MAIN-148).
    const byName = new Map(parts.map(p => [partNameKey(p.name), p]))
    const byCode = new Map(parts.filter(p => p.part_code != null).map(p => [Number(p.part_code), p]))
    const partsById = new Map(parts.map(p => [p.id, p]))
    const label = p => partLabel(p.name, p.part_code)
    // A sheet from before MAIN-249 printed a row per company.
    const olderSheet = 'belongs_to' in records[0]

    // A sheet from a different audit is the one mistake worth stopping on before
    // looking at any row: every quantity on it would be measured against the wrong
    // snapshot.
    const sheetAuditIds = new Set(records.map(r => str(r.audit_id)).filter(Boolean))
    if (sheetAuditIds.size === 0) {
        fatal.push('That file is missing the audit_id column. Upload the count sheet downloaded for this audit.')
    } else if (sheetAuditIds.size > 1 || !sheetAuditIds.has(audit.id)) {
        fatal.push('That sheet belongs to a different audit. Download a fresh count sheet for this one.')
    }

    // Part id → the first row that counts it.
    const firstRow = new Map()

    const validated = records.map(rec => {
        const errors = []
        const partId = str(rec.part_id)
        const partNumber = str(rec.part_number)
        const partName = str(rec.part_name)
        const rawCode = str(rec.part_code)
        const code = rawCode ? parsePartCode(rawCode) : null
        const rawCount = rec.counted_qty

        const isPrinted = !!partId && printedParts.has(partId)
        const untouchedFoundRow =
            !partId && !rawCode && !partNumber && !partName && str(rawCount) === ''

        if (untouchedFoundRow) return { ...rec, _skip: true, _errors: [] }

        // Resolve the part. Printed rows already know it; found rows are matched on the
        // code when one is written (MAIN-196), else on part number, then name.
        let resolved = null
        let newPart = null
        if (isPrinted) {
            const printed = printedParts.get(partId)
            resolved = { id: partId, name: printed.name, part_code: printed.code ?? partsById.get(partId)?.part_code }
            if (rawCode && code !== Number(resolved.part_code)) {
                errors.push(`Code "${rawCode}" is not this row's part (${label(resolved)}) — leave the printed code as it is`)
            }
        } else if (partId) {
            errors.push('This part is not on this audit’s sheet')
        } else {
            const byCodeMatch = code !== null ? byCode.get(code) ?? null : null
            const byNumberMatch = partNumber ? byNumber.get(partNumber.toLowerCase()) ?? null : null
            const byNameMatch = partName ? byName.get(partNameKey(partName)) ?? null : null
            const match = rawCode ? byCodeMatch : (byNumberMatch || byNameMatch)
            const other = rawCode && byCodeMatch
                ? [byNumberMatch, byNameMatch].find(p => p && p.id !== byCodeMatch.id)
                : null
            if (rawCode && !byCodeMatch) {
                errors.push(`Code “${rawCode}” is not in the parts catalogue — check the code against the sheet's Part catalogue tab`)
            } else if (other) {
                errors.push(`Code ${formatPartCode(byCodeMatch.part_code)} is ${label(byCodeMatch)}, but the name or part number on this row is ${label(other)} — correct one of them`)
            } else if (match) {
                resolved = match
                if (printedParts.has(match.id) && !olderSheet) {
                    errors.push('Already listed higher up the sheet — write the count on that row instead')
                    resolved = null
                }
            } else {
                // Codes are given by the app, so only a row without one can become a new part.
                newPart = { name: partName, part_number: partNumber, unit: str(rec.unit) }
                const named = partName && partNumber ? `“${partName}” (${partNumber})` : `“${partName || partNumber}”`
                errors.push(`${named} is not in the parts catalogue.`)
            }
        }

        const qty = toNumber(rawCount)
        if (qty === null) {
            errors.push(isPrinted ? 'Counted quantity is blank' : 'Counted quantity is blank on a found row')
        } else if (Number.isNaN(qty)) {
            errors.push('Counted quantity is not a number')
        } else if (qty < 0) {
            errors.push('Counted quantity cannot be negative')
        }

        let addedTo = null
        if (resolved) {
            if (firstRow.has(resolved.id)) {
                if (olderSheet) addedTo = firstRow.get(resolved.id)
                else errors.push('This part appears twice on the sheet')
            } else if (errors.length === 0) {
                firstRow.set(resolved.id, rec._rowIndex)
            }
        }

        return {
            ...rec,
            _rowIndex: rec._rowIndex,
            _skip: false,
            _errors: errors,
            _isFound: !isPrinted,
            _partId: resolved?.id ?? null,
            _partLabel: resolved ? partLabel(resolved.name, resolved.part_code) : (rawCode || partName || partNumber || '—'),
            _countedQty: Number.isFinite(qty) ? qty : null,
            _addedTo: addedTo,
            _newPart: newPart,
        }
    })

    const usable = validated.filter(r => !r._skip)
    const good = usable.filter(r => r._errors.length === 0 && r._partId)

    // One count per part: an older sheet's rows of the same part added together.
    const totals = new Map()
    for (const r of good) totals.set(r._partId, (totals.get(r._partId) ?? 0) + r._countedQty)

    // The part's figures go on its first row; a row added to it says so.
    for (const r of usable) {
        const before = r._partId ? printedParts.get(r._partId) ?? earlierFound.get(r._partId) ?? null : null
        // Expected: the sheet's figure plus late entries taken in (MAIN-248).
        r._systemQty = before ? before.system_qty + before.late_qty : 0
        if (r._errors.length > 0 || r._addedTo) {
            r._variance = null
            r._change = null
            continue
        }
        const total = r._partId ? totals.get(r._partId) : r._countedQty
        r._countedQty = total ?? r._countedQty
        r._variance = Number.isFinite(r._countedQty) ? r._countedQty - r._systemQty : null
        r._change = replacing && r._partId ? lineChange(before, r._countedQty) : null
    }

    // Every printed part has to come back. Anything absent was never counted.
    const missing = [...printedParts.values()]
        .filter(p => !totals.has(p.part_id))
        .map(p => partLabel(p.name, p.code))

    if (missing.length > 0) {
        fatal.push(
            `${missing.length} part${missing.length === 1 ? '' : 's'} from the sheet ${missing.length === 1 ? 'is' : 'are'} not in the uploaded file: ` +
            missing.slice(0, 5).join(', ') +
            (missing.length > 5 ? `, and ${missing.length - 5} more` : '') +
            '. Every printed row must be counted.'
        )
    }

    const counts = [...totals.entries()].map(([part_id, counted_qty]) => ({ part_id, counted_qty }))

    // A corrected sheet drops the earlier upload's found parts it no longer has.
    const dropped = replacing
        ? [...earlierFound.values()]
            .filter(p => !totals.has(p.part_id))
            .map(p => partLabel(p.name, p.code))
        : []

    return { records: usable, counts, fatal, missing, dropped }
}

/**
 * What a corrected sheet does to one part, or null when nothing changes. A changed count
 * fills the part's split in again and clears its reasons (submit_stock_audit_counts), so
 * the note says so when it has any.
 */
export function lineChange(before, counted) {
    if (!before) return 'found row added'
    const was = before.counted_qty === null || before.counted_qty === undefined ? null : Number(before.counted_qty)
    if (was === counted) return null
    const hasReasons = (before.reasonCount ?? before.reason_lines?.length ?? 0) > 0
    return `count changed ${was ?? '—'} → ${counted}${hasReasons ? ' — its reasons are cleared' : ''}`
}

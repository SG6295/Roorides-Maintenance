import * as XLSX from 'xlsx'
import { STOCK_COMPANIES, companyLabel } from '../constants/vehicleCompanies'
import { formatPartCode, parsePartCode, partLabel } from './codeLabels'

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
 * Belongs to (MAIN-157): each company's stock at the workshop is counted on its own line,
 * so a part held by both is printed twice. A found row must say whose it is, and only the
 * two company names are accepted.
 *
 * Part code (MAIN-196): every printed row carries the part's PRT code, and a found row
 * is matched on the code when one is written — then part number, then name. A code that
 * points at a different part than the row's part_id, name or number is refused rather
 * than guessed at.
 */

export const SHEET_COLUMNS = [
    'audit_id',
    'part_id',
    'part_code',
    'part_name',
    'part_number',
    'unit',
    'belongs_to',
    'system_qty',
    'counted_qty',
]

const COLUMN_WIDTHS = [38, 38, 10, 34, 18, 8, 28, 12, 12]

/** The same line of an audit: one part, one company. */
export const auditLineKey = (partId, company) => `${partId}|${company}`

const normalise = v => String(v ?? '').trim().replace(/\s+/g, ' ').toLowerCase()
const COMPANY_BY_LABEL = new Map(STOCK_COMPANIES.map(c => [normalise(c.label), c.value]))

/** The company a Belongs to cell names, or null when it names neither. */
export const parseBelongsTo = v => COMPANY_BY_LABEL.get(normalise(v)) ?? null

/** Blank rows at the foot of the sheet for stock found on the shelf but not listed. */
export const FOUND_ROW_COUNT = 20

// ─── Build ────────────────────────────────────────────────────────────────────

export function buildCountSheet({ audit, items, locationName }) {
    const header = [...SHEET_COLUMNS]

    const printed = items.map(item => [
        audit.id,
        item.part_id,
        formatPartCode(item.part?.part_code) ?? '',
        item.part_name_snapshot,
        item.part_number_snapshot || '',
        item.unit_snapshot || '',
        companyLabel(item.company),
        Number(item.system_qty ?? 0),
        item.counted_qty === null || item.counted_qty === undefined ? '' : Number(item.counted_qty),
    ])

    // Found rows carry the audit id so an upload can still tell which audit they belong
    // to, and nothing else — the counter fills in the code (or part number or name),
    // Belongs to and quantity.
    const found = Array.from({ length: FOUND_ROW_COUNT }, () => [audit.id, '', '', '', '', '', '', '', ''])

    const ws = XLSX.utils.aoa_to_sheet([header, ...printed, ...found])
    ws['!cols'] = COLUMN_WIDTHS.map(wch => ({ wch }))

    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, ws, 'Count Sheet')

    const ref = audit.audit_number ? `AUD-${audit.audit_number}_` : ''
    const slug = (locationName || 'workshop').toLowerCase().replace(/[^a-z0-9]+/g, '_')
    const dateSuffix = new Date().toISOString().slice(0, 10)
    XLSX.writeFile(wb, `${ref}stock_count_${slug}_${dateSuffix}.xlsx`)
}

// ─── Parse ────────────────────────────────────────────────────────────────────

export function parseCountSheet(file) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = e => {
            try {
                const wb = XLSX.read(e.target.result, { type: 'array' })
                const ws = wb.Sheets[wb.SheetNames[0]]
                const rows = XLSX.utils.sheet_to_json(ws, { header: 1, defval: '' })
                resolve(rows)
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
 * @param {Array} rows      raw arrays from parseCountSheet
 * @param {object} ctx
 * @param {object} ctx.audit  the open audit
 * @param {Array}  ctx.items  its stock_audit_items
 * @param {Array}  ctx.parts  the parts catalogue, for resolving found rows
 */
export function validateCountSheet(rows, { audit, items, parts }) {
    const records = rowsToRecords(rows)
    const fatal = []

    if (records.length === 0) {
        return { records: [], counts: [], fatal: ['That sheet has no rows below the header.'], missing: [] }
    }

    const itemsByKey = new Map(items.map(i => [auditLineKey(i.part_id, i.company), i]))
    const printedPartIds = new Set(items.map(i => i.part_id))
    const byNumber = new Map(
        parts.filter(p => p.part_number).map(p => [str(p.part_number).toLowerCase(), p])
    )
    const byName = new Map(parts.map(p => [str(p.name).toLowerCase(), p]))
    const byCode = new Map(parts.filter(p => p.part_code != null).map(p => [Number(p.part_code), p]))
    const partsById = new Map(parts.map(p => [p.id, p]))
    const label = p => partLabel(p.name, p.part_code)

    // A sheet from a different audit is the one mistake worth stopping on before
    // looking at any row: every quantity on it would be measured against the wrong
    // snapshot.
    const sheetAuditIds = new Set(records.map(r => str(r.audit_id)).filter(Boolean))
    if (sheetAuditIds.size === 0) {
        fatal.push('That file is missing the audit_id column. Upload the count sheet downloaded for this audit.')
    } else if (sheetAuditIds.size > 1 || !sheetAuditIds.has(audit.id)) {
        fatal.push('That sheet belongs to a different audit. Download a fresh count sheet for this one.')
    }
    if (!('belongs_to' in records[0])) {
        fatal.push('That sheet has no Belongs to column. Download a fresh count sheet for this audit.')
    }

    const seen = new Set()

    const validated = records.map(rec => {
        const errors = []
        const partId = str(rec.part_id)
        const partNumber = str(rec.part_number)
        const partName = str(rec.part_name)
        const rawCode = str(rec.part_code)
        const code = rawCode ? parsePartCode(rawCode) : null
        const rawCompany = str(rec.belongs_to)
        const rawCount = rec.counted_qty

        const isPrinted = !!partId && printedPartIds.has(partId)
        const untouchedFoundRow =
            !partId && !rawCode && !partNumber && !partName && !rawCompany && str(rawCount) === ''

        if (untouchedFoundRow) return { ...rec, _skip: true, _errors: [] }

        const company = parseBelongsTo(rawCompany)
        if (!rawCompany) {
            errors.push('Belongs to is blank — write NVS Travels or NVS Travel Solutions Pvt Ltd')
        } else if (!company) {
            errors.push(`Belongs to "${rawCompany}" is not NVS Travels or NVS Travel Solutions Pvt Ltd`)
        }

        // Resolve the part. Printed rows already know it; found rows are matched on the
        // code when one is written (MAIN-196), else on part number, then name.
        let resolved = null
        let item = null
        if (isPrinted) {
            item = company ? itemsByKey.get(auditLineKey(partId, company)) ?? null : null
            if (company && !item) {
                errors.push(`This line was printed for another company — write ${companyLabel(company)} stock on a blank row instead`)
            }
            const printedItem = items.find(i => i.part_id === partId)
            resolved = { id: partId, name: printedItem.part_name_snapshot, part_code: printedItem.part?.part_code ?? partsById.get(partId)?.part_code }
            if (rawCode && code !== Number(resolved.part_code)) {
                errors.push(`Code "${rawCode}" is not this row's part (${label(resolved)}) — leave the printed code as it is`)
            }
        } else if (partId) {
            errors.push('This part is not on this audit’s sheet')
        } else {
            const byCodeMatch = code !== null ? byCode.get(code) ?? null : null
            const byNumberMatch = partNumber ? byNumber.get(partNumber.toLowerCase()) ?? null : null
            const byNameMatch = partName ? byName.get(partName.toLowerCase()) ?? null : null
            const match = rawCode ? byCodeMatch : (byNumberMatch || byNameMatch)
            const other = rawCode && byCodeMatch
                ? [byNumberMatch, byNameMatch].find(p => p && p.id !== byCodeMatch.id)
                : null
            if (rawCode && !byCodeMatch) {
                errors.push(`Code "${rawCode}" is not in the parts catalogue — check the code, or add the part under Parts Catalog first`)
            } else if (other) {
                errors.push(`Code ${formatPartCode(byCodeMatch.part_code)} is ${label(byCodeMatch)}, but the name or part number on this row is ${label(other)} — correct one of them`)
            } else if (match) {
                resolved = match
                if (company && itemsByKey.has(auditLineKey(match.id, company))) {
                    errors.push('Already listed higher up the sheet for this company — write the count on that row instead')
                    resolved = null
                }
            } else {
                errors.push(
                    `"${partNumber || partName}" is not in the parts catalogue. Add it under Parts Catalog first, then upload again`
                )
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

        if (resolved && company) {
            const key = auditLineKey(resolved.id, company)
            if (seen.has(key)) {
                errors.push('This part appears twice on the sheet for this company')
            } else {
                seen.add(key)
            }
        }

        const systemQty = item ? Number(item.system_qty) : 0

        return {
            ...rec,
            _rowIndex: rec._rowIndex,
            _skip: false,
            _errors: errors,
            _isFound: !isPrinted,
            _partId: resolved?.id ?? null,
            _company: company,
            _partLabel: resolved ? partLabel(resolved.name, resolved.part_code) : (rawCode || partName || partNumber || '—'),
            _systemQty: systemQty,
            _countedQty: Number.isFinite(qty) ? qty : null,
            _variance: Number.isFinite(qty) ? qty - systemQty : null,
        }
    })

    const usable = validated.filter(r => !r._skip)

    // Every printed row has to come back. Anything absent was never counted.
    const missing = items
        .filter(i => !seen.has(auditLineKey(i.part_id, i.company)))
        .map(i => `${partLabel(i.part_name_snapshot, i.part?.part_code)} (${companyLabel(i.company)})`)

    if (missing.length > 0) {
        fatal.push(
            `${missing.length} line${missing.length === 1 ? '' : 's'} from the sheet ${missing.length === 1 ? 'is' : 'are'} not in the uploaded file: ` +
            missing.slice(0, 5).join(', ') +
            (missing.length > 5 ? `, and ${missing.length - 5} more` : '') +
            '. Every printed row must be counted.'
        )
    }

    const counts = usable
        .filter(r => r._errors.length === 0 && r._partId)
        .map(r => ({ part_id: r._partId, company: r._company, counted_qty: r._countedQty }))

    return { records: usable, counts, fatal, missing }
}

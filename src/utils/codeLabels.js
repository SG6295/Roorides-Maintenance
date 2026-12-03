import { formatSupplierNumber } from './supplierNumber'

/**
 * Codes shown beside part and supplier names everywhere (MAIN-196): a part's running
 * code (parts.part_code) reads "PRT-57", a supplier's (suppliers.supplier_number,
 * MAIN-143) "SUP-5", and a name is always shown as "PRT-57 · Engine Oil".
 *
 * A record that carries only a typed supplier name — purchase invoices from before the
 * supplier was picked from the approved list (MAIN-128) — has no supplier to take a
 * code from, so its code reads "NA" with LEGACY_SUPPLIER_HINT on mouse-over (user
 * decision 2026-12-03).
 */
export const PRT_PREFIX = 'PRT-'
export const NO_SUPPLIER_CODE = 'NA'
export const LEGACY_SUPPLIER_HINT = 'Legacy records added without supplier'
const SEP = ' · '

/** 57 → "PRT-57"; no code → null. */
export function formatPartCode(code) {
    return code === null || code === undefined || code === '' ? null : `${PRT_PREFIX}${code}`
}

/** "PRT-57", "prt-57" or "57" → 57; anything else → null. */
export function parsePartCode(value) {
    const match = /^(?:PRT-?)?\s*([0-9]{1,9})$/i.exec(String(value ?? '').trim())
    return match ? Number(match[1]) : null
}

/** "PRT-57 · Engine Oil"; the name alone only when the part has no code (it always should). */
export function partLabel(name, code) {
    const c = formatPartCode(code)
    const n = name ?? ''
    return c ? `${c}${SEP}${n}` : n
}

/** A parts row → its label. */
export function partRowLabel(part) {
    return part ? partLabel(part.name, part.part_code) : ''
}

/** 5 → "SUP-5"; no supplier record → "NA". */
export function supplierCode(number) {
    return number === null || number === undefined || number === '' ? NO_SUPPLIER_CODE : formatSupplierNumber(number)
}

/** True when the record names a supplier that is not on the supplier list. */
export function isLegacySupplier(name, number) {
    return (number === null || number === undefined || number === '') && !!String(name ?? '').trim()
}

/** "SUP-5 · Name", "NA · Typed name", or null when there is no supplier at all. */
export function supplierLabel(name, number) {
    const n = String(name ?? '').trim()
    if (!n && (number === null || number === undefined)) return null
    return `${supplierCode(number)}${SEP}${n}`
}

/** Text a search box should also match for a code: "prt-57" / "sup-5". */
export function codeSearchText(code, prefix) {
    return code === null || code === undefined ? '' : `${prefix}${code}`.toLowerCase()
}

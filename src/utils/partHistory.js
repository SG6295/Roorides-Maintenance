/**
 * The Part page's History tab (MAIN-197): price over time, and every purchase and use of
 * the part. The rows come from get_part_history, oldest first, each with the running
 * "Stock after" across all workshops and both companies; everything worked out from them
 * — the period, the tiles, the graph's dots, each row's wording and the export — is here.
 *
 * Days are Indian days ('YYYY-MM-DD') as the database gives them; nothing here reads the
 * browser's own day except through istToday().
 */
import { companyShortLabel } from '../constants/vehicleCompanies'
import { supplierLabel } from './codeLabels'
import { formatPurchaseNumber, purchaseInvoicePath } from './purchaseInvoice'
import { isActiveFilter } from './listQuery'

// ---------------------------------------------------------------------------
// Row types
// ---------------------------------------------------------------------------

export const HISTORY_TYPES = {
    purchase: { label: 'Purchase', className: 'bg-green-100 text-green-800' },
    used: { label: 'Used on job card', className: 'bg-red-100 text-red-800' },
    returned: { label: 'Returned from job card', className: 'bg-sky-100 text-sky-800' },
    move: { label: 'Moved between workshops', className: 'bg-gray-100 text-gray-700' },
    audit: { label: 'Stock audit', className: 'bg-amber-100 text-amber-800' },
    opening: { label: 'Opening stock', className: 'bg-indigo-100 text-indigo-800' },
}

/** The shortcut buttons, in order. Opening stock is offered only when the view has one. */
export const SHORTCUT_TYPES = ['purchase', 'used', 'returned', 'move', 'audit', 'opening']

export const typeLabel = kind => HISTORY_TYPES[kind]?.label ?? kind

export const OPENING_DATE_LABEL = 'Before records began'

export const STOCK_AFTER_HIDDEN_NOTE =
    'Stock after is hidden while a filter or search leaves rows out — it only adds up with every row shown.'

// ---------------------------------------------------------------------------
// Rows
// ---------------------------------------------------------------------------

const num = v => (v === null || v === undefined || v === '' ? null : Number(v))

/**
 * get_part_history's answer as list rows. Each keeps its place (`n`, oldest = 1). Opening
 * stock has no day of its own: it takes the day of the part's first dated row, so a period
 * that reaches back to the start of the records includes it.
 */
export function historyRows(response) {
    const raw = response?.rows ?? []
    const firstDay = raw.find(r => r.day)?.day ?? null
    return raw.map(r => ({
        ...r,
        qty_in: num(r.qty_in) ?? 0,
        qty_out: num(r.qty_out) ?? 0,
        unit_cost: num(r.unit_cost),
        stock_after: num(r.stock_after) ?? 0,
        _day: r.day ?? firstDay,
    }))
}

/** A quantity as people write it: 6, 1.5 — never 6.00. */
export const fmtQty = v =>
    (v === null || v === undefined ? '' : Number(v).toLocaleString('en-IN', { maximumFractionDigits: 2 }))

/** ₹312.70 */
export const fmtPrice = v =>
    `₹${Number(v || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

const DAY_LABEL = new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric' })

/** A 'YYYY-MM-DD' day as "3 Dec 2026" (the day itself; no time zone involved). */
export const dayLabel = iso => (iso ? DAY_LABEL.format(new Date(`${iso}T00:00:00Z`)) : '')

/** The Date column: the row's Indian day, or the opening stock's wording. */
export const rowDateLabel = row => (row.kind === 'opening' ? OPENING_DATE_LABEL : dayLabel(row.day))

/** "NVS Travels", or "NVS Travels → Pvt Ltd" for a spare taken from the other company. */
export function rowCompany(row) {
    // A return goes back to the company whose stock it was; its transfer is reversed.
    if (row.kind !== 'returned' && row.transfer_from && row.transfer_to) {
        return `${companyShortLabel(row.transfer_from)} → ${companyShortLabel(row.transfer_to)}`
    }
    return row.company ? companyShortLabel(row.company) : null
}

/** "Bannerghatta", or "Bannerghatta → Mahadevpura" for a move. Opening stock has none. */
export function rowWorkshop(row) {
    if (row.kind === 'move') return [row.from_workshop, row.workshop].filter(Boolean).join(' → ') || null
    return row.workshop ?? null
}

/** Whether a move row is one of the four old purchases that were really workshop moves. */
export const isLegacyMove = row => row.kind === 'move' && row.purchase_number != null

/**
 * The Reference cell: its text, where it links to (or null), and the line under it.
 * `reasonLabels` names a stock audit's reason codes (AUDIT_REASON_LABELS).
 */
export function rowReference(row, { reasonLabels = {} } = {}) {
    switch (row.kind) {
        case 'purchase':
            return {
                text: formatPurchaseNumber(row.purchase_number),
                href: purchaseInvoicePath(row.purchase_number),
                note: [row.purchase_kind === 'refurbishment' ? 'Refurbishment' : null,
                    row.invoice_number ? `Invoice ${row.invoice_number}` : null].filter(Boolean).join(' · '),
            }
        case 'used':
            return {
                text: `JC-${row.job_card_number}`,
                href: `/job-cards/${row.job_card_number}`,
                note: [transferNote(row), issueNote(row), row.removed ? 'Spare later removed' : null].filter(Boolean).join(' · '),
            }
        case 'returned':
            return {
                text: `JC-${row.job_card_number}`,
                href: `/job-cards/${row.job_card_number}`,
                note: [`Spare removed${row.removed_by_name ? ` by ${row.removed_by_name}` : ''}`,
                    row.transfer_from ? `transfer from ${companyShortLabel(row.transfer_from)} reversed` : null].filter(Boolean).join(' · '),
            }
        case 'move':
            return isLegacyMove(row)
                ? {
                    text: formatPurchaseNumber(row.purchase_number),
                    href: purchaseInvoicePath(row.purchase_number),
                    note: 'Recorded as a purchase before Move Stock existed',
                }
                : { text: 'Move', href: null, note: row.notes ?? '' }
        case 'audit':
            return {
                text: row.audit_number != null ? `AUD-${row.audit_number}` : 'Audit',
                href: row.audit_id ? `/inventory?tab=audit&audit=${row.audit_id}` : null,
                note: auditReasonsText(row.reasons, reasonLabels),
            }
        case 'opening':
            return { text: 'Opening stock', href: null, note: 'In stock before purchases were recorded in the app' }
        default:
            return { text: '', href: null, note: '' }
    }
}

/** "Transferred from NVS Travels", or "2 of 6 transferred from NVS Travels" for a part of it. */
export function transferNote(row) {
    if (!row.transfer_from) return null
    const from = companyShortLabel(row.transfer_from)
    const moved = num(row.transfer_quantity)
    const whole = row.qty_out || row.qty_in
    return moved !== null && moved < whole
        ? `${fmtQty(moved)} of ${fmtQty(whole)} transferred from ${from}`
        : `Transferred from ${from}`
}

function issueNote(row) {
    const text = String(row.issue_description ?? '').trim()
    const short = text.length > 60 ? `${text.slice(0, 57)}…` : text
    return [row.issue_category, short].filter(Boolean).join(' · ') || null
}

/** "Reason: 2 Damaged (dropped); 1 Missing" */
export function auditReasonsText(reasons, reasonLabels = {}) {
    if (!reasons?.length) return ''
    const lines = reasons.map(r =>
        `${fmtQty(r.quantity)} ${reasonLabels[r.reason] ?? r.reason}${r.notes ? ` (${r.notes})` : ''}`)
    return `Reason: ${lines.join('; ')}`
}

/** The Vehicle / Supplier column as text: "SUP-5 · Name", "NA · Typed name", a registration, or null. */
export function rowWho(row) {
    if (row.kind === 'purchase') return supplierLabel(row.supplier_name, row.supplier_number)
    if (row.kind === 'used' || row.kind === 'returned') return row.vehicle_number ?? null
    return null
}

/** How useLocalList reads each sort and filter key. */
export const HISTORY_FIELDS = {
    order: r => r.n,
    day: r => r._day,
    kind: r => r.kind,
    reference: r => rowReference(r).text,
    who: rowWho,
    workshop: rowWorkshop,
    company: rowCompany,
    qty_in: r => (r.qty_in > 0 ? r.qty_in : null),
    qty_out: r => (r.qty_out > 0 ? r.qty_out : null),
    unit_cost: r => r.unit_cost,
}

/** What the search box looks in. */
export const historySearch = (row, options) => {
    const ref = rowReference(row, options)
    return [typeLabel(row.kind), ref.text, ref.note, rowWho(row), rowWorkshop(row), rowCompany(row),
        row.job_card_number != null ? String(row.job_card_number) : null, row.invoice_number]
}

/** True while a column filter or the search leaves rows out (the period alone does not). */
export const isNarrowed = state =>
    !!state.search?.trim() || Object.values(state.filters || {}).some(isActiveFilter)

// ---------------------------------------------------------------------------
// Period
// ---------------------------------------------------------------------------

export const PERIOD_PRESETS = [
    { value: '3m', label: '3 months', months: 3 },
    { value: '6m', label: '6 months', months: 6 },
    { value: '12m', label: '12 months', months: 12 },
]

/** The day `months` before `today`, clamped to that month's last day (31 May − 3 months = 28 Feb). */
function monthsBefore(today, months) {
    const [y, m, d] = today.split('-').map(Number)
    const first = new Date(Date.UTC(y, m - 1 - months, 1))
    const lastDay = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate()
    first.setUTCDate(Math.min(d, lastDay))
    return first.toISOString().slice(0, 10)
}

/** A preset's { start, end } on `today` (an Indian day). */
export function presetRange(preset, today) {
    const p = PERIOD_PRESETS.find(x => x.value === preset) ?? PERIOD_PRESETS[2]
    return { start: monthsBefore(today, p.months), end: today }
}

/** Which preset a date range is on `today`, or 'custom'. */
export function presetOf(from, to, today) {
    for (const p of PERIOD_PRESETS) {
        const r = presetRange(p.value, today)
        if (r.start === from && r.end === to) return p.value
    }
    return 'custom'
}

const inPeriod = (day, from, to) => !!day && (!from || day >= from) && (!to || day <= to)

/** The rows whose day falls in the period, oldest first. */
export const rowsInPeriod = (rows, from, to) => rows.filter(r => inPeriod(r._day, from, to))

/**
 * Stock across all workshops and both companies as the period began: the Stock after of
 * the last row before it, or 0 when the period reaches back to the first row.
 */
export function stockAtStart(rows, from) {
    if (!from) return 0
    let stock = 0
    for (const r of rows) {
        if (r._day && r._day < from) stock = r.stock_after
        else break
    }
    return stock
}

// ---------------------------------------------------------------------------
// Prices: the tiles and the graph
// ---------------------------------------------------------------------------

/** How a supplier is told apart: its SUP number, else its typed name ignoring capitals and spaces. */
export const supplierKey = row =>
    (row.supplier_number != null ? `sup:${row.supplier_number}`
        : `name:${String(row.supplier_name ?? '').trim().toLowerCase().replace(/\s+/g, ' ')}`)

/**
 * A purchase line that is a price: bought at more than ₹0. A line entered at ₹0 (a free
 * item) still counts in Bought, but would make Lowest and the graph meaningless.
 */
export const isPriced = row => row.kind === 'purchase' && row.unit_cost !== null && row.unit_cost > 0

/** Supplier colours — eight that differ in lightness as well as hue; the rest share grey. */
export const SUPPLIER_COLOURS = ['#2563eb', '#ea580c', '#047857', '#a855f7', '#0e7490', '#e11d48', '#854d0e', '#db2777']
export const OTHER_SUPPLIER_COLOUR = '#9ca3af'
export const OTHER_SUPPLIERS = 'Other suppliers'

/**
 * Each supplier's colour, fixed over the part's whole history (most purchases first), so a
 * supplier keeps its colour whatever the period: Map(key → { label, colour }).
 */
export function supplierColours(rows) {
    const counts = new Map()
    for (const r of rows) {
        if (!isPriced(r)) continue
        const key = supplierKey(r)
        const entry = counts.get(key) ?? { label: supplierLabel(r.supplier_name, r.supplier_number) ?? 'No supplier', n: 0 }
        entry.n += 1
        counts.set(key, entry)
    }
    const ranked = [...counts.entries()].sort((a, b) => b[1].n - a[1].n || a[1].label.localeCompare(b[1].label))
    return new Map(ranked.map(([key, { label }], i) => [key, i < SUPPLIER_COLOURS.length
        ? { label, colour: SUPPLIER_COLOURS[i] }
        : { label: OTHER_SUPPLIERS, colour: OTHER_SUPPLIER_COLOUR }]))
}

/** The graph's dots: one per priced purchase line in the period, oldest first. */
export function pricePoints(rows, from, to, colours = supplierColours(rows)) {
    return rowsInPeriod(rows, from, to).filter(isPriced).map(r => {
        const supplier = colours.get(supplierKey(r))
        return {
            id: r.id,
            day: r.day,
            price: r.unit_cost,
            quantity: r.qty_in,
            purchaseNumber: r.purchase_number,
            supplier: supplierLabel(r.supplier_name, r.supplier_number) ?? 'No supplier',
            legend: supplier?.label ?? OTHER_SUPPLIERS,
            colour: supplier?.colour ?? OTHER_SUPPLIER_COLOUR,
        }
    })
}

/** The legend: the suppliers that have a dot, in colour order, each once. */
export function priceLegend(points) {
    const seen = new Map()
    for (const p of points) if (!seen.has(p.legend)) seen.set(p.legend, p.colour)
    const order = c => (c === OTHER_SUPPLIER_COLOUR ? SUPPLIER_COLOURS.length : SUPPLIER_COLOURS.indexOf(c))
    return [...seen.entries()].map(([label, colour]) => ({ label, colour })).sort((a, b) => order(a.colour) - order(b.colour))
}

/**
 * The tiles for a period. `latest`, `lowest`, `highest` are points (or null with no priced
 * purchase); `change` is first → latest as a percentage (null with fewer than two);
 * `bought` counts every purchase line, priced or not, and `purchases` the invoices they are on.
 */
export function priceTiles(rows, from, to) {
    const points = pricePoints(rows, from, to)
    const bought = rowsInPeriod(rows, from, to).filter(r => r.kind === 'purchase')
    const first = points[0] ?? null
    const latest = points.at(-1) ?? null
    // On a tie the earliest purchase is named.
    const lowest = points.reduce((a, b) => (a && a.price <= b.price ? a : b), null)
    const highest = points.reduce((a, b) => (a && a.price >= b.price ? a : b), null)
    return {
        latest,
        lowest,
        highest,
        change: points.length >= 2 && first.price > 0 ? ((latest.price - first.price) / first.price) * 100 : null,
        bought: bought.reduce((sum, r) => sum + Math.round(r.qty_in * 100), 0) / 100,
        purchases: new Set(bought.map(r => r.purchase_number)).size,
        unpriced: bought.length - points.length,
    }
}

/** +9.9%, −2.0%, 0.0% */
export function fmtChange(pct) {
    if (pct === null || pct === undefined) return '—'
    const rounded = Math.round(pct * 10) / 10
    const sign = rounded > 0 ? '+' : rounded < 0 ? '−' : ''
    return `${sign}${Math.abs(rounded).toFixed(1)}%`
}

const DAY_MS = 86400000
const dayNumber = iso => Date.UTC(...iso.split('-').map((v, i) => (i === 1 ? Number(v) - 1 : Number(v)))) / DAY_MS

/**
 * Where the dots sit: each point's `x` and `y` as a percentage of the plot (y from the top),
 * the price scale's `ticks` (top first) and five date labels along the bottom.
 * The time scale runs over the period; an open-ended side takes the first or last dot's day.
 */
export function priceChart(points, from, to) {
    if (points.length === 0) return { points: [], ticks: [], axis: [] }
    const start = dayNumber(from || points[0].day)
    const end = Math.max(dayNumber(to || points.at(-1).day), start + 1)
    const prices = points.map(p => p.price)
    const low = Math.min(...prices)
    const high = Math.max(...prices)
    // Room above and below, so no dot sits on the frame; a flat price gets ±5%.
    const pad = high === low ? Math.max(high * 0.05, 1) : (high - low) * 0.15
    const min = Math.max(0, low - pad)
    const max = high + pad
    const placed = points.map(p => ({
        ...p,
        x: Math.min(100, Math.max(0, ((dayNumber(p.day) - start) / (end - start)) * 100)),
        y: ((max - p.price) / (max - min)) * 100,
    }))
    const ticks = [0, 1, 2, 3, 4].map(i => max - ((max - min) * i) / 4)
    const axis = [0, 1, 2, 3, 4].map(i => {
        const day = new Date((start + ((end - start) * i) / 4) * DAY_MS)
        return dayLabel(day.toISOString().slice(0, 10))
    })
    return { points: placed, ticks, axis }
}

// ---------------------------------------------------------------------------
// Export
// ---------------------------------------------------------------------------

/**
 * The list as sheet rows, in the order and with the filters on screen. Stock after is
 * left blank while a filter or search leaves rows out, as on screen.
 */
export function historyExportRows(rows, { unit = '', narrowed = false, reasonLabels = {} } = {}) {
    const per = unit ? `Cost per ${unit} (incl. GST)` : 'Cost per unit (incl. GST)'
    return rows.map(r => {
        const ref = rowReference(r, { reasonLabels })
        return {
            Date: rowDateLabel(r),
            Type: typeLabel(r.kind),
            Reference: ref.text,
            Detail: ref.note,
            'Vehicle / Supplier': rowWho(r) ?? '',
            Workshop: rowWorkshop(r) ?? '',
            Company: rowCompany(r) ?? '',
            In: r.qty_in > 0 ? r.qty_in : '',
            Out: r.qty_out > 0 ? r.qty_out : '',
            [per]: r.unit_cost === null ? '' : Math.round(r.unit_cost * 100) / 100,
            'Stock after': narrowed ? '' : r.stock_after,
        }
    })
}

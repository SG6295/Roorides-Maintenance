import { describe, it, expect } from 'vitest'
import {
    historyRows, rowDateLabel, rowCompany, rowWorkshop, rowReference, rowWho, transferNote, auditReasonsText,
    presetRange, presetOf, rowsInPeriod, stockAtStart, supplierKey, isPriced, supplierColours, pricePoints,
    priceLegend, priceTiles, fmtChange, priceChart, historyExportRows, isNarrowed, fmtQty, fmtPrice,
    OPENING_DATE_LABEL, OTHER_SUPPLIERS, OTHER_SUPPLIER_COLOUR, SUPPLIER_COLOURS, HISTORY_FIELDS,
} from '../partHistory'
import { applyLocalList } from '../localList'

// As get_part_history answers: oldest first, numerics as numbers, opening stock undated.
const RESPONSE = {
    stock_now: 131.5,
    rows: [
        { id: 'opening:o1', n: 1, kind: 'opening', day: null, at: null, qty_in: 100, qty_out: 0, unit_cost: 280, stock_after: 100, company: 'nvs_travels' },
        { id: 'purchase:p1', n: 2, kind: 'purchase', day: '2026-03-09', qty_in: 30, qty_out: 0, unit_cost: 279.2, stock_after: 130, company: 'nvs_travels', workshop: 'Bannerghatta', purchase_number: 171, purchase_kind: 'purchase', invoice_number: 'B-77', supplier_name: 'Sri Balaji Motors', supplier_number: 5 },
        { id: 'move:m1', n: 3, kind: 'move', day: '2026-08-30', qty_in: 20, qty_out: 20, unit_cost: null, stock_after: 130, company: 'nvs_travels', workshop: 'Mahadevpura', from_workshop: 'Bannerghatta', purchase_number: 176 },
        { id: 'purchase:p2', n: 4, kind: 'purchase', day: '2026-11-18', qty_in: 40, qty_out: 0, unit_cost: 309, stock_after: 170, company: 'nvs_travels', workshop: 'Bannerghatta', purchase_number: 249, purchase_kind: 'purchase', supplier_name: ' lakshmi  Traders ' },
        { id: 'purchase:p3', n: 5, kind: 'purchase', day: '2026-11-20', qty_in: 5, qty_out: 0, unit_cost: 0, stock_after: 175, company: 'nvs_travels', workshop: 'Bannerghatta', purchase_number: 250, purchase_kind: 'purchase', supplier_name: 'Lakshmi Traders' },
        { id: 'audit:a1', n: 6, kind: 'audit', day: '2026-11-25', qty_in: 0, qty_out: 1.5, unit_cost: 295, stock_after: 173.5, company: 'nvs_travels', workshop: 'Bannerghatta', audit_id: 'aud-uuid', audit_number: 12, reasons: [{ quantity: 1, reason: 'damaged', notes: 'spilled' }, { quantity: 0.5, reason: 'missing', notes: null }] },
        { id: 'used:u1', n: 7, kind: 'used', day: '2026-11-28', qty_in: 0, qty_out: 6, unit_cost: 295, stock_after: 167.5, company: 'nvs_travels', workshop: 'Bannerghatta', job_card_number: 3401, vehicle_number: 'KA02GH3456', issue_category: 'Engine', issue_description: 'Oil change', transfer_from: 'nvs_travels', transfer_to: 'nvs_travel_solutions', transfer_quantity: 2 },
        { id: 'used:u2', n: 8, kind: 'used', day: '2026-11-28', qty_in: 0, qty_out: 2, unit_cost: null, stock_after: 165.5, company: 'nvs_travels', workshop: 'Bannerghatta', job_card_number: 3398, vehicle_number: 'KA51EF9012', removed: true },
        { id: 'returned:r1', n: 9, kind: 'returned', day: '2026-11-29', qty_in: 2, qty_out: 0, unit_cost: null, stock_after: 167.5, company: 'nvs_travels', workshop: 'Bannerghatta', job_card_number: 3398, vehicle_number: 'KA51EF9012', removed_by_name: 'Asha' },
        { id: 'move:m2', n: 10, kind: 'move', day: '2026-11-30', qty_in: 20, qty_out: 20, unit_cost: null, stock_after: 167.5, company: 'nvs_travels', workshop: 'Mahadevpura', from_workshop: 'Bannerghatta', notes: 'For the hub' },
        { id: 'purchase:p4', n: 11, kind: 'purchase', day: '2026-12-03', qty_in: 60, qty_out: 0, unit_cost: 312.7, stock_after: 227.5, company: 'nvs_travel_solutions', workshop: 'Bannerghatta', purchase_number: 257, purchase_kind: 'refurbishment', supplier_name: 'Sri Balaji Motors', supplier_number: 5 },
    ],
}
const rows = historyRows(RESPONSE)
const byId = id => rows.find(r => r.id === id)

describe('historyRows', () => {
    it('gives opening stock the day of the first dated row, so a period reaching the start includes it', () => {
        expect(byId('opening:o1')._day).toBe('2026-03-09')
        expect(byId('opening:o1').day).toBeNull()
        expect(rowDateLabel(byId('opening:o1'))).toBe(OPENING_DATE_LABEL)
        expect(rowDateLabel(byId('purchase:p1'))).toBe('9 Mar 2026')
    })

    it('copes with no rows and with text numerics', () => {
        expect(historyRows(null)).toEqual([])
        const [r] = historyRows({ rows: [{ id: 'x', n: 1, kind: 'purchase', day: '2026-01-01', qty_in: '2.50', qty_out: '0', unit_cost: '10.5000', stock_after: '2.50' }] })
        expect(r).toMatchObject({ qty_in: 2.5, qty_out: 0, unit_cost: 10.5, stock_after: 2.5 })
    })
})

describe('row wording', () => {
    it('shows both companies for a spare taken from the other company', () => {
        expect(rowCompany(byId('used:u1'))).toBe('NVS Travels → Pvt Ltd')
        expect(rowCompany(byId('purchase:p4'))).toBe('Pvt Ltd')
        expect(rowCompany({ kind: 'move' })).toBeNull()
        // A removed transferred spare goes back to the company it came from.
        const back = { kind: 'returned', company: 'nvs_travels', transfer_from: 'nvs_travels', transfer_to: 'nvs_travel_solutions', job_card_number: 4426, removed_by_name: 'Asha' }
        expect(rowCompany(back)).toBe('NVS Travels')
        expect(rowReference(back).note).toBe('Spare removed by Asha · transfer from NVS Travels reversed')
    })

    it('says how much of a spare was transferred when it was only part', () => {
        expect(transferNote(byId('used:u1'))).toBe('2 of 6 transferred from NVS Travels')
        expect(transferNote({ ...byId('used:u1'), transfer_quantity: 6 })).toBe('Transferred from NVS Travels')
        expect(transferNote(byId('used:u2'))).toBeNull()
    })

    it('shows a move as from → to, and opening stock with no workshop', () => {
        expect(rowWorkshop(byId('move:m2'))).toBe('Bannerghatta → Mahadevpura')
        expect(rowWorkshop(byId('purchase:p1'))).toBe('Bannerghatta')
        expect(rowWorkshop(byId('opening:o1'))).toBeNull()
    })

    it('links each reference to its invoice, job card or audit', () => {
        expect(rowReference(byId('purchase:p1'))).toEqual({ text: 'PI-171', href: '/inventory?tab=history&invoice=PI-171', note: 'Invoice B-77' })
        expect(rowReference(byId('purchase:p4')).note).toBe('Refurbishment')
        expect(rowReference(byId('used:u1'))).toEqual({
            text: 'JC-3401', href: '/job-cards/3401', note: '2 of 6 transferred from NVS Travels · Engine · Oil change',
        })
        expect(rowReference(byId('used:u2')).note).toBe('Spare later removed')
        expect(rowReference(byId('returned:r1'))).toEqual({ text: 'JC-3398', href: '/job-cards/3398', note: 'Spare removed by Asha' })
        expect(rowReference(byId('audit:a1'), { reasonLabels: { damaged: 'Damaged', missing: 'Missing' } })).toEqual({
            text: 'AUD-12', href: '/inventory?tab=audit&audit=aud-uuid', note: 'Reason: 1 Damaged (spilled); 0.5 Missing',
        })
        expect(rowReference(byId('opening:o1')).href).toBeNull()
    })

    it('shows an old purchase that was really a workshop move as a move, linked to its PI', () => {
        expect(rowReference(byId('move:m1'))).toEqual({
            text: 'PI-176', href: '/inventory?tab=history&invoice=PI-176', note: 'Recorded as a purchase before Move Stock existed',
        })
        expect(rowReference(byId('move:m2'))).toEqual({ text: 'Move', href: null, note: 'For the hub' })
    })

    it('names the supplier with its code, NA for a typed one, and the vehicle for a spare', () => {
        expect(rowWho(byId('purchase:p1'))).toBe('SUP-5 · Sri Balaji Motors')
        expect(rowWho(byId('purchase:p2'))).toBe('NA · lakshmi  Traders')
        expect(rowWho(byId('used:u1'))).toBe('KA02GH3456')
        expect(rowWho(byId('move:m1'))).toBeNull()
    })

    it('falls back to the reason code when it has no label', () => {
        expect(auditReasonsText([{ quantity: 2, reason: 'odd' }])).toBe('Reason: 2 odd')
        expect(auditReasonsText([])).toBe('')
    })

    it('writes quantities and prices as people do', () => {
        expect(fmtQty(6)).toBe('6')
        expect(fmtQty(1.5)).toBe('1.5')
        expect(fmtPrice(312.7)).toBe('₹312.70')
        expect(fmtPrice(125000)).toBe('₹1,25,000.00')
    })
})

describe('period', () => {
    it('counts months back from an Indian day, clamped to the month end', () => {
        expect(presetRange('12m', '2026-12-07')).toEqual({ start: '2025-12-07', end: '2026-12-07' })
        expect(presetRange('3m', '2026-05-31')).toEqual({ start: '2026-02-28', end: '2026-05-31' })
        expect(presetRange('6m', '2026-03-15')).toEqual({ start: '2025-09-15', end: '2026-03-15' })
    })

    it('recognises a preset from its dates', () => {
        expect(presetOf('2026-09-07', '2026-12-07', '2026-12-07')).toBe('3m')
        expect(presetOf('2025-12-07', '2026-12-07', '2026-12-07')).toBe('12m')
        expect(presetOf('2026-01-01', '2026-12-07', '2026-12-07')).toBe('custom')
        expect(presetOf('', '', '2026-12-07')).toBe('custom')
    })

    it('includes opening stock only when the period reaches the first row', () => {
        expect(rowsInPeriod(rows, '2026-01-01', '2026-12-31').map(r => r.kind)).toContain('opening')
        expect(rowsInPeriod(rows, '2026-11-01', '2026-12-31').map(r => r.kind)).not.toContain('opening')
        expect(rowsInPeriod(rows, '', '').length).toBe(rows.length)
    })

    it('gives the stock as the period began', () => {
        expect(stockAtStart(rows, '')).toBe(0)
        expect(stockAtStart(rows, '2026-01-01')).toBe(0)
        expect(stockAtStart(rows, '2026-11-01')).toBe(130)
        expect(stockAtStart(rows, '2026-11-29')).toBe(165.5)
        expect(stockAtStart(rows, '2027-01-01')).toBe(227.5)
    })

    it('start-of-period stock plus the period’s ins and outs is the last Stock after', () => {
        for (const from of ['', '2026-03-09', '2026-11-19', '2026-11-28', '2026-12-03']) {
            const shown = rowsInPeriod(rows, from, '')
            const moved = shown.reduce((sum, r) => sum + r.qty_in - r.qty_out, 0)
            expect(stockAtStart(rows, from) + moved).toBeCloseTo(shown.at(-1).stock_after, 6)
        }
    })
})

describe('prices', () => {
    it('tells suppliers apart by number, else by typed name ignoring capitals and spaces', () => {
        expect(supplierKey(byId('purchase:p1'))).toBe('sup:5')
        expect(supplierKey(byId('purchase:p2'))).toBe(supplierKey(byId('purchase:p3')))
    })

    it('leaves ₹0 lines and non-purchases out of the prices', () => {
        expect(isPriced(byId('purchase:p1'))).toBe(true)
        expect(isPriced(byId('purchase:p3'))).toBe(false)
        expect(isPriced(byId('move:m1'))).toBe(false)
        expect(isPriced(byId('used:u1'))).toBe(false)
    })

    it('keeps a supplier’s colour whatever the period', () => {
        const all = pricePoints(rows, '', '')
        const late = pricePoints(rows, '2026-11-01', '')
        expect(all.map(p => p.purchaseNumber)).toEqual([171, 249, 257])
        expect(late.map(p => p.purchaseNumber)).toEqual([249, 257])
        const colourOf = (pts, n) => pts.find(p => p.purchaseNumber === n).colour
        expect(colourOf(late, 249)).toBe(colourOf(all, 249))
        expect(colourOf(all, 171)).toBe(colourOf(all, 257))
        expect(colourOf(all, 171)).not.toBe(colourOf(all, 249))
        expect(priceLegend(all).map(l => l.label)).toEqual(['SUP-5 · Sri Balaji Motors', 'NA · lakshmi  Traders'])
    })

    it('groups suppliers past the eighth as Other suppliers', () => {
        const many = Array.from({ length: 10 }, (_, i) => ({
            id: `p${i}`, n: i + 1, kind: 'purchase', day: '2026-01-01', _day: '2026-01-01', qty_in: 1, qty_out: 0,
            unit_cost: 10 + i, purchase_number: i + 1, supplier_name: `S${i}`, supplier_number: i + 1,
        }))
        const colours = supplierColours(many)
        expect([...colours.values()].filter(c => c.colour === OTHER_SUPPLIER_COLOUR).length).toBe(2)
        const legend = priceLegend(pricePoints(many, '', ''))
        expect(legend.length).toBe(SUPPLIER_COLOURS.length + 1)
        expect(legend.at(-1)).toEqual({ label: OTHER_SUPPLIERS, colour: OTHER_SUPPLIER_COLOUR })
    })

    it('works out the tiles for a period', () => {
        const t = priceTiles(rows, '', '')
        expect(t.latest.price).toBe(312.7)
        expect(t.lowest).toMatchObject({ price: 279.2, purchaseNumber: 171, supplier: 'SUP-5 · Sri Balaji Motors', day: '2026-03-09' })
        expect(t.highest).toMatchObject({ price: 312.7, purchaseNumber: 257 })
        expect(t.change).toBeCloseTo(((312.7 - 279.2) / 279.2) * 100, 6)
        expect(t.bought).toBe(135)      // the ₹0 line's 5 included; the move's 20 not
        expect(t.purchases).toBe(4)
        expect(t.unpriced).toBe(1)
    })

    it('has nothing to compare with one purchase, and nothing at all with none', () => {
        const one = priceTiles(rows, '2026-12-01', '')
        expect(one.latest.price).toBe(312.7)
        expect(one.change).toBeNull()
        expect(one.purchases).toBe(1)
        const none = priceTiles(rows, '2026-04-01', '2026-08-01')
        expect(none).toMatchObject({ latest: null, lowest: null, highest: null, change: null, bought: 0, purchases: 0 })
    })

    it('names the earliest purchase when prices tie', () => {
        const tied = historyRows({ rows: [
            { id: 'a', n: 1, kind: 'purchase', day: '2026-01-01', qty_in: 1, qty_out: 0, unit_cost: 50, stock_after: 1, purchase_number: 1 },
            { id: 'b', n: 2, kind: 'purchase', day: '2026-02-01', qty_in: 1, qty_out: 0, unit_cost: 50, stock_after: 2, purchase_number: 2 },
        ] })
        const t = priceTiles(tied, '', '')
        expect(t.lowest.purchaseNumber).toBe(1)
        expect(t.highest.purchaseNumber).toBe(1)
        expect(t.change).toBe(0)
    })

    it('writes the change with its sign', () => {
        expect(fmtChange(9.94)).toBe('+9.9%')
        expect(fmtChange(-2)).toBe('−2.0%')
        expect(fmtChange(0)).toBe('0.0%')
        expect(fmtChange(null)).toBe('—')
    })

    it('places the dots inside the plot, by date and price', () => {
        const chart = priceChart(pricePoints(rows, '', ''), '2026-01-01', '2026-12-31')
        expect(chart.points.length).toBe(3)
        for (const p of chart.points) {
            expect(p.x).toBeGreaterThanOrEqual(0)
            expect(p.x).toBeLessThanOrEqual(100)
            expect(p.y).toBeGreaterThan(0)
            expect(p.y).toBeLessThan(100)
        }
        const [first, , last] = chart.points
        expect(first.x).toBeLessThan(last.x)
        expect(first.y).toBeGreaterThan(last.y)   // cheaper sits lower
        expect(chart.ticks.length).toBe(5)
        expect(chart.ticks[0]).toBeGreaterThan(chart.ticks[4])
        expect(chart.axis[0]).toBe('1 Jan 2026')
        expect(chart.axis[4]).toBe('31 Dec 2026')
    })

    it('draws one purchase, or a flat price, without dividing by zero', () => {
        const chart = priceChart(pricePoints(rows, '2026-12-01', ''), '2026-12-03', '2026-12-03')
        expect(chart.points.length).toBe(1)
        expect(Number.isFinite(chart.points[0].x)).toBe(true)
        expect(chart.points[0].y).toBeCloseTo(50, 6)
        expect(priceChart([], '', '')).toEqual({ points: [], ticks: [], axis: [] })
    })
})

describe('the list', () => {
    const state = patch => ({ search: '', sort: 'order', dir: 'desc', page: 1, pageSize: 20, filters: {}, from: '', to: '', ...patch })
    const options = { fields: HISTORY_FIELDS, dateField: r => r._day }

    it('opens newest first', () => {
        expect(applyLocalList(rows, state(), options).map(r => r.n)).toEqual([11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1])
    })

    it('filters by type, company and the period together', () => {
        const kept = applyLocalList(rows, state({ from: '2026-11-01', filters: { kind: { values: ['purchase'] }, company: { values: ['Pvt Ltd'] } } }), options)
        expect(kept.map(r => r.id)).toEqual(['purchase:p4'])
        expect(applyLocalList(rows, state({ filters: { company: { values: ['NVS Travels → Pvt Ltd'] } } }), options).map(r => r.id)).toEqual(['used:u1'])
    })

    it('knows when a filter or search leaves rows out, and that the period alone does not', () => {
        expect(isNarrowed(state({ from: '2026-11-01' }))).toBe(false)
        expect(isNarrowed(state({ search: ' ka51 ' }))).toBe(true)
        expect(isNarrowed(state({ filters: { kind: { values: ['used'] } } }))).toBe(true)
    })
})

describe('export', () => {
    it('gives every column, with Stock after', () => {
        const [row] = historyExportRows([byId('used:u1')], { unit: 'litre' })
        expect(row).toEqual({
            Date: '28 Nov 2026',
            Type: 'Used on job card',
            Reference: 'JC-3401',
            Detail: '2 of 6 transferred from NVS Travels · Engine · Oil change',
            'Vehicle / Supplier': 'KA02GH3456',
            Workshop: 'Bannerghatta',
            Company: 'NVS Travels → Pvt Ltd',
            In: '',
            Out: 6,
            'Cost per litre (incl. GST)': 295,
            'Stock after': 167.5,
        })
    })

    it('leaves Stock after blank while rows are filtered out, and a missing cost blank', () => {
        const [row] = historyExportRows([byId('used:u2')], { narrowed: true })
        expect(row['Stock after']).toBe('')
        expect(row['Cost per unit (incl. GST)']).toBe('')
        expect(historyExportRows([byId('opening:o1')])[0].Date).toBe(OPENING_DATE_LABEL)
    })
})

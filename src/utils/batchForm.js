/**
 * The multi-vehicle invoice page's working state (MAIN-235): its vehicles (one row each,
 * with site, Category, Severity and Odometer), its bill items (the invoice's lines, each
 * naming its vehicles and holding their quantities), and what is worked out from them —
 * each vehicle's quantity and Amount. Mirrors save_batch_service_invoice,
 * batch_bill_lines_problem and batch_vehicle_shares.
 */
import { savedToLines, filledLines, lineFinalPaise, linePaise, linesToSaved } from './invoiceLines'
import { paiseToInput, toPaise } from './settlement'
import {
    qtyThousandths, qtyText, quantityRule, registrationOrder, shareQuantities, typedAmountsProblem,
    unitCountedWhole, vehicleShares,
} from './batchShares'
import { WORK_TYPE_CATEGORY } from './batchRaise'
import { partLabel } from './codeLabels'

export const SEVERITIES = ['Minor', 'Major']

/** A new vehicle row. Its key is the id it is saved under, so bill items can name it first. */
export function newVehicleRow(fields) {
    return {
        key: globalThis.crypto.randomUUID(),
        id: null,
        vehicle_number: '',
        site: '',
        issue_category: '',
        severity: '',
        odometer: '',
        location_id: '',
        job_card_id: '',
        linked_job_card: null,
        ...fields,
    }
}

/**
 * The saved vehicle lines as rows, one per vehicle (MAIN-235). A vehicle saved on several
 * lines (one per type of work, before MAIN-235) becomes one row, its first; `alias` maps
 * every saved line id to its row's key. A row's Category is its own, else its raised work
 * item's, else its type of work's; an old row's Severity is Minor, as it was raised. A job
 * card linked by hand is dropped (only the card this invoice raised stays on a row).
 */
export function rowsFromSaved(batch) {
    const rows = []
    const alias = new Map()
    const byVehicle = new Map()
    for (const v of batch?.vehicles ?? []) {
        const kept = byVehicle.get(v.vehicle_number)
        if (kept) { alias.set(v.id, kept.key); continue }
        const raised = v.linked_job_card?.source_batch_service_id === batch.id
        const row = newVehicleRow({
            key: v.id,
            id: v.id,
            vehicle_number: v.vehicle_number,
            site: v.site ?? '',
            issue_category: v.issue_category ?? batch.raisedByLine?.[v.id]?.category ?? WORK_TYPE_CATEGORY[v.work_type] ?? '',
            severity: v.severity ?? 'Minor',
            odometer: v.odometer != null ? String(v.odometer) : '',
            location_id: v.location_id ?? '',
            job_card_id: raised ? v.job_card_id : '',
            linked_job_card: raised ? v.linked_job_card : null,
        })
        byVehicle.set(v.vehicle_number, row)
        alias.set(v.id, row.key)
        rows.push(row)
    }
    return { rows, alias }
}

/**
 * Saved bill lines as the page's bill items: each with its vehicles (saved line ids mapped
 * through `alias`, "All vehicles" spelled out), the quantities typed for them
 * (`qtyTyped`, key → text) and any vehicle amounts typed (`amountTyped`). A line opens by
 * its Line total as printed, after its own discount; the page has no box for that
 * discount (owner decision, MAIN-235).
 */
export function linesFromSaved(saved, alias, allKeys) {
    if (!Array.isArray(saved)) return []
    return savedToLines(saved).map((l, i) => {
        const s = saved[i]
        const named = s.all_vehicles === true ? [...allKeys] : (s.vehicles ?? []).map(k => alias.get(k) ?? k)
        const vehicles = [...new Set(named)]
        const typedKeys = new Set(Array.isArray(s.qty_typed) ? s.qty_typed : [])
        const qtyTyped = {}
        for (const k of typedKeys) if (s.vehicle_qty?.[k] != null) qtyTyped[alias.get(k) ?? k] = String(s.vehicle_qty[k])
        const amountTyped = {}
        for (const [k, a] of Object.entries(s.vehicle_amount ?? {})) amountTyped[alias.get(k) ?? k] = paiseToInput(toPaise(Number(a).toFixed(2)))
        return {
            ...l,
            vehicles,
            allVehicles: false,
            qtyTyped,
            amountTyped,
            // Opened by its printed total: that works back to the same Amount before GST and
            // the same GST, where working the GST out from the Amount again could move it a
            // paisa (₹508.47 typed as a ₹600.00 total has ₹91.53 GST, not ₹91.52).
            entered: 'total',
            total: paiseToInput(l.saved.total),
            amount: '',
            discount: '',
            discountPct: '',
            discountMode: 'amount',
            saved: undefined,
        }
    })
}

/** A new, empty bill item of a type. */
export function newBillItem(type, fields = {}) {
    const id = globalThis.crypto.randomUUID()
    return {
        id, key: id, type, partId: '', description: '', partCode: null, unit: null, issueId: '', hsn: '',
        vehicles: [], allVehicles: false, qtyTyped: {}, amountTyped: {},
        quantity: '', rate: '', amount: '', discount: '', discountPct: '', discountMode: 'amount',
        gstRate: '18', total: '', entered: 'amount',
        ...fields,
    }
}

/** A bill item's name for messages and the grid: "PRT-57 · Engine Oil" or what was typed. */
export function billItemName(line, parts = []) {
    if (line.type === 'part') {
        const part = parts.find(p => p.id === line.partId)
        return partLabel(part?.name ?? line.description, part?.part_code ?? line.partCode) || 'Part'
    }
    return String(line.description ?? '').trim() || (line.type === 'labour' ? 'Labour' : 'Other')
}

/**
 * Everything worked out from the vehicles and bill items: per item its quantity rule,
 * vehicles in registration order, each vehicle's quantity and the problems; per vehicle
 * its Amount (paise) once every line can be worked out. `applied` is applyAgreed(form).
 */
export function workOut({ rows, lines, applied, roundOff, parts = [], partUnits = [] }) {
    const order = registrationOrder(rows)
    const names = new Map(rows.map(r => [r.key, r.vehicle_number]))
    const finalByKey = new Map(filledLines(applied.lines).map(l => [l.key, lineFinalPaise(l)]))
    const items = filledLines(lines).map(line => {
        const part = line.type === 'part' ? parts.find(p => p.id === line.partId) : null
        const unit = part?.unit ?? line.unit
        const rule = quantityRule(line.type, unit, line.type === 'part' && unitCountedWhole(unit, partUnits))
        const name = billItemName(line, parts)
        const keys = order.filter(k => (line.vehicles ?? []).includes(k))
        const shared = shareQuantities({ total: line.quantity, keys, typed: line.qtyTyped ?? {}, rule, name, names })
        const printed = linePaise(line)
        const printedBefore = printed ? printed.before : null
        const amounts = Object.fromEntries(Object.entries(line.amountTyped ?? {})
            .filter(([k]) => keys.includes(k))
            .map(([k, v]) => [k, String(v).trim() === '' ? NaN : toPaise(v)]))
        const amountProblem = printedBefore == null ? null : typedAmountsProblem({ printed: printedBefore, amounts, keys, name })
        return { line, rule, name, keys, qty: shared.byKey, qtyProblem: shared.problem, amounts, amountProblem, printed, final: finalByKey.get(line.key) ?? null }
    })
    const onNoItem = rows.filter(r => !items.some(it => it.keys.includes(r.key)))
    const ready = applied.ok && !Number.isNaN(roundOff)
        && items.every(it => it.final && !it.qtyProblem && !it.amountProblem)
    const amounts = ready
        ? vehicleShares(items.map(it => ({
            total: it.final.total,
            printed: it.printed.before,
            vehicles: it.keys,
            qty: Object.fromEntries(it.keys.map(k => [k, it.qty.get(k)])),
            amounts: Object.fromEntries(Object.entries(it.amounts)),
        })), roundOff, order)
        : new Map()
    return { order, items, onNoItem, ready, amounts }
}

/**
 * The bill items as saved (invoice_lines), each with its vehicles, every vehicle's
 * quantity (`vehicle_qty` — what Part 2c will put on each vehicle's job card), which were
 * typed (`qty_typed`) and any typed vehicle amounts (`vehicle_amount`).
 */
export function linesForSave(appliedLines, work) {
    const saved = linesToSaved(appliedLines, { vehicles: true })
    const byKey = new Map(work.items.map(it => [it.line.key, it]))
    return filledLines(appliedLines).map((l, i) => {
        const it = byKey.get(l.key)
        const typedAmounts = Object.entries(l.amountTyped ?? {}).filter(([k, v]) => it.keys.includes(k) && String(v).trim() !== '')
        return {
            ...saved[i],
            vehicles: [...it.keys],
            vehicle_qty: Object.fromEntries(it.keys.map(k => [k, qtyText(it.qty.get(k))])),
            qty_typed: it.keys.filter(k => l.qtyTyped?.[k] != null),
            ...(typedAmounts.length ? { vehicle_amount: Object.fromEntries(typedAmounts.map(([k, v]) => [k, Number(v).toFixed(2)])) } : {}),
        }
    })
}

/** "Greasing labour 1 hrs · Grease (Red) 0.4 kg" — a vehicle's bill items and quantities on a saved invoice. */
export function vehicleWorkText(invoiceLines, rowId) {
    return (invoiceLines ?? [])
        .filter(l => l.all_vehicles === true || (l.vehicles ?? []).includes(rowId))
        .map(l => {
            const unit = l.type === 'labour' ? 'hrs' : l.type === 'other' ? 'nos' : (l.unit || 'pcs')
            const q = l.vehicle_qty?.[rowId]
            return q != null ? `${String(l.description ?? '').trim()} ${qtyText(qtyThousandths(String(q)))} ${unit}` : String(l.description ?? '').trim()
        })
        .join(' · ')
}

const savedPaise = v => toPaise(Number(v ?? 0).toFixed(2))

/**
 * What one vehicle was billed on a saved multi-vehicle invoice, item by item, for its
 * raised job card and the vehicle page (MAIN-235): [{ key, type, label, quantity, unit,
 * paise }], each item's paise this vehicle's share after the agreed discount (the same
 * rule as batch_vehicle_shares). `vehicles` are the invoice's vehicle lines ({ id,
 * vehicle_number, amount }) and `rowIds` the ones on this job card. The items add up to
 * their stored Amounts: a Round off on the bill is its own item, and a paisa of rounding
 * goes to the largest item when the bill has no Round off. Null for an invoice without bill lines.
 */
export function vehicleBillItems({ invoiceLines, roundOff = 0, vehicles, rowIds }) {
    if (!Array.isArray(invoiceLines) || invoiceLines.length === 0) return null
    const keys = registrationOrder((vehicles ?? []).map(v => ({ key: v.id, vehicle_number: v.vehicle_number })))
    const mine = new Set(rowIds)
    const items = []
    invoiceLines.forEach((s, i) => {
        const named = s.all_vehicles === true ? keys : keys.filter(k => (s.vehicles ?? []).includes(k))
        const here = named.filter(k => mine.has(k))
        if (here.length === 0) return
        // Before MAIN-235 a line was shared evenly: every vehicle counts as one.
        const hasQty = s.vehicle_qty && typeof s.vehicle_qty === 'object'
        const qty = Object.fromEntries(named.map(k => [k, hasQty ? (qtyThousandths(String(s.vehicle_qty[k] ?? '0')) ?? 0) : 1000]))
        const amounts = Object.fromEntries(Object.entries(s.vehicle_amount ?? {}).filter(([k]) => named.includes(k)).map(([k, a]) => [k, savedPaise(a)]))
        const shares = vehicleShares([{
            total: savedPaise(s.total),
            printed: savedPaise(s.before_gst) + savedPaise(s.agreed),
            vehicles: named,
            qty,
            amounts,
        }], 0, named)
        const paise = here.reduce((t, k) => t + (shares.get(k) ?? 0), 0)
        const q = hasQty ? here.reduce((t, k) => t + (qty[k] ?? 0), 0) : null
        items.push({
            key: s.id ?? `line-${i}`,
            type: s.type,
            label: s.type === 'part' ? partLabel(s.description, s.part_code) : String(s.description ?? '').trim(),
            quantity: q != null ? qtyText(q) : null,
            unit: s.type === 'labour' ? 'hrs' : s.type === 'other' ? 'nos' : (s.unit || 'pcs'),
            paise,
        })
    })
    if (items.length === 0) return []
    const stored = (vehicles ?? []).filter(v => mine.has(v.id)).reduce((t, v) => t + savedPaise(v.amount), 0)
    const left = stored - items.reduce((t, it) => t + it.paise, 0)
    if (left !== 0) {
        if (savedPaise(roundOff) !== 0) {
            items.push({ key: 'round-off', type: 'round_off', label: 'Round off', quantity: null, unit: null, paise: left })
        } else {
            const largest = items.reduce((a, b) => (b.paise > a.paise ? b : a))
            largest.paise += left
        }
    }
    return items
}

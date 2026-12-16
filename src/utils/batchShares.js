/**
 * A multi-vehicle invoice's bill items against its vehicles (MAIN-234, MAIN-235).
 *
 * Each bill item (a bill line) names the vehicles it is for (by key — a saved vehicle
 * line's id, or the key the form gave a new one) and holds each vehicle's quantity: hours
 * for Labour, the part's unit for a Part, a whole count (nos) for Other. "Set total" is the
 * line's Qty; a quantity typed for a vehicle stays, and what is left is shared evenly
 * between the others (shareQuantities).
 *
 * Each vehicle's Amount is worked out from the lines (vehicleShares, mirroring
 * batch_vehicle_shares() in the database to the paisa): a vehicle whose amount was typed
 * takes typed ÷ (the line's Amount before GST as printed) of the line's total after the
 * agreed discount; the others share the rest in the ratio of their quantities. The Round
 * off is shared evenly between all vehicles. Shares are added in 1/10,000 paisa (rounded
 * down), each vehicle's sum is rounded to the paisa once (half up), and the paise left
 * over go one each to the vehicles in registration order (taken off, when over). Integer
 * arithmetic only.
 */

const MICRO = 10000n
const QTY_PATTERN = /^\d{1,7}(\.\d{1,3})?$/

/** The vehicle keys a saved or form bill line names. `keys` are every vehicle's key, in order. */
export function namedKeys(line, keys) {
    if (line.all_vehicles === true || line.allVehicles === true) return [...keys]
    return [...(line.vehicles ?? [])]
}

/** A quantity as typed, in thousandths, or NaN. */
export function qtyThousandths(value) {
    const s = String(value ?? '').trim()
    if (!QTY_PATTERN.test(s)) return NaN
    const [whole, frac = ''] = s.split('.')
    return Number(whole) * 1000 + Number(frac.padEnd(3, '0'))
}

/** Thousandths as the quantity's text: 1500 → "1.5". */
export function qtyText(thousandths) {
    if (!Number.isFinite(thousandths)) return ''
    const whole = Math.trunc(thousandths / 1000)
    const frac = String(Math.abs(thousandths % 1000)).padStart(3, '0').replace(/0+$/, '')
    return frac ? `${whole}.${frac}` : String(whole)
}

/**
 * How a bill item's quantity is counted: its unit as shown, and the smallest step a
 * vehicle's quantity may take, in thousandths — a whole number for Other and for parts
 * counted in whole numbers, hundredths of an hour for Labour, thousandths otherwise.
 */
export function quantityRule(type, unit, countedWhole) {
    if (type === 'labour') return { unit: 'hrs', step: 10, whole: false }
    if (type === 'other') return { unit: 'nos', step: 1000, whole: true }
    const u = String(unit ?? '').trim() || 'pcs'
    return countedWhole ? { unit: u, step: 1000, whole: true } : { unit: u, step: 1, whole: false }
}

/**
 * Each vehicle's quantity of one bill item, in thousandths, and why it can't be saved.
 * `keys` are the vehicles on it in registration order; `typed` maps a key to the text
 * typed in its cell. Untyped vehicles share what is left evenly in whole steps, the
 * leftover steps one each to the first vehicles. `names` maps a key to its vehicle number
 * and `name` names the item, for the messages (the database's wording).
 */
export function shareQuantities({ total, keys, typed = {}, rule, name, names = new Map() }) {
    const byKey = new Map()
    const reg = k => names.get(k) ?? 'A vehicle'
    if (keys.length === 0) return { byKey, problem: `No vehicle is on ${name} yet. Add one in Quick create job cards, or remove it.` }
    const totalT = qtyThousandths(total)
    let problem = null
    let typedSum = 0
    const untyped = []
    for (const k of keys) {
        if (typed[k] == null) { untyped.push(k); continue }
        const t = qtyThousandths(typed[k])
        byKey.set(k, t)
        if (Number.isNaN(t) || t <= 0) problem ??= `Enter ${reg(k)}'s quantity of ${name}, or take it out of that bill item.`
        else if (rule.whole && t % 1000 !== 0) problem ??= `${name} is counted in ${rule.unit}, so ${reg(k)}'s quantity must be a whole number.`
        else if (t % rule.step !== 0) problem ??= `${reg(k)}'s hours of ${name} can have at most 2 decimals.`
        else typedSum += t
    }
    if (Number.isNaN(totalT) || totalT <= 0) {
        for (const k of untyped) byKey.set(k, NaN)
        return { byKey, problem: problem ?? `Set the total ${rule.unit} of ${name}.` }
    }
    const rest = totalT - typedSum
    if (untyped.length === 0) {
        if (!problem && rest !== 0) {
            problem = `The vehicles' quantities of ${name} add up to ${qtyText(typedSum)} ${rule.unit}, not ${qtyText(totalT)} ${rule.unit}.`
        }
        return { byKey, problem }
    }
    if (rest < 0) {
        for (const k of untyped) byKey.set(k, NaN)
        return { byKey, problem: problem ?? `Typed quantities of ${name} are more than its total of ${qtyText(totalT)} ${rule.unit}.` }
    }
    const units = Math.floor(rest / rule.step)
    const each = Math.floor(units / untyped.length)
    let left = units - each * untyped.length
    for (const k of untyped) {
        byKey.set(k, (each + (left > 0 ? 1 : 0)) * rule.step)
        if (left > 0) left -= 1
    }
    if (!problem && rest % rule.step !== 0) {
        problem = rule.whole
            ? `${name} is counted in ${rule.unit}, so its total must be a whole number.`
            : `The hours of ${name} can have at most 2 decimals.`
    }
    const zero = untyped.find(k => byKey.get(k) === 0)
    if (!problem && zero) problem = `Enter ${reg(zero)}'s quantity of ${name}, or take it out of that bill item.`
    return { byKey, problem }
}

/**
 * Why the typed vehicle amounts of one bill item can't be saved, or null. `printed` is the
 * line's Amount before GST as printed, `amounts` maps a key to its typed amount in paise.
 */
export function typedAmountsProblem({ printed, amounts, keys, name }) {
    const typedKeys = keys.filter(k => amounts[k] != null)
    if (typedKeys.length === 0) return null
    if (typedKeys.some(k => Number.isNaN(amounts[k]) || amounts[k] <= 0)) return `${name}: a typed vehicle amount is not an amount.`
    const sum = typedKeys.reduce((t, k) => t + amounts[k], 0)
    if (sum > printed) return `Typed vehicle amounts for ${name} are more than the line amount (${rupees(printed)}).`
    if (typedKeys.length === keys.length && sum !== printed) {
        return `The vehicles' amounts for ${name} add up to ${rupees(sum)}, not the line's ${rupees(printed)}.`
    }
    return null
}

const rupees = paise => `₹${(paise / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

// One vehicle's share of a line, in 1/10,000 paisa, as the database works it out.
function lineShareMicro(line, key, named) {
    const paise = BigInt(line.total)
    const printed = BigInt(line.printed)
    if (printed <= 0n) return (paise * MICRO) / BigInt(named.length)
    const amount = line.amounts?.[key]
    if (amount != null) return (paise * MICRO * BigInt(amount)) / printed
    const untyped = named.filter(k => line.amounts?.[k] == null)
    const qsum = untyped.reduce((t, k) => t + BigInt(line.qty[k] ?? 0), 0n)
    if (qsum <= 0n) return 0n
    const typedSum = named.reduce((t, k) => t + (line.amounts?.[k] != null ? BigInt(line.amounts[k]) : 0n), 0n)
    return (paise * MICRO * (printed - typedSum) * BigInt(line.qty[key] ?? 0)) / (printed * qsum)
}

// ⌊a ÷ b⌋ for BigInts (b > 0), also for a negative a.
const floorDiv = (a, b) => (a >= 0n ? a / b : -((-a + b - 1n) / b))

/**
 * Each vehicle's Amount in paise: a Map of key → paise, in `keys` order (registration
 * order). `lines` are [{ total, printed (paise), vehicles, allVehicles, qty: {key:
 * thousandths}, amounts: {key: paise typed} }]; `roundOff` is in paise.
 */
export function vehicleShares(lines, roundOff, keys) {
    const micro = new Map(keys.map(k => [k, 0n]))
    let total = 0n
    for (const line of lines) {
        const named = namedKeys(line, keys).filter(k => micro.has(k))
        if (named.length === 0) continue
        total += BigInt(line.total)
        for (const k of named) micro.set(k, micro.get(k) + lineShareMicro(line, k, named))
    }
    if (keys.length > 0) {
        total += BigInt(roundOff)
        const each = floorDiv(BigInt(roundOff) * MICRO, BigInt(keys.length))
        for (const k of keys) micro.set(k, micro.get(k) + each)
    }
    const amounts = keys.map(k => floorDiv(micro.get(k) + MICRO / 2n, MICRO))
    const diff = Number(total - amounts.reduce((a, b) => a + b, 0n))
    return new Map(keys.map((k, i) => [k, Number(amounts[i]) + (diff > 0 && i < diff ? 1 : diff < 0 && i < -diff ? -1 : 0)]))
}

/**
 * Each vehicle's part of one line, as a fraction of it, for the Bill items' rows per
 * vehicle — the same rule as vehicleShares, without the rounding.
 */
export function lineFractions(line, named) {
    const out = new Map()
    if (line.printed <= 0) {
        for (const k of named) out.set(k, 1 / named.length)
        return out
    }
    const typedSum = named.reduce((t, k) => t + (line.amounts?.[k] ?? 0), 0)
    const untyped = named.filter(k => line.amounts?.[k] == null)
    const qsum = untyped.reduce((t, k) => t + (line.qty[k] ?? 0), 0)
    for (const k of named) {
        if (line.amounts?.[k] != null) out.set(k, line.amounts[k] / line.printed)
        else out.set(k, qsum > 0 ? ((line.printed - typedSum) / line.printed) * ((line.qty[k] ?? 0) / qsum) : 0)
    }
    return out
}

/**
 * Whether a part's unit is counted in whole numbers (unit_counted_whole): matched to the
 * Part Units list ignoring capitals and spaces at the ends; a unit not in the list counts as
 * whole numbers (decision D3), and a blank one is pcs.
 */
export function unitCountedWhole(unit, partUnits) {
    const name = String(unit ?? 'pcs').trim().toLowerCase() || 'pcs'
    const matches = (partUnits ?? []).filter(u => String(u.name ?? '').trim().toLowerCase() === name)
    return matches.length === 0 ? true : matches.some(u => u.counted_whole)
}

/**
 * Vehicle keys in registration order — the order leftover paise go in, here and in the
 * database (by vehicle number, then key).
 */
export function registrationOrder(rows) {
    return [...rows]
        .sort((a, b) => (a.vehicle_number < b.vehicle_number ? -1 : a.vehicle_number > b.vehicle_number ? 1 : a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
        .map(r => r.key)
}

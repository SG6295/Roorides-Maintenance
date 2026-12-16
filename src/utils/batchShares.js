/**
 * A multi-vehicle invoice's bill lines against its vehicles (MAIN-234). Each bill line
 * names the vehicle rows it is for (by key — a saved row's id, or the key the form gave a
 * new one) or all of them; each vehicle's Amount is worked out from the lines.
 *
 * vehicleShares mirrors batch_vehicle_shares() in the database to the paisa: each line's
 * total after the discount is shared evenly between the vehicles it names, the Round off
 * evenly between all vehicles; shares are added in 1/10,000 paisa (floored), each vehicle's
 * sum is rounded to the paisa once (half up), and the paise left over go one each to the
 * vehicles in order (taken off, when over). Integer arithmetic only.
 */

const MICRO = 10000

// ⌊a ÷ b⌋ for integers, exact (b > 0).
function floorDiv(a, b) {
    let q = Math.floor(a / b)
    while (q * b > a) q -= 1
    while ((q + 1) * b <= a) q += 1
    return q
}

/** The row keys a saved or form bill line names. `keys` are every row's key, in order. */
export function namedKeys(line, keys) {
    if (line.all_vehicles === true || line.allVehicles === true) return [...keys]
    return [...(line.vehicles ?? [])]
}

/**
 * Each vehicle's Amount in paise: a Map of row key → paise, in row order. `lines` are
 * [{ total (paise), vehicles, allVehicles }]; `roundOff` is in paise. Lines naming a key
 * that is not a row are left out (the form shows them as needing vehicles).
 */
export function vehicleShares(lines, roundOff, keys) {
    const micro = new Map(keys.map(k => [k, 0]))
    let total = 0
    for (const line of lines) {
        const named = namedKeys(line, keys).filter(k => micro.has(k))
        if (named.length === 0) continue
        total += line.total
        const each = floorDiv(line.total * MICRO, named.length)
        for (const k of named) micro.set(k, micro.get(k) + each)
    }
    if (keys.length > 0) {
        total += roundOff
        const each = floorDiv(roundOff * MICRO, keys.length)
        for (const k of keys) micro.set(k, micro.get(k) + each)
    }
    const amounts = keys.map(k => floorDiv(micro.get(k) + MICRO / 2, MICRO))
    const diff = total - amounts.reduce((a, b) => a + b, 0)
    return new Map(keys.map((k, i) => [k, amounts[i] + (diff > 0 && i < diff ? 1 : diff < 0 && i < -diff ? -1 : 0)]))
}

/**
 * How a vehicle's Amount was worked out, for its mouse-over: "Greasing labour ⅕ of ₹1,326.37
 * (₹265.274) + … + Round off ⅐ of −₹0.70 = ₹364.65".
 */
export function shareExplanation(key, lines, roundOff, keys, amount, describe = l => l.description) {
    const rupees = (paise, digits = 2) => `${paise < 0 ? '−' : ''}₹${(Math.abs(paise) / 100).toLocaleString('en-IN', { minimumFractionDigits: digits, maximumFractionDigits: digits })}`
    const parts = []
    for (const line of lines) {
        const named = namedKeys(line, keys)
        if (!named.includes(key)) continue
        parts.push(named.length === 1
            ? `${describe(line)} ${rupees(line.total)}`
            : `${describe(line)} 1/${named.length} of ${rupees(line.total)} (${rupees(line.total / named.length, 3)})`)
    }
    if (roundOff && keys.length > 0) {
        parts.push(keys.length === 1 ? `Round off ${rupees(roundOff)}` : `Round off 1/${keys.length} of ${rupees(roundOff)}`)
    }
    return `${parts.join(' + ')} = ${rupees(amount)}, rounded to the paisa so the vehicles add up to the Approved Amount.`
}

/**
 * Why a Part line can't be shared between the vehicles it names, or null: a part counted
 * in whole numbers only shares evenly (MAIN-234, batch_bill_lines_problem). `countedWhole`
 * says whether the part's unit is counted in whole numbers; `label` names the part.
 */
export function wholeUnitProblem({ quantity, unit, label, countedWhole, vehicleCount }) {
    if (!countedWhole || vehicleCount <= 1) return null
    const q = Number(quantity)
    if (!Number.isFinite(q) || q <= 0) return null
    // Quantities carry three decimals: compare in thousandths.
    const thousandths = Math.round(q * 1000)
    if (thousandths % (vehicleCount * 1000) === 0) return null
    return `${label} is counted in ${unit || 'pcs'}, so ${q} can't be shared between ${vehicleCount} vehicles. Enter one line per vehicle, or pick vehicles it shares evenly between.`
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

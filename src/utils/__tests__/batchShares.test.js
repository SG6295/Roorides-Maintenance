import { describe, it, expect } from 'vitest'
import { namedKeys, shareExplanation, unitCountedWhole, vehicleShares, wholeUnitProblem } from '../batchShares'

const keys = ['g1', 'g2', 'g3', 'g4', 'g5', 'p1', 'p2']
const G = keys.slice(0, 5)
// The invoice previewed on staging (batch_vehicle_shares): five vehicles greased, two
// punctures and a tube, after a ₹169.00 agreed discount, Round off −₹0.70.
const lines = [
    { description: 'Greasing labour', total: 132637, vehicles: G },
    { description: 'Grease', total: 49738, vehicles: G },
    { description: 'Puncture labour', total: 26528, vehicles: ['p1', 'p2'] },
    { description: 'Tube', total: 41167, vehicles: ['p1'] },
]

describe('each vehicle\'s Amount', () => {
    it('matches the database to the paisa and adds up to the lines + Round off', () => {
        const shares = vehicleShares(lines, -70, keys)
        expect([...shares.values()]).toEqual([36465, 36465, 36465, 36465, 36465, 54421, 13254])
        expect([...shares.values()].reduce((a, b) => a + b, 0)).toBe(250000)
    })

    it('gives leftover paise to the vehicles in order', () => {
        // ₹1.00 over 3 vehicles: 33.33 + 33.33 + 33.34 rounds to 33, 33, 33 — one paisa left, to the first.
        expect([...vehicleShares([{ total: 100, allVehicles: true }], 0, ['a', 'b', 'c']).values()]).toEqual([34, 33, 33])
        // A negative Round off is taken off evenly too; a paisa over comes off the first.
        expect([...vehicleShares([{ total: 1000, allVehicles: true }], -1, ['a', 'b']).values()]).toEqual([499, 500])
    })

    it('shares "All vehicles" over every row', () => {
        expect(namedKeys({ allVehicles: true }, ['a', 'b'])).toEqual(['a', 'b'])
        expect(namedKeys({ all_vehicles: true }, ['a'])).toEqual(['a'])
        expect(namedKeys({ vehicles: ['b'] }, ['a', 'b'])).toEqual(['b'])
    })

    it('explains how an Amount was worked out', () => {
        expect(shareExplanation('p1', lines, -70, keys, 54421)).toBe(
            'Puncture labour 1/2 of ₹265.28 (₹132.640) + Tube ₹411.67 + Round off 1/7 of −₹0.70 = ₹544.21, rounded to the paisa so the vehicles add up to the Approved Amount.',
        )
    })
})

describe('parts counted in whole numbers', () => {
    const units = [{ name: 'pcs', counted_whole: true }, { name: 'kg', counted_whole: false }]
    it('reads the Part Units tick, ignoring capitals; a unit not in the list counts as whole', () => {
        expect(unitCountedWhole('pcs', units)).toBe(true)
        expect(unitCountedWhole('Pcs', units)).toBe(true)
        expect(unitCountedWhole('kg', units)).toBe(false)
        expect(unitCountedWhole("No's", units)).toBe(true)
        expect(unitCountedWhole(null, units)).toBe(true)
    })

    it('shares them only evenly', () => {
        const tube = { unit: 'pcs', label: 'PRT-57 · Tyre tube', countedWhole: true }
        expect(wholeUnitProblem({ ...tube, quantity: '2', vehicleCount: 3 })).toBe(
            "PRT-57 · Tyre tube is counted in pcs, so 2 can't be shared between 3 vehicles. Enter one line per vehicle, or pick vehicles it shares evenly between.",
        )
        expect(wholeUnitProblem({ ...tube, quantity: '4', vehicleCount: 2 })).toBeNull()
        expect(wholeUnitProblem({ ...tube, quantity: '2', vehicleCount: 1 })).toBeNull()
        expect(wholeUnitProblem({ unit: 'kg', label: 'Grease', countedWhole: false, quantity: '2.5', vehicleCount: 3 })).toBeNull()
    })
})

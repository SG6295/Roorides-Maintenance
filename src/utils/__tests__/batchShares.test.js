import { describe, it, expect } from 'vitest'
import {
    lineFractions, namedKeys, qtyText, qtyThousandths, quantityRule, registrationOrder, shareQuantities,
    typedAmountsProblem, unitCountedWhole, vehicleShares,
} from '../batchShares'

const keys = ['g1', 'g2', 'g3', 'g4', 'g5', 'p1', 'p2']
const G = keys.slice(0, 5)
const each = (ks, q) => Object.fromEntries(ks.map(k => [k, q]))
// MVI-14 as saved on staging by batch_vehicle_shares (MAIN-235 preview): five vehicles
// greased (1 hr and 0.5 kg each), two punctures (1 hr each) and a tube, after a ₹169.00
// agreed discount, Round off −₹0.70.
const lines = [
    { total: 132637, printed: 120000, vehicles: G, qty: each(G, 1000) },
    { total: 49738, printed: 45000, vehicles: G, qty: each(G, 500) },
    { total: 26528, printed: 24000, vehicles: ['p1', 'p2'], qty: each(['p1', 'p2'], 1000) },
    { total: 41167, printed: 34336, vehicles: ['p1'], qty: { p1: 1000 } },
]

describe('each vehicle\'s Amount (batch_vehicle_shares)', () => {
    it('matches the database to the paisa and adds up to the lines + Round off', () => {
        const shares = vehicleShares(lines, -70, keys)
        expect([...shares.values()]).toEqual([36465, 36465, 36465, 36465, 36465, 54421, 13254])
        expect([...shares.values()].reduce((a, b) => a + b, 0)).toBe(250000)
    })

    it('splits a line in the ratio of the vehicles\' quantities', () => {
        // Grease ₹450.00 + 18% = ₹531.00, 0.9 kg and 0.4 kg — the database gave 367.62 and 163.38.
        const grease = { total: 53100, printed: 45000, vehicles: ['a', 'b'], qty: { a: 900, b: 400 } }
        expect([...vehicleShares([grease], 0, ['a', 'b']).values()]).toEqual([36762, 16338])
    })

    it('gives a typed amount its part of the line, and the rest to the others by quantity', () => {
        // ₹400.00 typed of ₹450.00 → 400/450 of ₹531.00 = ₹472.00; the database agreed.
        const grease = { total: 53100, printed: 45000, vehicles: ['a', 'b'], qty: { a: 900, b: 400 }, amounts: { a: 40000 } }
        expect([...vehicleShares([grease], 0, ['a', 'b']).values()]).toEqual([47200, 5900])
    })

    it('gives leftover paise to the vehicles in order', () => {
        const third = { total: 100, printed: 100, allVehicles: true, qty: each(['a', 'b', 'c'], 1000) }
        expect([...vehicleShares([third], 0, ['a', 'b', 'c']).values()]).toEqual([34, 33, 33])
        const half = { total: 1000, printed: 1000, allVehicles: true, qty: each(['a', 'b'], 1000) }
        expect([...vehicleShares([half], -1, ['a', 'b']).values()]).toEqual([499, 500])
    })

    it('reads "All vehicles" as every vehicle', () => {
        expect(namedKeys({ allVehicles: true }, ['a', 'b'])).toEqual(['a', 'b'])
        expect(namedKeys({ vehicles: ['b'] }, ['a', 'b'])).toEqual(['b'])
    })

    it('gives the same fractions the Bill items rows show', () => {
        const f = lineFractions({ printed: 45000, qty: { a: 900, b: 400 }, amounts: {} }, ['a', 'b'])
        expect(f.get('a')).toBeCloseTo(9 / 13)
        expect(f.get('b')).toBeCloseTo(4 / 13)
        const t = lineFractions({ printed: 45000, qty: { a: 900, b: 400 }, amounts: { a: 40000 } }, ['a', 'b'])
        expect(t.get('a')).toBeCloseTo(40000 / 45000)
        expect(t.get('b')).toBeCloseTo(5000 / 45000)
    })
})

describe('quantities in the grid', () => {
    const names = new Map([['a', 'KA51AB4328'], ['b', 'KA51AB4330'], ['c', 'KA51AB4344']])
    const hrs = quantityRule('labour')
    const pcs = quantityRule('part', 'pcs', true)
    const kg = quantityRule('part', 'kg', false)

    it('knows each item\'s unit and step', () => {
        expect(hrs).toEqual({ unit: 'hrs', step: 10, whole: false })
        expect(quantityRule('other')).toEqual({ unit: 'nos', step: 1000, whole: true })
        expect(pcs).toEqual({ unit: 'pcs', step: 1000, whole: true })
        expect(kg).toEqual({ unit: 'kg', step: 1, whole: false })
    })

    it('shares Set total evenly, the leftover steps to the first vehicles', () => {
        const r = shareQuantities({ total: '5', keys: ['a', 'b'], rule: pcs, name: 'Tube', names })
        expect([...r.byKey.values()]).toEqual([3000, 2000])
        expect(r.problem).toBeNull()
        const h = shareQuantities({ total: '1', keys: ['a', 'b', 'c'], rule: hrs, name: 'Greasing labour', names })
        expect([...h.byKey.values()]).toEqual([340, 330, 330])
    })

    it('keeps a typed cell and shares the rest between the others', () => {
        const r = shareQuantities({ total: '2.5', keys: ['a', 'b', 'c'], typed: { a: '0.9' }, rule: kg, name: 'Grease', names })
        expect([...r.byKey.values()]).toEqual([900, 800, 800])
    })

    it('lets a part counted in whole numbers be split any whole way', () => {
        const r = shareQuantities({ total: '5', keys: ['a', 'b', 'c'], typed: { a: '3' }, rule: pcs, name: 'Tube', names })
        expect([...r.byKey.values()]).toEqual([3000, 1000, 1000])
        expect(r.problem).toBeNull()
    })

    it('says what is wrong, in the database\'s words', () => {
        expect(shareQuantities({ total: '2', keys: ['a', 'b'], typed: { a: '1.5' }, rule: pcs, name: 'PRT-22 · 7.50 tube', names }).problem)
            .toBe('PRT-22 · 7.50 tube is counted in pcs, so KA51AB4328\'s quantity must be a whole number.')
        expect(shareQuantities({ total: '2.5', keys: ['a', 'b'], typed: { a: '1', b: '1.4' }, rule: kg, name: 'Grease (Red)', names }).problem)
            .toBe('The vehicles\' quantities of Grease (Red) add up to 2.4 kg, not 2.5 kg.')
        expect(shareQuantities({ total: '1', keys: ['a', 'b'], typed: { a: '1' }, rule: hrs, name: 'Greasing labour', names }).problem)
            .toBe('Enter KA51AB4330\'s quantity of Greasing labour, or take it out of that bill item.')
        expect(shareQuantities({ total: '2', keys: [], rule: hrs, name: 'Greasing labour', names }).problem)
            .toBe('No vehicle is on Greasing labour yet. Add one in Quick create job cards, or remove it.')
        expect(shareQuantities({ total: '1', keys: ['a'], typed: { a: '0.125' }, rule: hrs, name: 'Greasing labour', names }).problem)
            .toBe('KA51AB4328\'s hours of Greasing labour can have at most 2 decimals.')
    })
})

describe('typed vehicle amounts', () => {
    it('may not come to more than the line, and must add up when every vehicle is typed', () => {
        expect(typedAmountsProblem({ printed: 120000, amounts: { a: 60000 }, keys: ['a', 'b'], name: 'Greasing labour' })).toBeNull()
        expect(typedAmountsProblem({ printed: 120000, amounts: { a: 130000 }, keys: ['a', 'b'], name: 'Greasing labour' }))
            .toBe('Typed vehicle amounts for Greasing labour are more than the line amount (₹1,200.00).')
        expect(typedAmountsProblem({ printed: 120000, amounts: { a: 60000, b: 50000 }, keys: ['a', 'b'], name: 'Greasing labour' }))
            .toBe('The vehicles\' amounts for Greasing labour add up to ₹1,100.00, not the line\'s ₹1,200.00.')
    })
})

describe('helpers', () => {
    it('reads and writes quantities in thousandths', () => {
        expect(qtyThousandths('2.5')).toBe(2500)
        expect(qtyThousandths('0.125')).toBe(125)
        expect(qtyThousandths('1.2345')).toBeNaN()
        expect(qtyText(2500)).toBe('2.5')
        expect(qtyText(3000)).toBe('3')
        expect(qtyText(125)).toBe('0.125')
    })

    it('orders vehicles by registration, as the database does', () => {
        expect(registrationOrder([{ key: 'x', vehicle_number: 'KA51AB4349' }, { key: 'y', vehicle_number: 'KA51AB4328' }])).toEqual(['y', 'x'])
    })

    it('reads the Part Units tick, ignoring capitals; a unit not in the list counts as whole', () => {
        const units = [{ name: 'kg', counted_whole: false }, { name: 'pcs', counted_whole: true }]
        expect(unitCountedWhole('KG ', units)).toBe(false)
        expect(unitCountedWhole('pcs', units)).toBe(true)
        expect(unitCountedWhole('box', units)).toBe(true)
        expect(unitCountedWhole(null, units)).toBe(true)
    })
})

import { describe, it, expect } from 'vitest'
import {
    normalizePan, panLetter, panProblem, tdsRateFor, tdsPaise, labourPaise, tdsOnLabour,
    advanceTdsProblem, tdsCell, tdsCellTitle, supplierDefaultHint, rateChanges, rateProblem,
    describeRateChange, rupeesShort, rupeesFull, PAN_FORMAT_MESSAGE, NO_PAN,
} from '../tds'

// MAIN-222 — TDS on labour. These mirror the database's rules and words.
const rates = [
    { letter: 'P', rate: 1 }, { letter: 'H', rate: 1 }, { letter: 'C', rate: 2 },
    { letter: NO_PAN, rate: 20 },
]

const line = (type, rate, quantity = '1', discount = '') =>
    ({ type, partId: type === 'part' ? 'p1' : '', description: 'x', quantity, rate, discount, gstRate: '18', total: '', entered: 'rate' })

describe('PAN', () => {
    it('normalises capitals and spaces', () => {
        expect(normalizePan(' abcpr 1234k ')).toBe('ABCPR1234K')
        expect(panLetter('abcpr1234k')).toBe('P')
        expect(panLetter('')).toBeNull()
    })
    it('checks the format, then the 4th letter', () => {
        expect(panProblem('', rates)).toBeNull()
        expect(panProblem('ABCPR1234', rates)).toBe(PAN_FORMAT_MESSAGE)
        expect(panProblem('ABCZR1234K', rates)).toBe('Its 4th letter, Z, has no rate in Settings → TDS Rates. Add it there first.')
        expect(panProblem('abcpr1234k', rates)).toBeNull()
    })
})

describe('rate and TDS', () => {
    it('takes the rate from the 4th letter, else the No PAN rate', () => {
        expect(tdsRateFor('ABCPR1234K', rates)).toEqual({ letter: 'P', rate: 1 })
        expect(tdsRateFor('AAACS5678L', rates)).toEqual({ letter: 'C', rate: 2 })
        expect(tdsRateFor(null, rates)).toEqual({ letter: null, rate: 20 })
    })
    it('rounds to the nearest rupee', () => {
        expect(tdsPaise(100000, 1)).toBe(1000)      // 1% of ₹1,000 = ₹10
        expect(tdsPaise(105000, 1)).toBe(1100)      // ₹10.50 → ₹11
        expect(tdsPaise(104900, 1)).toBe(1000)      // ₹10.49 → ₹10
        expect(tdsPaise(250000, 2)).toBe(5000)
        expect(tdsPaise(150, 20)).toBe(0)           // ₹0.30 → ₹0
    })
    it('counts only Labour lines, after their own discount, before GST', () => {
        const lines = [line('part', '100'), line('labour', '600', '2', '200'), line('other', '50'), line('labour', '')]
        expect(labourPaise(lines)).toBe(100000)     // 2 × 600 − 200
        expect(tdsOnLabour({ lines, pan: 'ABCPR1234K', rates })).toEqual({ labour: 100000, letter: 'P', rate: 1, tds: 1000 })
        expect(tdsOnLabour({ lines, pan: '', rates }).tds).toBe(20000)
    })
})

describe('the exec\'s Advance check', () => {
    const tds = { labour: 100000, letter: 'P', rate: 1, tds: 1000 }
    it('allows up to Approved − TDS', () => {
        expect(advanceTdsProblem({ approved: '1298', advance: '1288', tds })).toBeNull()
    })
    it('says the most it can be, word for word as the database', () => {
        expect(advanceTdsProblem({ approved: '1298', advance: '1298', tds })).toBe(
            'Advance can be at most ₹1,288.00: ₹10.00 TDS on the labour (1% of ₹1,000, PAN letter P) must be kept back from the supplier.')
        expect(advanceTdsProblem({ approved: '1298', advance: '1298', tds: { labour: 100000, letter: null, rate: 20, tds: 20000 } })).toBe(
            'Advance can be at most ₹1,098.00: ₹200.00 TDS on the labour (20% of ₹1,000, no PAN recorded) must be kept back from the supplier.')
    })
    it('says nothing without labour', () => {
        expect(advanceTdsProblem({ approved: '100', advance: '100', tds: { labour: 0, letter: 'P', rate: 1, tds: 0 } })).toBeNull()
    })
})

describe('the Invoices TDS cell', () => {
    it('explains each kind of invoice', () => {
        expect(tdsCell({ basis: 'purchase' })).toEqual({ amount: '—', note: 'Purchase: parts only' })
        expect(tdsCell({ basis: 'mvi' })).toEqual({ amount: '—', note: 'Bill lines not recorded' })
        expect(tdsCell({ basis: 'mvi' }, { hasLines: true })).toEqual({ amount: '—', note: 'Not yet worked out for multi-vehicle invoices' })
        expect(tdsCell({ basis: 'no_lines' })).toEqual({ amount: null, note: 'Labour not recorded' })
        expect(tdsCell({ basis: 'lines', labour: 0, applicable: true, tds: 0, rate: 1 })).toEqual({ amount: '₹0.00', note: 'No labour on this bill' })
        expect(tdsCell({ basis: 'lines', labour: 1000, applicable: false, tds: 0, rate: 1 })).toEqual({ amount: '₹0.00', note: 'TDS not applicable' })
        expect(tdsCell({ basis: 'lines', labour: 1000, applicable: true, tds: 10, rate: 1, letter: 'P' })).toEqual({ amount: '₹10.00', note: '1% of ₹1,000 labour' })
    })
    it('says on mouse-over how it was reached and whether it is fixed', () => {
        expect(tdsCellTitle({ basis: 'lines', labour: 2500, applicable: true, tds: 50, rate: 2, letter: 'C', frozen: true }))
            .toBe('2% (PAN letter C) of ₹2,500 labour before GST, rounded to the rupee. Fixed when finance accepted the invoice.')
    })
    it('shows the supplier default only when it differs', () => {
        expect(supplierDefaultHint({ basis: 'lines', applicable: true, supplier_default: false })).toBe('Supplier default: No')
        expect(supplierDefaultHint({ basis: 'lines', applicable: true, supplier_default: true })).toBe('')
        expect(supplierDefaultHint({ basis: 'purchase' })).toBe('')
    })
})

describe('Settings → TDS Rates', () => {
    it('lists every change for the confirmation', () => {
        const saved = [{ letter: 'P', rate: 1 }, { letter: 'H', rate: 1 }, { letter: NO_PAN, rate: 20 }]
        const edited = [{ letter: 'P', rate: 2 }, { letter: 'Z', rate: 2 }, { letter: NO_PAN, rate: 20 }]
        expect(rateChanges(saved, edited).map(c => c.text)).toEqual([
            'H (Hindu undivided family): removed (was 1%)', 'P (Individual): 1% → 2%', 'Z: added at 2%'])
    })
    it('checks a typed rate', () => {
        expect(rateProblem('2')).toBeNull()
        expect(rateProblem('1.25')).toBeNull()
        expect(rateProblem('101')).not.toBeNull()
        expect(rateProblem('1.255')).not.toBeNull()
        expect(rateProblem('')).not.toBeNull()
    })
    it('words the change history', () => {
        expect(describeRateChange([{ letter: 'P', old_rate: 1, new_rate: 2 }, { letter: 'H', old_rate: 1, new_rate: null }]))
            .toBe('P 1% → 2% · H removed')
        expect(describeRateChange([{ letter: 'H', old_rate: null, new_rate: 1 }])).toBe('H added at 1%')
        expect(describeRateChange([
            { letter: 'P', old_rate: null, new_rate: 1 }, { letter: 'H', old_rate: null, new_rate: 1 },
            { letter: 'C', old_rate: null, new_rate: 2 }, { letter: NO_PAN, old_rate: null, new_rate: 20 },
        ], { first: true })).toBe('Starting rates: P, H 1% · C 2% · No PAN 20%')
    })
})

describe('money', () => {
    it('writes rupees as the database does', () => {
        expect(rupeesShort(100000)).toBe('₹1,000')
        expect(rupeesShort(100050)).toBe('₹1,000.50')
        expect(rupeesFull(127594000)).toBe('₹12,75,940.00')
    })
})

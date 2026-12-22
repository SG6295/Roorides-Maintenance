import { describe, it, expect } from 'vitest'
import {
    initialCost,
    costError,
    costMissing,
    costValue,
    costSourceText,
    missingCostHint,
    valueBasis,
    isFoundLine,
    NO_PRICE_TEXT,
    COST_NOT_POSITIVE,
    COST_DECIMALS,
} from '../auditFoundCost'

const purchase = { unit_cost: 755.05, source: 'purchase', purchase_number: 174, invoice_date: '2026-08-30' }
const opening = { unit_cost: 3651.76, source: 'opening' }

describe('initialCost', () => {
    it('prefers the saved cost', () => {
        expect(initialCost({ found_unit_cost: '1200.00', last_price: purchase })).toBe('1200')
    })
    it('falls back to the last price', () => {
        expect(initialCost({ found_unit_cost: null, last_price: purchase })).toBe('755.05')
    })
    it('is empty when the part has no price', () => {
        expect(initialCost({ found_unit_cost: null, last_price: null })).toBe('')
    })
})

describe('costError', () => {
    it('accepts rupees with up to 2 decimals', () => {
        for (const v of ['1', '755.05', '0.5', '.5', '12.', ' 40 ']) expect(costError(v)).toBeNull()
    })
    it('says nothing for an empty box', () => {
        expect(costError('')).toBeNull()
        expect(costError(null)).toBeNull()
    })
    it('refuses zero, negatives and text', () => {
        for (const v of ['0', '0.00', '-5', 'abc', '1,200', '1e3']) expect(costError(v)).toBe(COST_NOT_POSITIVE)
    })
    it('refuses more than 2 decimals', () => {
        expect(costError('1.234')).toBe(COST_DECIMALS)
    })
})

describe('costMissing / costValue', () => {
    it('counts empty and wrong boxes as missing', () => {
        expect(costMissing('')).toBe(true)
        expect(costMissing('0')).toBe(true)
        expect(costMissing('12.5')).toBe(false)
        expect(costValue('12.5')).toBe(12.5)
        expect(costValue('0')).toBeNull()
    })
})

describe('costSourceText', () => {
    it('names the purchase', () => {
        expect(costSourceText({ last_price: purchase }, '755.05'))
            .toBe("Last purchase PI-174, 30 Aug 2026. Change it if it's wrong.")
    })
    it('names the opening price', () => {
        expect(costSourceText({ last_price: opening }, '3651.76'))
            .toBe("Opening price — no purchase recorded. Change it if it's wrong.")
    })
    it('says the figure was typed once it differs', () => {
        expect(costSourceText({ last_price: purchase }, '800')).toBe('Entered by you · last price ₹755.05')
        expect(costSourceText({ last_price: purchase }, '')).toBe('Entered by you · last price ₹755.05')
    })
    it('treats 755.050 as the same price', () => {
        expect(costSourceText({ last_price: purchase }, '755.050')).toContain('Entered by you')
        expect(costSourceText({ last_price: purchase }, '755.0')).toContain('Entered by you')
        expect(costSourceText({ last_price: { ...purchase, unit_cost: 755 } }, '755.0')).toContain('Last purchase')
    })
    it('asks for a price when the part has none', () => {
        expect(costSourceText({ last_price: null }, '')).toBe(NO_PRICE_TEXT)
        expect(costSourceText({ last_price: null }, '1200')).toBe('Entered by you · no price recorded for this part yet.')
    })
})

describe('missingCostHint', () => {
    it('counts parts', () => {
        expect(missingCostHint(1)).toBe('Enter a cost per unit for 1 found part before completing.')
        expect(missingCostHint(2)).toBe('Enter a cost per unit for 2 found parts before completing.')
    })
})

describe('valueBasis / isFoundLine', () => {
    it('says how a completed line was valued', () => {
        expect(valueBasis({ variance: 4, variance_value: 4800 })).toBe('Cost entered, incl. GST')
        expect(valueBasis({ variance: -2, variance_value: -300 })).toBe('Latest purchase, before GST')
        expect(valueBasis({ variance: -2, variance_value: null })).toBe('')
        expect(isFoundLine({ variance: 0 })).toBe(false)
    })
})

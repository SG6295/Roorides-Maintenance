import { describe, it, expect } from 'vitest'
import {
    formatPartCode, parsePartCode, partLabel, partRowLabel,
    supplierCode, supplierLabel, isLegacySupplier, codeSearchText, LEGACY_SUPPLIER_HINT,
} from '../codeLabels'

describe('part codes (MAIN-196)', () => {
    it('formats PRT-n, and nothing without a code', () => {
        expect(formatPartCode(57)).toBe('PRT-57')
        expect(formatPartCode(null)).toBeNull()
        expect(formatPartCode(undefined)).toBeNull()
    })

    it('parses PRT-n in any case, or a bare number', () => {
        expect(parsePartCode('PRT-57')).toBe(57)
        expect(parsePartCode(' prt-57 ')).toBe(57)
        expect(parsePartCode('57')).toBe(57)
        expect(parsePartCode('SUP-57')).toBeNull()
        expect(parsePartCode('Engine Oil')).toBeNull()
        expect(parsePartCode('')).toBeNull()
    })

    it('labels a part as code · name', () => {
        expect(partLabel('Engine Oil', 57)).toBe('PRT-57 · Engine Oil')
        expect(partLabel('Engine Oil', null)).toBe('Engine Oil')
        expect(partRowLabel({ name: 'Engine Oil', part_code: 3 })).toBe('PRT-3 · Engine Oil')
        expect(partRowLabel(null)).toBe('')
    })
})

describe('supplier codes (MAIN-196)', () => {
    it('labels a listed supplier SUP-n', () => {
        expect(supplierCode(5)).toBe('SUP-5')
        expect(supplierLabel('Sri Balaji Motors', 5)).toBe('SUP-5 · Sri Balaji Motors')
        expect(isLegacySupplier('Sri Balaji Motors', 5)).toBe(false)
    })

    it('labels a typed-only supplier NA', () => {
        expect(supplierCode(null)).toBe('NA')
        expect(supplierLabel('Local shop', null)).toBe('NA · Local shop')
        expect(isLegacySupplier('Local shop', null)).toBe(true)
        expect(LEGACY_SUPPLIER_HINT).toBe('Legacy records added without supplier')
    })

    it('has no label when there is no supplier at all', () => {
        expect(supplierLabel(null, null)).toBeNull()
        expect(supplierLabel('  ', undefined)).toBeNull()
        expect(isLegacySupplier('', null)).toBe(false)
    })

    it('gives search text for a code', () => {
        expect(codeSearchText(57, 'PRT-')).toBe('prt-57')
        expect(codeSearchText(null, 'SUP-')).toBe('')
    })
})

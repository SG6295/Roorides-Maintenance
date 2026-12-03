import { describe, it, expect } from 'vitest'
import {
    refurbishedName, refurbishmentLinesError, toRefurbishmentLine, approvedAmountError, refurbishmentSource,
    isScrapTransfer, transferLimitPaise, transferValueError, scrapTransfers, emptyScrapNotice, scrapTransferNote,
} from '../refurbishment'
import { companyLabel } from '../../constants/vehicleCompanies'

const scrapById = {
    s1: { quantity_snapshot: 4, unit_snapshot: 'pcs', part_name_snapshot: 'Alternator', part_code: 12 },
}

const fromScrap = over => ({
    notFound: false, scrap_id: 's1', original_part_id: '', quantity: '2', unit_price: '100', gst_rate: '18', comment: '', ...over,
})

const notInList = over => ({
    notFound: true, scrap_id: '', original_part_id: 'p1', quantity: '1', unit_price: '50', gst_rate: '0', comment: 'in the scrap room', ...over,
})

describe('refurbishedName', () => {
    it('adds the suffix once', () => {
        expect(refurbishedName('Alternator')).toBe('Alternator (Refurbished)')
        expect(refurbishedName('Alternator (Refurbished)')).toBe('Alternator (Refurbished)')
    })
})

describe('refurbishmentLinesError', () => {
    it('accepts part of a scrap row, all of it, and a part not in the list', () => {
        expect(refurbishmentLinesError([fromScrap(), notInList()], scrapById)).toBeNull()
        expect(refurbishmentLinesError([fromScrap({ quantity: '4' })], scrapById)).toBeNull()
    })

    it('refuses more than is in scrap', () => {
        expect(refurbishmentLinesError([fromScrap({ quantity: '5' })], scrapById)).toMatch(/Only 4 pcs of "PRT-12 · Alternator"/)
    })

    it('needs a typed quantity above zero', () => {
        expect(refurbishmentLinesError([fromScrap({ quantity: '' })], scrapById)).toMatch(/quantity/)
        expect(refurbishmentLinesError([fromScrap({ quantity: '0' })], scrapById)).toMatch(/quantity/)
    })

    it('refuses three decimal places', () => {
        expect(refurbishmentLinesError([fromScrap({ quantity: '1.005' })], scrapById)).toMatch(/two decimal/)
    })

    it('needs a comment and an original part when not in the list', () => {
        expect(refurbishmentLinesError([notInList({ comment: '  ' })], scrapById)).toMatch(/comment/)
        expect(refurbishmentLinesError([notInList({ original_part_id: '' })], scrapById)).toMatch(/original part/)
    })

    it('needs a scrap item otherwise', () => {
        expect(refurbishmentLinesError([fromScrap({ scrap_id: '' })], scrapById)).toMatch(/scrap item/)
    })

    it('notices a scrap item that has gone', () => {
        expect(refurbishmentLinesError([fromScrap({ scrap_id: 'gone' })], scrapById)).toMatch(/no longer in storage/)
    })

    it('accepts a zero price but not a blank one', () => {
        expect(refurbishmentLinesError([fromScrap({ unit_price: '0' })], scrapById)).toBeNull()
        expect(refurbishmentLinesError([fromScrap({ unit_price: '' })], scrapById)).toMatch(/unit price/)
    })
})

describe('toRefurbishmentLine', () => {
    it('sends the scrap item for a picked line', () => {
        expect(toRefurbishmentLine(fromScrap())).toEqual({
            scrap_inventory_id: 's1', quantity: 2, unit_price: 100, gst_rate: 18,
        })
    })

    it('sends the part and comment for a line not in the list', () => {
        expect(toRefurbishmentLine(notInList())).toEqual({
            original_part_id: 'p1', comment: 'in the scrap room', quantity: 1, unit_price: 50, gst_rate: 0,
        })
    })
})

describe('approvedAmountError', () => {
    // 2 × 100 + 18% = 236.00, and 1 × 50 = 50.00
    const lines = [fromScrap(), notInList()]

    it('accepts an approved amount equal to the parts total, to the paisa', () => {
        expect(approvedAmountError(lines, '286')).toBeNull()
        expect(approvedAmountError(lines, '286.00')).toBeNull()
    })

    it('names both figures when they differ', () => {
        expect(approvedAmountError(lines, '286.01')).toBe('The parts add up to ₹286.00; the approved amount is ₹286.01.')
    })

    it('leaves a blank or malformed amount to the invoice form', () => {
        expect(approvedAmountError(lines, '')).toBeNull()
        expect(approvedAmountError(lines, '12.345')).toBeNull()
    })
})

describe('refurbishmentSource', () => {
    it('names the job card a scrap row came from', () => {
        expect(refurbishmentSource({ scrap_inventory_id: 's1', scrap: { job_card: { job_card_number: 3101 } } }))
            .toEqual({ kind: 'job_card', label: 'Job card #3101', jobCardNumber: 3101 })
    })

    it('names the stock audit a scrap row came from', () => {
        const scrap = { job_card: null, audit_line: { audit_item: { audit: { audit_number: 7 } } } }
        expect(refurbishmentSource({ scrap_inventory_id: 's1', scrap }))
            .toEqual({ kind: 'audit', label: 'Stock audit AUD-7' })
    })

    it('says when the part was never in the scrap list', () => {
        expect(refurbishmentSource({ scrap_inventory_id: null, comment: 'found in the yard' }).kind).toBe('not_in_scrap')
        expect(refurbishmentSource(undefined).kind).toBe('not_in_scrap')
    })

    it('falls back when the scrap row cannot be read', () => {
        expect(refurbishmentSource({ scrap_inventory_id: 's1', scrap: null }).kind).toBe('unknown')
    })
})

// MAIN-187 — the other company's scrap, used through a transfer at a value below its
// purchase value. Battery Cable on staging: latest cost 270.0135 incl. GST, so 2 units
// must be under ₹540.03 — the same limit record_refurbishment refused at.
describe('scrap transfers', () => {
    const cable = {
        company: 'nvs_travels', transfer_unit_cost: '270.013500000000000000000000',
        quantity_snapshot: 5, unit_snapshot: 'pcs', part_name_snapshot: 'Battery Cable',
    }
    const byId = { s1: scrapById.s1 && { ...scrapById.s1, company: 'nvs_travel_solutions' }, c1: cable }
    const transferLine = over => fromScrap({ scrap_id: 'c1', quantity: '2', transfer_value: '540.02', ...over })

    it('is a transfer only when the scrap is the other company\'s', () => {
        expect(isScrapTransfer(cable, 'nvs_travel_solutions')).toBe(true)
        expect(isScrapTransfer(cable, 'nvs_travels')).toBe(false)
        expect(isScrapTransfer(cable, '')).toBe(false)
        expect(isScrapTransfer(undefined, 'nvs_travels')).toBe(false)
    })

    it('limits the value to quantity × latest cost, rounded as the database does', () => {
        expect(transferLimitPaise(cable, '2')).toBe(54003)
        expect(transferLimitPaise(cable, '')).toBeNull()
        expect(transferLimitPaise({ ...cable, transfer_unit_cost: null }, '2')).toBeNull()
    })

    it('needs a value above ₹0 and below the limit', () => {
        expect(transferValueError(transferLine(), cable)).toBeNull()
        expect(transferValueError(transferLine({ transfer_value: '' }), cable)).toMatch(/above ₹0/)
        expect(transferValueError(transferLine({ transfer_value: '0' }), cable)).toMatch(/above ₹0/)
        expect(transferValueError(transferLine({ transfer_value: 'abc' }), cable)).toMatch(/above ₹0/)
        expect(transferValueError(transferLine({ transfer_value: '540.03' }), cable)).toBe('Must be less than ₹540.03, its purchase value.')
    })

    it('refuses a part with no purchase price', () => {
        expect(transferValueError(transferLine(), { ...cable, transfer_unit_cost: null })).toMatch(/no purchase price/)
    })

    it('is checked with the other lines, only for transfer lines', () => {
        expect(refurbishmentLinesError([transferLine()], byId, 'nvs_travel_solutions')).toBeNull()
        expect(refurbishmentLinesError([transferLine({ transfer_value: '' })], byId, 'nvs_travel_solutions'))
            .toBe('"Battery Cable": Enter a transfer value above ₹0.')
        // Billed to the scrap's own company: no value needed.
        expect(refurbishmentLinesError([transferLine({ transfer_value: '' })], byId, 'nvs_travels')).toBeNull()
    })

    it('sends the value only for a transfer line', () => {
        expect(toRefurbishmentLine(transferLine(), { transfer: true })).toEqual({
            scrap_inventory_id: 'c1', quantity: 2, unit_price: 100, gst_rate: 18, transfer_value: 540.02,
        })
        expect(toRefurbishmentLine(transferLine())).not.toHaveProperty('transfer_value')
    })

    it('lists the transfers for the confirm popup', () => {
        const lines = [transferLine(), fromScrap(), notInList()]
        expect(scrapTransfers(lines, byId, 'nvs_travel_solutions')).toEqual([
            { part: 'Battery Cable', quantity: 2, unit: 'pcs', from: 'nvs_travels', paise: 54002 },
        ])
        expect(scrapTransfers(lines, byId, 'nvs_travels')).toEqual([
            { part: 'PRT-12 · Alternator', quantity: 2, unit: 'pcs', from: 'nvs_travel_solutions', paise: 0 },
        ])
    })

    it('explains an empty list when the other company has scrap', () => {
        const base = { billedToLabel: 'NVS Travel Solutions Pvt Ltd', otherLabel: 'NVS Travels', workshop: 'Bannerghatta' }
        expect(emptyScrapNotice({ ...base, ownCount: 0, otherCount: 921 }))
            .toBe('No NVS Travel Solutions Pvt Ltd scrap at Bannerghatta — NVS Travels has 921 items. They can be used through a transfer.')
        expect(emptyScrapNotice({ ...base, ownCount: 0, otherCount: 1 })).toMatch(/has 1 item\./)
        expect(emptyScrapNotice({ ...base, ownCount: 3, otherCount: 921 })).toBeNull()
        expect(emptyScrapNotice({ ...base, ownCount: 0, otherCount: 0 })).toBeNull()
    })

    it('reads a saved transfer, embedded as an object or an array of one', () => {
        const t = { amount: '1540.5', from_company: 'nvs_travels' }
        expect(scrapTransferNote({ transfer: t }, companyLabel)).toBe('Transferred from NVS Travels · ₹1,540.50')
        expect(scrapTransferNote({ transfer: [t] }, companyLabel)).toBe('Transferred from NVS Travels · ₹1,540.50')
        expect(scrapTransferNote({ transfer: [] }, companyLabel)).toBeNull()
        expect(scrapTransferNote(null, companyLabel)).toBeNull()
    })
})

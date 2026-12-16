import { describe, it, expect } from 'vitest'
import { linesForSave, linesFromSaved, rowsFromSaved, vehicleWorkText, workOut, newBillItem, newVehicleRow } from '../batchForm'
import { applyAgreed } from '../invoiceLines'

const batch = {
    id: 'B',
    vehicles: [
        { id: 'r1', vehicle_number: 'KA51AB4349', site: 'AECS', work_type: 'Air filling', job_card_id: 'jc1', linked_job_card: { source_batch_service_id: 'B' } },
        { id: 'r2', vehicle_number: 'KA51AB4349', site: 'AECS', work_type: 'Puncture', job_card_id: 'jc1', linked_job_card: { source_batch_service_id: 'B' } },
        { id: 'r3', vehicle_number: 'KA51AL4169', site: 'NVSEA', work_type: 'Washing', job_card_id: 'jc2', linked_job_card: { source_batch_service_id: null } },
        { id: 'r4', vehicle_number: 'KA51AB4328', site: 'AECS', issue_category: 'Body', severity: 'Major', job_card_id: null, linked_job_card: null },
    ],
}

describe('opening a saved invoice', () => {
    it('makes one row per vehicle, keeps Category and Severity, and drops a job card linked by hand', () => {
        const { rows, alias } = rowsFromSaved(batch)
        expect(rows.map(r => r.vehicle_number)).toEqual(['KA51AB4349', 'KA51AL4169', 'KA51AB4328'])
        expect(alias.get('r2')).toBe('r1')
        expect(rows[0]).toMatchObject({ issue_category: 'Tyre', severity: 'Minor', job_card_id: 'jc1' })
        expect(rows[1]).toMatchObject({ issue_category: 'Body', job_card_id: '', linked_job_card: null })
        expect(rows[2]).toMatchObject({ issue_category: 'Body', severity: 'Major' })
    })

    it('maps a line\'s vehicles through the merged rows, with its typed quantities and amounts', () => {
        const { rows, alias } = rowsFromSaved(batch)
        const saved = [{
            id: 'L1', type: 'labour', description: 'Puncture labour', quantity: 2, rate: 120, discount: 0, gst_rate: 18,
            before_gst: 240, gst: 43.2, total: 283.2, vehicles: ['r1', 'r2', 'r4'],
            vehicle_qty: { r1: '1.5', r4: '0.5' }, qty_typed: ['r1'], vehicle_amount: { r4: '60' },
        }]
        const [line] = linesFromSaved(saved, alias, rows.map(r => r.key))
        expect(line.vehicles).toEqual(['r1', 'r4'])
        expect(line.qtyTyped).toEqual({ r1: '1.5' })
        expect(line.amountTyped).toEqual({ r4: '60.00' })
        expect(line.entered).toBe('total')
        expect(line.total).toBe('283.20')
    })
})

describe('saving', () => {
    it('stores every vehicle\'s quantity, which were typed, and the typed amounts', () => {
        const rows = [newVehicleRow({ key: 'a', vehicle_number: 'KA51AB4328' }), newVehicleRow({ key: 'b', vehicle_number: 'KA51AB4330' })]
        const item = newBillItem('labour', {
            description: 'Greasing labour', quantity: '3', amount: '1200', gstRate: '18',
            vehicles: ['b', 'a'], qtyTyped: { a: '2' }, amountTyped: {},
        })
        const form = { lines: [item], roundOff: '', roundEntered: 'round', approvedEntered: false, agreedEntered: false }
        const applied = applyAgreed(form)
        const work = workOut({ rows, lines: form.lines, applied, roundOff: 0 })
        expect(work.ready).toBe(true)
        expect([...work.amounts.values()]).toEqual([94400, 47200])
        const [saved] = linesForSave(applied.lines, work)
        expect(saved).toMatchObject({
            vehicles: ['a', 'b'],
            vehicle_qty: { a: '2', b: '1' },
            qty_typed: ['a'],
            quantity: 3,
            rate: 400,
            before_gst: 1200,
            total: 1416,
        })
        expect(saved.vehicle_amount).toBeUndefined()
    })

    it('reopens a line typed by its total with the same GST', () => {
        const saved = [{ id: 'L', type: 'labour', description: 'Greasing', quantity: 2, rate: 254.24, discount: 0, gst_rate: 18,
            before_gst: 508.47, gst: 91.53, total: 600, vehicles: ['a'], vehicle_qty: { a: '2' } }]
        const [line] = linesFromSaved(saved, new Map(), ['a'])
        const form = { lines: [line], roundOff: '', roundEntered: 'round', approvedEntered: false, agreedEntered: false }
        const [again] = linesForSave(applyAgreed(form).lines, workOut({ rows: [newVehicleRow({ key: 'a', vehicle_number: 'KA51AB4328' })], lines: [line], applied: applyAgreed(form), roundOff: 0 }))
        expect(again).toMatchObject({ before_gst: 508.47, gst: 91.53, total: 600 })
    })

    it('names a vehicle on no bill item', () => {
        const rows = [newVehicleRow({ key: 'a', vehicle_number: 'KA51AB4328' })]
        const form = { lines: [], roundOff: '', roundEntered: 'round' }
        expect(workOut({ rows, lines: [], applied: applyAgreed(form), roundOff: 0 }).onNoItem.map(r => r.vehicle_number)).toEqual(['KA51AB4328'])
    })
})

describe('a vehicle\'s work on a saved invoice', () => {
    it('lists its bill items with its quantities', () => {
        const lines = [
            { type: 'labour', description: 'Greasing labour', vehicles: ['a', 'b'], vehicle_qty: { a: '1', b: '1' } },
            { type: 'part', description: 'Grease (Red)', unit: 'kg', vehicles: ['a'], vehicle_qty: { a: '0.4' } },
            { type: 'other', description: 'Towing', vehicles: ['b'], vehicle_qty: { b: '1' } },
        ]
        expect(vehicleWorkText(lines, 'a')).toBe('Greasing labour 1 hrs · Grease (Red) 0.4 kg')
    })
})

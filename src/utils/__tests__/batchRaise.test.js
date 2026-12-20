import { describe, it, expect } from 'vitest'
import {
    WORK_TYPE_CATEGORY,
    raisesWork,
    categoryError,
    workshopError,
    needsNewCard,
    raisedStatusText,
    odometerError,
    sourceTag,
    ticketCreatedLine,
} from '../batchRaise'

const BATCH = 'batch-1'
const raisedCard = { source_batch_service_id: BATCH, vehicle_number: 'KA51AH1037', site: 'TSAB' }
const handCard = { source_batch_service_id: null, vehicle_number: 'KA51AH1037', site: 'TSAB' }

describe('categories', () => {
    it('maps the standard work types as the database does', () => {
        expect(WORK_TYPE_CATEGORY).toEqual({ Greasing: 'Mechanical', Puncture: 'Tyre', 'Air filling': 'Tyre', Washing: 'Body' })
    })
})

describe('raisesWork', () => {
    it('raises when no job card is picked', () => {
        expect(raisesWork({ job_card_id: '' }, BATCH)).toBe(true)
    })
    it('raises when the card is the one this invoice raised', () => {
        expect(raisesWork({ job_card_id: 'jc', linked_job_card: raisedCard }, BATCH)).toBe(true)
    })
    it('does not raise for a card the exec linked', () => {
        expect(raisesWork({ job_card_id: 'jc', linked_job_card: handCard }, BATCH)).toBe(false)
    })
    it('does not treat another invoice\'s raised card as its own', () => {
        expect(raisesWork({ job_card_id: 'jc', linked_job_card: { ...raisedCard, source_batch_service_id: 'other' } }, BATCH)).toBe(false)
    })
})

describe('categoryError', () => {
    it('asks for a category on an Other line that raises work', () => {
        expect(categoryError({ work_type: 'Other', vehicle_number: 'TN99AB9541', job_card_id: '' }, BATCH))
            .toBe('Pick a category for the Other work on TN99AB9541.')
    })
    it('is satisfied once a category is picked, or when the exec linked a card', () => {
        expect(categoryError({ work_type: 'Other', issue_category: 'Body', job_card_id: '' }, BATCH)).toBeNull()
        expect(categoryError({ work_type: 'Other', job_card_id: 'jc', linked_job_card: handCard }, BATCH)).toBeNull()
    })
    it('never asks on a standard work type', () => {
        expect(categoryError({ work_type: 'Greasing', job_card_id: '' }, BATCH)).toBeNull()
    })
})

describe('workshopError', () => {
    const mapped = new Set(['TSAB'])
    it('asks for a workshop at a site with none', () => {
        expect(workshopError({ site: 'TSAC', vehicle_number: 'TN99AB9541', job_card_id: '' }, BATCH, mapped))
            .toBe('Choose a workshop for TSAC — it has no workshop in Workshop Hub Mapping.')
    })
    it('is satisfied by a mapped site or a chosen workshop', () => {
        expect(workshopError({ site: 'TSAB', job_card_id: '' }, BATCH, mapped)).toBeNull()
        expect(workshopError({ site: 'TSAC', location_id: 'loc', job_card_id: '' }, BATCH, mapped)).toBeNull()
    })
    it('does not ask when the line stays on its raised card', () => {
        const line = { site: 'TSAC', vehicle_number: 'TN99AB9541', job_card_id: 'jc',
            linked_job_card: { ...raisedCard, vehicle_number: 'TN99AB9541', site: 'TSAC' } }
        expect(workshopError(line, BATCH, mapped)).toBeNull()
    })
    it('asks when a raised line moves to a site with no workshop', () => {
        const line = { site: 'TSAC', vehicle_number: 'KA51AH1037', job_card_id: 'jc', linked_job_card: raisedCard }
        expect(workshopError(line, BATCH, mapped)).toMatch(/Choose a workshop for TSAC/)
    })
    it('does not ask when another line of the bus already has the raised card', () => {
        const other = { site: 'TSAC', vehicle_number: 'TN99AB9541', job_card_id: 'jc',
            linked_job_card: { ...raisedCard, vehicle_number: 'TN99AB9541', site: 'TSAC' } }
        const line = { site: 'TSAC', vehicle_number: 'TN99AB9541', job_card_id: '' }
        expect(needsNewCard(line, BATCH, [other, line])).toBe(false)
        expect(workshopError(line, BATCH, mapped, [other, line])).toBeNull()
    })
    it('never asks of a line linked to the exec\'s own card', () => {
        expect(workshopError({ site: 'TSAC', job_card_id: 'jc', linked_job_card: handCard }, BATCH, mapped)).toBeNull()
    })
})

describe('texts', () => {
    it('says whether the raised work is rated', () => {
        expect(raisedStatusText({ rating: null })).toBe('Raised from this invoice · Not yet rated')
        expect(raisedStatusText({ rating: 'Good', rated_by_name: 'Ravi Kumar' })).toBe('Raised from this invoice · Rated by Ravi Kumar')
    })
    it('checks the odometer only when given', () => {
        expect(odometerError('')).toBeNull()
        expect(odometerError('48120')).toBeNull()
        expect(odometerError('48.5')).toBe('Whole km only')
    })
    it('tags raised records', () => {
        expect(sourceTag(12)).toBe('From MVI-12')
        expect(sourceTag(null)).toBeNull()
    })
})

describe('ticketCreatedLine (MAIN-231)', () => {
    it('says the app raised a ticket from an invoice, naming whose save raised it', () => {
        const t = { created_at: '2026-12-17 09:45:48', supervisor_name: 'sg', source_batch_number: 20 }
        expect(ticketCreatedLine(t)).toBe('Auto-created Dec 17, 2026 when sg saved MVI-20')
    })
    it('leaves a ticket raised by hand as it was', () => {
        const t = { created_at: '2026-12-16 08:00:00', supervisor_name: 'Sharan', source_batch_number: null }
        expect(ticketCreatedLine(t)).toBe('Created Dec 16, 2026 by Sharan')
    })
    it('uses the Indian day: 00:30 IST is the previous day in UTC', () => {
        const t = { created_at: '2026-12-16 19:00:00', supervisor_name: 'Devdas' }
        expect(ticketCreatedLine(t)).toBe('Created Dec 17, 2026 by Devdas')
        expect(ticketCreatedLine({ ...t, source_batch_number: 9 })).toBe('Auto-created Dec 17, 2026 when Devdas saved MVI-9')
    })
    it('reads a timestamptz value the same way', () => {
        expect(ticketCreatedLine({ created_at: '2026-12-16T19:00:00+00:00', supervisor_name: 'sg' })).toBe('Created Dec 17, 2026 by sg')
    })
})

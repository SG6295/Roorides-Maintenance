import { describe, it, expect } from 'vitest'
import { noJobCardText, jobCardTypeLabel, workDoneBy, issuePartLines, jobCardNumberByIssue, JOB_CARDS_HEADING } from '../ticketJobCards'

describe('ticket page job cards wording', () => {
    it('has the heading', () => {
        expect(JOB_CARDS_HEADING).toBe('Job cards on this ticket')
    })
    it('tells only someone who can create a job card how to', () => {
        expect(noJobCardText(false)).toBe('No job card yet.')
        expect(noJobCardText(true)).toBe('No job card yet. Select issues in the Issues section above to create one.')
    })
    it('names the type', () => {
        expect(jobCardTypeLabel('InHouse')).toBe('In-house')
        expect(jobCardTypeLabel('Outsource')).toBe('Outsourced')
    })
    it('names the supplier of an outsourced card', () => {
        expect(workDoneBy({ type: 'Outsource', supplier: { supplier_number: 3, name: 'AR PUNCHAR WORK' } }))
            .toEqual({ label: 'Supplier', text: 'SUP-3 · AR PUNCHAR WORK', missing: false })
        expect(workDoneBy({ type: 'Outsource', supplier: null }).text).toBe('Supplier not recorded')
    })
    it('names the technicians and trades of an in-house card, never hours', () => {
        expect(workDoneBy({ type: 'InHouse', technicians: [{ name: 'Vijay kumar N', trade: 'mechanic' }, { name: 'Ravi', trade: 'electrician' }] }))
            .toEqual({ label: 'Worked on by', text: 'Vijay kumar N (Mechanic), Ravi (Electrician)', missing: false })
        expect(workDoneBy({ type: 'InHouse', technicians: [] }).text).toBe('Not recorded')
    })
    it('words parts as Feedback pending does', () => {
        expect(issuePartLines({ parts: [
            { part_code: 231, name: 'Retreading Tyre 750', quantity: 4, unit: 'pcs' },
            { part_code: 57, name: 'Engine Oil', quantity: 2, unit: 'litre' },
        ] })).toEqual(['PRT-231 · Retreading Tyre 750 × 4', 'PRT-57 · Engine Oil × 2 litre'])
        expect(issuePartLines({ parts: [] })).toEqual([])
    })
    it('maps each issue to its job card number', () => {
        const map = jobCardNumberByIssue([{ job_card_number: 4571, issues: [{ id: 'a' }, { id: 'b' }] }])
        expect(map.get('a')).toBe(4571)
        expect(map.get('b')).toBe(4571)
        expect(map.get('c')).toBeUndefined()
    })
})

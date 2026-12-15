// The ticket page's Job Cards section (MAIN-225). The cards come from get_ticket_job_cards,
// the summary every role that may read the ticket may see — never value, invoice, amounts,
// prices, hours, odometer or remarks. This file only turns its fields into words; parts and
// technicians read as on Feedback pending.

import { supplierLabel } from './codeLabels'
import { partLine, technicianLine } from './feedbackPending'

export const JOB_CARDS_HEADING = 'Job cards on this ticket'

/** What the section says with no job card: only someone who can create one is told how. */
export function noJobCardText(canCreate) {
    return canCreate
        ? 'No job card yet. Select issues in the Issues section above to create one.'
        : 'No job card yet.'
}

export function jobCardTypeLabel(type) {
    if (type === 'InHouse') return 'In-house'
    if (type === 'Outsource') return 'Outsourced'
    return type ?? ''
}

/** Who did the work: technicians with their trades (in-house) or "SUP-5 · Name" (outsourced). */
export function workDoneBy(card) {
    if (card?.type === 'Outsource') {
        const supplier = card.supplier ? supplierLabel(card.supplier.name, card.supplier.supplier_number) : null
        return { label: 'Supplier', text: supplier ?? 'Supplier not recorded', missing: !supplier }
    }
    const people = (card?.technicians ?? []).map(technicianLine)
    return {
        label: 'Worked on by',
        text: people.length ? people.join(', ') : 'Not recorded',
        missing: !people.length,
    }
}

/** Each part as "PRT-57 · Engine Oil × 2 litre"; empty when the issue has none ("No parts"). */
export function issuePartLines(issue) {
    return (issue?.parts ?? []).map(partLine)
}

export const NO_PARTS = 'No parts'

/** issue id → job card number, for the Issues table's Job Card column. */
export function jobCardNumberByIssue(cards) {
    const map = new Map()
    for (const card of cards ?? []) {
        for (const issue of card.issues ?? []) map.set(issue.id, card.job_card_number)
    }
    return map
}

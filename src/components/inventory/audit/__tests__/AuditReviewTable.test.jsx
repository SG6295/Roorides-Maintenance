/**
 * MAIN-123: one mismatch can be explained by several lines, which must add up before the
 * audit can complete.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

const saveReasons = vi.fn().mockResolvedValue(null)
const cancelAudit = vi.fn().mockResolvedValue(null)
const completeAudit = vi.fn().mockResolvedValue(null)
const saveSplit = vi.fn().mockResolvedValue(null)
let lateData = { checkedAt: '2026-12-22T11:10:00Z', entries: [] }
let freshLate = null
const refetchLate = vi.fn()

vi.mock('@tanstack/react-query', () => ({
    useQueryClient: () => ({ setQueryData: vi.fn() }),
}))

vi.mock('../../../../hooks/useStockAudits', () => ({
    AUDIT_REASONS: [
        { value: 'missing', label: 'Missing' },
        { value: 'stolen', label: 'Stolen' },
        { value: 'damaged', label: 'Damaged' },
        { value: 'found', label: 'Found / excess' },
        { value: 'other', label: 'Other' },
    ],
    useAuditLateEntries: () => ({ data: lateData, isLoading: false, isFetching: false, error: null, refetch: refetchLate }),
    fetchAuditLateEntries: async () => freshLate ?? lateData,
    useSetStockAuditReasons: () => ({ mutateAsync: saveReasons, isPending: false }),
    useSetStockAuditSplit: () => ({ mutateAsync: saveSplit, isPending: false }),
    useCompleteStockAudit: () => ({ mutateAsync: completeAudit, isPending: false }),
    useCancelStockAudit: () => ({ mutateAsync: cancelAudit, isPending: false }),
}))

// The late entries popup (MAIN-248) has its own data; here only whether it opens matters.
vi.mock('../LateEntriesModal', () => ({ default: () => <div>Late entries popup</div> }))

// The corrected-sheet popup (MAIN-133) reaches the database; here only whether it opens matters.
vi.mock('../UploadCountSheetModal', () => ({
    default: ({ replacing }) => <div>{replacing ? 'Upload Corrected Sheet' : 'Upload Count Sheet'}</div>,
}))

import AuditReviewTable from '../AuditReviewTable'
import { FeedbackProvider } from '../../../shared/Feedback'

const item = over => ({
    id: 'item-1',
    part_id: 'part-1',
    company: 'nvs_travels',
    part_name_snapshot: 'Alternator',
    part_number_snapshot: null,
    unit_snapshot: 'pcs',
    system_qty: 20,
    counted_qty: 10,
    variance: -10,
    was_found_row: false,
    part: { default_exclude_from_scrap: false },
    reason_lines: [],
    ...over,
})

const savedLine = (quantity, reason, sort_order = 0, notes = null) => ({ id: `l${sort_order}`, quantity, reason, notes, sort_order })

const renderTable = items => render(
    <FeedbackProvider><AuditReviewTable audit={{ id: 'audit-1', status: 'review' }} items={items} /></FeedbackProvider>,
)
const completeButton = () => screen.getByRole('button', { name: /Accept losses/ })
const quantities = () => screen.getAllByLabelText('Quantity')

describe('AuditReviewTable reason lines', () => {
    beforeEach(() => saveReasons.mockClear())

    it('starts with one line for the whole difference and cannot complete', () => {
        renderTable([item()])
        expect(quantities()).toHaveLength(1)
        expect(quantities()[0]).toHaveValue(10)
        expect(completeButton()).toBeDisabled()
    })

    it('can complete once saved lines add up', () => {
        renderTable([item({ reason_lines: [savedLine(4, 'missing'), savedLine(6, 'stolen', 1)] })])
        expect(completeButton()).toBeEnabled()
    })

    it('shows what is left, offers it on a new line and saves only finished lines', async () => {
        const user = userEvent.setup()
        renderTable([item({ reason_lines: [savedLine(10, 'missing')] })])

        await user.clear(quantities()[0])
        await user.type(quantities()[0], '4')
        expect(screen.getByText('6 still to explain')).toBeInTheDocument()
        expect(completeButton()).toBeDisabled()

        await user.click(screen.getByRole('button', { name: /Add another reason/ }))
        expect(quantities()[1]).toHaveValue(6)

        await user.click(screen.getByRole('button', { name: /Save progress/ }))
        expect(saveReasons).toHaveBeenCalledWith({
            auditId: 'audit-1',
            items: [{ part_id: 'part-1', company: 'nvs_travels', lines: [{ quantity: 4, reason: 'missing', notes: null }] }],
        })
    })

    it('warns when the lines cover more than the difference', async () => {
        const user = userEvent.setup()
        renderTable([item({ reason_lines: [savedLine(10, 'missing')] })])

        await user.clear(quantities()[0])
        await user.type(quantities()[0], '12')
        expect(screen.getByText('2 more than the difference')).toBeInTheDocument()
        expect(completeButton()).toBeDisabled()
    })

    it('says whether a damaged line reaches scrap', () => {
        const { unmount } = renderTable([item({ reason_lines: [savedLine(10, 'damaged')] })])
        expect(screen.getByText(/Will go to scrap/)).toBeInTheDocument()
        unmount()

        renderTable([item({
            part: { default_exclude_from_scrap: true },
            reason_lines: [savedLine(10, 'damaged')],
        })])
        expect(screen.getByText(/Will not go to scrap/)).toBeInTheDocument()
    })
})

// MAIN-200: an audit under review can be cancelled, as one still being counted can.
describe('AuditReviewTable cancel', () => {
    beforeEach(() => cancelAudit.mockClear())

    it('cancels the audit with the reason typed', async () => {
        const user = userEvent.setup()
        renderTable([item()])

        await user.click(screen.getByRole('button', { name: 'Cancel this audit' }))
        expect(screen.getByText('Cancel this audit?')).toBeInTheDocument()
        expect(screen.getByText('The uploaded counts and any reasons entered are thrown away. No stock changes.')).toBeInTheDocument()

        await user.type(screen.getByLabelText(/Why is it being cancelled/), 'Wrong sheet uploaded')
        await user.click(screen.getByRole('button', { name: 'Cancel audit' }))
        expect(cancelAudit).toHaveBeenCalledWith({ auditId: 'audit-1', reason: 'Wrong sheet uploaded' })
    })

    it('cancels without a reason, as the counting screen does', async () => {
        const user = userEvent.setup()
        renderTable([item()])

        await user.click(screen.getByRole('button', { name: 'Cancel this audit' }))
        await user.click(screen.getByRole('button', { name: 'Cancel audit' }))
        expect(cancelAudit).toHaveBeenCalledWith({ auditId: 'audit-1', reason: '' })
    })

    it('keeps the audit when the popup is dismissed', async () => {
        const user = userEvent.setup()
        renderTable([item()])

        await user.click(screen.getByRole('button', { name: 'Cancel this audit' }))
        await user.click(screen.getByRole('button', { name: 'Keep reviewing' }))
        expect(cancelAudit).not.toHaveBeenCalled()
    })
})

describe('AuditReviewTable corrected sheet (MAIN-133)', () => {
    beforeEach(() => saveReasons.mockClear())

    const renderWithHeader = items => render(
        <FeedbackProvider>
            <AuditReviewTable
                audit={{ id: 'audit-1', status: 'review', counts_uploaded_by_name: 'vijay', counts_uploaded_at: '2026-12-22T01:40:00Z' }}
                items={items}
                header={<span>AUD-3</span>}
            />
        </FeedbackProvider>,
    )

    it('no longer tells finance to cancel the audit when the wrong sheet was uploaded', () => {
        renderTable([item()])
        expect(screen.getByText(/If a count is wrong or the wrong sheet was uploaded, upload a corrected sheet; to start again from scratch, cancel this audit/)).toBeInTheDocument()
        expect(screen.queryByText(/cancel this audit instead/)).not.toBeInTheDocument()
    })

    it('asks first, saves the reasons typed, then opens the corrected sheet upload', async () => {
        const user = userEvent.setup()
        renderWithHeader([item()])

        await user.clear(quantities()[0])
        await user.type(quantities()[0], '10')
        await user.click(screen.getByRole('button', { name: /Upload a corrected sheet/ }))
        expect(screen.getByText('Replace the uploaded count?')).toBeInTheDocument()
        expect(screen.getByText(/The counts vijay uploaded on 22 Dec 2026 are replaced by the new sheet/)).toBeInTheDocument()

        await user.click(screen.getByRole('button', { name: 'Choose the corrected sheet' }))
        expect(saveReasons).toHaveBeenCalledTimes(1)
        expect(screen.getByText('Upload Corrected Sheet')).toBeInTheDocument()
    })

    it('opens nothing and saves nothing when the question is cancelled', async () => {
        const user = userEvent.setup()
        renderWithHeader([item()])
        await user.click(screen.getByRole('button', { name: /Upload a corrected sheet/ }))
        await user.click(screen.getByRole('button', { name: 'Cancel' }))
        expect(saveReasons).not.toHaveBeenCalled()
        expect(screen.queryByText('Upload Corrected Sheet')).not.toBeInTheDocument()
    })

    it('has no corrected sheet button without the header (the exec view has none)', () => {
        renderTable([item()])
        expect(screen.queryByRole('button', { name: /Upload a corrected sheet/ })).not.toBeInTheDocument()
    })
})

describe('AuditReviewTable late entries (MAIN-248)', () => {
    const spare = {
        source_id: 's1', part_id: 'part-1', company: 'nvs_travels', family: 'spare', kinds: ['spare_drawn'],
        reference: 'JC-3362', part_code: 17, part_name: 'Alternator', quantity_now: -2, taken: true, quantity_taken: -2,
    }
    const bill = {
        source_id: 's2', part_id: 'part-1', company: 'nvs_travels', family: 'purchase', kinds: ['purchase_added'],
        reference: 'PI-285', part_code: 17, part_name: 'Alternator', quantity_now: 3, taken: true, quantity_taken: 2, changed: true,
    }
    beforeEach(() => {
        lateData = { checkedAt: '2026-12-22T11:10:00Z', entries: [] }
        freshLate = null
        completeAudit.mockClear()
    })

    it('shows Expected = the sheet + entries taken in, and Late entries in place of During audit', () => {
        lateData = { checkedAt: '2026-12-22T11:10:00Z', entries: [spare, bill] }
        renderTable([item({ late_qty: -2, variance: -8 })])
        expect(screen.getByRole('columnheader', { name: 'Expected' })).toBeInTheDocument()
        expect(screen.getByRole('columnheader', { name: 'Late entries' })).toBeInTheDocument()
        expect(screen.queryByRole('columnheader', { name: 'On sheet' })).not.toBeInTheDocument()
        expect(screen.queryByRole('columnheader', { name: 'During audit' })).not.toBeInTheDocument()
        expect(screen.getByText('18')).toBeInTheDocument()
        expect(screen.getByText('20 on sheet − 2')).toBeInTheDocument()
        expect(screen.getByRole('button', { name: '−2 taken in · JC-3362' })).toBeInTheDocument()
        expect(screen.getByRole('button', { name: 'PI-285 changed since taken in (was +2, now +3)' })).toBeInTheDocument()
        expect(screen.getByText(/2 recorded since the audit started/)).toBeInTheDocument()
        expect(screen.getByText(/1 changed since taken in — update expected qty again before completing/)).toBeInTheDocument()
    })

    it('opens the popup from Review late entries and from a chip', async () => {
        const user = userEvent.setup()
        lateData = { checkedAt: '2026-12-22T11:10:00Z', entries: [spare] }
        renderTable([item({ late_qty: -2, variance: -8 })])
        await user.click(screen.getByRole('button', { name: 'Review late entries…' }))
        expect(screen.getByText('Late entries popup')).toBeInTheDocument()
    })

    it('asks about entries recorded since the last check before completing', async () => {
        const user = userEvent.setup()
        freshLate = { checkedAt: '2026-12-22T11:30:00Z', entries: [{ ...spare, taken: false, quantity_taken: null }] }
        renderTable([item({ reason_lines: [savedLine(10, 'missing')] })])
        await user.click(completeButton())
        expect(await screen.findByText("1 late entry you haven't reviewed")).toBeInTheDocument()
        await user.click(screen.getByRole('button', { name: 'Review late entries' }))
        expect(screen.getByText('Late entries popup')).toBeInTheDocument()
        expect(completeAudit).not.toHaveBeenCalled()
    })

    it('completes anyway when finance says so', async () => {
        const user = userEvent.setup()
        freshLate = { checkedAt: '2026-12-22T11:30:00Z', entries: [{ ...spare, taken: false, quantity_taken: null }] }
        renderTable([item({ reason_lines: [savedLine(10, 'missing')] })])
        await user.click(completeButton())
        await user.click(await screen.findByRole('button', { name: 'Complete anyway' }))
        expect(completeAudit).toHaveBeenCalledWith({ auditId: 'audit-1' })
    })

    it('asks only "Complete audit?" when nothing new was recorded', async () => {
        const user = userEvent.setup()
        renderTable([item({ reason_lines: [savedLine(10, 'missing')] })])
        await user.click(completeButton())
        expect(await screen.findByText('Complete audit?')).toBeInTheDocument()
    })
})

describe('AuditReviewTable one row per part, split by company (MAIN-249)', () => {
    beforeEach(() => { saveSplit.mockClear(); lateData = { checkedAt: '2026-12-22T11:10:00Z', entries: [] } })

    // PRT-21 · 7.50 Flap: NVS Travels holds 14, Pvt Ltd 10; counted 20 — the app put the 4 on NVS Travels.
    const flap = [
        item({ id: 'a', part_id: 'p21', part: { part_code: 21, default_exclude_from_scrap: false }, part_name_snapshot: '7.50 Flap', company: 'nvs_travels', system_qty: 14, counted_qty: 10, variance: -4 }),
        item({ id: 'b', part_id: 'p21', part: { part_code: 21, default_exclude_from_scrap: false }, part_name_snapshot: '7.50 Flap', company: 'nvs_travel_solutions', system_qty: 10, counted_qty: 10, variance: 0 }),
    ]

    it('shows the part once, with no Belongs to column, and the boxes filled in', () => {
        renderTable(flap)
        expect(screen.queryByText('Belongs to')).toBeNull()
        expect(screen.getAllByText(/7\.50 Flap/)).toHaveLength(1)
        expect(screen.getByText('24')).toBeInTheDocument()
        expect(screen.getByText('Who loses the 4')).toBeInTheDocument()
        expect(screen.getByText('(filled in oldest stock first)')).toBeInTheDocument()
        expect(screen.getByLabelText('loses', { selector: '#share-p21-nvs_travels' })).toHaveValue('4')
        expect(screen.getByText(/mismatch of 1 counted/)).toBeInTheDocument()
    })

    it('refuses a share above what a company holds, and a split that doesn\'t add up', async () => {
        renderTable(flap)
        const pvt = document.getElementById('share-p21-nvs_travel_solutions')
        await userEvent.clear(pvt)
        await userEvent.type(pvt, '11')
        expect(screen.getByText('Pvt Ltd holds only 10 here.')).toBeInTheDocument()
        await userEvent.clear(pvt)
        await userEvent.type(pvt, '1')
        expect(screen.getAllByText('The split for PRT-21 · 7.50 Flap must add up to the difference (−4).').length).toBeGreaterThan(0)
        expect(completeButton()).toBeDisabled()
        expect(screen.getByRole('button', { name: 'Use this split' })).toBeDisabled()
    })

    it('uses a split that adds up, and asks for reasons only after', async () => {
        renderTable(flap)
        const nvs = document.getElementById('share-p21-nvs_travels')
        const pvt = document.getElementById('share-p21-nvs_travel_solutions')
        await userEvent.clear(nvs)
        await userEvent.type(nvs, '1')
        await userEvent.clear(pvt)
        await userEvent.type(pvt, '3')
        expect(screen.getByText('Use this split, then give the reasons for each company.')).toBeInTheDocument()
        expect(screen.queryAllByLabelText('Quantity')).toHaveLength(0)
        await userEvent.click(screen.getByRole('button', { name: 'Use this split' }))
        expect(saveSplit).toHaveBeenCalledWith({ auditId: 'audit-1', change: { part_id: 'p21', losses: { nvs_travels: 1, nvs_travel_solutions: 3 } } })
    })

    it('heads each company\'s reasons once the split puts a loss on both', () => {
        renderTable([
            { ...flap[0], counted_qty: 13, variance: -1, split_by_hand: true },
            { ...flap[1], counted_qty: 7, variance: -3, split_by_hand: true },
        ])
        expect(screen.getByText('(changed by you)')).toBeInTheDocument()
        expect(screen.getByText('NVS Travels −1')).toBeInTheDocument()
        expect(screen.getByText('NVS Travel Solutions Pvt Ltd −3')).toBeInTheDocument()
        expect(quantities()).toHaveLength(2)
    })

    it('says why the app filled the split in again', () => {
        const note = { split_note: { reason: 'count_changed', from: 20, to: 22 } }
        renderTable([{ ...flap[0], counted_qty: 12, variance: -2, ...note }, { ...flap[1], ...note }])
        expect(screen.getByText('Count changed 20 → 22 · split filled in again')).toBeInTheDocument()
    })

    it('offers the company for an extra, with who holds the part here', () => {
        renderTable([
            { ...flap[0], counted_qty: 17, variance: 3 },
            flap[1],
        ])
        expect(screen.getByText('Goes to')).toBeInTheDocument()
        expect(screen.getByText('Both companies hold this here')).toBeInTheDocument()
        expect(screen.queryByText(/Who loses/)).toBeNull()
    })

    it('shows a found row with "Neither company holds this here"', () => {
        renderTable([item({ part_id: 'p514', part_name_snapshot: 'Horn Relay 24V', system_qty: 0, counted_qty: 2, variance: 2, was_found_row: true })])
        expect(screen.getByText('Neither company holds this here')).toBeInTheDocument()
        expect(screen.getByText('found on shelf')).toBeInTheDocument()
    })
})

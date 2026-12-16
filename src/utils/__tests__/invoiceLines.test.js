import { describe, it, expect } from 'vitest'
import {
    emptyLine,
    isLineBlank,
    filledLines,
    linePaise,
    lineBoxValue,
    changeLine,
    lineErrors,
    linesTotalPaise,
    gstSummary,
    signedPaise,
    invoiceTotals,
    roundOffProblem,
    linesToSaved,
    savedToLines,
    sameSavedLines,
    issueShares,
    formIssueShares,
    savedIssueShares,
    billedToIssue,
    describeSavedLines,
} from '../invoiceLines'
import {
    EMPTY_JOB_CARD_INVOICE_FORM,
    invoiceFormFromRow,
    invoiceFormToRow,
    invoiceMissingList,
    isInvoiceFormEmpty,
    resolveInvoiceForm,
    validateInvoiceForm,
} from '../../components/outsource-invoices/invoiceForm'

const line = (over = {}) => ({ ...emptyLine(), type: 'labour', description: 'Labour', quantity: '1', gstRate: '18', ...over })
const byRate = (over = {}) => line({ entered: 'rate', ...over })
const byTotal = (over = {}) => line({ entered: 'total', ...over })

// The bill in the approved preview: two parts, labour and towing; ₹0.50 round off.
const A = 'aaaaaaaa-0000-0000-0000-000000000001'
const B = 'bbbbbbbb-0000-0000-0000-000000000002'
const bill = () => [
    byRate({ type: 'part', partId: 'p1', description: 'Clutch Plate', issueId: A, rate: '4200', gstRate: '28' }),
    byRate({ type: 'part', partId: 'p2', description: 'Pressure Plate', issueId: A, rate: '3100', gstRate: '28' }),
    byRate({ description: 'Clutch overhaul labour', issueId: A, rate: '1525', gstRate: '18' }),
    byRate({ type: 'other', description: 'Towing to workshop', issueId: B, rate: '800', gstRate: '0' }),
]
const form = (over = {}) => ({
    ...EMPTY_JOB_CARD_INVOICE_FORM,
    dateOfActivity: '2026-12-05', invoiceNo: 'SLA/0418', paidBy: 'Accounts', maintenancePaymentStatus: 'Approved',
    advanceAmount: '5000', lines: bill(), roundOff: '0.50',
    ...over,
})

describe('a line', () => {
    it('starts blank, and its Type and GST rate do not count as typed', () => {
        expect(isLineBlank(emptyLine())).toBe(true)
        expect(isLineBlank({ ...emptyLine(), hsn: '8708' })).toBe(false)
        expect(filledLines([emptyLine(), byRate({ rate: '10' })]).length).toBe(1)
    })

    it('works the Line total out from the Rate', () => {
        expect(linePaise(byRate({ rate: '4200', gstRate: '28' }))).toEqual({ rate: 420000, discount: 0, before: 420000, gst: 117600, total: 537600 })
        expect(linePaise(byRate({ quantity: '2.5', rate: '100', discount: '50', gstRate: '18' }))).toEqual({ rate: 10000, discount: 5000, before: 20000, gst: 3600, total: 23600 })
    })

    it('works the Rate out from the Line total', () => {
        // ₹1,000 incl. 18% for 3 units: before = 847.46, GST 152.54, rate 282.49
        expect(linePaise(byTotal({ quantity: '3', total: '1000', gstRate: '18' }))).toEqual({ rate: 28249, discount: 0, before: 84746, gst: 15254, total: 100000 })
        expect(lineBoxValue(byTotal({ quantity: '3', total: '1000' }), 'rate')).toBe('282.49')
        expect(lineBoxValue(byRate({ rate: '100' }), 'total')).toBe('118.00')
        // the box being typed in keeps its text exactly
        expect(lineBoxValue(byRate({ rate: '100.' }), 'rate')).toBe('100.')
    })

    it('is null until quantity and the typed amount are there', () => {
        expect(linePaise(byRate({ quantity: '', rate: '10' }))).toBeNull()
        expect(linePaise(byRate({ rate: '' }))).toBeNull()
        expect(linePaise(byTotal({ total: '' }))).toBeNull()
        expect(linePaise(byRate({ quantity: '0', rate: '10' }))).toBeNull()
        expect(lineBoxValue(byRate({ rate: '' }), 'total')).toBe('')
    })

    it('switches the typed amount with the box that changes', () => {
        const l = changeLine(byRate({ rate: '100' }), { total: '236' })
        expect(l.entered).toBe('total')
        expect(linePaise(l).rate).toBe(20000)
        expect(changeLine(l, { rate: '50' }).entered).toBe('rate')
        // changing the type clears what was picked
        expect(changeLine(byRate({ type: 'part', partId: 'p1', description: 'X' }), { type: 'labour' })).toMatchObject({ partId: '', description: '' })
    })

    it('names what is missing, box by box', () => {
        expect(lineErrors(byRate({ rate: '100' }))).toEqual({})
        expect(lineErrors({ ...emptyLine(), hsn: 'x' })).toEqual({ description: 'Choose the part', quantity: 'Required', rate: 'Required' })
        expect(lineErrors(byRate({ description: ' ', rate: '100' }))).toEqual({ description: 'Required' })
        expect(lineErrors(byRate({ quantity: '0', rate: '100' })).quantity).toBe('Must be > 0')
        expect(lineErrors(byRate({ rate: '100', discount: '150' })).discount).toBe('More than Qty × Rate')
        expect(lineErrors(byRate({ rate: '0' })).total).toBe('Must be > 0')
        expect(lineErrors(byTotal({ total: '' })).total).toBe('Required')
        expect(lineErrors(byRate({ rate: '100', hsn: 'x'.repeat(21) })).hsn).toBe('Max 20 characters')
        // HSN / SAC and Work item may be left empty
        expect(lineErrors(byRate({ rate: '100', hsn: '', issueId: '' }))).toEqual({})
        // …but a Part line needs its work item on a card with several
        const part = byRate({ type: 'part', partId: 'p1', description: 'X', rate: '100', issueId: '' })
        expect(lineErrors(part, { issueCount: 2 })).toEqual({ issueId: 'Required on a Part line' })
        expect(lineErrors(part, { issueCount: 1 })).toEqual({})
        expect(lineErrors(byRate({ rate: '100', issueId: '' }), { issueCount: 2 })).toEqual({})
    })
})

describe('the bill', () => {
    it('adds up to the lines total and a GST summary per rate, highest first', () => {
        expect(linesTotalPaise(bill())).toBe(1194350)
        expect(gstSummary(bill())).toEqual({
            rows: [
                { rate: 28, before: 730000, gst: 204400, incl: 934400 },
                { rate: 18, before: 152500, gst: 27450, incl: 179950 },
                { rate: 0, before: 80000, gst: 0, incl: 80000 },
            ],
            total: { before: 962500, gst: 231850, incl: 1194350 },
        })
    })

    it('reads a signed Round off', () => {
        expect(signedPaise('')).toBe(0)
        expect(signedPaise('0.5')).toBe(50)
        expect(signedPaise('-0.50')).toBe(-50)
        expect(signedPaise('abc')).toBeNaN()
    })

    it('fills Invoice Value from the lines and the Round off, and Approved follows it', () => {
        expect(invoiceTotals(form())).toEqual({ linesTotal: 1194350, roundOff: 50, bill: 1194400, approved: 1194400, agreed: 0, invoiceValue: 1194400 })
        // MAIN-234: a lower Approved Amount is the discount agreed with the vendor, and the
        // Invoice Value is the Approved Amount.
        expect(invoiceTotals(form({ approvedEntered: true, approvedAmount: '11000' }))).toMatchObject({ bill: 1194400, approved: 1100000, agreed: 94400, invoiceValue: 1100000 })
        expect(resolveInvoiceForm(form())).toMatchObject({ billAmount: '11944.00', invoiceValue: '11944.00', approvedAmount: '11944.00', roundOff: '0.50' })
    })

    it('works the Round off out when the printed total is typed instead', () => {
        const f = form({ roundEntered: 'value', billAmount: '11943', roundOff: '' })
        expect(invoiceTotals(f)).toMatchObject({ roundOff: -50, bill: 1194300, invoiceValue: 1194300, approved: 1194300 })
        expect(roundOffProblem(f)).toBeNull()
        expect(resolveInvoiceForm(f).roundOff).toBe('-0.50')
    })

    it('refuses a Round off beyond one rupee', () => {
        expect(roundOffProblem(form({ roundOff: '1' }))).toBeNull()
        expect(roundOffProblem(form({ roundOff: '1.01' }))).toBe('The Round off can be ₹1 at most, either way.')
        expect(roundOffProblem(form({ roundOff: 'x' }))).toBe('Not an amount')
        expect(roundOffProblem(form({ roundEntered: 'value', billAmount: '12000' }))).toMatch(/lines add up to ₹11943.50/)
    })
})

describe('saving', () => {
    it('saves the lines in rupees and opens them again unchanged', () => {
        const saved = linesToSaved(bill())
        // each line keeps its id, which ties its Part line to the part on the work item
        expect(saved[0].id).toMatch(/^[0-9a-f-]{36}$/)
        expect(savedToLines(saved)[0].id).toBe(saved[0].id)
        expect(new Set(saved.map(l => l.id)).size).toBe(4)
        expect(saved[0]).toEqual({
            id: saved[0].id, type: 'part', part_id: 'p1', description: 'Clutch Plate', issue_id: A, hsn: null,
            quantity: 1, rate: 4200, discount: 0, gst_rate: 28, before_gst: 4200, gst: 1176, total: 5376,
            agreed: 0, agreed_total: 0,
        })
        expect(saved[2]).not.toHaveProperty('part_id')
        const back = savedToLines(saved)
        expect(back.every(l => l.entered === 'saved')).toBe(true)
        expect(sameSavedLines(linesToSaved(back), saved)).toBe(true)
        expect(linesTotalPaise(back)).toBe(1194350)
    })

    it('keeps a line typed by its total exactly as saved, and re-works it once a box changes', () => {
        const saved = linesToSaved([byTotal({ quantity: '3', total: '1000' })])
        const [l] = savedToLines(saved)
        expect(linePaise(l)).toEqual({ rate: 28249, discount: 0, before: 84746, gst: 15254, total: 100000 })
        const changed = changeLine(l, { quantity: '4' })
        expect(changed.entered).toBe('rate')
        expect(linePaise(changed).before).toBe(112996)
    })

    it('tells changed lines from the same lines', () => {
        const saved = linesToSaved(bill())
        expect(sameSavedLines(saved, linesToSaved(bill()))).toBe(true)
        const other = bill(); other[3].issueId = A
        expect(sameSavedLines(saved, linesToSaved(other))).toBe(false)
        // the database stamps a part line's name, code and unit — not a change
        expect(sameSavedLines(saved, saved.map(l => (l.type === 'part' ? { ...l, description: 'Renamed', part_code: 7, unit: 'Nos' } : l)))).toBe(true)
        expect(describeSavedLines(saved)).toBe('4 lines · ₹11,943.50')
        expect(describeSavedLines(null)).toBe('—')
    })

    it('makes the invoice row from the form', () => {
        const f = form()
        expect(validateInvoiceForm(f, '2026-12-07', { lines: true })).toEqual({})
        const row = invoiceFormToRow(f, { lines: true })
        expect(row).toMatchObject({ invoice_value: 11944, approved_amount: 11944, advance_amount: 5000, round_off: 0.5 })
        expect(row.invoice_lines).toHaveLength(4)
        expect(row).not.toHaveProperty('gst_breakdown')
    })

    it('checks the lines with the rest of the form', () => {
        expect(isInvoiceFormEmpty(EMPTY_JOB_CARD_INVOICE_FORM)).toBe(true)
        expect(isInvoiceFormEmpty({ ...EMPTY_JOB_CARD_INVOICE_FORM, lines: [emptyLine()] })).toBe(true)
        expect(isInvoiceFormEmpty({ ...EMPTY_JOB_CARD_INVOICE_FORM, lines: [byRate({ rate: '1' })] })).toBe(false)
        expect(validateInvoiceForm(form({ lines: [] }), '2026-12-07', { lines: true }).linesMessage).toBe('Add at least one invoice line.')
        const bad = validateInvoiceForm(form({ lines: [...bill(), byRate({ rate: '' })] }), '2026-12-07', { lines: true })
        expect(bad.lines[4]).toEqual({ rate: 'Required' })
        expect(validateInvoiceForm(form({ roundOff: '2' }), '2026-12-07', { lines: true }).roundOff).toBeTruthy()
        expect(validateInvoiceForm(form({ approvedEntered: true, approvedAmount: '12000' }), '2026-12-07', { lines: true }).approvedAmount).toBe("Approved Amount can't be more than the bill (₹11,944.00).")
        expect(validateInvoiceForm(form({ approvedEntered: true, approvedAmount: '0' }), '2026-12-07', { lines: true }).approvedAmount).toBe('Approved Amount must be more than ₹0. If nothing is payable, set the payment status reported by maintenance to Reject.')
    })

    it('lists what a half-filled invoice still needs, in the order of the form', () => {
        const half = { ...EMPTY_JOB_CARD_INVOICE_FORM, invoiceNo: 'A1', lines: [byRate({ rate: '100' }), { ...emptyLine(), hsn: '9987' }] }
        expect(invoiceMissingList(validateInvoiceForm(half, '2026-12-07', { lines: true }))).toEqual([
            'Date of Activity', 'Paid By', 'Payment status reported by maintenance',
            'Line 2: Particulars, Qty, Rate before GST', 'Advance Amount',
        ])
        expect(invoiceMissingList(validateInvoiceForm(form({ lines: [] }), '2026-12-07', { lines: true }))).toEqual(['At least one invoice line'])
        expect(invoiceMissingList(validateInvoiceForm(form({ roundOff: '2' }), '2026-12-07', { lines: true }))[0]).toMatch(/^Round off \(/)
        expect(invoiceMissingList(validateInvoiceForm(form({ approvedEntered: true, approvedAmount: '99999' }), '2026-12-07', { lines: true }))).toEqual(["Approved Amount can't be more than the bill (₹11,944.00)."])
        expect(invoiceMissingList(validateInvoiceForm(form(), '2026-12-07', { lines: true }))).toEqual([])
        const untagged = form({ lines: [byRate({ type: 'part', partId: 'p1', description: 'X', rate: '100' })], roundOff: '', advanceAmount: '0' })
        expect(invoiceMissingList(validateInvoiceForm(untagged, '2026-12-07', { lines: true, issueCount: 2 }))).toEqual(['Line 1: Work item'])
    })

    it('opens a saved invoice, and one from before lines were entered', () => {
        const row = { ...invoiceFormToRow(form(), { lines: true }) }
        const f = invoiceFormFromRow(row)
        expect(f).toMatchObject({ roundOff: '0.50', roundEntered: 'round', approvedEntered: false })
        expect(invoiceTotals(f).invoiceValue).toBe(1194400)
        const old = invoiceFormFromRow({ invoice_value: 5000, approved_amount: 4500, advance_amount: 0, gst_breakdown: [] })
        expect(old).toMatchObject({ lines: [], roundEntered: 'value', invoiceValue: '5000', approvedEntered: true })
    })
})

describe('cost per work item', () => {
    const lines = () => bill().map(l => ({ issueId: l.issueId, total: linePaise(l).total }))

    it('charges tagged lines to their work item and splits the Round off evenly', () => {
        const shares = issueShares({ lines: lines(), invoiceValue: 1194400, approved: 1194400, issueIds: [A, B] })
        expect([...shares]).toEqual([[A, 1114375], [B, 80025]])
        expect(formIssueShares(form(), [A, B]).get(A)).toBe(1114375)
    })

    it('splits untagged lines evenly, and everything when nothing is tagged', () => {
        const untagged = lines().map(l => ({ ...l, issueId: '' }))
        expect([...issueShares({ lines: untagged, invoiceValue: 1194400, approved: 1194400, issueIds: [A, B] }).values()]).toEqual([597200, 597200])
        const mixed = lines(); mixed[3].issueId = ''
        const shares = issueShares({ lines: mixed, invoiceValue: 1194400, approved: 1194400, issueIds: [A, B] })
        expect(shares.get(B)).toBe(40025)
        expect(shares.get(A) + shares.get(B)).toBe(1194400)
    })

    it('scales every share to a lower Approved Amount, and still adds up to the paisa', () => {
        const shares = issueShares({ lines: lines(), invoiceValue: 1194400, approved: 1000000, issueIds: [A, B] })
        expect(shares.get(A) + shares.get(B)).toBe(1000000)
        expect(shares.get(B)).toBe(67000) // 800.25 × 10000 ÷ 11944 = 670.00
        // three equal shares of ₹100: the odd paisa goes to the lowest id
        const three = issueShares({ lines: [], invoiceValue: 10000, approved: 10000, issueIds: ['c', 'a', 'b'] })
        expect([three.get('a'), three.get('b'), three.get('c')]).toEqual([3334, 3333, 3333])
    })

    it('counts a line tagged to a work item no longer on the card as untagged', () => {
        const shares = issueShares({ lines: lines(), invoiceValue: 1194400, approved: 1194400, issueIds: [A] })
        expect([...shares]).toEqual([[A, 1194400]])
    })

    it('has nothing to share without work items, a value or lines', () => {
        expect(issueShares({ lines: lines(), invoiceValue: 1194400, approved: 1194400, issueIds: [] })).toBeNull()
        expect(issueShares({ lines: lines(), invoiceValue: 0, approved: 0, issueIds: [A] })).toBeNull()
        expect(savedIssueShares({ approved_amount: 100, invoice_value: 100, invoice_lines: null }, [A])).toBeNull()
        const saved = { invoice_lines: linesToSaved(bill()), invoice_value: 11944, approved_amount: 11944 }
        expect(savedIssueShares(saved, [A, B]).get(B)).toBe(80025)
    })

    it('lists the lines billed to a work item for its card', () => {
        const billed = billedToIssue(bill(), A, l => `PRT · ${l.description}`)
        expect(billed.map(b => [b.type, b.label, b.quantity, b.total])).toEqual([
            ['part', 'PRT · Clutch Plate', '1', 537600],
            ['part', 'PRT · Pressure Plate', '1', 396800],
            ['labour', 'Clutch overhaul labour', null, 179950],
        ])
        expect(billedToIssue(bill(), 'nobody')).toEqual([])
    })
})

describe('scrapBlockLink', () => {
    it('links to the Scrap page searched for the part, only for a blocked line', async () => {
        const { scrapBlockLink } = await import('../invoiceLines')
        expect(scrapBlockLink({ hint: 'SCRAP_BLOCKS_LINE', details: '{"part_code": 57, "status": "sold"}' }))
            .toEqual({ href: '/scrap?q=PRT-57', label: 'View scrap' })
        expect(scrapBlockLink({ hint: 'SCRAP_BLOCKS_LINE', details: 'not json' }))
            .toEqual({ href: '/scrap', label: 'View scrap' })
        expect(scrapBlockLink({ hint: 'AMOUNT_MISMATCH', details: '{}' })).toBeNull()
        expect(scrapBlockLink(null)).toBeNull()
    })
})

// ── MAIN-234: the discount agreed with the vendor ─────────────────────────────
import { applyAgreed, discountPct, lineFinalPaise, savedFinalLines, spreadAgreed } from '../invoiceLines'
import { EMPTY_MVI_INVOICE_FORM } from '../../components/outsource-invoices/invoiceForm'

describe('a line\'s own discount', () => {
    it('is typed as ₹ or as %', () => {
        expect(discountPct('')).toBe(0)
        expect(discountPct('12.5')).toBe(12.5)
        expect(discountPct('101')).toBeNaN()
        const pct = changeLine(byRate({ quantity: '2', rate: '100' }), { discountPct: '10' })
        expect(pct.discountMode).toBe('pct')
        expect(linePaise(pct)).toEqual({ rate: 10000, discount: 2000, before: 18000, gst: 3240, total: 21240 })
        expect(changeLine(pct, { discount: '5' }).discountMode).toBe('amount')
        expect(lineErrors(changeLine(byRate({ rate: '100' }), { discountPct: 'x' })).discount).toBe('Not a % from 0 to 100')
    })
})

describe('the agreed discount', () => {
    it('comes off every line as the same % before GST, adding up exactly', () => {
        // ₹11,944.00 bill agreed down to ₹11,000.00: ₹944.00 off.
        const f = form({ approvedEntered: true, approvedAmount: '11000' })
        const { lines, ok } = applyAgreed(f)
        expect(ok).toBe(true)
        const finals = filledLines(lines).map(lineFinalPaise)
        const off = finals.reduce((t, x) => t + x.agreedTotal, 0)
        expect(off).toBe(94400)
        // lines + Round off = the Approved Amount, the Invoice Value
        expect(finals.reduce((t, x) => t + x.total, 0) + 50).toBe(1100000)
        // each line keeps its GST rate, within a paisa
        filledLines(lines).forEach((l, i) => expect(Math.abs(finals[i].gst - finals[i].before * Number(l.gstRate) / 100)).toBeLessThanOrEqual(1))
        // the same % before GST on every line but the last, which takes the leftover paise
        const pcts = finals.slice(0, -1).map(x => x.agreed / (x.before + x.agreed))
        pcts.forEach(p => expect(p).toBeCloseTo(pcts[0], 4))
        // its share is inside the line's discount
        expect(finals[0].discount).toBe(finals[0].agreed)
    })

    it('is nothing while Approved follows the bill, and refused above it', () => {
        expect(filledLines(applyAgreed(form()).lines).every(l => lineFinalPaise(l).agreed === 0)).toBe(true)
        expect(applyAgreed(form({ approvedEntered: true, approvedAmount: '12000' })).ok).toBe(false)
        expect(spreadAgreed([byRate({ rate: '1' })], 200)).toBeNull()
    })

    it('saves the lines after the discount, with Bill as printed, and opens them as printed', () => {
        const f = form({ approvedEntered: true, approvedAmount: '11000' })
        const row = invoiceFormToRow(f, { lines: true })
        expect(row).toMatchObject({ bill_amount: 11944, approved_amount: 11000, invoice_value: 11000, round_off: 0.5 })
        const sum = row.invoice_lines.reduce((t, l) => t + Math.round(l.total * 100), 0)
        expect(sum + 50).toBe(1100000)
        expect(row.invoice_lines.reduce((t, l) => t + Math.round(l.agreed_total * 100), 0)).toBe(94400)
        // Opened again: the lines read as printed, and the agreed discount comes back.
        const back = invoiceFormFromRow({ ...row, advance_amount: 5000 })
        expect(back).toMatchObject({ billAmount: '11944.00', approvedEntered: true })
        expect(linesTotalPaise(back.lines)).toBe(1194350)
        expect(invoiceTotals(back)).toMatchObject({ bill: 1194400, approved: 1100000, agreed: 94400 })
        expect(sameSavedLines(linesToSaved(applyAgreed(back).lines), row.invoice_lines)).toBe(true)
        // Read-only, they read as saved.
        expect(gstSummary(savedFinalLines(row.invoice_lines)).total.incl).toBe(1099950)
    })

    it('starts a new multi-vehicle invoice at Advance ₹0.00 and Approved', () => {
        expect(EMPTY_MVI_INVOICE_FORM).toMatchObject({ advanceAmount: '0.00', maintenancePaymentStatus: 'Approved', approvedEntered: false, paidBy: '', dateOfActivity: '' })
    })

    it('saves a multi-vehicle invoice\'s lines with their vehicles', () => {
        const lines = [byRate({ rate: '100', vehicles: ['k1', 'k2'] }), byRate({ rate: '50', allVehicles: true })]
        const saved = linesToSaved(lines, { vehicles: true })
        expect(saved[0]).toMatchObject({ vehicles: ['k1', 'k2'], issue_id: null })
        expect(saved[1]).toMatchObject({ all_vehicles: true })
        expect(lineErrors(byRate({ rate: '100' }), { vehicles: true }).vehicles).toBe('Pick the vehicles this line is for.')
        expect(lineErrors(byRate({ rate: '100', removedVehicle: 'KA51AH1042' }), { vehicles: true }).vehicles).toBe('Pick the vehicles this line is for — KA51AH1042 was removed.')
    })
})

describe('typing the agreed discount', () => {
    it('keeps the typed discount and works the Approved Amount out from the bill', () => {
        const f = form({ agreedEntered: true, agreedAmount: '944' })
        expect(invoiceTotals(f)).toMatchObject({ bill: 1194400, agreed: 94400, approved: 1100000, invoiceValue: 1100000 })
        // half typed: "9" is ₹9 off
        expect(invoiceTotals(form({ agreedEntered: true, agreedAmount: '9' })).approved).toBe(1193500)
        expect(resolveInvoiceForm(f).approvedAmount).toBe('11000.00')
    })
})

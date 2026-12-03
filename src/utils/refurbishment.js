import { invoiceTotal } from '../lib/invoiceDiscount'
import { toPaise } from './settlement'
import { partLabel } from './codeLabels'

/**
 * Line rules for recording a refurbishment (MAIN-123). The database enforces these too;
 * they are here so the form can say what is wrong before anything is sent.
 */

export const REFURBISHED_SUFFIX = ' (Refurbished)'

/** The catalog name the refurbished stock goes under. */
export function refurbishedName(name) {
    return name.endsWith(REFURBISHED_SUFFIX) ? name : `${name}${REFURBISHED_SUFFIX}`
}

const hasAtMostTwoDecimals = n => Math.abs(n * 100 - Math.round(n * 100)) < 1e-6

const rupees = paise => `₹${(paise / 100).toFixed(2)}`

/**
 * MAIN-187: a scrap item of a company other than Billed to is used through a transfer.
 * False until both are known.
 */
export const isScrapTransfer = (scrap, billedTo) => !!scrap && !!billedTo && scrap.company !== billedTo

/**
 * The transfer value must be below this, in paise: quantity × the part's latest cost per
 * unit incl. GST (`transfer_unit_cost`), rounded as record_refurbishment rounds it. Null
 * when the part has no price (it then cannot be transferred) or the quantity is not set.
 */
export function transferLimitPaise(scrap, quantity) {
    const unitCost = Number(scrap?.transfer_unit_cost)
    const qty = Number(quantity)
    if (!(unitCost > 0) || !(qty > 0)) return null
    return Math.round(qty * unitCost * 100)
}

/** Whether a transfer is impossible because the part has no purchase price. */
export const transferHasNoPrice = scrap => !(Number(scrap?.transfer_unit_cost) > 0)

/** What is wrong with a transfer line's value, or null. Mirrors record_refurbishment. */
export function transferValueError(line, scrap) {
    if (transferHasNoPrice(scrap)) return 'This part has no purchase price, so it cannot be transferred.'
    const raw = String(line.transfer_value ?? '').trim()
    const value = toPaise(raw)
    if (raw === '' || Number.isNaN(value) || !(value > 0)) return 'Enter a transfer value above ₹0.'
    const limit = transferLimitPaise(scrap, line.quantity)
    if (limit !== null && value >= limit) return `Must be less than ${rupees(limit)}, its purchase value.`
    return null
}

/**
 * The lines that take the other company's scrap, for the confirm popup: part, quantity,
 * unit, from which company and the value in paise.
 */
export function scrapTransfers(lines, scrapById, billedTo) {
    return lines
        .filter(l => !l.notFound && isScrapTransfer(scrapById[l.scrap_id], billedTo))
        .map(l => {
            const scrap = scrapById[l.scrap_id]
            return {
                part: partLabel(scrap.part_name_snapshot, scrap.part_code),
                quantity: Number(l.quantity),
                unit: scrap.unit_snapshot,
                from: scrap.company,
                paise: toPaise(l.transfer_value),
            }
        })
}

/**
 * The first thing wrong with these lines, or null.
 * @param lines form lines
 * @param scrapById scrap rows available at the invoice's workshop, keyed by id
 * @param billedTo the invoice's Billed to; a line of another company's scrap needs a
 *                 transfer value (MAIN-187)
 */
export function refurbishmentLinesError(lines, scrapById, billedTo) {
    if (lines.length === 0) return 'Add at least one refurbished part.'

    for (const line of lines) {
        if (line.notFound) {
            if (!line.original_part_id) return 'Choose the original part for every line that is not in the scrap list.'
            if (!line.comment.trim()) return 'A comment is required for a part that is not in the scrap list.'
        } else if (!line.scrap_id) {
            return 'Choose a scrap item for every line, or say it could not be found.'
        }

        const quantity = Number(line.quantity)
        if (line.quantity === '' || !(quantity > 0)) return 'Enter a quantity above zero for every line.'
        if (!hasAtMostTwoDecimals(quantity)) return 'Quantities can have at most two decimal places.'

        const scrap = line.notFound ? null : scrapById[line.scrap_id]
        if (!line.notFound && !scrap) return 'One of those scrap items is no longer in storage. Choose it again.'
        if (scrap && quantity > Number(scrap.quantity_snapshot)) {
            return `Only ${Number(scrap.quantity_snapshot)} ${scrap.unit_snapshot} of "${partLabel(scrap.part_name_snapshot, scrap.part_code)}" is in scrap.`
        }

        if (line.unit_price === '' || !(Number(line.unit_price) >= 0)) return 'Enter a unit price for every line.'

        if (isScrapTransfer(scrap, billedTo)) {
            const problem = transferValueError(line, scrap)
            if (problem) return `"${partLabel(scrap.part_name_snapshot, scrap.part_code)}": ${problem}`
        }
    }

    return null
}

/**
 * A form line as record_refurbishment expects it. `transfer` says the line takes the
 * other company's scrap, so its transfer value goes along (MAIN-187).
 */
export function toRefurbishmentLine(line, { transfer = false } = {}) {
    return {
        ...(line.notFound
            ? { original_part_id: line.original_part_id, comment: line.comment.trim() }
            : { scrap_inventory_id: line.scrap_id }),
        quantity: Number(line.quantity),
        unit_price: Number(line.unit_price),
        gst_rate: Number(line.gst_rate) || 0,
        ...(transfer ? { transfer_value: Number(line.transfer_value) } : {}),
    }
}

/**
 * MAIN-187: why the scrap list for Billed to is empty at this workshop when the other
 * company has some, e.g. "No NVS Travel Solutions Pvt Ltd scrap at Bannerghatta —
 * NVS Travels has 921 items." Null when Billed to has scrap or neither does.
 */
export function emptyScrapNotice({ ownCount, otherCount, billedToLabel, otherLabel, workshop }) {
    if (ownCount > 0 || otherCount === 0) return null
    const items = otherCount === 1 ? '1 item' : `${otherCount} items`
    return `No ${billedToLabel} scrap${workshop ? ` at ${workshop}` : ''} — ${otherLabel} has ${items}. They can be used through a transfer.`
}

/**
 * The parts must add up to the approved amount exactly, compared in paise. Null when they
 * do, or when the approved amount is blank or malformed — the invoice form reports that.
 */
export function approvedAmountError(lines, approvedAmount) {
    if (String(approvedAmount ?? '').trim() === '') return null
    const approved = toPaise(approvedAmount)
    if (Number.isNaN(approved)) return null
    const parts = Math.round(invoiceTotal(lines) * 100)
    if (parts === approved) return null
    return `The parts add up to ₹${(parts / 100).toFixed(2)}; the approved amount is ₹${(approved / 100).toFixed(2)}.`
}

/**
 * MAIN-187: "Transferred from NVS Travels · ₹540.02" for a refurbishment line that used the
 * other company's scrap, from its scrap_refurbishments row's `transfer` embed (an object,
 * or an array of one); null for any other line.
 */
export function scrapTransferNote(refurbishment, companyLabel) {
    const t = Array.isArray(refurbishment?.transfer) ? refurbishment.transfer[0] : refurbishment?.transfer
    if (!t) return null
    const amount = Number(t.amount).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
    return `Transferred from ${companyLabel(t.from_company)} · ₹${amount}`
}

/**
 * Where a refurbishment line's part came from (MAIN-130), from its scrap_refurbishments
 * row: the scrap row's job card or stock audit, or a part that was never in the scrap
 * list. The audit is named as auditRef names it.
 */
export function refurbishmentSource(refurbishment) {
    if (!refurbishment?.scrap_inventory_id) return { kind: 'not_in_scrap', label: 'Not in scrap list' }
    const jobCardNumber = refurbishment.scrap?.job_card?.job_card_number
    if (jobCardNumber != null) return { kind: 'job_card', label: `Job card #${jobCardNumber}`, jobCardNumber }
    const audit = refurbishment.scrap?.audit_line?.audit_item?.audit
    if (audit) return { kind: 'audit', label: `Stock audit AUD-${audit.audit_number ?? '?'}` }
    return { kind: 'unknown', label: '—' }
}

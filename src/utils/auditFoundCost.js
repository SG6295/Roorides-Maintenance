/**
 * Cost per unit (incl. GST) of stock found in a stock audit (MAIN-245).
 *
 * Every line whose difference is above 0 needs one before the audit can complete. The box
 * starts from what is saved, else the part's last price (latest purchase, else latest opening
 * price — `last_price`, from stock_audit_item_last_price), else empty. The database holds the
 * same rules (set_stock_audit_reasons, complete_stock_audit); keep the wording in step.
 */
import { formatDate } from './datetime'
import { rupees } from './jobCardValue'

export const FOUND_COST_LABEL = 'Cost per unit (incl. GST)'
export const COST_NOT_POSITIVE = 'Enter an amount above ₹0.'
export const COST_DECIMALS = 'Up to 2 decimal places.'
export const NO_PRICE_TEXT = 'No price recorded for this part yet — enter what one costs.'

const toPaise = v => Math.round(Number(v) * 100)

/** True for a line that adds stock, and so needs a cost. */
export const isFoundLine = item => Number(item?.variance ?? 0) > 0

/** What the box shows before anyone types: the saved cost, else the last price, else empty. */
export function initialCost(item) {
    if (item?.found_unit_cost !== null && item?.found_unit_cost !== undefined) {
        return String(Number(item.found_unit_cost))
    }
    const last = item?.last_price?.unit_cost
    return last !== null && last !== undefined ? String(Number(last)) : ''
}

/** The red text under the box, or null. An empty box has none — the count above the table says it. */
export function costError(text) {
    const s = String(text ?? '').trim()
    if (s === '') return null
    if (!/^(\d+\.?\d*|\.\d+)$/.test(s)) return COST_NOT_POSITIVE
    if (Number(s) <= 0) return COST_NOT_POSITIVE
    if (/\.\d{3,}$/.test(s)) return COST_DECIMALS
    return null
}

/** True while the box holds no usable cost. */
export const costMissing = text => String(text ?? '').trim() === '' || costError(text) !== null

/** The value sent to the database, or null for an empty or wrong box. */
export const costValue = text => (costMissing(text) ? null : Number(String(text).trim()))

/** Where the figure in the box came from, said beside it. */
export function costSourceText(item, text) {
    const last = item?.last_price
    const hasLast = last?.unit_cost !== null && last?.unit_cost !== undefined
    const typed = String(text ?? '').trim()

    if (!hasLast) {
        return typed === '' ? NO_PRICE_TEXT : 'Entered by you · no price recorded for this part yet.'
    }
    if (typed === '' || costError(typed) || toPaise(typed) !== toPaise(last.unit_cost)) {
        return `Entered by you · last price ${rupees(last.unit_cost)}`
    }
    if (last.source === 'purchase') {
        return `Last purchase PI-${last.purchase_number}, ${formatDate(last.invoice_date)}. Change it if it's wrong.`
    }
    return "Opening price — no purchase recorded. Change it if it's wrong."
}

/** "Enter a cost per unit for 2 found parts before completing." */
export function missingCostHint(count) {
    return `Enter a cost per unit for ${count} found part${count === 1 ? '' : 's'} before completing.`
}

/** How a completed audit's line was valued (MAIN-245, decision B1). */
export function valueBasis(item) {
    if (item?.variance_value === null || item?.variance_value === undefined) return ''
    return isFoundLine(item) ? 'Cost entered, incl. GST' : 'Latest purchase, before GST'
}

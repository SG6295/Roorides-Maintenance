/**
 * Has a multi-vehicle invoice changed since its Edit page was opened (MAIN-240)? The page
 * keeps the invoice's `updated_at` as it opened and sends it with Save as
 * `base_updated_at`; save_batch_service_invoice refuses a stale one (BATCH_CHANGED). This
 * says so earlier — every 30 s and when the exec comes back to the tab — so they stop
 * typing into a version that can't be saved.
 *
 * `fresh` is { updated_at, saved_by, saved_by_name, status, cancelled_at,
 * finance_payment_status, accepted_at }; `me` the signed-in user's id. Returns null, or
 * the box's message.
 */
import { istWhen } from './istClock'

const ACCEPTED = ['Accepted', 'GST reconciled & closed', 'GST not applicable & closed']
const REFRESH = 'Refresh the page to see the saved invoice, then make your changes again. What you changed here can\'t be saved.'

export function staleMessage({ label, base, fresh, me, now = new Date() }) {
    if (!fresh || !base) return null
    if (fresh.status === 'Cancelled') {
        return `${label} was cancelled ${istWhen(fresh.cancelled_at ?? fresh.updated_at, { now, on: true })}, after you opened it here, so it can no longer be edited. Refresh the page to see it.`
    }
    if (ACCEPTED.includes(fresh.finance_payment_status)) {
        const when = fresh.accepted_at ? ` ${istWhen(fresh.accepted_at, { now, on: true })}` : ''
        return `Finance accepted ${label}${when}, so it can no longer be edited. Refresh the page to see it.`
    }
    if (fresh.updated_at === base) return null
    const when = istWhen(fresh.updated_at, { now, on: true })
    if (fresh.saved_by && fresh.saved_by === me) return `You saved ${label} ${when} in another tab, after you opened it here. ${REFRESH}`
    if (fresh.saved_by_name) return `${fresh.saved_by_name} saved ${label} ${when}, after you opened it here. ${REFRESH}`
    return `${label} was saved again ${when}, after you opened it here. ${REFRESH}`
}

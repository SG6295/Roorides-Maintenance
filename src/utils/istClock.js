/**
 * "4:10 pm" or "17 Dec at 4:10 pm" in Indian time, whatever the browser's zone — the
 * wording save_batch_service_invoice's BATCH_CHANGED message uses too (MAIN-239, MAIN-240).
 * `on` puts "on " before a day ("saved on 17 Dec at 4:10 pm").
 */
const DAY = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short' })
const KEY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' })
const TIME = new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit', hour12: true })

export function istWhen(value, { now = new Date(), on = false, today = '' } = {}) {
    const d = value instanceof Date ? value : new Date(value)
    if (Number.isNaN(d.getTime())) return ''
    const time = TIME.format(d).replace(/\s?([AP])M$/, (_, x) => ` ${x.toLowerCase()}m`)
    if (KEY.format(d) === KEY.format(now)) return `${today}at ${time}`
    return `${on ? 'on ' : ''}${DAY.format(d)} at ${time}`
}

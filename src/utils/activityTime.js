/**
 * A multi-vehicle invoice's Time of Activity (MAIN-226): when the work was done, beside
 * its Date of Activity. Every work item the invoice raises is completed at that date and
 * time. save_batch_service_invoice holds the same rules: required, as hours and minutes,
 * and the date and time together never later than now in Indian time.
 */

export const ACTIVITY_TIME_HINT = 'Every work item this invoice raises is completed at this time.'
export const NOT_RECORDED = 'Not recorded'

const IST_NOW = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
})

/** Now in India as 'YYYY-MM-DD' and 'HH:MM' — whatever the browser's own time zone. */
export function istNow(date = new Date()) {
    const p = Object.fromEntries(IST_NOW.formatToParts(date).map(x => [x.type, x.value]))
    return { day: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` }
}

const TIME = /^([01]\d|2[0-3]):[0-5]\d(:00)?$/

/** A saved time ('10:30:00') as the box and the page show it ('10:30'); '' when none. */
export const timeFromRow = value => (value ? String(value).slice(0, 5) : '')

/**
 * The box's message, or null. `date` is the Date of Activity ('YYYY-MM-DD'), `time` the
 * box ('HH:MM'). A missing date is the date box's own message, not this one's.
 */
export function activityTimeError(date, time, now = new Date()) {
    if (!time || !TIME.test(time)) return 'Required'
    if (!date) return null
    const n = istNow(now)
    if (date > n.day || (date === n.day && time.slice(0, 5) > n.time)) return 'Cannot be in the future'
    return null
}

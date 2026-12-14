import { Link } from 'react-router-dom'
import { batchPath } from '../../utils/batchNumber'
import { sourceTag } from '../../utils/batchRaise'

/**
 * "From MVI-12" on a ticket or job card the app raised from a multi-vehicle invoice
 * (MAIN-223). Opens the invoice for those who can read it (exec, super admin, finance);
 * supervisors, who can't open invoices, see it as plain text. Nothing for a record raised
 * by hand.
 */
export default function SourceBadge({ batchNumber, canOpen = false, className = '' }) {
    const label = sourceTag(batchNumber)
    if (!label) return null
    const style = `inline-flex items-center px-2.5 py-0.5 rounded-md text-xs font-semibold bg-indigo-50 text-indigo-700 border border-indigo-200 ${className}`
    return canOpen
        ? <Link to={batchPath(batchNumber)} className={`${style} hover:bg-indigo-100`} title="Open the multi-vehicle invoice">{label}</Link>
        : <span className={style} title="Raised from a multi-vehicle invoice">{label}</span>
}

/**
 * The Source column of the Tickets, Issues and Job Cards lists (MAIN-223): "MVI-12" for a
 * record raised from a multi-vehicle invoice, "Raised by hand" otherwise.
 */
export function SourceCell({ batchNumber }) {
    return batchNumber
        ? <span className="inline-flex px-2 py-0.5 rounded-md text-xs font-semibold bg-indigo-50 text-indigo-700 border border-indigo-200">MVI-{batchNumber}</span>
        : <span className="text-gray-600">Raised by hand</span>
}

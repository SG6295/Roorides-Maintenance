import { Link } from 'react-router-dom'
import { formatAs, toDate } from '../../utils/datetime'
import SLATimer from '../shared/SLATimer'
import { sourceTag } from '../../utils/batchRaise'

export default function TicketCard({ ticket, currentDate }) {
    // The deadline is read, not computed. It used to be built here with addDays() — plain
    // 24-hour days — while the database judged the same SLA in working days, so across a
    // weekend the badge could show breached while the stored verdict said Adhered. The
    // database now stamps tickets.acceptance_sla_end_date and owns the definition (MAIN-45).
    const acceptanceDeadline = ticket.status === 'New'
        ? toDate(ticket.acceptance_sla_end_date)
        : null

    return (
        <Link
            to={`/tickets/${ticket.ticket_number}`}
            className="block bg-white rounded-lg shadow border border-gray-200 card-hover p-4 sm:p-5 active:scale-[0.99] transition-transform relative"
        >
            {/* SLA Timer - Absolute Top Right. A ticket raised from a multi-vehicle invoice
                has no SLA, so its tag sits there instead (MAIN-223). */}
            <div className="absolute top-4 right-4">
                {ticket.source_batch_number ? (
                    <span className="inline-flex px-2.5 py-0.5 rounded-md text-xs font-semibold bg-indigo-50 text-indigo-700 border border-indigo-200">
                        {sourceTag(ticket.source_batch_number)}
                    </span>
                ) : (
                    <SLABadge
                        ticket={ticket}
                        currentDate={currentDate}
                        acceptanceDeadline={acceptanceDeadline}
                    />
                )}
            </div>

            <div className="flex flex-col sm:flex-row justify-between items-start gap-4 mb-3">
                <div className="flex-1 min-w-0 pr-24 w-full">
                    <div className="flex items-center gap-2 mb-2 flex-wrap">
                        <span className="font-semibold text-gray-900 text-base">
                            #{ticket.ticket_number}
                        </span>
                        <StatusBadge status={ticket.status} />
                    </div>
                    <h3 className="text-lg font-semibold text-gray-900 mb-2">
                        {ticket.vehicle_number}
                    </h3>
                    <p className="text-sm text-gray-600 line-clamp-2 leading-relaxed">
                        {ticket.initial_remarks || ticket.complaint}
                    </p>
                </div>
            </div>

            <div className="flex flex-wrap gap-2 text-xs text-gray-600 mt-2 sm:mt-4 pt-3 border-t border-gray-200">
                <span className="bg-gray-100 px-2.5 py-1.5 rounded font-medium">
                    {ticket.site}
                </span>
                <div className="ml-auto text-right">
                    <div className="text-gray-900 font-medium mb-0.5">
                        {ticket.supervisor_name}
                    </div>
                    <div className="text-gray-500">
                        {formatAs(ticket.created_at, 'MMM d, yyyy h:mm a')}
                    </div>
                </div>
            </div>
        </Link>
    )
}

export function StatusBadge({ status }) {
    const colors = {
        'New': 'bg-yellow-100 text-yellow-800',
        'Accepted': 'bg-blue-100 text-blue-800',
        'Work In Progress': 'bg-purple-100 text-purple-800',
        'Resolved': 'bg-green-100 text-green-800',
        'Closed': 'bg-gray-100 text-gray-800',
        'Rejected': 'bg-red-100 text-red-800',
    }

    return (
        <span className={`text-xs px-2 py-0.5 rounded ${colors[status] || 'bg-gray-100 text-gray-800'}`}>
            {status}
        </span>
    )
}

// Also the SLA column of the Tickets table (MAIN-151), so card and table can't disagree.
export function SLABadge({ ticket, currentDate, acceptanceDeadline }) {
    // MAIN-223: raised from a multi-vehicle invoice after the work — it has no SLA, said so.
    if (ticket.source_batch_number) {
        return (
            <span className="inline-flex px-2 py-0.5 rounded border border-gray-300 text-xs text-gray-600" title="Raised from a multi-vehicle invoice after the work was done, so it has no SLA">
                Not applicable
            </span>
        )
    }
    if (ticket.status === 'New' && acceptanceDeadline) {
        return <SLATimer targetDate={acceptanceDeadline} currentDate={currentDate} />
    }

    // A finished ticket has nothing left to count down to. Counting on past the deadline
    // made work finished on time read as overdue (MAIN-134), so show the stored verdict
    // instead. A past Rejected ticket that had issues is judged at its rejection time; one
    // without issues is Not applicable and shows nothing (MAIN-135).
    if (['Resolved', 'Closed', 'Rejected'].includes(ticket.status)) {
        return <SLAVerdict status={ticket.overall_sla_status} />
    }

    // Tickets from before the timestamptz migration carry no deadline and a verdict of NA
    // (MAIN-45): there is nothing to count down to, so show nothing rather than a zero.
    if (ticket.final_sla_end_date) {
        return <SLATimer targetDate={ticket.final_sla_end_date} currentDate={currentDate} />
    }

    return null
}

// Only a judged ticket gets a chip; Pending and NA show nothing.
function SLAVerdict({ status }) {
    if (status !== 'Adhered' && status !== 'Violated') return null

    const adhered = status === 'Adhered'
    return (
        <span className={`text-xs font-medium px-2 py-0.5 rounded border ${adhered
            ? 'bg-green-50 text-green-700 border-green-200'
            : 'bg-red-50 text-red-700 border-red-200'}`}
        >
            SLA {status}
        </span>
    )
}

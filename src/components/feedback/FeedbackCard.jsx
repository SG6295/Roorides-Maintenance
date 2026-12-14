import { Link } from 'react-router-dom'
import IssueFeedback from './IssueFeedback'
import { issuesLeftText, istDay, cardSourceText } from '../../utils/feedbackPending'

// One ticket on Feedback pending (MAIN-221).
export default function FeedbackCard({ card, closed, onRate, savingIssueId }) {
    const left = card.issues.filter(i => !i.rating).length
    return (
        <div className="bg-white rounded-xl shadow-sm border border-gray-100 p-4 flex flex-col gap-3.5">
            {closed && (
                <div role="status" className="bg-green-100 text-green-800 rounded-lg px-3 py-2.5 text-sm font-semibold">
                    Thank you. Ticket {card.ticket_number} is closed. Next ticket coming up…
                </div>
            )}
            <div className="flex flex-col gap-1">
                <div className="flex items-center justify-between gap-2">
                    <span className="text-lg font-bold text-gray-900">Ticket {card.ticket_number}</span>
                    <span className="text-[13px] font-semibold bg-gray-100 text-gray-700 px-2.5 py-0.5 rounded-full">{card.site}</span>
                </div>
                <span className="text-base font-semibold tracking-wide text-gray-900">{card.vehicle_number}</span>
                <span className="text-[13px] text-gray-600">Raised {istDay(card.raised_at)} · Resolved {istDay(card.resolved_at)}</span>
                {cardSourceText(card) && (
                    <span className="text-[13px] text-indigo-700 bg-indigo-50 border border-indigo-200 rounded-md px-2 py-1 mt-1">
                        {cardSourceText(card)}
                    </span>
                )}
                <div className="flex items-center justify-between mt-0.5">
                    <span className="text-[13px] text-gray-600">{issuesLeftText(left)}</span>
                    <Link to={`/tickets/${card.ticket_number}`} className="min-h-[44px] flex items-center text-sm font-medium text-blue-600">
                        Open ticket ›
                    </Link>
                </div>
            </div>
            {card.issues.map(issue => (
                <IssueFeedback
                    key={issue.id}
                    issue={issue}
                    saving={savingIssueId === issue.id}
                    onSubmit={(form, opts) => onRate(card, issue, form, opts)}
                />
            ))}
        </div>
    )
}

import { useState, useMemo } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { formatAs, formatDate } from '../utils/datetime'
import { istDayOf, istToday } from '../utils/maintenanceCost'
import { supabase } from '../lib/supabase'
import { fetchAllRowsTogether } from '../utils/fetchAllRows'
import Navigation from '../components/shared/Navigation'
import { useUpdateIssue } from '../hooks/useIssues'
import { useAuth } from '../hooks/useAuth'
import FeedbackModal from '../components/tickets/FeedbackModal'
import { useToast } from '../hooks/useFeedback'
import { useUnknownVehicleNumbers } from '../hooks/useVehicleCompany'
import { ratingAccess, ratingTitle, ratingUpdates } from '../utils/rating'
import DateRangeFilter from '../components/tickets/DateRangeFilter'
import { useLocalList } from '../hooks/useLocalList'
import SourceBadge from '../components/shared/SourceBadge'
import { sourceLabel } from '../utils/batchRaise'
import DataTable, { ActiveFilters, ListSearch } from '../components/shared/table/DataTable'

const SMILEYS = [
    { value: 'Good', emoji: '😊', activeColor: 'text-green-500', label: 'Good' },
    { value: 'Ok', emoji: '😐', activeColor: 'text-yellow-500', label: 'Ok' },
    { value: 'Bad', emoji: '☹️', activeColor: 'text-red-500', label: 'Bad' }
]

function ReportFeedbackSmileys({ issue, userProfile, blocked, onRatingClick, isUpdating }) {
    const [hoveredSmiley, setHoveredSmiley] = useState(null)
    const hasRating = issue.rating !== null && issue.rating !== undefined
    // A supervisor of the ticket's site, or a super admin (MAIN-217).
    const { canRate, reason } = ratingAccess({ issue, site: issue.ticket?.site, userProfile, blocked })

    if (!canRate) {
        return (
            <div className="flex items-center gap-1">
                {SMILEYS.map((s) => (
                    <span
                        key={s.value}
                        className={`text-lg transition-all ${hasRating && issue.rating === s.value
                            ? s.activeColor
                            : 'grayscale opacity-40 cursor-not-allowed'
                            }`}
                        title={hasRating && issue.rating === s.value ? ratingTitle(s.label, issue) : reason}
                    >
                        {s.emoji}
                    </span>
                ))}
            </div>
        )
    }

    return (
        <div className="flex items-center gap-1">
            {SMILEYS.map((s) => (
                <button
                    key={s.value}
                    onClick={() => onRatingClick(issue)}
                    onMouseEnter={() => setHoveredSmiley(s.value)}
                    onMouseLeave={() => setHoveredSmiley(null)}
                    disabled={isUpdating}
                    className={`text-lg transition-all duration-150 hover:scale-125 cursor-pointer disabled:opacity-50 ${hasRating && issue.rating === s.value
                        ? s.activeColor
                        : hoveredSmiley === s.value
                            ? s.activeColor
                            : hasRating
                                ? 'grayscale opacity-30 hover:grayscale-0 hover:opacity-100'
                                : 'grayscale opacity-50 hover:grayscale-0 hover:opacity-100'
                        }`}
                    title={hasRating
                        ? (issue.rating === s.value ? `${ratingTitle(s.label, issue)} · Click to edit rating` : 'Click to edit rating')
                        : `Click to rate as ${s.label}`}
                >
                    {s.emoji}
                </button>
            ))}
        </div>
    )
}

const EMPTY = []
const NOT_RATED = 'Not rated'
const RATING_LABEL = Object.fromEntries(SMILEYS.map(s => [s.value, `${s.emoji} ${s.label}`]))

/** This month in India, as the list opens (MAIN-189), like Issues. */
function currentIstMonth() {
    const today = istToday()
    const [y, m] = today.split('-').map(Number)
    const last = new Date(Date.UTC(y, m, 0)).getUTCDate()
    const mm = String(m).padStart(2, '0')
    return { from: `${y}-${mm}-01`, to: `${y}-${mm}-${String(last).padStart(2, '0')}` }
}

// Sorted and filtered in the browser (MAIN-189). The date range box and both date columns
// use the Indian day: created_at and rated_at are zone-less UTC.
const OPTIONS = {
    fields: {
        issue_number: r => r.issue_number,
        vehicle: r => r.ticket?.vehicle_number,
        site: r => r.ticket?.site,
        ticket: r => r.ticket?.ticket_number,
        creator: r => r.ticket?.supervisor_id,
        rating: r => r.rating ?? NOT_RATED,
        created_on: r => istDayOf(r.created_at),
        rated_on: r => istDayOf(r.rated_at),
        rated_by: r => r.rated_by_name,
        source: r => sourceLabel(r.ticket?.source_batch_number),
    },
    search: r => [r.issue_number, r.description, r.ticket?.vehicle_number, r.ticket?.ticket_number, r.rating_remarks, r.rated_by_name,
        r.ticket?.source_batch_number ? `MVI-${r.ticket.source_batch_number}` : null],
    dateField: r => istDayOf(r.created_at),
}

export default function FeedbackReport() {
    const { userProfile } = useAuth()
    const queryClient = useQueryClient()
    const updateIssue = useUpdateIssue()
    const toast = useToast()
    const { data: unknownVehicles } = useUnknownVehicleNumbers()

    const defaults = useMemo(() => ({ sort: 'created_at', dir: 'desc', ...currentIstMonth() }), [])
    const [modalOpen, setModalOpen] = useState(false)
    const [selectedIssue, setSelectedIssue] = useState(null)

    const { data, isLoading } = useQuery({
        queryKey: ['feedback-report'],
        // Batched: Done issues outgrew the API's 1,000-row cap (MAIN-83); every batch is
        // requested at once after a count, so ~5 batches cost one round trip (MAIN-227).
        queryFn: () => fetchAllRowsTogether(() => supabase
            .from('issues')
            .select(`
                id, issue_number, description, category, severity, status,
                created_at, rating, rating_remarks, rated_at, rated_by_name, ticket_id,
                ticket:ticket_id (
                    ticket_number, vehicle_number, site, supervisor_id, source_batch_number
                )
            `)
            .eq('status', 'Done')
            .order('created_at', { ascending: false })
            .order('id'),
        async () => {
            const { count, error } = await supabase
                .from('issues')
                .select('id', { count: 'exact', head: true })
                .eq('status', 'Done')
            if (error) throw error
            return count ?? 0
        })
    })
    const local = useLocalList(data ?? EMPTY, defaults, OPTIONS)
    const { list } = local

    const handleRatingClick = (issue) => { setSelectedIssue(issue); setModalOpen(true) }

    const handleRatingSubmit = (form) => {
        if (!selectedIssue) return
        updateIssue.mutate({
            id: selectedIssue.id,
            updates: ratingUpdates(form),
            userId: userProfile?.id,
            oldData: selectedIssue
        }, {
            onSuccess: () => {
                queryClient.invalidateQueries({ queryKey: ['feedback-report'] })
                toast.success(form.rating ? 'Rating saved' : 'Rating removed')
                setModalOpen(false)
                setSelectedIssue(null)
            },
            onError: (e) => toast.error(e.message || 'Failed to save the rating'),
        })
    }

    const columns = [
        { key: 'issue_number', label: 'Issue ID', sortKey: 'issue_number', render: r => <span className="font-medium text-gray-700">{r.issue_number}</span> },
        { key: 'vehicle', label: 'Vehicle', sortKey: 'vehicle', filter: 'values', render: r => <span className="font-semibold text-gray-900">{r.ticket?.vehicle_number || '-'}</span> },
        { key: 'site', label: 'Site', sortKey: 'site', filter: 'values', render: r => <span className="text-gray-700">{r.ticket?.site || '-'}</span> },
        {
            key: 'description', label: 'Description', cellClassName: 'max-w-xs truncate',
            render: r => <span className="text-gray-700" title={r.description}>{r.description}</span>,
        },
        { key: 'category', label: 'Category', sortKey: 'category', filter: 'values', render: r => <span className="text-gray-600">{r.category}</span> },
        {
            key: 'severity', label: 'Severity', sortKey: 'severity', filter: 'values',
            render: r => (
                <span className={`px-2 py-0.5 rounded-full text-xs font-medium ${r.severity === 'Major' ? 'bg-orange-100 text-orange-800' : 'bg-gray-100 text-gray-600'}`}>
                    {r.severity}
                </span>
            ),
        },
        {
            key: 'created', label: 'Created Date', sortKey: 'created_at', filter: 'date', filterKey: 'created_on',
            formatValue: d => formatDate(d),
            render: r => <span className="text-gray-600">{r.created_at ? formatAs(r.created_at, 'MMM d, yyyy') : '-'}</span>,
        },
        {
            key: 'ticket', label: 'Ticket', sortKey: 'ticket',
            render: r => (
                <Link to={`/tickets/${r.ticket?.ticket_number}`} className="text-blue-600 hover:underline font-medium">
                    #{r.ticket?.ticket_number}
                </Link>
            ),
        },
        {
            // MAIN-223: raised by hand, or by the app from a multi-vehicle invoice.
            key: 'source', label: 'Source', sortKey: 'source', filter: 'values',
            render: r => r.ticket?.source_batch_number
                ? <SourceBadge batchNumber={r.ticket.source_batch_number} canOpen={['maintenance_exec', 'super_admin', 'finance'].includes(userProfile?.role)} />
                : <span className="text-gray-600">Raised by hand</span>,
        },
        { key: 'creator', label: 'Ticket Creator', sortKey: 'creator', filter: 'values', render: r => <span className="text-gray-700">{r.ticket?.supervisor_id || '-'}</span> },
        {
            key: 'rating', label: 'Rating', sortKey: 'rating', filter: 'values',
            formatValue: v => RATING_LABEL[v] || v,
            render: r => (
                <ReportFeedbackSmileys
                    issue={r}
                    userProfile={userProfile}
                    blocked={!!unknownVehicles?.has(r.ticket?.vehicle_number)}
                    onRatingClick={handleRatingClick}
                    isUpdating={updateIssue.isPending}
                />
            ),
        },
        {
            key: 'rating_remarks', label: 'Comment', cellClassName: 'max-w-xs truncate',
            render: r => <span className="text-gray-600" title={r.rating_remarks || ''}>{r.rating_remarks || '-'}</span>,
        },
        {
            key: 'rated', label: 'Rating Date', sortKey: 'rated_at', filter: 'date', filterKey: 'rated_on',
            formatValue: d => formatDate(d),
            render: r => <span className="text-gray-600">{r.rated_at ? formatAs(r.rated_at, 'MMM d, yyyy') : '-'}</span>,
        },
        {
            // Who gave the rating (MAIN-217): any supervisor of the site, or a super admin.
            key: 'rated_by', label: 'Rated by', sortKey: 'rated_by', filter: 'values', blankLabel: 'Not rated',
            render: r => <span className="text-gray-700">{r.rated_by_name || '-'}</span>,
        },
    ]

    return (
        <div className="min-h-screen bg-gray-50">
            <Navigation breadcrumbs={[{ label: 'Feedback Report' }]} />

            {/* Header */}
            <div className="bg-white border-b">
                <div className="px-4 sm:px-6 py-4 flex flex-col gap-3">
                    <div>
                        <h1 className="text-2xl font-bold text-gray-900">Feedback Report</h1>
                        <p className="text-sm text-gray-600 mt-0.5">
                            {local.total} record{local.total !== 1 ? 's' : ''}
                        </p>
                    </div>
                    <div className="flex flex-wrap gap-2 items-center">
                        <DateRangeFilter dateRange={{ start: list.state.from, end: list.state.to }} onDateRangeChange={list.setDateRange} />
                        <ListSearch list={list} placeholder="Search issue, description, vehicle, ticket or comment…" />
                    </div>
                </div>
            </div>

            <div className="px-4 sm:px-6 py-6 space-y-4">
                <ActiveFilters list={list} columns={columns} defaults={local.defaults} />
                <DataTable
                    list={list}
                    columns={columns}
                    rows={local.rows}
                    total={local.total}
                    loading={isLoading}
                    emptyText="No feedback records found"
                />
            </div>

            <FeedbackModal
                isOpen={modalOpen}
                onClose={() => { setModalOpen(false); setSelectedIssue(null) }}
                onSubmit={handleRatingSubmit}
                isLoading={updateIssue.isPending}
                issueDescription={selectedIssue?.description || ''}
                issueNumber={selectedIssue?.issue_number}
                initialRating={selectedIssue?.rating}
                initialRemarks={selectedIssue?.rating_remarks}
            />
        </div>
    )
}

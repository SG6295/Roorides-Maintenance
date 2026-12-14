import { useEffect, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import Navigation from '../components/shared/Navigation'
import FeedbackCard from '../components/feedback/FeedbackCard'
import { useAuth } from '../hooks/useAuth'
import { useToast } from '../hooks/useFeedback'
import { useUpdateIssue } from '../hooks/useIssues'
import { useFeedbackPendingCards } from '../hooks/useFeedbackPending'
import { ratingUpdates } from '../utils/rating'
import {
    deckPosition, swipeDirection, headerCountText, olderQuestion, emptyText,
} from '../utils/feedbackPending'

const CLOSED_MS = 1800

// Feedback pending (MAIN-221): supervisors (their sites) and super admin (every site) rate
// resolved tickets one card at a time, on a phone. Newest resolved first; after the last ticket
// from the last 30 days the page asks before showing older ones. The site, whether older tickets
// are shown and the card number live in the address, so Open ticket and Back return to the card.
export default function FeedbackPending() {
    const { userProfile } = useAuth()
    const toast = useToast()
    const updateIssue = useUpdateIssue()
    const [params, setParams] = useSearchParams()
    const site = params.get('site') || null
    const showOlder = params.get('older') === '1'
    const idx = Math.max(0, Number(params.get('card') || 1) - 1) || 0

    const [closedCard, setClosedCard] = useState(null) // the card just closed, held for a moment
    const [savingIssueId, setSavingIssueId] = useState(null)
    // Ratings saved here, shown at once rather than after the cards reload.
    const [ratedHere, setRatedHere] = useState({})
    const closedTimer = useRef(null)
    const swipe = useRef(null)
    const pickedSite = useRef(null)

    const recentQ = useFeedbackPendingCards({ site, older: false })
    const olderQ = useFeedbackPendingCards({ site, older: true, enabled: showOlder })

    const head = recentQ.data?.pages?.[0]
    const recentCount = head?.recent_count ?? 0
    const olderCount = head?.older_count ?? 0
    const recentCards = recentQ.data?.pages.flatMap(p => p.cards) ?? []
    const olderCards = olderQ.data?.pages.flatMap(p => p.cards) ?? []

    const pos = deckPosition({ idx, recentCount, olderCount, showOlder })
    const inRecent = pos.at < recentCount
    const q = inRecent ? recentQ : olderQ
    const loaded = inRecent ? recentCards : olderCards
    const local = inRecent ? pos.at : pos.at - recentCount
    const card = pos.onEnd ? null : loaded[local] ?? null

    // Load the next ten when the supervisor nears the end of what is loaded.
    useEffect(() => {
        if (!pos.onEnd && local >= loaded.length - 2 && q.hasNextPage && !q.isFetchingNextPage) q.fetchNextPage()
    }, [pos.onEnd, local, loaded.length, q])

    useEffect(() => () => clearTimeout(closedTimer.current), [])

    // The picked site may sit far along the row of site buttons: keep it in view.
    const siteCount = recentQ.data?.pages?.[0]?.sites?.length ?? 0
    useEffect(() => {
        pickedSite.current?.scrollIntoView({ block: 'nearest', inline: 'center' })
    }, [site, siteCount])

    const setView = (next) => {
        setParams(prev => {
            const p = new URLSearchParams(prev)
            const apply = (key, value) => (value === null || value === undefined || value === '' ? p.delete(key) : p.set(key, value))
            if ('site' in next) apply('site', next.site)
            if ('older' in next) apply('older', next.older ? '1' : null)
            if ('card' in next) apply('card', next.card > 0 ? String(next.card + 1) : null)
            return p
        }, { replace: true })
    }

    const go = (d) => {
        clearTimeout(closedTimer.current)
        setClosedCard(null)
        setView({ card: Math.max(0, Math.min(pos.total, pos.at + d)) })
        window.scrollTo({ top: 0 })
    }

    const pickSite = (name) => {
        clearTimeout(closedTimer.current)
        setClosedCard(null)
        setView({ site: name, older: false, card: 0 })
    }

    const rate = (theCard, issue, form, { onSuccess } = {}) => {
        setSavingIssueId(issue.id)
        updateIssue.mutate({
            id: issue.id,
            updates: ratingUpdates(form),
            userId: userProfile?.id,
            oldData: issue,
        }, {
            onSuccess: () => {
                onSuccess?.()
                setRatedHere(r => ({ ...r, [issue.id]: form }))
                const issues = theCard.issues.map(i => (i.id === issue.id ? { ...i, ...form } : i))
                if (issues.every(i => i.rating)) {
                    // Rating the last issue closed the ticket: thank them, then the next card.
                    // The thank-you line sits at the top of the card, out of view of a supervisor
                    // who has just tapped Submit at the bottom: bring it into view.
                    setClosedCard({ ...theCard, issues })
                    window.scrollTo({ top: 0, behavior: 'smooth' })
                    clearTimeout(closedTimer.current)
                    closedTimer.current = setTimeout(() => {
                        setClosedCard(null)
                        window.scrollTo({ top: 0 })
                    }, CLOSED_MS)
                } else {
                    toast.success(form.rating ? 'Rating saved' : 'Rating removed')
                }
            },
            onError: (e) => toast.error(e.message || 'Failed to save the rating'),
            onSettled: () => setSavingIssueId(null),
        })
    }

    // A clear sideways swipe moves between cards; never while a comment is being typed.
    const onPointerDown = (e) => {
        const typing = e.target.closest?.('textarea, input') || document.activeElement?.tagName === 'TEXTAREA'
        swipe.current = typing ? null : { x: e.clientX, y: e.clientY }
    }
    const onPointerUp = (e) => {
        if (!swipe.current) return
        const d = swipeDirection(e.clientX - swipe.current.x, e.clientY - swipe.current.y)
        swipe.current = null
        if (d && (d > 0 ? pos.canNext : pos.canPrev)) go(d)
    }

    const base = closedCard ?? card
    const shown = base && { ...base, issues: base.issues.map(i => (ratedHere[i.id] ? { ...i, ...ratedHere[i.id] } : i)) }
    const loading = recentQ.isLoading || (!pos.onEnd && !shown)
    const error = recentQ.error || (showOlder && olderQ.error)
    const sites = head?.sites ?? []

    return (
        <div className="min-h-screen bg-gray-50">
            <Navigation breadcrumbs={[{ label: 'Feedback pending' }]} />

            <div className="max-w-xl mx-auto pb-28">
                <div className="bg-white border-b border-gray-200 px-4 pt-3 pb-3 flex flex-col gap-2.5">
                    <div className="flex items-center gap-1">
                        <Link to="/dashboard" aria-label="Back to dashboard" className="-ml-2 w-11 h-11 rounded-full flex items-center justify-center hover:bg-gray-100">
                            <Chevron d="M15 18l-6-6 6-6" />
                        </Link>
                        <div>
                            <h1 className="text-xl font-bold text-gray-900">Feedback pending</h1>
                            <p className="text-[13px] text-gray-600">{recentQ.isLoading ? 'Loading…' : headerCountText(recentCount, olderCount, showOlder)}</p>
                        </div>
                    </div>
                    {head?.multi_site && sites.length > 0 && (
                        <div className="flex gap-2 overflow-x-auto -mx-1 px-1 pb-1">
                            {[{ name: null, label: 'All sites' }, ...sites.map(s => ({ name: s.name, label: s.name }))].map(s => {
                                const on = site === s.name
                                return (
                                    <button
                                        key={s.label}
                                        ref={on ? pickedSite : undefined}
                                        type="button"
                                        aria-pressed={on}
                                        onClick={() => pickSite(s.name)}
                                        className={`flex-none h-11 px-4 rounded-full text-sm font-medium border ${on ? 'border-blue-600 bg-blue-50 text-blue-700' : 'border-gray-300 bg-white text-gray-700'}`}
                                    >
                                        {s.label}
                                    </button>
                                )
                            })}
                        </div>
                    )}
                </div>

                <div className="p-3" style={{ touchAction: 'pan-y' }} onPointerDown={onPointerDown} onPointerUp={onPointerUp}>
                    {error && (
                        <div className="bg-red-50 text-red-800 rounded-lg px-3 py-3 text-sm">
                            Could not load the tickets waiting for feedback: {error.message}
                        </div>
                    )}

                    {!error && loading && (
                        <div className="bg-white rounded-xl shadow-sm p-6 text-center text-sm text-gray-600">Loading tickets…</div>
                    )}

                    {!error && !loading && shown && (
                        <FeedbackCard
                            key={shown.id}
                            card={shown}
                            closed={closedCard?.id === shown.id}
                            onRate={rate}
                            savingIssueId={savingIssueId}
                        />
                    )}

                    {!error && !loading && !shown && pos.pause && (
                        <EndCard title="That's every ticket from the last 30 days" text={olderQuestion(olderCount)}>
                            <button
                                type="button"
                                onClick={() => setView({ older: true, card: recentCount })}
                                className="w-full h-12 rounded-lg bg-blue-600 text-white text-[15px] font-semibold"
                            >
                                Show older tickets
                            </button>
                            <Link to="/dashboard" className="w-full h-12 rounded-lg border border-gray-300 bg-white text-gray-700 text-[15px] font-medium flex items-center justify-center">
                                Not now
                            </Link>
                        </EndCard>
                    )}

                    {!error && !loading && !shown && pos.empty && (
                        <EndCard title="No feedback pending" text={emptyText(site)}>
                            <Link to="/dashboard" className="w-full h-12 rounded-lg border border-gray-300 bg-white text-gray-700 text-[15px] font-medium flex items-center justify-center">
                                Back to dashboard
                            </Link>
                        </EndCard>
                    )}
                </div>
            </div>

            <div className="fixed bottom-0 inset-x-0 bg-white border-t border-gray-200 z-10">
                <div className="max-w-xl mx-auto px-3 py-2.5 flex items-center gap-2.5">
                    <button
                        type="button"
                        aria-label="Previous ticket"
                        onClick={() => go(-1)}
                        disabled={!pos.canPrev}
                        className="w-12 h-12 rounded-full border border-gray-300 bg-white flex items-center justify-center disabled:opacity-40"
                    >
                        <Chevron d="M15 18l-6-6 6-6" />
                    </button>
                    <div className="flex-1 flex flex-col items-center">
                        <span className="text-[15px] font-semibold text-gray-900">{pos.counter}</span>
                        {pos.total > 0 && <span className="text-xs text-gray-500">Swipe or use the arrows</span>}
                    </div>
                    <button
                        type="button"
                        aria-label="Next ticket"
                        onClick={() => go(1)}
                        disabled={!pos.canNext}
                        className="w-12 h-12 rounded-full border border-gray-300 bg-white flex items-center justify-center disabled:opacity-40"
                    >
                        <Chevron d="M9 18l6-6-6-6" />
                    </button>
                </div>
            </div>
        </div>
    )
}

function EndCard({ title, text, children }) {
    return (
        <div className="bg-white rounded-xl shadow-sm border border-gray-100 px-5 py-6 flex flex-col items-center gap-3 text-center">
            <span className="w-14 h-14 rounded-full bg-green-100 flex items-center justify-center">
                <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="#16a34a" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M5 12l5 5L20 7" /></svg>
            </span>
            <span className="text-lg font-bold text-gray-900">{title}</span>
            <span className="text-[15px] leading-relaxed text-gray-600">{text}</span>
            {children}
        </div>
    )
}

function Chevron({ d }) {
    return (
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="#374151" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={d} /></svg>
    )
}


import { useState } from 'react'
import RatingFace from './RatingFace'
import { RATING_FACES, faceOf } from '../../constants/ratingFaces'
import { commentLabel, ratingCommentError, removeRatingConfirm, NO_RATING_SELECTED } from '../../utils/rating'
import { useConfirm } from '../../hooks/useFeedback'
import { workDone, istDay } from '../../utils/feedbackPending'

// One issue on a Feedback pending card (MAIN-221): what was wrong, the work done, and its rating.
// Tapping a face opens the comment box and Submit under this issue; each issue saves on its own.
export default function IssueFeedback({ issue, onSubmit, saving }) {
    const confirm = useConfirm()
    const [draft, setDraft] = useState(null) // { rating, comment, error }
    const rated = !!issue.rating
    const open = !rated || !!draft
    const work = workDone(issue)
    const severityClass = issue.severity === 'Major' ? 'bg-orange-50 text-orange-700' : 'bg-gray-100 text-gray-700'
    const inputId = `feedback-comment-${issue.id}`
    const savedFace = faceOf(issue.rating)

    // MAIN-223: tapping the chosen face again unselects it; on a rated issue, Submit with
    // none selected removes the rating after a confirmation.
    const pick = (value) => setDraft(d => ({ rating: d?.rating === value ? null : value, comment: d?.comment ?? '', error: null }))
    const removing = rated && !!draft && !draft.rating

    const submit = async () => {
        if (removing) {
            if (!(await confirm(removeRatingConfirm(issue.issue_number)))) return
            onSubmit({ rating: null, rating_remarks: null }, { onSuccess: () => setDraft(null) })
            return
        }
        if (!draft?.rating) return
        const problem = ratingCommentError(draft.rating, draft.comment)
        if (problem) {
            setDraft(d => ({ ...d, error: problem }))
            return
        }
        onSubmit(
            { rating: draft.rating, rating_remarks: draft.comment.trim() || null },
            { onSuccess: () => setDraft(null) },
        )
    }

    return (
        <div className="border-t border-gray-200 pt-4 flex flex-col gap-2.5">
            <div className="flex flex-wrap gap-1.5">
                <span className="text-xs font-semibold bg-blue-50 text-blue-700 px-2 py-0.5 rounded">{issue.category}</span>
                <span className={`text-xs font-semibold px-2 py-0.5 rounded ${severityClass}`}>{issue.severity}</span>
            </div>
            <p className="text-[15px] leading-snug text-gray-900 break-words">{issue.description}</p>
            <span className="text-[13px] text-gray-600">Work completed {istDay(issue.completed_at)}</span>

            <div className="bg-gray-50 border border-gray-200 rounded-lg px-3 py-2 flex flex-col gap-1.5">
                <span className="text-xs font-semibold uppercase tracking-wide text-gray-600">{work.heading}</span>
                <div>
                    <div className="text-xs text-gray-500">{work.whoLabel}</div>
                    <div className={`text-sm leading-snug break-words ${work.whoMissing ? 'text-gray-500 italic' : 'text-gray-900'}`}>{work.who}</div>
                </div>
                <div>
                    <div className="text-xs text-gray-500">{work.partsLabel}</div>
                    <div className={`text-sm leading-snug break-words ${work.partsMissing ? 'text-gray-500 italic' : 'text-gray-900'}`}>{work.parts}</div>
                </div>
            </div>

            {!open && (
                <div className={`flex items-center gap-2.5 rounded-lg px-3 py-2 ${savedFace?.bg ?? 'bg-gray-50'}`}>
                    <RatingFace value={issue.rating} size={28} />
                    <div className="flex-1 min-w-0">
                        <div className={`text-sm font-semibold ${savedFace?.text ?? 'text-gray-700'}`}>Rated {issue.rating}</div>
                        <div className="text-[13px] text-gray-600 truncate">{issue.rating_remarks || 'No comment'}</div>
                    </div>
                    <button
                        type="button"
                        onClick={() => setDraft({ rating: issue.rating, comment: issue.rating_remarks ?? '', error: null })}
                        className="min-h-[44px] px-2 text-sm font-medium text-blue-600"
                    >
                        Change
                    </button>
                </div>
            )}

            {open && (
                <div className="flex flex-col gap-2.5">
                    <span className="text-sm font-medium text-gray-700">How was the work?</span>
                    <div className="grid grid-cols-3 gap-2">
                        {RATING_FACES.map(f => {
                            const on = draft?.rating === f.value
                            return (
                                <button
                                    key={f.value}
                                    type="button"
                                    aria-pressed={on}
                                    onClick={() => pick(f.value)}
                                    className={`h-[72px] rounded-lg border-2 flex flex-col items-center justify-center gap-1 ${on ? `${f.border} ${f.bg}` : 'border-gray-300 bg-white'}`}
                                >
                                    <RatingFace value={f.value} active={on} />
                                    <span className={`text-[13px] font-semibold ${on ? f.text : 'text-gray-700'}`}>{f.value}</span>
                                </button>
                            )
                        })}
                    </div>

                    {removing && (
                        <div className="flex flex-col gap-1.5">
                            <span className="text-[13px] text-amber-700">{NO_RATING_SELECTED.submit}</span>
                            <div className="flex gap-2">
                                <button
                                    type="button"
                                    onClick={() => setDraft(null)}
                                    disabled={saving}
                                    className="h-12 px-4 rounded-lg border border-gray-300 bg-white text-[15px] font-medium text-gray-700"
                                >
                                    Cancel
                                </button>
                                <button
                                    type="button"
                                    onClick={submit}
                                    disabled={saving}
                                    className="flex-1 h-12 rounded-lg bg-blue-600 text-white text-[15px] font-semibold disabled:opacity-60"
                                >
                                    {saving ? 'Saving…' : 'Submit'}
                                </button>
                            </div>
                        </div>
                    )}

                    {draft?.rating && (
                        <div className="flex flex-col gap-1.5">
                            <label htmlFor={inputId} className="text-sm font-medium text-gray-700">{commentLabel(draft.rating)}</label>
                            <textarea
                                id={inputId}
                                rows={3}
                                value={draft.comment}
                                onChange={e => setDraft(d => ({ ...d, comment: e.target.value, error: null }))}
                                placeholder={draft.rating === 'Bad' ? 'Tell maintenance what is still wrong' : 'Anything maintenance should know'}
                                aria-invalid={!!draft.error}
                                className={`w-full rounded-lg border px-3 py-2 text-[15px] resize-none focus:ring-2 focus:ring-blue-500 focus:border-blue-500 ${draft.error ? 'border-red-500' : 'border-gray-300'}`}
                            />
                            {draft.error && <span className="text-[13px] text-red-700">{draft.error}</span>}
                            <div className="flex gap-2">
                                {rated && (
                                    <button
                                        type="button"
                                        onClick={() => setDraft(null)}
                                        disabled={saving}
                                        className="h-12 px-4 rounded-lg border border-gray-300 bg-white text-[15px] font-medium text-gray-700"
                                    >
                                        Cancel
                                    </button>
                                )}
                                <button
                                    type="button"
                                    onClick={submit}
                                    disabled={saving}
                                    className="flex-1 h-12 rounded-lg bg-blue-600 text-white text-[15px] font-semibold disabled:opacity-60"
                                >
                                    {saving ? 'Saving…' : 'Submit'}
                                </button>
                            </div>
                        </div>
                    )}
                </div>
            )}
        </div>
    )
}

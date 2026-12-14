import { useState, useEffect } from 'react'
import { XMarkIcon } from '@heroicons/react/24/outline'
import { commentLabel, ratingCommentError, removeRatingConfirm, NO_RATING_SELECTED } from '../../utils/rating'
import { useConfirm } from '../../hooks/useFeedback'

// Rating options matching database enum: 'Good', 'Ok', 'Bad'
const RATING_OPTIONS = [
    { value: 'Good', emoji: '😊', label: 'Good', color: 'text-green-500', bgColor: 'bg-green-50', borderColor: 'border-green-500' },
    { value: 'Ok', emoji: '😐', label: 'Ok', color: 'text-yellow-500', bgColor: 'bg-yellow-50', borderColor: 'border-yellow-500' },
    { value: 'Bad', emoji: '☹️', label: 'Bad', color: 'text-red-500', bgColor: 'bg-red-50', borderColor: 'border-red-500' }
]

export default function FeedbackModal({
    isOpen,
    onClose,
    onSubmit,
    isLoading,
    issueDescription,
    issueNumber,
    initialRating = null,
    initialRemarks = ''
}) {
    const confirm = useConfirm()
    const [selectedRating, setSelectedRating] = useState(initialRating)
    const [remarks, setRemarks] = useState(initialRemarks || '')
    const [error, setError] = useState(null)

    // Reset form when modal opens with new initial values
    useEffect(() => {
        if (isOpen) {
            setSelectedRating(initialRating)
            setRemarks(initialRemarks || '')
            setError(null)
        }
    }, [isOpen, initialRating, initialRemarks])

    // MAIN-223: tapping the chosen face again unselects it; saving with none removes the
    // rating, after a confirmation. The database clears its comment and "Rated by".
    const removing = initialRating !== null && selectedRating === null

    const handleSubmit = async () => {
        if (removing) {
            if (!(await confirm(removeRatingConfirm(issueNumber)))) return
            onSubmit({ rating: null, rating_remarks: null })
            return
        }
        if (selectedRating === null) return
        // A Bad rating needs a comment (MAIN-221); the database refuses one without.
        const problem = ratingCommentError(selectedRating, remarks)
        if (problem) {
            setError(problem)
            return
        }
        onSubmit({
            rating: selectedRating,
            rating_remarks: remarks.trim() || null
        })
    }

    const handleClose = () => {
        onClose()
    }

    if (!isOpen) return null

    const isEditing = initialRating !== null

    return (
        <div className="fixed inset-0 z-50 overflow-y-auto">
            {/* Backdrop */}
            <div
                className="fixed inset-0 bg-black bg-opacity-50 transition-opacity"
                onClick={handleClose}
            />

            {/* Modal */}
            <div className="flex min-h-full items-end justify-center sm:items-center sm:p-4">
                <div className="relative bg-white rounded-t-2xl sm:rounded-2xl shadow-xl w-full max-w-md transform transition-all">
                    {/* Header */}
                    <div className="flex items-center justify-between p-5 border-b">
                        <h3 className="text-lg font-semibold text-gray-900">
                            {isEditing ? 'Edit Rating' : 'Rate Work Quality'}
                        </h3>
                        <button
                            onClick={handleClose}
                            className="text-gray-500 hover:text-gray-600 p-1"
                        >
                            <XMarkIcon className="w-6 h-6" />
                        </button>
                    </div>

                    {/* Content */}
                    <div className="p-5 space-y-6">
                        {/* Issue Context */}
                        <div className="bg-gray-50 rounded-lg p-3">
                            <p className="text-sm text-gray-600">Rating work on:</p>
                            <p className="text-sm font-medium text-gray-900">{issueDescription}</p>
                        </div>

                        {/* Rating Selection */}
                        <div>
                            <label className="block text-sm font-medium text-gray-700 mb-3">
                                How was the work quality?
                            </label>
                            <div className="flex justify-center gap-4">
                                {RATING_OPTIONS.map((option) => (
                                    <button
                                        key={option.value}
                                        onClick={() => { setSelectedRating(prev => (prev === option.value ? null : option.value)); setError(null) }}
                                        aria-pressed={selectedRating === option.value}
                                        className={`flex flex-col items-center p-4 rounded-xl border-2 transition-all ${selectedRating === option.value
                                            ? `${option.bgColor} ${option.borderColor}`
                                            : 'border-gray-300 hover:border-gray-300 hover:bg-gray-50'
                                            }`}
                                    >
                                        <span className={`text-4xl mb-2 ${selectedRating === option.value ? '' : 'grayscale'}`}>
                                            {option.emoji}
                                        </span>
                                        <span className={`text-sm font-medium ${selectedRating === option.value ? option.color : 'text-gray-600'
                                            }`}>
                                            {option.label}
                                        </span>
                                    </button>
                                ))}
                            </div>
                            {removing && (
                                <p className="mt-3 text-sm text-amber-700 text-center">{NO_RATING_SELECTED.updateRating}</p>
                            )}
                        </div>

                        {/* Comment/Remarks */}
                        <div>
                            <label htmlFor="rating-remarks" className="block text-sm font-medium text-gray-700 mb-2">
                                {commentLabel(selectedRating)}
                            </label>
                            <textarea
                                id="rating-remarks"
                                value={remarks}
                                onChange={(e) => { setRemarks(e.target.value); setError(null) }}
                                placeholder={selectedRating === 'Bad' ? 'Tell maintenance what is still wrong' : 'Share details about the work...'}
                                rows={3}
                                disabled={removing}
                                aria-invalid={!!error}
                                className={`w-full px-3 py-2 border rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500 resize-none ${error ? 'border-red-500' : 'border-gray-300'}`}
                            />
                            {error && <p className="mt-1 text-sm text-red-700">{error}</p>}
                        </div>
                    </div>

                    {/* Footer */}
                    <div className="flex gap-3 p-5 border-t bg-gray-50 rounded-b-2xl">
                        <button
                            onClick={handleClose}
                            className="flex-1 px-4 py-3 text-sm font-medium text-gray-700 bg-white border border-gray-300 rounded-lg hover:bg-gray-50 min-h-[48px]"
                        >
                            Cancel
                        </button>
                        <button
                            onClick={handleSubmit}
                            disabled={(selectedRating === null && !removing) || isLoading}
                            className="flex-1 px-4 py-3 text-sm font-medium text-white bg-blue-600 rounded-lg hover:bg-blue-700 disabled:opacity-50 disabled:cursor-not-allowed min-h-[48px]"
                        >
                            {isLoading ? 'Submitting...' : isEditing ? 'Update Rating' : 'Submit Rating'}
                        </button>
                    </div>
                </div>
            </div>
        </div>
    )
}

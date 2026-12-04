import { useState } from 'react'
import { createPortal } from 'react-dom'
import { XMarkIcon } from '@heroicons/react/24/outline'
import { TAKE_OUT_REASONS, pictureLabel } from '../../utils/partPictures'

/**
 * Asks why a picture is taken out of use (MAIN-177). The reason is required: pick one of
 * the quick reasons or type one. Nothing is deleted — the picture moves to Not in use.
 */
export default function TakeOutPictureModal({ picture, isMain, saving, onConfirm, onCancel }) {
    const [reason, setReason] = useState('')
    const [tried, setTried] = useState(false)
    const trimmed = reason.trim()

    function submit() {
        setTried(true)
        if (trimmed) onConfirm(trimmed)
    }

    return createPortal(
        <div className="fixed inset-0 z-50 overflow-y-auto whitespace-normal" onKeyDown={e => e.key === 'Escape' && onCancel()}>
            <div className="fixed inset-0 bg-black bg-opacity-50" onClick={onCancel} />
            <div className="flex min-h-full items-end justify-center sm:items-center sm:p-4">
                <div role="dialog" aria-labelledby="take-out-title" className="relative bg-white rounded-t-2xl sm:rounded-2xl shadow-xl w-full max-w-md">
                    <div className="flex items-center justify-between p-5 border-b">
                        <h3 id="take-out-title" className="text-lg font-semibold text-gray-900">
                            Take "{pictureLabel(picture)}" out of use?
                        </h3>
                        <button type="button" onClick={onCancel} aria-label="Close" className="text-gray-500 hover:text-gray-600 p-1">
                            <XMarkIcon className="w-6 h-6" />
                        </button>
                    </div>
                    <div className="p-5 space-y-4">
                        <p className="text-sm text-gray-700">
                            It moves to Not in use and stops showing on purchases and job cards. Nothing is deleted.
                            {isMain ? ' It is the Main picture, so the oldest picture still in use becomes Main.' : ''}
                        </p>
                        <div>
                            <label htmlFor="take-out-reason" className="block text-sm font-medium text-gray-700 mb-1">
                                Reason <span className="text-red-500">*</span>
                            </label>
                            <div className="flex flex-wrap gap-1.5 mb-2">
                                {TAKE_OUT_REASONS.map(r => (
                                    <button key={r} type="button" onClick={() => setReason(r)}
                                        className={`px-2.5 py-1 text-xs rounded-full border ${trimmed === r ? 'bg-blue-600 text-white border-blue-600' : 'text-gray-700 border-gray-300 hover:bg-gray-50'}`}>
                                        {r}
                                    </button>
                                ))}
                            </div>
                            <input
                                id="take-out-reason"
                                autoFocus
                                value={reason}
                                maxLength={200}
                                onChange={e => setReason(e.target.value)}
                                onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); submit() } }}
                                placeholder="Pick one above or type a reason"
                                className="w-full text-sm border border-gray-300 rounded-lg px-3 py-2 focus:outline-none focus:ring-2 focus:ring-blue-500"
                            />
                            {tried && !trimmed && <p className="text-xs text-red-600 mt-1">Enter a reason.</p>}
                        </div>
                    </div>
                    <div className="flex justify-end gap-3 p-5 border-t">
                        <button type="button" onClick={onCancel} className="px-4 py-2 text-sm text-gray-700 border border-gray-300 rounded-lg hover:bg-gray-50">
                            Cancel
                        </button>
                        <button type="button" onClick={submit} disabled={saving}
                            className="px-4 py-2 text-sm font-medium text-white bg-red-600 rounded-lg hover:bg-red-700 disabled:opacity-60">
                            {saving ? 'Saving…' : 'Take out of use'}
                        </button>
                    </div>
                </div>
            </div>
        </div>,
        document.body
    )
}

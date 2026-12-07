import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { Link } from 'react-router-dom'
import { XMarkIcon, ChevronLeftIcon, ChevronRightIcon, PhotoIcon } from '@heroicons/react/24/outline'
import { usePartPictures } from '../../hooks/usePartPictures'
import { PartName } from '../shared/CodeName'
import DriveImage from './DriveImage'
import { partPath, pictureLabel, sortInUse } from '../../utils/partPictures'
import { formatDate } from '../../utils/datetime'

/**
 * A part's pictures in use (MAIN-177): a large view with arrows, a strip of the others,
 * who added each and when, and a link to the Part page. Opened by tapping any thumbnail.
 *
 * Rendered in a portal above everything, because it opens from inside other popups (Record
 * Purchase, Edit Purchase). The Part page opens in a new tab so an unsaved form is not lost.
 */
export default function PartPictureViewer({ part, onClose, showPartLink = true, initialPictureId = null }) {
    const { data: pictures = [], isLoading } = usePartPictures(part.id)
    const inUse = sortInUse(pictures)
    // The picture shown, by id: the one tapped, else Main.
    const [shownId, setShownId] = useState(initialPictureId)
    const current = inUse.find(p => p.id === shownId) ?? inUse[0]
    const index = current ? inUse.indexOf(current) : 0
    const go = n => inUse.length && setShownId(inUse[(n + inUse.length) % inUse.length].id)

    useEffect(() => {
        const onKey = e => {
            if (e.key === 'Escape') { e.stopPropagation(); onClose() }
            if (e.key === 'ArrowLeft') go(index - 1)
            if (e.key === 'ArrowRight') go(index + 1)
        }
        window.addEventListener('keydown', onKey, true)
        return () => window.removeEventListener('keydown', onKey, true)
    })

    return createPortal(
        <div className="fixed inset-0 z-[70] overflow-y-auto whitespace-normal">
            <div className="fixed inset-0 bg-black bg-opacity-60" onClick={onClose} />
            <div className="flex min-h-full items-end justify-center sm:items-center sm:p-4">
                <div role="dialog" aria-labelledby="part-pictures-title" className="relative bg-white rounded-t-2xl sm:rounded-2xl shadow-xl w-full max-w-3xl overflow-hidden">
                    <div className="flex items-center justify-between px-5 py-4 border-b">
                        <div className="min-w-0">
                            <h3 id="part-pictures-title" className="text-lg font-semibold text-gray-900 truncate">
                                <PartName name={part.name} code={part.part_code} />
                            </h3>
                            {inUse.length > 0 && (
                                <p className="text-xs text-gray-500">Picture {index + 1} of {inUse.length} in use</p>
                            )}
                        </div>
                        <button type="button" onClick={onClose} aria-label="Close" className="text-gray-500 hover:text-gray-600 p-2">
                            <XMarkIcon className="w-6 h-6" />
                        </button>
                    </div>

                    {isLoading ? (
                        <div className="h-80 flex items-center justify-center text-sm text-gray-500">Loading pictures…</div>
                    ) : !current ? (
                        <div className="h-80 flex flex-col items-center justify-center gap-2 text-sm text-gray-500">
                            <PhotoIcon className="w-10 h-10 text-gray-300" />
                            No pictures in use.
                        </div>
                    ) : (
                        <>
                            <div className="relative bg-gray-900 h-[55vh] max-h-[28rem] flex items-center justify-center">
                                <DriveImage
                                    key={current.id}
                                    fileId={current.drive_file_id}
                                    width={1600}
                                    loading="eager"
                                    alt={pictureLabel(current)}
                                    className="max-h-full max-w-full object-contain"
                                />
                                {current.caption && (
                                    <span className="absolute top-3 left-3 text-xs text-gray-900 bg-white/90 rounded-md px-2 py-1 max-w-[70%] truncate">
                                        {current.caption}
                                    </span>
                                )}
                                {current.is_main && (
                                    <span className="absolute top-3 right-3 bg-gray-900 text-white text-xs font-semibold rounded-md px-2 py-1">Main picture</span>
                                )}
                                {inUse.length > 1 && (
                                    <>
                                        <button type="button" onClick={() => go(index - 1)} aria-label="Previous picture"
                                            className="absolute left-3 top-1/2 -translate-y-1/2 w-11 h-11 rounded-full bg-white/90 text-gray-900 flex items-center justify-center hover:bg-white">
                                            <ChevronLeftIcon className="w-5 h-5" />
                                        </button>
                                        <button type="button" onClick={() => go(index + 1)} aria-label="Next picture"
                                            className="absolute right-3 top-1/2 -translate-y-1/2 w-11 h-11 rounded-full bg-white/90 text-gray-900 flex items-center justify-center hover:bg-white">
                                            <ChevronRightIcon className="w-5 h-5" />
                                        </button>
                                    </>
                                )}
                            </div>

                            {inUse.length > 1 && (
                                <div className="flex gap-2 px-5 py-3 border-b overflow-x-auto">
                                    {inUse.map((p, i) => (
                                        <button
                                            key={p.id}
                                            type="button"
                                            onClick={() => setShownId(p.id)}
                                            aria-label={`Show ${pictureLabel(p)}`}
                                            className={`shrink-0 w-16 h-16 rounded-lg overflow-hidden bg-gray-100 ${i === index ? 'ring-2 ring-blue-600 ring-offset-2' : ''}`}
                                        >
                                            <DriveImage key={p.drive_file_id} fileId={p.drive_file_id} width={160} className="w-full h-full object-cover" />
                                        </button>
                                    ))}
                                </div>
                            )}
                        </>
                    )}

                    <div className="flex flex-wrap items-center justify-between gap-2 px-5 py-3 bg-gray-50">
                        <span className="text-sm text-gray-600">
                            {current ? `Added by ${current.added_by_name ?? 'Unknown'} · ${formatDate(current.added_at)}` : ''}
                        </span>
                        {showPartLink && (
                            <Link to={`${partPath(part.part_code)}?tab=pictures`} target="_blank" rel="noopener" className="text-sm font-medium text-blue-600 hover:text-blue-800">
                                Open Part page →
                            </Link>
                        )}
                    </div>
                </div>
            </div>
        </div>,
        document.body
    )
}

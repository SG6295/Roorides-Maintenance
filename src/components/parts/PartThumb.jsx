import { useRef, useState } from 'react'
import { CameraIcon, PhotoIcon } from '@heroicons/react/24/outline'
import { useAddPartPictures, usePartPictureSummary } from '../../hooks/usePartPictures'
import { useToast } from '../../hooks/useFeedback'
import DriveImage from './DriveImage'
import { partRowLabel } from '../../utils/codeLabels'
import PartPictureViewer from './PartPictureViewer'

const SIZES = {
    xs: { box: 'w-7 h-7', icon: 'w-3.5 h-3.5', width: 80, badge: false },
    sm: { box: 'w-10 h-10', icon: 'w-4 h-4', width: 120, badge: true },
    md: { box: 'w-11 h-11', icon: 'w-5 h-5', width: 140, badge: true },
}

/**
 * A part's Main picture as a small thumbnail, with the number of pictures in use (MAIN-177).
 * Tapping it opens the part's pictures. With no picture: a camera button when `canAdd`
 * (the picture is saved to the part straight away), else a muted "No picture".
 *
 * `part` needs id, name and part_code. `where` / `purchaseInvoiceId` say where a picture
 * added here was taken, for Picture history; `onAdded(eventId)` lets a form stamp its
 * invoice number on it once saved.
 */
export default function PartThumb({ part, size = 'md', canAdd = false, where = 'part_page', purchaseInvoiceId = null, onAdded, hideEmpty = false }) {
    const { data: summary } = usePartPictureSummary()
    const addPictures = useAddPartPictures()
    const toast = useToast()
    const inputRef = useRef(null)
    const [viewing, setViewing] = useState(false)
    const s = SIZES[size] ?? SIZES.md
    if (!part?.id) return null

    const entry = summary?.get(part.id)
    const label = partRowLabel(part)

    async function handleFiles(e) {
        const files = Array.from(e.target.files ?? [])
        e.target.value = ''
        if (files.length === 0) return
        try {
            const result = await addPictures.mutateAsync({ part, pictures: files.map(file => ({ file })), where, purchaseInvoiceId })
            onAdded?.(result.eventId)
            if (result.failed) toast.error(`${result.failed} of ${files.length} pictures could not be uploaded. The rest were added to ${label}.`)
            else toast.success(`${files.length === 1 ? 'Picture' : `${files.length} pictures`} added to ${label}.`)
        } catch (err) {
            toast.error(`The picture was not added: ${err.message}`)
        }
    }

    if (entry?.mainFileId) {
        return (
            <>
                <button
                    type="button"
                    onClick={() => setViewing(true)}
                    aria-label={`See the pictures of ${label}`}
                    title={`See the pictures of ${label}`}
                    className={`relative shrink-0 ${s.box} rounded-lg bg-gray-100 hover:ring-2 hover:ring-blue-400`}
                >
                    <DriveImage key={entry.mainFileId} fileId={entry.mainFileId} width={s.width} className="w-full h-full object-cover rounded-lg" />
                    {s.badge && (
                        <span className="absolute -right-1.5 -bottom-1.5 bg-gray-900 text-white text-[10px] font-semibold rounded-full px-1.5 leading-4">
                            {entry.count}
                        </span>
                    )}
                </button>
                {viewing && <PartPictureViewer part={part} onClose={() => setViewing(false)} />}
            </>
        )
    }

    if (canAdd) {
        return (
            <>
                <button
                    type="button"
                    onClick={() => inputRef.current?.click()}
                    disabled={addPictures.isPending}
                    aria-label={`Add a picture of ${label}`}
                    title={`No picture yet — add one of ${label}`}
                    className={`shrink-0 ${s.box} rounded-lg border-2 border-dashed border-gray-300 bg-gray-50 text-gray-500 hover:border-blue-400 hover:text-blue-600 flex items-center justify-center disabled:opacity-60`}
                >
                    {addPictures.isPending
                        ? <span className="w-4 h-4 border-2 border-blue-600 border-t-transparent rounded-full animate-spin" />
                        : <CameraIcon className={s.icon} />}
                </button>
                <input ref={inputRef} type="file" accept="image/*" multiple className="hidden" onChange={handleFiles} />
            </>
        )
    }

    if (hideEmpty) return null
    return (
        <span
            title="No picture"
            className={`shrink-0 ${s.box} rounded-lg bg-gray-100 text-gray-500 flex items-center justify-center text-[9px] leading-tight text-center`}
        >
            {size === 'xs' ? <PhotoIcon className={`${s.icon} text-gray-300`} /> : 'No picture'}
        </span>
    )
}

/**
 * Just the Main picture, or "No picture" — not a button, for a row inside a list that is
 * itself picked from (the job card's "Select a part…" list).
 */
export function PartPictureTile({ partId }) {
    const { data: summary } = usePartPictureSummary()
    const fileId = summary?.get(partId)?.mainFileId
    if (fileId) {
        return <DriveImage key={fileId} fileId={fileId} width={120} className="w-10 h-10 rounded-md object-cover bg-gray-100" />
    }
    return (
        <span className="w-10 h-10 rounded-md bg-gray-100 text-gray-500 flex items-center justify-center text-[9px] leading-tight text-center">
            No picture
        </span>
    )
}

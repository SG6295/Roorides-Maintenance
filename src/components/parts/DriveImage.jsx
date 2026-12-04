import { useEffect, useRef, useState } from 'react'
import { PhotoIcon } from '@heroicons/react/24/outline'
import { driveImageUrl } from '../../utils/partPictures'

const RETRIES = 4
const RETRY_MS = 3000

/**
 * A part picture from Google Drive (MAIN-177). Drive takes a few seconds after an upload
 * before it serves the image, so a picture that fails to load is tried again a few times
 * before a placeholder is shown. Callers give it `key={fileId}` so a new picture starts afresh.
 */
export default function DriveImage({ fileId, width = 200, alt = '', className = '', loading = 'lazy' }) {
    const [attempt, setAttempt] = useState(0)
    const [gaveUp, setGaveUp] = useState(false)
    const timer = useRef(null)
    useEffect(() => () => clearTimeout(timer.current), [])

    function handleError() {
        if (attempt >= RETRIES) { setGaveUp(true); return }
        timer.current = setTimeout(() => setAttempt(a => a + 1), RETRY_MS)
    }

    if (gaveUp) {
        return (
            <span className={`flex items-center justify-center bg-gray-100 ${className}`} title="The picture could not be loaded">
                <PhotoIcon className="w-1/2 h-1/2 max-w-8 max-h-8 text-gray-400" />
            </span>
        )
    }
    const src = driveImageUrl(fileId, width) + (attempt ? `&r=${attempt}` : '')
    return <img key={src} src={src} alt={alt} loading={loading} onError={handleError} className={className} />
}

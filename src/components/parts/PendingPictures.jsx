import { useEffect, useRef } from 'react'
import { PlusIcon, XMarkIcon } from '@heroicons/react/24/outline'

/**
 * Pictures picked for a part that is not saved yet (MAIN-177): small previews from the
 * device, each with an optional caption and a ✕, the first marked Main, and an
 * "Add pictures" button. Nothing is uploaded here — the form uploads them once the part
 * exists, so each Drive file can carry the part's code.
 *
 * value: [{ key, file, preview, caption }]
 */
export default function PendingPictures({ value, onChange, disabled = false, uploading = false }) {
    const inputRef = useRef(null)
    const latest = useRef(value)
    useEffect(() => { latest.current = value }, [value])

    // Free the previews when the form closes.
    useEffect(() => () => latest.current.forEach(p => URL.revokeObjectURL(p.preview)), [])

    function addFiles(e) {
        const files = Array.from(e.target.files ?? []).filter(f => f.type.startsWith('image/') || f.type === '')
        e.target.value = ''
        if (files.length === 0) return
        onChange([...value, ...files.map((file, i) => ({
            key: `${Date.now()}-${i}-${file.name}`,
            file,
            preview: URL.createObjectURL(file),
            caption: '',
        }))])
    }

    function remove(key) {
        const gone = value.find(p => p.key === key)
        if (gone) URL.revokeObjectURL(gone.preview)
        onChange(value.filter(p => p.key !== key))
    }

    function setCaption(key, caption) {
        onChange(value.map(p => p.key === key ? { ...p, caption } : p))
    }

    return (
        <div className="space-y-1.5">
            <p className="text-xs font-medium text-gray-700">
                Pictures <span className="font-normal text-gray-500">— optional</span>
            </p>
            <div className="flex flex-wrap gap-2">
                {value.map((p, i) => (
                    <div key={p.key} className="w-20 space-y-1">
                        <div className="relative w-20 h-20 rounded-lg overflow-hidden bg-gray-100">
                            <img src={p.preview} alt="" className="w-full h-full object-cover" />
                            {i === 0 && (
                                <span className="absolute left-1 bottom-1 bg-gray-900 text-white text-[10px] font-semibold rounded px-1">Main</span>
                            )}
                            {uploading && (
                                <span className="absolute inset-0 bg-white/70 flex flex-col items-center justify-center gap-1 text-[10px] text-gray-700">
                                    <span className="w-4 h-4 border-2 border-blue-600 border-t-transparent rounded-full animate-spin" />
                                    Uploading…
                                </span>
                            )}
                            {!uploading && !disabled && (
                                <button
                                    type="button"
                                    onClick={() => remove(p.key)}
                                    aria-label="Remove picture"
                                    className="absolute top-1 right-1 w-5 h-5 rounded-full bg-white/90 border border-gray-300 text-gray-600 flex items-center justify-center hover:text-red-600"
                                >
                                    <XMarkIcon className="w-3 h-3" />
                                </button>
                            )}
                        </div>
                        <input
                            type="text"
                            value={p.caption}
                            onChange={e => setCaption(p.key, e.target.value)}
                            disabled={uploading || disabled}
                            maxLength={200}
                            placeholder="Caption"
                            aria-label="Caption (optional)"
                            className="w-full border rounded px-1.5 py-0.5 text-[11px] focus:ring-1 focus:ring-blue-400"
                        />
                    </div>
                ))}
                {!uploading && !disabled && (
                    <button
                        type="button"
                        onClick={() => inputRef.current?.click()}
                        className="w-20 h-20 rounded-lg border-2 border-dashed border-gray-300 bg-white text-blue-600 flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium hover:border-blue-400"
                    >
                        <PlusIcon className="w-5 h-5" />
                        Add pictures
                    </button>
                )}
            </div>
            <input ref={inputRef} type="file" accept="image/*" multiple className="hidden" onChange={addFiles} />
            <p className="text-[11px] text-gray-500">
                Take a photo or choose from the gallery. Several at once is fine. The first becomes the Main picture.
            </p>
        </div>
    )
}

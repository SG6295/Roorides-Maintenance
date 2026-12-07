import { useRef, useState } from 'react'
import { Link, useParams, useSearchParams } from 'react-router-dom'
import { PhotoIcon, PlusIcon, PencilIcon } from '@heroicons/react/24/outline'
import Navigation from '../components/shared/Navigation'
import { PartName } from '../components/shared/CodeName'
import { Pagination } from '../components/shared/table/DataTable'
import PartPictureViewer from '../components/parts/PartPictureViewer'
import TakeOutPictureModal from '../components/parts/TakeOutPictureModal'
import PartHistoryTab from '../components/parts/PartHistoryTab'
import { useAuth } from '../hooks/useAuth'
import { useToast } from '../hooks/useFeedback'
import { usePagedRows } from '../hooks/usePagedRows'
import {
    usePartByCode, usePartPictures, usePartPictureHistory, useAddPartPictures, useChangePartPicture,
} from '../hooks/usePartPictures'
import DriveImage from '../components/parts/DriveImage'
import { historyText, pictureLabel, sortInUse, whereLabel, picturesCount } from '../utils/partPictures'
import { partRowLabel } from '../utils/codeLabels'
import { formatDate, formatDateTime } from '../utils/datetime'
import { companyShortLabel } from '../constants/vehicleCompanies'

/**
 * The Part page (MAIN-177), at /parts/PRT-57: the part's Main picture, name, unit, Part No.
 * and stock per workshop and company, then its pictures — in use and not in use — and
 * Picture history. Execs and super_admins change pictures; finance views.
 * The History tab (MAIN-197) opens first and shows the price over time and every purchase
 * and use of the part; Pictures is `?tab=pictures`. Each tab starts from a clean address,
 * so neither inherits the
 * other's page or filters.
 */
export default function PartDetail() {
    const { partCode } = useParams()
    const { userProfile } = useAuth()
    const canEdit = ['maintenance_exec', 'super_admin'].includes(userProfile?.role)
    const { data: part, isLoading, error } = usePartByCode(partCode)
    const [params] = useSearchParams()
    // History opens first (user decision 2026-12-07); Pictures is `?tab=pictures`.
    const tab = params.get('tab') === 'pictures' ? 'pictures' : 'history'

    const crumbs = label => [{ label: 'Parts Catalog', href: '/inventory' }, { label }]

    if (isLoading) {
        return (
            <div className="min-h-screen bg-gray-50">
                <Navigation breadcrumbs={crumbs('...')} />
                <div className="max-w-6xl mx-auto px-4 py-10 text-center text-sm text-gray-500">Loading...</div>
            </div>
        )
    }
    if (error || !part) {
        return (
            <div className="min-h-screen bg-gray-50">
                <Navigation breadcrumbs={crumbs('Not found')} />
                <div className="max-w-6xl mx-auto px-4 py-10 text-center text-sm text-gray-500">
                    {error ? `This part could not be loaded: ${error.message}` : `There is no part ${partCode}.`}
                </div>
            </div>
        )
    }

    return (
        <div className="min-h-screen bg-gray-50">
            <Navigation breadcrumbs={crumbs(partRowLabel(part))} />
            {/* The History list has ten columns, so that tab gets the wider page. */}
            <div className={`${tab === 'history' ? 'max-w-7xl' : 'max-w-6xl'} mx-auto px-4 py-6 space-y-5`}>
                <PartHeader part={part} />
                <div className="border-b border-gray-200 flex gap-6" role="tablist">
                    {[['history', 'History', '.'], ['pictures', 'Pictures', '?tab=pictures']].map(([key, label, to]) => (
                        <Link key={key} to={to} role="tab" aria-selected={tab === key}
                            className={`inline-block px-1 pb-2 text-sm border-b-2 -mb-px ${tab === key
                                ? 'font-semibold text-blue-600 border-blue-600'
                                : 'text-gray-600 border-transparent hover:text-gray-900'}`}>
                            {label}
                        </Link>
                    ))}
                </div>
                {tab === 'history'
                    ? <PartHistoryTab part={part} />
                    : <PicturesTab part={part} canEdit={canEdit} />}
            </div>
        </div>
    )
}

/** Stock rows with something in them, by workshop then company. */
function stockByWorkshop(part) {
    const byWorkshop = new Map()
    for (const row of part.part_stock ?? []) {
        const qty = Number(row.quantity ?? 0)
        if (qty === 0) continue
        const name = row.location?.name ?? 'Unknown workshop'
        const entry = byWorkshop.get(name) ?? []
        entry.push({ company: row.company, qty })
        byWorkshop.set(name, entry)
    }
    return [...byWorkshop.entries()].sort(([a], [b]) => a.localeCompare(b))
}

function PartHeader({ part }) {
    const { data: pictures = [] } = usePartPictures(part.id)
    const main = pictures.find(p => p.is_main)
    const [viewing, setViewing] = useState(false)
    const stock = stockByWorkshop(part)
    const total = stock.reduce((sum, [, rows]) => sum + rows.reduce((s, r) => s + r.qty, 0), 0)

    return (
        <div className="bg-white rounded-xl border border-gray-200 p-4 sm:p-5 flex flex-col sm:flex-row gap-5">
            {main ? (
                <button type="button" onClick={() => setViewing(true)} aria-label={`See the pictures of ${partRowLabel(part)}`}
                    className="shrink-0 w-28 h-28 rounded-xl overflow-hidden bg-gray-100 hover:ring-2 hover:ring-blue-400">
                    <DriveImage key={main.drive_file_id} fileId={main.drive_file_id} width={320} loading="eager" alt={pictureLabel(main)} className="w-full h-full object-cover" />
                </button>
            ) : (
                <div className="shrink-0 w-28 h-28 rounded-xl bg-gray-100 text-gray-500 flex flex-col items-center justify-center gap-1 text-xs">
                    <PhotoIcon className="w-8 h-8 text-gray-300" />
                    No picture
                </div>
            )}
            <div className="flex-1 min-w-0 space-y-1">
                <h1 className="text-xl font-semibold text-gray-900"><PartName name={part.name} code={part.part_code} /></h1>
                <p className="text-sm text-gray-600">Unit: {part.unit || '—'} · Part No.: {part.part_number || '—'}</p>
            </div>
            <div className="sm:w-80 shrink-0">
                <p className="text-xs font-medium text-gray-500 uppercase mb-1">Stock</p>
                {stock.length === 0 ? (
                    <p className="text-sm text-gray-500">None in stock.</p>
                ) : (
                    <ul className="text-sm text-gray-800 space-y-0.5">
                        {stock.map(([workshop, rows]) => (
                            <li key={workshop}>
                                <span className="font-medium">{workshop}</span>
                                {rows.map(r => <span key={r.company}> · {companyShortLabel(r.company)} {r.qty}</span>)}
                            </li>
                        ))}
                        <li className="text-gray-500 pt-0.5">Total {total} {part.unit}</li>
                    </ul>
                )}
            </div>
            {viewing && <PartPictureViewer part={part} onClose={() => setViewing(false)} showPartLink={false} />}
        </div>
    )
}

function PicturesTab({ part, canEdit }) {
    const toast = useToast()
    const { data: pictures = [], isLoading } = usePartPictures(part.id)
    const addPictures = useAddPartPictures()
    const changePicture = useChangePartPicture()
    const inputRef = useRef(null)
    const [viewingId, setViewingId] = useState(null)
    const [takingOut, setTakingOut] = useState(null)

    const inUse = sortInUse(pictures)
    const notInUse = pictures.filter(p => !p.in_use).sort((a, b) => String(b.taken_out_at).localeCompare(String(a.taken_out_at)))
    const byId = new Map(pictures.map(p => [p.id, p]))

    async function handleFiles(e) {
        const files = Array.from(e.target.files ?? [])
        e.target.value = ''
        if (files.length === 0) return
        try {
            const result = await addPictures.mutateAsync({ part, pictures: files.map(file => ({ file })), where: 'part_page' })
            if (result.failed) toast.error(`${result.failed} of ${files.length} pictures could not be uploaded. The rest were added.`)
            else toast.success(`${files.length === 1 ? 'Picture' : picturesCount(files.length)} added.`)
        } catch (err) {
            toast.error(`The pictures were not added: ${err.message}`)
        }
    }

    async function change(picture, changeArgs, done) {
        try {
            await changePicture.mutateAsync({ pictureId: picture.id, change: changeArgs })
            if (done) toast.success(done)
            return true
        } catch (err) {
            toast.error(err.message)
            return false
        }
    }

    return (
        <div className="space-y-6">
            <section className="space-y-3">
                <div className="flex items-center justify-between gap-3">
                    <h2 className="text-sm font-semibold text-gray-800">In use ({inUse.length})</h2>
                    {canEdit && (
                        <>
                            <button type="button" onClick={() => inputRef.current?.click()} disabled={addPictures.isPending}
                                className="inline-flex items-center gap-1.5 px-3 py-2 text-sm font-medium text-white bg-blue-600 rounded-lg hover:bg-blue-700 disabled:opacity-60">
                                <PlusIcon className="w-4 h-4" />
                                {addPictures.isPending ? 'Uploading…' : 'Add pictures'}
                            </button>
                            <input ref={inputRef} type="file" accept="image/*" multiple className="hidden" onChange={handleFiles} />
                        </>
                    )}
                </div>
                {isLoading ? (
                    <p className="text-sm text-gray-500">Loading pictures…</p>
                ) : inUse.length === 0 ? (
                    <p className="text-sm text-gray-500 bg-white border border-dashed border-gray-300 rounded-xl p-6 text-center">
                        {canEdit
                            ? (notInUse.length ? 'No pictures in use. Add one, or put one back from below.' : 'No pictures yet. Add one so the right part is picked on purchases and job cards.')
                            : 'No pictures in use.'}
                    </p>
                ) : (
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                        {inUse.map(p => (
                            <PictureCard key={p.id} picture={p} onOpen={() => setViewingId(p.id)}>
                                <CaptionLine picture={p} canEdit={canEdit}
                                    onSave={caption => change(p, { action: 'set_caption', caption }, 'Caption saved.')} />
                                <p className="text-xs text-gray-500">
                                    Added by {p.added_by_name ?? 'Unknown'} · {formatDate(p.added_at)} · {whereLabel(p.added_where, p.purchase_invoice?.purchase_number)}
                                </p>
                                {canEdit && (
                                    <div className="flex flex-wrap gap-2 pt-1">
                                        {!p.is_main && (
                                            <button type="button" disabled={changePicture.isPending}
                                                onClick={() => change(p, { action: 'make_main' }, `"${pictureLabel(p)}" is now the Main picture.`)}
                                                className="px-2.5 py-1.5 text-xs font-medium text-blue-700 border border-blue-200 rounded-lg hover:bg-blue-50 disabled:opacity-60">
                                                Make Main
                                            </button>
                                        )}
                                        <button type="button" onClick={() => setTakingOut(p)}
                                            className="px-2.5 py-1.5 text-xs font-medium text-gray-700 border border-gray-300 rounded-lg hover:bg-gray-50">
                                            Take out of use
                                        </button>
                                    </div>
                                )}
                            </PictureCard>
                        ))}
                    </div>
                )}
            </section>

            {notInUse.length > 0 && (
                <section className="space-y-3">
                    <div>
                        <h2 className="text-sm font-semibold text-gray-800">Not in use ({notInUse.length})</h2>
                        <p className="text-xs text-gray-500">
                            Never deleted — still in Google Drive.{canEdit ? ' Put one back any time.' : ''}
                        </p>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                        {notInUse.map(p => (
                            <PictureCard key={p.id} picture={p} faded>
                                <p className="text-sm text-gray-800 truncate">{pictureLabel(p)}</p>
                                <p className="text-xs text-gray-500">Taken out by {p.taken_out_by_name ?? 'Unknown'} · {formatDate(p.taken_out_at)}</p>
                                <p className="text-xs text-gray-700">Reason: {p.taken_out_reason}</p>
                                {canEdit && (
                                    <div className="pt-1">
                                        <button type="button" disabled={changePicture.isPending}
                                            onClick={() => change(p, { action: 'put_back' }, `"${pictureLabel(p)}" is back in use.`)}
                                            className="px-2.5 py-1.5 text-xs font-medium text-blue-700 border border-blue-200 rounded-lg hover:bg-blue-50 disabled:opacity-60">
                                            Put back in use
                                        </button>
                                    </div>
                                )}
                            </PictureCard>
                        ))}
                    </div>
                </section>
            )}

            <PictureHistory partId={part.id} byId={byId} />

            {viewingId && <PartPictureViewer part={part} initialPictureId={viewingId} showPartLink={false} onClose={() => setViewingId(null)} />}
            {takingOut && (
                <TakeOutPictureModal
                    picture={takingOut}
                    isMain={takingOut.is_main}
                    saving={changePicture.isPending}
                    onCancel={() => setTakingOut(null)}
                    onConfirm={async reason => {
                        if (await change(takingOut, { action: 'take_out', reason }, `"${pictureLabel(takingOut)}" was taken out of use.`)) setTakingOut(null)
                    }}
                />
            )}
        </div>
    )
}

function PictureCard({ picture, faded = false, onOpen, children }) {
    const img = <DriveImage key={picture.drive_file_id} fileId={picture.drive_file_id} width={600} alt={pictureLabel(picture)} className="w-full h-full object-cover" />
    return (
        <div className={`bg-white rounded-xl border border-gray-200 overflow-hidden ${faded ? 'opacity-75' : ''}`}>
            <div className={`relative h-44 bg-gray-100 ${faded ? 'grayscale' : ''}`}>
                {onOpen ? (
                    <button type="button" onClick={onOpen} aria-label={`Open ${pictureLabel(picture)}`} className="w-full h-full">{img}</button>
                ) : img}
                {picture.is_main && (
                    <span className="absolute top-2 left-2 bg-gray-900 text-white text-xs font-semibold rounded-md px-2 py-0.5">Main picture</span>
                )}
            </div>
            <div className="p-3 space-y-1">{children}</div>
        </div>
    )
}

/** The caption, with Edit for an exec. A blank caption is saved as none. */
function CaptionLine({ picture, canEdit, onSave }) {
    const [editing, setEditing] = useState(false)
    const [text, setText] = useState('')
    if (editing) {
        return (
            <form className="flex gap-1.5" onSubmit={async e => { e.preventDefault(); if (await onSave(text)) setEditing(false) }}>
                <input autoFocus value={text} maxLength={200} onChange={e => setText(e.target.value)}
                    onKeyDown={e => { if (e.key === 'Escape') setEditing(false) }}
                    placeholder="Caption (optional)" aria-label="Caption"
                    className="flex-1 min-w-0 border border-gray-300 rounded-lg px-2 py-1 text-sm focus:ring-2 focus:ring-blue-500" />
                <button type="submit" className="px-2 py-1 text-xs font-medium text-white bg-blue-600 rounded-lg hover:bg-blue-700">Save</button>
                <button type="button" onClick={() => setEditing(false)} className="px-2 py-1 text-xs text-gray-600">Cancel</button>
            </form>
        )
    }
    return (
        <div className="flex items-center gap-1.5 min-w-0">
            <p className={`text-sm truncate ${picture.caption ? 'text-gray-800' : 'text-gray-500 italic'}`}>
                {picture.caption || 'No caption'}
            </p>
            {canEdit && (
                <button type="button" onClick={() => { setText(picture.caption ?? ''); setEditing(true) }}
                    aria-label={picture.caption ? 'Edit caption' : 'Add a caption'} title={picture.caption ? 'Edit caption' : 'Add a caption'}
                    className="shrink-0 text-gray-400 hover:text-blue-600">
                    <PencilIcon className="w-3.5 h-3.5" />
                </button>
            )}
        </div>
    )
}

function PictureHistory({ partId, byId }) {
    const { data: events = [], isLoading } = usePartPictureHistory(partId)
    const paged = usePagedRows(events, { prefix: 'h' })
    return (
        <section className="space-y-3">
            <h2 className="text-sm font-semibold text-gray-800">Picture history</h2>
            <div className="bg-white rounded-xl border border-gray-200 overflow-x-auto">
                <table className="min-w-full text-sm">
                    <thead className="bg-gray-50 text-xs font-medium text-gray-500 uppercase">
                        <tr>
                            <th className="px-3 py-2 text-left">When</th>
                            <th className="px-3 py-2 text-left">What</th>
                            <th className="px-3 py-2 text-left">Where</th>
                            <th className="px-3 py-2 text-left">Who</th>
                        </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-100">
                        {isLoading ? (
                            <tr><td colSpan={4} className="px-3 py-4 text-center text-gray-500">Loading…</td></tr>
                        ) : events.length === 0 ? (
                            <tr><td colSpan={4} className="px-3 py-4 text-center text-gray-500">No pictures have been added yet.</td></tr>
                        ) : paged.rows.map(e => (
                            <tr key={e.id} className="align-top">
                                <td className="px-3 py-2 whitespace-nowrap text-gray-600">{formatDateTime(e.created_at)}</td>
                                <td className="px-3 py-2 text-gray-900">
                                    <div className="flex items-start gap-2">
                                        <div className="flex -space-x-2 shrink-0">
                                            {(e.picture_ids ?? []).slice(0, 3).map(id => byId.get(id) && (
                                                <DriveImage key={id} fileId={byId.get(id).drive_file_id} width={80}
                                                    className="w-7 h-7 rounded object-cover ring-2 ring-white bg-gray-100" />
                                            ))}
                                        </div>
                                        <span>{historyText(e, byId)}</span>
                                    </div>
                                </td>
                                <td className="px-3 py-2 whitespace-nowrap text-gray-600">{whereLabel(e.where_kind, e.purchase_invoice?.purchase_number)}</td>
                                <td className="px-3 py-2 whitespace-nowrap text-gray-600">{e.performed_by_name ?? 'Unknown'}</td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            </div>
            {events.length > 0 && <Pagination {...paged.pagination} />}
        </section>
    )
}

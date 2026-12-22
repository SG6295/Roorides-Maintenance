import { useState } from 'react'
import { CheckIcon } from '@heroicons/react/24/outline'
import { useCreatePart, usePartUnits } from '../../hooks/useInventory'
import { findSameNamePart, isDuplicatePartNameError } from '../../utils/partName'
import CustomSelect from '../shared/CustomSelect'
import DuplicatePartNotice from './DuplicatePartNotice'
import PendingPictures from '../parts/PendingPictures'
import { useAddPartPictures } from '../../hooks/usePartPictures'
import { useToast } from '../../hooks/useFeedback'
import { partRowLabel } from '../../utils/codeLabels'

/**
 * Adds a part to the catalog from inside a line item, without leaving the form.
 * `parts` is the catalog, so a name already in it is caught as it is typed (MAIN-148);
 * picking the existing part hands it to `onCreated` like a new one.
 *
 * Pictures (MAIN-177) are optional. They upload once the part exists, so each Drive file
 * carries its code; `where` says which form this is, for Picture history, and
 * `onPicturesAdded(eventId)` lets the form stamp its invoice number on them once saved.
 * If the upload fails the part is still added, and its line offers the camera again.
 * `withPictures={false}` leaves the pictures out — a job card invoice line (MAIN-214), where
 * pictures are not added (MAIN-177).
 * `initial` fills the boxes (a found row on a stock audit count sheet, MAIN-133), `title`
 * replaces "New part" and `note` is shown above the buttons; all three are optional.
 */
export default function NewPartInlineForm({ parts = [], onCreated, onCancel, where = 'record_purchase', purchaseInvoiceId = null, onPicturesAdded, withPictures = true, initial = null, title = 'New part', note = null }) {
    const { data: partUnits = [] } = usePartUnits()
    const createPart = useCreatePart()
    const addPictures = useAddPartPictures()
    const toast = useToast()
    const [pictures, setPictures] = useState([])
    const [form, setForm] = useState({
        name: initial?.name ?? '',
        part_number: initial?.part_number ?? '',
        unit: initial?.unit || 'pcs',
    })
    const [error, setError] = useState(null)
    const [takenBy, setTakenBy] = useState(null)

    // The part this form created, while its pictures upload: it is in the catalog by then,
    // and must not be reported as a duplicate of itself.
    const [created, setCreated] = useState(null)
    const sameName = created ? null : findSameNamePart(parts, form.name)
    const duplicate = created ? null : sameName ?? takenBy

    const setField = (field, value) => {
        setForm(prev => ({ ...prev, [field]: value }))
        if (field === 'name') setTakenBy(null)
    }

    // Uploads the picked pictures to `part`, then hands the part back to the line.
    async function finish(part) {
        if (pictures.length > 0) {
            try {
                const result = await addPictures.mutateAsync({
                    part,
                    pictures: pictures.map(p => ({ file: p.file, caption: p.caption })),
                    where,
                    purchaseInvoiceId,
                })
                onPicturesAdded?.(result.eventId)
                if (result.failed) toast.error(`${result.failed} of ${pictures.length} pictures could not be uploaded. Add them again from the camera on the line.`)
            } catch (err) {
                toast.error(`${partRowLabel(part)} was added, but its pictures were not. Add them again from the camera on the line. (${err.message})`)
            }
        }
        onCreated(part)
    }

    async function confirm() {
        if (!form.name.trim()) {
            setError('Part name is required.')
            return
        }
        if (duplicate) return
        setError(null)
        try {
            const newPart = await createPart.mutateAsync({
                name: form.name.trim(),
                part_number: form.part_number.trim() || null,
                unit: form.unit.trim() || 'pcs',
                quantity_in_stock: 0,
            })
            setCreated(newPart)
            await finish(newPart)
        } catch (err) {
            // Someone added the same name since the catalog loaded.
            if (isDuplicatePartNameError(err)) setTakenBy({ id: null, name: form.name })
            else setError(err.message)
        }
    }

    return (
        <div className="border border-blue-300 rounded-lg p-2 bg-blue-50 space-y-1.5">
            <p className="text-xs font-medium text-blue-700">{title}</p>
            <input
                autoFocus
                type="text"
                placeholder="Part name *"
                className="w-full border rounded px-2 py-1 text-xs focus:ring-1 focus:ring-blue-400"
                value={form.name}
                onChange={e => setField('name', e.target.value)}
            />
            {duplicate && <DuplicatePartNotice part={sameName} onUse={finish} />}
            <div className="flex gap-1">
                <input
                    type="text"
                    placeholder="Part # (optional)"
                    className="flex-1 border rounded px-2 py-1 text-xs focus:ring-1 focus:ring-blue-400"
                    value={form.part_number}
                    onChange={e => setField('part_number', e.target.value)}
                />
                <div className="w-24">
                    <CustomSelect
                        compact
                        value={form.unit}
                        onChange={val => setField('unit', val)}
                        options={partUnits.map(u => u.name)}
                    />
                </div>
            </div>
            {withPictures && <PendingPictures value={pictures} onChange={setPictures} uploading={addPictures.isPending} />}
            {note}
            {error && <p className="text-xs text-red-600">{error}</p>}
            <div className="flex gap-2 pt-0.5">
                <button
                    type="button"
                    onClick={confirm}
                    disabled={createPart.isPending || addPictures.isPending || !!duplicate}
                    className="flex items-center gap-1 px-2 py-1 text-xs bg-blue-600 text-white rounded hover:bg-blue-700 disabled:opacity-50"
                >
                    <CheckIcon className="w-3 h-3" />
                    {createPart.isPending ? 'Adding…' : addPictures.isPending ? 'Uploading pictures…' : 'Add part'}
                </button>
                <button
                    type="button"
                    onClick={onCancel}
                    disabled={createPart.isPending || addPictures.isPending}
                    className="px-2 py-1 text-xs text-gray-500 hover:text-gray-700 disabled:opacity-50"
                >
                    Cancel
                </button>
            </div>
        </div>
    )
}

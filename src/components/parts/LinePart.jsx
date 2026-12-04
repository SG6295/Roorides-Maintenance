import PartThumb from './PartThumb'
import { useHasPicture } from '../../hooks/usePartPictures'

/**
 * A purchase line's part picker with the part's picture beside it (MAIN-177): its Main
 * picture and count, or — when `canAdd` — a camera that saves a picture to the part
 * straight away. Finance's read-only view passes `canAdd={false}`.
 */
export default function LinePart({ part, where, purchaseInvoiceId = null, onAdded, canAdd = true, children }) {
    const hasPicture = useHasPicture(part?.id)
    return (
        <div className="flex items-start gap-2">
            {part && <div className="pt-1"><PartThumb part={part} size="sm" canAdd={canAdd} where={where} purchaseInvoiceId={purchaseInvoiceId} onAdded={onAdded} /></div>}
            <div className="flex-1 min-w-0">
                {children}
                {part && !hasPicture && canAdd && (
                    <p className="text-[11px] text-gray-500 mt-0.5">No picture yet — tap the camera to add one</p>
                )}
            </div>
        </div>
    )
}

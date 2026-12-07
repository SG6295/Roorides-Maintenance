import { useCancelStockAudit } from '../../../hooks/useStockAudits'
import { useConfirm } from '../../../hooks/useFeedback'

// What the popup says depends on how far the count got (MAIN-200).
const WORDING = {
    counting: {
        title: 'Cancel this count?',
        message: 'Cancelling abandons this count without changing any stock.',
        confirmLabel: 'Cancel count',
        cancelLabel: 'Keep counting',
    },
    review: {
        title: 'Cancel this audit?',
        message: 'The uploaded counts and any reasons entered are thrown away. No stock changes.',
        confirmLabel: 'Cancel audit',
        cancelLabel: 'Keep reviewing',
    },
}

/**
 * "Cancel this audit", for an audit still being counted or under review. One button for
 * both stages, so the two screens cannot drift apart again.
 *
 * @param {object} props
 * @param {object} props.audit       the open audit (`id`, `status`)
 * @param {boolean} [props.disabled] another action on the audit is running
 * @param {(message: string|null) => void} props.onError  shown by the screen, beside its other errors
 */
export default function CancelAuditButton({ audit, disabled = false, onError }) {
    const confirm = useConfirm()
    const cancelAudit = useCancelStockAudit()

    async function handleCancel() {
        const reason = await confirm({
            ...(WORDING[audit.status] ?? WORDING.counting),
            reason: { label: 'Why is it being cancelled?' },
        })
        if (reason === null) return
        onError(null)
        try {
            await cancelAudit.mutateAsync({ auditId: audit.id, reason })
        } catch (err) {
            onError(err.message)
        }
    }

    return (
        <button
            onClick={handleCancel}
            disabled={disabled || cancelAudit.isPending}
            className="text-xs text-gray-500 hover:text-red-600 disabled:opacity-50"
        >
            {cancelAudit.isPending ? 'Cancelling…' : 'Cancel this audit'}
        </button>
    )
}

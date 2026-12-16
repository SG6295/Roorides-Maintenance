import { useState } from 'react'
import { ArrowDownTrayIcon } from '@heroicons/react/24/outline'
import { useAuth } from '../../../hooks/useAuth'
import { useToast } from '../../../hooks/useFeedback'
import { fetchAllListRows } from '../../../hooks/useServerList'
import { canExportLists } from '../../../utils/listExport'

/**
 * The Export button of the Tickets, Issues and Job Cards lists (MAIN-224, first on Tickets
 * in MAIN-84). Fetches every row the list's filters match — every page, the Analytics
 * selection included — and hands them to `onExport`. Hidden at phone width and from
 * anyone outside LIST_EXPORT_ROLES; greyed while the list loads or when nothing matches.
 */
export default function ListExportButton({ rpc, state, total, loading, onExport }) {
    const toast = useToast()
    const { userProfile } = useAuth()
    const [exporting, setExporting] = useState(false)

    if (!canExportLists(userProfile?.role)) return null

    const handleExport = async () => {
        setExporting(true)
        try {
            const rows = await fetchAllListRows(rpc, state)
            await onExport(rows)
        } catch (err) {
            toast.error('Export failed: ' + (err?.message || err))
        } finally {
            setExporting(false)
        }
    }

    return (
        <button
            type="button"
            onClick={handleExport}
            disabled={exporting || loading || total === 0}
            className="hidden sm:flex items-center gap-2 px-4 py-2.5 border border-gray-300 rounded-lg bg-white text-gray-700 font-medium hover:bg-gray-50 disabled:opacity-40 min-h-[48px] whitespace-nowrap shadow-sm"
        >
            <ArrowDownTrayIcon className="w-5 h-5" />
            {exporting ? 'Exporting…' : 'Export'}
        </button>
    )
}

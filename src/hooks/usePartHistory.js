import { useQuery } from '@tanstack/react-query'
import { supabase } from '../lib/supabase'
import { historyRows } from '../utils/partHistory'

/**
 * Everything that moved a part's stock (MAIN-197), oldest first, each row with the running
 * Stock after: { rows, stockNow }. One call — get_part_history answers in a single jsonb.
 *
 * The key starts with 'parts', which every purchase, spare, move and audit mutation
 * already refreshes.
 */
export function usePartHistory(partId) {
    return useQuery({
        queryKey: ['parts', 'history', partId],
        enabled: !!partId,
        queryFn: async () => {
            const { data, error } = await supabase.rpc('get_part_history', { p_query: { part_id: partId } })
            if (error) throw error
            return { rows: historyRows(data), stockNow: Number(data?.stock_now ?? 0) }
        },
    })
}

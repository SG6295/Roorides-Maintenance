import { SourceCell } from './SourceBadge'

/**
 * The Source column of the Tickets, Issues and Job Cards lists (MAIN-223): raised by hand,
 * or by the app from a multi-vehicle invoice. Its filter values come from the list rows'
 * `source` field ('Raised by hand' / 'Multi-vehicle invoice').
 */
export const SOURCE_COLUMN = {
    key: 'source', label: 'Source', sortKey: 'source', filter: 'values',
    render: r => <SourceCell batchNumber={r.source_batch_number} />,
}

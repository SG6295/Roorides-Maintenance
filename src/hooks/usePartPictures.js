import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { supabase } from '../lib/supabase'
import { uploadToDrive } from '../lib/googleDrive'
import { resizeImage } from '../lib/resizeImage'
import { fetchAllRows } from '../utils/fetchAllRows'
import { parsePartCode } from '../utils/codeLabels'
import { pictureFileName, summarizePictures } from '../utils/partPictures'

/**
 * Part pictures (MAIN-177). Reads are plain selects (exec, super_admin and finance only);
 * every change goes through add_part_pictures / change_part_picture /
 * stamp_part_picture_purchase. All cache keys start with 'part_pictures', so one
 * invalidation refreshes every thumbnail, the viewer, the Part page and its history.
 */
const KEY = 'part_pictures'

/** Map of part_id → { mainFileId, count } over the pictures in use — what every thumbnail reads. */
export function usePartPictureSummary() {
    return useQuery({
        queryKey: [KEY, 'summary'],
        staleTime: 60_000,
        queryFn: async () => {
            const rows = await fetchAllRows(() => supabase
                .from('part_pictures')
                .select('id, part_id, drive_file_id, is_main')
                .eq('in_use', true)
                .order('id'))
            return summarizePictures(rows)
        },
    })
}

/** True when the part has a picture in use — for the "No picture yet" hint beside a line. */
export function useHasPicture(partId) {
    const { data: summary } = usePartPictureSummary()
    return !!(partId && summary?.get(partId)?.mainFileId)
}

const PICTURE_COLUMNS = 'id, part_id, drive_file_id, drive_url, caption, is_main, in_use, added_at, added_by_name, added_where, taken_out_at, taken_out_by_name, taken_out_reason, purchase_invoice:purchase_invoices(purchase_number)'

/** Every picture of one part, in use or not, oldest first. */
export function usePartPictures(partId) {
    return useQuery({
        queryKey: [KEY, 'part', partId],
        enabled: !!partId,
        queryFn: async () => {
            const { data, error } = await supabase
                .from('part_pictures')
                .select(PICTURE_COLUMNS)
                .eq('part_id', partId)
                .order('added_at')
                .order('id')
            if (error) throw error
            return data ?? []
        },
    })
}

/** A part's Picture history, newest first. */
export function usePartPictureHistory(partId) {
    return useQuery({
        queryKey: [KEY, 'history', partId],
        enabled: !!partId,
        queryFn: async () => {
            const { data, error } = await supabase
                .from('part_picture_events')
                .select('id, action, picture_ids, reason, detail, where_kind, performed_by_name, created_at, purchase_invoice:purchase_invoices(purchase_number)')
                .eq('part_id', partId)
                .order('created_at', { ascending: false })
                .order('id')
            if (error) throw error
            return data ?? []
        },
    })
}

/** The part a /parts/PRT-57 address names, with its stock per workshop and company. */
export function usePartByCode(value) {
    const code = parsePartCode(value)
    return useQuery({
        queryKey: ['parts', 'by_code', code],
        enabled: code != null,
        queryFn: async () => {
            const { data, error } = await supabase
                .from('parts')
                .select('id, part_code, name, part_number, unit, part_stock(company, quantity, location:workshop_locations(id, name))')
                .eq('part_code', code)
                .maybeSingle()
            if (error) throw error
            return data
        },
    })
}

/**
 * Uploads pictures to Drive (shrunk, named after the part and the day, shared by link)
 * and adds them to the part. `pictures` is [{ file, caption? }]. Uploads that fail are
 * skipped and counted; the rest are saved. Returns { eventId, saved, failed }.
 */
export function useAddPartPictures() {
    const queryClient = useQueryClient()
    return useMutation({
        mutationFn: async ({ part, pictures, where, purchaseInvoiceId = null }) => {
            const results = await Promise.allSettled(pictures.map(async ({ file, caption }, i) => {
                const small = await resizeImage(file)
                const name = pictureFileName(part, pictures.length > 1 ? i + 1 : 1)
                const { url, fileId } = await uploadToDrive(small, { name, shareByLink: true, withFileId: true })
                return { drive_file_id: fileId, drive_url: url, caption: caption?.trim() || null }
            }))
            const uploaded = results.filter(r => r.status === 'fulfilled').map(r => r.value)
            const failed = results.length - uploaded.length
            if (uploaded.length === 0) {
                const reason = results.find(r => r.status === 'rejected')?.reason
                throw new Error(reason?.message || 'The pictures could not be uploaded. Please try again.')
            }
            const { data, error } = await supabase.rpc('add_part_pictures', {
                p_part_id: part.id,
                p_change: { where, purchase_invoice_id: purchaseInvoiceId, pictures: uploaded },
            })
            if (error) throw error
            return { eventId: data?.event_id ?? null, saved: uploaded.length, failed }
        },
        onSuccess: () => queryClient.invalidateQueries({ queryKey: [KEY] }),
    })
}

/** Make Main, take out of use ({ reason }), put back in use, or change the caption. */
export function useChangePartPicture() {
    const queryClient = useQueryClient()
    return useMutation({
        mutationFn: async ({ pictureId, change }) => {
            const { error } = await supabase.rpc('change_part_picture', { p_picture_id: pictureId, p_change: change })
            if (error) throw error
        },
        onSuccess: () => queryClient.invalidateQueries({ queryKey: [KEY] }),
    })
}

/** After Record Purchase / Record Refurbishment saves, give its pictures the new PI number. */
export async function stampPicturesWithPurchase(eventIds, purchaseInvoiceId) {
    if (!eventIds?.length || !purchaseInvoiceId) return
    const { error } = await supabase.rpc('stamp_part_picture_purchase', {
        p_change: { event_ids: eventIds, purchase_invoice_id: purchaseInvoiceId },
    })
    if (error) throw error
}

-- MAIN-246: stock found in a stock audit has no bill, so a spare transfer drawing it carries no GST.
-- Before this, a found lot borrowed the GST rate of the part's last purchase or opening price
-- (part_latest_cost_gst_rate), or 0% when it had none. Found draws now form their own
-- breakdown row: rate 0 and no_bill true, never merged with stock bought on a 0% bill.
-- Read by spare_transfer_quote (live transfers, frozen once confirmed) and by
-- post_backfill_spare_transfers / refresh_backfill_transfers (backfilled ones follow it).
CREATE OR REPLACE FUNCTION public.spare_draw_quote(p_issue_part_id uuid, p_from text) RETURNS jsonb
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
    WITH d AS (
        SELECT d.quantity, d.amount,
               (d.found_audit_item_id IS NOT NULL) AS no_bill,
               CASE WHEN d.found_audit_item_id IS NOT NULL THEN 0
                    ELSE coalesce(pii.gst_rate, o.gst_rate, 0) END::numeric AS rate
        FROM   public.stock_cost_draws d
        LEFT JOIN public.purchase_invoice_items pii ON pii.id = d.purchase_item_id
        LEFT JOIN public.opening_stock_lots     o   ON o.id   = d.opening_lot_id
        WHERE  d.issue_part_id = p_issue_part_id AND d.company = p_from
    ), r AS (
        SELECT rate, no_bill, sum(amount) AS incl,
               round(sum(amount) * 100 / (100 + rate), 2) AS before
        FROM   d WHERE amount IS NOT NULL GROUP BY rate, no_bill
    )
    SELECT jsonb_build_object(
        'quantity',      (SELECT coalesce(sum(quantity), 0) FROM d),
        'amount',        coalesce((SELECT sum(incl) FROM r), 0),
        'gst',           coalesce((SELECT sum(incl - before) FROM r), 0),
        'gst_breakdown', coalesce((SELECT jsonb_agg(
                                       jsonb_build_object('rate', rate, 'before_gst', before,
                                                          'gst', incl - before, 'incl_gst', incl)
                                       || CASE WHEN no_bill THEN jsonb_build_object('no_bill', true) ELSE '{}'::jsonb END
                                       ORDER BY no_bill, rate) FROM r), '[]'::jsonb),
        'priced',        NOT EXISTS (SELECT 1 FROM d WHERE amount IS NULL))
$$;

COMMENT ON FUNCTION public.spare_draw_quote(uuid, text) IS
    'MAIN-159: the amount, GST and GST breakdown of a spare''s draws on one company''s stock, at first-in-first-out cost incl. GST. MAIN-246: stock found in a stock audit has no bill, so its draws carry no GST and form their own breakdown row (no_bill: true).';

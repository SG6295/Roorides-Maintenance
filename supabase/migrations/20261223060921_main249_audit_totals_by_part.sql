-- MAIN-249: a completed audit's Counted and Mismatches count parts, not company lines.
-- The screens show one row per part; Past audits reads these totals, so a part both
-- companies hold was counted twice there. Nothing else changes in Complete.

CREATE OR REPLACE FUNCTION public.complete_stock_audit(p_audit_id uuid) RETURNS uuid
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
    v_role        text;
    v_name        text;
    v_status      text;
    v_location    uuid;
    r             RECORD;
    v_live        numeric;
    v_unit_value  numeric;
    v_total       integer := 0;
    v_var_parts   integer := 0;
    v_net_units   numeric := 0;
    v_net_value   numeric := 0;
    v_unvalued    integer := 0;
    v_unexplained integer;
    v_no_cost     integer;
    v_no_cost_names text;
    v_changed     text;
    v_audit_ref   text;
BEGIN
    SELECT role, name INTO v_role, v_name FROM public.users WHERE id = auth.uid();
    IF v_role IS NULL OR v_role NOT IN ('finance', 'super_admin') THEN
        RAISE EXCEPTION 'Only finance or a super admin can complete a stock audit.';
    END IF;

    SELECT status, location_id, 'AUD-' || audit_number INTO v_status, v_location, v_audit_ref
    FROM   public.stock_audits WHERE id = p_audit_id FOR UPDATE;

    IF v_status IS NULL THEN
        RAISE EXCEPTION 'That audit no longer exists.';
    END IF;
    IF v_status <> 'review' THEN
        RAISE EXCEPTION 'Only an audit under review can be completed. This one is %.', v_status;
    END IF;

    -- MAIN-248: an entry taken in that has changed since must be taken in again first.
    v_changed := public.audit_late_changed_message(p_audit_id);
    IF v_changed IS NOT NULL THEN
        RAISE EXCEPTION '%', v_changed USING HINT = 'LATE_ENTRY_CHANGED';
    END IF;

    SELECT count(*) INTO v_unexplained
    FROM   public.stock_audit_items i
    WHERE  i.audit_id = p_audit_id
      AND  i.variance <> 0
      AND  COALESCE((SELECT sum(l.quantity)
                     FROM   public.stock_audit_item_reasons l
                     WHERE  l.audit_item_id = i.id), 0) <> abs(i.variance);

    IF v_unexplained > 0 THEN
        RAISE EXCEPTION '% mismatch(es) still need reasons that add up to the difference before the audit can be completed.', v_unexplained;
    END IF;

    -- MAIN-245: stock found is added at the cost per unit finance entered, never at ₹0.
    SELECT count(*), string_agg(public.part_label(i.part_id, i.part_name_snapshot), ', ' ORDER BY i.part_name_snapshot)
    INTO   v_no_cost, v_no_cost_names
    FROM   public.stock_audit_items i
    WHERE  i.audit_id = p_audit_id
      AND  i.variance > 0
      AND  i.found_unit_cost IS NULL;

    IF v_no_cost > 0 THEN
        RAISE EXCEPTION 'Enter the cost per unit (incl. GST) for % found part% before completing: %.',
            v_no_cost, CASE WHEN v_no_cost = 1 THEN '' ELSE 's' END, v_no_cost_names
            USING HINT = 'FOUND_COST_REQUIRED';
    END IF;

    FOR r IN
        SELECT * FROM public.stock_audit_items
        WHERE  audit_id = p_audit_id
        ORDER  BY part_name_snapshot, company
    LOOP
        SELECT quantity INTO v_live
        FROM   public.part_stock
        WHERE  part_id = r.part_id AND location_id = v_location AND company = r.company;
        v_live := COALESCE(v_live, 0);

        -- Latest purchase price per unit, net of discount and before GST — the same
        -- arithmetic purchase_invoice_items.line_total uses.
        SELECT (pii.quantity * pii.unit_price - pii.discount_amount) / NULLIF(pii.quantity, 0)
        INTO   v_unit_value
        FROM   public.purchase_invoice_items pii
        JOIN   public.purchase_invoices pi ON pi.id = pii.invoice_id
        WHERE  pii.part_id = r.part_id
        ORDER  BY pi.invoice_date DESC, pi.created_at DESC
        LIMIT  1;

        -- Stock found is valued at the cost entered, incl. GST (MAIN-245, decision B1).
        -- Shortfalls keep the latest purchase price before GST.
        IF COALESCE(r.variance, 0) > 0 THEN
            v_unit_value := r.found_unit_cost;
        END IF;

        IF COALESCE(r.variance, 0) <> 0 THEN
            -- apply_part_stock_delta guards this too, but it cannot know the count is
            -- what pushed the workshop negative, so check here for a usable message.
            IF v_live + r.variance < 0 THEN
                RAISE EXCEPTION 'Cannot write off % of "%" (%): only % left at this workshop after activity during the audit. Re-count that part and run a fresh audit.',
                    abs(r.variance), public.part_label(r.part_id, r.part_name_snapshot), public.stock_company_label(r.company), v_live;
            END IF;

            PERFORM public.apply_part_stock_delta(r.part_id, v_location, r.company, r.variance,
                jsonb_build_object('kind', 'audit_difference', 'source_id', r.id, 'parent_id', p_audit_id,
                                   'reference', v_audit_ref,
                                   'detail', jsonb_build_object('system_qty', r.system_qty, 'counted_qty', r.counted_qty)));

            v_var_parts := v_var_parts + 1;
            v_net_units := v_net_units + r.variance;

            IF v_unit_value IS NULL THEN
                v_unvalued := v_unvalued + 1;
            ELSE
                v_net_value := v_net_value + round(r.variance * v_unit_value, 2);
            END IF;

            -- One scrap item per Damaged line, so each keeps its own comment. Parts set
            -- to skip scrap at job card closure skip it here too.
            INSERT INTO public.scrap_inventory (
                source_audit_reason_id, part_id_snapshot, part_name_snapshot,
                part_number_snapshot, quantity_snapshot, unit_snapshot, notes,
                status, location_id, company, created_by
            )
            SELECT l.id, r.part_id, r.part_name_snapshot, r.part_number_snapshot,
                   l.quantity, r.unit_snapshot, l.notes,
                   'in_storage'::public.scrap_item_status, v_location, r.company, auth.uid()
            FROM   public.stock_audit_item_reasons l
            JOIN   public.parts p ON p.id = r.part_id
            WHERE  l.audit_item_id = r.id
              AND  l.reason = 'damaged'
              AND  NOT p.default_exclude_from_scrap;
        END IF;

        UPDATE public.stock_audit_items
        SET moved_during_audit  = v_live - (r.system_qty + r.late_qty),
            applied_delta       = COALESCE(r.variance, 0),
            final_qty           = v_live + COALESCE(r.variance, 0),
            unit_value_snapshot = v_unit_value,
            variance_value      = CASE
                                      WHEN v_unit_value IS NULL THEN NULL
                                      ELSE round(COALESCE(r.variance, 0) * v_unit_value, 2)
                                  END
        WHERE id = r.id;

        v_total := v_total + 1;
    END LOOP;

    -- MAIN-249: the totals count parts, not company lines, as the screens show them.
    SELECT count(DISTINCT part_id),
           count(DISTINCT part_id) FILTER (WHERE COALESCE(applied_delta, 0) <> 0)
    INTO   v_total, v_var_parts
    FROM   public.stock_audit_items
    WHERE  audit_id = p_audit_id;

    UPDATE public.stock_audits
    SET status            = 'completed',
        completed_by      = auth.uid(),
        completed_by_name = COALESCE(v_name, ''),
        completed_at      = now(),
        total_parts       = v_total,
        variance_parts    = v_var_parts,
        net_units         = v_net_units,
        net_value         = v_net_value,
        unvalued_parts    = v_unvalued
    WHERE id = p_audit_id;

    RETURN p_audit_id;
END;
$$;

-- Completed audits recounted the same way (prod has none; staging's AUD-2 … AUD-8).
UPDATE public.stock_audits a
SET    total_parts    = x.parts,
       variance_parts = x.var_parts
FROM  (SELECT audit_id,
              count(DISTINCT part_id) AS parts,
              count(DISTINCT part_id) FILTER (WHERE COALESCE(applied_delta, 0) <> 0) AS var_parts
       FROM   public.stock_audit_items
       GROUP  BY audit_id) x
WHERE  x.audit_id = a.id
  AND  a.status = 'completed'
  AND  (a.total_parts IS DISTINCT FROM x.parts OR a.variance_parts IS DISTINCT FROM x.var_parts);

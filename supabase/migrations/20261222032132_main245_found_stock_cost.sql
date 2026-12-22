-- MAIN-245: stock found in an audit gets a cost per unit (incl. GST), entered by finance on the
-- review screen and prefilled from the part's last price. Before this, completing an audit gave
-- found stock the part's latest price at every cost rebuild (so later purchases re-priced it),
-- or ₹0 when the part had never been priced.

ALTER TABLE public.stock_audit_items
    ADD COLUMN found_unit_cost numeric(12,2);

ALTER TABLE public.stock_audit_items
    ADD CONSTRAINT stock_audit_items_found_unit_cost_check
    CHECK (found_unit_cost IS NULL OR found_unit_cost > 0);

COMMENT ON COLUMN public.stock_audit_items.found_unit_cost IS
    'MAIN-245: cost per unit incl. GST of stock found (variance above 0), entered on the review screen. The found lot''s cost in part_cost_lots, and the line''s value at completion. Required to complete; cleared when a corrected sheet changes the count.';

-- ── The prefill: the part's last price and where it came from ─────────────────────────────
-- Same order as part_latest_unit_cost (latest purchase, else latest opening price), which stays
-- the part's "last price" (decision C1). Read as the computed field
-- last_price:stock_audit_item_last_price. SECURITY INVOKER: finance and execs read purchases and
-- opening lots under their own policies.
CREATE OR REPLACE FUNCTION public.stock_audit_item_last_price(i public.stock_audit_items)
RETURNS jsonb
    LANGUAGE sql STABLE
    SET search_path TO 'public'
    AS $$
    SELECT jsonb_strip_nulls(jsonb_build_object(
               'unit_cost',       round(x.cost, 2),
               'source',          x.source,
               'purchase_number', x.purchase_number,
               'invoice_date',    x.invoice_date))
    FROM (
        SELECT ((pii.quantity * pii.unit_price - pii.discount_amount) * (1 + pii.gst_rate / 100.0)) / pii.quantity AS cost,
               'purchase'::text AS source, pi.purchase_number, pi.invoice_date,
               1 AS r, pi.invoice_date::timestamp AS t, pi.created_at AS t2
        FROM   public.purchase_invoice_items pii
        JOIN   public.purchase_invoices pi ON pi.id = pii.invoice_id
        WHERE  pii.part_id = i.part_id AND NOT public.is_workshop_move_invoice(pi.purchase_number)
        UNION ALL
        SELECT o.unit_cost, 'opening', NULL, NULL,
               0, o.created_at AT TIME ZONE 'UTC', o.created_at AT TIME ZONE 'UTC'
        FROM   public.opening_stock_lots o
        WHERE  o.part_id = i.part_id
    ) x
    WHERE x.cost IS NOT NULL
    ORDER BY x.r DESC, x.t DESC, x.t2 DESC
    LIMIT 1;
$$;

COMMENT ON FUNCTION public.stock_audit_item_last_price(public.stock_audit_items) IS
    'MAIN-245: the part''s last price per unit incl. GST (latest purchase, else latest opening price) with its source, to prefill Cost per unit on the stock audit review screen. NULL when the part has no price.';

REVOKE ALL ON FUNCTION public.stock_audit_item_last_price(public.stock_audit_items) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.stock_audit_item_last_price(public.stock_audit_items) TO authenticated, service_role;

-- ── Found stock is costed at the cost entered ─────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.part_cost_lots(p_part_id uuid, p_company text) RETURNS TABLE(kind text, lot_id uuid, quantity numeric, unit_cost numeric, rnk integer, at_time timestamp without time zone, recorded_at timestamp without time zone)
    LANGUAGE plpgsql STABLE
    SET search_path TO 'public'
    AS $$
BEGIN
    -- Times here are timestamp WITHOUT time zone holding UTC, like purchase_invoices and
    -- stock_audits. opening_stock_lots.created_at is timestamptz, so it is turned into
    -- UTC explicitly rather than by the session time zone (MAIN-171).
    -- Stock found in an audit takes the cost per unit finance entered (MAIN-245), fixed at
    -- completion. A found line without one (none existed when this shipped) has no price, so
    -- what is drawn from it reads as a price missing rather than ₹0.
    RETURN QUERY
    SELECT 'opening'::text, o.id, o.quantity::numeric, o.unit_cost::numeric, 0,
           o.created_at AT TIME ZONE 'UTC', o.created_at AT TIME ZONE 'UTC'
    FROM   public.opening_stock_lots o
    WHERE  o.part_id = p_part_id AND o.company = p_company
    UNION ALL
    SELECT 'purchase', pii.id, pii.quantity::numeric,
           ((pii.quantity * pii.unit_price - pii.discount_amount) * (1 + pii.gst_rate / 100.0)) / pii.quantity,
           1, pi.invoice_date::timestamp, pi.created_at
    FROM   public.purchase_invoice_items pii
    JOIN   public.purchase_invoices pi ON pi.id = pii.invoice_id
    WHERE  pii.part_id = p_part_id AND pi.billed_to = p_company
      AND  NOT public.is_workshop_move_invoice(pi.purchase_number)
    UNION ALL
    SELECT 'found', i.id, i.applied_delta::numeric, i.found_unit_cost::numeric, 1, a.completed_at, a.completed_at
    FROM   public.stock_audit_items i
    JOIN   public.stock_audits a ON a.id = i.audit_id
    WHERE  a.status = 'completed' AND i.part_id = p_part_id AND i.company = p_company
      AND  i.applied_delta > 0;
END;
$$;

COMMENT ON FUNCTION public.part_latest_unit_cost(p_part_id uuid) IS 'MAIN-187: a part''s latest cost per unit incl. GST — latest purchase, else latest opening price. The limit of a scrap transfer; mirrored by stock_audit_item_last_price for the audit prefill (MAIN-245). A cost entered in a stock audit does not count.';

-- ── Saving reasons and costs ──────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.set_stock_audit_reasons(p_audit_id uuid, p_items jsonb) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
    v_role      text;
    v_status    text;
    r           RECORD;
    l           RECORD;
    v_item_id   uuid;
    v_variance  numeric;
    v_part_name text;
    v_total     numeric;
    v_sort      integer;
    v_cost      numeric;
BEGIN
    SELECT role INTO v_role FROM public.users WHERE id = auth.uid();
    IF v_role IS NULL OR v_role NOT IN ('finance', 'super_admin') THEN
        RAISE EXCEPTION 'Only finance or a super admin can explain an audit mismatch.';
    END IF;

    SELECT status INTO v_status FROM public.stock_audits WHERE id = p_audit_id FOR UPDATE;
    IF v_status IS NULL THEN
        RAISE EXCEPTION 'That audit no longer exists.';
    END IF;
    IF v_status <> 'review' THEN
        RAISE EXCEPTION 'Reasons can only be set while the audit is under review. This one is %.', v_status;
    END IF;

    FOR r IN
        SELECT (elem->>'part_id')::uuid AS part_id,
               COALESCE(NULLIF(elem->>'company', ''), 'nvs_travels') AS company,
               elem ? 'lines' AS has_lines,
               COALESCE(elem->'lines', '[]'::jsonb) AS lines,
               elem ? 'unit_cost' AS has_cost,
               elem->'unit_cost' AS unit_cost
        FROM   jsonb_array_elements(p_items) AS elem
    LOOP
        v_item_id := NULL;
        SELECT id, variance, public.part_label(part_id, part_name_snapshot) INTO v_item_id, v_variance, v_part_name
        FROM   public.stock_audit_items
        WHERE  audit_id = p_audit_id AND part_id = r.part_id AND company = r.company;

        IF v_item_id IS NULL THEN
            RAISE EXCEPTION 'One of those parts is not part of this audit.';
        END IF;

        -- MAIN-245: the cost per unit of stock found. A JSON null clears it.
        IF r.has_cost THEN
            v_cost := CASE WHEN jsonb_typeof(r.unit_cost) = 'null' THEN NULL
                           ELSE (r.unit_cost #>> '{}')::numeric END;
            IF v_cost IS NOT NULL THEN
                IF COALESCE(v_variance, 0) <= 0 THEN
                    RAISE EXCEPTION 'A cost per unit only applies to stock found (%).', v_part_name
                        USING HINT = 'FOUND_COST_NOT_FOUND_LINE';
                END IF;
                IF v_cost <= 0 THEN
                    RAISE EXCEPTION 'Enter an amount above ₹0 (%).', v_part_name
                        USING HINT = 'FOUND_COST_NOT_POSITIVE';
                END IF;
                IF v_cost <> round(v_cost, 2) THEN
                    RAISE EXCEPTION 'Up to 2 decimal places (%).', v_part_name
                        USING HINT = 'FOUND_COST_DECIMALS';
                END IF;
            END IF;
            UPDATE public.stock_audit_items SET found_unit_cost = v_cost WHERE id = v_item_id;
        END IF;

        -- A line sent with only a cost keeps its saved reasons (MAIN-245).
        CONTINUE WHEN NOT r.has_lines;

        DELETE FROM public.stock_audit_item_reasons WHERE audit_item_id = v_item_id;

        v_total := 0;
        v_sort  := 0;

        FOR l IN
            SELECT round((e->>'quantity')::numeric, 2) AS quantity,
                   NULLIF(btrim(COALESCE(e->>'reason', '')), '') AS reason,
                   NULLIF(btrim(COALESCE(e->>'notes',  '')), '') AS notes
            FROM   jsonb_array_elements(r.lines) AS e
        LOOP
            IF l.quantity IS NULL OR l.quantity <= 0 THEN
                RAISE EXCEPTION 'Every reason needs a quantity above zero (%).', v_part_name;
            END IF;
            IF l.reason IS NULL THEN
                RAISE EXCEPTION 'Every line needs a reason (%).', v_part_name;
            END IF;
            IF l.reason NOT IN ('missing', 'stolen', 'damaged', 'found', 'other') THEN
                RAISE EXCEPTION 'Unknown reason "%".', l.reason;
            END IF;
            IF l.reason = 'other' AND l.notes IS NULL THEN
                RAISE EXCEPTION 'A note is required when the reason is Other (%).', v_part_name;
            END IF;
            IF l.reason = 'found' AND COALESCE(v_variance, 0) <= 0 THEN
                RAISE EXCEPTION 'Found / excess only applies where more was counted than expected (%).', v_part_name;
            END IF;
            IF l.reason IN ('missing', 'stolen', 'damaged') AND COALESCE(v_variance, 0) >= 0 THEN
                RAISE EXCEPTION 'Missing, Stolen and Damaged only apply to a shortfall (%).', v_part_name;
            END IF;

            INSERT INTO public.stock_audit_item_reasons (audit_item_id, quantity, reason, notes, sort_order)
            VALUES (v_item_id, l.quantity, l.reason, l.notes, v_sort);

            v_total := v_total + l.quantity;
            v_sort  := v_sort + 1;
        END LOOP;

        IF v_total > abs(COALESCE(v_variance, 0)) THEN
            RAISE EXCEPTION 'The quantities for "%" add up to %, more than the difference of %.',
                v_part_name, v_total, abs(COALESCE(v_variance, 0));
        END IF;
    END LOOP;
END;
$$;

-- ── A corrected sheet clears a cost where the count changed ──────────────────────────────
CREATE OR REPLACE FUNCTION public.submit_stock_audit_counts(p_audit_id uuid, p_counts jsonb) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
    v_role     text;
    v_name     text;
    v_status   text;
    v_location uuid;
    r          RECORD;
    v_blank    integer;
BEGIN
    SELECT role, name INTO v_role, v_name FROM public.users WHERE id = auth.uid();
    IF v_role IS NULL OR v_role NOT IN ('finance', 'super_admin') THEN
        RAISE EXCEPTION 'Only finance or a super admin can upload a count sheet.';
    END IF;

    SELECT status, location_id INTO v_status, v_location
    FROM   public.stock_audits WHERE id = p_audit_id FOR UPDATE;

    IF v_status IS NULL THEN
        RAISE EXCEPTION 'That audit no longer exists.';
    END IF;
    IF v_status NOT IN ('counting', 'review') THEN
        RAISE EXCEPTION 'This audit is already % and cannot take new counts.', v_status;
    END IF;

    FOR r IN
        SELECT (elem->>'part_id')::uuid        AS part_id,
               (elem->>'counted_qty')::numeric AS counted_qty,
               NULLIF(elem->>'company', '')    AS company
        FROM   jsonb_array_elements(p_counts) AS elem
    LOOP
        IF r.part_id IS NULL OR r.counted_qty IS NULL THEN
            RAISE EXCEPTION 'Every row on the sheet needs a part and a counted quantity.';
        END IF;
        IF r.counted_qty < 0 THEN
            RAISE EXCEPTION 'A counted quantity cannot be negative.';
        END IF;
        IF r.company IS NULL OR r.company NOT IN ('nvs_travels', 'nvs_travel_solutions') THEN
            RAISE EXCEPTION 'Every row on the sheet needs Belongs to: NVS Travels or NVS Travel Solutions Pvt Ltd.';
        END IF;

        -- A changed count makes the explanation of the old difference meaningless.
        DELETE FROM public.stock_audit_item_reasons l
        USING  public.stock_audit_items i
        WHERE  l.audit_item_id = i.id
          AND  i.audit_id = p_audit_id
          AND  i.part_id = r.part_id
          AND  i.company = r.company
          AND  i.counted_qty IS DISTINCT FROM r.counted_qty;

        -- ...and so does a cost per unit typed for the old found quantity (MAIN-245).
        UPDATE public.stock_audit_items
        SET counted_qty     = r.counted_qty,
            found_unit_cost = CASE WHEN counted_qty IS DISTINCT FROM r.counted_qty
                                   THEN NULL ELSE found_unit_cost END
        WHERE audit_id = p_audit_id AND part_id = r.part_id AND company = r.company;

        IF NOT FOUND THEN
            -- Written onto a blank row: stock the app did not know was here.
            INSERT INTO public.stock_audit_items (
                audit_id, part_id, company, part_name_snapshot, part_number_snapshot,
                unit_snapshot, system_qty, counted_qty, was_found_row
            )
            SELECT p_audit_id, p.id, r.company, p.name, p.part_number, COALESCE(p.unit, 'pcs'),
                   COALESCE(ps.quantity, 0), r.counted_qty, true
            FROM   public.parts p
            LEFT   JOIN public.part_stock ps
                   ON ps.part_id = p.id AND ps.location_id = v_location AND ps.company = r.company
            WHERE  p.id = r.part_id;

            IF NOT FOUND THEN
                RAISE EXCEPTION 'A part written onto the sheet is no longer in the catalogue. Choose the file again.';
            END IF;
        END IF;
    END LOOP;

    -- A corrected sheet (MAIN-133) replaces the earlier upload: a found row it no longer
    -- has is dropped, with its reasons (ON DELETE CASCADE). Printed lines are never
    -- dropped; the check below requires every one of them.
    DELETE FROM public.stock_audit_items i
    WHERE  i.audit_id = p_audit_id
      AND  i.was_found_row
      AND  NOT EXISTS (
               SELECT 1 FROM jsonb_array_elements(p_counts) AS elem
               WHERE  (elem->>'part_id')::uuid = i.part_id
                 AND  NULLIF(elem->>'company', '') = i.company);

    -- Nothing printed on the sheet may come back blank.
    SELECT count(*) INTO v_blank
    FROM   public.stock_audit_items
    WHERE  audit_id = p_audit_id AND counted_qty IS NULL;

    IF v_blank > 0 THEN
        RAISE EXCEPTION '% part(s) on the sheet have no counted quantity. Every row must be filled in before the sheet can be uploaded.', v_blank;
    END IF;

    UPDATE public.stock_audits
    SET status                  = 'review',
        counts_uploaded_by      = auth.uid(),
        counts_uploaded_by_name = COALESCE(v_name, ''),
        counts_uploaded_at      = now()
    WHERE id = p_audit_id;
END;
$$;


-- ── Completing needs every found line's cost, and values found lines at it ───────────────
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
BEGIN
    SELECT role, name INTO v_role, v_name FROM public.users WHERE id = auth.uid();
    IF v_role IS NULL OR v_role NOT IN ('finance', 'super_admin') THEN
        RAISE EXCEPTION 'Only finance or a super admin can complete a stock audit.';
    END IF;

    SELECT status, location_id INTO v_status, v_location
    FROM   public.stock_audits WHERE id = p_audit_id FOR UPDATE;

    IF v_status IS NULL THEN
        RAISE EXCEPTION 'That audit no longer exists.';
    END IF;
    IF v_status <> 'review' THEN
        RAISE EXCEPTION 'Only an audit under review can be completed. This one is %.', v_status;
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

            PERFORM public.apply_part_stock_delta(r.part_id, v_location, r.company, r.variance);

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
        SET moved_during_audit  = v_live - r.system_qty,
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


COMMENT ON COLUMN public.stock_audit_items.unit_value_snapshot IS 'Value per unit frozen at completion: for stock found, the cost per unit entered incl. GST (MAIN-245); for a shortfall, the latest purchase price net of discount and before GST, NULL when the part has never been purchased.';

-- ── Part page History: a found row reads the cost entered ────────────────────────────────
CREATE OR REPLACE FUNCTION public.get_part_history(p_query jsonb) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
    v_part_id uuid := (p_query ->> 'part_id')::uuid;
    v_result  jsonb;
BEGIN
    IF NOT (public.is_maintenance_exec() OR public.is_finance()) THEN
        RAISE EXCEPTION 'Only finance and maintenance executives can see a part''s history.' USING ERRCODE = '42501';
    END IF;
    IF v_part_id IS NULL OR NOT EXISTS (SELECT 1 FROM public.parts WHERE id = v_part_id) THEN
        RAISE EXCEPTION 'Unknown part.' USING ERRCODE = '22023';
    END IF;

    WITH ev AS (
        -- Opening stock: what never came in on a recorded purchase (MAIN-158).
        SELECT '-infinity'::timestamptz AS at, 0 AS seq, o.created_at AS recorded, o.id,
               'opening'::text AS kind, NULL::date AS day,
               o.quantity::numeric AS qty_in, 0::numeric AS qty_out,
               o.unit_cost::numeric AS unit_cost,
               jsonb_build_object('company', o.company) AS detail
        FROM   public.opening_stock_lots o
        WHERE  o.part_id = v_part_id

        UNION ALL
        -- Purchases and refurbishments. PI-176/180/183/185 were moves from Bannerghatta
        -- recorded as ₹1 purchases before stock transfers existed: shown as a move.
        SELECT pi.invoice_date::timestamp AT TIME ZONE 'Asia/Kolkata', 1,
               pi.created_at AT TIME ZONE 'UTC', pii.id,
               CASE WHEN mv.is_move THEN 'move' ELSE 'purchase' END,
               pi.invoice_date,
               pii.quantity::numeric,
               CASE WHEN mv.is_move THEN pii.quantity::numeric ELSE 0 END,
               CASE WHEN mv.is_move OR pii.quantity = 0 THEN NULL
                    ELSE ((pii.quantity * pii.unit_price - coalesce(pii.discount_amount, 0))
                          * (1 + coalesce(pii.gst_rate, 0) / 100.0)) / pii.quantity END,
               jsonb_strip_nulls(jsonb_build_object(
                   'company',            pi.billed_to,
                   'workshop',           wl.name,
                   'from_workshop',      CASE WHEN mv.is_move THEN 'Bannerghatta' END,
                   'purchase_number',    pi.purchase_number,
                   'purchase_kind',      pi.kind,
                   'invoice_number',     pi.invoice_number,
                   'supplier_id',        CASE WHEN NOT mv.is_move THEN pi.supplier_id END,
                   'supplier_number',    CASE WHEN NOT mv.is_move THEN s.supplier_number END,
                   'supplier_name',      CASE WHEN NOT mv.is_move THEN pi.supplier_name END,
                   'unit_price',         CASE WHEN NOT mv.is_move THEN pii.unit_price END,
                   'gst_rate',           CASE WHEN NOT mv.is_move THEN pii.gst_rate END,
                   'discount_amount',    CASE WHEN NOT mv.is_move THEN pii.discount_amount END))
        FROM   public.purchase_invoice_items pii
        JOIN   public.purchase_invoices pi         ON pi.id = pii.invoice_id
        CROSS JOIN LATERAL (SELECT public.is_workshop_move_invoice(pi.purchase_number) AS is_move) mv
        LEFT JOIN public.workshop_locations wl     ON wl.id = pi.location_id
        LEFT JOIN public.suppliers s               ON s.id  = pi.supplier_id
        WHERE  pii.part_id = v_part_id

        UNION ALL
        -- Spares on in-house job cards. Cost = what the job card's value uses.
        SELECT ip.added_at AT TIME ZONE 'UTC', 2, ip.added_at AT TIME ZONE 'UTC', ip.id,
               'used', ((ip.added_at AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Kolkata')::date,
               0, ip.quantity_used::numeric,
               public.spare_cost_amount(ip.id) / nullif(ip.quantity_used, 0),
               jsonb_strip_nulls(jsonb_build_object(
                   'company',           coalesce(t.from_company,
                                                 (SELECT k FROM jsonb_object_keys(ip.stock_draws) k
                                                  ORDER BY (k = public.job_card_stock_company(jc.id)) DESC LIMIT 1),
                                                 'nvs_travels'),
                   'workshop',          wl.name,
                   'job_card_number',   jc.job_card_number,
                   'vehicle_number',    jc.vehicle_number,
                   'issue_category',    i.category::text,
                   'issue_description', i.description,
                   'transfer_from',     t.from_company,
                   'transfer_to',       t.to_company,
                   'transfer_quantity', t.quantity))
        FROM   public.issue_parts ip
        JOIN   public.issues i                     ON i.id  = ip.issue_id
        JOIN   public.job_cards jc                 ON jc.id = i.job_card_id
        LEFT JOIN public.workshop_locations wl     ON wl.id = jc.location_id
        LEFT JOIN public.spare_transfers t         ON t.issue_part_id = ip.id AND t.status = 'Active'
        WHERE  ip.part_id = v_part_id
          AND  (ip.stock_draws <> '{}'::jsonb OR jc.type::text = 'InHouse')

        UNION ALL
        -- A spare since removed: its use, as it stood when it was removed …
        SELECT coalesce(r.added_at, r.removed_at), 2, coalesce(r.added_at, r.removed_at), r.issue_part_id,
               'used', (coalesce(r.added_at, r.removed_at) AT TIME ZONE 'Asia/Kolkata')::date,
               0, r.quantity,
               r.cost / nullif(r.quantity, 0),
               jsonb_strip_nulls(jsonb_build_object(
                   'company',           coalesce(r.transfer_from,
                                                 (SELECT k FROM jsonb_object_keys(r.stock_draws) k LIMIT 1), 'nvs_travels'),
                   'workshop',          r.workshop_name,
                   'job_card_number',   r.job_card_number,
                   'vehicle_number',    r.vehicle_number,
                   'issue_category',    r.issue_category,
                   'issue_description', r.issue_description,
                   'transfer_from',     r.transfer_from,
                   'transfer_to',       r.transfer_to,
                   'transfer_quantity', r.transfer_quantity,
                   'removed',           true))
        FROM   public.spare_removals r
        WHERE  r.part_id = v_part_id

        UNION ALL
        -- … and its return to stock.
        SELECT r.removed_at, 3, r.removed_at, r.id,
               'returned', (r.removed_at AT TIME ZONE 'Asia/Kolkata')::date,
               r.quantity, 0,
               r.cost / nullif(r.quantity, 0),
               jsonb_strip_nulls(jsonb_build_object(
                   'company',           coalesce(r.transfer_from,
                                                 (SELECT k FROM jsonb_object_keys(r.stock_draws) k LIMIT 1), 'nvs_travels'),
                   'workshop',          r.workshop_name,
                   'job_card_number',   r.job_card_number,
                   'vehicle_number',    r.vehicle_number,
                   'transfer_from',     r.transfer_from,
                   'transfer_to',       r.transfer_to,
                   'transfer_quantity', r.transfer_quantity,
                   'removed_by_name',   r.removed_by_name))
        FROM   public.spare_removals r
        WHERE  r.part_id = v_part_id

        UNION ALL
        -- Moves between workshops: the same quantity in and out.
        SELECT st.transferred_at AT TIME ZONE 'UTC', 4, st.transferred_at AT TIME ZONE 'UTC', sti.id,
               'move', ((st.transferred_at AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Kolkata')::date,
               sti.quantity::numeric, sti.quantity::numeric, NULL::numeric,
               jsonb_strip_nulls(jsonb_build_object(
                   'company',       sti.company,
                   'from_workshop', wf.name,
                   'workshop',      wt.name,
                   'notes',         st.notes))
        FROM   public.stock_transfer_items sti
        JOIN   public.stock_transfers st           ON st.id = sti.transfer_id
        LEFT JOIN public.workshop_locations wf     ON wf.id = st.from_location_id
        LEFT JOIN public.workshop_locations wt     ON wt.id = st.to_location_id
        WHERE  sti.part_id = v_part_id

        UNION ALL
        -- Completed stock-audit differences. A loss costs what its lots cost; stock found
        -- takes the cost its lot was given.
        SELECT a.completed_at AT TIME ZONE 'UTC', 5, a.completed_at AT TIME ZONE 'UTC', it.id,
               'audit', ((a.completed_at AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Kolkata')::date,
               greatest(it.applied_delta, 0)::numeric, greatest(-it.applied_delta, 0)::numeric,
               CASE WHEN it.applied_delta < 0
                    THEN (SELECT sum(d.amount) / nullif(sum(d.quantity), 0)
                          FROM public.stock_cost_draws d
                          WHERE d.audit_item_id = it.id AND d.unit_cost IS NOT NULL)
                    ELSE coalesce((SELECT max(d.unit_cost) FROM public.stock_cost_draws d
                                   WHERE d.found_audit_item_id = it.id),
                                  it.found_unit_cost) END,
               jsonb_strip_nulls(jsonb_build_object(
                   'company',      it.company,
                   'workshop',     wl.name,
                   'audit_id',     a.id,
                   'audit_number', a.audit_number,
                   'reasons',      (SELECT jsonb_agg(jsonb_build_object(
                                               'quantity', r.quantity, 'reason', r.reason, 'notes', r.notes)
                                           ORDER BY r.sort_order)
                                    FROM public.stock_audit_item_reasons r WHERE r.audit_item_id = it.id)))
        FROM   public.stock_audit_items it
        JOIN   public.stock_audits a               ON a.id = it.audit_id
        LEFT JOIN public.workshop_locations wl     ON wl.id = a.location_id
        WHERE  it.part_id = v_part_id AND a.status = 'completed' AND it.applied_delta <> 0
    ),
    run AS (
        SELECT ev.*,
               row_number() OVER w AS n,
               sum(ev.qty_in - ev.qty_out) OVER w AS stock_after
        FROM   ev
        WINDOW w AS (ORDER BY ev.at, ev.seq, ev.recorded, ev.id ROWS UNBOUNDED PRECEDING)
    )
    SELECT jsonb_build_object(
        'stock_now', coalesce((SELECT sum(quantity) FROM public.part_stock WHERE part_id = v_part_id), 0),
        'rows', coalesce(jsonb_agg(jsonb_build_object(
                    'id',          run.kind || ':' || run.id,
                    'n',           run.n,
                    'kind',        run.kind,
                    'day',         run.day,
                    'at',          CASE WHEN run.kind <> 'opening' THEN run.at END,
                    'qty_in',      run.qty_in,
                    'qty_out',     run.qty_out,
                    'unit_cost',   round(run.unit_cost, 4),
                    'stock_after', run.stock_after) || run.detail
                 ORDER BY run.n), '[]'::jsonb))
    INTO   v_result
    FROM   run;

    RETURN v_result;
END;
$$;


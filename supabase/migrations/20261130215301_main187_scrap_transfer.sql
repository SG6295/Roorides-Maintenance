-- MAIN-187: Record Refurbishment can use the other company's scrap through a transfer.
--
-- Until now record_refurbishment refused scrap of a company other than the invoice's
-- Billed to (COMPANY_MISMATCH, MAIN-157). Now such a line is a transfer: the exec gives a
-- value above ₹0 and below the part's latest purchase value incl. GST (quantity × the
-- latest cost per unit — the rule stock found in an audit already uses, now held once in
-- part_latest_unit_cost). The transfer is stored in scrap_transfers and moves both
-- company ledgers like a spare transfer (MAIN-159). Refurbishment lines cannot change
-- (guard_refurbishment_invoice_line), so a transfer is never reversed.

-- The latest cost per unit incl. GST of a part: its latest purchase (by invoice date),
-- else its latest opening price, else NULL. Workshop moves recorded as purchases don't
-- count. Moved here unchanged from part_cost_lots.
CREATE OR REPLACE FUNCTION public.part_latest_unit_cost(p_part_id uuid) RETURNS numeric
    LANGUAGE sql STABLE
    SET search_path TO 'public'
    AS $$
    SELECT x.cost FROM (
        SELECT ((pii.quantity * pii.unit_price - pii.discount_amount) * (1 + pii.gst_rate / 100.0)) / pii.quantity AS cost,
               1 AS r, pi.invoice_date::timestamp AS t, pi.created_at AS t2
        FROM   public.purchase_invoice_items pii
        JOIN   public.purchase_invoices pi ON pi.id = pii.invoice_id
        WHERE  pii.part_id = p_part_id AND NOT public.is_workshop_move_invoice(pi.purchase_number)
        UNION ALL
        SELECT o.unit_cost, 0, o.created_at AT TIME ZONE 'UTC', o.created_at AT TIME ZONE 'UTC'
        FROM   public.opening_stock_lots o
        WHERE  o.part_id = p_part_id
    ) x
    ORDER BY x.r DESC, x.t DESC, x.t2 DESC
    LIMIT 1;
$$;

COMMENT ON FUNCTION public.part_latest_unit_cost(uuid) IS
    'MAIN-187: a part''s latest cost per unit incl. GST — latest purchase, else latest opening price. Used for stock found in an audit (part_cost_lots) and the limit of a scrap transfer.';

CREATE TABLE public.scrap_transfers (
    id                     uuid DEFAULT gen_random_uuid() NOT NULL PRIMARY KEY,
    scrap_refurbishment_id uuid NOT NULL REFERENCES public.scrap_refurbishments(id),
    purchase_invoice_id    uuid NOT NULL REFERENCES public.purchase_invoices(id),
    purchase_number        integer,
    scrap_inventory_id     uuid REFERENCES public.scrap_inventory(id),
    part_id                uuid NOT NULL,
    part_name              text NOT NULL,
    unit                   text,
    quantity               numeric(12,2) NOT NULL,
    from_company           text NOT NULL,
    to_company             text NOT NULL,
    amount                 numeric(14,2) NOT NULL,
    gst                    numeric(14,2) DEFAULT 0 NOT NULL,
    gst_rate               numeric(5,2) DEFAULT 0 NOT NULL,
    limit_amount           numeric(14,2) NOT NULL,
    posted_at              timestamp with time zone DEFAULT now() NOT NULL,
    posted_by              uuid,
    posted_by_name         text,
    CONSTRAINT scrap_transfers_one_per_line UNIQUE (scrap_refurbishment_id),
    CONSTRAINT scrap_transfers_quantity_check CHECK (quantity > 0),
    CONSTRAINT scrap_transfers_amount_check CHECK (amount > 0 AND amount < limit_amount AND gst >= 0 AND gst <= amount),
    CONSTRAINT scrap_transfers_companies_check CHECK (
        from_company IN ('nvs_travels', 'nvs_travel_solutions')
        AND to_company IN ('nvs_travels', 'nvs_travel_solutions')
        AND from_company <> to_company)
);

COMMENT ON TABLE public.scrap_transfers IS
    'MAIN-187: the other company''s scrap used on a refurbishment, at the value the exec gave (above 0, below limit_amount = quantity × the part''s latest cost incl. GST). Written only by record_refurbishment; read into company_ledger_lines. Part, unit and posted_by are snapshots, not foreign keys.';

CREATE INDEX scrap_transfers_from_idx ON public.scrap_transfers (from_company);
CREATE INDEX scrap_transfers_to_idx ON public.scrap_transfers (to_company);
CREATE INDEX scrap_transfers_invoice_idx ON public.scrap_transfers (purchase_invoice_id);

ALTER TABLE public.scrap_transfers ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Exec and finance view scrap transfers" ON public.scrap_transfers
    FOR SELECT USING (public.is_maintenance_exec() OR public.is_finance());

-- What the scrap picker shows as a transfer's limit: the latest cost per unit incl. GST
-- of the scrap's part. Read as a PostgREST computed field (transfer_unit_cost); NULL for
-- anyone who cannot see costs.
CREATE OR REPLACE FUNCTION public.transfer_unit_cost(s public.scrap_inventory) RETURNS numeric
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
    SELECT CASE WHEN public.is_maintenance_exec() OR public.is_finance()
                THEN public.part_latest_unit_cost(s.part_id_snapshot) END;
$$;


CREATE OR REPLACE FUNCTION public.part_cost_lots(p_part_id uuid, p_company text)
 RETURNS TABLE(kind text, lot_id uuid, quantity numeric, unit_cost numeric, rnk integer, at_time timestamp without time zone, recorded_at timestamp without time zone)
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public'
AS $function$
DECLARE
    v_found_cost numeric;
BEGIN
    -- Times here are timestamp WITHOUT time zone holding UTC, like purchase_invoices and
    -- stock_audits. opening_stock_lots.created_at is timestamptz, so it is turned into
    -- UTC explicitly rather than by the session time zone (MAIN-171).
    -- Stock found in an audit takes the part's latest cost (MAIN-187 moved the rule into
    -- part_latest_unit_cost, which a scrap transfer's limit shares).
    v_found_cost := public.part_latest_unit_cost(p_part_id);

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
    SELECT 'found', i.id, i.applied_delta::numeric, coalesce(v_found_cost, 0), 1, a.completed_at, a.completed_at
    FROM   public.stock_audit_items i
    JOIN   public.stock_audits a ON a.id = i.audit_id
    WHERE  a.status = 'completed' AND i.part_id = p_part_id AND i.company = p_company
      AND  i.applied_delta > 0;
END;
$function$;

CREATE OR REPLACE FUNCTION public.record_refurbishment(p_invoice jsonb, p_lines jsonb)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
    v_location    uuid := NULLIF(p_invoice->>'location_id', '')::uuid;
    v_supplier_id uuid := NULLIF(p_invoice->>'supplier_id', '')::uuid;
    v_supplier    text;
    v_inv_date    date := NULLIF(p_invoice->>'invoice_date', '')::date;
    v_inv_value   numeric := NULLIF(p_invoice->>'invoice_value', '')::numeric;
    v_approved    numeric := NULLIF(p_invoice->>'approved_amount', '')::numeric;
    v_advance     numeric := NULLIF(p_invoice->>'advance_amount', '')::numeric;
    v_total       numeric;
    v_invoice_id  uuid;
    v_line        jsonb;
    v_scrap_id    uuid;
    v_scrap       public.scrap_inventory%ROWTYPE;
    v_final_scrap uuid;
    v_part_id     uuid;
    v_part_name   text;
    v_part_number text;
    v_part_unit   text;
    v_refurb_id   uuid;
    v_item_id     uuid;
    v_quantity    numeric;
    v_unit_price  numeric;
    v_comment     text;
    v_seen        uuid[] := '{}';
    v_billed_to   text := NULLIF(p_invoice->>'billed_to', '');
    v_refurb_row  uuid;
    v_transfer    numeric;
    v_unit_cost   numeric;
    v_limit       numeric;
    v_gst_rate    numeric;
    v_purchase_no integer;
    v_posted_by   text;
BEGIN
    IF NOT public.is_maintenance_exec() THEN
        RAISE EXCEPTION '%', json_build_object(
            'error_code',    'UNAUTHORIZED',
            'error_message', 'Only maintenance executives can record a refurbishment.',
            'details',       null
        )::text;
    END IF;

    IF NULLIF(btrim(COALESCE(p_invoice->>'invoice_number', '')), '') IS NULL
       OR v_supplier_id IS NULL
       OR v_inv_date IS NULL
       OR v_location IS NULL THEN
        RAISE EXCEPTION '%', json_build_object(
            'error_code',    'INVOICE_INCOMPLETE',
            'error_message', 'Supplier, invoice number, invoice date and workshop are required.',
            'details',       null
        )::text;
    END IF;

    IF v_billed_to IS NULL OR v_billed_to NOT IN ('nvs_travels', 'nvs_travel_solutions') THEN
        RAISE EXCEPTION '%', json_build_object(
            'error_code',    'BILLED_TO_REQUIRED',
            'error_message', 'Choose who the refurbishment is billed to.',
            'details',       null
        )::text;
    END IF;

    SELECT entity_name INTO v_supplier
    FROM   public.suppliers
    WHERE  id = v_supplier_id AND status = 'approved';

    IF NOT FOUND THEN
        RAISE EXCEPTION '%', json_build_object(
            'error_code',    'SUPPLIER_NOT_APPROVED',
            'error_message', 'Choose an approved supplier.',
            'details',       null
        )::text;
    END IF;

    IF NULLIF(btrim(COALESCE(p_invoice->>'invoice_file_url', '')), '') IS NULL THEN
        RAISE EXCEPTION '%', json_build_object(
            'error_code',    'INVOICE_FILE_REQUIRED',
            'error_message', 'Attach the invoice file.',
            'details',       null
        )::text;
    END IF;

    -- The same rules as the invoice form on a job card or multi-vehicle invoice.
    IF v_inv_date > (now() AT TIME ZONE 'Asia/Kolkata')::date
       OR NULLIF(p_invoice->>'paid_by', '') IS NULL
       OR NULLIF(p_invoice->>'maintenance_payment_status', '') IS NULL
       OR v_inv_value IS NULL OR v_inv_value <= 0
       OR v_approved  IS NULL OR v_approved  < 0 OR v_approved > v_inv_value
       OR v_advance   IS NULL OR v_advance   < 0 OR v_advance  > v_approved THEN
        RAISE EXCEPTION '%', json_build_object(
            'error_code',    'INVOICE_DETAILS_INVALID',
            'error_message', 'Check the invoice details.',
            'details',       null
        )::text;
    END IF;

    IF jsonb_array_length(COALESCE(p_lines, '[]'::jsonb)) = 0 THEN
        RAISE EXCEPTION '%', json_build_object(
            'error_code',    'NO_LINES',
            'error_message', 'Add at least one refurbished part.',
            'details',       null
        )::text;
    END IF;

    -- In id order, so two invoices touching the same rows cannot deadlock.
    PERFORM 1
    FROM    public.scrap_inventory
    WHERE   id IN (SELECT (l->>'scrap_inventory_id')::uuid
                   FROM   jsonb_array_elements(p_lines) l
                   WHERE  l->>'scrap_inventory_id' IS NOT NULL)
    ORDER   BY id
    FOR UPDATE;

    -- Only this function may mark an invoice a refurbishment or add lines to one.
    PERFORM set_config('app.recording_refurbishment', 'on', true);

    INSERT INTO public.purchase_invoices
        (kind, invoice_number, supplier_id, supplier_name, invoice_date, notes, invoice_file_url, location_id, billed_to, created_by)
    VALUES (
        'refurbishment',
        btrim(p_invoice->>'invoice_number'),
        v_supplier_id,
        v_supplier,
        v_inv_date,
        NULLIF(p_invoice->>'notes', ''),
        btrim(p_invoice->>'invoice_file_url'),
        v_location,
        v_billed_to,
        auth.uid()
    )
    RETURNING id INTO v_invoice_id;

    FOR v_line IN SELECT * FROM jsonb_array_elements(p_lines)
    LOOP
        v_scrap_id   := NULLIF(v_line->>'scrap_inventory_id', '')::uuid;
        v_quantity   := round((v_line->>'quantity')::numeric, 2);
        v_unit_price := (v_line->>'unit_price')::numeric;
        v_comment    := NULLIF(btrim(COALESCE(v_line->>'comment', '')), '');

        IF v_quantity IS NULL OR v_quantity <= 0 THEN
            RAISE EXCEPTION '%', json_build_object(
                'error_code',    'INVALID_QUANTITY',
                'error_message', 'Every line needs a quantity above zero.',
                'details',       null
            )::text;
        END IF;
        IF v_unit_price IS NULL OR v_unit_price < 0 THEN
            RAISE EXCEPTION '%', json_build_object(
                'error_code',    'INVALID_PRICE',
                'error_message', 'Every line needs a unit price.',
                'details',       null
            )::text;
        END IF;

        IF v_scrap_id IS NOT NULL THEN
            IF v_scrap_id = ANY(v_seen) THEN
                RAISE EXCEPTION '%', json_build_object(
                    'error_code',    'DUPLICATE_SCRAP_ITEM',
                    'error_message', 'The same scrap item appears more than once.',
                    'details',       json_build_object('duplicate_id', v_scrap_id)
                )::text;
            END IF;
            v_seen := v_seen || v_scrap_id;

            SELECT * INTO v_scrap FROM public.scrap_inventory WHERE id = v_scrap_id;

            IF NOT FOUND OR v_scrap.status <> 'in_storage' THEN
                RAISE EXCEPTION '%', json_build_object(
                    'error_code',    'INVALID_SCRAP_ITEM',
                    'error_message', 'One of those scrap items is no longer in storage. Refresh and try again.',
                    'details',       json_build_object('scrap_inventory_id', v_scrap_id)
                )::text;
            END IF;
            IF v_scrap.location_id <> v_location THEN
                RAISE EXCEPTION '%', json_build_object(
                    'error_code',    'WRONG_WORKSHOP',
                    'error_message', format('"%s" is held at another workshop.', v_scrap.part_name_snapshot),
                    'details',       null
                )::text;
            END IF;
            IF v_quantity > v_scrap.quantity_snapshot THEN
                RAISE EXCEPTION '%', json_build_object(
                    'error_code',    'QUANTITY_EXCEEDS_SCRAP',
                    'error_message', format('Only %s of "%s" is in scrap.', v_scrap.quantity_snapshot, v_scrap.part_name_snapshot),
                    'details',       null
                )::text;
            END IF;

            -- Scrap belongs to a company too (MAIN-157). The other company's scrap may be
            -- used only as a transfer at a value the exec gives: above zero and below the
            -- part's latest purchase value incl. GST (MAIN-187). The refurbished stock is the
            -- Billed to company's, so the value moves between the companies in their ledgers.
            v_transfer := NULL;
            IF v_scrap.company <> v_billed_to THEN
                v_transfer  := round(NULLIF(v_line->>'transfer_value', '')::numeric, 2);
                v_unit_cost := public.part_latest_unit_cost(v_scrap.part_id_snapshot);

                IF v_unit_cost IS NULL OR v_unit_cost <= 0 THEN
                    RAISE EXCEPTION '%', json_build_object(
                        'error_code',    'TRANSFER_NO_PRICE',
                        'error_message', format('"%s" is %s scrap and has no purchase price, so it cannot be transferred to %s.',
                                                v_scrap.part_name_snapshot,
                                                public.stock_company_label(v_scrap.company),
                                                public.stock_company_label(v_billed_to)),
                        'details',       json_build_object('scrap_inventory_id', v_scrap_id)
                    )::text;
                END IF;

                v_limit := round(v_quantity * v_unit_cost, 2);

                IF v_transfer IS NULL OR v_transfer <= 0 THEN
                    RAISE EXCEPTION '%', json_build_object(
                        'error_code',    'TRANSFER_VALUE_REQUIRED',
                        'error_message', format('"%s" is %s scrap. Enter a transfer value above ₹0 to use it for %s.',
                                                v_scrap.part_name_snapshot,
                                                public.stock_company_label(v_scrap.company),
                                                public.stock_company_label(v_billed_to)),
                        'details',       json_build_object('scrap_inventory_id', v_scrap_id)
                    )::text;
                END IF;
                IF v_transfer >= v_limit THEN
                    RAISE EXCEPTION '%', json_build_object(
                        'error_code',    'TRANSFER_VALUE_TOO_HIGH',
                        'error_message', format('The transfer value of "%s" must be less than ₹%s, its purchase value.',
                                                v_scrap.part_name_snapshot,
                                                to_char(v_limit, 'FM999999999990.00')),
                        'details',       json_build_object('scrap_inventory_id', v_scrap_id, 'limit', v_limit)
                    )::text;
                END IF;
            END IF;

            v_part_id := v_scrap.part_id_snapshot;
        ELSE
            v_part_id := NULLIF(v_line->>'original_part_id', '')::uuid;

            IF v_comment IS NULL THEN
                RAISE EXCEPTION '%', json_build_object(
                    'error_code',    'MISSING_COMMENT',
                    'error_message', 'A comment is required for a part that is not in the scrap list.',
                    'details',       null
                )::text;
            END IF;
        END IF;

        -- Locked so two invoices cannot each create a refurbished part for one original.
        SELECT name, part_number, unit INTO v_part_name, v_part_number, v_part_unit
        FROM   public.parts WHERE id = v_part_id FOR UPDATE;

        IF NOT FOUND THEN
            RAISE EXCEPTION '%', json_build_object(
                'error_code',    'INVALID_PART',
                'error_message', 'Choose the original part for every line.',
                'details',       null
            )::text;
        END IF;

        -- Matching on either side means a refurbished part that is scrapped and
        -- refurbished again goes back to the same part.
        v_refurb_id := NULL;
        SELECT refurbished_part_id INTO v_refurb_id
        FROM   public.refurbished_part_links
        WHERE  original_part_id = v_part_id OR refurbished_part_id = v_part_id
        LIMIT  1;

        IF v_refurb_id IS NULL THEN
            -- A part already carrying the refurbished name is that part (MAIN-148), so
            -- originals of the same name share one refurbished part.
            SELECT id INTO v_refurb_id
            FROM   public.parts
            WHERE  name_key = public.part_name_key(v_part_name || ' (Refurbished)');

            IF v_refurb_id IS NULL THEN
                INSERT INTO public.parts (name, part_number, unit, quantity_in_stock)
                VALUES (v_part_name || ' (Refurbished)', v_part_number, v_part_unit, 0)
                RETURNING id INTO v_refurb_id;
            END IF;

            INSERT INTO public.refurbished_part_links (refurbished_part_id, original_part_id)
            VALUES (v_refurb_id, v_part_id);
        END IF;

        -- The insert trigger adds the stock at the invoice's workshop.
        INSERT INTO public.purchase_invoice_items (invoice_id, part_id, quantity, unit_price, gst_rate)
        VALUES (v_invoice_id, v_refurb_id, v_quantity, v_unit_price, COALESCE((v_line->>'gst_rate')::numeric, 0))
        RETURNING id INTO v_item_id;

        v_final_scrap := NULL;
        IF v_scrap_id IS NOT NULL THEN
            IF v_quantity = v_scrap.quantity_snapshot THEN
                UPDATE public.scrap_inventory
                SET    status = 'refurbished', updated_at = now(), updated_by = auth.uid()
                WHERE  id = v_scrap_id;

                v_final_scrap := v_scrap_id;
            ELSE
                -- The original row keeps the remainder, so a sale or write-off of it
                -- still takes a whole row.
                UPDATE public.scrap_inventory
                SET    quantity_snapshot = quantity_snapshot - v_quantity,
                       updated_at = now(), updated_by = auth.uid()
                WHERE  id = v_scrap_id;

                INSERT INTO public.scrap_inventory (
                    source_ticket_id, source_job_card_id, source_issue_id,
                    source_issue_part_id, source_vehicle_number, source_audit_reason_id,
                    part_id_snapshot, part_name_snapshot, part_number_snapshot,
                    quantity_snapshot, unit_snapshot, description, notes, photos, status,
                    received_by, received_at, current_location,
                    outsource_part_disposition_snapshot,
                    outsource_vendor_credit_amount_snapshot,
                    location_id, company, created_by, updated_by
                ) VALUES (
                    v_scrap.source_ticket_id, v_scrap.source_job_card_id, v_scrap.source_issue_id,
                    v_scrap.source_issue_part_id, v_scrap.source_vehicle_number, v_scrap.source_audit_reason_id,
                    v_scrap.part_id_snapshot, v_scrap.part_name_snapshot, v_scrap.part_number_snapshot,
                    v_quantity, v_scrap.unit_snapshot, v_scrap.description, v_scrap.notes, v_scrap.photos, 'refurbished',
                    v_scrap.received_by, v_scrap.received_at, v_scrap.current_location,
                    v_scrap.outsource_part_disposition_snapshot,
                    v_scrap.outsource_vendor_credit_amount_snapshot,
                    v_scrap.location_id, v_scrap.company, v_scrap.created_by, auth.uid()
                )
                RETURNING id INTO v_final_scrap;

                -- The insert trigger re-derives the workshop and company from the job card.
                UPDATE public.scrap_inventory
                SET    location_id = v_scrap.location_id,
                       company     = v_scrap.company
                WHERE  id = v_final_scrap;
            END IF;
        END IF;

        INSERT INTO public.scrap_refurbishments (
            purchase_invoice_item_id, scrap_inventory_id, original_part_id,
            refurbished_part_id, quantity, comment, created_by
        ) VALUES (
            v_item_id, v_final_scrap, v_part_id, v_refurb_id, v_quantity, v_comment, auth.uid()
        )
        RETURNING id INTO v_refurb_row;

        IF v_transfer IS NOT NULL THEN
            IF v_purchase_no IS NULL THEN
                SELECT purchase_number INTO v_purchase_no FROM public.purchase_invoices WHERE id = v_invoice_id;
                SELECT name INTO v_posted_by FROM public.users WHERE id = auth.uid();
            END IF;
            v_gst_rate := COALESCE(public.part_latest_cost_gst_rate(v_scrap.part_id_snapshot), 0);

            INSERT INTO public.scrap_transfers (
                scrap_refurbishment_id, purchase_invoice_id, purchase_number, scrap_inventory_id,
                part_id, part_name, unit, quantity, from_company, to_company,
                amount, gst, gst_rate, limit_amount, posted_by, posted_by_name
            ) VALUES (
                v_refurb_row, v_invoice_id, v_purchase_no, v_final_scrap,
                v_scrap.part_id_snapshot, v_scrap.part_name_snapshot, v_scrap.unit_snapshot, v_quantity,
                v_scrap.company, v_billed_to,
                v_transfer, round(v_transfer * v_gst_rate / (100 + v_gst_rate), 2), v_gst_rate, v_limit,
                auth.uid(), v_posted_by
            );
        END IF;
    END LOOP;

    PERFORM set_config('app.recording_refurbishment', 'off', true);

    SELECT COALESCE(sum(line_total), 0) INTO v_total
    FROM   public.purchase_invoice_items
    WHERE  invoice_id = v_invoice_id;

    -- Compared in numeric, as on a multi-vehicle invoice.
    IF v_total <> v_approved THEN
        RAISE EXCEPTION '%', json_build_object(
            'error_code',    'AMOUNT_MISMATCH',
            'error_message', format('The parts add up to ₹%s; the approved amount is ₹%s.',
                                    to_char(v_total, 'FM999999999990.00'),
                                    to_char(v_approved, 'FM999999999990.00')),
            'details',       null
        )::text;
    END IF;

    UPDATE public.purchase_invoices SET total_amount = v_total WHERE id = v_invoice_id;

    PERFORM public.save_purchase_finance_invoice(v_invoice_id, p_invoice);

    RETURN v_invoice_id;
END;
$function$;

CREATE OR REPLACE FUNCTION public.company_ledger_lines(p_company text)
 RETURNS TABLE(entry_at timestamp with time zone, seq integer, line_id uuid, kind text, doc_date date, spend numeric, owed numeric, gst numeric, gst_status text, detail jsonb)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  -- Purchases and refurbishments billed to the company.
  select coalesce(oi.accepted_at, oi.updated_at, pi.created_at at time zone 'UTC'),
         1, pi.id, pi.kind, pi.invoice_date,
         pi.total_amount, 0::numeric,
         g.gst,
         case when oi.id is null then 'unknown'
              when oi.finance_payment_status = 'GST reconciled & closed'     then 'claimed'
              when oi.finance_payment_status = 'GST not applicable & closed' then 'no_gst'
              else 'not_reconciled' end,
         jsonb_build_object(
             'purchase_number', pi.purchase_number,
             'invoice_no',      pi.invoice_number,
             'supplier',        coalesce(s.entity_name, pi.supplier_name),
             'finance_status',  oi.finance_payment_status,
             'invoice_id',      oi.id)
  from   public.purchase_invoices pi
  left join public.outsource_invoices oi on oi.purchase_invoice_id = pi.id
  left join public.suppliers s on s.id = pi.supplier_id
  cross join lateral (
      select coalesce(sum(i.line_total - round(i.quantity * i.unit_price - i.discount_amount, 2)), 0) as gst
      from   public.purchase_invoice_items i
      where  i.invoice_id = pi.id) g
  where  pi.billed_to = p_company
    and  pi.purchase_number not in (176, 180, 183, 185)
    and  (oi.id is null
          or oi.finance_payment_status in ('Accepted', 'GST reconciled & closed', 'GST not applicable & closed'))

  union all

  -- Job card and multi-vehicle invoices of the company, once finance has accepted them.
  select coalesce(oi.accepted_at, oi.updated_at), 2, oi.id,
         case when oi.job_card_id is not null then 'job_card' else 'multi_vehicle' end,
         oi.date_of_activity,
         oi.approved_amount, 0::numeric,
         -- MAIN-166: the bill's GST, scaled to the Approved Amount; NULL ("Not recorded")
         -- for an invoice without a breakdown.
         round(public.gst_breakdown_total(oi.gst_breakdown) * oi.approved_amount
               / nullif(oi.invoice_value, 0), 2),
         case oi.finance_payment_status
              when 'GST reconciled & closed'     then 'claimed'
              when 'GST not applicable & closed' then 'no_gst'
              else 'not_reconciled' end,
         jsonb_build_object(
             'invoice_no',      oi.invoice_no,
             'supplier',        s.entity_name,
             'finance_status',  oi.finance_payment_status,
             'job_card_number', jc.job_card_number,
             'vehicle',         jc.vehicle_number,
             'batch_number',    bs.batch_number,
             'vehicle_count',   (select count(distinct v.vehicle_number)
                                 from public.batch_service_vehicles v
                                 where v.batch_service_id = bs.id))
  from   public.outsource_invoices oi
  left join public.job_cards      jc on jc.id = oi.job_card_id
  left join public.batch_services bs on bs.id = oi.batch_service_id
  left join public.suppliers      s  on s.id  = coalesce(jc.supplier_id, bs.supplier_id)
  where  oi.company = p_company
    and  oi.purchase_invoice_id is null
    and  oi.finance_payment_status in ('Accepted', 'GST reconciled & closed', 'GST not applicable & closed')
    and  (bs.id is null or bs.status = 'Active')

  union all

  -- Vehicles sold between the companies: in both ledgers, opposite ways round.
  select c.created_at, 3, c.id,
         case when c.old_company = p_company then 'vehicle_sold' else 'vehicle_bought' end,
         (c.created_at at time zone 'Asia/Kolkata')::date,
         0::numeric,
         case when c.old_company = p_company then c.sale_value else -c.sale_value end,
         round(c.sale_value * c.gst_percent / (100 + c.gst_percent), 2),
         'inter_company',
         jsonb_build_object(
             'vehicle',      c.registration_number,
             'other_company', case when c.old_company = p_company then c.new_company else c.old_company end,
             'gst_percent',  c.gst_percent,
             'performed_by', c.performed_by_name)
  from   public.vehicle_company_changes c
  where  c.kind = 'sale'
    and  p_company in (c.old_company, c.new_company)

  union all

  -- MAIN-163: reconciliation adjustments. Placed at the end of their as-of day, or when
  -- posted if that is earlier (today's). A reversed one stays as a line but adds nothing;
  -- its amount is in `detail`.
  select least(public.end_of_ist_day(a.as_of), a.created_at), 4, a.id,
         case when a.status = 'Reversed' then 'reversed_adjustment' else 'adjustment' end,
         a.as_of,
         case when a.status = 'Active' and a.balance = 'spent' then a.amount else 0 end,
         case when a.status = 'Active' and a.balance = 'owed'  then a.amount else 0 end,
         null::numeric,
         'adjustment',
         jsonb_build_object(
             'balance',           a.balance,
             'amount',            a.amount,
             'as_of',             a.as_of,
             'confirmed_against', a.confirmed_against,
             'system_balance',    a.system_balance,
             'confirmed_balance', a.confirmed_balance,
             'reason',            a.reason,
             'created_by',        u.name,
             'created_at',        a.created_at,
             'reversed_at',       a.reversed_at,
             'reversed_by',       ru.name,
             'reverse_reason',    a.reverse_reason)
  from   public.company_ledger_adjustments a
  left join public.users u  on u.id  = a.created_by
  left join public.users ru on ru.id = a.reversed_by
  where  a.company = p_company

  union all

  -- MAIN-159: spares transferred between the companies. The vehicle's company spends the
  -- amount and owes it; the supplying company's spending goes down by it and it is owed.
  -- GST moves with the spending. A reversal is its own line, the other way round, on the
  -- day the spare was removed.
  select x.at, x.seq, t.id,
         case when t.to_company = p_company then 'spare_transfer_in' else 'spare_transfer_out' end
             || case when x.reversal then '_reversed' else '' end,
         (x.at at time zone 'Asia/Kolkata')::date,
         x.sign * case when t.to_company = p_company then t.amount else -t.amount end,
         x.sign * case when t.to_company = p_company then -t.amount else t.amount end,
         x.sign * case when t.to_company = p_company then t.gst else -t.gst end,
         'inter_company',
         jsonb_build_object(
             'job_card_number', t.job_card_number,
             'vehicle',         t.vehicle_number,
             'part',            t.part_name,
             'unit',            t.unit,
             'quantity',        t.quantity,
             'amount',          t.amount,
             'gst_breakdown',   t.gst_breakdown,
             'other_company',   case when t.to_company = p_company then t.from_company else t.to_company end,
             'source',          t.source,
             'posted_at',       t.posted_at,
             'posted_by',       t.posted_by_name,
             'reversed_at',     t.reversed_at,
             'reversed_by',     t.reversed_by_name)
  from   public.spare_transfers t
  cross join lateral (
      select t.posted_at as at, 5 as seq, 1 as sign, false as reversal
      union all
      select t.reversed_at, 6, -1, true where t.status = 'Reversed'
  ) x
  where  p_company in (t.from_company, t.to_company)

  union all

  -- MAIN-160: a job card invoice that stays with one company (from before go-live,
  -- MAIN-161) on a card that belongs to the other moves its Approved Amount across,
  -- like a spare transfer, while finance has it accepted.
  select coalesce(oi.accepted_at, oi.updated_at), 7, oi.id,
         case when o.owner = p_company then 'invoice_transfer_in' else 'invoice_transfer_out' end,
         oi.date_of_activity,
         case when o.owner = p_company then oi.approved_amount else -oi.approved_amount end,
         case when o.owner = p_company then -oi.approved_amount else oi.approved_amount end,
         (case when o.owner = p_company then 1 else -1 end)
             * round(public.gst_breakdown_total(oi.gst_breakdown) * oi.approved_amount
                     / nullif(oi.invoice_value, 0), 2),
         'inter_company',
         jsonb_build_object(
             'invoice_no',      oi.invoice_no,
             'supplier',        s.entity_name,
             'finance_status',  oi.finance_payment_status,
             'job_card_number', jc.job_card_number,
             'vehicle',         jc.vehicle_number,
             'other_company',   case when o.owner = p_company then oi.company else o.owner end)
  from   public.outsource_invoices oi
  join   public.job_cards jc on jc.id = oi.job_card_id
  left join public.suppliers s on s.id = jc.supplier_id
  cross join lateral (
      select public.vehicle_company_at(jc.vehicle_number, jc.created_at at time zone 'UTC') as owner) o
  where  oi.finance_payment_status in ('Accepted', 'GST reconciled & closed', 'GST not applicable & closed')
    and  o.owner in ('nvs_travels', 'nvs_travel_solutions')
    and  o.owner <> oi.company
    and  p_company in (oi.company, o.owner)

  union all

  -- MAIN-187: the other company's scrap used on a refurbishment, at the value the exec
  -- gave. Like a spare transfer: the Billed to company spends the value and owes it; the
  -- supplying company's spending goes down by it and it is owed. GST moves with the
  -- spending. Refurbishment lines cannot change, so there is no reversal.
  select t.posted_at, 8, t.id,
         case when t.to_company = p_company then 'scrap_transfer_in' else 'scrap_transfer_out' end,
         (t.posted_at at time zone 'Asia/Kolkata')::date,
         case when t.to_company = p_company then t.amount else -t.amount end,
         case when t.to_company = p_company then -t.amount else t.amount end,
         case when t.to_company = p_company then t.gst else -t.gst end,
         'inter_company',
         jsonb_build_object(
             'purchase_number', t.purchase_number,
             'part',            t.part_name,
             'unit',            t.unit,
             'quantity',        t.quantity,
             'amount',          t.amount,
             'gst_rate',        t.gst_rate,
             'other_company',   case when t.to_company = p_company then t.from_company else t.to_company end,
             'posted_at',       t.posted_at,
             'posted_by',       t.posted_by_name)
  from   public.scrap_transfers t
  where  p_company in (t.from_company, t.to_company)
$function$;

COMMENT ON FUNCTION public.company_ledger_lines(text) IS
    'MAIN-156: every line of one company''s ledger, derived from purchases, accepted invoices, vehicle sales, spare transfers (MAIN-159), invoice transfers (MAIN-160) and scrap transfers (MAIN-187), plus its reconciliation adjustments (MAIN-163). Internal; read through get_company_ledger.';

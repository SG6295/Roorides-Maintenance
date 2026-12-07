-- MAIN-216: the scrap decision for the parts on an outsourced job card's invoice lines.
--
-- The scrap decision, the scrap inventory and the outsource dispositions all work from
-- issue_parts. So each Part line of a job card invoice (MAIN-214) is mirrored as an
-- issue_parts row on its work item, tied to the line by invoice_line_id, and everything
-- downstream works as it did when parts were added on the work item by hand. Parts on an
-- outsourced card never touch stock (deduct_part_from_inventory returns for Outsource).

ALTER TABLE public.issue_parts ADD COLUMN invoice_line_id uuid;
CREATE UNIQUE INDEX issue_parts_invoice_line_id_key ON public.issue_parts (invoice_line_id) WHERE invoice_line_id IS NOT NULL;
COMMENT ON COLUMN public.issue_parts.invoice_line_id IS 'MAIN-216: the id of the job card invoice line (outsource_invoices.invoice_lines[].id) this part mirrors. Written only by sync_invoice_part_lines; NULL for a part added on the work item itself.';


-- How many parts on a job card still have no scrap decision: no scrap row that still
-- stands and no exclusion. After closing, that is a part an invoice line brought in later.
CREATE OR REPLACE FUNCTION public.job_card_scrap_pending(p_job_card public.job_cards) RETURNS integer
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
    SELECT count(*)::integer
    FROM   public.issue_parts ip
    JOIN   public.issues i ON i.id = ip.issue_id
    WHERE  i.job_card_id = p_job_card.id
      AND  NOT EXISTS (SELECT 1 FROM public.scrap_inventory si
                       WHERE si.source_issue_part_id = ip.id AND si.status <> 'reversed')
      AND  NOT EXISTS (SELECT 1 FROM public.scrap_excluded_parts se
                       WHERE se.source_issue_part_id = ip.id)
$$;

COMMENT ON FUNCTION public.job_card_scrap_pending(public.job_cards) IS 'MAIN-216: parts on the job card with no scrap decision yet (PostgREST computed field scrap_pending:job_card_scrap_pending). On a closed card these are parts a later invoice line brought in; finalize_outsource_invoice refuses while there are any.';


-- Keeps a job card's parts in step with the Part lines of its invoice.
CREATE OR REPLACE FUNCTION public.sync_invoice_part_lines() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
    r          record;
    v_blocking jsonb;
    v_wanted   jsonb;
BEGIN
    IF NEW.job_card_id IS NULL
       OR (TG_OP = 'UPDATE' AND NEW.invoice_lines IS NOT DISTINCT FROM OLD.invoice_lines) THEN
        RETURN NULL;
    END IF;

    -- The parts the lines call for: [{ line_id, issue_id, part_id, quantity }].
    SELECT coalesce(jsonb_agg(jsonb_build_object(
               'line_id', l->>'id', 'issue_id', l->>'issue_id', 'part_id', l->>'part_id',
               'quantity', greatest(round((l->>'quantity')::numeric, 2), 0.01))), '[]'::jsonb)
    INTO   v_wanted
    FROM   jsonb_array_elements(coalesce(NEW.invoice_lines, '[]'::jsonb)) l
    WHERE  l->>'type' = 'part'
      AND  (l->>'id') IS NOT NULL
      AND  (l->>'issue_id') IS NOT NULL
      AND  EXISTS (SELECT 1 FROM public.issues i
                   WHERE i.id = (l->>'issue_id')::uuid AND i.job_card_id = NEW.job_card_id);

    -- A line that is gone or changed (part, quantity or work item): its part goes, and a
    -- changed line comes back below as a new part, so its scrap is decided again. Scrap
    -- still in the scrap room is undone; scrap that has moved on stops the change.
    FOR r IN
        SELECT ip.id, ip.part_id
        FROM   public.issue_parts ip
        JOIN   public.issues i ON i.id = ip.issue_id
        WHERE  i.job_card_id = NEW.job_card_id
          AND  ip.invoice_line_id IS NOT NULL
          AND  NOT EXISTS (SELECT 1 FROM jsonb_to_recordset(v_wanted) AS w(line_id uuid, issue_id uuid, part_id uuid, quantity numeric)
                           WHERE w.line_id = ip.invoice_line_id AND w.issue_id = ip.issue_id
                             AND w.part_id = ip.part_id AND w.quantity = ip.quantity_used)
    LOOP
        v_blocking := public.get_blocking_scrap_for_issue_part(r.id);
        IF v_blocking IS NOT NULL THEN
            RAISE EXCEPTION 'The scrap of % has been % and cannot be undone, so its invoice line cannot be changed or removed. See it on the Scrap page.',
                public.part_label(r.part_id, v_blocking->>'part_name'),
                CASE v_blocking->>'status'
                    WHEN 'sold' THEN 'sold'
                    WHEN 'written_off' THEN 'written off'
                    WHEN 'sent_for_refurbishment' THEN 'sent for refurbishment'
                    ELSE 'refurbished' END
                USING HINT = 'SCRAP_BLOCKS_LINE', DETAIL = v_blocking::text;
        END IF;

        UPDATE public.scrap_inventory
        SET    status = 'reversed', updated_at = now(), updated_by = auth.uid()
        WHERE  source_issue_part_id = r.id AND status = 'in_storage';

        DELETE FROM public.issue_parts WHERE id = r.id;
    END LOOP;

    INSERT INTO public.issue_parts (issue_id, part_id, quantity_used, added_by, invoice_line_id)
    SELECT w.issue_id, w.part_id, w.quantity, auth.uid(), w.line_id
    FROM   jsonb_to_recordset(v_wanted) AS w(line_id uuid, issue_id uuid, part_id uuid, quantity numeric)
    WHERE  NOT EXISTS (SELECT 1 FROM public.issue_parts ip WHERE ip.invoice_line_id = w.line_id);

    RETURN NULL;
END;
$$;

COMMENT ON FUNCTION public.sync_invoice_part_lines() IS 'MAIN-216: mirrors a job card invoice''s Part lines as issue_parts on their work items (invoice_line_id), so the scrap decision works from them. A changed or removed line has its part removed (and re-added when changed): scrap in storage is reversed; scrap sold, written off or refurbished refuses the change (HINT SCRAP_BLOCKS_LINE).';

CREATE TRIGGER outsource_invoices_sync_part_lines
    AFTER INSERT OR UPDATE OF invoice_lines ON public.outsource_invoices
    FOR EACH ROW EXECUTE FUNCTION public.sync_invoice_part_lines();

-- A line may carry its id (MAIN-216); the guard gives one to a line without.
CREATE OR REPLACE FUNCTION public.invoice_lines_problem(p_lines jsonb, p_round_off numeric, p_invoice_value numeric) RETURNS text
    LANGUAGE plpgsql IMMUTABLE
    SET search_path TO 'public'
    AS $_$
DECLARE
    v_line     jsonb;
    v_n        integer := 0;
    v_qty      numeric;
    v_rate     numeric;
    v_discount numeric;
    v_gst_rate numeric;
    v_before   numeric;
    v_gst      numeric;
    v_total    numeric;
    v_sum      numeric := 0;
    v_round    numeric := coalesce(p_round_off, 0);
    v_money    constant text := '^[0-9]{1,10}(\.[0-9]{1,2})?$';
    v_qty_fmt  constant text := '^[0-9]{1,7}(\.[0-9]{1,3})?$';
    v_uuid     constant text := '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
BEGIN
    IF p_lines IS NULL OR jsonb_typeof(p_lines) <> 'array' OR jsonb_array_length(p_lines) = 0 THEN
        RETURN 'Add the invoice lines.';
    END IF;

    FOR v_line IN SELECT * FROM jsonb_array_elements(p_lines) LOOP
        v_n := v_n + 1;

        IF jsonb_typeof(v_line) <> 'object' THEN
            RETURN format('Line %s is not an invoice line.', v_n);
        END IF;
        IF coalesce(v_line->>'type', '') NOT IN ('part', 'labour', 'other') THEN
            RETURN format('Line %s: choose its Type.', v_n);
        END IF;
        IF v_line->>'type' = 'part' AND coalesce(v_line->>'part_id', '') !~ v_uuid THEN
            RETURN format('Line %s: choose the part.', v_n);
        END IF;
        IF v_line->>'type' <> 'part' AND (v_line->>'part_id') IS NOT NULL THEN
            RETURN format('Line %s: only a Part line names a part.', v_n);
        END IF;
        IF nullif(btrim(v_line->>'description'), '') IS NULL THEN
            RETURN format('Line %s: fill in Particulars.', v_n);
        END IF;
        IF length(v_line->>'description') > 200 THEN
            RETURN format('Line %s: Particulars can be 200 characters at most.', v_n);
        END IF;
        IF (v_line->>'id') IS NOT NULL AND (v_line->>'id') !~ v_uuid THEN
            RETURN format('Line %s is not an invoice line.', v_n);
        END IF;
        IF (v_line->>'issue_id') IS NOT NULL AND (v_line->>'issue_id') !~ v_uuid THEN
            RETURN format('Line %s: choose its Work item again.', v_n);
        END IF;
        IF length(coalesce(v_line->>'hsn', '')) > 20 THEN
            RETURN format('Line %s: HSN / SAC can be 20 characters at most.', v_n);
        END IF;
        IF coalesce(v_line->>'quantity', '') !~ v_qty_fmt THEN
            RETURN format('Line %s: enter the Qty.', v_n);
        END IF;
        IF coalesce(v_line->>'rate', '') !~ v_money THEN
            RETURN format('Line %s: enter the Rate before GST.', v_n);
        END IF;
        IF coalesce(v_line->>'discount', '0') !~ v_money THEN
            RETURN format('Line %s: the Discount is not an amount.', v_n);
        END IF;
        IF coalesce(v_line->>'gst_rate', '') !~ v_money THEN
            RETURN format('Line %s: choose the GST rate.', v_n);
        END IF;
        IF coalesce(v_line->>'before_gst', '') !~ v_money
           OR coalesce(v_line->>'gst', '') !~ v_money
           OR coalesce(v_line->>'total', '') !~ v_money THEN
            RETURN format('Line %s: enter the Line total.', v_n);
        END IF;

        v_qty      := (v_line->>'quantity')::numeric;
        v_rate     := (v_line->>'rate')::numeric;
        v_discount := coalesce(v_line->>'discount', '0')::numeric;
        v_gst_rate := (v_line->>'gst_rate')::numeric;
        v_before   := (v_line->>'before_gst')::numeric;
        v_gst      := (v_line->>'gst')::numeric;
        v_total    := (v_line->>'total')::numeric;

        IF v_qty <= 0 THEN
            RETURN format('Line %s: the Qty must be more than 0.', v_n);
        END IF;
        IF NOT v_gst_rate = ANY (public.gst_rates()) THEN
            RETURN format('Line %s: %s%% is not a GST rate.', v_n, trim_scale(v_gst_rate));
        END IF;
        IF v_total <= 0 THEN
            RETURN format('Line %s: the Line total must be more than 0.', v_n);
        END IF;
        IF v_before + v_gst <> v_total THEN
            RETURN format('Line %s: its amount before GST and its GST do not add up to the Line total.', v_n);
        END IF;
        -- Within a paisa: the amount not typed is rounded to the paisa.
        IF abs(v_gst - v_before * v_gst_rate / 100) > 0.01 THEN
            RETURN format('Line %s: its GST does not match its GST rate.', v_n);
        END IF;
        -- A rate worked back from the Line total is rounded to the paisa, so Qty x Rate can
        -- be half a paisa out for each unit.
        IF v_discount > v_qty * v_rate + 0.01 * greatest(v_qty, 1) THEN
            RETURN format('Line %s: the Discount is more than Qty x Rate.', v_n);
        END IF;
        IF abs(v_qty * v_rate - v_discount - v_before) > 0.01 * greatest(v_qty, 1) THEN
            RETURN format('Line %s: Qty, Rate and Discount do not give its Line total.', v_n);
        END IF;

        v_sum := v_sum + v_total;
    END LOOP;

    IF abs(v_round) > 1 THEN
        RETURN 'The Round off can be one rupee at most, either way.';
    END IF;

    IF p_invoice_value IS NULL OR v_sum + v_round <> p_invoice_value THEN
        RETURN format('The lines add up to ₹%s and the Round off is ₹%s, but the Invoice Value is ₹%s.',
                      to_char(v_sum, 'FM999999999990.00'),
                      to_char(v_round, 'FM999999999990.00'),
                      coalesce(to_char(p_invoice_value, 'FM999999999990.00'), '—'));
    END IF;

    RETURN NULL;
END;
$_$;

CREATE OR REPLACE FUNCTION public.guard_invoice_gst_breakdown() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public'
    AS $$
DECLARE
    v_problem text;
    v_lines   jsonb;
    v_bad     integer;
    v_issues  uuid[];
BEGIN
    IF auth.uid() IS NULL THEN
        RETURN NEW;
    END IF;

    IF NEW.job_card_id IS NULL AND (NEW.invoice_lines IS NOT NULL OR NEW.round_off <> 0) THEN
        RAISE EXCEPTION 'Only a job card invoice has invoice lines and a Round off.'
            USING HINT = 'INVOICE_LINES';
    END IF;

    IF NEW.purchase_invoice_id IS NOT NULL THEN
        IF NEW.gst_breakdown IS NOT NULL THEN
            RAISE EXCEPTION 'A purchase''s GST is recorded on its lines, not as a GST breakdown.'
                USING HINT = 'GST_BREAKDOWN';
        END IF;
        RETURN NEW;
    END IF;

    -- ── A job card invoice with lines (MAIN-214) ────────────────────────────────
    IF NEW.invoice_lines IS NOT NULL THEN
        IF jsonb_typeof(NEW.invoice_lines) <> 'array' THEN
            RAISE EXCEPTION 'Add the invoice lines.' USING HINT = 'INVOICE_LINES';
        END IF;

        -- Checked when they are written, not on finance's status and remark: a part or a
        -- work item that has since gone must not stop finance.
        IF TG_OP = 'INSERT'
           OR (NEW.invoice_lines, NEW.round_off, NEW.invoice_value)
              IS DISTINCT FROM (OLD.invoice_lines, OLD.round_off, OLD.invoice_value) THEN
            v_problem := public.invoice_lines_problem(NEW.invoice_lines, NEW.round_off, NEW.invoice_value);
            IF v_problem IS NOT NULL THEN
                RAISE EXCEPTION '%', v_problem USING HINT = 'INVOICE_LINES';
            END IF;

            SELECT min(t.ord) INTO v_bad
            FROM   jsonb_array_elements(NEW.invoice_lines) WITH ORDINALITY AS t(l, ord)
            WHERE  t.l->>'type' = 'part'
              AND  NOT EXISTS (SELECT 1 FROM public.parts p WHERE p.id = (t.l->>'part_id')::uuid);
            IF v_bad IS NOT NULL THEN
                RAISE EXCEPTION 'Line %: that part is not in the Parts Catalog.', v_bad USING HINT = 'INVOICE_LINES';
            END IF;

            SELECT min(t.ord) INTO v_bad
            FROM   jsonb_array_elements(NEW.invoice_lines) WITH ORDINALITY AS t(l, ord)
            WHERE  (t.l->>'issue_id') IS NOT NULL
              AND  NOT EXISTS (SELECT 1 FROM public.issues i
                               WHERE i.id = (t.l->>'issue_id')::uuid AND i.job_card_id = NEW.job_card_id);
            IF v_bad IS NOT NULL THEN
                RAISE EXCEPTION 'Line %: that work item is not on this job card.', v_bad USING HINT = 'INVOICE_LINES';
            END IF;

            -- MAIN-216: a Part line is mirrored as a part on its work item for the scrap
            -- decision, so it must name one. A card with one work item needs no choice.
            SELECT coalesce(array_agg(i.id), '{}') INTO v_issues
            FROM   public.issues i WHERE i.job_card_id = NEW.job_card_id;

            IF cardinality(v_issues) > 1 THEN
                SELECT min(t.ord) INTO v_bad
                FROM   jsonb_array_elements(NEW.invoice_lines) WITH ORDINALITY AS t(l, ord)
                WHERE  t.l->>'type' = 'part' AND (t.l->>'issue_id') IS NULL;
                IF v_bad IS NOT NULL THEN
                    RAISE EXCEPTION 'Line %: choose the Work item. A Part line needs one, so its old part can get a scrap decision.', v_bad
                        USING HINT = 'INVOICE_LINES';
                END IF;
            END IF;

            IF (SELECT count(*) <> count(DISTINCT l->>'id') FROM jsonb_array_elements(NEW.invoice_lines) l WHERE (l->>'id') IS NOT NULL) THEN
                RAISE EXCEPTION 'Two invoice lines carry the same id. Reload the page and enter the lines again.' USING HINT = 'INVOICE_LINES';
            END IF;

            -- Every line gets an id. A part line carries its part's name, code and unit as
            -- they are now, so the invoice reads the same for people who cannot read the
            -- catalog, and its card's only work item when none was picked.
            SELECT jsonb_agg(jsonb_build_object('id', coalesce(t.l->>'id', gen_random_uuid()::text))
                             || CASE WHEN t.l->>'type' = 'part'
                                  THEN t.l || jsonb_build_object('description', p.name, 'part_code', p.part_code, 'unit', p.unit,
                                                                 'issue_id', coalesce(t.l->>'issue_id',
                                                                                      CASE WHEN cardinality(v_issues) = 1 THEN v_issues[1]::text END))
                                  ELSE t.l - 'part_code' - 'unit' END
                             ORDER BY t.ord)
            INTO   v_lines
            FROM   jsonb_array_elements(NEW.invoice_lines) WITH ORDINALITY AS t(l, ord)
            LEFT   JOIN public.parts p ON t.l->>'type' = 'part' AND p.id = (t.l->>'part_id')::uuid;
            NEW.invoice_lines := v_lines;
        END IF;

        NEW.gst_breakdown := public.invoice_lines_gst_breakdown(NEW.invoice_lines);
        RETURN NEW;
    END IF;

    IF NEW.round_off <> 0 THEN
        RAISE EXCEPTION 'A Round off needs the invoice lines.' USING HINT = 'INVOICE_LINES';
    END IF;

    -- ── A job card invoice without lines: only one from before MAIN-214, its details
    --    left alone (finance's status and remark, or its GST breakdown being added) ────
    IF NEW.job_card_id IS NOT NULL THEN
        IF TG_OP = 'INSERT'
           OR OLD.invoice_lines IS NOT NULL
           OR (NEW.invoice_no, NEW.date_of_activity, NEW.paid_by, NEW.invoice_value,
               NEW.approved_amount, NEW.advance_amount, NEW.maintenance_payment_status)
              IS DISTINCT FROM
              (OLD.invoice_no, OLD.date_of_activity, OLD.paid_by, OLD.invoice_value,
               OLD.approved_amount, OLD.advance_amount, OLD.maintenance_payment_status) THEN
            RAISE EXCEPTION 'Add the invoice lines. They must add up to the Invoice Value.'
                USING HINT = 'INVOICE_LINES';
        END IF;

        IF NEW.gst_breakdown IS NOT NULL THEN
            v_problem := public.gst_breakdown_problem(NEW.gst_breakdown, NEW.invoice_value);
            IF v_problem IS NOT NULL THEN
                RAISE EXCEPTION '%', v_problem USING HINT = 'GST_BREAKDOWN';
            END IF;
        ELSIF OLD.gst_breakdown IS NOT NULL THEN
            RAISE EXCEPTION 'Add the GST breakdown. Its rows must add up to the Invoice Value.'
                USING HINT = 'GST_BREAKDOWN';
        END IF;
        RETURN NEW;
    END IF;

    -- ── A multi-vehicle invoice: its typed GST breakdown (MAIN-166) ───────────────
    IF NEW.gst_breakdown IS NOT NULL THEN
        v_problem := public.gst_breakdown_problem(NEW.gst_breakdown, NEW.invoice_value);
        IF v_problem IS NOT NULL THEN
            RAISE EXCEPTION '%', v_problem USING HINT = 'GST_BREAKDOWN';
        END IF;
        RETURN NEW;
    END IF;

    IF TG_OP = 'INSERT'
       OR OLD.gst_breakdown IS NOT NULL
       OR (NEW.invoice_no, NEW.date_of_activity, NEW.paid_by, NEW.invoice_value,
           NEW.approved_amount, NEW.advance_amount, NEW.maintenance_payment_status)
          IS DISTINCT FROM
          (OLD.invoice_no, OLD.date_of_activity, OLD.paid_by, OLD.invoice_value,
           OLD.approved_amount, OLD.advance_amount, OLD.maintenance_payment_status) THEN
        RAISE EXCEPTION 'Add the GST breakdown. Its rows must add up to the Invoice Value.'
            USING HINT = 'GST_BREAKDOWN';
    END IF;

    RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.close_job_card_with_scrap(p_job_card_id uuid, p_remarks text, p_scrap_decisions jsonb, p_invoice_pending boolean DEFAULT false) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
    v_job_card              job_cards%ROWTYPE;
    v_decision              jsonb;
    v_issue_part_id         uuid;
    v_action                text;
    v_set_default           boolean;
    v_clear_default         boolean;
    v_scrap_ids             uuid[] := '{}';
    v_exclusion_ids         uuid[] := '{}';
    v_reversed_scrap_ids    uuid[] := '{}';
    v_reversed_id           uuid;
    v_new_id                uuid;
    v_issue_part_ids        uuid[];
    v_group_a_ids           uuid[];
    v_required_part_ids     uuid[];
    v_decision_part_ids     uuid[];
    v_missing_ids           uuid[];
    v_extra_ids             uuid[];
    v_extra_permanent_ids   uuid[];
    v_conflicting_part_ids  uuid[];
    v_part_default          record;
    v_part_name             text;
    v_old_flag              boolean;
    v_old_reason            public.scrap_exclusion_reason;
    v_default_changes       jsonb := '[]'::jsonb;
    v_batch_linked          boolean;
BEGIN
    IF NOT public.is_maintenance_exec() THEN
        RAISE EXCEPTION '%', json_build_object(
            'error_code',    'UNAUTHORIZED',
            'error_message', 'Only maintenance executives can close job cards.',
            'details',       null
        )::text;
    END IF;

    SELECT * INTO v_job_card
    FROM   public.job_cards
    WHERE  id = p_job_card_id
      AND  (status = 'Open'
            -- MAIN-216: the scrap decision is also taken when an Invoice Pending card is
            -- finalized, and on a Completed outsourced card whose resubmitted invoice
            -- brought parts in — the card's status then stays as it is.
            OR (type = 'Outsource' AND NOT p_invoice_pending
                AND status IN ('Completed - Invoice Pending', 'Completed')));

    IF NOT FOUND THEN
        RAISE EXCEPTION '%', json_build_object(
            'error_code',    'JOB_CARD_NOT_FOUND_OR_NOT_OPEN',
            'error_message', 'Job card not found or is not currently Open.',
            'details',       null
        )::text;
    END IF;

    -- A multi-vehicle invoice line linked to this card bills its work, so the card can
    -- close fully without an invoice of its own, and Invoice Pending makes no sense.
    v_batch_linked := EXISTS (
        SELECT 1 FROM public.batch_service_vehicles WHERE job_card_id = p_job_card_id
    );

    IF p_invoice_pending AND v_batch_linked THEN
        RAISE EXCEPTION '%', json_build_object(
            'error_code',    'BATCH_LINKED',
            'error_message', 'This job card is billed on a multi-vehicle invoice, so it cannot be closed as Invoice Pending.',
            'details',       null
        )::text;
    END IF;

    IF NOT p_invoice_pending AND NOT v_batch_linked
       AND v_job_card.type = 'Outsource' AND v_job_card.invoice_url IS NULL THEN
        RAISE EXCEPTION '%', json_build_object(
            'error_code',    'INVOICE_REQUIRED',
            'error_message', 'Outsource job cards need an invoice, or a multi-vehicle invoice line, to close fully. Close it as Invoice Pending instead.',
            'details',       null
        )::text;
    END IF;

    -- Finalizing: the invoice must be complete, as finalize_outsource_invoice requires.
    IF v_job_card.status = 'Completed - Invoice Pending' AND NOT v_batch_linked
       AND NOT EXISTS (
            SELECT 1 FROM public.outsource_invoices oi
            WHERE  oi.job_card_id = p_job_card_id
              AND  num_nulls(oi.invoice_no, oi.invoice_value, oi.approved_amount, oi.advance_amount,
                             oi.date_of_activity, oi.maintenance_payment_status, oi.paid_by, oi.gst_breakdown) = 0)
    THEN
        RAISE EXCEPTION '%', json_build_object(
            'error_code',    'INVOICE_DETAILS_INCOMPLETE',
            'error_message', 'Invoice details are incomplete. Please fill in all required fields, including the invoice lines, before finalizing.',
            'details',       null
        )::text;
    END IF;

    IF EXISTS (
        SELECT 1 FROM public.issues
        WHERE  job_card_id = p_job_card_id
          AND  status <> 'Done'::issue_status
    ) THEN
        RAISE EXCEPTION '%', json_build_object(
            'error_code',    'ISSUES_NOT_DONE',
            'error_message', 'All issues must be marked Done before closing the job card.',
            'details',       null
        )::text;
    END IF;

    SELECT coalesce(array_agg(ip.id), '{}')
    INTO   v_issue_part_ids
    FROM   public.issue_parts ip
    JOIN   public.issues      i  ON i.id = ip.issue_id
    WHERE  i.job_card_id = p_job_card_id;

    SELECT coalesce(array_agg(ip.id), '{}')
    INTO   v_group_a_ids
    FROM   public.issue_parts ip
    JOIN   public.issues      i  ON i.id = ip.issue_id
    WHERE  i.job_card_id = p_job_card_id
      AND  public.get_blocking_scrap_for_issue_part(ip.id) IS NOT NULL;

    SELECT coalesce(array_agg(id), '{}')
    INTO   v_required_part_ids
    FROM   unnest(v_issue_part_ids) AS id
    WHERE  id != ALL(v_group_a_ids);

    SELECT coalesce(array_agg((d->>'issue_part_id')::uuid), '{}')
    INTO   v_decision_part_ids
    FROM   jsonb_array_elements(coalesce(p_scrap_decisions, '[]'::jsonb)) AS d;

    SELECT array_agg(id)
    INTO   v_extra_permanent_ids
    FROM   unnest(v_decision_part_ids) AS id
    WHERE  id = ANY(v_group_a_ids);

    IF v_extra_permanent_ids IS NOT NULL THEN
        RAISE EXCEPTION '%', json_build_object(
            'error_code',    'DECISIONS_EXTRA_PART_PERMANENT_SCRAP',
            'error_message', 'A decision was provided for a part whose scrap has already been permanently recorded. Remove it from the decisions array.',
            'details',       json_build_object('extra_part_ids', v_extra_permanent_ids)
        )::text;
    END IF;

    SELECT array_agg(id)
    INTO   v_missing_ids
    FROM   unnest(v_required_part_ids) AS id
    WHERE  id != ALL(v_decision_part_ids);

    IF v_missing_ids IS NOT NULL THEN
        RAISE EXCEPTION '%', json_build_object(
            'error_code',    'DECISIONS_MISSING_PART',
            'error_message', 'A part was added to this job card while you were entering decisions. The card will refresh — please review and re-submit.',
            'details',       json_build_object('missing_part_ids', v_missing_ids)
        )::text;
    END IF;

    SELECT array_agg(id)
    INTO   v_extra_ids
    FROM   unnest(v_decision_part_ids) AS id
    WHERE  id != ALL(v_issue_part_ids);

    IF v_extra_ids IS NOT NULL THEN
        RAISE EXCEPTION '%', json_build_object(
            'error_code',    'DECISIONS_EXTRA_PART',
            'error_message', 'A part was removed from this job card while you were entering decisions. The card will refresh — please review and re-submit.',
            'details',       json_build_object('extra_part_ids', v_extra_ids)
        )::text;
    END IF;

    FOR v_decision IN
        SELECT * FROM jsonb_array_elements(coalesce(p_scrap_decisions, '[]'::jsonb))
    LOOP
        v_action        := v_decision->>'action';
        v_issue_part_id := (v_decision->>'issue_part_id')::uuid;
        v_set_default   := coalesce((v_decision->>'set_as_default')::boolean, false);
        v_clear_default := coalesce((v_decision->>'clear_default')::boolean, false);

        IF v_action = 'exclude' AND (v_decision->>'exclusion_reason') IS NULL THEN
            RAISE EXCEPTION '%', json_build_object(
                'error_code',    'MISSING_EXCLUSION_REASON',
                'error_message', 'Exclusion reason is required for excluded parts.',
                'details',       json_build_object('issue_part_id', v_issue_part_id)
            )::text;
        END IF;

        IF v_action = 'exclude'
           AND (v_decision->>'exclusion_reason') = 'other'
           AND btrim(coalesce(v_decision->>'exclusion_notes', '')) = ''
        THEN
            RAISE EXCEPTION '%', json_build_object(
                'error_code',    'MISSING_EXCLUSION_NOTES',
                'error_message', 'A note is required when the exclusion reason is "Other".',
                'details',       json_build_object('issue_part_id', v_issue_part_id)
            )::text;
        END IF;

        -- Setting and clearing the same part's default in one decision has no
        -- sensible resolution, so it is rejected rather than silently ordered.
        IF v_set_default AND v_clear_default THEN
            RAISE EXCEPTION '%', json_build_object(
                'error_code',    'CONFLICTING_DEFAULT_DIRECTIVE',
                'error_message', 'A decision cannot both set and clear the part default.',
                'details',       json_build_object('issue_part_id', v_issue_part_id)
            )::text;
        END IF;

        -- Mirrors parts_default_exclusion_reason_check. Without this the payload
        -- would reach the UPDATE and fail on the raw constraint, which surfaces
        -- to the exec as an untranslatable Postgres error instead of a message.
        -- `clear_default` is deliberately not tied to an action: it only ever
        -- clears, so it cannot violate the constraint, and coupling it to
        -- action = 'scrap' would be a server rule whose only justification is
        -- the shape of today's modal.
        IF v_set_default THEN
            IF v_action <> 'exclude'
               OR (v_decision->>'exclusion_reason') IS NULL
               OR (v_decision->>'exclusion_reason') NOT IN ('consumable', 'destroyed_on_removal')
            THEN
                RAISE EXCEPTION '%', json_build_object(
                    'error_code',    'INVALID_DEFAULT_REASON',
                    'error_message', 'A part default can only be set on an excluded part, with reason "Consumable" or "Destroyed on removal".',
                    'details',       json_build_object(
                        'issue_part_id',    v_issue_part_id,
                        'action',           v_action,
                        'exclusion_reason', v_decision->>'exclusion_reason'
                    )
                )::text;
            END IF;
        END IF;

        IF v_action = 'scrap'
           AND v_job_card.type = 'Outsource'
           AND (v_decision->>'outsource_disposition') IS NULL
        THEN
            RAISE EXCEPTION '%', json_build_object(
                'error_code',    'MISSING_DISPOSITION',
                'error_message', 'Outsource disposition is required for scrapped parts on Outsource job cards.',
                'details',       json_build_object('issue_part_id', v_issue_part_id)
            )::text;
        END IF;

        IF (v_decision->>'outsource_disposition') = 'retained_by_vendor_with_credit' THEN
            IF (v_decision->>'outsource_credit_amount') IS NULL
               OR (v_decision->>'outsource_credit_amount')::numeric <= 0
            THEN
                RAISE EXCEPTION '%', json_build_object(
                    'error_code',    'INVALID_CREDIT_AMOUNT',
                    'error_message', 'Credit amount must be a positive number when disposition is "retained by vendor with credit".',
                    'details',       json_build_object('issue_part_id', v_issue_part_id)
                )::text;
            END IF;
        END IF;
    END LOOP;

    -- A part can appear on a job card more than once, so two decisions can carry
    -- directives for the same part. The modal keys its checkbox by part and
    -- cannot produce a disagreement, but this function is reachable directly
    -- over PostgREST. Letting the last one win would record a coincidence of
    -- payload ordering as a standing decision about the part.
    WITH directives AS (
        SELECT ip.part_id,
               CASE WHEN coalesce((d->>'set_as_default')::boolean, false)
                    THEN 'set:' || (d->>'exclusion_reason')
                    ELSE 'clear'
               END AS directive
        FROM   jsonb_array_elements(coalesce(p_scrap_decisions, '[]'::jsonb)) AS d
        JOIN   public.issue_parts ip ON ip.id = (d->>'issue_part_id')::uuid
        WHERE  coalesce((d->>'set_as_default')::boolean, false)
            OR coalesce((d->>'clear_default')::boolean, false)
    )
    SELECT array_agg(part_id)
    INTO   v_conflicting_part_ids
    FROM   (
        SELECT part_id
        FROM   directives
        GROUP  BY part_id
        HAVING count(DISTINCT directive) > 1
    ) c;

    IF v_conflicting_part_ids IS NOT NULL THEN
        RAISE EXCEPTION '%', json_build_object(
            'error_code',    'CONFLICTING_PART_DEFAULTS',
            'error_message', 'The same part was given two different default instructions in one closure.',
            'details',       json_build_object('part_ids', v_conflicting_part_ids)
        )::text;
    END IF;

    IF v_job_card.status = 'Open' THEN
        UPDATE public.job_cards
        SET    status       = CASE WHEN p_invoice_pending
                                   THEN 'Completed - Invoice Pending'::public.job_card_status
                                   ELSE 'Completed'::public.job_card_status
                              END,
               completed_at = now(),
               remarks      = p_remarks
        WHERE  id = p_job_card_id;
    ELSIF v_job_card.status = 'Completed - Invoice Pending' THEN
        -- The work was completed when the card was closed; only the invoice was awaited.
        UPDATE public.job_cards
        SET    status  = 'Completed',
               remarks = coalesce(p_remarks, remarks)
        WHERE  id = p_job_card_id;
    END IF;

    FOR v_decision IN
        SELECT * FROM jsonb_array_elements(coalesce(p_scrap_decisions, '[]'::jsonb))
    LOOP
        v_action        := v_decision->>'action';
        v_issue_part_id := (v_decision->>'issue_part_id')::uuid;

        FOR v_reversed_id IN
            UPDATE public.scrap_inventory
            SET    status     = 'reversed',
                   updated_at = now(),
                   updated_by = auth.uid()
            WHERE  source_issue_part_id = v_issue_part_id
              AND  status = 'in_storage'
            RETURNING id
        LOOP
            v_reversed_scrap_ids := v_reversed_scrap_ids || v_reversed_id;
        END LOOP;

        IF v_action = 'scrap' THEN

            IF v_job_card.type = 'Outsource' THEN
                UPDATE public.issue_parts
                SET    outsource_part_disposition     = (v_decision->>'outsource_disposition')::outsource_part_disposition,
                       outsource_vendor_credit_amount =
                           CASE
                               WHEN (v_decision->>'outsource_disposition') = 'retained_by_vendor_with_credit'
                               THEN (v_decision->>'outsource_credit_amount')::numeric
                               ELSE NULL
                           END
                WHERE  id = v_issue_part_id;
            END IF;

            INSERT INTO public.scrap_inventory (
                source_ticket_id, source_job_card_id, source_issue_id,
                source_issue_part_id, source_vehicle_number,
                part_id_snapshot, part_name_snapshot, part_number_snapshot,
                quantity_snapshot, unit_snapshot, status,
                outsource_part_disposition_snapshot,
                outsource_vendor_credit_amount_snapshot, created_by
            )
            SELECT
                i.ticket_id, jc.id, ip.issue_id, ip.id, jc.vehicle_number,
                p.id, p.name, p.part_number, ip.quantity_used, p.unit,
                'in_storage'::scrap_item_status,
                CASE WHEN jc.type = 'Outsource'
                     THEN (v_decision->>'outsource_disposition')::outsource_part_disposition
                     ELSE NULL END,
                CASE WHEN jc.type = 'Outsource'
                          AND (v_decision->>'outsource_disposition') = 'retained_by_vendor_with_credit'
                     THEN (v_decision->>'outsource_credit_amount')::numeric
                     ELSE NULL END,
                auth.uid()
            FROM  public.issue_parts ip
            JOIN  public.issues      i  ON i.id  = ip.issue_id
            JOIN  public.job_cards   jc ON jc.id = i.job_card_id
            JOIN  public.parts       p  ON p.id  = ip.part_id
            WHERE ip.id = v_issue_part_id
            RETURNING id INTO v_new_id;

            v_scrap_ids := v_scrap_ids || v_new_id;

        ELSIF v_action = 'exclude' THEN

            INSERT INTO public.scrap_excluded_parts (
                source_job_card_id, source_issue_id, source_issue_part_id,
                part_id_snapshot, part_name_snapshot, quantity_snapshot,
                reason, notes, from_part_default, excluded_by
            )
            SELECT
                jc.id, ip.issue_id, ip.id, p.id, p.name, ip.quantity_used,
                (v_decision->>'exclusion_reason')::scrap_exclusion_reason,
                v_decision->>'exclusion_notes',
                coalesce((v_decision->>'from_default')::boolean, false),
                auth.uid()
            FROM  public.issue_parts ip
            JOIN  public.issues      i  ON i.id  = ip.issue_id
            JOIN  public.job_cards   jc ON jc.id = i.job_card_id
            JOIN  public.parts       p  ON p.id  = ip.part_id
            WHERE ip.id = v_issue_part_id
            RETURNING id INTO v_new_id;

            v_exclusion_ids := v_exclusion_ids || v_new_id;

        END IF;
    END LOOP;

    -- Part master updates, last and still inside this transaction. Both columns
    -- are always written together: parts_default_exclusion_reason_check requires
    -- a reason exactly when the flag is set, so clearing must null the reason and
    -- setting must supply one.
    FOR v_part_default IN
        WITH directives AS (
            SELECT DISTINCT
                   ip.part_id,
                   coalesce((d->>'set_as_default')::boolean, false) AS set_default,
                   CASE WHEN coalesce((d->>'set_as_default')::boolean, false)
                        THEN (d->>'exclusion_reason')::public.scrap_exclusion_reason
                        ELSE NULL::public.scrap_exclusion_reason
                   END AS reason
            FROM   jsonb_array_elements(coalesce(p_scrap_decisions, '[]'::jsonb)) AS d
            JOIN   public.issue_parts ip ON ip.id = (d->>'issue_part_id')::uuid
            WHERE  coalesce((d->>'set_as_default')::boolean, false)
                OR coalesce((d->>'clear_default')::boolean, false)
        )
        SELECT part_id, set_default, reason FROM directives
    LOOP
        SELECT public.part_label(p.id, p.name), p.default_exclude_from_scrap, p.default_exclusion_reason
        INTO   v_part_name, v_old_flag, v_old_reason
        FROM   public.parts p
        WHERE  p.id = v_part_default.part_id;

        -- A directive that asks for the state the part is already in is not a
        -- change, and reporting it would put an audit row on the record saying
        -- nothing happened.
        CONTINUE WHEN v_old_flag   IS NOT DISTINCT FROM v_part_default.set_default
                  AND v_old_reason IS NOT DISTINCT FROM v_part_default.reason;

        UPDATE public.parts
        SET    default_exclude_from_scrap = v_part_default.set_default,
               default_exclusion_reason   = v_part_default.reason
        WHERE  id = v_part_default.part_id;

        v_default_changes := v_default_changes || jsonb_build_object(
            'part_id',     v_part_default.part_id,
            'part_name',   v_part_name,
            'old_exclude', v_old_flag,
            'old_reason',  v_old_reason,
            'new_exclude', v_part_default.set_default,
            'new_reason',  v_part_default.reason
        );
    END LOOP;

    RETURN json_build_object(
        'success',               true,
        'job_card_id',           p_job_card_id,
        'scrap_entry_ids',       v_scrap_ids,
        'exclusion_ids',         v_exclusion_ids,
        'reversed_scrap_ids',    v_reversed_scrap_ids,
        'part_default_changes',  v_default_changes
    );
END;
$$;

CREATE OR REPLACE FUNCTION public.finalize_outsource_invoice(p_job_card_id uuid, p_remarks text DEFAULT NULL::text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
    v_job_card job_cards%ROWTYPE;
    v_invoice  outsource_invoices%ROWTYPE;
BEGIN
    IF NOT public.is_maintenance_exec() THEN
        RAISE EXCEPTION '%', json_build_object(
            'error_code',    'UNAUTHORIZED',
            'error_message', 'Only maintenance executives can finalize outsource invoices.',
            'details',       null
        )::text;
    END IF;

    SELECT * INTO v_job_card
    FROM   public.job_cards
    WHERE  id     = p_job_card_id
      AND  status = 'Completed - Invoice Pending'
      AND  type   = 'Outsource';

    IF NOT FOUND THEN
        RAISE EXCEPTION '%', json_build_object(
            'error_code',    'JOB_CARD_NOT_ELIGIBLE',
            'error_message', 'Job card not found or is not an Outsource card with status "Completed - Invoice Pending".',
            'details',       null
        )::text;
    END IF;

    -- A linked multi-vehicle invoice line bills the work, so the card's own invoice is
    -- not needed to finalize.
    IF NOT EXISTS (
        SELECT 1 FROM public.batch_service_vehicles WHERE job_card_id = p_job_card_id
    ) THEN
        IF v_job_card.invoice_url IS NULL THEN
            RAISE EXCEPTION '%', json_build_object(
                'error_code',    'INVOICE_FILE_REQUIRED',
                'error_message', 'An invoice file must be uploaded before finalizing.',
                'details',       null
            )::text;
        END IF;

        SELECT * INTO v_invoice
        FROM   public.outsource_invoices
        WHERE  job_card_id = p_job_card_id;

        IF NOT FOUND
           OR v_invoice.invoice_no                 IS NULL
           OR v_invoice.invoice_value              IS NULL
           OR v_invoice.approved_amount            IS NULL
           OR v_invoice.advance_amount             IS NULL
           OR v_invoice.date_of_activity           IS NULL
           OR v_invoice.maintenance_payment_status IS NULL
           OR v_invoice.paid_by                    IS NULL
           OR v_invoice.gst_breakdown              IS NULL
        THEN
            RAISE EXCEPTION '%', json_build_object(
                'error_code',    'INVOICE_DETAILS_INCOMPLETE',
                'error_message', 'Invoice details are incomplete. Please fill in all required fields, including the invoice lines, before finalizing.',
                'details',       null
            )::text;
        END IF;
    END IF;

    -- MAIN-216: the invoice's Part lines put parts on the card after it was closed; they
    -- get their scrap decision first (close_job_card_with_scrap finalizes with it).
    IF public.job_card_scrap_pending(v_job_card) > 0 THEN
        RAISE EXCEPTION '%', json_build_object(
            'error_code',    'SCRAP_DECISION_REQUIRED',
            'error_message', 'Decide the scrap for the parts on the invoice before finalizing.',
            'details',       null
        )::text;
    END IF;

    UPDATE public.job_cards
    SET    status  = 'Completed',
           remarks = coalesce(p_remarks, remarks)
    WHERE  id = p_job_card_id;

    RETURN json_build_object(
        'success',     true,
        'job_card_id', p_job_card_id
    );
END;
$$;

-- Lines saved before MAIN-216 get their ids, which also mirrors their Part lines
-- (outsource_invoices_sync_part_lines). A Part line with no work item on a card with one
-- work item takes it; on a card with several it stays untagged and is not mirrored.
UPDATE public.outsource_invoices oi
SET    invoice_lines = (
           SELECT jsonb_agg(jsonb_build_object('id', coalesce(t.l->>'id', gen_random_uuid()::text)) || t.l
                            || CASE WHEN t.l->>'type' = 'part' AND (t.l->>'issue_id') IS NULL
                                         AND (SELECT count(*) FROM public.issues i WHERE i.job_card_id = oi.job_card_id) = 1
                                    THEN jsonb_build_object('issue_id', (SELECT i.id FROM public.issues i WHERE i.job_card_id = oi.job_card_id))
                                    ELSE '{}'::jsonb END
                            ORDER BY t.ord)
           FROM   jsonb_array_elements(oi.invoice_lines) WITH ORDINALITY AS t(l, ord))
WHERE  oi.job_card_id IS NOT NULL
  AND  oi.invoice_lines IS NOT NULL
  AND  jsonb_array_length(oi.invoice_lines) > 0;

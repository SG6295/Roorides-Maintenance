-- MAIN-214: an outsourced job card's invoice is entered line by line.
--
-- outsource_invoices.invoice_lines holds the supplier's bill as typed, one object per line:
--   { type: part | labour | other, part_id, description, issue_id, hsn, quantity, rate,
--     discount, gst_rate, before_gst, gst, total }   (+ part_code, unit stamped on a part line)
-- and round_off the bill's rounding. Invoice Value = the lines' totals + round_off.
-- gst_breakdown stays the one place every ledger and list reads GST from: for an invoice
-- with lines it is worked out from them here, never typed.
-- Being columns on the invoice, the lines are covered by the Accepted / Reject lock, the
-- resubmission snapshot, the history trigger and the prod->staging seed as they stand.

ALTER TABLE public.outsource_invoices
    ADD COLUMN invoice_lines jsonb,
    ADD COLUMN round_off numeric(12,2) NOT NULL DEFAULT 0,
    ADD CONSTRAINT outsource_invoices_invoice_lines_array_check
        CHECK (invoice_lines IS NULL OR jsonb_typeof(invoice_lines) = 'array'),
    ADD CONSTRAINT outsource_invoices_round_off_check
        CHECK (round_off BETWEEN -1 AND 1);

COMMENT ON COLUMN public.outsource_invoices.invoice_lines IS 'MAIN-214: a job card invoice''s lines as on the supplier''s bill: {type (part/labour/other), part_id, description, issue_id, hsn, quantity, rate, discount, gst_rate, before_gst, gst, total}; a part line also carries part_code and unit, stamped by guard_invoice_gst_breakdown. Their totals + round_off = invoice_value. NULL on multi-vehicle and purchase invoices and on job card invoices saved before MAIN-214.';
COMMENT ON COLUMN public.outsource_invoices.round_off IS 'MAIN-214: the rounding on the supplier''s bill, within one rupee either way; 0 on an invoice without lines.';


-- Why a job card invoice's lines can't be saved against this Round off and Invoice Value,
-- or NULL. Mirrored by invoiceLinesProblem in src/utils/invoiceLines.js.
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

COMMENT ON FUNCTION public.invoice_lines_problem(jsonb, numeric, numeric) IS 'MAIN-214: why a job card invoice''s lines are invalid for a Round off and an Invoice Value, or NULL. Mirrored by invoiceLinesProblem in src/utils/invoiceLines.js.';


-- The GST of an invoice's lines, one row per rate, in gst_breakdown's shape.
CREATE OR REPLACE FUNCTION public.invoice_lines_gst_breakdown(p_lines jsonb) RETURNS jsonb
    LANGUAGE sql IMMUTABLE
    SET search_path TO 'public'
    AS $$
    SELECT jsonb_agg(jsonb_build_object('rate', s.rate, 'before_gst', s.before_gst, 'gst', s.gst, 'incl_gst', s.incl_gst)
                     ORDER BY s.rate DESC)
    FROM (
        SELECT trim_scale((l->>'gst_rate')::numeric)       AS rate,
               sum((l->>'before_gst')::numeric)::numeric(14,2) AS before_gst,
               sum((l->>'gst')::numeric)::numeric(14,2)        AS gst,
               sum((l->>'total')::numeric)::numeric(14,2)      AS incl_gst
        FROM   jsonb_array_elements(p_lines) l
        GROUP  BY 1
    ) s
$$;

COMMENT ON FUNCTION public.invoice_lines_gst_breakdown(jsonb) IS 'MAIN-214: a job card invoice''s lines added up per GST rate, in gst_breakdown''s shape. guard_invoice_gst_breakdown stores it, so everything that reads gst_breakdown reads the lines'' GST.';


-- A job card or multi-vehicle invoice is saved only with its GST: a job card invoice's from
-- its lines (MAIN-214), a multi-vehicle invoice's from its typed breakdown (MAIN-166).
CREATE OR REPLACE FUNCTION public.guard_invoice_gst_breakdown() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public'
    AS $$
DECLARE
    v_problem text;
    v_lines   jsonb;
    v_bad     integer;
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

            -- A part line carries its part's name, code and unit as they are now, so the
            -- invoice reads the same for people who cannot read the catalog.
            SELECT jsonb_agg(CASE WHEN t.l->>'type' = 'part'
                                  THEN t.l || jsonb_build_object('description', p.name, 'part_code', p.part_code, 'unit', p.unit)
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

COMMENT ON FUNCTION public.guard_invoice_gst_breakdown() IS 'MAIN-166 / MAIN-214: a job card invoice is saved only with valid invoice lines (invoice_lines_problem), from which its gst_breakdown is worked out; a multi-vehicle invoice only with a valid typed GST breakdown; a purchase never has either. A job card invoice from before MAIN-214 may keep its details and breakdown, and have a breakdown added. Service-role writes pass.';


-- What each work item of an outsourced job card cost, from its own invoice (MAIN-214).
-- With lines: a line tagged to a work item is that work item's; everything else (untagged
-- lines, the Round off, lines tagged to a work item no longer on the card) is split evenly;
-- each share is scaled by Approved / Invoice Value and rounded to the paisa, the rounding
-- difference going to the largest share, so the shares add up to the Approved Amount.
-- Without lines (an invoice from before MAIN-214): the Approved Amount split evenly, as
-- before. Mirrored by issueShares in src/utils/invoiceLines.js.
CREATE OR REPLACE FUNCTION public.job_card_invoice_shares(p_invoice_id uuid) RETURNS TABLE(issue_id uuid, amount numeric, from_lines boolean)
    LANGUAGE sql STABLE
    SET search_path TO 'public'
    AS $$
    WITH oi AS (
        SELECT o.job_card_id, o.invoice_lines, o.invoice_value, o.approved_amount,
               (o.invoice_lines IS NOT NULL AND coalesce(o.invoice_value, 0) > 0) AS from_lines
        FROM   public.outsource_invoices o
        WHERE  o.id = p_invoice_id AND o.job_card_id IS NOT NULL AND o.approved_amount IS NOT NULL
    ),
    iss AS (
        SELECT i.id FROM public.issues i JOIN oi ON i.job_card_id = oi.job_card_id
    ),
    tagged AS (
        SELECT (l->>'issue_id')::uuid AS issue_id, sum((l->>'total')::numeric) AS amt
        FROM   oi, jsonb_array_elements(CASE WHEN oi.from_lines THEN oi.invoice_lines ELSE '[]'::jsonb END) l
        WHERE  (l->>'issue_id') IS NOT NULL
          AND  (l->>'issue_id')::uuid IN (SELECT id FROM iss)
        GROUP  BY 1
    ),
    raw AS (
        SELECT iss.id, oi.from_lines, oi.approved_amount,
               CASE WHEN oi.from_lines
                    THEN (coalesce(t.amt, 0)
                          + (oi.invoice_value - (SELECT coalesce(sum(amt), 0) FROM tagged)) / (SELECT count(*) FROM iss))
                         * oi.approved_amount / oi.invoice_value
                    ELSE oi.approved_amount / (SELECT count(*) FROM iss) END AS raw
        FROM   iss
        CROSS  JOIN oi
        LEFT   JOIN tagged t ON t.issue_id = iss.id
    ),
    r AS (
        SELECT raw.*, round(raw.raw, 2) AS rounded,
               row_number() OVER (ORDER BY raw.raw DESC, raw.id) AS rn
        FROM   raw
    )
    SELECT r.id,
           CASE WHEN r.from_lines
                THEN r.rounded + CASE WHEN r.rn = 1 THEN r.approved_amount - sum(r.rounded) OVER () ELSE 0 END
                ELSE r.raw END,
           r.from_lines
    FROM   r
$$;

COMMENT ON FUNCTION public.job_card_invoice_shares(uuid) IS 'MAIN-214: each work item''s share of an outsourced job card''s own invoice: its tagged lines plus an even share of the rest, scaled to the Approved Amount; an invoice without lines splits evenly. Read by maintenance_cost_lines; mirrored by issueShares in src/utils/invoiceLines.js.';

-- History: the invoice lines and the Round off are logged like the other details.
CREATE OR REPLACE FUNCTION public.log_outsource_invoice_change() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
    v_fields  text[] := array[
        'maintenance_payment_status', 'finance_payment_status', 'finance_remark', 'paid_by',
        'invoice_value', 'approved_amount', 'advance_amount', 'payby_date', 'submitted_on', 'gst_breakdown',
        'invoice_lines', 'round_off'
    ];
    v_new     jsonb := to_jsonb(NEW);
    v_old     jsonb;
    v_changed text[];
BEGIN
    IF current_setting('app.invoice_resubmission', true) = 'on' THEN
        RETURN NEW;
    END IF;

    IF TG_OP = 'INSERT' THEN
        INSERT INTO public.audit_logs (table_name, record_id, action, new_data, performed_by)
        VALUES ('outsource_invoices', NEW.id, 'INSERT',
                (SELECT jsonb_object_agg(f, v_new->f) FROM unnest(v_fields) f),
                auth.uid());
        RETURN NEW;
    END IF;

    v_old := to_jsonb(OLD);
    SELECT array_agg(f) INTO v_changed
    FROM   unnest(v_fields) f
    WHERE  v_new->f IS DISTINCT FROM v_old->f;

    IF v_changed IS NULL THEN
        RETURN NEW;
    END IF;

    INSERT INTO public.audit_logs (table_name, record_id, action, old_data, new_data, changed_fields, performed_by)
    VALUES ('outsource_invoices', NEW.id, 'UPDATE',
            (SELECT jsonb_object_agg(f, v_old->f) FROM unnest(v_changed) f),
            (SELECT jsonb_object_agg(f, v_new->f) FROM unnest(v_changed) f),
            v_changed,
            auth.uid());
    RETURN NEW;
END;
$$;

-- Resubmission: a change to the lines or the Round off alone counts as a change.
CREATE OR REPLACE FUNCTION public.outsource_invoice_snapshot(p_invoice_id uuid) RETURNS jsonb
    LANGUAGE sql STABLE
    SET search_path TO 'public'
    AS $$
    SELECT jsonb_build_object(
        'date_of_activity',           oi.date_of_activity,
        'invoice_no',                 oi.invoice_no,
        'paid_by',                    oi.paid_by,
        'invoice_value',              oi.invoice_value,
        'approved_amount',            oi.approved_amount,
        'advance_amount',             oi.advance_amount,
        'gst_breakdown',              oi.gst_breakdown,
        -- MAIN-214: a job card invoice's own lines (a batch's and a purchase's are 'lines').
        'invoice_lines',              oi.invoice_lines,
        'round_off',                  oi.round_off,
        'maintenance_payment_status', oi.maintenance_payment_status,
        'payby_date',                 oi.payby_date,
        'supplier_id',                coalesce(jc.supplier_id, bs.supplier_id, pi.supplier_id),
        'invoice_file',               coalesce(jc.invoice_url, bs.invoice_url, pi.invoice_file_url),
        -- A purchase's (MAIN-157) or multi-vehicle invoice's (MAIN-161) Billed to.
        'billed_to',                  coalesce(bs.billed_to, pi.billed_to),
        'lines', CASE
            WHEN bs.id IS NOT NULL THEN (
                SELECT coalesce(jsonb_agg(jsonb_build_object(
                           'id', v.id, 'vehicle_number', v.vehicle_number, 'site', v.site,
                           'work_type', v.work_type, 'work_type_other', v.work_type_other,
                           'rate', v.rate, 'quantity', v.quantity, 'job_card_id', v.job_card_id)
                       ORDER BY v.id), '[]'::jsonb)
                FROM   public.batch_service_vehicles v
                WHERE  v.batch_service_id = bs.id)
            WHEN pi.id IS NOT NULL THEN (
                SELECT coalesce(jsonb_agg(jsonb_build_object(
                           'id', i.id, 'part_id', i.part_id, 'quantity', i.quantity,
                           'unit_price', i.unit_price, 'gst_rate', i.gst_rate,
                           'discount_amount', i.discount_amount)
                       ORDER BY i.id), '[]'::jsonb)
                FROM   public.purchase_invoice_items i
                WHERE  i.invoice_id = pi.id)
            END,
        'lines_total', CASE
            WHEN bs.id IS NOT NULL THEN (SELECT coalesce(sum(v.amount), 0) FROM public.batch_service_vehicles v WHERE v.batch_service_id = bs.id)
            WHEN pi.id IS NOT NULL THEN (SELECT coalesce(sum(i.line_total), 0) FROM public.purchase_invoice_items i WHERE i.invoice_id = pi.id)
            END
    )
    FROM   public.outsource_invoices oi
    LEFT JOIN public.job_cards         jc ON jc.id = oi.job_card_id
    LEFT JOIN public.batch_services    bs ON bs.id = oi.batch_service_id
    LEFT JOIN public.purchase_invoices pi ON pi.id = oi.purchase_invoice_id
    WHERE  oi.id = p_invoice_id
$$;

CREATE OR REPLACE FUNCTION public.complete_invoice_resubmission(p_invoice_id uuid, p_before jsonb, p_note text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
    v_inv      public.outsource_invoices%ROWTYPE;
    v_after    jsonb;
    v_changed  text[];
    v_status   text;
    v_remark   text;
    v_today    date := (now() AT TIME ZONE 'Asia/Kolkata')::date;
    v_old_data jsonb;
    v_new_data jsonb;
BEGIN
    -- Only the resubmission functions raise the flag; called directly this does nothing.
    IF current_setting('app.invoice_resubmission', true) IS DISTINCT FROM 'on' THEN
        RAISE EXCEPTION 'Resubmit the invoice from its Resubmit button or its own page.'
            USING ERRCODE = '42501';
    END IF;

    SELECT * INTO v_inv FROM public.outsource_invoices WHERE id = p_invoice_id FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Invoice not found.';
    END IF;

    IF v_inv.finance_payment_status IS DISTINCT FROM 'Reject' THEN
        RAISE EXCEPTION 'Only a rejected invoice can be resubmitted.';
    END IF;

    IF v_inv.maintenance_payment_status NOT IN ('Approved', 'Hold') THEN
        RAISE EXCEPTION 'Set the payment status reported by maintenance to Approved or Hold to resubmit.';
    END IF;

    v_after := public.outsource_invoice_snapshot(p_invoice_id);

    IF nullif(btrim(v_after->>'invoice_file'), '') IS NULL THEN
        RAISE EXCEPTION 'Upload the invoice file to resubmit.';
    END IF;

    -- MAIN-166: a job card or multi-vehicle invoice goes back to finance with its GST.
    IF v_inv.job_card_id IS NOT NULL AND v_inv.invoice_lines IS NULL AND v_inv.gst_breakdown IS NULL THEN
        RAISE EXCEPTION 'Add the invoice lines to resubmit.';
    END IF;
    IF v_inv.purchase_invoice_id IS NULL AND v_inv.gst_breakdown IS NULL THEN
        RAISE EXCEPTION 'Add the GST breakdown to resubmit.';
    END IF;

    -- Compared in numeric, as the save functions do.
    IF v_after->'lines' IS NOT NULL AND v_after->'lines' <> 'null'::jsonb
       AND (v_after->>'lines_total')::numeric <> v_inv.approved_amount THEN
        RAISE EXCEPTION 'The lines add up to ₹% but the approved amount is ₹%. Change the lines on the invoice''s own page.',
            to_char((v_after->>'lines_total')::numeric, 'FM999999999990.00'),
            to_char(v_inv.approved_amount, 'FM999999999990.00');
    END IF;

    SELECT array_agg(k ORDER BY k) INTO v_changed
    FROM   jsonb_object_keys(v_after) k
    WHERE  k <> 'lines_total'
      AND  v_after->k IS DISTINCT FROM p_before->k;

    IF v_changed IS NULL THEN
        RAISE EXCEPTION 'Nothing has changed. Replace the file or correct at least one detail before resubmitting.';
    END IF;

    -- As on first submission: maintenance's Hold starts finance at Hold.
    IF v_inv.maintenance_payment_status = 'Hold' THEN
        v_status := 'Hold';
        v_remark := 'Hold set by maintenance exec';
    ELSE
        v_status := 'Resubmitted';
        v_remark := NULL;
    END IF;

    UPDATE public.outsource_invoices
    SET    finance_payment_status = v_status,
           finance_remark         = v_remark,
           submitted_on           = v_today
    WHERE  id = p_invoice_id;

    -- One entry for the whole save. Lines are named, not copied: a batch's line changes
    -- are logged per line by log_batch_service_change, and the drawer folds them in.
    SELECT jsonb_object_agg(k, CASE WHEN k = 'lines' THEN NULL ELSE p_before->k END),
           jsonb_object_agg(k, CASE WHEN k = 'lines' THEN NULL ELSE v_after->k END)
    INTO   v_old_data, v_new_data
    FROM   unnest(v_changed) k;

    IF 'supplier_id' = ANY (v_changed) THEN
        -- MAIN-196: the supplier's code too, so the history reads "SUP-5 · Name".
        v_old_data := v_old_data || coalesce((SELECT jsonb_build_object('supplier_name', entity_name, 'supplier_number', supplier_number)
                                     FROM public.suppliers WHERE id = (p_before->>'supplier_id')::uuid),
                                    jsonb_build_object('supplier_name', NULL));
        v_new_data := v_new_data || coalesce((SELECT jsonb_build_object('supplier_name', entity_name, 'supplier_number', supplier_number)
                                     FROM public.suppliers WHERE id = (v_after->>'supplier_id')::uuid),
                                    jsonb_build_object('supplier_name', NULL));
    END IF;

    INSERT INTO public.audit_logs (table_name, record_id, action, old_data, new_data, changed_fields, performed_by)
    VALUES ('outsource_invoices', p_invoice_id, 'UPDATE',
            v_old_data || jsonb_build_object(
                'finance_payment_status', v_inv.finance_payment_status,
                'finance_remark',         v_inv.finance_remark,
                'submitted_on',           v_inv.submitted_on),
            v_new_data || jsonb_build_object(
                'finance_payment_status', v_status,
                'finance_remark',         v_remark,
                'submitted_on',           v_today,
                'resubmitted',            true,
                'note',                   nullif(btrim(p_note), '')),
            v_changed || array['finance_payment_status', 'finance_remark', 'submitted_on'],
            auth.uid());
END;
$$;

CREATE OR REPLACE FUNCTION public.resubmit_outsource_invoice(p_invoice_id uuid, p_resubmission jsonb) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $_$
DECLARE
    v_inv       public.outsource_invoices%ROWTYPE;
    v_before    jsonb;
    v_today     date    := (now() AT TIME ZONE 'Asia/Kolkata')::date;
    v_supplier  uuid    := nullif(p_resubmission->>'supplier_id', '')::uuid;
    v_file      text    := nullif(btrim(p_resubmission->>'invoice_file_url'), '');
    v_invoice   text    := nullif(btrim(p_resubmission->>'invoice_no'), '');
    v_date      date    := nullif(p_resubmission->>'date_of_activity', '')::date;
    v_paid_by   text    := nullif(p_resubmission->>'paid_by', '');
    v_maint     text    := nullif(p_resubmission->>'maintenance_payment_status', '');
    v_inv_value numeric;
    v_approved  numeric;
    v_advance   numeric;
    v_round     numeric;
    v_old_supp  uuid;
    v_supp_name text;
BEGIN
    IF NOT public.is_maintenance_exec() THEN
        RAISE EXCEPTION 'Only maintenance executives can resubmit an invoice.'
            USING ERRCODE = '42501';
    END IF;

    SELECT * INTO v_inv FROM public.outsource_invoices WHERE id = p_invoice_id FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Invoice not found.';
    END IF;

    IF v_inv.finance_payment_status IS DISTINCT FROM 'Reject' THEN
        RAISE EXCEPTION 'Only a rejected invoice can be resubmitted.';
    END IF;

    IF EXISTS (SELECT 1 FROM public.batch_services
               WHERE id = v_inv.batch_service_id AND status = 'Cancelled') THEN
        RAISE EXCEPTION 'This multi-vehicle invoice is cancelled. Restore it before resubmitting.';
    END IF;

    -- CASE, because OR does not promise to test the format before the cast.
    v_inv_value := CASE WHEN coalesce(p_resubmission->>'invoice_value', '')   ~ '^[0-9]{1,10}(\.[0-9]{1,2})?$' THEN (p_resubmission->>'invoice_value')::numeric END;
    v_approved  := CASE WHEN coalesce(p_resubmission->>'approved_amount', '') ~ '^[0-9]{1,10}(\.[0-9]{1,2})?$' THEN (p_resubmission->>'approved_amount')::numeric END;
    v_advance   := CASE WHEN coalesce(p_resubmission->>'advance_amount', '')  ~ '^[0-9]{1,10}(\.[0-9]{1,2})?$' THEN (p_resubmission->>'advance_amount')::numeric END;

    -- MAIN-214: a job card invoice's Round off, signed, one rupee at most.
    v_round     := CASE WHEN coalesce(p_resubmission->>'round_off', '') ~ '^-?[0-9](\.[0-9]{1,2})?$' THEN (p_resubmission->>'round_off')::numeric ELSE 0 END;

    -- The rules of the invoice form (validateInvoiceForm).
    IF v_invoice IS NULL OR length(v_invoice) > 50
       OR v_date IS NULL OR v_date > v_today
       OR v_paid_by IS NULL OR v_maint IS NULL
       OR v_inv_value IS NULL OR v_inv_value <= 0
       OR v_approved  IS NULL OR v_approved > v_inv_value
       OR v_advance   IS NULL OR v_advance  > v_approved THEN
        RAISE EXCEPTION 'Check the invoice details.';
    END IF;

    SELECT coalesce(jc.supplier_id, bs.supplier_id, pi.supplier_id), pi.supplier_name
    INTO   v_old_supp, v_supp_name
    FROM   public.outsource_invoices oi
    LEFT JOIN public.job_cards         jc ON jc.id = oi.job_card_id
    LEFT JOIN public.batch_services    bs ON bs.id = oi.batch_service_id
    LEFT JOIN public.purchase_invoices pi ON pi.id = oi.purchase_invoice_id
    WHERE  oi.id = p_invoice_id;

    -- A purchase recorded before suppliers were linked (MAIN-128) may keep its typed name.
    IF v_supplier IS NULL AND v_old_supp IS NOT NULL THEN
        RAISE EXCEPTION 'Choose the supplier.';
    END IF;

    IF v_supplier IS DISTINCT FROM v_old_supp THEN
        SELECT entity_name INTO v_supp_name
        FROM   public.suppliers
        WHERE  id = v_supplier AND status = 'approved';

        IF NOT FOUND THEN
            RAISE EXCEPTION 'Choose an approved supplier.';
        END IF;
    END IF;

    v_before := public.outsource_invoice_snapshot(p_invoice_id);

    PERFORM set_config('app.invoice_resubmission', 'on', true);

    IF v_inv.job_card_id IS NOT NULL THEN
        UPDATE public.job_cards
        SET    supplier_id = v_supplier,
               invoice_url = v_file
        WHERE  id = v_inv.job_card_id;
    ELSIF v_inv.batch_service_id IS NOT NULL THEN
        UPDATE public.batch_services
        SET    supplier_id = v_supplier,
               invoice_url = v_file
        WHERE  id = v_inv.batch_service_id;
    ELSE
        UPDATE public.purchase_invoices
        SET    supplier_id      = v_supplier,
               supplier_name    = v_supp_name,
               invoice_number   = v_invoice,
               invoice_date     = v_date,
               invoice_file_url = v_file
        WHERE  id = v_inv.purchase_invoice_id;
    END IF;

    UPDATE public.outsource_invoices
    SET    date_of_activity           = v_date,
           invoice_no                 = v_invoice,
           paid_by                    = v_paid_by,
           invoice_value              = v_inv_value,
           approved_amount            = v_approved,
           advance_amount             = v_advance,
           maintenance_payment_status = v_maint,
           -- MAIN-166: a purchase's GST stays on its lines.
           -- MAIN-214: a job card invoice goes back with its lines, and its GST is
           -- worked out from them (guard_invoice_gst_breakdown).
           invoice_lines              = CASE WHEN v_inv.job_card_id IS NOT NULL
                                             THEN nullif(p_resubmission->'invoice_lines', 'null'::jsonb)
                                             ELSE invoice_lines END,
           round_off                  = CASE WHEN v_inv.job_card_id IS NOT NULL THEN v_round ELSE round_off END,
           gst_breakdown              = CASE WHEN v_inv.batch_service_id IS NOT NULL
                                             THEN nullif(p_resubmission->'gst_breakdown', 'null'::jsonb)
                                             ELSE gst_breakdown END
    WHERE  id = p_invoice_id;

    PERFORM public.complete_invoice_resubmission(p_invoice_id, v_before, p_resubmission->>'note');

    PERFORM set_config('app.invoice_resubmission', 'off', true);
END;
$_$;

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

CREATE OR REPLACE FUNCTION public.maintenance_cost_lines(p_filters jsonb DEFAULT '{}'::jsonb) RETURNS TABLE(line_id text, kind text, cost_date date, vehicle_number text, company text, hub text, site text, category text, split_count integer, amount numeric, hours numeric, price_missing boolean, awaiting_finance boolean, job_card_id uuid, job_card_number integer, job_card_status text, job_card_type text, job_card_odometer integer, batch_number integer, work_type text, work_type_other text, part_name text, quantity numeric, unit text, part_code integer)
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
    v_from    date := nullif(p_filters->>'from', '')::date;
    v_to      date := nullif(p_filters->>'to', '')::date;
    v_vehicle text := nullif(btrim(p_filters->>'vehicle'), '');
BEGIN
    RETURN QUERY
    WITH jc AS (
        SELECT j.id, j.job_card_number, j.vehicle_number, j.site, j.status::text AS status,
               j.type::text AS type, j.odometer, j.created_at, j.completed_at,
               w.name AS hub,
               public.vehicle_company_at(j.vehicle_number, j.created_at AT TIME ZONE 'UTC') AS company
        FROM   public.job_cards j
        LEFT   JOIN public.workshop_locations w ON w.id = j.location_id
        WHERE  v_vehicle IS NULL OR j.vehicle_number = v_vehicle
    ),
    lines AS (
        -- One row per job card, so cards with no cost still count.
        SELECT 'job_card:' || jc.id::text AS line_id, 'job_card'::text AS kind,
               ((jc.created_at AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Kolkata')::date AS cost_date,
               jc.vehicle_number, jc.company, jc.hub, jc.site,
               NULL::text AS category, NULL::integer AS split_count,
               0::numeric AS amount, NULL::numeric AS hours,
               false AS price_missing, false AS awaiting_finance,
               jc.id AS job_card_id, jc.job_card_number, jc.status AS job_card_status,
               jc.type AS job_card_type, jc.odometer AS job_card_odometer,
               NULL::integer AS batch_number, NULL::text AS work_type, NULL::text AS work_type_other,
               NULL::text AS part_name, NULL::numeric AS quantity, NULL::text AS unit, NULL::integer AS part_code
        FROM   jc

        UNION ALL
        -- In-house spares. Spares on an outsourced card are not a cost: the card's
        -- value is its invoice (job_card_value).
        SELECT 'spare:' || ip.id::text, 'spare',
               ((ip.added_at AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Kolkata')::date,
               jc.vehicle_number, jc.company, jc.hub, jc.site,
               i.category::text, NULL::integer,
               coalesce(c.amt, 0), NULL::numeric,
               c.amt IS NULL, false,
               jc.id, jc.job_card_number, jc.status, jc.type, jc.odometer,
               NULL::integer, NULL::text, NULL::text,
               p.name, ip.quantity_used, p.unit, p.part_code
        FROM   jc
        JOIN   public.issues i       ON i.job_card_id = jc.id
        JOIN   public.issue_parts ip ON ip.issue_id = i.id
        JOIN   public.parts p        ON p.id = ip.part_id
        CROSS  JOIN LATERAL (SELECT public.spare_cost_amount(ip.id) AS amt) c
        WHERE  jc.type = 'InHouse'

        UNION ALL
        -- Outsourced job cards: their own invoice's Approved Amount by work item
        -- (job_card_invoice_shares, MAIN-214) — by its lines, or split equally when the
        -- invoice has none (split_count set). Rejected invoices are left out.
        SELECT 'outsourced:' || oi.id::text || ':' || i.id::text, 'outsourced',
               coalesce(oi.date_of_activity,
                        ((coalesce(jc.completed_at, jc.created_at) AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Kolkata')::date),
               jc.vehicle_number, jc.company, jc.hub, jc.site,
               i.category::text, CASE WHEN sh.from_lines THEN NULL ELSE n.cnt::integer END,
               sh.amount, NULL::numeric,
               false,
               oi.finance_payment_status NOT IN ('Accepted', 'GST reconciled & closed', 'GST not applicable & closed'),
               jc.id, jc.job_card_number, jc.status, jc.type, jc.odometer,
               NULL::integer, NULL::text, NULL::text,
               NULL::text, NULL::numeric, NULL::text, NULL::integer
        FROM   jc
        JOIN   public.outsource_invoices oi ON oi.job_card_id = jc.id
        CROSS  JOIN LATERAL public.job_card_invoice_shares(oi.id) sh
        JOIN   public.issues i ON i.id = sh.issue_id
        CROSS  JOIN LATERAL (SELECT count(*) AS cnt FROM public.issues i2 WHERE i2.job_card_id = jc.id) n
        WHERE  jc.type = 'Outsource'
          AND  oi.approved_amount IS NOT NULL
          AND  oi.finance_payment_status <> 'Reject'

        UNION ALL
        -- Multi-vehicle invoice lines (cancelled invoices and rejected ones left out).
        SELECT 'mvi:' || bsv.id::text, 'mvi',
               coalesce(oi.date_of_activity, ((bs.created_at) AT TIME ZONE 'Asia/Kolkata')::date),
               bsv.vehicle_number, bs.billed_to, NULL::text, bsv.site,
               NULL::text, NULL::integer,
               bsv.amount, NULL::numeric,
               false,
               coalesce(oi.finance_payment_status, 'New') NOT IN ('Accepted', 'GST reconciled & closed', 'GST not applicable & closed'),
               bsv.job_card_id, lj.job_card_number, NULL::text, NULL::text, NULL::integer,
               bs.batch_number, bsv.work_type, bsv.work_type_other,
               NULL::text, bsv.quantity::numeric, NULL::text, NULL::integer
        FROM   public.batch_service_vehicles bsv
        JOIN   public.batch_services bs ON bs.id = bsv.batch_service_id
        LEFT   JOIN public.outsource_invoices oi ON oi.batch_service_id = bs.id
        LEFT   JOIN public.job_cards lj ON lj.id = bsv.job_card_id
        WHERE  bs.status <> 'Cancelled'
          AND  coalesce(oi.finance_payment_status, 'New') <> 'Reject'
          AND  (v_vehicle IS NULL OR bsv.vehicle_number = v_vehicle)

        UNION ALL
        -- Labour hours per issue, as issueLabourHours() counts them: technicians'
        -- hours when any are recorded, else the pre-MAIN-116 unattributed hours.
        SELECT 'labour:' || i.id::text, 'labour',
               i.completed_on,
               jc.vehicle_number, jc.company, jc.hub, jc.site,
               i.category::text, NULL::integer,
               0::numeric, h.hrs,
               false, false,
               jc.id, jc.job_card_number, jc.status, jc.type, jc.odometer,
               NULL::integer, NULL::text, NULL::text,
               NULL::text, NULL::numeric, NULL::text, NULL::integer
        FROM   jc
        JOIN   public.issues i ON i.job_card_id = jc.id
        CROSS  JOIN LATERAL (
            SELECT CASE WHEN EXISTS (SELECT 1 FROM public.issue_labour il WHERE il.issue_id = i.id)
                        THEN (SELECT sum(il.hours) FROM public.issue_labour il WHERE il.issue_id = i.id)
                        ELSE nullif(i.labour_hours, 0)
                   END AS hrs
        ) h
        WHERE  h.hrs IS NOT NULL
    )
    SELECT l.line_id, l.kind, l.cost_date, l.vehicle_number, l.company, l.hub, l.site,
           l.category, l.split_count, l.amount, l.hours, l.price_missing, l.awaiting_finance,
           l.job_card_id, l.job_card_number, l.job_card_status, l.job_card_type, l.job_card_odometer,
           l.batch_number, l.work_type, l.work_type_other, l.part_name, l.quantity, l.unit, l.part_code
    FROM   lines l
    WHERE  (v_from IS NULL OR l.cost_date >= v_from)
      AND  (v_to   IS NULL OR l.cost_date <= v_to)
      -- Labour on an item not yet Done has no date: it belongs to no period.
      AND  (l.kind <> 'labour' OR l.cost_date IS NOT NULL)
    ORDER  BY l.line_id;
END;
$$;

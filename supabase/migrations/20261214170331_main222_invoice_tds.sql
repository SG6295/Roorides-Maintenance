-- MAIN-222 (2 of 4): TDS on job card invoices.
--
-- * outsource_invoices.tds_applicable: finance's switch, filled from suppliers.tds_default when the
--   invoice reaches finance (submit_outsource_invoice_to_finance); NULL for purchases (parts only).
--   Only finance and super admin change it, and it locks with the other details on Accept / Reject.
-- * invoice_tds(invoice): the TDS worked out live — rate (supplier PAN's 4th letter, else NO_PAN) ×
--   the Labour lines' amount before GST (after each line's own discount), rounded to the rupee — or,
--   once accepted, the figures frozen on the invoice (tds_amount, tds_rate, tds_labour, tds_pan),
--   which stamp_outsource_invoice_accepted_at sets on Accept and clears on leaving Accepted.
-- * The exec's Advance can't exceed Approved − that TDS (worked out even while TDS applicable is No);
--   Accept is refused when the TDS is more than Approved − Advance.
-- * Invoices already with finance start at TDS applicable = No (every supplier's default starts at
--   No); the one already-accepted job card bill with lines (staging JC 4554) is frozen at ₹0.

ALTER TABLE public.outsource_invoices
    ADD COLUMN tds_applicable boolean,
    ADD COLUMN tds_amount     numeric(12,2),
    ADD COLUMN tds_rate       numeric,
    ADD COLUMN tds_labour     numeric(12,2),
    ADD COLUMN tds_pan        text;
COMMENT ON COLUMN public.outsource_invoices.tds_applicable IS
    'MAIN-222: finance''s TDS applicable switch; from the supplier''s default when the invoice reaches finance; NULL for purchases.';
COMMENT ON COLUMN public.outsource_invoices.tds_amount IS
    'MAIN-222: TDS frozen when finance accepted the invoice (0 when not applicable); NULL while not accepted — read invoice_tds() for the live figure.';

-- ₹1,000 for a whole number of rupees, else ₹1,000.50.
CREATE FUNCTION public.tds_rupees_short(p numeric) RETURNS text
    LANGUAGE sql IMMUTABLE
    SET search_path TO 'public'
    AS $$ SELECT CASE WHEN p = trunc(p) THEN '₹' || to_char(p, 'FM99,99,99,99,990') ELSE public.ledger_rupees(p) END $$;

-- "JC #3420", "MVI-12", "PI-257".
CREATE FUNCTION public.tds_invoice_ref(p_invoice public.outsource_invoices) RETURNS text
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
    SELECT coalesce((SELECT 'JC #' || job_card_number FROM public.job_cards WHERE id = p_invoice.job_card_id),
                    (SELECT 'MVI-' || batch_number FROM public.batch_services WHERE id = p_invoice.batch_service_id),
                    (SELECT 'PI-' || purchase_number FROM public.purchase_invoices WHERE id = p_invoice.purchase_invoice_id),
                    'this invoice')
$$;

-- The invoice's TDS. basis: lines (a job card bill entered line by line) | no_lines (a job card bill
-- from before MAIN-214) | mvi | purchase. For `lines`: labour, pan, letter (NULL = no PAN), rate,
-- tds_full (what the PAN's rate gives, whatever TDS applicable says), tds (0 unless applicable),
-- supplier_default and frozen (the figures fixed on Accept). p_live: ignore the frozen figures.
CREATE FUNCTION public.invoice_tds(p_invoice public.outsource_invoices, p_live boolean DEFAULT false) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
    v_sup     record;
    v_pan     text;
    v_letter  text;
    v_rate    numeric;
    v_labour  numeric;
    v_full    numeric;
BEGIN
    IF p_invoice.purchase_invoice_id IS NOT NULL THEN
        RETURN jsonb_build_object('basis', 'purchase');
    END IF;

    SELECT s.pan_number, s.tds_default INTO v_sup
    FROM   public.suppliers s
    WHERE  s.id = coalesce((SELECT supplier_id FROM public.job_cards      WHERE id = p_invoice.job_card_id),
                           (SELECT supplier_id FROM public.batch_services WHERE id = p_invoice.batch_service_id));

    IF p_invoice.batch_service_id IS NOT NULL THEN
        RETURN jsonb_build_object('basis', 'mvi', 'applicable', p_invoice.tds_applicable, 'supplier_default', v_sup.tds_default);
    END IF;
    IF p_invoice.invoice_lines IS NULL THEN
        RETURN jsonb_build_object('basis', 'no_lines', 'applicable', p_invoice.tds_applicable, 'supplier_default', v_sup.tds_default);
    END IF;

    IF NOT p_live AND p_invoice.tds_amount IS NOT NULL THEN
        RETURN jsonb_build_object('basis', 'lines', 'frozen', true,
            'applicable', p_invoice.tds_applicable, 'supplier_default', v_sup.tds_default,
            'labour', p_invoice.tds_labour, 'pan', p_invoice.tds_pan,
            'letter', substr(p_invoice.tds_pan, 4, 1), 'rate', p_invoice.tds_rate,
            'tds_full', p_invoice.tds_amount, 'tds', p_invoice.tds_amount);
    END IF;

    v_pan    := v_sup.pan_number;
    v_letter := substr(v_pan, 4, 1);
    v_rate   := coalesce((SELECT rate FROM public.tds_rates WHERE letter = v_letter),
                         (SELECT rate FROM public.tds_rates WHERE letter = 'NO_PAN'), 0);
    IF v_pan IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.tds_rates WHERE letter = v_letter) THEN
        v_letter := NULL;   -- can't happen (a used letter can't be removed); the No PAN rate then applies
        v_pan    := NULL;
    END IF;
    SELECT coalesce(sum((l->>'before_gst')::numeric), 0) INTO v_labour
    FROM   jsonb_array_elements(p_invoice.invoice_lines) l
    WHERE  l->>'type' = 'labour';
    v_full := round(v_labour * v_rate / 100, 0);

    RETURN jsonb_build_object('basis', 'lines', 'frozen', false,
        'applicable', p_invoice.tds_applicable, 'supplier_default', v_sup.tds_default,
        'labour', v_labour, 'pan', v_pan, 'letter', v_letter, 'rate', v_rate,
        'tds_full', v_full, 'tds', CASE WHEN p_invoice.tds_applicable THEN v_full ELSE 0 END);
END;
$$;
REVOKE ALL ON FUNCTION public.invoice_tds(public.outsource_invoices, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.invoice_tds(public.outsource_invoices, boolean) TO authenticated;

-- The exec's check: the Advance can't leave less than the TDS on the bill's labour.
CREATE FUNCTION public.invoice_advance_tds_problem(p_invoice public.outsource_invoices) RETURNS text
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
    v   jsonb := public.invoice_tds(p_invoice, true);
    v_max numeric;
BEGIN
    IF v->>'basis' <> 'lines' OR coalesce((v->>'tds_full')::numeric, 0) = 0 THEN
        RETURN NULL;
    END IF;
    v_max := coalesce(p_invoice.approved_amount, 0) - (v->>'tds_full')::numeric;
    IF coalesce(p_invoice.advance_amount, 0) <= v_max THEN
        RETURN NULL;
    END IF;
    RETURN format('Advance can be at most %s: %s TDS on the labour (%s%% of %s, %s) must be kept back from the supplier.',
                  public.ledger_rupees(greatest(v_max, 0)), public.ledger_rupees((v->>'tds_full')::numeric),
                  trim_scale((v->>'rate')::numeric), public.tds_rupees_short((v->>'labour')::numeric),
                  CASE WHEN v->>'letter' IS NOT NULL THEN 'PAN letter ' || (v->>'letter') ELSE 'no PAN recorded' END);
END;
$$;

-- Finance's backstop on Accept: only reachable when the rate or PAN changed after the advance was entered.
CREATE FUNCTION public.invoice_accept_tds_problem(p_invoice public.outsource_invoices) RETURNS text
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
    v     jsonb := public.invoice_tds(p_invoice, true);
    v_tds numeric := coalesce((v->>'tds')::numeric, 0);
    v_max numeric := coalesce(p_invoice.approved_amount, 0) - coalesce(p_invoice.advance_amount, 0);
BEGIN
    IF v->>'basis' <> 'lines' OR v_tds = 0 OR v_tds <= v_max THEN
        RETURN NULL;
    END IF;
    RETURN format('Can''t accept %s: its %s TDS is more than Approved − Advance (%s), because the TDS rate or PAN changed after the advance was entered. Ask maintenance to reopen the job card and lower the Advance.',
                  public.tds_invoice_ref(p_invoice), public.ledger_rupees(v_tds), public.ledger_rupees(v_max));
END;
$$;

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

        -- MAIN-222: the Advance can't eat into the TDS on the bill's labour, worked out from the
        -- supplier's PAN even while TDS applicable is No (finance may switch it on later).
        -- Checked when the exec writes the lines or amounts, not on finance's status and remark.
        IF TG_OP = 'INSERT'
           OR (NEW.invoice_lines, NEW.approved_amount, NEW.advance_amount)
              IS DISTINCT FROM (OLD.invoice_lines, OLD.approved_amount, OLD.advance_amount) THEN
            v_problem := public.invoice_advance_tds_problem(NEW);
            IF v_problem IS NOT NULL THEN
                RAISE EXCEPTION '%', v_problem USING HINT = 'ADVANCE_OVER_TDS';
            END IF;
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

CREATE OR REPLACE FUNCTION public.guard_outsource_invoice_status_owners() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
    v_role                text;
    v_finance_changed     boolean;
    v_maintenance_changed boolean;
    v_old                 text;
    v_new                 text;
    v_no_file             boolean;
    v_problem             text;
BEGIN
    IF auth.uid() IS NULL THEN
        RETURN NEW;
    END IF;

    IF current_setting('app.finance_submission', true) = 'on'
       OR current_setting('app.invoice_resubmission', true) = 'on' THEN
        RETURN NEW;
    END IF;

    SELECT role INTO v_role FROM public.users WHERE id = auth.uid();

    IF TG_OP = 'INSERT' THEN
        v_finance_changed     := NEW.finance_payment_status <> 'New' OR NEW.finance_remark IS NOT NULL;
        v_maintenance_changed := NEW.maintenance_payment_status IS NOT NULL;
    ELSE
        v_finance_changed     := NEW.finance_payment_status IS DISTINCT FROM OLD.finance_payment_status
                              OR NEW.finance_remark         IS DISTINCT FROM OLD.finance_remark;
        v_maintenance_changed := NEW.maintenance_payment_status IS DISTINCT FROM OLD.maintenance_payment_status;
    END IF;

    IF v_finance_changed AND v_role IS DISTINCT FROM 'finance' AND v_role IS DISTINCT FROM 'super_admin' THEN
        RAISE EXCEPTION 'Only finance can change the finance status.'
            USING ERRCODE = '42501';
    END IF;

    -- MAIN-222: TDS applicable is finance's, set first when the invoice reaches finance.
    IF TG_OP = 'INSERT' THEN
        NEW.tds_applicable := NULL;
    ELSIF NEW.tds_applicable IS DISTINCT FROM OLD.tds_applicable THEN
        IF v_role IS DISTINCT FROM 'finance' AND v_role IS DISTINCT FROM 'super_admin' THEN
            RAISE EXCEPTION 'Only finance can change TDS applicable.' USING ERRCODE = '42501';
        END IF;
        IF NEW.purchase_invoice_id IS NOT NULL OR NEW.tds_applicable IS NULL THEN
            RAISE EXCEPTION 'TDS applies only to a job card or multi-vehicle invoice, as Yes or No.';
        END IF;
    END IF;

    IF v_maintenance_changed AND v_role = 'finance' THEN
        RAISE EXCEPTION 'Finance cannot change the payment status reported by maintenance.'
            USING ERRCODE = '42501';
    END IF;

    IF TG_OP = 'INSERT' THEN
        IF NEW.finance_payment_status <> 'New' OR NEW.submitted_on IS NOT NULL THEN
            RAISE EXCEPTION 'A new invoice starts at New and is submitted when it reaches finance.';
        END IF;
        RETURN NEW;
    END IF;

    IF NEW.submitted_on IS DISTINCT FROM OLD.submitted_on THEN
        RAISE EXCEPTION 'The submission date is set when the invoice reaches finance.';
    END IF;

    IF OLD.finance_payment_status IN ('Reject', 'Accepted', 'GST reconciled & closed', 'GST not applicable & closed')
       AND (to_jsonb(NEW) - array['finance_payment_status', 'finance_remark', 'updated_at'])
           IS DISTINCT FROM
           (to_jsonb(OLD) - array['finance_payment_status', 'finance_remark', 'updated_at']) THEN
        IF OLD.finance_payment_status = 'Reject' THEN
            RAISE EXCEPTION 'Finance has rejected this invoice. Resubmit it to change its details.'
                USING ERRCODE = '42501';
        END IF;
        RAISE EXCEPTION 'Finance has accepted this invoice, so its details can no longer be changed.'
            USING ERRCODE = '42501';
    END IF;

    v_old := OLD.finance_payment_status;
    v_new := NEW.finance_payment_status;

    IF v_new IS DISTINCT FROM v_old THEN
        IF v_old = 'Reject' THEN
            RAISE EXCEPTION 'This invoice was rejected. Reject is final; the invoice can only come back by being resubmitted.';
        END IF;

        IF v_old IN ('GST reconciled & closed', 'GST not applicable & closed') THEN
            RAISE EXCEPTION 'This invoice is closed, so its finance status can no longer change.';
        END IF;

        IF NOT (   (v_old IN ('New', 'Hold') AND v_new IN ('New', 'Hold', 'Reject', 'Accepted'))
                OR (v_old = 'Resubmitted'    AND v_new IN ('Hold', 'Reject', 'Accepted'))
                OR (v_old IN ('New (invoice pending)', 'Hold') AND v_new IN ('New (invoice pending)', 'Hold', 'Reject'))
                OR (v_old = 'Accepted'       AND v_new IN ('Hold', 'Reject', 'GST reconciled & closed', 'GST not applicable & closed'))) THEN
            RAISE EXCEPTION 'Finance status cannot move from % to %.', v_old, v_new;
        END IF;

        -- MAIN-222: the TDS must fit in what is left after the advance.
        IF v_new = 'Accepted' THEN
            v_problem := public.invoice_accept_tds_problem(NEW);
            IF v_problem IS NOT NULL THEN
                RAISE EXCEPTION '%', v_problem USING HINT = 'TDS_OVER_PAYABLE';
            END IF;
        END IF;

        v_no_file := public.purchase_invoice_file_missing(NEW.purchase_invoice_id);

        IF v_no_file AND v_new = 'Accepted' THEN
            RAISE EXCEPTION 'The invoice file has not been uploaded yet, so this invoice cannot be accepted.';
        END IF;

        IF v_no_file AND v_new = 'New' THEN
            RAISE EXCEPTION 'The invoice file has not been uploaded yet, so this invoice goes back to New (invoice pending).';
        END IF;

        IF NOT v_no_file AND v_new = 'New (invoice pending)' THEN
            RAISE EXCEPTION 'This invoice has its file, so it is not pending.';
        END IF;

        IF v_new = 'Reject'
           AND (nullif(btrim(NEW.finance_remark), '') IS NULL
                OR NEW.finance_remark IS NOT DISTINCT FROM OLD.finance_remark) THEN
            RAISE EXCEPTION 'Give the reason for rejecting this invoice in the finance remark.';
        END IF;
    END IF;

    RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.stamp_outsource_invoice_accepted_at() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public'
    AS $$
DECLARE
    v jsonb;
BEGIN
    IF NEW.finance_payment_status IN ('Accepted', 'GST reconciled & closed', 'GST not applicable & closed') THEN
        IF TG_OP = 'UPDATE' AND OLD.finance_payment_status IN ('Accepted', 'GST reconciled & closed', 'GST not applicable & closed') THEN
            NEW.accepted_at := OLD.accepted_at;
            NEW.tds_amount  := OLD.tds_amount;
            NEW.tds_rate    := OLD.tds_rate;
            NEW.tds_labour  := OLD.tds_labour;
            NEW.tds_pan     := OLD.tds_pan;
        ELSE
            NEW.accepted_at := now();
            -- MAIN-222: the TDS, rate, labour and PAN are fixed as they are now.
            v := public.invoice_tds(NEW, true);
            IF v->>'basis' = 'lines' THEN
                NEW.tds_amount := (v->>'tds')::numeric;
                NEW.tds_labour := (v->>'labour')::numeric;
                NEW.tds_rate   := CASE WHEN NEW.tds_applicable THEN (v->>'rate')::numeric END;
                NEW.tds_pan    := CASE WHEN NEW.tds_applicable THEN v->>'pan' END;
            ELSE
                NEW.tds_amount := NULL; NEW.tds_labour := NULL; NEW.tds_rate := NULL; NEW.tds_pan := NULL;
            END IF;
        END IF;
    ELSE
        NEW.accepted_at := NULL;
        NEW.tds_amount  := NULL;
        NEW.tds_rate    := NULL;
        NEW.tds_labour  := NULL;
        NEW.tds_pan     := NULL;
    END IF;
    RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.submit_outsource_invoice_to_finance(p_invoice_id uuid) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
BEGIN
    PERFORM set_config('app.finance_submission', 'on', true);

    UPDATE public.outsource_invoices
    SET    submitted_on           = (now() AT TIME ZONE 'Asia/Kolkata')::date,
           -- MAIN-222: from the supplier's default as it is now; a purchase has no TDS.
           tds_applicable         = CASE WHEN purchase_invoice_id IS NULL THEN coalesce(
                                        (SELECT s.tds_default FROM public.job_cards j JOIN public.suppliers s ON s.id = j.supplier_id
                                         WHERE j.id = job_card_id),
                                        (SELECT s.tds_default FROM public.batch_services b JOIN public.suppliers s ON s.id = b.supplier_id
                                         WHERE b.id = batch_service_id),
                                        false) END,
           finance_payment_status = CASE WHEN maintenance_payment_status IN ('Hold', 'Reject')
                                         THEN maintenance_payment_status
                                         WHEN public.purchase_invoice_file_missing(purchase_invoice_id)
                                         THEN 'New (invoice pending)'
                                         ELSE 'New' END,
           finance_remark         = CASE WHEN maintenance_payment_status IN ('Hold', 'Reject')
                                         THEN maintenance_payment_status || ' set by maintenance exec'
                                         ELSE finance_remark END
    WHERE  id = p_invoice_id
      AND  submitted_on IS NULL;

    PERFORM set_config('app.finance_submission', 'off', true);
END;
$$;

CREATE OR REPLACE FUNCTION public.log_outsource_invoice_change() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
    v_fields  text[] := array[
        'maintenance_payment_status', 'finance_payment_status', 'finance_remark', 'paid_by',
        'invoice_value', 'approved_amount', 'advance_amount', 'payby_date', 'submitted_on', 'gst_breakdown',
        'invoice_lines', 'round_off', 'tds_applicable'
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

CREATE OR REPLACE FUNCTION public.invoice_list_rows(p_from date, p_to date) RETURNS SETOF jsonb
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $_$
    SELECT to_jsonb(oi) || jsonb_build_object(
        -- Sort and filter fields.
        'type',           t.invoice_type,
        'invoice_type',   t.invoice_type,
        'cancelled',      coalesce(bs.status = 'Cancelled', false),
        'supplier',       s.entity_name,
        'supplier_number', s.supplier_number,
        'vehicle',        CASE WHEN jc.id IS NOT NULL THEN jc.vehicle_number ELSE bv.names END,
        -- Invoice numbers in natural order: each run of digits padded, so "187" < "1234".
        'invoice_no_key', (SELECT string_agg(CASE WHEN x.t ~ '^[0-9]+$' THEN lpad(x.t, 20, '0') ELSE x.t END, '' ORDER BY m.ord)
                           FROM regexp_matches(lower(oi.invoice_no), '([0-9]+|[^0-9]+)', 'g') WITH ORDINALITY AS m(parts, ord)
                           CROSS JOIN LATERAL (SELECT m.parts[1] AS t) x),
        'reference_key',  CASE WHEN jc.id IS NOT NULL THEN 'JC '  || lpad(jc.job_card_number::text, 10, '0')
                               WHEN bs.id IS NOT NULL THEN 'MVI ' || lpad(bs.batch_number::text, 10, '0')
                               ELSE 'PI ' || lpad(pi.purchase_number::text, 10, '0') END,
        -- A batch or purchase is complete when saved; a job card when it was completed.
        -- job_cards.completed_at is zone-less UTC, outsource_invoices.created_at timestamptz.
        'completed_on',   CASE WHEN jc.id IS NOT NULL
                               THEN ((jc.completed_at AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Kolkata')::date
                               ELSE (oi.created_at AT TIME ZONE 'Asia/Kolkata')::date END,
        'gst',            g.gst,
        'discount',       coalesce(oi.invoice_value, 0) - coalesce(oi.approved_amount, 0),
        'payable',        coalesce(oi.approved_amount, 0) - coalesce(oi.advance_amount, 0),
        -- MAIN-222: TDS applicable (Yes / No) and the TDS, live until accepted.
        'tds',            tds.v - 'pan',
        'tds_value',      CASE WHEN tds.v->>'basis' = 'lines' THEN (tds.v->>'tds')::numeric END,
        'tds_applicable_label', CASE oi.tds_applicable WHEN true THEN 'Yes' WHEN false THEN 'No' END,
        -- The owner's details, in the shape the cells, Resubmit and the history drawer use.
        'job_card', CASE WHEN jc.id IS NOT NULL THEN jsonb_build_object(
                   'id', jc.id, 'job_card_number', jc.job_card_number,
                   'vehicle_number', jc.vehicle_number, 'status', jc.status,
                   'completed_at', jc.completed_at, 'invoice_url', jc.invoice_url,
                   'supplier', CASE WHEN s.id IS NOT NULL THEN jsonb_build_object('id', s.id, 'entity_name', s.entity_name, 'supplier_number', s.supplier_number) END) END,
        'batch_service', CASE WHEN bs.id IS NOT NULL THEN jsonb_build_object(
                   'id', bs.id, 'batch_number', bs.batch_number, 'invoice_url', bs.invoice_url,
                   'status', bs.status, 'cancel_reason', bs.cancel_reason, 'cancelled_at', bs.cancelled_at,
                   'supplier', CASE WHEN s.id IS NOT NULL THEN jsonb_build_object('id', s.id, 'entity_name', s.entity_name, 'supplier_number', s.supplier_number) END,
                   'vehicles', bv.vehicles) END,
        'purchase_invoice', CASE WHEN pi.id IS NOT NULL THEN jsonb_build_object(
                   'id', pi.id, 'purchase_number', pi.purchase_number,
                   'kind', pi.kind, 'invoice_number', pi.invoice_number,
                   'invoice_file_url', pi.invoice_file_url, 'total_amount', pi.total_amount,
                   'supplier', CASE WHEN s.id IS NOT NULL THEN jsonb_build_object('id', s.id, 'entity_name', s.entity_name, 'supplier_number', s.supplier_number) END) END,
        '_q', lower(concat_ws(' ',
                   oi.invoice_no, oi.finance_remark, s.entity_name, 'sup-' || s.supplier_number,
                   CASE WHEN jc.id IS NOT NULL THEN '#' || jc.job_card_number || ' ' || jc.vehicle_number END,
                   CASE WHEN bs.id IS NOT NULL THEN 'MVI-' || bs.batch_number || ' ' || bv.names END,
                   CASE WHEN pi.id IS NOT NULL THEN 'PI-' || pi.purchase_number || ' ' || pi.kind || ' ' || coalesce(pi.invoice_number, '') END))
    )
    FROM public.outsource_invoices oi
    LEFT JOIN public.job_cards jc         ON jc.id = oi.job_card_id AND jc.status = 'Completed'
    LEFT JOIN public.batch_services bs    ON bs.id = oi.batch_service_id
    LEFT JOIN public.purchase_invoices pi ON pi.id = oi.purchase_invoice_id
    LEFT JOIN public.suppliers s          ON s.id = coalesce(jc.supplier_id, bs.supplier_id, pi.supplier_id)
    CROSS JOIN LATERAL (
        SELECT public.outsource_invoice_type(oi.job_card_id, oi.batch_service_id, pi.kind) AS invoice_type
    ) t
    LEFT JOIN LATERAL (
        SELECT string_agg(DISTINCT bsv.vehicle_number, ', ') AS names,
               coalesce(jsonb_agg(jsonb_build_object(
                    'id', bsv.id, 'vehicle_number', bsv.vehicle_number, 'site', bsv.site,
                    'work_type', bsv.work_type, 'work_type_other', bsv.work_type_other,
                    'rate', bsv.rate, 'quantity', bsv.quantity, 'amount', bsv.amount,
                    'linked_job_card', (SELECT jsonb_build_object('job_card_number', ljc.job_card_number)
                                        FROM public.job_cards ljc WHERE ljc.id = bsv.job_card_id))
                  ORDER BY bsv.vehicle_number, bsv.created_at), '[]'::jsonb) AS vehicles
        FROM   public.batch_service_vehicles bsv
        WHERE  bsv.batch_service_id = bs.id
    ) bv ON bs.id IS NOT NULL
    CROSS JOIN LATERAL (SELECT public.invoice_tds(oi) AS v) tds
    -- MAIN-166: the bill's GST — a purchase's from its lines, otherwise its breakdown.
    CROSS JOIN LATERAL (
        SELECT CASE WHEN oi.purchase_invoice_id IS NOT NULL
                    THEN (SELECT sum(i.line_total - round(i.quantity * i.unit_price - i.discount_amount, 2))
                          FROM public.purchase_invoice_items i WHERE i.invoice_id = oi.purchase_invoice_id)
                    ELSE public.gst_breakdown_total(oi.gst_breakdown) END AS gst
    ) g
    WHERE (oi.batch_service_id IS NOT NULL OR oi.purchase_invoice_id IS NOT NULL OR jc.id IS NOT NULL)
      AND public.can_read_outsource_invoice(oi.job_card_id, oi.batch_service_id)
      AND (p_from IS NULL OR oi.date_of_activity >= p_from)
      AND (p_to   IS NULL OR oi.date_of_activity <= p_to);
$_$;

-- ── Invoices already with finance: TDS applicable = No; an accepted bill with lines frozen at ₹0 ──
-- Written with the history, accept-stamp and updated-at triggers off: no history entry, no re-stamp.
ALTER TABLE public.outsource_invoices DISABLE TRIGGER outsource_invoices_audit;
ALTER TABLE public.outsource_invoices DISABLE TRIGGER outsource_invoices_stamp_accepted_at;
ALTER TABLE public.outsource_invoices DISABLE TRIGGER outsource_invoices_set_updated_at;
UPDATE public.outsource_invoices oi
SET    tds_applicable = false,
       tds_amount = CASE WHEN oi.finance_payment_status IN ('Accepted', 'GST reconciled & closed', 'GST not applicable & closed')
                          AND oi.invoice_lines IS NOT NULL THEN 0 END,
       tds_labour = CASE WHEN oi.finance_payment_status IN ('Accepted', 'GST reconciled & closed', 'GST not applicable & closed')
                          AND oi.invoice_lines IS NOT NULL
                         THEN (SELECT coalesce(sum((l->>'before_gst')::numeric), 0)
                               FROM jsonb_array_elements(oi.invoice_lines) l WHERE l->>'type' = 'labour') END
WHERE  oi.submitted_on IS NOT NULL AND oi.purchase_invoice_id IS NULL;
ALTER TABLE public.outsource_invoices ENABLE TRIGGER outsource_invoices_audit;
ALTER TABLE public.outsource_invoices ENABLE TRIGGER outsource_invoices_stamp_accepted_at;
ALTER TABLE public.outsource_invoices ENABLE TRIGGER outsource_invoices_set_updated_at;

-- ── save_tds_rates, without a temporary table (two saves in one transaction collided) ─────────
CREATE OR REPLACE FUNCTION public.save_tds_rates(p_change jsonb) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
    v_reason  text  := nullif(btrim(p_change->>'reason'), '');
    v_rates   jsonb := p_change->'rates';
    v_wanted  jsonb;
    v_changes jsonb;
    v_name    text;
    r         record;
    v_used    integer;
BEGIN
    PERFORM public.assert_tds_writer('Only finance can change the TDS rates.');
    IF v_reason IS NULL THEN
        RAISE EXCEPTION 'Give the reason for this change.' USING HINT = 'REASON_REQUIRED';
    END IF;
    IF jsonb_typeof(v_rates) IS DISTINCT FROM 'array' THEN
        RAISE EXCEPTION 'The rates must be sent as a list.';
    END IF;

    SELECT coalesce(jsonb_agg(jsonb_build_object('letter', upper(btrim(e->>'letter')),
                                                 'rate', nullif(e->>'rate', '')::numeric)), '[]'::jsonb)
    INTO   v_wanted
    FROM   jsonb_array_elements(v_rates) e;

    IF EXISTS (SELECT 1 FROM jsonb_to_recordset(v_wanted) w(letter text, rate numeric)
               WHERE w.letter IS NULL OR NOT (w.letter ~ '^[A-Z]$' OR w.letter = 'NO_PAN')) THEN
        RAISE EXCEPTION 'A PAN''s 4th letter is a single letter, A to Z.' USING HINT = 'BAD_LETTER';
    END IF;
    IF (SELECT count(DISTINCT w.letter) <> count(*) FROM jsonb_to_recordset(v_wanted) w(letter text, rate numeric)) THEN
        RAISE EXCEPTION 'A letter is listed twice.' USING HINT = 'DUPLICATE_LETTER';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM jsonb_to_recordset(v_wanted) w(letter text, rate numeric) WHERE w.letter = 'NO_PAN') THEN
        RAISE EXCEPTION 'The No PAN recorded rate is required.';
    END IF;
    FOR r IN SELECT * FROM jsonb_to_recordset(v_wanted) w(letter text, rate numeric)
             WHERE w.rate IS NULL OR w.rate < 0 OR w.rate > 100 OR w.rate <> round(w.rate, 2) LOOP
        RAISE EXCEPTION 'The rate for % must be a percentage from 0 to 100, with at most two decimals.',
            CASE WHEN r.letter = 'NO_PAN' THEN 'No PAN recorded' ELSE r.letter END
            USING HINT = 'BAD_RATE';
    END LOOP;

    -- A letter that suppliers' PANs use can't be removed.
    FOR r IN SELECT t.letter FROM public.tds_rates t
             WHERE NOT EXISTS (SELECT 1 FROM jsonb_to_recordset(v_wanted) w(letter text, rate numeric) WHERE w.letter = t.letter) LOOP
        SELECT count(*) INTO v_used FROM public.suppliers WHERE substr(pan_number, 4, 1) = r.letter;
        IF v_used > 0 THEN
            RAISE EXCEPTION '% % as their PAN''s 4th letter — change their PAN first.',
                v_used, CASE WHEN v_used = 1 THEN 'supplier has ' ELSE 'suppliers have ' END || r.letter
                USING HINT = 'LETTER_IN_USE';
        END IF;
    END LOOP;

    SELECT coalesce(jsonb_agg(jsonb_build_object('letter', coalesce(w.letter, t.letter),
                                                 'old_rate', t.rate, 'new_rate', w.rate)
                              ORDER BY coalesce(w.letter, t.letter) = 'NO_PAN', coalesce(w.letter, t.letter)), '[]'::jsonb)
    INTO   v_changes
    FROM   jsonb_to_recordset(v_wanted) w(letter text, rate numeric)
    FULL JOIN public.tds_rates t ON t.letter = w.letter
    WHERE  w.rate IS DISTINCT FROM t.rate;

    IF jsonb_array_length(v_changes) = 0 THEN
        RAISE EXCEPTION 'Nothing has changed.' USING HINT = 'NO_CHANGE';
    END IF;

    DELETE FROM public.tds_rates t
    WHERE  NOT EXISTS (SELECT 1 FROM jsonb_to_recordset(v_wanted) w(letter text, rate numeric) WHERE w.letter = t.letter);
    INSERT INTO public.tds_rates (letter, rate)
    SELECT w.letter, w.rate FROM jsonb_to_recordset(v_wanted) w(letter text, rate numeric)
    ON CONFLICT (letter) DO UPDATE SET rate = excluded.rate, updated_at = now()
        WHERE public.tds_rates.rate IS DISTINCT FROM excluded.rate;

    SELECT name INTO v_name FROM public.users WHERE id = auth.uid();
    INSERT INTO public.tds_rate_changes (changes, reason, performed_by, performed_by_name)
    VALUES (v_changes, v_reason, auth.uid(), v_name);
END;
$$;

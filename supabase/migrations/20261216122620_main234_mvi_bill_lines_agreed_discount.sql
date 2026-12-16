-- MAIN-234 / MAIN-232: a multi-vehicle invoice entered line by line, with the discount
-- agreed with the vendor, on multi-vehicle and outsourced job card invoices alike.
--
-- * outsource_invoices.bill_amount — "Bill as printed": the lines as printed + Round off.
-- * Each invoice line may carry `agreed` (its share of the agreed discount before GST,
--   already inside its `discount`) and `agreed_total` (that share with its GST), so the
--   bill as printed is Σ(total + agreed_total) + Round off, exactly. Lines are stored
--   after the discount: before_gst, gst and total are what the supplier is paid, so the
--   GST breakdown, the company ledger's GST and TDS on labour follow the discount
--   (owner decision, 16 Dec 2026).
-- * Invoice Value = Approved Amount, more than ₹0 and never above the bill, whenever a
--   bill-line invoice's lines or amounts are written (job card invoices too). Invoices
--   saved before keep their figures until next edited.
-- * A multi-vehicle invoice's line names its vehicles (`vehicles`: vehicle line ids, or
--   `all_vehicles`: true); each vehicle's Amount is worked out by
--   batch_vehicle_shares (mirrored by vehicleShares in src/utils/batchShares.js) and
--   stored as rate = Amount, quantity = 1. A part counted in whole numbers
--   (unit_counted_whole) is shared only evenly.
-- * The Invoices list's Discount = Bill as printed − Approved when the bill is recorded.

ALTER TABLE public.outsource_invoices
    ADD COLUMN bill_amount numeric(12,2);

COMMENT ON COLUMN public.outsource_invoices.bill_amount IS
    'MAIN-234: Bill as printed — the bill lines as printed + Round off. NULL on invoices from before (and purchases). Bill as printed − Approved Amount = the discount agreed with the vendor.';

-- ── The bill as printed and the agreed discount ─────────────────────────────────────
CREATE OR REPLACE FUNCTION public.invoice_bill_problem(
    p_lines jsonb, p_round_off numeric, p_bill_amount numeric, p_invoice_value numeric, p_approved numeric)
RETURNS text
LANGUAGE plpgsql STABLE
SET search_path TO 'public'
AS $_$
DECLARE
    v_line    jsonb;
    v_n       integer := 0;
    v_agreed  numeric;
    v_agr_tot numeric;
    v_printed numeric := 0;
    v_money   constant text := '^[0-9]{1,10}(\.[0-9]{1,2})?$';
BEGIN
    IF p_bill_amount IS NULL THEN
        RETURN 'Fill in Bill as printed.';
    END IF;

    FOR v_line IN SELECT * FROM jsonb_array_elements(p_lines) LOOP
        v_n := v_n + 1;
        IF coalesce(v_line->>'agreed', '0') !~ v_money OR coalesce(v_line->>'agreed_total', '0') !~ v_money THEN
            RETURN format('Line %s: its share of the agreed discount is not an amount.', v_n);
        END IF;
        v_agreed  := coalesce(v_line->>'agreed', '0')::numeric;
        v_agr_tot := coalesce(v_line->>'agreed_total', '0')::numeric;
        -- invoice_lines_problem has already checked the line's own figures.
        IF v_agreed > coalesce(v_line->>'discount', '0')::numeric THEN
            RETURN format('Line %s: its share of the agreed discount is more than its Discount.', v_n);
        END IF;
        -- Two amounts each rounded to the paisa.
        IF abs(v_agr_tot - v_agreed * (1 + (v_line->>'gst_rate')::numeric / 100)) > 0.02 THEN
            RETURN format('Line %s: its share of the agreed discount does not match its GST rate.', v_n);
        END IF;
        v_printed := v_printed + (v_line->>'total')::numeric + v_agr_tot;
    END LOOP;

    IF v_printed + coalesce(p_round_off, 0) <> p_bill_amount THEN
        RETURN format('The lines as printed add up to %s and the Round off is %s, but Bill as printed is %s.',
                      public.ledger_rupees(v_printed),
                      CASE WHEN coalesce(p_round_off, 0) < 0 THEN '−' || public.ledger_rupees(-p_round_off)
                           ELSE public.ledger_rupees(coalesce(p_round_off, 0)) END,
                      public.ledger_rupees(p_bill_amount));
    END IF;
    IF p_approved IS NULL OR p_approved <= 0 THEN
        RETURN 'Approved Amount must be more than ₹0. If nothing is payable, set the payment status reported by maintenance to Reject.';
    END IF;
    IF p_approved > p_bill_amount THEN
        RETURN format('Approved Amount can''t be more than the bill (%s).', public.ledger_rupees(p_bill_amount));
    END IF;
    IF p_invoice_value IS DISTINCT FROM p_approved THEN
        RETURN 'The Invoice Value must equal the Approved Amount.';
    END IF;
    RETURN NULL;
END;
$_$;

COMMENT ON FUNCTION public.invoice_bill_problem(jsonb, numeric, numeric, numeric, numeric) IS
    'MAIN-234: why a bill-line invoice''s Bill as printed, agreed discount and amounts don''t hold, or NULL. Mirrored by billProblem in src/utils/invoiceLines.js.';

-- ── A multi-vehicle invoice's bill lines against its vehicles ───────────────────────
-- p_rows are the vehicle lines as save_batch_service_invoice receives them; each is
-- named by its saved id or, before it is saved, by the key the form gave it.
CREATE OR REPLACE FUNCTION public.batch_bill_lines_problem(p_bill jsonb, p_rows jsonb)
RETURNS text
LANGUAGE plpgsql STABLE
SET search_path TO 'public'
AS $_$
DECLARE
    v_keys   text[];
    v_line   jsonb;
    v_n      integer := 0;
    v_named  text[];
    v_seen   text[] := '{}';
    v_part   record;
    v_qty    numeric;
    v_cnt    integer;
    v_reg    text;
    v_uuid   constant text := '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
BEGIN
    SELECT array_agg(coalesce(nullif(r->>'id', ''), r->>'key') ORDER BY o) INTO v_keys
    FROM   jsonb_array_elements(p_rows) WITH ORDINALITY AS t(r, o);
    IF EXISTS (SELECT 1 FROM unnest(v_keys) k WHERE coalesce(k, '') !~ v_uuid) THEN
        RETURN 'A vehicle line has no key. Reload the page and try again.';
    END IF;

    IF p_bill IS NULL OR jsonb_typeof(p_bill) <> 'array' OR jsonb_array_length(p_bill) = 0 THEN
        RETURN 'Add the bill lines.';
    END IF;

    FOR v_line IN SELECT * FROM jsonb_array_elements(p_bill) LOOP
        v_n := v_n + 1;
        IF coalesce(v_line->>'all_vehicles', 'false') = 'true' THEN
            v_named := v_keys;
        ELSIF jsonb_typeof(v_line->'vehicles') = 'array' THEN
            SELECT array_agg(x) INTO v_named FROM jsonb_array_elements_text(v_line->'vehicles') x;
        ELSE
            v_named := NULL;
        END IF;

        IF coalesce(cardinality(v_named), 0) = 0 THEN
            RETURN format('Line %s: pick the vehicles this line is for.', v_n);
        END IF;
        IF EXISTS (SELECT 1 FROM unnest(v_named) x WHERE x <> ALL (v_keys)) THEN
            RETURN format('Line %s: pick the vehicles this line is for — one of them was removed.', v_n);
        END IF;
        IF (SELECT count(*) <> count(DISTINCT x) FROM unnest(v_named) x) THEN
            RETURN format('Line %s names a vehicle twice.', v_n);
        END IF;
        IF (v_line->>'issue_id') IS NOT NULL THEN
            RETURN format('Line %s: a multi-vehicle invoice line has no work item.', v_n);
        END IF;
        v_seen := v_seen || v_named;

        v_cnt := cardinality(v_named);
        IF v_line->>'type' = 'part' AND v_cnt > 1
           AND coalesce(v_line->>'part_id', '') ~ v_uuid
           AND coalesce(v_line->>'quantity', '') ~ '^[0-9]{1,7}(\.[0-9]{1,3})?$' THEN
            SELECT p.id, p.name, p.unit INTO v_part FROM public.parts p WHERE p.id = (v_line->>'part_id')::uuid;
            v_qty := (v_line->>'quantity')::numeric;
            IF FOUND AND public.unit_counted_whole(v_part.unit) AND mod(v_qty, v_cnt) <> 0 THEN
                RETURN format('%s is counted in %s, so %s can''t be shared between %s vehicles. Enter one line per vehicle, or pick vehicles it shares evenly between.',
                              public.part_label(v_part.id, v_part.name), coalesce(v_part.unit, 'pcs'),
                              trim_scale(v_qty), v_cnt);
            END IF;
        END IF;
    END LOOP;

    SELECT r->>'vehicle_number' INTO v_reg
    FROM   jsonb_array_elements(p_rows) r
    WHERE  coalesce(nullif(r->>'id', ''), r->>'key') <> ALL (v_seen)
    LIMIT  1;
    IF v_reg IS NOT NULL THEN
        RETURN format('%s is on no bill line. Pick it on a bill line, or remove it.', v_reg);
    END IF;

    RETURN NULL;
END;
$_$;

COMMENT ON FUNCTION public.batch_bill_lines_problem(jsonb, jsonb) IS
    'MAIN-234: why a multi-vehicle invoice''s bill lines don''t fit its vehicle lines (no vehicles, a removed vehicle, a part counted in whole numbers shared unevenly, a vehicle on no line), or NULL. Mirrored by batchLinesProblem in src/utils/batchShares.js.';

-- ── Each vehicle's Amount ───────────────────────────────────────────────────────────
-- Each line's total (after the discount) is shared evenly between the vehicles it
-- names, the Round off evenly between all vehicles. Shares are added in units of
-- 1/10,000 paisa (floored), each vehicle's sum is rounded to the paisa once (half up),
-- and the paise left over go one each to the vehicles in order (taken off, when over),
-- so they add up to the lines + Round off exactly. Integer arithmetic throughout, so
-- the browser's mirror gives the same paise.
CREATE OR REPLACE FUNCTION public.batch_vehicle_shares(p_bill jsonb, p_round_off numeric, p_keys text[])
RETURNS jsonb
LANGUAGE sql IMMUTABLE
SET search_path TO 'public'
AS $$
    WITH k AS (
        SELECT key, ord FROM unnest(p_keys) WITH ORDINALITY AS u(key, ord)
    ), lines AS (
        SELECT round((l->>'total')::numeric * 100)::bigint AS paise,
               CASE WHEN coalesce(l->>'all_vehicles', 'false') = 'true' THEN p_keys
                    ELSE ARRAY(SELECT jsonb_array_elements_text(l->'vehicles')) END AS named
        FROM   jsonb_array_elements(p_bill) l
    ), parts AS (
        SELECT x.key, floor(lines.paise * 10000::numeric / cardinality(lines.named)) AS micro
        FROM   lines CROSS JOIN LATERAL unnest(lines.named) AS x(key)
        WHERE  cardinality(lines.named) > 0
        UNION ALL
        SELECT k.key, floor(round(coalesce(p_round_off, 0) * 100) * 10000::numeric / cardinality(p_keys))
        FROM   k
    ), s AS (
        SELECT k.key, k.ord, floor((coalesce(sum(parts.micro), 0) + 5000) / 10000)::bigint AS a
        FROM   k LEFT JOIN parts ON parts.key = k.key
        GROUP  BY k.key, k.ord
    ), tot AS (
        SELECT coalesce((SELECT sum(paise) FROM lines), 0)
               + round(coalesce(p_round_off, 0) * 100)::bigint
               - coalesce((SELECT sum(a) FROM s), 0) AS diff
    )
    SELECT coalesce(jsonb_object_agg(s.key,
               ((s.a + CASE WHEN tot.diff > 0 AND s.ord <= tot.diff THEN 1
                            WHEN tot.diff < 0 AND s.ord <= -tot.diff THEN -1
                            ELSE 0 END) / 100.0)::numeric(14,2)), '{}'::jsonb)
    FROM   s CROSS JOIN tot;
$$;

COMMENT ON FUNCTION public.batch_vehicle_shares(jsonb, numeric, text[]) IS
    'MAIN-234: { vehicle line key: Amount } for a multi-vehicle invoice''s bill lines and Round off. Mirrored by vehicleShares in src/utils/batchShares.js (tested to the paisa).';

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

    -- MAIN-234: a multi-vehicle invoice has bill lines too; a purchase's are on the purchase.
    IF NEW.purchase_invoice_id IS NOT NULL AND (NEW.invoice_lines IS NOT NULL OR NEW.round_off <> 0 OR NEW.bill_amount IS NOT NULL) THEN
        RAISE EXCEPTION 'A purchase''s lines are on the purchase, not on its finance invoice.'
            USING HINT = 'INVOICE_LINES';
    END IF;

    IF NEW.purchase_invoice_id IS NOT NULL THEN
        IF NEW.gst_breakdown IS NOT NULL THEN
            RAISE EXCEPTION 'A purchase''s GST is recorded on its lines, not as a GST breakdown.'
                USING HINT = 'GST_BREAKDOWN';
        END IF;
        RETURN NEW;
    END IF;

    -- ── An invoice with lines: a job card's (MAIN-214) or a multi-vehicle one's (MAIN-234)
    IF NEW.invoice_lines IS NOT NULL THEN
        IF jsonb_typeof(NEW.invoice_lines) <> 'array' THEN
            RAISE EXCEPTION 'Add the invoice lines.' USING HINT = 'INVOICE_LINES';
        END IF;

        -- Checked when they are written, not on finance's status and remark: a part or a
        -- work item that has since gone must not stop finance.
        IF TG_OP = 'INSERT'
           OR (NEW.invoice_lines, NEW.round_off, NEW.invoice_value, NEW.approved_amount, NEW.bill_amount)
              IS DISTINCT FROM (OLD.invoice_lines, OLD.round_off, OLD.invoice_value, OLD.approved_amount, OLD.bill_amount) THEN
            v_problem := public.invoice_lines_problem(NEW.invoice_lines, NEW.round_off, NEW.invoice_value);
            IF v_problem IS NOT NULL THEN
                RAISE EXCEPTION '%', v_problem USING HINT = 'INVOICE_LINES';
            END IF;

            -- MAIN-234: Bill as printed, the agreed discount, and Invoice Value = Approved.
            v_problem := public.invoice_bill_problem(NEW.invoice_lines, NEW.round_off, NEW.bill_amount,
                                                     NEW.invoice_value, NEW.approved_amount);
            IF v_problem IS NOT NULL THEN
                RAISE EXCEPTION '%', v_problem USING HINT = 'INVOICE_LINES';
            END IF;

            -- A multi-vehicle invoice's lines name vehicles, not work items; which vehicles
            -- is checked by save_batch_service_invoice, which knows its vehicle lines.
            IF NEW.batch_service_id IS NOT NULL THEN
                SELECT min(t.ord) INTO v_bad
                FROM   jsonb_array_elements(NEW.invoice_lines) WITH ORDINALITY AS t(l, ord)
                WHERE  (t.l->>'issue_id') IS NOT NULL
                   OR  NOT (coalesce(t.l->>'all_vehicles', 'false') = 'true'
                            OR (jsonb_typeof(t.l->'vehicles') = 'array' AND jsonb_array_length(t.l->'vehicles') > 0));
                IF v_bad IS NOT NULL THEN
                    RAISE EXCEPTION 'Line %: pick the vehicles this line is for.', v_bad USING HINT = 'INVOICE_LINES';
                END IF;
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
                             -- A job card invoice's lines name no vehicles (MAIN-234).
                             - CASE WHEN NEW.job_card_id IS NOT NULL THEN 'vehicles' ELSE '' END
                             - CASE WHEN NEW.job_card_id IS NOT NULL THEN 'all_vehicles' ELSE '' END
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

    IF NEW.round_off <> 0 OR NEW.bill_amount IS NOT NULL THEN
        RAISE EXCEPTION 'A Round off and Bill as printed need the invoice lines.' USING HINT = 'INVOICE_LINES';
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

    -- ── A multi-vehicle invoice from before MAIN-234: its typed GST breakdown (MAIN-166),
    --    its details left alone; any change needs bill lines ───────────────────────────
    IF TG_OP = 'INSERT'
       OR NEW.gst_breakdown IS DISTINCT FROM OLD.gst_breakdown
       OR (NEW.invoice_no, NEW.date_of_activity, NEW.paid_by, NEW.invoice_value,
           NEW.approved_amount, NEW.advance_amount, NEW.maintenance_payment_status)
          IS DISTINCT FROM
          (OLD.invoice_no, OLD.date_of_activity, OLD.paid_by, OLD.invoice_value,
           OLD.approved_amount, OLD.advance_amount, OLD.maintenance_payment_status) THEN
        RAISE EXCEPTION 'Add the bill lines. With the Round off they must add up to Bill as printed.'
            USING HINT = 'INVOICE_LINES';
    END IF;

    RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.save_batch_service_invoice(p_batch_id uuid, p_batch jsonb, p_invoice jsonb, p_lines jsonb) RETURNS uuid
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $_$
DECLARE
    v_batch_id   uuid := p_batch_id;
    v_invoice_id uuid;
    v_status     text;
    v_approved   numeric;
    v_lines_sum  numeric;
    -- A rejected invoice changes only by being resubmitted (MAIN-120).
    v_resubmit   boolean := coalesce((p_invoice->>'resubmit')::boolean, false);
    v_before     jsonb;
    -- Who the invoice is billed to (MAIN-161); every vehicle on it belongs there.
    v_billed_to  text := nullif(p_batch->>'billed_to', '');
    v_was_billed text;
    v_vehicle    text;
    v_owner      text;
    -- MAIN-226: the time the work was done, beside the invoice's Date of Activity.
    v_time       time;
    -- MAIN-234: the bill lines, and the vehicle lines with their worked-out Amounts.
    v_bill       jsonb := nullif(p_invoice->'invoice_lines', 'null'::jsonb);
    v_round      numeric;
    v_bill_amt   numeric;
    v_problem    text;
    v_keys       text[];
    v_shares     jsonb;
    v_rows       jsonb;
BEGIN
    IF NOT public.is_maintenance_exec() THEN
        RAISE EXCEPTION '%', json_build_object(
            'error_code',    'UNAUTHORIZED',
            'error_message', 'Only maintenance executives can save a multi-vehicle invoice.'
        )::text;
    END IF;

    IF nullif(p_batch->>'supplier_id', '') IS NULL
       OR nullif(btrim(p_batch->>'invoice_url'), '') IS NULL
       OR nullif(btrim(p_invoice->>'invoice_no'), '') IS NULL
       OR nullif(p_invoice->>'date_of_activity', '') IS NULL
       OR nullif(p_invoice->>'paid_by', '') IS NULL
       OR nullif(p_invoice->>'approved_amount', '') IS NULL
       OR coalesce(p_invoice->>'bill_amount', '') !~ '^[0-9]{1,10}(\.[0-9]{1,2})?$'
       OR coalesce(p_invoice->>'round_off', '0') !~ '^-?[0-9](\.[0-9]{1,2})?$'
       OR nullif(p_invoice->>'advance_amount', '') IS NULL
       OR nullif(p_invoice->>'maintenance_payment_status', '') IS NULL
    THEN
        RAISE EXCEPTION '%', json_build_object(
            'error_code',    'INVOICE_DETAILS_INCOMPLETE',
            'error_message', 'Fill in the vendor, every invoice field, Bill as printed and the invoice file.'
        )::text;
    END IF;
    v_round    := coalesce(p_invoice->>'round_off', '0')::numeric;
    v_bill_amt := (p_invoice->>'bill_amount')::numeric;

    -- MAIN-226: the Time of Activity, required on every save, and the date and time
    -- together never later than now in Indian time.
    IF coalesce(p_batch->>'activity_time', '') !~ '^([01][0-9]|2[0-3]):[0-5][0-9](:00)?$' THEN
        RAISE EXCEPTION '%', json_build_object(
            'error_code',    'ACTIVITY_TIME_REQUIRED',
            'error_message', 'Enter the Time of Activity.'
        )::text;
    END IF;
    v_time := (p_batch->>'activity_time')::time;

    IF ((p_invoice->>'date_of_activity')::date + v_time) AT TIME ZONE 'Asia/Kolkata' > now() THEN
        RAISE EXCEPTION '%', json_build_object(
            'error_code',    'ACTIVITY_IN_FUTURE',
            'error_message', 'The Date and Time of Activity cannot be in the future.'
        )::text;
    END IF;

    IF jsonb_array_length(coalesce(p_lines, '[]'::jsonb)) = 0 THEN
        RAISE EXCEPTION '%', json_build_object(
            'error_code',    'NO_VEHICLES',
            'error_message', 'Add at least one vehicle.'
        )::text;
    END IF;

    -- MAIN-234: the bill lines and amounts first, so a wrong Approved Amount is named
    -- as such rather than as vehicles not adding up.
    v_approved := (p_invoice->>'approved_amount')::numeric;
    v_problem  := public.invoice_lines_problem(v_bill, v_round, v_approved);
    IF v_problem IS NOT NULL AND v_problem LIKE 'The lines add up%' THEN
        v_problem := coalesce(public.invoice_bill_problem(v_bill, v_round, v_bill_amt, v_approved, v_approved), v_problem);
    ELSIF v_problem IS NULL THEN
        v_problem := public.invoice_bill_problem(v_bill, v_round, v_bill_amt, v_approved, v_approved);
    END IF;
    IF v_problem IS NOT NULL THEN
        RAISE EXCEPTION '%', json_build_object(
            'error_code',    'INVOICE_LINES',
            'error_message', v_problem
        )::text;
    END IF;

    -- MAIN-234: every bill line names its vehicles, and each vehicle's Amount is worked
    -- out from them here; the rest of this function reads the vehicle lines with it.
    v_problem := public.batch_bill_lines_problem(v_bill, p_lines);
    IF v_problem IS NOT NULL THEN
        RAISE EXCEPTION '%', json_build_object(
            'error_code',    'BILL_LINES',
            'error_message', v_problem
        )::text;
    END IF;
    SELECT array_agg(coalesce(nullif(r->>'id', ''), r->>'key') ORDER BY o) INTO v_keys
    FROM   jsonb_array_elements(p_lines) WITH ORDINALITY AS t(r, o);
    v_shares := public.batch_vehicle_shares(v_bill, v_round, v_keys);
    SELECT jsonb_agg(r || jsonb_build_object(
                         'rate',     v_shares->>coalesce(nullif(r->>'id', ''), r->>'key'),
                         'quantity', '1')
                     ORDER BY o)
    INTO   v_rows
    FROM   jsonb_array_elements(p_lines) WITH ORDINALITY AS t(r, o);

    IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_rows) l
               WHERE nullif(btrim(l->>'site'), '') IS NULL) THEN
        RAISE EXCEPTION '%', json_build_object(
            'error_code',    'LINE_SITE_REQUIRED',
            'error_message', 'Choose a site for every vehicle.'
        )::text;
    END IF;

    IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_rows) l
               -- CASE, because OR does not promise to test the format before the cast.
               WHERE coalesce(l->>'work_type', '') NOT IN ('Greasing', 'Puncture', 'Air filling', 'Washing', 'Other')
                  OR NOT CASE WHEN coalesce(l->>'rate', '') ~ '^[0-9]{1,10}(\.[0-9]{1,2})?$'
                              THEN (l->>'rate')::numeric > 0 ELSE false END
                  OR NOT CASE WHEN coalesce(l->>'quantity', '') ~ '^[0-9]{1,6}$'
                              THEN (l->>'quantity')::integer >= 1 ELSE false END) THEN
        RAISE EXCEPTION '%', json_build_object(
            'error_code',    'LINE_INCOMPLETE',
            'error_message', 'Every vehicle needs a type of work, and an Amount above ₹0 from the bill lines.'
        )::text;
    END IF;

    IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_rows) l
               WHERE l->>'work_type' = 'Other'
                 AND nullif(btrim(l->>'work_type_other'), '') IS NULL) THEN
        RAISE EXCEPTION '%', json_build_object(
            'error_code',    'OTHER_WORK_INCOMPLETE',
            'error_message', 'A line of type Other needs a description of the work.'
        )::text;
    END IF;

    -- MAIN-223: a line whose job card the app raises needs a category for Other work,
    -- and the odometer, when given, is a whole number of km.
    SELECT l->>'vehicle_number' INTO v_vehicle
    FROM   jsonb_array_elements(v_rows) l
    LEFT   JOIN public.job_cards jc ON jc.id = nullif(l->>'job_card_id', '')::uuid
    WHERE  l->>'work_type' = 'Other'
      AND  (jc.id IS NULL OR (p_batch_id IS NOT NULL AND jc.source_batch_service_id = p_batch_id))
      AND  coalesce(l->>'issue_category', '') NOT IN ('Mechanical', 'Electrical', 'Body', 'Tyre', 'GPS', 'Emission')
    LIMIT  1;
    IF v_vehicle IS NOT NULL THEN
        RAISE EXCEPTION '%', json_build_object(
            'error_code',    'OTHER_CATEGORY_REQUIRED',
            'error_message', format('Pick a category for the Other work on %s.', v_vehicle)
        )::text;
    END IF;
    v_vehicle := NULL;

    IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_rows) l
               WHERE nullif(l->>'odometer', '') IS NOT NULL
                 AND (l->>'odometer') !~ '^[0-9]{1,8}$') THEN
        RAISE EXCEPTION '%', json_build_object(
            'error_code',    'ODOMETER_INVALID',
            'error_message', 'The odometer reading is a whole number of km.'
        )::text;
    END IF;

    IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_rows) l
               WHERE l->>'work_type' <> 'Other'
               GROUP BY l->>'vehicle_number', l->>'work_type'
               HAVING count(*) > 1) THEN
        RAISE EXCEPTION '%', json_build_object(
            'error_code',    'DUPLICATE_LINE',
            'error_message', 'A vehicle appears twice with the same type of work.'
        )::text;
    END IF;

    IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_rows) l
               WHERE nullif(l->>'job_card_id', '') IS NOT NULL
                 AND NOT EXISTS (
                     SELECT 1 FROM public.job_cards jc
                     WHERE  jc.id = (l->>'job_card_id')::uuid
                       AND  ((jc.vehicle_number = l->>'vehicle_number'
                              AND jc.type = 'Outsource'
                              AND jc.source_batch_service_id IS NULL)
                             -- MAIN-223: a card this invoice raised follows its line.
                             OR (p_batch_id IS NOT NULL AND jc.source_batch_service_id = p_batch_id))
                 )) THEN
        RAISE EXCEPTION '%', json_build_object(
            'error_code',    'JOB_CARD_MISMATCH',
            'error_message', 'A linked job card must be an outsourced job card of the same vehicle.'
        )::text;
    END IF;

    IF v_billed_to IS NULL OR v_billed_to NOT IN ('nvs_travels', 'nvs_travel_solutions') THEN
        RAISE EXCEPTION '%', json_build_object(
            'error_code',    'BILLED_TO_REQUIRED',
            'error_message', 'Choose the company this invoice is billed to.'
        )::text;
    END IF;

    -- Every vehicle must belong to the company billed. A saved line keeps its vehicle's
    -- company at the time, so only new lines and lines whose vehicle changed are checked,
    -- and every line when Billed to itself changes — otherwise a vehicle sold after the
    -- work would make the invoice uneditable. An Unknown vehicle is left to
    -- guard_unassigned_vehicle, which refuses it with finance's message.
    SELECT billed_to INTO v_was_billed FROM public.batch_services WHERE id = p_batch_id;

    SELECT l->>'vehicle_number', v.company INTO v_vehicle, v_owner
    FROM   jsonb_array_elements(v_rows) l
    JOIN   public.vehicles v ON v.registration_number = l->>'vehicle_number'
    LEFT JOIN public.batch_service_vehicles s
           ON s.batch_service_id = p_batch_id
          AND s.id::text = l->>'id'
    WHERE  v.company NOT IN ('unknown', v_billed_to)
      AND  (v_was_billed IS DISTINCT FROM v_billed_to
            OR s.id IS NULL
            OR s.vehicle_number IS DISTINCT FROM l->>'vehicle_number')
    LIMIT  1;

    IF v_vehicle IS NOT NULL THEN
        RAISE EXCEPTION '%', json_build_object(
            'error_code',    'COMPANY_MISMATCH',
            'error_message', format('%s belongs to %s, so it can''t go on an invoice billed to %s.',
                                    v_vehicle, public.stock_company_label(v_owner),
                                    public.stock_company_label(v_billed_to))
        )::text;
    END IF;

    v_approved := (p_invoice->>'approved_amount')::numeric;
    SELECT sum((l->>'rate')::numeric * (l->>'quantity')::integer) INTO v_lines_sum
    FROM   jsonb_array_elements(v_rows) l;

    IF v_lines_sum IS DISTINCT FROM v_approved THEN
        RAISE EXCEPTION '%', json_build_object(
            'error_code',    'LINES_MISMATCH',
            'error_message', format('Vehicle amounts add up to %s but the approved amount is %s.',
                                    v_lines_sum, v_approved)
        )::text;
    END IF;

    IF v_batch_id IS NULL THEN
        IF v_resubmit THEN
            RAISE EXCEPTION '%', json_build_object(
                'error_code',    'NOT_REJECTED',
                'error_message', 'Only a rejected invoice can be resubmitted.'
            )::text;
        END IF;

        IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_rows) l WHERE nullif(l->>'id', '') IS NOT NULL) THEN
            RAISE EXCEPTION '%', json_build_object(
                'error_code',    'LINE_NOT_FOUND',
                'error_message', 'A new multi-vehicle invoice cannot carry saved lines.'
            )::text;
        END IF;

        INSERT INTO public.batch_services (supplier_id, invoice_url, billed_to, activity_time)
        VALUES ((p_batch->>'supplier_id')::uuid, btrim(p_batch->>'invoice_url'), v_billed_to, v_time)
        RETURNING id INTO v_batch_id;

        -- Invoice Value = Approved; the GST breakdown is worked out from the lines
        -- (guard_invoice_gst_breakdown).
        INSERT INTO public.outsource_invoices
            (batch_service_id, date_of_activity, invoice_no, paid_by, invoice_value,
             approved_amount, advance_amount, maintenance_payment_status,
             invoice_lines, round_off, bill_amount, created_by)
        VALUES (
            v_batch_id,
            (p_invoice->>'date_of_activity')::date,
            btrim(p_invoice->>'invoice_no'),
            p_invoice->>'paid_by',
            v_approved,
            v_approved,
            (p_invoice->>'advance_amount')::numeric,
            p_invoice->>'maintenance_payment_status',
            v_bill, v_round, v_bill_amt,
            auth.uid()
        );
    ELSE
        -- Lock the invoice first so finance cannot accept it between the check and the
        -- edit.
        SELECT id, finance_payment_status INTO v_invoice_id, v_status
        FROM   public.outsource_invoices
        WHERE  batch_service_id = v_batch_id
        FOR UPDATE;

        IF NOT FOUND THEN
            RAISE EXCEPTION '%', json_build_object(
                'error_code',    'BATCH_NOT_FOUND',
                'error_message', 'Multi-vehicle invoice not found.'
            )::text;
        END IF;

        IF (SELECT status FROM public.batch_services WHERE id = v_batch_id) = 'Cancelled' THEN
            RAISE EXCEPTION '%', json_build_object(
                'error_code',    'BATCH_CANCELLED',
                'error_message', 'This multi-vehicle invoice is cancelled, so it can no longer be edited.'
            )::text;
        END IF;

        IF v_status IN ('Accepted', 'GST reconciled & closed', 'GST not applicable & closed') THEN
            RAISE EXCEPTION '%', json_build_object(
                'error_code',    'BATCH_LOCKED',
                'error_message', 'Finance has accepted this invoice, so it can no longer be edited.'
            )::text;
        END IF;

        IF v_status = 'Reject' AND NOT v_resubmit THEN
            RAISE EXCEPTION '%', json_build_object(
                'error_code',    'BATCH_REJECTED',
                'error_message', 'Finance has rejected this invoice. Resubmit it to change its details.'
            )::text;
        END IF;

        IF v_resubmit AND v_status IS DISTINCT FROM 'Reject' THEN
            RAISE EXCEPTION '%', json_build_object(
                'error_code',    'NOT_REJECTED',
                'error_message', 'Only a rejected invoice can be resubmitted.'
            )::text;
        END IF;

        IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_rows) l
                   WHERE nullif(l->>'id', '') IS NOT NULL
                     AND NOT EXISTS (
                         SELECT 1 FROM public.batch_service_vehicles v
                         WHERE  v.id = (l->>'id')::uuid AND v.batch_service_id = v_batch_id
                     )) THEN
            RAISE EXCEPTION '%', json_build_object(
                'error_code',    'LINE_NOT_FOUND',
                'error_message', 'A vehicle line no longer exists. Reload the page and try again.'
            )::text;
        END IF;

        IF v_resubmit THEN
            v_before := public.outsource_invoice_snapshot(v_invoice_id);
            PERFORM set_config('app.invoice_resubmission', 'on', true);
        END IF;

        UPDATE public.batch_services
        SET    supplier_id = (p_batch->>'supplier_id')::uuid,
               invoice_url = btrim(p_batch->>'invoice_url'),
               billed_to   = v_billed_to,
               activity_time = v_time
        WHERE  id = v_batch_id;

        UPDATE public.outsource_invoices
        SET    date_of_activity           = (p_invoice->>'date_of_activity')::date,
               invoice_no                 = btrim(p_invoice->>'invoice_no'),
               paid_by                    = p_invoice->>'paid_by',
               invoice_value              = v_approved,
               approved_amount            = v_approved,
               advance_amount             = (p_invoice->>'advance_amount')::numeric,
               maintenance_payment_status = p_invoice->>'maintenance_payment_status',
               invoice_lines              = v_bill,
               round_off                  = v_round,
               bill_amount                = v_bill_amt
        WHERE  id = v_invoice_id;

        DELETE FROM public.batch_service_vehicles
        WHERE  batch_service_id = v_batch_id
          AND  id NOT IN (
                   SELECT (l->>'id')::uuid FROM jsonb_array_elements(v_rows) l
                   WHERE  nullif(l->>'id', '') IS NOT NULL
               );

        -- The audit trigger logs only fields that changed, so an unchanged line writes
        -- no history.
        UPDATE public.batch_service_vehicles v
        SET    vehicle_number  = l->>'vehicle_number',
               site            = btrim(l->>'site'),
               work_type       = l->>'work_type',
               work_type_other = CASE WHEN l->>'work_type' = 'Other' THEN btrim(l->>'work_type_other') END,
               rate            = (l->>'rate')::numeric,
               quantity        = (l->>'quantity')::integer,
               amount          = (l->>'rate')::numeric * (l->>'quantity')::integer,
               odometer        = nullif(l->>'odometer', '')::integer,
               issue_category  = CASE WHEN l->>'work_type' = 'Other' THEN nullif(l->>'issue_category', '')::public.issue_category END,
               location_id     = nullif(l->>'location_id', '')::uuid,
               -- A card this invoice raised is kept here and re-pointed by raise_batch_work.
               job_card_id     = CASE WHEN EXISTS (SELECT 1 FROM public.job_cards jc
                                                   WHERE jc.id = nullif(l->>'job_card_id', '')::uuid
                                                     AND jc.source_batch_service_id = v_batch_id)
                                      THEN v.job_card_id
                                      ELSE nullif(l->>'job_card_id', '')::uuid END
        FROM   jsonb_array_elements(v_rows) l
        WHERE  v.batch_service_id = v_batch_id
          AND  nullif(l->>'id', '') IS NOT NULL
          AND  v.id = (l->>'id')::uuid;
    END IF;

    -- A new vehicle line keeps the key the form gave it, which its bill lines name.
    INSERT INTO public.batch_service_vehicles
        (id, batch_service_id, vehicle_number, site, work_type, work_type_other, rate, quantity, amount, job_card_id,
         odometer, issue_category, location_id)
    SELECT (l->>'key')::uuid,
           v_batch_id,
           l->>'vehicle_number',
           btrim(l->>'site'),
           l->>'work_type',
           CASE WHEN l->>'work_type' = 'Other' THEN btrim(l->>'work_type_other') END,
           (l->>'rate')::numeric,
           (l->>'quantity')::integer,
           (l->>'rate')::numeric * (l->>'quantity')::integer,
           CASE WHEN EXISTS (SELECT 1 FROM public.job_cards jc
                             WHERE jc.id = nullif(l->>'job_card_id', '')::uuid
                               AND jc.source_batch_service_id = v_batch_id)
                THEN NULL ELSE nullif(l->>'job_card_id', '')::uuid END,
           nullif(l->>'odometer', '')::integer,
           CASE WHEN l->>'work_type' = 'Other' THEN nullif(l->>'issue_category', '')::public.issue_category END,
           nullif(l->>'location_id', '')::uuid
    FROM   jsonb_array_elements(v_rows) l
    WHERE  nullif(l->>'id', '') IS NULL;

    -- MAIN-223: the tickets, job cards and issues for every line the exec left unlinked.
    PERFORM public.raise_batch_work(v_batch_id);

    IF v_resubmit THEN
        PERFORM public.complete_invoice_resubmission(v_invoice_id, v_before, p_invoice->>'resubmit_note');
        PERFORM set_config('app.invoice_resubmission', 'off', true);
    END IF;

    RETURN v_batch_id;
END;
$_$;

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
        RAISE EXCEPTION 'This multi-vehicle invoice is cancelled and can''t be resubmitted.';
    END IF;

    -- MAIN-226: a multi-vehicle invoice's date and time are changed on its own page, which
    -- moves the work items it raised with them.
    IF v_inv.batch_service_id IS NOT NULL
       AND nullif(p_resubmission->>'date_of_activity', '')::date IS DISTINCT FROM v_inv.date_of_activity THEN
        RAISE EXCEPTION 'Change the Date of Activity on MVI-% and resubmit from there.',
                        (SELECT batch_number FROM public.batch_services WHERE id = v_inv.batch_service_id);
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
           -- MAIN-234: Bill as printed travels with a job card invoice's lines.
           bill_amount                = CASE WHEN v_inv.job_card_id IS NOT NULL
                                             THEN CASE WHEN coalesce(p_resubmission->>'bill_amount', '') ~ '^[0-9]{1,10}(\.[0-9]{1,2})?$'
                                                       THEN (p_resubmission->>'bill_amount')::numeric END
                                             ELSE bill_amount END,
           gst_breakdown              = CASE WHEN v_inv.batch_service_id IS NOT NULL
                                             THEN nullif(p_resubmission->'gst_breakdown', 'null'::jsonb)
                                             ELSE gst_breakdown END
    WHERE  id = p_invoice_id;

    PERFORM public.complete_invoice_resubmission(p_invoice_id, v_before, p_resubmission->>'note');

    PERFORM set_config('app.invoice_resubmission', 'off', true);
END;
$_$;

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
        'bill_amount',                oi.bill_amount,
        'maintenance_payment_status', oi.maintenance_payment_status,
        'payby_date',                 oi.payby_date,
        'supplier_id',                coalesce(jc.supplier_id, bs.supplier_id, pi.supplier_id),
        'invoice_file',               coalesce(jc.invoice_url, bs.invoice_url, pi.invoice_file_url),
        -- A purchase's (MAIN-157) or multi-vehicle invoice's (MAIN-161) Billed to.
        'billed_to',                  coalesce(bs.billed_to, pi.billed_to),
        -- MAIN-226: a multi-vehicle invoice's Time of Activity.
        'activity_time',              to_char(bs.activity_time, 'HH24:MI'),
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

CREATE OR REPLACE FUNCTION public.log_outsource_invoice_change() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
    v_fields  text[] := array[
        'maintenance_payment_status', 'finance_payment_status', 'finance_remark', 'paid_by',
        'invoice_value', 'approved_amount', 'advance_amount', 'payby_date', 'submitted_on', 'gst_breakdown',
        'invoice_lines', 'round_off', 'tds_applicable', 'bill_amount'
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
        -- MAIN-234: the discount agreed with the vendor when Bill as printed is recorded.
        'discount',       coalesce(oi.bill_amount, oi.invoice_value, 0) - coalesce(oi.approved_amount, 0),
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

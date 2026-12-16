-- MAIN-235: multi-vehicle invoice — quick create job cards, and bill items split by quantity.
--
-- * Each vehicle line (batch_service_vehicles) is one vehicle, picked once, with its own
--   Category and Severity; Type of work is no longer asked (old rows keep theirs).
-- * Each bill line stores every named vehicle's quantity (`vehicle_qty`: {vehicle line key:
--   quantity}), which quantities were typed by hand (`qty_typed`: [keys]) and any vehicle
--   amount typed by hand (`vehicle_amount`: {key: amount before GST, as printed}). The
--   scrap Part (2c) reads `vehicle_qty` to put each vehicle's part on its job card.
-- * A line's total is split between its vehicles: typed amounts first, the rest in the
--   ratio of their quantities (batch_vehicle_shares, mirrored by vehicleShares in
--   src/utils/batchShares.js to the paisa).
-- * Saving raises one work item per vehicle, named after the bill items on it, with the
--   vehicle's Category and Severity. A rated vehicle's work keeps its site, Category,
--   Severity and bill items; quantities and amounts may still change (owner, 17 Dec 2026).
-- * A job card raised by hand can no longer be put on a line.

ALTER TABLE public.batch_service_vehicles
    ADD COLUMN severity public.issue_severity;

COMMENT ON COLUMN public.batch_service_vehicles.severity IS
    'MAIN-235: the Severity of the work item raised for this vehicle. NULL on lines from before (raised as Minor).';
COMMENT ON COLUMN public.batch_service_vehicles.issue_category IS
    'MAIN-223: the category for Other work; MAIN-235: the Category of the work item raised for this vehicle.';

-- ── Units and names of a bill line, for messages ────────────────────────────────────
CREATE OR REPLACE FUNCTION public.batch_bill_line_unit(p_line jsonb)
RETURNS text
LANGUAGE sql STABLE
SET search_path TO 'public'
AS $$
    SELECT CASE p_line->>'type'
               WHEN 'labour' THEN 'hrs'
               WHEN 'other'  THEN 'nos'
               ELSE coalesce((SELECT nullif(btrim(p.unit), '') FROM public.parts p
                              WHERE p.id::text = p_line->>'part_id'), 'pcs')
           END;
$$;

CREATE OR REPLACE FUNCTION public.batch_bill_line_name(p_line jsonb)
RETURNS text
LANGUAGE sql STABLE
SET search_path TO 'public'
AS $$
    SELECT coalesce((SELECT public.part_label(p.id, p.name) FROM public.parts p
                     WHERE p_line->>'type' = 'part' AND p.id::text = p_line->>'part_id'),
                    btrim(p_line->>'description'));
$$;

-- Whether a bill line's quantity is counted in whole numbers: Other (nos) and parts whose
-- unit is counted whole; Labour (hours) and measured units are not.
CREATE OR REPLACE FUNCTION public.batch_bill_line_whole(p_line jsonb)
RETURNS boolean
LANGUAGE sql STABLE
SET search_path TO 'public'
AS $$
    SELECT CASE p_line->>'type'
               WHEN 'labour' THEN false
               WHEN 'other'  THEN true
               ELSE public.unit_counted_whole(public.batch_bill_line_unit(p_line))
           END;
$$;

-- The vehicle line keys a bill line names.
CREATE OR REPLACE FUNCTION public.batch_bill_line_keys(p_line jsonb, p_keys text[])
RETURNS text[]
LANGUAGE sql IMMUTABLE
AS $$
    SELECT CASE WHEN coalesce(p_line->>'all_vehicles', 'false') = 'true' THEN p_keys
                WHEN jsonb_typeof(p_line->'vehicles') = 'array'
                    THEN ARRAY(SELECT jsonb_array_elements_text(p_line->'vehicles'))
                ELSE '{}'::text[] END;
$$;

-- ── A multi-vehicle invoice's bill lines against its vehicles ───────────────────────
CREATE OR REPLACE FUNCTION public.batch_bill_lines_problem(p_bill jsonb, p_rows jsonb)
RETURNS text
LANGUAGE plpgsql STABLE
SET search_path TO 'public'
AS $_$
DECLARE
    v_keys    text[];
    v_line    jsonb;
    v_n       integer := 0;
    v_named   text[];
    v_seen    text[] := '{}';
    v_reg     text;
    v_key     text;
    v_name    text;
    v_unit    text;
    v_whole   boolean;
    v_qty     numeric;
    v_q       text;
    v_sum     numeric;
    v_amt     text;
    v_typed   numeric;
    v_ntyped  integer;
    v_printed numeric;
    v_uuid    constant text := '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
    v_qty_fmt constant text := '^[0-9]{1,7}(\.[0-9]{1,3})?$';
    v_money   constant text := '^[0-9]{1,10}(\.[0-9]{1,2})?$';
BEGIN
    SELECT array_agg(coalesce(nullif(r->>'id', ''), r->>'key') ORDER BY o) INTO v_keys
    FROM   jsonb_array_elements(p_rows) WITH ORDINALITY AS t(r, o);
    IF EXISTS (SELECT 1 FROM unnest(v_keys) k WHERE coalesce(k, '') !~ v_uuid) THEN
        RETURN 'A vehicle line has no key. Reload the page and try again.';
    END IF;

    IF p_bill IS NULL OR jsonb_typeof(p_bill) <> 'array' OR jsonb_array_length(p_bill) = 0 THEN
        RETURN 'Add the bill items.';
    END IF;

    FOR v_line IN SELECT * FROM jsonb_array_elements(p_bill) LOOP
        v_n     := v_n + 1;
        v_named := public.batch_bill_line_keys(v_line, v_keys);
        v_name  := public.batch_bill_line_name(v_line);

        IF coalesce(cardinality(v_named), 0) = 0 THEN
            RETURN format('No vehicle is on %s yet. Add one in Quick create job cards, or remove it.', v_name);
        END IF;
        IF EXISTS (SELECT 1 FROM unnest(v_named) x WHERE x <> ALL (v_keys)) THEN
            RETURN format('%s names a vehicle that was removed. Reload the page and try again.', v_name);
        END IF;
        IF (SELECT count(*) <> count(DISTINCT x) FROM unnest(v_named) x) THEN
            RETURN format('%s names a vehicle twice.', v_name);
        END IF;
        IF (v_line->>'issue_id') IS NOT NULL THEN
            RETURN format('%s: a multi-vehicle invoice line has no work item.', v_name);
        END IF;
        v_seen := v_seen || v_named;

        -- Each vehicle's quantity: present, above 0, in the line's unit, adding up to its Qty.
        v_unit  := public.batch_bill_line_unit(v_line);
        v_whole := public.batch_bill_line_whole(v_line);
        IF jsonb_typeof(v_line->'vehicle_qty') IS DISTINCT FROM 'object' THEN
            RETURN format('Enter each vehicle''s quantity of %s.', v_name);
        END IF;
        v_sum := 0;
        FOREACH v_key IN ARRAY v_named LOOP
            SELECT r->>'vehicle_number' INTO v_reg FROM jsonb_array_elements(p_rows) r
            WHERE  coalesce(nullif(r->>'id', ''), r->>'key') = v_key;
            v_q := v_line->'vehicle_qty'->>v_key;
            IF coalesce(v_q, '') !~ v_qty_fmt OR v_q::numeric <= 0 THEN
                RETURN format('Enter %s''s quantity of %s, or take it out of that bill item.', v_reg, v_name);
            END IF;
            IF v_whole AND mod(v_q::numeric, 1) <> 0 THEN
                RETURN format('%s is counted in %s, so %s''s quantity must be a whole number.', v_name, v_unit, v_reg);
            END IF;
            IF v_line->>'type' = 'labour' AND mod(v_q::numeric * 100, 1) <> 0 THEN
                RETURN format('%s''s hours of %s can have at most 2 decimals.', v_reg, v_name);
            END IF;
            v_sum := v_sum + v_q::numeric;
        END LOOP;
        IF EXISTS (SELECT 1 FROM jsonb_object_keys(v_line->'vehicle_qty') k WHERE k <> ALL (v_named)) THEN
            RETURN format('%s has a quantity for a vehicle that is not on it. Reload the page and try again.', v_name);
        END IF;
        v_qty := (v_line->>'quantity')::numeric;   -- invoice_lines_problem checked its format
        IF v_sum <> v_qty THEN
            RETURN format('The vehicles'' quantities of %s add up to %s %s, not %s %s.',
                          v_name, trim_scale(v_sum), v_unit, trim_scale(v_qty), v_unit);
        END IF;

        -- Vehicle amounts typed by hand (before GST, as printed).
        IF v_line ? 'vehicle_amount' AND jsonb_typeof(v_line->'vehicle_amount') <> 'null' THEN
            IF jsonb_typeof(v_line->'vehicle_amount') <> 'object' THEN
                RETURN format('%s: a typed vehicle amount is not an amount.', v_name);
            END IF;
            v_typed  := 0;
            v_ntyped := 0;
            FOR v_key, v_amt IN SELECT key, value FROM jsonb_each_text(v_line->'vehicle_amount') LOOP
                IF NOT v_key = ANY (v_named) THEN
                    RETURN format('%s has an amount for a vehicle that is not on it. Reload the page and try again.', v_name);
                END IF;
                IF coalesce(v_amt, '') !~ v_money THEN
                    RETURN format('%s: a typed vehicle amount is not an amount.', v_name);
                END IF;
                v_typed  := v_typed + v_amt::numeric;
                v_ntyped := v_ntyped + 1;
            END LOOP;
            v_printed := (v_line->>'before_gst')::numeric + coalesce((v_line->>'agreed')::numeric, 0);
            IF v_typed > v_printed THEN
                RETURN format('Typed vehicle amounts for %s are more than the line amount (%s).',
                              v_name, public.ledger_rupees(v_printed));
            END IF;
            IF v_ntyped = cardinality(v_named) AND v_typed <> v_printed THEN
                RETURN format('The vehicles'' amounts for %s add up to %s, not the line''s %s.',
                              v_name, public.ledger_rupees(v_typed), public.ledger_rupees(v_printed));
            END IF;
        END IF;
    END LOOP;

    SELECT r->>'vehicle_number' INTO v_reg
    FROM   jsonb_array_elements(p_rows) r
    WHERE  coalesce(nullif(r->>'id', ''), r->>'key') <> ALL (v_seen)
    LIMIT  1;
    IF v_reg IS NOT NULL THEN
        RETURN format('%s is on no bill item. Add it to one, or remove it.', v_reg);
    END IF;

    RETURN NULL;
END;
$_$;

COMMENT ON FUNCTION public.batch_bill_lines_problem(jsonb, jsonb) IS
    'MAIN-234, MAIN-235: why a multi-vehicle invoice''s bill lines don''t fit its vehicles (no vehicle, a removed vehicle, a missing, fractional or mis-adding quantity, typed amounts over the line, a vehicle on no line), or NULL. Mirrored by batchLinesProblem in src/utils/batchShares.js.';

-- ── Each vehicle's Amount ───────────────────────────────────────────────────────────
-- p_keys are the vehicle line keys in registration order. For each line, a vehicle whose
-- amount was typed takes typed ÷ (line before GST as printed) of the line's total; the
-- others share the rest in the ratio of their quantities. Shares are added in units of
-- 1/10,000 paisa (floored), the Round off evenly between all vehicles, each vehicle's sum
-- is rounded to the paisa once (half up), and the paise left over go one each to the
-- vehicles in order (taken off, when over). Integer arithmetic, mirrored in the browser.
CREATE OR REPLACE FUNCTION public.batch_vehicle_shares(p_bill jsonb, p_round_off numeric, p_keys text[])
RETURNS jsonb
LANGUAGE plpgsql STABLE
SET search_path TO 'public'
AS $$
DECLARE
    v_micro   constant numeric := 10000;
    v_acc     jsonb := '{}'::jsonb;
    v_total   numeric := 0;
    v_line    jsonb;
    v_named   text[];
    v_key     text;
    v_paise   numeric;
    v_printed numeric;
    v_typed   numeric;
    v_rest    numeric;
    v_qsum    numeric;
    v_share   numeric;
    v_round   numeric := round(coalesce(p_round_off, 0) * 100);
    v_amounts numeric[] := '{}';
    v_sum     numeric := 0;
    v_diff    numeric;
    v_out     jsonb := '{}'::jsonb;
    i         integer;
BEGIN
    FOREACH v_key IN ARRAY p_keys LOOP
        v_acc := v_acc || jsonb_build_object(v_key, 0);
    END LOOP;

    FOR v_line IN SELECT * FROM jsonb_array_elements(p_bill) LOOP
        v_named := ARRAY(SELECT k FROM unnest(public.batch_bill_line_keys(v_line, p_keys)) k
                         WHERE k = ANY (p_keys));
        CONTINUE WHEN cardinality(v_named) = 0;
        v_paise   := round((v_line->>'total')::numeric * 100);
        v_total   := v_total + v_paise;
        v_printed := round(((v_line->>'before_gst')::numeric + coalesce((v_line->>'agreed')::numeric, 0)) * 100);

        -- Typed amounts, in paise of the printed amount.
        v_typed := 0;
        FOREACH v_key IN ARRAY v_named LOOP
            IF (v_line->'vehicle_amount'->>v_key) IS NOT NULL THEN
                v_typed := v_typed + round((v_line->'vehicle_amount'->>v_key)::numeric * 100);
            END IF;
        END LOOP;
        v_rest := v_printed - v_typed;
        SELECT coalesce(sum(round((v_line->'vehicle_qty'->>k)::numeric * 1000)), 0) INTO v_qsum
        FROM   unnest(v_named) k
        WHERE  (v_line->'vehicle_amount'->>k) IS NULL;

        FOREACH v_key IN ARRAY v_named LOOP
            IF v_printed <= 0 THEN
                v_share := floor(v_paise * v_micro / cardinality(v_named));
            ELSIF (v_line->'vehicle_amount'->>v_key) IS NOT NULL THEN
                v_share := floor(v_paise * v_micro * round((v_line->'vehicle_amount'->>v_key)::numeric * 100) / v_printed);
            ELSIF v_qsum > 0 THEN
                v_share := floor(v_paise * v_micro * v_rest * round((v_line->'vehicle_qty'->>v_key)::numeric * 1000)
                                 / (v_printed * v_qsum));
            ELSE
                v_share := 0;
            END IF;
            v_acc := jsonb_set(v_acc, ARRAY[v_key], to_jsonb((v_acc->>v_key)::numeric + v_share));
        END LOOP;
    END LOOP;

    IF cardinality(p_keys) > 0 THEN
        v_total := v_total + v_round;
        FOREACH v_key IN ARRAY p_keys LOOP
            v_acc := jsonb_set(v_acc, ARRAY[v_key],
                               to_jsonb((v_acc->>v_key)::numeric + floor(v_round * v_micro / cardinality(p_keys))));
        END LOOP;
    END IF;

    FOR i IN 1 .. coalesce(cardinality(p_keys), 0) LOOP
        v_amounts := v_amounts || floor(((v_acc->>p_keys[i])::numeric + v_micro / 2) / v_micro);
        v_sum := v_sum + v_amounts[i];
    END LOOP;
    v_diff := v_total - v_sum;

    FOR i IN 1 .. coalesce(cardinality(p_keys), 0) LOOP
        v_out := v_out || jsonb_build_object(p_keys[i],
                   ((v_amounts[i] + CASE WHEN v_diff > 0 AND i <= v_diff THEN 1
                                         WHEN v_diff < 0 AND i <= -v_diff THEN -1
                                         ELSE 0 END) / 100.0)::numeric(14,2));
    END LOOP;
    RETURN v_out;
END;
$$;

COMMENT ON FUNCTION public.batch_vehicle_shares(jsonb, numeric, text[]) IS
    'MAIN-234, MAIN-235: { vehicle line key: Amount } — typed amounts first, the rest by quantity, Round off evenly; p_keys in registration order. Mirrored by vehicleShares in src/utils/batchShares.js (tested to the paisa).';

-- ── The work item raised for a vehicle ──────────────────────────────────────────────
-- Text: the bill items on the vehicle, in bill order, then "(MVI-n)". A line from before
-- MAIN-235 (with a type of work) keeps the old text.
CREATE OR REPLACE FUNCTION public.batch_row_issue_text(p_row public.batch_service_vehicles, p_bill jsonb, p_number integer)
RETURNS text
LANGUAGE sql STABLE
SET search_path TO 'public'
AS $$
    SELECT CASE
        WHEN p_row.work_type IS NOT NULL
            THEN public.batch_line_issue_text(p_row.work_type, p_row.work_type_other, p_number)
        ELSE coalesce((
            SELECT string_agg(btrim(l->>'description'), ', ' ORDER BY o)
            FROM   jsonb_array_elements(coalesce(p_bill, '[]'::jsonb)) WITH ORDINALITY AS t(l, o)
            WHERE  coalesce(l->>'all_vehicles', 'false') = 'true'
               OR  (jsonb_typeof(l->'vehicles') = 'array' AND l->'vehicles' ? p_row.id::text)
        ), 'Work') || ' (MVI-' || p_number || ')'
    END;
$$;

CREATE OR REPLACE FUNCTION public.batch_row_category(p_row public.batch_service_vehicles)
RETURNS public.issue_category
LANGUAGE sql IMMUTABLE
AS $$
    SELECT CASE WHEN p_row.work_type IS NOT NULL
                THEN public.batch_line_category(p_row.work_type, p_row.issue_category)
                ELSE p_row.issue_category END;
$$;

-- ── Raising the tickets, job cards and work items ───────────────────────────────────
CREATE OR REPLACE FUNCTION public.raise_batch_work(p_batch_id uuid) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
    v_number   integer;
    v_date     date;
    -- MAIN-226: when the work was done — the Date and Time of Activity, Indian time.
    v_done_at  timestamptz;
    v_supplier uuid;
    v_remarks  text;
    v_bill     jsonb;
    v_me       users%ROWTYPE;
    v_rated    uuid[];
    v_drop     uuid[] := '{}';
    r          record;
    l          record;
    v_ticket   uuid;
    v_card     uuid;
    v_location uuid;
BEGIN
    SELECT bs.batch_number, bs.supplier_id, oi.date_of_activity, oi.invoice_lines,
           format('Raised from multi-vehicle invoice MVI-%s · SUP-%s · %s',
                  bs.batch_number, s.supplier_number, s.entity_name)
    INTO   v_number, v_supplier, v_date, v_bill, v_remarks
    FROM   batch_services bs
    LEFT   JOIN outsource_invoices oi ON oi.batch_service_id = bs.id
    LEFT   JOIN suppliers s ON s.id = bs.supplier_id
    WHERE  bs.id = p_batch_id;

    v_done_at := coalesce(public.batch_activity_at(p_batch_id),
                          v_date::timestamp AT TIME ZONE 'Asia/Kolkata');

    SELECT * INTO v_me FROM users WHERE id = auth.uid();

    -- The lock guards let this function through.
    PERFORM set_config('app.batch_raising', 'on', true);

    -- (a) Each raised work item still matches its vehicle, or goes. A rated one keeps its
    --     vehicle, site, Category, Severity and bill items (MAIN-235).
    v_rated := ARRAY(
        SELECT i.id
        FROM   issues i
        JOIN   tickets t ON t.id = i.ticket_id
        LEFT   JOIN batch_service_vehicles bsv ON bsv.id = i.source_batch_line_id
        LEFT   JOIN job_cards lj ON lj.id = bsv.job_card_id
        WHERE  t.source_batch_service_id = p_batch_id
          AND  i.rating IS NOT NULL
          AND  (bsv.id IS NULL
                OR (bsv.job_card_id IS NOT NULL AND lj.source_batch_service_id IS DISTINCT FROM p_batch_id)
                OR bsv.vehicle_number <> t.vehicle_number
                OR bsv.site <> t.site
                OR i.description <> batch_row_issue_text(bsv, v_bill, v_number)
                OR i.category IS DISTINCT FROM batch_row_category(bsv)
                OR i.severity IS DISTINCT FROM coalesce(bsv.severity, 'Minor')));
    IF cardinality(v_rated) > 0 THEN
        RAISE EXCEPTION '%', json_build_object(
            'error_code',    'BATCH_LINE_RATED',
            'error_message', batch_rated_message(v_rated, 'change this vehicle''s work')
        )::text;
    END IF;

    FOR r IN
        SELECT i.id, i.description, i.category, i.severity, i.completed_at, bsv.id AS line_id,
               (bsv.id IS NULL
                OR (bsv.job_card_id IS NOT NULL AND lj.source_batch_service_id IS DISTINCT FROM p_batch_id)
                OR bsv.vehicle_number <> t.vehicle_number
                OR bsv.site <> t.site) AS gone,
               batch_row_issue_text(bsv, v_bill, v_number) AS want_text,
               batch_row_category(bsv)                     AS want_cat,
               coalesce(bsv.severity, 'Minor')             AS want_sev
        FROM   issues i
        JOIN   tickets t ON t.id = i.ticket_id
        LEFT   JOIN batch_service_vehicles bsv ON bsv.id = i.source_batch_line_id
        LEFT   JOIN job_cards lj ON lj.id = bsv.job_card_id
        WHERE  t.source_batch_service_id = p_batch_id
    LOOP
        IF r.gone THEN
            v_drop := v_drop || r.id;          -- deleted after the new issues are in place
        ELSIF r.description <> r.want_text OR r.category IS DISTINCT FROM r.want_cat
              OR r.severity IS DISTINCT FROM r.want_sev
              OR r.completed_at IS DISTINCT FROM v_done_at THEN
            UPDATE issues
            -- A rated work item follows the time too; its rating stays (MAIN-226).
            SET    description = r.want_text, category = r.want_cat, severity = r.want_sev,
                   completed_at = v_done_at
            WHERE  id = r.id;
        END IF;
    END LOOP;

    -- (b) Every raised line without an issue gets one, on its vehicle's open raised ticket.
    FOR l IN
        SELECT bsv.*
        FROM   batch_service_vehicles bsv
        LEFT   JOIN job_cards lj ON lj.id = bsv.job_card_id
        WHERE  bsv.batch_service_id = p_batch_id
          AND  (bsv.job_card_id IS NULL OR lj.source_batch_service_id = p_batch_id)
          AND  NOT EXISTS (SELECT 1 FROM issues i
                           WHERE i.source_batch_line_id = bsv.id AND NOT (i.id = ANY (v_drop)))
        ORDER  BY bsv.vehicle_number, bsv.created_at, bsv.id
    LOOP
        v_ticket := NULL;
        v_card   := NULL;
        SELECT t.id, i.job_card_id INTO v_ticket, v_card
        FROM   tickets t
        JOIN   issues i ON i.ticket_id = t.id
        WHERE  t.source_batch_service_id = p_batch_id
          AND  t.vehicle_number = l.vehicle_number
          AND  t.site = l.site
          AND  t.status <> 'Closed'
        ORDER  BY t.created_at
        LIMIT  1;

        IF v_ticket IS NULL THEN
            SELECT sw.location_id INTO v_location
            FROM   sites s JOIN site_workshops sw ON sw.site_id = s.id
            WHERE  s.name = l.site;
            v_location := coalesce(v_location, l.location_id);
            IF v_location IS NULL THEN
                RAISE EXCEPTION '%', json_build_object(
                    'error_code',    'WORKSHOP_REQUIRED',
                    'error_message', format('Choose a workshop for %s — it has no workshop in Workshop Hub Mapping.', l.site)
                )::text;
            END IF;

            INSERT INTO tickets (site, vehicle_number, supervisor_name, supervisor_id, supervisor_contact,
                                 created_by_user_id, initial_remarks, source_batch_service_id, source_batch_number)
            VALUES (l.site, l.vehicle_number, v_me.name, coalesce(v_me.employee_id, ''), v_me.contact,
                    v_me.id, v_remarks, p_batch_id, v_number)
            RETURNING id INTO v_ticket;

            INSERT INTO job_cards (type, vehicle_number, site, status, completed_at, supplier_id,
                                   odometer, location_id, source_batch_service_id, source_batch_number)
            VALUES ('Outsource', l.vehicle_number, l.site, 'Completed', now() AT TIME ZONE 'UTC', v_supplier,
                    l.odometer, v_location, p_batch_id, v_number)
            RETURNING id INTO v_card;
        END IF;

        INSERT INTO issues (ticket_id, job_card_id, description, category, severity, status,
                            completed_at, source_batch_line_id)
        VALUES (v_ticket, v_card,
                batch_row_issue_text(l, v_bill, v_number),
                batch_row_category(l),
                coalesce(l.severity, 'Minor'), 'Done', v_done_at, l.id);
    END LOOP;

    -- (c) Issues whose line went, or moved to another vehicle or site.
    DELETE FROM issues WHERE id = ANY (v_drop);

    -- (d) Each raised line points at its issue's job card (written only when it differs,
    --     so an unchanged save leaves no history).
    UPDATE batch_service_vehicles bsv
    SET    job_card_id = i.job_card_id
    FROM   issues i
    WHERE  i.source_batch_line_id = bsv.id
      AND  bsv.batch_service_id = p_batch_id
      AND  bsv.job_card_id IS DISTINCT FROM i.job_card_id;

    -- (e) Raised job cards follow the invoice's vendor and their lines' odometer.
    UPDATE job_cards jc
    SET    supplier_id = v_supplier,
           odometer    = (SELECT max(bsv.odometer) FROM batch_service_vehicles bsv WHERE bsv.job_card_id = jc.id)
    WHERE  jc.source_batch_service_id = p_batch_id
      AND  (jc.supplier_id IS DISTINCT FROM v_supplier
            OR jc.odometer IS DISTINCT FROM (SELECT max(bsv.odometer) FROM batch_service_vehicles bsv WHERE bsv.job_card_id = jc.id));

    UPDATE tickets
    SET    initial_remarks = v_remarks
    WHERE  source_batch_service_id = p_batch_id
      AND  initial_remarks IS DISTINCT FROM v_remarks;

    -- (f) Raised job cards and tickets left with no work are deleted.
    DELETE FROM job_cards jc
    WHERE  jc.source_batch_service_id = p_batch_id
      AND  NOT EXISTS (SELECT 1 FROM issues i WHERE i.job_card_id = jc.id)
      AND  NOT EXISTS (SELECT 1 FROM batch_service_vehicles bsv WHERE bsv.job_card_id = jc.id);
    DELETE FROM tickets t
    WHERE  t.source_batch_service_id = p_batch_id
      AND  NOT EXISTS (SELECT 1 FROM issues i WHERE i.ticket_id = t.id);

    -- (g) A raised ticket is Resolved, or Closed once every issue on it is rated.
    UPDATE tickets t
    SET    status = s.want::ticket_status_new
    FROM  (SELECT i.ticket_id,
                  CASE WHEN bool_and(i.rating IS NOT NULL) THEN 'Closed' ELSE 'Resolved' END AS want
           FROM   issues i JOIN tickets tt ON tt.id = i.ticket_id
           WHERE  tt.source_batch_service_id = p_batch_id
           GROUP  BY i.ticket_id) s
    WHERE  t.id = s.ticket_id
      AND  t.status::text <> s.want;

    PERFORM set_config('app.batch_raising', 'off', true);
END;
$$;

-- ── Saving the invoice ──────────────────────────────────────────────────────────────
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
    -- MAIN-235: leftover paise go to the vehicles in registration order.
    SELECT array_agg(coalesce(nullif(r->>'id', ''), r->>'key')
                     ORDER BY r->>'vehicle_number', coalesce(nullif(r->>'id', ''), r->>'key')) INTO v_keys
    FROM   jsonb_array_elements(p_lines) r;
    v_shares := public.batch_vehicle_shares(v_bill, v_round, v_keys);
    -- MAIN-235: a vehicle line has no type of work; its Category and Severity are its own.
    SELECT jsonb_agg(r || jsonb_build_object(
                         'rate',            v_shares->>coalesce(nullif(r->>'id', ''), r->>'key'),
                         'quantity',        '1',
                         'work_type',       NULL,
                         'work_type_other', NULL)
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

    -- MAIN-235: each vehicle once per invoice.
    SELECT l->>'vehicle_number' INTO v_vehicle
    FROM   jsonb_array_elements(v_rows) l
    GROUP  BY l->>'vehicle_number'
    HAVING count(*) > 1
    LIMIT  1;
    IF v_vehicle IS NOT NULL THEN
        RAISE EXCEPTION '%', json_build_object(
            'error_code',    'DUPLICATE_VEHICLE',
            'error_message', format('%s is on this invoice twice.', v_vehicle)
        )::text;
    END IF;

    -- MAIN-235: every vehicle's work item needs a Category and a Severity.
    SELECT l->>'vehicle_number' INTO v_vehicle
    FROM   jsonb_array_elements(v_rows) l
    WHERE  coalesce(l->>'issue_category', '') NOT IN ('Mechanical', 'Electrical', 'Body', 'Tyre', 'GPS', 'Emission')
    LIMIT  1;
    IF v_vehicle IS NOT NULL THEN
        RAISE EXCEPTION '%', json_build_object(
            'error_code',    'CATEGORY_REQUIRED',
            'error_message', format('Pick the Category for %s.', v_vehicle)
        )::text;
    END IF;

    SELECT l->>'vehicle_number' INTO v_vehicle
    FROM   jsonb_array_elements(v_rows) l
    WHERE  coalesce(l->>'severity', '') NOT IN ('Minor', 'Major')
    LIMIT  1;
    IF v_vehicle IS NOT NULL THEN
        RAISE EXCEPTION '%', json_build_object(
            'error_code',    'SEVERITY_REQUIRED',
            'error_message', format('Pick a severity for %s.', v_vehicle)
        )::text;
    END IF;
    v_vehicle := NULL;

    IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_rows) l
               -- CASE, because OR does not promise to test the format before the cast.
               WHERE NOT CASE WHEN coalesce(l->>'rate', '') ~ '^[0-9]{1,10}(\.[0-9]{1,2})?$'
                              THEN (l->>'rate')::numeric > 0 ELSE false END) THEN
        RAISE EXCEPTION '%', json_build_object(
            'error_code',    'LINE_INCOMPLETE',
            'error_message', 'Every vehicle needs an Amount above ₹0 from the bill items.'
        )::text;
    END IF;

    IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_rows) l
               WHERE nullif(l->>'odometer', '') IS NOT NULL
                 AND (l->>'odometer') !~ '^[0-9]{1,8}$') THEN
        RAISE EXCEPTION '%', json_build_object(
            'error_code',    'ODOMETER_INVALID',
            'error_message', 'The odometer reading is a whole number of km.'
        )::text;
    END IF;

    -- MAIN-235: a line carries only the job card this invoice raised for it; a job card
    -- raised by hand can no longer be linked.
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_rows) l
               WHERE nullif(l->>'job_card_id', '') IS NOT NULL
                 AND NOT EXISTS (
                     SELECT 1 FROM public.job_cards jc
                     WHERE  jc.id = (l->>'job_card_id')::uuid
                       AND  p_batch_id IS NOT NULL
                       AND  jc.source_batch_service_id = p_batch_id
                 )) THEN
        RAISE EXCEPTION '%', json_build_object(
            'error_code',    'JOB_CARD_MISMATCH',
            'error_message', 'A job card raised by hand can''t be put on a multi-vehicle invoice. Each vehicle gets its own job card when the invoice is saved.'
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
               work_type       = NULL,
               work_type_other = NULL,
               rate            = (l->>'rate')::numeric,
               quantity        = (l->>'quantity')::integer,
               amount          = (l->>'rate')::numeric * (l->>'quantity')::integer,
               odometer        = nullif(l->>'odometer', '')::integer,
               issue_category  = (l->>'issue_category')::public.issue_category,
               severity        = (l->>'severity')::public.issue_severity,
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
        (id, batch_service_id, vehicle_number, site, rate, quantity, amount, job_card_id,
         odometer, issue_category, severity, location_id)
    SELECT (l->>'key')::uuid,
           v_batch_id,
           l->>'vehicle_number',
           btrim(l->>'site'),
           (l->>'rate')::numeric,
           (l->>'quantity')::integer,
           (l->>'rate')::numeric * (l->>'quantity')::integer,
           CASE WHEN EXISTS (SELECT 1 FROM public.job_cards jc
                             WHERE jc.id = nullif(l->>'job_card_id', '')::uuid
                               AND jc.source_batch_service_id = v_batch_id)
                THEN NULL ELSE nullif(l->>'job_card_id', '')::uuid END,
           nullif(l->>'odometer', '')::integer,
           (l->>'issue_category')::public.issue_category,
           (l->>'severity')::public.issue_severity,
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

-- ── History: a vehicle's Category and Severity (MAIN-235) ───────────────────────────
CREATE OR REPLACE FUNCTION public.log_batch_service_change() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
    v_fields  text[];
    v_new     jsonb;
    v_old     jsonb;
    v_changed text[];
    v_logged  text[];
    v_batch   uuid;
BEGIN
    IF TG_TABLE_NAME = 'batch_services' THEN
        IF current_setting('app.invoice_resubmission', true) = 'on' THEN
            RETURN NEW;
        END IF;
        v_fields := array['supplier_id', 'invoice_url', 'billed_to', 'status', 'cancel_reason', 'activity_time'];
        v_batch  := coalesce(NEW.id, OLD.id);
    ELSE
        v_fields := array['vehicle_number', 'site', 'work_type', 'work_type_other',
                          'rate', 'quantity', 'amount', 'job_card_id',
                          'odometer', 'issue_category', 'severity', 'location_id'];
        v_batch  := coalesce(NEW.batch_service_id, OLD.batch_service_id);
    END IF;

    IF TG_OP = 'INSERT' THEN
        v_new := to_jsonb(NEW);
        INSERT INTO public.audit_logs (table_name, record_id, action, new_data, performed_by)
        VALUES (TG_TABLE_NAME, v_batch, 'INSERT',
                (SELECT jsonb_object_agg(f, v_new->f) FROM unnest(v_fields) f),
                auth.uid());
        RETURN NEW;
    END IF;

    IF TG_OP = 'DELETE' THEN
        v_old := to_jsonb(OLD);
        INSERT INTO public.audit_logs (table_name, record_id, action, old_data, performed_by)
        VALUES (TG_TABLE_NAME, v_batch, 'DELETE',
                (SELECT jsonb_object_agg(f, v_old->f) FROM unnest(v_fields) f),
                auth.uid());
        RETURN OLD;
    END IF;

    v_new := to_jsonb(NEW);
    v_old := to_jsonb(OLD);
    SELECT array_agg(f) INTO v_changed
    FROM   unnest(v_fields) f
    WHERE  v_new->f IS DISTINCT FROM v_old->f;

    IF v_changed IS NULL THEN
        RETURN NEW;
    END IF;

    v_logged := v_changed;
    IF TG_TABLE_NAME = 'batch_service_vehicles' THEN
        SELECT v_logged || array_agg(f) INTO v_logged
        FROM   unnest(array['vehicle_number']) f
        WHERE  NOT f = any (v_changed);
    END IF;

    INSERT INTO public.audit_logs (table_name, record_id, action, old_data, new_data, changed_fields, performed_by)
    VALUES (TG_TABLE_NAME, v_batch, 'UPDATE',
            (SELECT jsonb_object_agg(f, v_old->f) FROM unnest(v_logged) f),
            (SELECT jsonb_object_agg(f, v_new->f) FROM unnest(v_logged) f),
            v_changed,
            auth.uid());
    RETURN NEW;
END;
$$;

-- ── A resubmission counts a vehicle's Category and Severity as a change (MAIN-235) ──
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
                           'rate', v.rate, 'quantity', v.quantity, 'job_card_id', v.job_card_id,
                           'issue_category', v.issue_category, 'severity', v.severity, 'odometer', v.odometer)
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

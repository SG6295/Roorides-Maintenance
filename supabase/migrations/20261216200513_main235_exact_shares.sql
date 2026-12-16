-- MAIN-235 follow-up: each vehicle's share of a line is worked out with exact integer
-- division (div) rather than floor() of a numeric quotient, which Postgres rounds to a
-- limited number of decimals; and the vehicles' order for leftover paise is plain
-- character order (COLLATE "C"), as the browser's mirror (vehicleShares,
-- registrationOrder in src/utils/batchShares.js) sorts them.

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
                v_share := div(v_paise * v_micro, cardinality(v_named));
            ELSIF (v_line->'vehicle_amount'->>v_key) IS NOT NULL THEN
                v_share := div(v_paise * v_micro * round((v_line->'vehicle_amount'->>v_key)::numeric * 100), v_printed);
            ELSIF v_qsum > 0 THEN
                v_share := div(v_paise * v_micro * v_rest * round((v_line->'vehicle_qty'->>v_key)::numeric * 1000),
                               v_printed * v_qsum);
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
                     ORDER BY r->>'vehicle_number' COLLATE "C", coalesce(nullif(r->>'id', ''), r->>'key') COLLATE "C") INTO v_keys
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

-- MAIN-226: a multi-vehicle invoice records the time the work was done (Time of Activity),
-- and the work items and job cards it raises take that date and time.
--
-- batch_services.activity_time is a time of day in Indian time, kept beside the invoice's
-- Date of Activity (outsource_invoices.date_of_activity) so the date is never stored twice.
-- It is nullable for the prod→staging seed and for invoices saved before MAIN-226;
-- save_batch_service_invoice requires it on every save.

ALTER TABLE public.batch_services ADD COLUMN activity_time time;

COMMENT ON COLUMN public.batch_services.activity_time IS
    'MAIN-226: Time of Activity (Indian time) — with the invoice''s Date of Activity, when the work was done. NULL on invoices saved before MAIN-226.';

-- When a multi-vehicle invoice's work was done, or NULL when it has no time yet.
CREATE OR REPLACE FUNCTION public.batch_activity_at(p_batch_id uuid)
RETURNS timestamptz
LANGUAGE sql
STABLE
SET search_path TO 'public'
AS $function$
    SELECT (oi.date_of_activity + bs.activity_time) AT TIME ZONE 'Asia/Kolkata'
    FROM   public.batch_services bs
    JOIN   public.outsource_invoices oi ON oi.batch_service_id = bs.id
    WHERE  bs.id = p_batch_id
$function$;

REVOKE EXECUTE ON FUNCTION public.batch_activity_at(uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.raise_batch_work(p_batch_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
    v_number   integer;
    v_date     date;
    -- MAIN-226: when the work was done — the Date and Time of Activity, Indian time.
    -- An invoice saved before MAIN-226 has no time: its work is at 00:00 of the date.
    v_done_at  timestamptz;
    v_supplier uuid;
    v_remarks  text;
    v_me       users%ROWTYPE;
    v_rated    uuid[];
    v_drop     uuid[] := '{}';
    r          record;
    l          record;
    v_ticket   uuid;
    v_card     uuid;
    v_location uuid;
BEGIN
    SELECT bs.batch_number, bs.supplier_id, oi.date_of_activity,
           format('Raised from multi-vehicle invoice MVI-%s · SUP-%s · %s',
                  bs.batch_number, s.supplier_number, s.entity_name)
    INTO   v_number, v_supplier, v_date, v_remarks
    FROM   batch_services bs
    LEFT   JOIN outsource_invoices oi ON oi.batch_service_id = bs.id
    LEFT   JOIN suppliers s ON s.id = bs.supplier_id
    WHERE  bs.id = p_batch_id;

    v_done_at := coalesce(public.batch_activity_at(p_batch_id),
                          v_date::timestamp AT TIME ZONE 'Asia/Kolkata');

    SELECT * INTO v_me FROM users WHERE id = auth.uid();

    -- The lock guards let this function through.
    PERFORM set_config('app.batch_raising', 'on', true);

    -- (a) Each raised issue still matches its line, or goes. A rated one can't change.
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
                OR i.description <> batch_line_issue_text(bsv.work_type, bsv.work_type_other, v_number)
                OR i.category IS DISTINCT FROM batch_line_category(bsv.work_type, bsv.issue_category)));
    IF cardinality(v_rated) > 0 THEN
        RAISE EXCEPTION '%', json_build_object(
            'error_code',    'BATCH_LINE_RATED',
            'error_message', batch_rated_message(v_rated, 'change this line')
        )::text;
    END IF;

    FOR r IN
        SELECT i.id, i.description, i.category, i.completed_at, bsv.id AS line_id,
               (bsv.id IS NULL
                OR (bsv.job_card_id IS NOT NULL AND lj.source_batch_service_id IS DISTINCT FROM p_batch_id)
                OR bsv.vehicle_number <> t.vehicle_number
                OR bsv.site <> t.site) AS gone,
               batch_line_issue_text(bsv.work_type, bsv.work_type_other, v_number) AS want_text,
               batch_line_category(bsv.work_type, bsv.issue_category)               AS want_cat
        FROM   issues i
        JOIN   tickets t ON t.id = i.ticket_id
        LEFT   JOIN batch_service_vehicles bsv ON bsv.id = i.source_batch_line_id
        LEFT   JOIN job_cards lj ON lj.id = bsv.job_card_id
        WHERE  t.source_batch_service_id = p_batch_id
    LOOP
        IF r.gone THEN
            v_drop := v_drop || r.id;          -- deleted after the new issues are in place
        ELSIF r.description <> r.want_text OR r.category IS DISTINCT FROM r.want_cat
              OR r.completed_at IS DISTINCT FROM v_done_at THEN
            UPDATE issues
            -- A rated work item follows the time too; its rating stays (MAIN-226).
            SET    description = r.want_text, category = r.want_cat, completed_at = v_done_at
            WHERE  id = r.id;
        END IF;
    END LOOP;

    -- (b) Every raised line without an issue gets one, on its bus's open raised ticket.
    FOR l IN
        SELECT bsv.*
        FROM   batch_service_vehicles bsv
        LEFT   JOIN job_cards lj ON lj.id = bsv.job_card_id
        WHERE  bsv.batch_service_id = p_batch_id
          AND  (bsv.job_card_id IS NULL OR lj.source_batch_service_id = p_batch_id)
          AND  NOT EXISTS (SELECT 1 FROM issues i
                           WHERE i.source_batch_line_id = bsv.id AND NOT (i.id = ANY (v_drop)))
        ORDER  BY bsv.created_at, bsv.id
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
                batch_line_issue_text(l.work_type, l.work_type_other, v_number),
                batch_line_category(l.work_type, l.issue_category),
                'Minor', 'Done', v_done_at, l.id);
    END LOOP;

    -- (c) Issues whose line went, or moved to another bus or site.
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
$function$;

CREATE OR REPLACE FUNCTION public.save_batch_service_invoice(p_batch_id uuid, p_batch jsonb, p_invoice jsonb, p_lines jsonb)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
       OR nullif(p_invoice->>'invoice_value', '') IS NULL
       OR nullif(p_invoice->>'approved_amount', '') IS NULL
       OR nullif(p_invoice->>'advance_amount', '') IS NULL
       OR nullif(p_invoice->>'maintenance_payment_status', '') IS NULL
       OR nullif(p_invoice->'gst_breakdown', 'null'::jsonb) IS NULL
    THEN
        RAISE EXCEPTION '%', json_build_object(
            'error_code',    'INVOICE_DETAILS_INCOMPLETE',
            'error_message', 'Fill in the vendor, every invoice field, the GST breakdown and the invoice file.'
        )::text;
    END IF;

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

    IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_lines) l
               WHERE nullif(btrim(l->>'site'), '') IS NULL) THEN
        RAISE EXCEPTION '%', json_build_object(
            'error_code',    'LINE_SITE_REQUIRED',
            'error_message', 'Choose a site for every vehicle.'
        )::text;
    END IF;

    IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_lines) l
               -- CASE, because OR does not promise to test the format before the cast.
               WHERE coalesce(l->>'work_type', '') NOT IN ('Greasing', 'Puncture', 'Air filling', 'Washing', 'Other')
                  OR NOT CASE WHEN coalesce(l->>'rate', '') ~ '^[0-9]{1,10}(\.[0-9]{1,2})?$'
                              THEN (l->>'rate')::numeric > 0 ELSE false END
                  OR NOT CASE WHEN coalesce(l->>'quantity', '') ~ '^[0-9]{1,6}$'
                              THEN (l->>'quantity')::integer >= 1 ELSE false END) THEN
        RAISE EXCEPTION '%', json_build_object(
            'error_code',    'LINE_INCOMPLETE',
            'error_message', 'Every vehicle needs a type of work, a rate and a quantity of at least 1.'
        )::text;
    END IF;

    IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_lines) l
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
    FROM   jsonb_array_elements(p_lines) l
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

    IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_lines) l
               WHERE nullif(l->>'odometer', '') IS NOT NULL
                 AND (l->>'odometer') !~ '^[0-9]{1,8}$') THEN
        RAISE EXCEPTION '%', json_build_object(
            'error_code',    'ODOMETER_INVALID',
            'error_message', 'The odometer reading is a whole number of km.'
        )::text;
    END IF;

    IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_lines) l
               WHERE l->>'work_type' <> 'Other'
               GROUP BY l->>'vehicle_number', l->>'work_type'
               HAVING count(*) > 1) THEN
        RAISE EXCEPTION '%', json_build_object(
            'error_code',    'DUPLICATE_LINE',
            'error_message', 'A vehicle appears twice with the same type of work.'
        )::text;
    END IF;

    IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_lines) l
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
    FROM   jsonb_array_elements(p_lines) l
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
    FROM   jsonb_array_elements(p_lines) l;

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

        IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_lines) l WHERE nullif(l->>'id', '') IS NOT NULL) THEN
            RAISE EXCEPTION '%', json_build_object(
                'error_code',    'LINE_NOT_FOUND',
                'error_message', 'A new multi-vehicle invoice cannot carry saved lines.'
            )::text;
        END IF;

        INSERT INTO public.batch_services (supplier_id, invoice_url, billed_to, activity_time)
        VALUES ((p_batch->>'supplier_id')::uuid, btrim(p_batch->>'invoice_url'), v_billed_to, v_time)
        RETURNING id INTO v_batch_id;

        INSERT INTO public.outsource_invoices
            (batch_service_id, date_of_activity, invoice_no, paid_by, invoice_value,
             approved_amount, advance_amount, maintenance_payment_status, gst_breakdown, created_by)
        VALUES (
            v_batch_id,
            (p_invoice->>'date_of_activity')::date,
            btrim(p_invoice->>'invoice_no'),
            p_invoice->>'paid_by',
            (p_invoice->>'invoice_value')::numeric,
            v_approved,
            (p_invoice->>'advance_amount')::numeric,
            p_invoice->>'maintenance_payment_status',
            nullif(p_invoice->'gst_breakdown', 'null'::jsonb),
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

        IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_lines) l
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
               invoice_value              = (p_invoice->>'invoice_value')::numeric,
               approved_amount            = v_approved,
               advance_amount             = (p_invoice->>'advance_amount')::numeric,
               maintenance_payment_status = p_invoice->>'maintenance_payment_status',
               gst_breakdown              = nullif(p_invoice->'gst_breakdown', 'null'::jsonb)
        WHERE  id = v_invoice_id;

        DELETE FROM public.batch_service_vehicles
        WHERE  batch_service_id = v_batch_id
          AND  id NOT IN (
                   SELECT (l->>'id')::uuid FROM jsonb_array_elements(p_lines) l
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
        FROM   jsonb_array_elements(p_lines) l
        WHERE  v.batch_service_id = v_batch_id
          AND  nullif(l->>'id', '') IS NOT NULL
          AND  v.id = (l->>'id')::uuid;
    END IF;

    INSERT INTO public.batch_service_vehicles
        (batch_service_id, vehicle_number, site, work_type, work_type_other, rate, quantity, amount, job_card_id,
         odometer, issue_category, location_id)
    SELECT v_batch_id,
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
    FROM   jsonb_array_elements(p_lines) l
    WHERE  nullif(l->>'id', '') IS NULL;

    -- MAIN-223: the tickets, job cards and issues for every line the exec left unlinked.
    PERFORM public.raise_batch_work(v_batch_id);

    IF v_resubmit THEN
        PERFORM public.complete_invoice_resubmission(v_invoice_id, v_before, p_invoice->>'resubmit_note');
        PERFORM set_config('app.invoice_resubmission', 'off', true);
    END IF;

    RETURN v_batch_id;
END;
$function$;

CREATE OR REPLACE FUNCTION public.outsource_invoice_snapshot(p_invoice_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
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
$function$;

CREATE OR REPLACE FUNCTION public.log_batch_service_change()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
                          'odometer', 'issue_category', 'location_id'];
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
        FROM   unnest(array['vehicle_number', 'work_type']) f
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
$function$;

CREATE OR REPLACE FUNCTION public.resubmit_outsource_invoice(p_invoice_id uuid, p_resubmission jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
           gst_breakdown              = CASE WHEN v_inv.batch_service_id IS NOT NULL
                                             THEN nullif(p_resubmission->'gst_breakdown', 'null'::jsonb)
                                             ELSE gst_breakdown END
    WHERE  id = p_invoice_id;

    PERFORM public.complete_invoice_resubmission(p_invoice_id, v_before, p_resubmission->>'note');

    PERFORM set_config('app.invoice_resubmission', 'off', true);
END;
$function$;

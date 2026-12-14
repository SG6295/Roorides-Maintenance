-- MAIN-223: a ticket and job card for every multi-vehicle invoice line, so supervisors
-- can rate the work; ratings can be removed.

-- ---------------------------------------------------------------------------------
-- 1. Where a ticket, job card or issue came from, and what each invoice line adds.
-- ---------------------------------------------------------------------------------
-- The invoice's number is stored beside its id: supervisors cannot read batch_services,
-- and they see "From MVI-12" on the ticket.
ALTER TABLE public.tickets
    ADD COLUMN source_batch_service_id uuid REFERENCES public.batch_services(id),
    ADD COLUMN source_batch_number     integer;
ALTER TABLE public.job_cards
    ADD COLUMN source_batch_service_id uuid REFERENCES public.batch_services(id),
    ADD COLUMN source_batch_number     integer;
-- Not a foreign key: a line is deleted before its issue in the same save.
ALTER TABLE public.issues
    ADD COLUMN source_batch_line_id uuid;

CREATE INDEX tickets_source_batch_idx   ON public.tickets (source_batch_service_id) WHERE source_batch_service_id IS NOT NULL;
CREATE INDEX job_cards_source_batch_idx ON public.job_cards (source_batch_service_id) WHERE source_batch_service_id IS NOT NULL;
CREATE INDEX issues_source_batch_line_idx ON public.issues (source_batch_line_id) WHERE source_batch_line_id IS NOT NULL;

ALTER TABLE public.batch_service_vehicles
    ADD COLUMN odometer       integer CHECK (odometer IS NULL OR odometer >= 0),
    ADD COLUMN issue_category public.issue_category,
    ADD COLUMN location_id    uuid REFERENCES public.workshop_locations(id);

-- ---------------------------------------------------------------------------------
-- 2. What a line's work is called and which category it counts in.
-- ---------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.batch_line_category(p_work_type text, p_chosen public.issue_category)
RETURNS public.issue_category
LANGUAGE sql IMMUTABLE
AS $$
    SELECT CASE p_work_type
               WHEN 'Greasing'    THEN 'Mechanical'
               WHEN 'Puncture'    THEN 'Tyre'
               WHEN 'Air filling' THEN 'Tyre'
               WHEN 'Washing'     THEN 'Body'
               ELSE p_chosen::text
           END::public.issue_category;
$$;

CREATE OR REPLACE FUNCTION public.batch_line_issue_text(p_work_type text, p_other text, p_batch_number integer)
RETURNS text
LANGUAGE sql IMMUTABLE
AS $$
    SELECT CASE WHEN p_work_type = 'Other' THEN btrim(p_other) ELSE p_work_type END
           || ' (MVI-' || p_batch_number || ')';
$$;

-- "Ravi Kumar (supervisor, DIYA) has rated KA51AE8430's work on ticket 1234. Ask Ravi Kumar
-- to remove the rating, then change this line." — one sentence per rated issue.
CREATE OR REPLACE FUNCTION public.batch_rated_message(p_issue_ids uuid[], p_action text)
RETURNS text
LANGUAGE sql STABLE
SET search_path TO 'public'
AS $$
    -- One sentence per ticket and rater, however many of its issues they rated.
    SELECT string_agg(
               format('%s (%s, %s) has rated %s''s work on ticket %s. Ask %s to remove the rating, then %s.',
                      d.rater, d.role_label, d.site, d.vehicle_number, d.ticket_number, d.rater, p_action),
               ' ' ORDER BY d.ticket_number, d.rater)
    FROM (
        SELECT DISTINCT coalesce(i.rated_by_name, 'Someone') AS rater,
               CASE u.role WHEN 'super_admin' THEN 'super admin' ELSE coalesce(u.role, 'supervisor') END AS role_label,
               t.site, t.vehicle_number, t.ticket_number
        FROM   issues i
        JOIN   tickets t ON t.id = i.ticket_id
        LEFT   JOIN users u ON u.id = i.rated_by
        WHERE  i.id = ANY (p_issue_ids)
    ) d;
$$;

-- ---------------------------------------------------------------------------------
-- 3. Raise (or bring up to date) the tickets, job cards and issues of an invoice.
--    Called by save_batch_service_invoice after the lines are written. A line with no
--    job card, or with the card this invoice raised, is a "raised" line: one ticket and
--    one outsourced job card per bus and site, one Done issue per line.
-- ---------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.raise_batch_work(p_batch_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
    v_number   integer;
    v_date     date;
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
        SELECT i.id, i.description, i.category, i.completed_on, bsv.id AS line_id,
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
              OR r.completed_on IS DISTINCT FROM v_date THEN
            UPDATE issues
            SET    description = r.want_text, category = r.want_cat, completed_on = v_date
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
                            completed_on, source_batch_line_id)
        VALUES (v_ticket, v_card,
                batch_line_issue_text(l.work_type, l.work_type_other, v_number),
                batch_line_category(l.work_type, l.issue_category),
                'Minor', 'Done', v_date, l.id);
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
$$;

REVOKE ALL ON FUNCTION public.raise_batch_work(uuid) FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------------
-- 4. Locks: a raised ticket's work and a raised job card change only through the invoice.
-- ---------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.guard_raised_ticket_work()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
    v_ticket tickets%ROWTYPE;
BEGIN
    -- Service-role writes (the prod→staging seed) and raise_batch_work pass.
    IF auth.uid() IS NULL OR current_setting('app.batch_raising', true) = 'on' THEN
        RETURN COALESCE(NEW, OLD);
    END IF;

    SELECT * INTO v_ticket FROM tickets WHERE id = COALESCE(NEW.ticket_id, OLD.ticket_id);
    IF v_ticket.source_batch_service_id IS NULL THEN
        RETURN COALESCE(NEW, OLD);
    END IF;

    -- Rating, and the SLA columns the triggers keep, are not the ticket's work.
    IF TG_OP = 'UPDATE'
       AND NEW.ticket_id    IS NOT DISTINCT FROM OLD.ticket_id
       AND NEW.job_card_id  IS NOT DISTINCT FROM OLD.job_card_id
       AND NEW.description  IS NOT DISTINCT FROM OLD.description
       AND NEW.category     IS NOT DISTINCT FROM OLD.category
       AND NEW.severity     IS NOT DISTINCT FROM OLD.severity
       AND NEW.status       IS NOT DISTINCT FROM OLD.status
       AND NEW.completed_on IS NOT DISTINCT FROM OLD.completed_on
       AND NEW.completed_at IS NOT DISTINCT FROM OLD.completed_at
       AND NEW.source_batch_line_id IS NOT DISTINCT FROM OLD.source_batch_line_id THEN
        RETURN NEW;
    END IF;

    RAISE EXCEPTION 'Ticket % was raised from multi-vehicle invoice MVI-% — change its work on the invoice.',
                    v_ticket.ticket_number, v_ticket.source_batch_number
        USING HINT = 'RAISED_FROM_INVOICE';
END;
$$;

CREATE TRIGGER trg_guard_raised_ticket_work
    BEFORE INSERT OR UPDATE OR DELETE ON public.issues
    FOR EACH ROW EXECUTE FUNCTION public.guard_raised_ticket_work();

CREATE OR REPLACE FUNCTION public.guard_raised_ticket()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public'
AS $$
BEGIN
    IF auth.uid() IS NULL OR current_setting('app.batch_raising', true) = 'on' THEN
        RETURN COALESCE(NEW, OLD);
    END IF;

    IF OLD.source_batch_service_id IS NOT NULL
       AND (TG_OP = 'DELETE'
            OR NEW.site IS DISTINCT FROM OLD.site
            OR NEW.vehicle_number IS DISTINCT FROM OLD.vehicle_number
            OR NEW.initial_remarks IS DISTINCT FROM OLD.initial_remarks
            OR NEW.source_batch_service_id IS DISTINCT FROM OLD.source_batch_service_id
            OR NEW.source_batch_number IS DISTINCT FROM OLD.source_batch_number) THEN
        RAISE EXCEPTION 'Ticket % was raised from multi-vehicle invoice MVI-% — change its work on the invoice.',
                        OLD.ticket_number, OLD.source_batch_number
            USING HINT = 'RAISED_FROM_INVOICE';
    END IF;

    RETURN COALESCE(NEW, OLD);
END;
$$;

CREATE TRIGGER trg_guard_raised_ticket
    BEFORE UPDATE OR DELETE ON public.tickets
    FOR EACH ROW EXECUTE FUNCTION public.guard_raised_ticket();

CREATE OR REPLACE FUNCTION public.guard_raised_job_card()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public'
AS $$
BEGIN
    IF auth.uid() IS NULL OR current_setting('app.batch_raising', true) = 'on' THEN
        RETURN COALESCE(NEW, OLD);
    END IF;

    -- Execution remarks stay editable; everything that is the work or its bill is not.
    IF OLD.source_batch_service_id IS NOT NULL
       AND (TG_OP = 'DELETE'
            OR NEW.status IS DISTINCT FROM OLD.status
            OR NEW.type IS DISTINCT FROM OLD.type
            OR NEW.vehicle_number IS DISTINCT FROM OLD.vehicle_number
            OR NEW.site IS DISTINCT FROM OLD.site
            OR NEW.supplier_id IS DISTINCT FROM OLD.supplier_id
            OR NEW.invoice_url IS DISTINCT FROM OLD.invoice_url
            OR NEW.odometer IS DISTINCT FROM OLD.odometer
            OR NEW.location_id IS DISTINCT FROM OLD.location_id
            OR NEW.source_batch_service_id IS DISTINCT FROM OLD.source_batch_service_id
            OR NEW.source_batch_number IS DISTINCT FROM OLD.source_batch_number) THEN
        RAISE EXCEPTION 'Job card % was raised from multi-vehicle invoice MVI-% — correct the work or amount there.',
                        OLD.job_card_number, OLD.source_batch_number
            USING HINT = 'RAISED_FROM_INVOICE';
    END IF;

    RETURN COALESCE(NEW, OLD);
END;
$$;

CREATE TRIGGER trg_guard_raised_job_card
    BEFORE UPDATE OR DELETE ON public.job_cards
    FOR EACH ROW EXECUTE FUNCTION public.guard_raised_job_card();

CREATE OR REPLACE FUNCTION public.guard_raised_job_card_invoice()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
    v_card job_cards%ROWTYPE;
BEGIN
    IF auth.uid() IS NULL OR NEW.job_card_id IS NULL THEN
        RETURN NEW;
    END IF;
    SELECT * INTO v_card FROM job_cards WHERE id = NEW.job_card_id;
    IF v_card.source_batch_service_id IS NOT NULL THEN
        RAISE EXCEPTION 'Job card % was raised from multi-vehicle invoice MVI-% — correct the work or amount there.',
                        v_card.job_card_number, v_card.source_batch_number
            USING HINT = 'RAISED_FROM_INVOICE';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER trg_guard_raised_job_card_invoice
    BEFORE INSERT OR UPDATE OF job_card_id ON public.outsource_invoices
    FOR EACH ROW EXECUTE FUNCTION public.guard_raised_job_card_invoice();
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

        INSERT INTO public.batch_services (supplier_id, invoice_url, billed_to)
        VALUES ((p_batch->>'supplier_id')::uuid, btrim(p_batch->>'invoice_url'), v_billed_to)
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
               billed_to   = v_billed_to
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

CREATE OR REPLACE FUNCTION public.cancel_batch_service_invoice(p_batch_id uuid, p_reason text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
    v_invoice_id uuid;
    v_status     text;
    v_rated      uuid[];
BEGIN
    IF NOT public.is_maintenance_exec() THEN
        RAISE EXCEPTION '%', json_build_object(
            'error_code',    'UNAUTHORIZED',
            'error_message', 'Only maintenance executives can cancel a multi-vehicle invoice.'
        )::text;
    END IF;

    IF nullif(btrim(p_reason), '') IS NULL THEN
        RAISE EXCEPTION '%', json_build_object(
            'error_code',    'CANCEL_REASON_REQUIRED',
            'error_message', 'Give a reason for cancelling.'
        )::text;
    END IF;

    SELECT id, finance_payment_status INTO v_invoice_id, v_status
    FROM   public.outsource_invoices
    WHERE  batch_service_id = p_batch_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION '%', json_build_object(
            'error_code',    'BATCH_NOT_FOUND',
            'error_message', 'Multi-vehicle invoice not found.'
        )::text;
    END IF;

    IF (SELECT status FROM public.batch_services WHERE id = p_batch_id) <> 'Active' THEN
        RAISE EXCEPTION '%', json_build_object(
            'error_code',    'BATCH_NOT_ACTIVE',
            'error_message', 'This multi-vehicle invoice is already cancelled.'
        )::text;
    END IF;

    IF v_status IN ('Accepted', 'GST reconciled & closed', 'GST not applicable & closed') THEN
        RAISE EXCEPTION '%', json_build_object(
            'error_code',    'BATCH_ACCEPTED',
            'error_message', 'Finance has accepted this invoice. Ask finance to move it back to Hold first.'
        )::text;
    END IF;

    -- MAIN-223: what the invoice raised is deleted, unless someone has rated it.
    v_rated := ARRAY(
        SELECT i.id FROM public.issues i JOIN public.tickets t ON t.id = i.ticket_id
        WHERE  t.source_batch_service_id = p_batch_id AND i.rating IS NOT NULL);
    IF cardinality(v_rated) > 0 THEN
        RAISE EXCEPTION '%', json_build_object(
            'error_code',    'BATCH_RATED',
            'error_message', public.batch_rated_message(v_rated, 'cancel this invoice')
        )::text;
    END IF;

    PERFORM set_config('app.batch_raising', 'on', true);

    -- Release the job cards first, so the history reads "links removed, then cancelled".
    UPDATE public.batch_service_vehicles
    SET    job_card_id = NULL
    WHERE  batch_service_id = p_batch_id
      AND  job_card_id IS NOT NULL;

    DELETE FROM public.tickets  WHERE source_batch_service_id = p_batch_id;
    DELETE FROM public.job_cards WHERE source_batch_service_id = p_batch_id;
    PERFORM set_config('app.batch_raising', 'off', true);

    UPDATE public.batch_services
    SET    status        = 'Cancelled',
           cancel_reason = btrim(p_reason),
           cancelled_at  = now(),
           cancelled_by  = auth.uid()
    WHERE  id = p_batch_id;
END;
$function$;

CREATE OR REPLACE FUNCTION public.trg_stamp_acceptance_deadline()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE
    v_version sla_versions%ROWTYPE;
BEGIN
    -- MAIN-223: a ticket raised from a multi-vehicle invoice comes after the work, so it
    -- has no SLA version and no deadline, and every verdict reads NA.
    IF NEW.source_batch_service_id IS NOT NULL THEN
        NEW.sla_version_id := NULL;
        NEW.acceptance_sla_end_date := NULL;
        RETURN NEW;
    END IF;

    IF auth.uid() IS NOT NULL OR NEW.sla_version_id IS NULL THEN
        NEW.sla_version_id := CASE WHEN is_sla_tracked(NEW.created_at)
                                   THEN sla_version_at(NEW.created_at AT TIME ZONE 'UTC') END;
    END IF;

    IF auth.uid() IS NOT NULL OR NEW.acceptance_sla_end_date IS NULL THEN
        SELECT * INTO v_version FROM sla_versions WHERE id = NEW.sla_version_id;
        NEW.acceptance_sla_end_date := CASE WHEN FOUND THEN
            add_working_days(NEW.created_at AT TIME ZONE 'UTC', v_version.acceptance_days,
                             v_version.weekly_offs, sla_holiday_dates()) END;
    END IF;

    RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.calculate_issue_sla_dynamic()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE
    v_raised       timestamp;
    v_ticket_offs  integer[];
    v_days         integer;
    v_raised_from  uuid;
BEGIN
    IF TG_OP = 'UPDATE'
       AND NEW.category IS NOT DISTINCT FROM OLD.category
       AND NEW.severity IS NOT DISTINCT FROM OLD.severity THEN
        RETURN NEW;
    END IF;

    SELECT t.created_at, v.weekly_offs, t.source_batch_service_id INTO v_raised, v_ticket_offs, v_raised_from
    FROM tickets t LEFT JOIN sla_versions v ON v.id = t.sla_version_id
    WHERE t.id = NEW.ticket_id;

    -- MAIN-223: no SLA on a ticket raised from a multi-vehicle invoice.
    IF v_raised_from IS NOT NULL THEN
        NEW.sla_version_id := NULL;
        NEW.sla_days       := NULL;
        NEW.sla_end_date   := NULL;
        RETURN NEW;
    END IF;

    IF TG_OP = 'INSERT' THEN
        IF auth.uid() IS NOT NULL OR NEW.sla_version_id IS NULL THEN
            NEW.sla_version_id := CASE WHEN is_sla_tracked(v_raised)
                                       THEN sla_version_at(NEW.created_at AT TIME ZONE 'UTC') END;
        END IF;
        IF auth.uid() IS NULL AND NEW.sla_end_date IS NOT NULL THEN
            RETURN NEW;
        END IF;
    END IF;

    SELECT sla_days INTO v_days
    FROM sla_version_turnaround
    WHERE version_id = NEW.sla_version_id AND category = NEW.category AND severity = NEW.severity;

    -- A pre-tracking ticket's issues have no version and no deadline (MAIN-45).
    NEW.sla_days := COALESCE(v_days, NEW.sla_days);
    NEW.sla_end_date := add_working_days(v_raised AT TIME ZONE 'UTC', v_days, v_ticket_offs, sla_holiday_dates());

    RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.refresh_ticket_sla(p_ticket_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE
    v_ticket   tickets%ROWTYPE;
    v_tracked  boolean;
    v_issues   int;
    v_all_done boolean;
    v_deadline timestamptz;
    v_finish   timestamptz;
    v_status   sla_status_enum;
BEGIN
    SELECT * INTO v_ticket FROM tickets WHERE id = p_ticket_id;
    IF NOT FOUND THEN
        RETURN;
    END IF;
    -- MAIN-223: a ticket raised from a multi-vehicle invoice is never tracked.
    v_tracked := is_sla_tracked(v_ticket.created_at) AND v_ticket.source_batch_service_id IS NULL;

    UPDATE issues i
    SET sla_status = v.verdict
    FROM (
        SELECT id,
               CASE WHEN NOT v_tracked THEN 'NA'::sla_status_enum
                    ELSE sla_verdict(sla_end_date,
                                     CASE WHEN v_ticket.status = 'Rejected' THEN v_ticket.rejected_at
                                          WHEN status = 'Done' THEN completed_at
                                     END)
               END AS verdict
        FROM issues
        WHERE ticket_id = p_ticket_id
    ) v
    WHERE i.id = v.id
      AND i.sla_status IS DISTINCT FROM v.verdict;

    SELECT count(*), bool_and(status = 'Done'), max(sla_end_date), max(completed_at)
    INTO v_issues, v_all_done, v_deadline, v_finish
    FROM issues
    WHERE ticket_id = p_ticket_id;

    IF NOT v_tracked OR v_issues = 0 THEN
        v_status := 'NA';
    ELSE
        v_status := sla_verdict(v_deadline,
                                CASE WHEN v_ticket.status = 'Rejected' THEN v_ticket.rejected_at
                                     WHEN v_all_done THEN v_finish
                                END);
    END IF;

    UPDATE tickets
    SET final_sla_end_date = v_deadline,
        overall_sla_status = v_status
    WHERE id = p_ticket_id
      AND (final_sla_end_date IS DISTINCT FROM v_deadline
           OR overall_sla_status IS DISTINCT FROM v_status);
END;
$function$;

CREATE OR REPLACE FUNCTION public.guard_job_card_odometer()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
BEGIN
    -- Service-role writes (the prod→staging seed) pass, like the other guards.
    IF auth.uid() IS NULL THEN
        RETURN NEW;
    END IF;

    -- MAIN-223: a job card raised from a multi-vehicle invoice has an optional odometer.
    IF NEW.source_batch_service_id IS NOT NULL THEN
        RETURN NEW;
    END IF;

    IF OLD.status = 'Open' AND NEW.status <> 'Open' AND NEW.odometer IS NULL THEN
        RAISE EXCEPTION 'Enter the odometer reading before closing job card %.', NEW.job_card_number
            USING HINT = 'ODOMETER_REQUIRED';
    END IF;

    IF NEW.status <> 'Open' AND OLD.odometer IS NOT NULL AND NEW.odometer IS NULL THEN
        RAISE EXCEPTION 'Job card % is closed, so its odometer reading can be corrected but not removed.', NEW.job_card_number
            USING HINT = 'ODOMETER_REQUIRED';
    END IF;

    RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.guard_issue_rating()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
    v_uid     uuid := auth.uid();
    v_role    text;
    v_name    text;
    v_site    text;
    v_changed boolean;
    v_rating_keys text[] := ARRAY['rating', 'rating_remarks', 'rated_at', 'rated_by', 'rated_by_name'];
BEGIN
    -- Service-role writes (the prod→staging seed, migrations) pass.
    IF v_uid IS NULL THEN
        RETURN NEW;
    END IF;

    SELECT u.role, u.name INTO v_role, v_name FROM users u WHERE u.id = v_uid;

    -- A supervisor may change nothing on an issue but its rating and comment.
    IF v_role = 'supervisor'
       AND (to_jsonb(NEW) - v_rating_keys) IS DISTINCT FROM (to_jsonb(OLD) - v_rating_keys) THEN
        RAISE EXCEPTION 'Supervisors can only rate an issue.'
            USING HINT = 'SUPERVISOR_RATING_ONLY';
    END IF;

    v_changed := NEW.rating IS DISTINCT FROM OLD.rating
              OR NEW.rating_remarks IS DISTINCT FROM OLD.rating_remarks;

    IF NOT v_changed THEN
        -- Who rated and when are stamped here only; nobody sets them by hand.
        NEW.rated_at      := OLD.rated_at;
        NEW.rated_by      := OLD.rated_by;
        NEW.rated_by_name := OLD.rated_by_name;
        RETURN NEW;
    END IF;

    SELECT t.site INTO v_site FROM tickets t WHERE t.id = NEW.ticket_id;

    IF NOT (
        v_role = 'super_admin'
        OR (v_role = 'supervisor' AND EXISTS (
                SELECT 1 FROM user_sites us JOIN sites s ON s.id = us.site_id
                WHERE us.user_id = v_uid AND s.name = v_site))
    ) THEN
        RAISE EXCEPTION 'Only a supervisor of this site can rate this issue.'
            USING HINT = 'RATING_NOT_ALLOWED';
    END IF;

    IF NEW.status IS DISTINCT FROM 'Done' OR OLD.status IS DISTINCT FROM 'Done' THEN
        RAISE EXCEPTION 'Issue % can be rated once it is Done.', OLD.issue_number
            USING HINT = 'RATING_NOT_DONE';
    END IF;

    -- MAIN-223: a rating can be removed by whoever may rate; its comment and who rated
    -- go with it.
    IF NEW.rating IS NULL THEN
        NEW.rating_remarks := NULL;
        NEW.rated_at       := NULL;
        NEW.rated_by       := NULL;
        NEW.rated_by_name  := NULL;
        RETURN NEW;
    END IF;

    -- MAIN-221: a Bad rating says what is still wrong.
    IF NEW.rating = 'Bad' AND coalesce(btrim(NEW.rating_remarks), '') = '' THEN
        RAISE EXCEPTION 'A comment is needed for Bad. Say what is still wrong.'
            USING HINT = 'RATING_COMMENT_REQUIRED';
    END IF;

    -- issues.rated_at is timestamp without time zone holding UTC.
    NEW.rated_at      := now() AT TIME ZONE 'UTC';
    NEW.rated_by      := v_uid;
    NEW.rated_by_name := v_name;
    RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.update_ticket_status_on_issue_change()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  ticket_status TEXT;
  total_issues INTEGER;
  done_issues INTEGER;
  rated_issues INTEGER;
  has_job_cards BOOLEAN;
BEGIN
  SELECT status INTO ticket_status FROM tickets WHERE id = COALESCE(NEW.ticket_id, OLD.ticket_id);

  SELECT COUNT(*),
         COUNT(*) FILTER (WHERE status = 'Done'),
         COUNT(*) FILTER (WHERE rating IS NOT NULL)
  INTO total_issues, done_issues, rated_issues
  FROM issues WHERE ticket_id = COALESCE(NEW.ticket_id, OLD.ticket_id);

  SELECT EXISTS(
    SELECT 1 FROM issues i
    WHERE i.ticket_id = COALESCE(NEW.ticket_id, OLD.ticket_id)
    AND i.job_card_id IS NOT NULL
  ) INTO has_job_cards;

  -- New → Accepted (on issue creation)
  IF ticket_status = 'New' AND total_issues > 0 AND TG_OP = 'INSERT' THEN
    UPDATE tickets SET status = 'Accepted' WHERE id = NEW.ticket_id;
  END IF;

  -- Accepted → Work In Progress (on job card assignment)
  IF ticket_status = 'Accepted' AND has_job_cards THEN
    UPDATE tickets SET status = 'Work In Progress' WHERE id = COALESCE(NEW.ticket_id, OLD.ticket_id);
  END IF;

  -- Work In Progress → Resolved (all issues done)
  IF ticket_status = 'Work In Progress' AND total_issues > 0 AND done_issues = total_issues THEN
    UPDATE tickets SET status = 'Resolved' WHERE id = COALESCE(NEW.ticket_id, OLD.ticket_id);
  END IF;

  -- Resolved → Work In Progress (an issue added, or an unrated issue reopened; MAIN-135)
  IF ticket_status = 'Resolved' AND done_issues < total_issues THEN
    UPDATE tickets SET status = 'Work In Progress' WHERE id = COALESCE(NEW.ticket_id, OLD.ticket_id);
  END IF;

  -- Closed → Resolved (a rating removed; MAIN-223)
  IF ticket_status = 'Closed' AND rated_issues < total_issues THEN
    UPDATE tickets SET status = 'Resolved' WHERE id = COALESCE(NEW.ticket_id, OLD.ticket_id);
  END IF;

  -- Resolved → Closed (all issues have rating/feedback)
  IF ticket_status = 'Resolved' AND total_issues > 0 AND rated_issues = total_issues THEN
    UPDATE tickets SET status = 'Closed' WHERE id = COALESCE(NEW.ticket_id, OLD.ticket_id);
  END IF;

  RETURN COALESCE(NEW, OLD);
END;
$function$;

CREATE OR REPLACE FUNCTION public.stamp_ticket_resolved_closed_at()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
BEGIN
    IF NEW.status = 'Resolved' AND OLD.status IS DISTINCT FROM 'Resolved' THEN
        NEW.resolved_at := now();
        -- Back from Closed when a rating is removed (MAIN-223).
        NEW.closed_at   := NULL;
    END IF;

    IF NEW.status = 'Closed' AND OLD.status IS DISTINCT FROM 'Closed' THEN
        NEW.closed_at := now();
        -- Closed is only reached through Resolved, so this is a safety net.
        NEW.resolved_at := COALESCE(NEW.resolved_at, now());
    END IF;

    IF NEW.status::text NOT IN ('Resolved', 'Closed') AND OLD.status::text IN ('Resolved', 'Closed') THEN
        NEW.resolved_at := NULL;
        NEW.closed_at   := NULL;
    END IF;

    RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.analytics_ticket_rows(p_filters jsonb)
 RETURNS TABLE(ticket_id uuid, ticket_number integer, site text, raised_on date, status text, acceptance text, completion text, job_card_type text, overdue boolean)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
    WITH f AS (
        SELECT nullif(p_filters ->> 'from', '')::date AS d_from,
               nullif(p_filters ->> 'to',   '')::date AS d_to,
               CASE WHEN jsonb_typeof(p_filters -> 'sites') = 'array'
                         AND jsonb_array_length(p_filters -> 'sites') > 0
                    THEN ARRAY(SELECT jsonb_array_elements_text(p_filters -> 'sites'))
               END AS sites
    ),
    t AS (
        SELECT tk.*,
               ((tk.created_at AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Kolkata')::date AS ist_day
        FROM   public.tickets tk
        -- MAIN-223: tickets raised from a multi-vehicle invoice have no SLA and are not counted.
        WHERE  tk.source_batch_service_id IS NULL
    )
    SELECT t.id,
           t.ticket_number,
           t.site,
           t.ist_day,
           t.status::text,
           -- A stored Pending past its deadline already counts as Violated: the hourly
           -- refresh would make it so within the hour.
           CASE
               WHEN t.acceptance_sla_status IN ('NA', 'Adhered', 'Violated') THEN t.acceptance_sla_status::text
               WHEN NOT EXISTS (SELECT 1 FROM public.issues i WHERE i.ticket_id = t.id)
                    AND t.acceptance_sla_end_date IS NOT NULL
                    AND now() > t.acceptance_sla_end_date THEN 'Violated'
               ELSE 'Pending'
           END,
           CASE
               WHEN t.overall_sla_status IN ('NA', 'Adhered', 'Violated') THEN t.overall_sla_status::text
               WHEN t.final_sla_end_date IS NOT NULL AND now() > t.final_sla_end_date THEN 'Violated'
               ELSE 'Pending'
           END,
           CASE
               WHEN j.n_issues = 0     THEN 'no_issues'
               WHEN j.n_outsource > 0  THEN 'Outsource'
               WHEN j.n_inhouse > 0    THEN 'InHouse'
               ELSE 'none'
           END,
           -- "Currently Overdue": still open and past its completion deadline, right now.
           (t.status::text NOT IN ('Resolved', 'Closed', 'Rejected')
            AND t.final_sla_end_date IS NOT NULL
            AND t.final_sla_end_date < now())
    FROM   t
    CROSS  JOIN f
    CROSS  JOIN LATERAL (
        SELECT count(i.id)                                   AS n_issues,
               count(*) FILTER (WHERE jc.type = 'Outsource') AS n_outsource,
               count(*) FILTER (WHERE jc.type = 'InHouse')   AS n_inhouse
        FROM   public.issues i
        LEFT   JOIN public.job_cards jc ON jc.id = i.job_card_id
        WHERE  i.ticket_id = t.id
    ) j
    WHERE (f.d_from IS NULL OR t.ist_day >= f.d_from)
      AND (f.d_to   IS NULL OR t.ist_day <= f.d_to)
      AND (f.sites  IS NULL OR t.site = ANY (f.sites))
$function$;

CREATE OR REPLACE FUNCTION public.analytics_issue_rows(p_filters jsonb)
 RETURNS TABLE(issue_id uuid, ticket_id uuid, ticket_number integer, site text, raised_on date, ticket_status text, severity text, category text, job_card_type text, rating text, rating_pending boolean, rated boolean)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
    WITH f AS (
        SELECT nullif(p_filters ->> 'from', '')::date AS d_from,
               nullif(p_filters ->> 'to',   '')::date AS d_to,
               CASE WHEN jsonb_typeof(p_filters -> 'sites') = 'array'
                         AND jsonb_array_length(p_filters -> 'sites') > 0
                    THEN ARRAY(SELECT jsonb_array_elements_text(p_filters -> 'sites'))
               END AS sites
    ),
    i AS (
        -- issues.created_at is timestamp without time zone holding UTC.
        SELECT iss.*,
               ((iss.created_at AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Kolkata')::date AS ist_day
        FROM   public.issues iss
    )
    SELECT i.id,
           t.id,
           t.ticket_number,
           t.site,
           i.ist_day,
           t.status::text,
           i.severity::text,
           i.category::text,
           coalesce(jc.type::text, 'none'),
           i.rating::text,
           (i.rating IS NULL AND t.status::text IN ('Resolved', 'Closed')),
           (i.rating IS NOT NULL)
    FROM   i
    CROSS  JOIN f
    JOIN   public.tickets t ON t.id = i.ticket_id
    LEFT   JOIN public.job_cards jc ON jc.id = i.job_card_id
    WHERE t.source_batch_service_id IS NULL   -- MAIN-223
      AND (f.d_from IS NULL OR i.ist_day >= f.d_from)
      AND (f.d_to   IS NULL OR i.ist_day <= f.d_to)
      AND (f.sites  IS NULL OR t.site = ANY (f.sites))
$function$;

CREATE OR REPLACE FUNCTION public.ticket_list_rows(p_from date, p_to date)
 RETURNS SETOF jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
    SELECT jsonb_strip_nulls(jsonb_build_object(
        'id',                       t.id,
        'ticket_number',            t.ticket_number,
        'created_at',               t.created_at,
        'raised_on',                ((t.created_at AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Kolkata')::date,
        'vehicle_number',           t.vehicle_number,
        'site',                     t.site,
        'status',                   t.status,
        'remarks',                  t.initial_remarks,
        'source',                   CASE WHEN t.source_batch_service_id IS NULL THEN 'Raised by hand' ELSE 'Multi-vehicle invoice' END,
        'source_batch_number',      t.source_batch_number,
        'supervisor_name',          t.supervisor_name,
        'created_by_user_id',       t.created_by_user_id,
        'acceptance_sla_end_date',  t.acceptance_sla_end_date,
        'final_sla_end_date',       t.final_sla_end_date,
        'overall_sla_status',       t.overall_sla_status,
        'sla_state', CASE
            WHEN t.status = 'New' AND t.acceptance_sla_end_date IS NOT NULL THEN
                CASE WHEN now() <= t.acceptance_sla_end_date THEN 'Awaiting acceptance' ELSE 'Acceptance late' END
            WHEN t.status IN ('Resolved', 'Closed', 'Rejected') THEN
                CASE t.overall_sla_status WHEN 'Adhered' THEN 'Adhered' WHEN 'Violated' THEN 'Violated' ELSE 'Not applicable' END
            WHEN t.status <> 'New' AND t.final_sla_end_date IS NOT NULL THEN
                CASE WHEN now() <= t.final_sla_end_date THEN 'Running' ELSE 'Overdue' END
            ELSE 'Not applicable'
        END,
        'sla_due', CASE
            WHEN t.status = 'New' THEN t.acceptance_sla_end_date
            WHEN t.status IN ('Resolved', 'Closed', 'Rejected') THEN NULL
            ELSE t.final_sla_end_date
        END,
        -- The verdicts Analytics counts (MAIN-152).
        'acceptance_sla',           a.acceptance,
        'completion_sla',           a.completion,
        'job_card_type',            a.job_card_type,
        '_q', lower(concat_ws(' ', t.ticket_number, t.vehicle_number, t.site, t.initial_remarks, t.supervisor_name, 'mvi-' || t.source_batch_number))
    ))
    FROM public.tickets t
    LEFT JOIN public.analytics_ticket_rows(jsonb_build_object('from', p_from, 'to', p_to)) a ON a.ticket_id = t.id
    WHERE (p_from IS NULL OR t.created_at >= public.list_ist_day_start_utc(p_from))
      AND (p_to   IS NULL OR t.created_at <  public.list_ist_day_start_utc(p_to + 1));
$function$;

CREATE OR REPLACE FUNCTION public.issue_list_rows(p_from date, p_to date)
 RETURNS SETOF jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
    SELECT jsonb_strip_nulls(jsonb_build_object(
        'id',               i.id,
        'issue_number',     i.issue_number,
        -- "T-4768-01" sorts wrongly as text (T-999 after T-1000): sort on the numbers.
        'issue_order',      coalesce(t.ticket_number, 0)::bigint * 1000
                            + coalesce(nullif(substring(i.issue_number FROM '-(\d+)$'), '')::int, 0),
        'created_at',       i.created_at,
        'raised_on',        ((i.created_at AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Kolkata')::date,
        'description',      i.description,
        'category',         i.category,
        'severity',         i.severity,
        'status',           i.status,
        'sla_status',       i.sla_status,
        'sla_end_date',     i.sla_end_date,
        'completed_at',     i.completed_at,
        'rating',           i.rating,
        'ticket_id',        i.ticket_id,
        'ticket_number',    t.ticket_number,
        'vehicle_number',   t.vehicle_number,
        'site',             t.site,
        'source',           CASE WHEN t.source_batch_service_id IS NULL THEN 'Raised by hand' ELSE 'Multi-vehicle invoice' END,
        'source_batch_number', t.source_batch_number,
        'job_card_id',      i.job_card_id,
        'job_card_number',  jc.job_card_number,
        -- The job card's own type (MAIN-171). NULL when the card exists but this reader
        -- cannot see job cards (supervisors), rather than a wrong "No job card yet".
        'job_card_type',    CASE WHEN i.job_card_id IS NULL THEN 'None'
                                 ELSE jc.type::text END,
        '_q', lower(concat_ws(' ', i.issue_number, i.description, t.ticket_number, t.vehicle_number, t.site, jc.job_card_number, 'mvi-' || t.source_batch_number))
    ))
    FROM public.issues i
    LEFT JOIN public.tickets   t  ON t.id  = i.ticket_id
    LEFT JOIN public.job_cards jc ON jc.id = i.job_card_id
    WHERE (p_from IS NULL OR i.created_at >= public.list_ist_day_start_utc(p_from))
      AND (p_to   IS NULL OR i.created_at <  public.list_ist_day_start_utc(p_to + 1));
$function$;

CREATE OR REPLACE FUNCTION public.job_card_list_rows(p_from date, p_to date)
 RETURNS SETOF jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
    SELECT jsonb_strip_nulls(jsonb_build_object(
        'id',               jc.id,
        'job_card_number',  jc.job_card_number,
        'created_at',       jc.created_at,
        'raised_on',        ((jc.created_at AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Kolkata')::date,
        'vehicle_number',   jc.vehicle_number,
        'site',             jc.site,
        'type',             jc.type,
        -- In-house: everyone who logged labour on it (MAIN-116); outsourced: the supplier.
        'assignee',         CASE WHEN jc.type = 'InHouse' THEN lab.names ELSE s.entity_name END,
        'supplier_number',  CASE WHEN jc.type <> 'InHouse' THEN s.supplier_number END,
        'location_id',      jc.location_id,
        'workshop',         wl.name,
        'status',           jc.status,
        'source',           CASE WHEN jc.source_batch_service_id IS NULL THEN 'Raised by hand' ELSE 'Multi-vehicle invoice' END,
        'source_batch_number', jc.source_batch_number,
        'open_issues',      coalesce(iss.open_count, 0),
        'issue_count',      coalesce(iss.issue_count, 0),
        -- NULL for anyone who may not see costs (job_card_value checks).
        'value',            public.job_card_value(jc),
        '_q', lower(concat_ws(' ', jc.job_card_number, jc.vehicle_number, jc.site, s.entity_name, 'sup-' || s.supplier_number, lab.names, wl.name, 'mvi-' || jc.source_batch_number))
    ))
    FROM public.job_cards jc
    LEFT JOIN public.suppliers          s  ON s.id  = jc.supplier_id
    LEFT JOIN public.workshop_locations wl ON wl.id = jc.location_id
    LEFT JOIN LATERAL (
        SELECT count(*) FILTER (WHERE i.status = 'Open') AS open_count, count(*) AS issue_count
        FROM   public.issues i WHERE i.job_card_id = jc.id
    ) iss ON true
    LEFT JOIN LATERAL (
        SELECT string_agg(DISTINCT u.name, ', ' ORDER BY u.name) AS names
        FROM   public.issues i
        JOIN   public.issue_labour il ON il.issue_id = i.id
        JOIN   public.users u ON u.id = il.technician_id
        WHERE  i.job_card_id = jc.id
    ) lab ON true
    WHERE (p_from IS NULL OR jc.created_at >= public.list_ist_day_start_utc(p_from))
      AND (p_to   IS NULL OR jc.created_at <  public.list_ist_day_start_utc(p_to + 1));
$function$;

CREATE OR REPLACE FUNCTION public.get_feedback_pending(p_query jsonb DEFAULT '{}'::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
    v_uid        uuid := auth.uid();
    v_role       text;
    v_sites      text[];
    v_site       text := nullif(btrim(coalesce(p_query->>'site', '')), '');
    v_older      boolean := coalesce((p_query->>'older')::boolean, false);
    v_count_only boolean := coalesce((p_query->>'count_only')::boolean, false);
    v_limit      integer := least(greatest(coalesce((p_query->>'limit')::integer, 10), 1), 50);
    v_after_at   timestamptz := (p_query->'after'->>'resolved_at')::timestamptz;
    v_after_id   uuid := (p_query->'after'->>'id')::uuid;
    v_cutoff     timestamptz := now() - interval '30 days';
    v_result     jsonb;
BEGIN
    SELECT u.role INTO v_role FROM users u WHERE u.id = v_uid AND u.is_active;

    IF v_role IS NULL OR v_role NOT IN ('supervisor', 'super_admin') THEN
        RAISE EXCEPTION 'Only supervisors and super admins can see feedback pending.'
            USING HINT = 'FEEDBACK_NOT_ALLOWED', ERRCODE = '42501';
    END IF;

    IF v_role = 'supervisor' THEN
        SELECT coalesce(array_agg(DISTINCT s.name), '{}') INTO v_sites
        FROM user_sites us JOIN sites s ON s.id = us.site_id
        WHERE us.user_id = v_uid;
    END IF;

    WITH pend AS (
        SELECT t.id, t.site, t.resolved_at, (t.resolved_at >= v_cutoff) AS recent
        FROM tickets t
        WHERE t.status = 'Resolved'
          AND (v_role = 'super_admin' OR t.site = ANY (v_sites))
          AND EXISTS (SELECT 1 FROM issues i
                      WHERE i.ticket_id = t.id AND i.status = 'Done' AND i.rating IS NULL)
          -- Nobody can rate an Unknown vehicle's work (assert_vehicle_assigned, MAIN-155).
          AND NOT EXISTS (SELECT 1 FROM vehicles v
                          WHERE v.registration_number = t.vehicle_number AND v.company = 'unknown')
    ),
    site_counts AS (
        SELECT site AS name,
               count(*) FILTER (WHERE recent)     AS recent,
               count(*) FILTER (WHERE NOT recent) AS older
        FROM pend GROUP BY site
    ),
    picked AS (
        SELECT * FROM pend WHERE v_site IS NULL OR site = v_site
    ),
    page AS (
        SELECT p.id, p.resolved_at
        FROM picked p
        WHERE NOT v_count_only
          AND p.recent = NOT v_older
          AND (v_after_at IS NULL OR (p.resolved_at, p.id) < (v_after_at, v_after_id))
        ORDER BY p.resolved_at DESC, p.id DESC
        LIMIT v_limit
    )
    SELECT jsonb_build_object(
        'recent_count', (SELECT count(*) FROM picked WHERE recent),
        'older_count',  (SELECT count(*) FROM picked WHERE NOT recent),
        'multi_site',   v_role = 'super_admin' OR coalesce(array_length(v_sites, 1), 0) > 1,
        'sites', coalesce((SELECT jsonb_agg(jsonb_build_object('name', name, 'recent', recent, 'older', older)
                                            ORDER BY name)
                           FROM site_counts), '[]'::jsonb),
        'cards', coalesce((
            SELECT jsonb_agg(jsonb_build_object(
                'id',             t.id,
                'ticket_number',  t.ticket_number,
                'site',           t.site,
                'vehicle_number', t.vehicle_number,
                -- tickets.created_at is timestamp without time zone holding UTC.
                'raised_at',      t.created_at AT TIME ZONE 'UTC',
                'resolved_at',    t.resolved_at,
                'source_batch_number', t.source_batch_number,
                'issues', coalesce((
                    SELECT jsonb_agg(jsonb_build_object(
                        'id',             i.id,
                        'issue_number',   i.issue_number,
                        'category',       i.category,
                        'severity',       i.severity,
                        'description',    i.description,
                        'status',         i.status,
                        'completed_at',   i.completed_at,
                        'rating',         i.rating,
                        'rating_remarks', i.rating_remarks,
                        'rated_by_name',  i.rated_by_name,
                        'work_type',      jc.type,
                        'supplier', CASE WHEN jc.type = 'Outsource' AND s.id IS NOT NULL
                                         THEN jsonb_build_object('supplier_number', s.supplier_number,
                                                                 'name', s.entity_name) END,
                        'technicians', coalesce((
                            SELECT jsonb_agg(jsonb_build_object('name', u.name, 'trade', u.role)
                                             ORDER BY u.name)
                            FROM issue_labour l JOIN users u ON u.id = l.technician_id
                            WHERE l.issue_id = i.id), '[]'::jsonb),
                        -- Spares on an in-house card; on an outsourced card the invoice's Part
                        -- lines (mirrored here by sync_invoice_part_lines, MAIN-216) and any part
                        -- added before MAIN-214.
                        'parts', coalesce((
                            SELECT jsonb_agg(jsonb_build_object('part_code', pt.part_code, 'name', pt.name,
                                                                'quantity', ip.quantity_used, 'unit', pt.unit)
                                             ORDER BY ip.added_at, ip.id)
                            FROM issue_parts ip JOIN parts pt ON pt.id = ip.part_id
                            WHERE ip.issue_id = i.id), '[]'::jsonb)
                    ) ORDER BY i.created_at, i.issue_number)
                    FROM issues i
                    LEFT JOIN job_cards jc ON jc.id = i.job_card_id
                    LEFT JOIN suppliers s  ON s.id = jc.supplier_id
                    WHERE i.ticket_id = t.id), '[]'::jsonb)
            ) ORDER BY pg.resolved_at DESC, pg.id DESC)
            FROM page pg JOIN tickets t ON t.id = pg.id), '[]'::jsonb)
    ) INTO v_result;

    RETURN v_result;
END;
$function$;

CREATE OR REPLACE FUNCTION public.maintenance_cost_lines(p_filters jsonb DEFAULT '{}'::jsonb)
 RETURNS TABLE(line_id text, kind text, cost_date date, vehicle_number text, company text, hub text, site text, category text, split_count integer, amount numeric, hours numeric, price_missing boolean, awaiting_finance boolean, job_card_id uuid, job_card_number integer, job_card_status text, job_card_type text, job_card_odometer integer, batch_number integer, work_type text, work_type_other text, part_name text, quantity numeric, unit text, part_code integer)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
               -- MAIN-223: the category of the issue the line raised, when it has one.
               (SELECT i.category::text FROM public.issues i WHERE i.source_batch_line_id = bsv.id LIMIT 1),
               NULL::integer,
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
        v_fields := array['supplier_id', 'invoice_url', 'billed_to', 'status', 'cancel_reason'];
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

-- Restore is removed (MAIN-223): Cancel deletes what the invoice raised, so there is
-- nothing to restore. A mistaken cancel is undone by recording the invoice again.
DROP FUNCTION public.restore_batch_service_invoice(uuid, jsonb);

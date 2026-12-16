-- MAIN-235 follow-up: raise_batch_work's loop over vehicle lines still needing a work item
-- read them into a plain record, which batch_row_issue_text / batch_row_category (taking a
-- batch_service_vehicles row) refused ("cannot cast type record to batch_service_vehicles")
-- whenever a new vehicle was saved. The loop variable is now that row type.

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
    -- A row of the vehicle lines, so batch_row_issue_text and batch_row_category take it.
    l          batch_service_vehicles%ROWTYPE;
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

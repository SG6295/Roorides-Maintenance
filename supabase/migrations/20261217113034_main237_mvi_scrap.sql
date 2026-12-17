-- MAIN-237 (Part 2c of MVI bill lines, scrap, TDS and exports)

-- MAIN-237: a multi-vehicle invoice's Part bill items are copied onto each vehicle's raised
-- job card (one issue_parts row per bill line per vehicle, never touching stock — the card
-- is outsourced), and their scrap is decided on the invoice page, in the same save.

-- One bill line now lands on several vehicles' work items, so the line id is unique per
-- work item rather than across the table. A job card's own invoice lines still have one
-- work item each.
DROP INDEX IF EXISTS public.issue_parts_invoice_line_id_key;
CREATE UNIQUE INDEX issue_parts_invoice_line_id_key
    ON public.issue_parts USING btree (invoice_line_id, issue_id)
    WHERE (invoice_line_id IS NOT NULL);

-- How a status reads in a message.
CREATE OR REPLACE FUNCTION public.scrap_status_words(p_status text) RETURNS text
    LANGUAGE sql IMMUTABLE
    AS $$
    SELECT CASE p_status
        WHEN 'sold'                   THEN 'sold'
        WHEN 'written_off'            THEN 'written off'
        WHEN 'sent_for_refurbishment' THEN 'sent for refurbishment'
        WHEN 'refurbished'            THEN 'refurbished'
        ELSE replace(p_status, '_', ' ') END
$$;

-- "PRT-22 · 7.50 tube from KA51AB4346 (JC-4607)" for a copied part.
CREATE OR REPLACE FUNCTION public.batch_part_ref(p_issue_part_id uuid) RETURNS text
    LANGUAGE sql STABLE
    SET search_path TO 'public'
    AS $$
    SELECT format('%s from %s (JC-%s)', public.part_label(p.id, p.name), jc.vehicle_number, jc.job_card_number)
    FROM   public.issue_parts ip
    JOIN   public.parts p      ON p.id = ip.part_id
    JOIN   public.issues i     ON i.id = ip.issue_id
    JOIN   public.job_cards jc ON jc.id = i.job_card_id
    WHERE  ip.id = p_issue_part_id
$$;

-- Removes a copied part's scrap decision: the scrap still in storage and the excluded
-- record are deleted (a kept row would stop its work item or job card from ever being
-- deleted), each logged in audit_logs. Refuses, with p_why as the ending, once the scrap
-- has been sold, written off or refurbished.
CREATE OR REPLACE FUNCTION public.clear_batch_part_scrap(p_issue_part_id uuid, p_why text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
    v_block jsonb := public.get_blocking_scrap_for_issue_part(p_issue_part_id);
    r       record;
BEGIN
    IF v_block IS NOT NULL THEN
        RAISE EXCEPTION 'The scrap of % has been %, so %',
            public.batch_part_ref(p_issue_part_id), public.scrap_status_words(v_block->>'status'), p_why
            USING HINT = 'SCRAP_BLOCKS_LINE', DETAIL = v_block::text;
    END IF;

    FOR r IN DELETE FROM public.scrap_inventory
             WHERE source_issue_part_id = p_issue_part_id
             RETURNING id, status, quantity_snapshot, source_job_card_id
    LOOP
        INSERT INTO public.audit_logs (table_name, record_id, action, old_data, performed_by)
        VALUES ('scrap_inventory', r.id, 'DELETE',
                jsonb_build_object('status', r.status, 'quantity', r.quantity_snapshot,
                                   'source_job_card_id', r.source_job_card_id, 'reason', 'MAIN-237: its multi-vehicle invoice line changed'),
                auth.uid());
    END LOOP;

    FOR r IN DELETE FROM public.scrap_excluded_parts
             WHERE source_issue_part_id = p_issue_part_id
             RETURNING id, reason, quantity_snapshot, source_job_card_id
    LOOP
        INSERT INTO public.audit_logs (table_name, record_id, action, old_data, performed_by)
        VALUES ('scrap_excluded_parts', r.id, 'DELETE',
                jsonb_build_object('reason', r.reason, 'quantity', r.quantity_snapshot,
                                   'source_job_card_id', r.source_job_card_id),
                auth.uid());
    END LOOP;
END;
$$;

-- The copies a save wants: one per Part bill line per vehicle with a quantity, on that
-- vehicle's raised work item. Quantities are kept to the paisa-style 2 decimals of
-- issue_parts, as a job card's own invoice lines are (MAIN-216).
CREATE OR REPLACE FUNCTION public.batch_wanted_parts(p_batch_id uuid)
    RETURNS TABLE(line_id uuid, vehicle_line_id uuid, part_id uuid, quantity numeric)
    LANGUAGE sql STABLE
    SET search_path TO 'public'
    AS $$
    SELECT (l->>'id')::uuid, q.key::uuid, (l->>'part_id')::uuid,
           greatest(round(q.value::numeric, 2), 0.01)
    FROM   public.outsource_invoices oi
    CROSS  JOIN LATERAL jsonb_array_elements(coalesce(oi.invoice_lines, '[]'::jsonb)) l
    CROSS  JOIN LATERAL jsonb_each_text(CASE WHEN jsonb_typeof(l->'vehicle_qty') = 'object'
                                             THEN l->'vehicle_qty' ELSE '{}'::jsonb END) q
    WHERE  oi.batch_service_id = p_batch_id
      AND  l->>'type' = 'part'
      AND  nullif(l->>'id', '') IS NOT NULL
      AND  nullif(l->>'part_id', '') IS NOT NULL
      AND  q.value ~ '^[0-9]+(\.[0-9]+)?$'
      AND  q.value::numeric > 0
$$;

-- (A) Before raise_batch_work: every copied part that no longer matches its bill line and
-- vehicle (quantity, part, bill line, vehicle or site changed, vehicle taken off) loses
-- its scrap decision and goes — refused once its scrap has moved on. Runs after the
-- vehicle lines and the invoice's lines are written.
CREATE OR REPLACE FUNCTION public.release_batch_parts(p_batch_id uuid) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
    r      record;
    v_why  text;
    v_prev text := coalesce(current_setting('app.batch_raising', true), 'off');
BEGIN
    PERFORM set_config('app.batch_raising', 'on', true);
    FOR r IN
        SELECT ip.id, ip.quantity_used, p.unit, bsv.id AS line_exists,
               (bsv.vehicle_number IS DISTINCT FROM t.vehicle_number OR bsv.site IS DISTINCT FROM t.site) AS moved,
               bsv.site IS DISTINCT FROM t.site AND bsv.vehicle_number = t.vehicle_number AS site_changed,
               t.vehicle_number,
               w.line_id IS NOT NULL AS bill_line_same_part,
               EXISTS (SELECT 1 FROM public.batch_wanted_parts(p_batch_id) x WHERE x.line_id = ip.invoice_line_id) AS bill_line_exists,
               w.quantity AS want_qty
        FROM   public.issue_parts ip
        JOIN   public.issues i  ON i.id = ip.issue_id
        JOIN   public.tickets t ON t.id = i.ticket_id
        JOIN   public.parts p   ON p.id = ip.part_id
        LEFT   JOIN public.batch_service_vehicles bsv
               ON bsv.id = i.source_batch_line_id AND bsv.batch_service_id = p_batch_id
        LEFT   JOIN public.batch_wanted_parts(p_batch_id) w
               ON w.line_id = ip.invoice_line_id AND w.vehicle_line_id = i.source_batch_line_id AND w.part_id = ip.part_id
        WHERE  t.source_batch_service_id = p_batch_id
          AND  ip.invoice_line_id IS NOT NULL
    LOOP
        CONTINUE WHEN r.line_exists IS NOT NULL AND NOT r.moved AND r.want_qty = r.quantity_used;

        v_why := CASE
            WHEN r.line_exists IS NULL THEN format('%s can''t be taken off the invoice.', r.vehicle_number)
            WHEN r.site_changed        THEN format('%s''s site can''t change.', r.vehicle_number)
            WHEN r.moved               THEN format('%s can''t be taken off the invoice.', r.vehicle_number)
            WHEN NOT r.bill_line_same_part AND r.bill_line_exists THEN
                 -- the line is there with another part, or without this vehicle
                 CASE WHEN EXISTS (SELECT 1 FROM public.batch_wanted_parts(p_batch_id) x
                                   JOIN public.issue_parts ip2 ON ip2.id = r.id
                                   WHERE x.line_id = ip2.invoice_line_id AND x.part_id <> ip2.part_id)
                      THEN 'the part on this bill item can''t change.'
                      ELSE format('its quantity can''t change. Put it back to %s %s.', trim_scale(r.quantity_used), coalesce(r.unit, '')) END
            WHEN NOT r.bill_line_exists THEN 'its bill item can''t be removed.'
            ELSE format('its quantity can''t change. Put it back to %s %s.', trim_scale(r.quantity_used), coalesce(r.unit, ''))
        END;

        PERFORM public.clear_batch_part_scrap(r.id, v_why);
        DELETE FROM public.issue_parts WHERE id = r.id;
    END LOOP;
    PERFORM set_config('app.batch_raising', v_prev, true);
END;
$$;

-- (B) After raise_batch_work: the missing copies are added, the decisions sent from the
-- page (p_decisions: [{line_id, vehicle, action, exclusion_reason, exclusion_notes,
-- from_default, outsource_disposition, outsource_credit_amount, set_as_default,
-- clear_default}]) are recorded as close_job_card_with_scrap records them, and the save is
-- refused while any copy has no decision. Returns the part default changes.
CREATE OR REPLACE FUNCTION public.decide_batch_parts(p_batch_id uuid, p_decisions jsonb) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
    d          jsonb;
    r          record;
    v_ip       uuid;
    v_action   text;
    v_new_id   uuid;
    v_same     boolean;
    v_left     text;
    v_conflict uuid[];
    v_part     record;
    v_changes  jsonb := '[]'::jsonb;
    v_prev     text := coalesce(current_setting('app.batch_raising', true), 'off');
    -- The page sends an array; anything else (none sent, a JSON null) means no decisions.
    v_dec      jsonb := CASE WHEN jsonb_typeof(p_decisions) = 'array' THEN p_decisions ELSE '[]'::jsonb END;
BEGIN
    PERFORM set_config('app.batch_raising', 'on', true);

    INSERT INTO public.issue_parts (issue_id, part_id, quantity_used, added_by, invoice_line_id)
    SELECT i.id, w.part_id, w.quantity, auth.uid(), w.line_id
    FROM   public.batch_wanted_parts(p_batch_id) w
    JOIN   public.issues i  ON i.source_batch_line_id = w.vehicle_line_id
    JOIN   public.tickets t ON t.id = i.ticket_id AND t.source_batch_service_id = p_batch_id
    WHERE  NOT EXISTS (SELECT 1 FROM public.issue_parts ip
                       WHERE ip.invoice_line_id = w.line_id AND ip.issue_id = i.id);

    -- Part defaults may not disagree within one save (as at job card closure).
    SELECT array_agg(part_id) INTO v_conflict FROM (
        SELECT ip.part_id
        FROM   jsonb_array_elements(v_dec) x
        JOIN   public.issues i ON i.source_batch_line_id = nullif(x->>'vehicle', '')::uuid
        JOIN   public.issue_parts ip ON ip.issue_id = i.id AND ip.invoice_line_id = nullif(x->>'line_id', '')::uuid
        WHERE  coalesce((x->>'set_as_default')::boolean, false) OR coalesce((x->>'clear_default')::boolean, false)
        GROUP  BY ip.part_id
        HAVING count(DISTINCT CASE WHEN coalesce((x->>'set_as_default')::boolean, false)
                                   THEN 'set:' || (x->>'exclusion_reason') ELSE 'clear' END) > 1) c;
    IF v_conflict IS NOT NULL THEN
        RAISE EXCEPTION 'The same part was given two different default instructions in one save.'
            USING HINT = 'CONFLICTING_PART_DEFAULTS';
    END IF;

    FOR d IN SELECT * FROM jsonb_array_elements(v_dec) LOOP
        SELECT ip.id INTO v_ip
        FROM   public.issues i
        JOIN   public.tickets t ON t.id = i.ticket_id AND t.source_batch_service_id = p_batch_id
        JOIN   public.issue_parts ip ON ip.issue_id = i.id AND ip.invoice_line_id = nullif(d->>'line_id', '')::uuid
        WHERE  i.source_batch_line_id = nullif(d->>'vehicle', '')::uuid;
        IF v_ip IS NULL THEN
            RAISE EXCEPTION 'The parts on this invoice changed while you were deciding their scrap. Reload the page and try again.'
                USING HINT = 'SCRAP_DECISION_UNKNOWN';
        END IF;

        v_action := d->>'action';
        IF v_action NOT IN ('scrap', 'exclude') THEN
            RAISE EXCEPTION 'Decide the scrap of % before saving.', public.batch_part_ref(v_ip) USING HINT = 'SCRAP_DECISION_REQUIRED';
        END IF;
        IF v_action = 'exclude' AND coalesce(d->>'exclusion_reason', '') NOT IN ('consumable', 'destroyed_on_removal', 'retained_by_vendor', 'other') THEN
            RAISE EXCEPTION 'Pick why the scrap of % is excluded.', public.batch_part_ref(v_ip) USING HINT = 'MISSING_EXCLUSION_REASON';
        END IF;
        IF v_action = 'exclude' AND d->>'exclusion_reason' = 'other' AND btrim(coalesce(d->>'exclusion_notes', '')) = '' THEN
            RAISE EXCEPTION 'Say why the scrap of % is excluded — a note is needed for "Other".', public.batch_part_ref(v_ip) USING HINT = 'MISSING_EXCLUSION_NOTES';
        END IF;
        IF v_action = 'scrap' AND coalesce(d->>'outsource_disposition', '') NOT IN ('returned_to_nvs', 'retained_by_vendor', 'retained_by_vendor_with_credit') THEN
            RAISE EXCEPTION 'Pick what happened to the old part of %: returned to NVS, or kept by the vendor.', public.batch_part_ref(v_ip) USING HINT = 'MISSING_DISPOSITION';
        END IF;
        IF v_action = 'scrap' AND d->>'outsource_disposition' = 'retained_by_vendor_with_credit'
           AND NOT (CASE WHEN coalesce(d->>'outsource_credit_amount', '') ~ '^[0-9]{1,8}(\.[0-9]{1,2})?$'
                         THEN (d->>'outsource_credit_amount')::numeric > 0 ELSE false END) THEN
            RAISE EXCEPTION 'Enter the vendor credit amount for %.', public.batch_part_ref(v_ip) USING HINT = 'INVALID_CREDIT_AMOUNT';
        END IF;
        IF coalesce((d->>'set_as_default')::boolean, false)
           AND (v_action <> 'exclude' OR d->>'exclusion_reason' NOT IN ('consumable', 'destroyed_on_removal')) THEN
            RAISE EXCEPTION 'A part default can only be set on an excluded part, with reason "Consumable" or "Destroyed on removal".'
                USING HINT = 'INVALID_DEFAULT_REASON';
        END IF;

        -- The same decision as saved changes nothing.
        SELECT CASE WHEN v_action = 'scrap' THEN EXISTS (
                        SELECT 1 FROM public.scrap_inventory si
                        WHERE si.source_issue_part_id = v_ip AND si.status = 'in_storage'
                          AND si.outsource_part_disposition_snapshot::text = d->>'outsource_disposition'
                          AND si.outsource_vendor_credit_amount_snapshot IS NOT DISTINCT FROM
                              CASE WHEN d->>'outsource_disposition' = 'retained_by_vendor_with_credit'
                                   THEN (d->>'outsource_credit_amount')::numeric END)
                    ELSE EXISTS (
                        SELECT 1 FROM public.scrap_excluded_parts se
                        WHERE se.source_issue_part_id = v_ip AND se.reason::text = d->>'exclusion_reason'
                          AND coalesce(se.notes, '') = btrim(coalesce(d->>'exclusion_notes', ''))) END
        INTO v_same;

        IF NOT v_same THEN
            PERFORM public.clear_batch_part_scrap(v_ip, 'its scrap decision can''t change.');

            IF v_action = 'scrap' THEN
                UPDATE public.issue_parts
                SET    outsource_part_disposition     = (d->>'outsource_disposition')::public.outsource_part_disposition,
                       outsource_vendor_credit_amount = CASE WHEN d->>'outsource_disposition' = 'retained_by_vendor_with_credit'
                                                             THEN (d->>'outsource_credit_amount')::numeric END
                WHERE  id = v_ip;

                INSERT INTO public.scrap_inventory (
                    source_ticket_id, source_job_card_id, source_issue_id, source_issue_part_id, source_vehicle_number,
                    part_id_snapshot, part_name_snapshot, part_number_snapshot, quantity_snapshot, unit_snapshot, status,
                    outsource_part_disposition_snapshot, outsource_vendor_credit_amount_snapshot, created_by)
                SELECT i.ticket_id, jc.id, ip.issue_id, ip.id, jc.vehicle_number,
                       p.id, p.name, p.part_number, ip.quantity_used, coalesce(p.unit, ''), 'in_storage',
                       ip.outsource_part_disposition, ip.outsource_vendor_credit_amount, auth.uid()
                FROM   public.issue_parts ip
                JOIN   public.issues i     ON i.id = ip.issue_id
                JOIN   public.job_cards jc ON jc.id = i.job_card_id
                JOIN   public.parts p      ON p.id = ip.part_id
                WHERE  ip.id = v_ip
                RETURNING id INTO v_new_id;

                INSERT INTO public.audit_logs (table_name, record_id, action, new_data, performed_by)
                SELECT 'scrap_inventory', v_new_id, 'INSERT',
                       jsonb_build_object('id', v_new_id, 'source_job_card_id', si.source_job_card_id, 'status', 'in_storage',
                                          'source_batch_service_id', p_batch_id),
                       auth.uid()
                FROM   public.scrap_inventory si WHERE si.id = v_new_id;
            ELSE
                UPDATE public.issue_parts
                SET    outsource_part_disposition = NULL, outsource_vendor_credit_amount = NULL
                WHERE  id = v_ip AND outsource_part_disposition IS NOT NULL;

                INSERT INTO public.scrap_excluded_parts (
                    source_job_card_id, source_issue_id, source_issue_part_id, part_id_snapshot, part_name_snapshot,
                    quantity_snapshot, reason, notes, from_part_default, excluded_by)
                SELECT jc.id, ip.issue_id, ip.id, p.id, p.name, ip.quantity_used,
                       (d->>'exclusion_reason')::public.scrap_exclusion_reason,
                       nullif(btrim(coalesce(d->>'exclusion_notes', '')), ''),
                       coalesce((d->>'from_default')::boolean, false), auth.uid()
                FROM   public.issue_parts ip
                JOIN   public.issues i     ON i.id = ip.issue_id
                JOIN   public.job_cards jc ON jc.id = i.job_card_id
                JOIN   public.parts p      ON p.id = ip.part_id
                WHERE  ip.id = v_ip
                RETURNING id INTO v_new_id;

                INSERT INTO public.audit_logs (table_name, record_id, action, new_data, performed_by)
                VALUES ('scrap_excluded_parts', v_new_id, 'INSERT',
                        jsonb_build_object('id', v_new_id, 'source_batch_service_id', p_batch_id), auth.uid());
            END IF;
        END IF;
    END LOOP;

    -- Part defaults, inside the save (as at job card closure).
    FOR r IN
        SELECT DISTINCT ip.part_id,
               coalesce((x->>'set_as_default')::boolean, false) AS set_default,
               CASE WHEN coalesce((x->>'set_as_default')::boolean, false)
                    THEN (x->>'exclusion_reason')::public.scrap_exclusion_reason END AS reason
        FROM   jsonb_array_elements(v_dec) x
        JOIN   public.issues i ON i.source_batch_line_id = nullif(x->>'vehicle', '')::uuid
        JOIN   public.issue_parts ip ON ip.issue_id = i.id AND ip.invoice_line_id = nullif(x->>'line_id', '')::uuid
        WHERE  coalesce((x->>'set_as_default')::boolean, false) OR coalesce((x->>'clear_default')::boolean, false)
    LOOP
        SELECT public.part_label(p.id, p.name) AS label, p.default_exclude_from_scrap AS flag, p.default_exclusion_reason AS reason
        INTO   v_part FROM public.parts p WHERE p.id = r.part_id;
        CONTINUE WHEN v_part.flag IS NOT DISTINCT FROM r.set_default AND v_part.reason IS NOT DISTINCT FROM r.reason;

        UPDATE public.parts
        SET    default_exclude_from_scrap = r.set_default, default_exclusion_reason = r.reason
        WHERE  id = r.part_id;

        INSERT INTO public.audit_logs (table_name, record_id, action, old_data, new_data, changed_fields, performed_by)
        VALUES ('parts', r.part_id, 'UPDATE',
                jsonb_build_object('default_exclude_from_scrap', v_part.flag, 'default_exclusion_reason', v_part.reason),
                jsonb_build_object('default_exclude_from_scrap', r.set_default, 'default_exclusion_reason', r.reason,
                                   'source_batch_service_id', p_batch_id),
                ARRAY['default_exclude_from_scrap', 'default_exclusion_reason'], auth.uid());

        v_changes := v_changes || jsonb_build_object('part_id', r.part_id, 'part_name', v_part.label,
                                                      'new_exclude', r.set_default, 'new_reason', r.reason);
    END LOOP;

    -- Nothing is saved while a copied part has no decision.
    SELECT public.batch_part_ref(ip.id) INTO v_left
    FROM   public.issue_parts ip
    JOIN   public.issues i  ON i.id = ip.issue_id
    JOIN   public.tickets t ON t.id = i.ticket_id AND t.source_batch_service_id = p_batch_id
    WHERE  ip.invoice_line_id IS NOT NULL
      AND  NOT EXISTS (SELECT 1 FROM public.scrap_inventory si WHERE si.source_issue_part_id = ip.id AND si.status <> 'reversed')
      AND  NOT EXISTS (SELECT 1 FROM public.scrap_excluded_parts se WHERE se.source_issue_part_id = ip.id)
    ORDER  BY 1
    LIMIT  1;
    IF v_left IS NOT NULL THEN
        RAISE EXCEPTION 'Decide the scrap of % before saving.', v_left USING HINT = 'SCRAP_DECISION_REQUIRED';
    END IF;

    PERFORM set_config('app.batch_raising', v_prev, true);
    RETURN v_changes;
END;
$$;

-- The page's Scrap block: every copied part on the invoice's raised job cards, with its
-- decision and where its scrap is now. Exec, super admin and finance.
CREATE OR REPLACE FUNCTION public.get_batch_scrap(p_batch_id uuid) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
BEGIN
    IF NOT (public.is_maintenance_exec() OR public.is_finance()) THEN
        RAISE EXCEPTION 'Only maintenance and finance can see this.' USING HINT = 'UNAUTHORIZED';
    END IF;

    RETURN coalesce((
        SELECT jsonb_agg(jsonb_build_object(
                   'issue_part_id',  ip.id,
                   'line_id',        ip.invoice_line_id,
                   'vehicle',        i.source_batch_line_id,
                   'vehicle_number', jc.vehicle_number,
                   'job_card_number', jc.job_card_number,
                   'part_id',        p.id,
                   'part_code',      p.part_code,
                   'part_name',      p.name,
                   'unit',           p.unit,
                   'quantity',       ip.quantity_used,
                   'workshop',       wl.name,
                   'scrap', (SELECT jsonb_build_object('status', si.status,
                                                       'disposition', si.outsource_part_disposition_snapshot,
                                                       'credit', si.outsource_vendor_credit_amount_snapshot,
                                                       'workshop', swl.name)
                             FROM   public.scrap_inventory si
                             LEFT   JOIN public.workshop_locations swl ON swl.id = si.location_id
                             WHERE  si.source_issue_part_id = ip.id AND si.status <> 'reversed'
                             ORDER  BY CASE WHEN si.status = 'in_storage' THEN 1 ELSE 0 END, si.created_at DESC
                             LIMIT  1),
                   'excluded', (SELECT jsonb_build_object('reason', se.reason, 'notes', se.notes, 'from_default', se.from_part_default)
                                FROM   public.scrap_excluded_parts se
                                WHERE  se.source_issue_part_id = ip.id
                                ORDER  BY se.excluded_at DESC LIMIT 1))
                 ORDER BY p.part_code, jc.vehicle_number)
        FROM   public.issue_parts ip
        JOIN   public.issues i     ON i.id = ip.issue_id
        JOIN   public.tickets t    ON t.id = i.ticket_id AND t.source_batch_service_id = p_batch_id
        JOIN   public.job_cards jc ON jc.id = i.job_card_id
        JOIN   public.parts p      ON p.id = ip.part_id
        LEFT   JOIN public.workshop_locations wl ON wl.id = jc.location_id
        WHERE  ip.invoice_line_id IS NOT NULL), '[]'::jsonb);
END;
$$;

-- Parts on a raised job card come only from its invoice's save (MAIN-237).
CREATE OR REPLACE FUNCTION public.guard_raised_job_card_parts() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public'
    AS $$
DECLARE
    v_card job_cards%ROWTYPE;
BEGIN
    IF auth.uid() IS NULL OR current_setting('app.batch_raising', true) = 'on' THEN
        RETURN COALESCE(NEW, OLD);
    END IF;

    SELECT jc.* INTO v_card
    FROM   issues i JOIN job_cards jc ON jc.id = i.job_card_id
    WHERE  i.id = COALESCE(NEW.issue_id, OLD.issue_id);

    IF v_card.source_batch_service_id IS NOT NULL THEN
        RAISE EXCEPTION 'Job card % was raised from multi-vehicle invoice MVI-% — correct its parts and their scrap there.',
                        v_card.job_card_number, v_card.source_batch_number
            USING HINT = 'RAISED_FROM_INVOICE';
    END IF;
    RETURN COALESCE(NEW, OLD);
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_raised_job_card_parts ON public.issue_parts;
CREATE TRIGGER trg_guard_raised_job_card_parts BEFORE INSERT OR DELETE OR UPDATE ON public.issue_parts
    FOR EACH ROW EXECUTE FUNCTION public.guard_raised_job_card_parts();

REVOKE ALL ON FUNCTION public.scrap_status_words(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.batch_part_ref(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.clear_batch_part_scrap(uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.batch_wanted_parts(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.release_batch_parts(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.decide_batch_parts(uuid, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.get_batch_scrap(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_batch_scrap(uuid) TO authenticated;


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
    -- MAIN-237: copied parts whose bill line or vehicle changed lose their scrap decision
    -- first (refused once that scrap has moved on), so the work items can follow.
    PERFORM public.release_batch_parts(v_batch_id);

    PERFORM public.raise_batch_work(v_batch_id);

    -- MAIN-237: each vehicle's share of every Part bill item is copied onto its raised work
    -- item and its scrap recorded from the page's decisions; nothing is saved while one is
    -- undecided.
    PERFORM public.decide_batch_parts(v_batch_id, p_invoice->'scrap_decisions');

    IF v_resubmit THEN
        PERFORM public.complete_invoice_resubmission(v_invoice_id, v_before, p_invoice->>'resubmit_note');
        PERFORM set_config('app.invoice_resubmission', 'off', true);
    END IF;

    RETURN v_batch_id;
END;
$_$;


CREATE OR REPLACE FUNCTION public.cancel_batch_service_invoice(p_batch_id uuid, p_reason text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
    v_invoice_id uuid;
    v_status     text;
    v_rated      uuid[];
    v_block      record;
    r            record;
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

    -- MAIN-237: scrap from the raised job cards that has been sold, written off or
    -- refurbished stops the cancel; scrap still in storage and excluded records go with them.
    SELECT si.id, si.status,
           format('%s from %s (JC-%s)', public.part_label(si.part_id_snapshot, si.part_name_snapshot),
                  jc.vehicle_number, jc.job_card_number) AS ref
    INTO   v_block
    FROM   public.scrap_inventory si
    JOIN   public.job_cards jc ON jc.id = si.source_job_card_id
    WHERE  jc.source_batch_service_id = p_batch_id
      AND  si.status IN ('sold', 'written_off', 'refurbished', 'sent_for_refurbishment')
    ORDER  BY jc.vehicle_number
    LIMIT  1;
    IF v_block.id IS NOT NULL THEN
        RAISE EXCEPTION '%', json_build_object(
            'error_code',    'SCRAP_BLOCKS_CANCEL',
            'error_message', format('MVI-%s can''t be cancelled: the scrap of %s has been %s.',
                                    (SELECT batch_number FROM public.batch_services WHERE id = p_batch_id),
                                    v_block.ref, public.scrap_status_words(v_block.status::text))
        )::text;
    END IF;

    FOR r IN DELETE FROM public.scrap_inventory si
             USING public.job_cards jc
             WHERE jc.id = si.source_job_card_id AND jc.source_batch_service_id = p_batch_id
             RETURNING si.id, si.status, si.quantity_snapshot, si.source_job_card_id
    LOOP
        INSERT INTO public.audit_logs (table_name, record_id, action, old_data, performed_by)
        VALUES ('scrap_inventory', r.id, 'DELETE',
                jsonb_build_object('status', r.status, 'quantity', r.quantity_snapshot, 'source_job_card_id', r.source_job_card_id,
                                   'reason', 'MAIN-237: its multi-vehicle invoice was cancelled'),
                auth.uid());
    END LOOP;
    DELETE FROM public.scrap_excluded_parts se
    USING  public.job_cards jc
    WHERE  jc.id = se.source_job_card_id AND jc.source_batch_service_id = p_batch_id;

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

    -- MAIN-237: a job card raised from a multi-vehicle invoice has its parts' scrap decided
    -- on the invoice, in the invoice's save.
    IF v_job_card.source_batch_service_id IS NOT NULL THEN
        RAISE EXCEPTION '%', json_build_object(
            'error_code',    'RAISED_FROM_INVOICE',
            'error_message', format('Job card %s was raised from multi-vehicle invoice MVI-%s — decide its scrap there.',
                                    v_job_card.job_card_number, v_job_card.source_batch_number),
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


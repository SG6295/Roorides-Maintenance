-- MAIN-225: the ticket page shows its job cards and who made each change to every role that
-- may read the ticket, and a job card's Value says where it comes from.
--
-- Supervisors can read no job_cards row and no other user's users row, so the ticket page
-- read both through embeds that came back empty for them. Two shared, non-client helpers now
-- hold the rules once:
--   user_names(ids)                  -- people's names only (no role, email or contact)
--   ticket_job_card_summary(ticket)  -- the supervisor-safe summary of a ticket's job cards:
--                                       no value, invoice, amounts, prices, hours, odometer
--                                       or remarks, for anyone
-- and the ticket page reads them through get_ticket_job_cards / get_ticket_history, which first
-- check can_read_ticket (the tickets SELECT policies' rule). get_feedback_pending builds its
-- per-issue work from the summary, and get_outsource_invoice_history and the summary take
-- names from user_names — outputs unchanged (compared before/after on staging).
-- No new tables and no row-level security change.

-- ── Names ────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.user_names(p_ids uuid[])
RETURNS TABLE(id uuid, name text)
LANGUAGE sql STABLE
SET search_path TO 'public'
AS $$
    SELECT u.id, u.name FROM public.users u WHERE u.id = ANY (p_ids);
$$;

COMMENT ON FUNCTION public.user_names(uuid[]) IS
    'MAIN-225: names only, for definer functions that show who did something. Not callable by the app.';

REVOKE ALL ON FUNCTION public.user_names(uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.user_names(uuid[]) TO service_role;

-- ── Who may read a ticket ────────────────────────────────────────────────────
-- The same rule as the tickets SELECT policies: exec and super_admin (is_maintenance_exec),
-- finance, and a supervisor for tickets at their user_sites sites.
CREATE OR REPLACE FUNCTION public.can_read_ticket(p_ticket_id uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $$
    SELECT EXISTS (
        SELECT 1 FROM public.tickets t
        WHERE t.id = p_ticket_id
          AND (public.is_maintenance_exec()
               OR public.is_finance()
               OR (EXISTS (SELECT 1 FROM public.users u WHERE u.id = auth.uid() AND u.role = 'supervisor')
                   AND t.site IN (SELECT s.name FROM public.user_sites us JOIN public.sites s ON s.id = us.site_id
                                  WHERE us.user_id = auth.uid())))
    );
$$;

REVOKE ALL ON FUNCTION public.can_read_ticket(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.can_read_ticket(uuid) TO service_role;

-- ── The supervisor-safe job card summary ─────────────────────────────────────
-- One entry per job card holding an issue of the ticket, with only that ticket's issues.
-- Technicians come with their trade; parts are code, name, quantity and unit — spares on an
-- in-house card, an outsourced card's invoice Part lines (mirrored into issue_parts by
-- sync_invoice_part_lines, MAIN-216) and any part added before MAIN-214.
-- Checks nothing itself: its callers decide who may see the ticket.
CREATE OR REPLACE FUNCTION public.ticket_job_card_summary(p_ticket_id uuid)
RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $$
    WITH iss AS (
        SELECT i.id, i.issue_number, i.description, i.category, i.created_at, i.job_card_id,
               coalesce((
                   SELECT jsonb_agg(jsonb_build_object('name', n.name, 'trade', u.role) ORDER BY n.name)
                   FROM   public.issue_labour l
                   JOIN   public.users u ON u.id = l.technician_id
                   JOIN   public.user_names(ARRAY(SELECT l2.technician_id FROM public.issue_labour l2
                                                  WHERE l2.issue_id = i.id)) n ON n.id = l.technician_id
                   WHERE  l.issue_id = i.id), '[]'::jsonb) AS technicians,
               coalesce((
                   SELECT jsonb_agg(jsonb_build_object('part_code', pt.part_code, 'name', pt.name,
                                                       'quantity', ip.quantity_used, 'unit', pt.unit)
                                    ORDER BY ip.added_at, ip.id)
                   FROM   public.issue_parts ip JOIN public.parts pt ON pt.id = ip.part_id
                   WHERE  ip.issue_id = i.id), '[]'::jsonb) AS parts
        FROM   public.issues i
        WHERE  i.ticket_id = p_ticket_id AND i.job_card_id IS NOT NULL
    )
    SELECT coalesce(jsonb_agg(jsonb_build_object(
        'id',              jc.id,
        'job_card_number', jc.job_card_number,
        'type',            jc.type,
        'status',          jc.status,
        -- job_cards.created_at / completed_at are timestamp without time zone holding UTC.
        'opened_at',       jc.created_at AT TIME ZONE 'UTC',
        'completed_at',    jc.completed_at AT TIME ZONE 'UTC',
        'workshop',        wl.name,
        'supplier', CASE WHEN jc.type = 'Outsource' AND s.id IS NOT NULL
                         THEN jsonb_build_object('supplier_number', s.supplier_number, 'name', s.entity_name) END,
        'technicians', coalesce((
            SELECT jsonb_agg(t ORDER BY t->>'name', t->>'trade')
            FROM (SELECT DISTINCT jsonb_array_elements(x.technicians) AS t FROM iss x WHERE x.job_card_id = jc.id) d
        ), '[]'::jsonb),
        'issues', (
            SELECT jsonb_agg(jsonb_build_object(
                       'id', x.id, 'issue_number', x.issue_number, 'description', x.description,
                       'category', x.category, 'technicians', x.technicians, 'parts', x.parts)
                   ORDER BY x.created_at, x.issue_number)
            FROM iss x WHERE x.job_card_id = jc.id)
    ) ORDER BY jc.created_at, jc.job_card_number), '[]'::jsonb)
    FROM   public.job_cards jc
    LEFT JOIN public.suppliers          s  ON s.id  = jc.supplier_id
    LEFT JOIN public.workshop_locations wl ON wl.id = jc.location_id
    WHERE  jc.id IN (SELECT x.job_card_id FROM iss x);
$$;

COMMENT ON FUNCTION public.ticket_job_card_summary(uuid) IS
    'MAIN-225: what anyone who may read a ticket may see of its job cards. Never add value, invoice, amounts, prices, hours, odometer or remarks. Checks nothing: callers check the ticket. Not callable by the app.';

REVOKE ALL ON FUNCTION public.ticket_job_card_summary(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ticket_job_card_summary(uuid) TO service_role;

-- ── The ticket page's two reads ──────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.get_ticket_job_cards(p_ticket_id uuid)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $$
BEGIN
    IF NOT public.can_read_ticket(p_ticket_id) THEN
        RAISE EXCEPTION 'You can''t see this ticket.' USING HINT = 'TICKET_NOT_ALLOWED', ERRCODE = '42501';
    END IF;
    RETURN public.ticket_job_card_summary(p_ticket_id);
END;
$$;

REVOKE ALL ON FUNCTION public.get_ticket_job_cards(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_ticket_job_cards(uuid) TO authenticated, service_role;

-- The ticket's change entries (audit_logs keyed by the ticket: ticket, issue and job card link
-- changes) and SLA entries, each with the name of who made it.
CREATE OR REPLACE FUNCTION public.get_ticket_history(p_ticket_id uuid)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
    v_result jsonb;
BEGIN
    IF NOT public.can_read_ticket(p_ticket_id) THEN
        RAISE EXCEPTION 'You can''t see this ticket.' USING HINT = 'TICKET_NOT_ALLOWED', ERRCODE = '42501';
    END IF;

    WITH a AS (
        SELECT * FROM public.audit_logs WHERE record_id = p_ticket_id
    ), e AS (
        SELECT * FROM public.sla_events WHERE ticket_id = p_ticket_id
    ), names AS (
        SELECT * FROM public.user_names(ARRAY(SELECT a.performed_by FROM a UNION SELECT e.created_by FROM e))
    )
    SELECT jsonb_build_object(
        'audit', coalesce((SELECT jsonb_agg(to_jsonb(a) || jsonb_build_object('performed_by_name', n.name)
                                            ORDER BY a.performed_at DESC)
                           FROM a LEFT JOIN names n ON n.id = a.performed_by), '[]'::jsonb),
        'sla',   coalesce((SELECT jsonb_agg(to_jsonb(e) || jsonb_build_object('created_by_name', n.name)
                                            ORDER BY e.created_at DESC)
                           FROM e LEFT JOIN names n ON n.id = e.created_by), '[]'::jsonb)
    ) INTO v_result;

    RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.get_ticket_history(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_ticket_history(uuid) TO authenticated, service_role;

-- ── Feedback pending: per-issue work from the shared summary ─────────────────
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
                        -- What a supervisor may see of the work: the shared summary (MAIN-225).
                        'work_type',      w.card->'type',
                        'supplier',       w.card->'supplier',
                        'technicians',    coalesce(w.item->'technicians', '[]'::jsonb),
                        'parts',          coalesce(w.item->'parts', '[]'::jsonb)
                    ) ORDER BY i.created_at, i.issue_number)
                    FROM issues i
                    LEFT JOIN LATERAL (
                        SELECT c AS card, ci AS item
                        FROM   jsonb_array_elements(sm.summary) c, jsonb_array_elements(c->'issues') ci
                        WHERE  ci->>'id' = i.id::text
                    ) w ON true
                    WHERE i.ticket_id = t.id), '[]'::jsonb)
            ) ORDER BY pg.resolved_at DESC, pg.id DESC)
            FROM page pg
            JOIN tickets t ON t.id = pg.id
            CROSS JOIN LATERAL (SELECT public.ticket_job_card_summary(t.id) AS summary) sm), '[]'::jsonb)
    ) INTO v_result;

    RETURN v_result;
END;
$function$;

-- ── Invoice history: names from the shared helper ────────────────────────────
CREATE OR REPLACE FUNCTION public.get_outsource_invoice_history(p_invoice_id uuid)
 RETURNS TABLE(performed_at timestamp with time zone, performed_by_name text, source text, action text, changed_fields text[], old_data jsonb, new_data jsonb)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  with allowed as (
    select oi.*
    from   public.outsource_invoices oi
    where  oi.id = p_invoice_id
      and  public.can_read_outsource_invoice(oi.job_card_id, oi.batch_service_id)
  ),
  entries as (
    select a.performed_at, a.performed_by, 'invoice' as source, a.action, a.changed_fields, a.old_data, a.new_data
    from   allowed oi
    join   public.audit_logs a
           on a.table_name = 'outsource_invoices'
          and a.record_id  = oi.id

    union all

    select a.performed_at, a.performed_by,
           case a.table_name when 'batch_services' then 'batch' else 'batch_vehicle' end,
           a.action, a.changed_fields, a.old_data, a.new_data
    from   allowed oi
    join   public.audit_logs a
           on a.table_name in ('batch_services', 'batch_service_vehicles')
          and a.record_id = oi.batch_service_id

    union all

    select oi.created_at, oi.created_by, 'created', 'INSERT', null, null,
           jsonb_build_object('maintenance_payment_status', coalesce(
               (select a.old_data->>'maintenance_payment_status'
                from   public.audit_logs a
                where  a.table_name = 'outsource_invoices'
                  and  a.record_id  = oi.id
                  and  'maintenance_payment_status' = any (a.changed_fields)
                order  by a.performed_at
                limit  1),
               oi.maintenance_payment_status))
    from   allowed oi
    where  not exists (
             select 1 from public.audit_logs a
             where  a.table_name = 'outsource_invoices'
               and  a.record_id  = oi.id
               and  a.action     = 'INSERT')
  )
  select e.performed_at, n.name, e.source, e.action, e.changed_fields, e.old_data, e.new_data
  from   entries e
  left join public.user_names(array(select e2.performed_by from entries e2)) n on n.id = e.performed_by
  order by 1 desc
$function$;

-- ── Where a job card's Value comes from ──────────────────────────────────────
-- Mirrors job_card_value's order: an outsourced card's own invoice's Approved Amount, else its
-- linked lines on non-cancelled multi-vehicle invoices, else nothing yet; in-house cards are
-- valued from their spares. NULL for anyone who may not see costs, like the value.
CREATE OR REPLACE FUNCTION public.job_card_value_basis(jc public.job_cards)
RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $$
    SELECT CASE
        WHEN NOT (public.is_maintenance_exec() OR public.is_finance()) THEN NULL
        WHEN jc.type <> 'Outsource' THEN jsonb_build_object('kind', 'spares')
        WHEN EXISTS (SELECT 1 FROM public.outsource_invoices oi
                     WHERE oi.job_card_id = jc.id AND oi.approved_amount IS NOT NULL)
            THEN jsonb_build_object('kind', 'invoice')
        WHEN EXISTS (SELECT 1 FROM public.batch_service_vehicles bsv
                     JOIN public.batch_services bs ON bs.id = bsv.batch_service_id
                     WHERE bsv.job_card_id = jc.id AND bs.status <> 'Cancelled')
            THEN jsonb_build_object('kind', 'mvi', 'batch_numbers', (
                SELECT jsonb_agg(DISTINCT bs.batch_number ORDER BY bs.batch_number)
                FROM public.batch_service_vehicles bsv
                JOIN public.batch_services bs ON bs.id = bsv.batch_service_id
                WHERE bsv.job_card_id = jc.id AND bs.status <> 'Cancelled'))
        ELSE jsonb_build_object('kind', 'none')
    END;
$$;

REVOKE ALL ON FUNCTION public.job_card_value_basis(public.job_cards) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.job_card_value_basis(public.job_cards) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.job_card_list_rows(p_from date, p_to date) RETURNS SETOF jsonb
    LANGUAGE sql STABLE
    SET search_path TO 'public'
    AS $$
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
        -- Where the value comes from (MAIN-225); NULL alongside the value.
        'value_basis',      public.job_card_value_basis(jc),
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
$$;

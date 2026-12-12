-- MAIN-221: Feedback pending — a phone page where supervisors rate resolved tickets, one card
-- at a time.
--
-- 1. A Bad rating needs a comment (guard_issue_rating, HINT RATING_COMMENT_REQUIRED). Existing
--    Bad ratings without one stay as they are until someone changes them.
-- 2. get_feedback_pending(p_query jsonb): the cards and the dashboard tile's count, from one
--    rule. SECURITY DEFINER because supervisors cannot read job cards, labour, spares, parts,
--    suppliers or other users: it checks the caller, keeps to their sites, and hands out names
--    and quantities only — never hours, prices, invoices or bank details.

-- ---------------------------------------------------------------------------------------------
-- 1. Bad needs a comment
-- ---------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.guard_issue_rating() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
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

    IF NEW.rating IS NULL THEN
        RAISE EXCEPTION 'A rating can be changed but not removed.'
            USING HINT = 'RATING_REQUIRED';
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
$$;

-- ---------------------------------------------------------------------------------------------
-- 2. get_feedback_pending
-- ---------------------------------------------------------------------------------------------
-- p_query keys (do not add a parameter — add keys):
--   site        one site name, or absent for all the caller's sites
--   older       false (default): resolved in the last 30 days; true: resolved before that
--   after       {resolved_at, id} of the last card already shown (keyset paging, so rating a
--               card — which removes it — never makes the next page skip one)
--   limit       cards per call, 1–50, default 10
--   count_only  true: counts and sites only, no cards (the dashboard tile)
-- Returns { recent_count, older_count, multi_site, sites: [{name, recent, older}], cards: [...] }.
-- recent_count / older_count follow `site`; `sites` is every site of the caller with something
-- pending, counted without the site filter.
CREATE OR REPLACE FUNCTION public.get_feedback_pending(p_query jsonb DEFAULT '{}'::jsonb)
    RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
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
$$;

REVOKE ALL ON FUNCTION public.get_feedback_pending(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_feedback_pending(jsonb) TO authenticated, service_role;

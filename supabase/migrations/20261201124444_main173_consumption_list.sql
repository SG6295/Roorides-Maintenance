-- MAIN-173: Consumption History becomes a database list, sorted, filtered and paged by
-- list_query like Tickets, Issues, Job Cards and Labour.
--
-- One row per spare used on a job card (issue_parts) and one per reason line of a
-- completed stock-audit difference (stock_audit_item_reasons) — the same rows the page
-- built in the browser before (usePartConsumption + fetchAuditConsumption).
--
-- Both timestamps are `timestamp without time zone` holding UTC: issue_parts.added_at and
-- stock_audits.completed_at. used_on is their Indian day, and the date window is the IST
-- day too (list_ist_day_start_utc), never the UK day.
--
-- SECURITY INVOKER (the default), so row-level security decides the rows, as before.

CREATE OR REPLACE FUNCTION public.consumption_list_rows(p_from date, p_to date) RETURNS SETOF jsonb
    LANGUAGE sql STABLE
    SET search_path TO 'public'
    AS $$
    -- Spares used on a job card.
    SELECT jsonb_strip_nulls(jsonb_build_object(
        'id',                   ip.id,
        'source',               'job_card',
        'created_at',           ip.added_at,
        'used_on',              ((ip.added_at AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Kolkata')::date,
        'part_name',            p.name,
        'part_number',          p.part_number,
        'unit',                 p.unit,
        'quantity_used',        ip.quantity_used,
        'job_card_number',      jc.job_card_number,
        'vehicle_number',       jc.vehicle_number,
        'workshop',             wl.name,
        -- Everyone who logged labour on the work item the part went into (MAIN-116).
        'mechanic',             lab.names,
        -- A mechanic page link needs exactly one of them.
        'mechanic_employee_id', CASE WHEN lab.n = 1 THEN lab.employee_id END,
        'status',               jc.status,
        '_q', lower(concat_ws(' ', p.name, p.part_number, jc.vehicle_number, lab.names, wl.name,
                              'jc-' || jc.job_card_number, jc.job_card_number))
    ))
    FROM      public.issue_parts ip
    LEFT JOIN public.parts p               ON p.id  = ip.part_id
    LEFT JOIN public.issues i              ON i.id  = ip.issue_id
    LEFT JOIN public.job_cards jc          ON jc.id = i.job_card_id
    LEFT JOIN public.workshop_locations wl ON wl.id = jc.location_id
    LEFT JOIN LATERAL (
        SELECT string_agg(u.name, ', ' ORDER BY u.name) AS names,
               count(*)                                 AS n,
               min(u.employee_id)                       AS employee_id
        FROM   public.issue_labour il
        JOIN   public.users u ON u.id = il.technician_id
        WHERE  il.issue_id = ip.issue_id
    ) lab ON true
    WHERE (p_from IS NULL OR ip.added_at >= public.list_ist_day_start_utc(p_from))
      AND (p_to   IS NULL OR ip.added_at <  public.list_ist_day_start_utc(p_to + 1))

    UNION ALL

    -- Completed stock-audit differences, one row per reason line (MAIN-123). A shortfall
    -- reads as units gone; a surplus as a negative — stock that came back.
    SELECT jsonb_strip_nulls(jsonb_build_object(
        'id',                   r.id,
        'source',               'audit',
        'created_at',           a.completed_at,
        'used_on',              ((a.completed_at AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Kolkata')::date,
        'part_name',            it.part_name_snapshot,
        'part_number',          it.part_number_snapshot,
        'unit',                 it.unit_snapshot,
        'quantity_used',        CASE WHEN it.variance < 0 THEN r.quantity ELSE -r.quantity END,
        'audit_id',             a.id,
        'audit_number',         a.audit_number,
        'workshop',             wl.name,
        'status',               r.reason,
        'audit_reason_notes',   r.notes,
        '_q', lower(concat_ws(' ', it.part_name_snapshot, it.part_number_snapshot, wl.name,
                              'aud-' || a.audit_number, r.notes))
    ))
    FROM      public.stock_audit_item_reasons r
    JOIN      public.stock_audit_items it     ON it.id = r.audit_item_id
    JOIN      public.stock_audits a           ON a.id  = it.audit_id
    LEFT JOIN public.workshop_locations wl    ON wl.id = a.location_id
    WHERE a.status = 'completed'
      AND a.completed_at IS NOT NULL
      AND it.variance <> 0
      AND (p_from IS NULL OR a.completed_at >= public.list_ist_day_start_utc(p_from))
      AND (p_to   IS NULL OR a.completed_at <  public.list_ist_day_start_utc(p_to + 1));
$$;

COMMENT ON FUNCTION public.consumption_list_rows(p_from date, p_to date) IS
    'MAIN-173: one jsonb per Consumption History row — each spare used (issue_parts) and each reason line of a completed stock-audit difference — in the IST date window. Read through list_query.';

REVOKE ALL ON FUNCTION public.consumption_list_rows(date, date) FROM PUBLIC;
GRANT ALL ON FUNCTION public.consumption_list_rows(date, date) TO authenticated, service_role;


CREATE OR REPLACE FUNCTION public.list_base_rows(p_list text, p_from date, p_to date) RETURNS SETOF jsonb
    LANGUAGE sql STABLE
    SET search_path TO 'public'
    AS $$
    SELECT r FROM public.ticket_list_rows(p_from, p_to) r      WHERE p_list = 'tickets'
    UNION ALL
    SELECT r FROM public.issue_list_rows(p_from, p_to) r       WHERE p_list = 'issues'
    UNION ALL
    SELECT r FROM public.job_card_list_rows(p_from, p_to) r    WHERE p_list = 'job_cards'
    UNION ALL
    SELECT r FROM public.labour_list_rows(p_from, p_to) r      WHERE p_list = 'labour'
    UNION ALL
    SELECT r FROM public.consumption_list_rows(p_from, p_to) r WHERE p_list = 'consumption';
$$;


CREATE OR REPLACE FUNCTION public.list_query(p_list text, p_query jsonb) RETURNS jsonb
    LANGUAGE plpgsql STABLE
    SET search_path TO 'public'
    AS $$
DECLARE
    v_q       jsonb := coalesce(p_query, '{}'::jsonb);
    v_from    date  := nullif(v_q ->> 'from', '')::date;
    v_to      date  := nullif(v_q ->> 'to', '')::date;
    v_filters jsonb := CASE WHEN jsonb_typeof(v_q -> 'filters') = 'object' THEN v_q -> 'filters' ELSE '{}'::jsonb END;
    v_search  text  := nullif(btrim(v_q ->> 'search'), '');
    v_sort    text  := coalesce(nullif(v_q ->> 'sort', ''), 'created_at');
    v_desc    boolean := coalesce(v_q ->> 'dir', 'desc') <> 'asc';
    v_size    int   := least(greatest(coalesce(nullif(v_q ->> 'page_size', '')::int, 50), 1), 5000);
    v_page    int   := greatest(coalesce(nullif(v_q ->> 'page', '')::int, 1), 1);
    v_facet   text  := nullif(v_q ->> 'facet', '');
    -- MAIN-152: the Analytics selection behind a clicked number.
    v_an      jsonb := CASE WHEN jsonb_typeof(v_q -> 'analytics') = 'object' THEN v_q -> 'analytics' END;
    v_ids     uuid[];
    v_result  jsonb;
BEGIN
    IF p_list NOT IN ('tickets', 'issues', 'job_cards', 'labour', 'consumption') THEN
        RAISE EXCEPTION 'Unknown list %', p_list;
    END IF;

    IF v_an IS NOT NULL THEN
        IF p_list NOT IN ('tickets', 'issues', 'labour') THEN
            RAISE EXCEPTION 'The % list has no Analytics drill-down', p_list;
        END IF;
        -- The Analytics period replaces the list's own date window.
        v_from := NULL;
        v_to   := NULL;
        v_ids  := ARRAY(SELECT public.analytics_drill_ids(p_list, v_an));
    END IF;

    IF v_facet IS NOT NULL THEN
        SELECT jsonb_build_object('values', coalesce(jsonb_agg(jsonb_build_object('value', val, 'n', n)
                                                     ORDER BY n DESC, val NULLS LAST), '[]'::jsonb))
        INTO   v_result
        FROM (
            SELECT r ->> v_facet AS val, count(*) AS n
            FROM   public.list_base_rows(p_list, v_from, v_to) r
            WHERE  (v_ids IS NULL OR (r ->> 'id')::uuid = ANY (v_ids))
              AND  public.list_row_passes(r, v_filters, v_facet)
              AND  (v_search IS NULL OR r ->> '_q' LIKE public.list_like_pattern(v_search))
            GROUP  BY 1
            ORDER  BY 2 DESC, 1 NULLS LAST
            LIMIT  500
        ) f;
        RETURN v_result;
    END IF;

    WITH hit AS (
        SELECT r
        FROM   public.list_base_rows(p_list, v_from, v_to) r
        WHERE  (v_ids IS NULL OR (r ->> 'id')::uuid = ANY (v_ids))
          AND  public.list_row_passes(r, v_filters)
          AND  (v_search IS NULL OR r ->> '_q' LIKE public.list_like_pattern(v_search))
    ),
    page AS (
        SELECT r, row_number() OVER () AS ord
        FROM (
            SELECT r FROM hit
            ORDER  BY CASE WHEN NOT v_desc THEN r -> v_sort END ASC  NULLS LAST,
                      CASE WHEN v_desc     THEN r -> v_sort END DESC NULLS LAST,
                      r -> 'created_at' DESC,
                      r ->> 'id'
            LIMIT  v_size OFFSET (v_page - 1) * v_size
        ) p
    ),
    -- MAIN-176: the Labour list's tiles, over every row the view matches (not just the page).
    lab AS (
        SELECT r ->> 'issue_id'                 AS issue_id,
               (r ->> 'hours')::numeric         AS hours,
               (r ->> 'attributed')::boolean    AS attributed,
               (r ->> 'people_on_item')::int    AS people
        FROM   hit
        WHERE  p_list = 'labour'
    )
    SELECT jsonb_build_object(
               'total', (SELECT count(*) FROM hit),
               'rows',  coalesce((SELECT jsonb_agg(r - '_q' ORDER BY ord) FROM page), '[]'::jsonb))
           || CASE WHEN p_list = 'labour' THEN jsonb_build_object('summary', (
                  SELECT jsonb_build_object(
                      'total_hours',        coalesce(sum(hours), 0),
                      'entries',            count(*),
                      'work_items',         count(DISTINCT issue_id),
                      'items_2plus',        count(DISTINCT issue_id) FILTER (WHERE people >= 2),
                      'items_one',          count(DISTINCT issue_id) FILTER (WHERE people = 1),
                      'unattributed_hours', coalesce(sum(hours) FILTER (WHERE NOT attributed), 0),
                      'unattributed_items', count(DISTINCT issue_id) FILTER (WHERE NOT attributed))
                  FROM lab))
              ELSE '{}'::jsonb END
    INTO v_result;

    RETURN v_result;
END;
$$;


CREATE OR REPLACE FUNCTION public.get_consumption_list(p_query jsonb DEFAULT '{}'::jsonb) RETURNS jsonb
    LANGUAGE sql STABLE
    SET search_path TO 'public'
    AS $$ SELECT public.list_query('consumption', p_query); $$;

COMMENT ON FUNCTION public.get_consumption_list(p_query jsonb) IS
    'MAIN-173: the Consumption History list (see list_query). p_query is jsonb — do not add a parameter.';

REVOKE ALL ON FUNCTION public.get_consumption_list(jsonb) FROM PUBLIC;
GRANT ALL ON FUNCTION public.get_consumption_list(jsonb) TO authenticated, service_role;

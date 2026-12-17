-- MAIN-238: Consumption History leaves out parts fitted by a vendor, which never came out of stock.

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
        'part_code',            p.part_code,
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
        '_q', lower(concat_ws(' ', 'prt-' || p.part_code, p.name, p.part_number, jc.vehicle_number, lab.names, wl.name,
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
      -- MAIN-238: a part a vendor fitted (on an outsourced job card, nothing drawn from
      -- stock) never left our stock, so it is not consumption — as the Part page's History.
      AND NOT coalesce(jc.type = 'Outsource' AND ip.stock_draws = '{}'::jsonb, false)

    UNION ALL

    -- Completed stock-audit differences, one row per reason line (MAIN-123). A shortfall
    -- reads as units gone; a surplus as a negative — stock that came back.
    SELECT jsonb_strip_nulls(jsonb_build_object(
        'id',                   r.id,
        'source',               'audit',
        'created_at',           a.completed_at,
        'used_on',              ((a.completed_at AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Kolkata')::date,
        'part_name',            it.part_name_snapshot,
        'part_code',            ap.part_code,
        'part_number',          it.part_number_snapshot,
        'unit',                 it.unit_snapshot,
        'quantity_used',        CASE WHEN it.variance < 0 THEN r.quantity ELSE -r.quantity END,
        'audit_id',             a.id,
        'audit_number',         a.audit_number,
        'workshop',             wl.name,
        'status',               r.reason,
        'audit_reason_notes',   r.notes,
        '_q', lower(concat_ws(' ', 'prt-' || ap.part_code, it.part_name_snapshot, it.part_number_snapshot, wl.name,
                              'aud-' || a.audit_number, r.notes))
    ))
    FROM      public.stock_audit_item_reasons r
    JOIN      public.stock_audit_items it     ON it.id = r.audit_item_id
    JOIN      public.stock_audits a           ON a.id  = it.audit_id
    LEFT JOIN public.parts ap                 ON ap.id = it.part_id
    LEFT JOIN public.workshop_locations wl    ON wl.id = a.location_id
    WHERE a.status = 'completed'
      AND a.completed_at IS NOT NULL
      AND it.variance <> 0
      AND (p_from IS NULL OR a.completed_at >= public.list_ist_day_start_utc(p_from))
      AND (p_to   IS NULL OR a.completed_at <  public.list_ist_day_start_utc(p_to + 1));
$$;


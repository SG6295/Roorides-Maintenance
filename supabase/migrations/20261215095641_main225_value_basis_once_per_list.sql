-- MAIN-225 follow-up: the Job Cards list's value_basis cost ~1.8 s on finance's whole-year list,
-- because job_card_value_basis (a definer function) ran its role check on every row. The rule
-- now lives once in job_card_value_basis_of(id, type) — plain SQL, inlined into the list — and
-- the role check runs once per list; the computed field job_card_value_basis wraps the same rule.
CREATE OR REPLACE FUNCTION public.job_card_value_basis_of(p_job_card_id uuid, p_type public.work_type_enum)
RETURNS jsonb
LANGUAGE sql STABLE
AS $$
    SELECT CASE
        WHEN p_type <> 'Outsource' THEN jsonb_build_object('kind', 'spares')
        WHEN EXISTS (SELECT 1 FROM public.outsource_invoices oi
                     WHERE oi.job_card_id = p_job_card_id AND oi.approved_amount IS NOT NULL)
            THEN jsonb_build_object('kind', 'invoice')
        WHEN EXISTS (SELECT 1 FROM public.batch_service_vehicles bsv
                     JOIN public.batch_services bs ON bs.id = bsv.batch_service_id
                     WHERE bsv.job_card_id = p_job_card_id AND bs.status <> 'Cancelled')
            THEN jsonb_build_object('kind', 'mvi', 'batch_numbers', (
                SELECT jsonb_agg(DISTINCT bs.batch_number ORDER BY bs.batch_number)
                FROM public.batch_service_vehicles bsv
                JOIN public.batch_services bs ON bs.id = bsv.batch_service_id
                WHERE bsv.job_card_id = p_job_card_id AND bs.status <> 'Cancelled'))
        ELSE jsonb_build_object('kind', 'none')
    END;
$$;

COMMENT ON FUNCTION public.job_card_value_basis_of(uuid, public.work_type_enum) IS
    'MAIN-225: where a job card''s value comes from, mirroring job_card_value''s order. Checks no role: callers show it only to exec, super_admin and finance.';

REVOKE ALL ON FUNCTION public.job_card_value_basis_of(uuid, public.work_type_enum) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.job_card_value_basis_of(uuid, public.work_type_enum) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.job_card_value_basis(jc public.job_cards)
RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $$
    SELECT CASE WHEN public.is_maintenance_exec() OR public.is_finance()
                THEN public.job_card_value_basis_of(jc.id, jc.type) END;
$$;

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
        -- Where the value comes from (MAIN-225); only for those who see costs, like the value.
        'value_basis',      CASE WHEN cv.can_see THEN public.job_card_value_basis_of(jc.id, jc.type) END,
        '_q', lower(concat_ws(' ', jc.job_card_number, jc.vehicle_number, jc.site, s.entity_name, 'sup-' || s.supplier_number, lab.names, wl.name, 'mvi-' || jc.source_batch_number))
    ))
    FROM public.job_cards jc
    -- Once per list, not per row (MAIN-225).
    CROSS JOIN (SELECT public.is_maintenance_exec() OR public.is_finance() AS can_see) cv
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

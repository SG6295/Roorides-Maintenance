-- MAIN-172: Invoices sorted, filtered and paged by the database, through the shared list
-- engine (list_query, MAIN-151).
--
-- Who sees what is unchanged (MAIN-141): invoice_list_rows is SECURITY DEFINER — a
-- supervisor cannot read job_cards, batch_services or suppliers — and lets through only
-- the invoices can_read_outsource_invoice allows, under the same "listed" rule as the
-- get_outsource_invoice_rows it replaces (a completed job card's invoice, every
-- multi-vehicle invoice, every purchase invoice). list_query stays SECURITY INVOKER.
--
-- get_outsource_invoice_rows and get_outsource_invoice_summary are dropped: the list and
-- its tiles now come from get_invoice_list, so no second copy of the rule is left behind.

CREATE OR REPLACE FUNCTION public.invoice_list_rows(p_from date, p_to date) RETURNS SETOF jsonb
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
    SELECT to_jsonb(oi) || jsonb_build_object(
        -- Sort and filter fields.
        'type',           t.invoice_type,
        'invoice_type',   t.invoice_type,
        'cancelled',      coalesce(bs.status = 'Cancelled', false),
        'supplier',       s.entity_name,
        'vehicle',        CASE WHEN jc.id IS NOT NULL THEN jc.vehicle_number ELSE bv.names END,
        'reference_key',  CASE WHEN jc.id IS NOT NULL THEN 'JC '  || lpad(jc.job_card_number::text, 10, '0')
                               WHEN bs.id IS NOT NULL THEN 'MVI ' || lpad(bs.batch_number::text, 10, '0')
                               ELSE 'PI ' || lpad(pi.purchase_number::text, 10, '0') END,
        -- A batch or purchase is complete when saved; a job card when it was completed.
        -- job_cards.completed_at is zone-less UTC, outsource_invoices.created_at timestamptz.
        'completed_on',   CASE WHEN jc.id IS NOT NULL
                               THEN ((jc.completed_at AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Kolkata')::date
                               ELSE (oi.created_at AT TIME ZONE 'Asia/Kolkata')::date END,
        'gst',            g.gst,
        'discount',       coalesce(oi.invoice_value, 0) - coalesce(oi.approved_amount, 0),
        'payable',        coalesce(oi.approved_amount, 0) - coalesce(oi.advance_amount, 0),
        -- The owner's details, in the shape the cells, Resubmit and the history drawer use.
        'job_card', CASE WHEN jc.id IS NOT NULL THEN jsonb_build_object(
                   'id', jc.id, 'job_card_number', jc.job_card_number,
                   'vehicle_number', jc.vehicle_number, 'status', jc.status,
                   'completed_at', jc.completed_at, 'invoice_url', jc.invoice_url,
                   'supplier', CASE WHEN s.id IS NOT NULL THEN jsonb_build_object('id', s.id, 'entity_name', s.entity_name) END) END,
        'batch_service', CASE WHEN bs.id IS NOT NULL THEN jsonb_build_object(
                   'id', bs.id, 'batch_number', bs.batch_number, 'invoice_url', bs.invoice_url,
                   'status', bs.status, 'cancel_reason', bs.cancel_reason, 'cancelled_at', bs.cancelled_at,
                   'supplier', CASE WHEN s.id IS NOT NULL THEN jsonb_build_object('id', s.id, 'entity_name', s.entity_name) END,
                   'vehicles', bv.vehicles) END,
        'purchase_invoice', CASE WHEN pi.id IS NOT NULL THEN jsonb_build_object(
                   'id', pi.id, 'purchase_number', pi.purchase_number,
                   'kind', pi.kind, 'invoice_number', pi.invoice_number,
                   'invoice_file_url', pi.invoice_file_url, 'total_amount', pi.total_amount,
                   'supplier', CASE WHEN s.id IS NOT NULL THEN jsonb_build_object('id', s.id, 'entity_name', s.entity_name) END) END,
        '_q', lower(concat_ws(' ',
                   oi.invoice_no, oi.finance_remark, s.entity_name,
                   CASE WHEN jc.id IS NOT NULL THEN '#' || jc.job_card_number || ' ' || jc.vehicle_number END,
                   CASE WHEN bs.id IS NOT NULL THEN 'MVI-' || bs.batch_number || ' ' || bv.names END,
                   CASE WHEN pi.id IS NOT NULL THEN 'PI-' || pi.purchase_number || ' ' || pi.kind || ' ' || coalesce(pi.invoice_number, '') END))
    )
    FROM public.outsource_invoices oi
    LEFT JOIN public.job_cards jc         ON jc.id = oi.job_card_id AND jc.status = 'Completed'
    LEFT JOIN public.batch_services bs    ON bs.id = oi.batch_service_id
    LEFT JOIN public.purchase_invoices pi ON pi.id = oi.purchase_invoice_id
    LEFT JOIN public.suppliers s          ON s.id = coalesce(jc.supplier_id, bs.supplier_id, pi.supplier_id)
    CROSS JOIN LATERAL (
        SELECT public.outsource_invoice_type(oi.job_card_id, oi.batch_service_id, pi.kind) AS invoice_type
    ) t
    LEFT JOIN LATERAL (
        SELECT string_agg(DISTINCT bsv.vehicle_number, ', ') AS names,
               coalesce(jsonb_agg(jsonb_build_object(
                    'id', bsv.id, 'vehicle_number', bsv.vehicle_number, 'site', bsv.site,
                    'work_type', bsv.work_type, 'work_type_other', bsv.work_type_other,
                    'rate', bsv.rate, 'quantity', bsv.quantity, 'amount', bsv.amount,
                    'linked_job_card', (SELECT jsonb_build_object('job_card_number', ljc.job_card_number)
                                        FROM public.job_cards ljc WHERE ljc.id = bsv.job_card_id))
                  ORDER BY bsv.vehicle_number, bsv.created_at), '[]'::jsonb) AS vehicles
        FROM   public.batch_service_vehicles bsv
        WHERE  bsv.batch_service_id = bs.id
    ) bv ON bs.id IS NOT NULL
    -- MAIN-166: the bill's GST — a purchase's from its lines, otherwise its breakdown.
    CROSS JOIN LATERAL (
        SELECT CASE WHEN oi.purchase_invoice_id IS NOT NULL
                    THEN (SELECT sum(i.line_total - round(i.quantity * i.unit_price - i.discount_amount, 2))
                          FROM public.purchase_invoice_items i WHERE i.invoice_id = oi.purchase_invoice_id)
                    ELSE public.gst_breakdown_total(oi.gst_breakdown) END AS gst
    ) g
    WHERE (oi.batch_service_id IS NOT NULL OR oi.purchase_invoice_id IS NOT NULL OR jc.id IS NOT NULL)
      AND public.can_read_outsource_invoice(oi.job_card_id, oi.batch_service_id)
      AND (p_from IS NULL OR oi.date_of_activity >= p_from)
      AND (p_to   IS NULL OR oi.date_of_activity <= p_to);
$$;

COMMENT ON FUNCTION public.invoice_list_rows(p_from date, p_to date) IS
    'MAIN-172: one jsonb per Invoices row, by Activity Date. SECURITY DEFINER with can_read_outsource_invoice, so a supervisor sees their own sites'' invoices only (MAIN-141). Read through list_query.';

REVOKE ALL ON FUNCTION public.invoice_list_rows(date, date) FROM PUBLIC, anon;
GRANT ALL ON FUNCTION public.invoice_list_rows(date, date) TO authenticated, service_role;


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
    SELECT r FROM public.consumption_list_rows(p_from, p_to) r WHERE p_list = 'consumption'
    UNION ALL
    SELECT r FROM public.invoice_list_rows(p_from, p_to) r     WHERE p_list = 'invoices';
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
    IF p_list NOT IN ('tickets', 'issues', 'job_cards', 'labour', 'consumption', 'invoices') THEN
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
    ),
    -- MAIN-172: the Invoices tiles — every row the view matches under every filter but
    -- Finance status itself, so a tile is a shortcut that keeps the others' counts.
    -- A cancelled multi-vehicle invoice is listed but not counted, as before.
    tile AS (
        SELECT r ->> 'finance_payment_status' AS fs
        FROM   public.list_base_rows(p_list, v_from, v_to) r
        WHERE  p_list = 'invoices'
          AND  NOT coalesce((r ->> 'cancelled')::boolean, false)
          AND  public.list_row_passes(r, v_filters, 'finance_payment_status')
          AND  (v_search IS NULL OR r ->> '_q' LIKE public.list_like_pattern(v_search))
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
              WHEN p_list = 'invoices' THEN jsonb_build_object('summary', (
                  SELECT jsonb_build_object(
                      'new_count',      count(*) FILTER (WHERE fs IN ('New', 'Resubmitted')),
                      'pending_count',  count(*) FILTER (WHERE fs = 'New (invoice pending)'),
                      'hold_count',     count(*) FILTER (WHERE fs = 'Hold'),
                      'reject_count',   count(*) FILTER (WHERE fs = 'Reject'),
                      'accepted_count', count(*) FILTER (WHERE fs = 'Accepted'))
                  FROM tile))
              ELSE '{}'::jsonb END
    INTO v_result;

    RETURN v_result;
END;
$$;



CREATE OR REPLACE FUNCTION public.get_invoice_list(p_query jsonb DEFAULT '{}'::jsonb) RETURNS jsonb
    LANGUAGE sql STABLE
    SET search_path TO 'public'
    AS $$ SELECT public.list_query('invoices', p_query); $$;

COMMENT ON FUNCTION public.get_invoice_list(p_query jsonb) IS
    'MAIN-172: the Invoices list (see list_query); its result also carries `summary` for the tiles (every filter but Finance status). p_query is jsonb — do not add a parameter.';

REVOKE ALL ON FUNCTION public.get_invoice_list(jsonb) FROM PUBLIC, anon;
GRANT ALL ON FUNCTION public.get_invoice_list(jsonb) TO authenticated, service_role;


DROP FUNCTION public.get_outsource_invoice_rows(jsonb);
DROP FUNCTION public.get_outsource_invoice_summary(text[], text[], date, date, text[], text[], text[]);

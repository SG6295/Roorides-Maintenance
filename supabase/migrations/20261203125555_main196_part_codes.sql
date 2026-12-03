-- MAIN-196: unique codes for parts (PRT-57) and suppliers (SUP-5), shown wherever their
-- names appear. Suppliers already have supplier_number (MAIN-143); parts get part_code.
-- The functions below are the live definitions with only the code added, so the lists
-- can search, sort and filter on it and every message that names a part names its code.

-- ── 1. parts.part_code ───────────────────────────────────────────────────────────────
-- Filled in the order the parts were added. The 330 parts of the first load share one
-- created_at (6 May 2026), so within a tie the order is alphabetical (user decision
-- 2026-12-03). Then made an identity like suppliers.supplier_number; the prod→staging
-- seed inserts OVERRIDING SYSTEM VALUE, so staging keeps prod's codes (MAIN-139).
ALTER TABLE public.parts ADD COLUMN part_code integer;
UPDATE public.parts p
SET    part_code = n.rn
FROM  (SELECT id, row_number() OVER (ORDER BY created_at, lower(name), id) AS rn FROM public.parts) n
WHERE  n.id = p.id;

ALTER TABLE public.parts ALTER COLUMN part_code SET NOT NULL;
ALTER TABLE public.parts ALTER COLUMN part_code ADD GENERATED ALWAYS AS IDENTITY;
SELECT setval(pg_get_serial_sequence('public.parts', 'part_code'),
              coalesce(max(part_code), 1), max(part_code) IS NOT NULL)
FROM   public.parts;
ALTER TABLE public.parts ADD CONSTRAINT parts_part_code_key UNIQUE (part_code);

COMMENT ON COLUMN public.parts.part_code IS
  'Running code shown as PRT-<n> beside the part''s name everywhere (MAIN-196). Never changed or reused; separate from part_number, the maker''s Part No.';

-- ── 2. Labels for messages ───────────────────────────────────────────────────────────
-- "PRT-57 · Engine Oil": the part's code from its id, the name as the caller has it
-- (a snapshot keeps the name it had then). Without a known part, just the name.
CREATE FUNCTION public.part_label(p_part_id uuid, p_name text)
RETURNS text
LANGUAGE sql
STABLE
SET search_path TO 'public'
AS $$
    SELECT coalesce((SELECT 'PRT-' || part_code || ' · ' FROM public.parts WHERE id = p_part_id), '') || coalesce(p_name, '');
$$;
COMMENT ON FUNCTION public.part_label(uuid, text) IS 'MAIN-196: "PRT-57 · <name>" for messages that name a part.';

-- ── 3. Part codes for rows that keep a snapshot of the part ─────────────────────────
-- Scrap and scrap transfers keep the part's id without a foreign key, so PostgREST
-- cannot embed the part; these computed fields give the code (read as `part_code`).
CREATE FUNCTION public.part_code(public.scrap_inventory)
RETURNS integer LANGUAGE sql STABLE SET search_path TO 'public'
AS $$ SELECT part_code FROM public.parts WHERE id = $1.part_id_snapshot; $$;

CREATE FUNCTION public.part_code(public.scrap_excluded_parts)
RETURNS integer LANGUAGE sql STABLE SET search_path TO 'public'
AS $$ SELECT part_code FROM public.parts WHERE id = $1.part_id_snapshot; $$;

CREATE FUNCTION public.part_code(public.scrap_transfers)
RETURNS integer LANGUAGE sql STABLE SET search_path TO 'public'
AS $$ SELECT part_code FROM public.parts WHERE id = $1.part_id; $$;

COMMENT ON FUNCTION public.part_code(public.scrap_inventory) IS 'MAIN-196: the part''s PRT code, as a computed field.';
COMMENT ON FUNCTION public.part_code(public.scrap_excluded_parts) IS 'MAIN-196: the part''s PRT code, as a computed field.';
COMMENT ON FUNCTION public.part_code(public.scrap_transfers) IS 'MAIN-196: the part''s PRT code, as a computed field.';

-- ── 4. Functions ─────────────────────────────────────────────────────────────────────
-- maintenance_cost_lines gains a column, which CREATE OR REPLACE cannot do.
DROP FUNCTION public.maintenance_cost_lines(jsonb);

-- consumption_list_rows
CREATE OR REPLACE FUNCTION public.consumption_list_rows(p_from date, p_to date)
 RETURNS SETOF jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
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
$function$;

-- invoice_list_rows
CREATE OR REPLACE FUNCTION public.invoice_list_rows(p_from date, p_to date)
 RETURNS SETOF jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
    SELECT to_jsonb(oi) || jsonb_build_object(
        -- Sort and filter fields.
        'type',           t.invoice_type,
        'invoice_type',   t.invoice_type,
        'cancelled',      coalesce(bs.status = 'Cancelled', false),
        'supplier',       s.entity_name,
        'supplier_number', s.supplier_number,
        'vehicle',        CASE WHEN jc.id IS NOT NULL THEN jc.vehicle_number ELSE bv.names END,
        -- Invoice numbers in natural order: each run of digits padded, so "187" < "1234".
        'invoice_no_key', (SELECT string_agg(CASE WHEN x.t ~ '^[0-9]+$' THEN lpad(x.t, 20, '0') ELSE x.t END, '' ORDER BY m.ord)
                           FROM regexp_matches(lower(oi.invoice_no), '([0-9]+|[^0-9]+)', 'g') WITH ORDINALITY AS m(parts, ord)
                           CROSS JOIN LATERAL (SELECT m.parts[1] AS t) x),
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
                   'supplier', CASE WHEN s.id IS NOT NULL THEN jsonb_build_object('id', s.id, 'entity_name', s.entity_name, 'supplier_number', s.supplier_number) END) END,
        'batch_service', CASE WHEN bs.id IS NOT NULL THEN jsonb_build_object(
                   'id', bs.id, 'batch_number', bs.batch_number, 'invoice_url', bs.invoice_url,
                   'status', bs.status, 'cancel_reason', bs.cancel_reason, 'cancelled_at', bs.cancelled_at,
                   'supplier', CASE WHEN s.id IS NOT NULL THEN jsonb_build_object('id', s.id, 'entity_name', s.entity_name, 'supplier_number', s.supplier_number) END,
                   'vehicles', bv.vehicles) END,
        'purchase_invoice', CASE WHEN pi.id IS NOT NULL THEN jsonb_build_object(
                   'id', pi.id, 'purchase_number', pi.purchase_number,
                   'kind', pi.kind, 'invoice_number', pi.invoice_number,
                   'invoice_file_url', pi.invoice_file_url, 'total_amount', pi.total_amount,
                   'supplier', CASE WHEN s.id IS NOT NULL THEN jsonb_build_object('id', s.id, 'entity_name', s.entity_name, 'supplier_number', s.supplier_number) END) END,
        '_q', lower(concat_ws(' ',
                   oi.invoice_no, oi.finance_remark, s.entity_name, 'sup-' || s.supplier_number,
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
$function$;

-- job_card_list_rows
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
        'open_issues',      coalesce(iss.open_count, 0),
        'issue_count',      coalesce(iss.issue_count, 0),
        -- NULL for anyone who may not see costs (job_card_value checks).
        'value',            public.job_card_value(jc),
        '_q', lower(concat_ws(' ', jc.job_card_number, jc.vehicle_number, jc.site, s.entity_name, 'sup-' || s.supplier_number, lab.names, wl.name))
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

-- company_ledger_lines
CREATE OR REPLACE FUNCTION public.company_ledger_lines(p_company text)
 RETURNS TABLE(entry_at timestamp with time zone, seq integer, line_id uuid, kind text, doc_date date, spend numeric, owed numeric, gst numeric, gst_status text, detail jsonb)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  -- Purchases and refurbishments billed to the company.
  select coalesce(oi.accepted_at, oi.updated_at, pi.created_at at time zone 'UTC'),
         1, pi.id, pi.kind, pi.invoice_date,
         pi.total_amount, 0::numeric,
         g.gst,
         case when oi.id is null then 'unknown'
              when oi.finance_payment_status = 'GST reconciled & closed'     then 'claimed'
              when oi.finance_payment_status = 'GST not applicable & closed' then 'no_gst'
              else 'not_reconciled' end,
         jsonb_build_object(
             'purchase_number', pi.purchase_number,
             'invoice_no',      pi.invoice_number,
             'supplier',        coalesce(s.entity_name, pi.supplier_name),
             'supplier_number', s.supplier_number,
             'finance_status',  oi.finance_payment_status,
             'invoice_id',      oi.id)
  from   public.purchase_invoices pi
  left join public.outsource_invoices oi on oi.purchase_invoice_id = pi.id
  left join public.suppliers s on s.id = pi.supplier_id
  cross join lateral (
      select coalesce(sum(i.line_total - round(i.quantity * i.unit_price - i.discount_amount, 2)), 0) as gst
      from   public.purchase_invoice_items i
      where  i.invoice_id = pi.id) g
  where  pi.billed_to = p_company
    and  pi.purchase_number not in (176, 180, 183, 185)
    and  (oi.id is null
          or oi.finance_payment_status in ('Accepted', 'GST reconciled & closed', 'GST not applicable & closed'))

  union all

  -- Job card and multi-vehicle invoices of the company, once finance has accepted them.
  select coalesce(oi.accepted_at, oi.updated_at), 2, oi.id,
         case when oi.job_card_id is not null then 'job_card' else 'multi_vehicle' end,
         oi.date_of_activity,
         oi.approved_amount, 0::numeric,
         -- MAIN-166: the bill's GST, scaled to the Approved Amount; NULL ("Not recorded")
         -- for an invoice without a breakdown.
         round(public.gst_breakdown_total(oi.gst_breakdown) * oi.approved_amount
               / nullif(oi.invoice_value, 0), 2),
         case oi.finance_payment_status
              when 'GST reconciled & closed'     then 'claimed'
              when 'GST not applicable & closed' then 'no_gst'
              else 'not_reconciled' end,
         jsonb_build_object(
             'invoice_no',      oi.invoice_no,
             'supplier',        s.entity_name,
             'supplier_number', s.supplier_number,
             'finance_status',  oi.finance_payment_status,
             'job_card_number', jc.job_card_number,
             'vehicle',         jc.vehicle_number,
             'batch_number',    bs.batch_number,
             'vehicle_count',   (select count(distinct v.vehicle_number)
                                 from public.batch_service_vehicles v
                                 where v.batch_service_id = bs.id))
  from   public.outsource_invoices oi
  left join public.job_cards      jc on jc.id = oi.job_card_id
  left join public.batch_services bs on bs.id = oi.batch_service_id
  left join public.suppliers      s  on s.id  = coalesce(jc.supplier_id, bs.supplier_id)
  where  oi.company = p_company
    and  oi.purchase_invoice_id is null
    and  oi.finance_payment_status in ('Accepted', 'GST reconciled & closed', 'GST not applicable & closed')
    and  (bs.id is null or bs.status = 'Active')

  union all

  -- Vehicles sold between the companies: in both ledgers, opposite ways round.
  select c.created_at, 3, c.id,
         case when c.old_company = p_company then 'vehicle_sold' else 'vehicle_bought' end,
         (c.created_at at time zone 'Asia/Kolkata')::date,
         0::numeric,
         case when c.old_company = p_company then c.sale_value else -c.sale_value end,
         round(c.sale_value * c.gst_percent / (100 + c.gst_percent), 2),
         'inter_company',
         jsonb_build_object(
             'vehicle',      c.registration_number,
             'other_company', case when c.old_company = p_company then c.new_company else c.old_company end,
             'gst_percent',  c.gst_percent,
             'performed_by', c.performed_by_name)
  from   public.vehicle_company_changes c
  where  c.kind = 'sale'
    and  p_company in (c.old_company, c.new_company)

  union all

  -- MAIN-163: reconciliation adjustments. Placed at the end of their as-of day, or when
  -- posted if that is earlier (today's). A reversed one stays as a line but adds nothing;
  -- its amount is in `detail`.
  select least(public.end_of_ist_day(a.as_of), a.created_at), 4, a.id,
         case when a.status = 'Reversed' then 'reversed_adjustment' else 'adjustment' end,
         a.as_of,
         case when a.status = 'Active' and a.balance = 'spent' then a.amount else 0 end,
         case when a.status = 'Active' and a.balance = 'owed'  then a.amount else 0 end,
         null::numeric,
         'adjustment',
         jsonb_build_object(
             'balance',           a.balance,
             'amount',            a.amount,
             'as_of',             a.as_of,
             'confirmed_against', a.confirmed_against,
             'system_balance',    a.system_balance,
             'confirmed_balance', a.confirmed_balance,
             'reason',            a.reason,
             'created_by',        u.name,
             'created_at',        a.created_at,
             'reversed_at',       a.reversed_at,
             'reversed_by',       ru.name,
             'reverse_reason',    a.reverse_reason)
  from   public.company_ledger_adjustments a
  left join public.users u  on u.id  = a.created_by
  left join public.users ru on ru.id = a.reversed_by
  where  a.company = p_company

  union all

  -- MAIN-159: spares transferred between the companies. The vehicle's company spends the
  -- amount and owes it; the supplying company's spending goes down by it and it is owed.
  -- GST moves with the spending. A reversal is its own line, the other way round, on the
  -- day the spare was removed.
  select x.at, x.seq, t.id,
         case when t.to_company = p_company then 'spare_transfer_in' else 'spare_transfer_out' end
             || case when x.reversal then '_reversed' else '' end,
         (x.at at time zone 'Asia/Kolkata')::date,
         x.sign * case when t.to_company = p_company then t.amount else -t.amount end,
         x.sign * case when t.to_company = p_company then -t.amount else t.amount end,
         x.sign * case when t.to_company = p_company then t.gst else -t.gst end,
         'inter_company',
         jsonb_build_object(
             'job_card_number', t.job_card_number,
             'vehicle',         t.vehicle_number,
             'part',            t.part_name,
             'part_code',       (select pc.part_code from public.parts pc where pc.id = t.part_id),
             'unit',            t.unit,
             'quantity',        t.quantity,
             'amount',          t.amount,
             'gst_breakdown',   t.gst_breakdown,
             'other_company',   case when t.to_company = p_company then t.from_company else t.to_company end,
             'source',          t.source,
             'posted_at',       t.posted_at,
             'posted_by',       t.posted_by_name,
             'reversed_at',     t.reversed_at,
             'reversed_by',     t.reversed_by_name)
  from   public.spare_transfers t
  cross join lateral (
      select t.posted_at as at, 5 as seq, 1 as sign, false as reversal
      union all
      select t.reversed_at, 6, -1, true where t.status = 'Reversed'
  ) x
  where  p_company in (t.from_company, t.to_company)

  union all

  -- MAIN-160: a job card invoice that stays with one company (from before go-live,
  -- MAIN-161) on a card that belongs to the other moves its Approved Amount across,
  -- like a spare transfer, while finance has it accepted.
  select coalesce(oi.accepted_at, oi.updated_at), 7, oi.id,
         case when o.owner = p_company then 'invoice_transfer_in' else 'invoice_transfer_out' end,
         oi.date_of_activity,
         case when o.owner = p_company then oi.approved_amount else -oi.approved_amount end,
         case when o.owner = p_company then -oi.approved_amount else oi.approved_amount end,
         (case when o.owner = p_company then 1 else -1 end)
             * round(public.gst_breakdown_total(oi.gst_breakdown) * oi.approved_amount
                     / nullif(oi.invoice_value, 0), 2),
         'inter_company',
         jsonb_build_object(
             'invoice_no',      oi.invoice_no,
             'supplier',        s.entity_name,
             'supplier_number', s.supplier_number,
             'finance_status',  oi.finance_payment_status,
             'job_card_number', jc.job_card_number,
             'vehicle',         jc.vehicle_number,
             'other_company',   case when o.owner = p_company then oi.company else o.owner end)
  from   public.outsource_invoices oi
  join   public.job_cards jc on jc.id = oi.job_card_id
  left join public.suppliers s on s.id = jc.supplier_id
  cross join lateral (
      select public.vehicle_company_at(jc.vehicle_number, jc.created_at at time zone 'UTC') as owner) o
  where  oi.finance_payment_status in ('Accepted', 'GST reconciled & closed', 'GST not applicable & closed')
    and  o.owner in ('nvs_travels', 'nvs_travel_solutions')
    and  o.owner <> oi.company
    and  p_company in (oi.company, o.owner)

  union all

  -- MAIN-187: the other company's scrap used on a refurbishment, at the value the exec
  -- gave. Like a spare transfer: the Billed to company spends the value and owes it; the
  -- supplying company's spending goes down by it and it is owed. GST moves with the
  -- spending. Refurbishment lines cannot change, so there is no reversal.
  select t.posted_at, 8, t.id,
         case when t.to_company = p_company then 'scrap_transfer_in' else 'scrap_transfer_out' end,
         (t.posted_at at time zone 'Asia/Kolkata')::date,
         case when t.to_company = p_company then t.amount else -t.amount end,
         case when t.to_company = p_company then -t.amount else t.amount end,
         case when t.to_company = p_company then t.gst else -t.gst end,
         'inter_company',
         jsonb_build_object(
             'purchase_number', t.purchase_number,
             'part',            t.part_name,
             'part_code',       (select pc.part_code from public.parts pc where pc.id = t.part_id),
             'unit',            t.unit,
             'quantity',        t.quantity,
             'amount',          t.amount,
             'gst_rate',        t.gst_rate,
             'other_company',   case when t.to_company = p_company then t.from_company else t.to_company end,
             'posted_at',       t.posted_at,
             'posted_by',       t.posted_by_name)
  from   public.scrap_transfers t
  where  p_company in (t.from_company, t.to_company)
$function$;

-- advance_ledger_lines
CREATE OR REPLACE FUNCTION public.advance_ledger_lines()
 RETURNS TABLE(person text, company text, entry_at timestamp with time zone, line_id uuid, kind text, amount numeric, counts boolean, due_date date, invoice_no text, job_card_number integer, batch_number integer, detail jsonb)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  with active_links as (
      select l.*, r.paid_on, r.amount as using_paid, r.created_at as using_created_at
      from   public.advance_repayment_links l
      join   public.advance_repayments r on r.id = l.repayment_id and r.status = 'Active'
  ),
  inv_paid as (
      select al.invoice_id as iid, sum(al.amount) as paid
      from   active_links al where al.invoice_id is not null group by al.invoice_id
  ),
  adv_used as (
      select al.advance_id as aid, sum(al.amount) as used,
             jsonb_agg(jsonb_build_object('repayment_id', al.repayment_id, 'paid_on', al.paid_on,
                                          'amount', al.amount, 'adjustment_only', al.using_paid = 0)
                       order by al.using_created_at, al.repayment_id) as used_in
      from   active_links al where al.advance_id is not null group by al.advance_id
  ),
  rep_links as (
      select l.repayment_id as rid,
             jsonb_agg(jsonb_build_object('invoice_id', l.invoice_id, 'invoice_no', oi.invoice_no,
                                          'job_card_number', jc.job_card_number, 'batch_number', bs.batch_number,
                                          'purchase_invoice_number', pi.purchase_number, 'purchase_invoice_kind', pi.kind,
                                          'supplier', s.entity_name, 'supplier_number', s.supplier_number, 'amount', l.amount)
                       order by l.created_at, l.id) filter (where l.invoice_id is not null) as paid_against,
             jsonb_agg(jsonb_build_object('advance_id', l.advance_id, 'paid_on', ar.paid_on, 'amount', l.amount)
                       order by l.created_at, l.id) filter (where l.advance_id is not null) as advances_used
      from   public.advance_repayment_links l
      left join public.outsource_invoices oi on oi.id = l.invoice_id
      left join public.job_cards         jc on jc.id = oi.job_card_id
      left join public.batch_services    bs on bs.id = oi.batch_service_id
      left join public.purchase_invoices pi on pi.id = oi.purchase_invoice_id
      left join public.suppliers         s  on s.id  = coalesce(jc.supplier_id, bs.supplier_id, pi.supplier_id)
      left join public.advance_repayments ar on ar.id = l.advance_id
      group  by l.repayment_id
  )
  select oi.paid_by, oi.company, coalesce(oi.accepted_at, oi.updated_at), oi.id, 'advance',
         oi.advance_amount, true, public.invoice_submitted_day(oi),
         oi.invoice_no, jc.job_card_number, bs.batch_number,
         jsonb_build_object(
             'supplier', s.entity_name, 'supplier_number', s.supplier_number, 'supplier_id', s.id,
             'approved', oi.approved_amount, 'to_supplier', oi.approved_amount - oi.advance_amount,
             'purchase_invoice_id', oi.purchase_invoice_id,
             'purchase_invoice_number', pi.purchase_number,
             'purchase_invoice_kind', pi.kind)
         || jsonb_build_object(
             'paid',      coalesce(ip.paid, 0),
             'still_due', oi.advance_amount - coalesce(ip.paid, 0))
  from   public.outsource_invoices oi
  left join public.job_cards         jc on jc.id = oi.job_card_id
  left join public.batch_services    bs on bs.id = oi.batch_service_id
  left join public.purchase_invoices pi on pi.id = oi.purchase_invoice_id
  left join public.suppliers         s  on s.id  = coalesce(jc.supplier_id, bs.supplier_id, pi.supplier_id)
  left join inv_paid ip on ip.iid = oi.id
  where  oi.finance_payment_status in ('Accepted', 'GST reconciled & closed', 'GST not applicable & closed')
    and  (bs.id is null or bs.status = 'Active')
    and  oi.advance_amount > 0
    and  oi.paid_by = any(public.advance_people())

  union all

  select r.person, r.company, r.created_at, r.id,
         case when r.status = 'Cancelled' then 'cancelled'
              when r.is_advance          then 'advance_paid'
              else 'repayment' end,
         -r.amount, r.status = 'Active', null, null, null, null,
         jsonb_build_object(
             'paid_on', r.paid_on, 'payment_method', r.payment_method, 'bank', r.bank, 'utr', r.utr,
             'recorded_by', ru.name, 'cancelled_at', r.cancelled_at,
             'cancelled_by', cu.name, 'cancel_reason', r.cancel_reason)
         || jsonb_build_object(
             'amount',        r.amount,
             'is_advance',    r.is_advance,
             'paid_against',  coalesce(rl.paid_against, '[]'::jsonb),
             'advances_used', coalesce(rl.advances_used, '[]'::jsonb),
             'used',          coalesce(au.used, 0),
             'left',          case when r.is_advance then r.amount - coalesce(au.used, 0) end,
             'used_in',       coalesce(au.used_in, '[]'::jsonb))
  from   public.advance_repayments r
  left join public.users ru on ru.id = r.recorded_by
  left join public.users cu on cu.id = r.cancelled_by
  left join rep_links rl on rl.rid = r.id
  left join adv_used  au on au.aid = r.id
$function$;

-- get_blocking_scrap_for_issue_part
CREATE OR REPLACE FUNCTION public.get_blocking_scrap_for_issue_part(p_issue_part_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
    SELECT jsonb_build_object(
        'is_blocking',           true,
        'scrap_inventory_id',    si.id,
        'part_name',             si.part_name_snapshot,
        'part_code',             public.part_code(si),
        'status',                si.status,
        'downstream_record_type', CASE
            WHEN si.status = 'sold'                  THEN 'disposal'
            WHEN si.status = 'written_off'           THEN 'writeoff'
            WHEN si.status IN ('refurbished',
                               'sent_for_refurbishment') THEN 'refurbishment'
            ELSE NULL
        END,
        'downstream_record_id', CASE
            WHEN si.status = 'sold' THEN (
                SELECT sdi.disposal_id
                FROM   public.scrap_disposal_items sdi
                WHERE  sdi.scrap_inventory_id = si.id
                LIMIT  1
            )
            WHEN si.status = 'written_off' THEN (
                SELECT swi.writeoff_id
                FROM   public.scrap_writeoff_items swi
                WHERE  swi.scrap_inventory_id = si.id
                LIMIT  1
            )
            ELSE NULL
        END
    )
    FROM  public.scrap_inventory si
    WHERE si.source_issue_part_id = p_issue_part_id
      AND si.status IN (
              'sold', 'written_off',
              'refurbished', 'sent_for_refurbishment'
          )
    LIMIT 1
$function$;

-- spare_transfer_quote
CREATE OR REPLACE FUNCTION public.spare_transfer_quote(p_issue_part_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
    v_ip   record;
    v_to   text;
    v_from text;
    v_qty  numeric;
    v_q    jsonb;
BEGIN
    SELECT ip.*, jc.id AS jc_id, jc.job_card_number, jc.vehicle_number, p.name AS part_name, p.part_code, p.unit
    INTO   v_ip
    FROM   public.issue_parts ip
    JOIN   public.issues    i  ON i.id = ip.issue_id
    JOIN   public.job_cards jc ON jc.id = i.job_card_id
    JOIN   public.parts     p  ON p.id = ip.part_id
    WHERE  ip.id = p_issue_part_id;

    IF NOT FOUND THEN
        RETURN NULL;
    END IF;

    v_to   := public.job_card_stock_company(v_ip.jc_id);
    v_from := CASE v_to WHEN 'nvs_travels' THEN 'nvs_travel_solutions' ELSE 'nvs_travels' END;
    v_qty  := coalesce((v_ip.stock_draws ->> v_from)::numeric, 0);

    IF v_qty <= 0 THEN
        RETURN NULL;
    END IF;

    v_q := public.spare_draw_quote(p_issue_part_id, v_from);

    RETURN jsonb_build_object(
        'issue_part_id',   p_issue_part_id,
        'part_id',         v_ip.part_id,
        'part_name',       v_ip.part_name,
        'part_code',       v_ip.part_code,
        'unit',            v_ip.unit,
        'from_company',    v_from,
        'to_company',      v_to,
        'quantity',        v_qty,
        'own_quantity',    v_ip.quantity_used - v_qty,
        'amount',          v_q -> 'amount',
        'gst',             v_q -> 'gst',
        'gst_breakdown',   v_q -> 'gst_breakdown',
        'job_card_number', v_ip.job_card_number,
        'vehicle',         v_ip.vehicle_number);
END;
$function$;

-- deduct_part_from_inventory
CREATE OR REPLACE FUNCTION public.deduct_part_from_inventory()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
    v_job_card_id   uuid;
    v_job_card_type text;
    v_location_id   uuid;
    v_first         text;
    v_second        text;
    v_have_first    numeric;
    v_have_total    numeric;
    v_take_first    numeric;
    v_part          record;
    v_location      text;
BEGIN
    SELECT jc.id, jc.type, jc.location_id INTO v_job_card_id, v_job_card_type, v_location_id
    FROM   public.issues    i
    JOIN   public.job_cards jc ON jc.id = i.job_card_id
    WHERE  i.id = NEW.issue_id;

    IF v_job_card_type = 'Outsource' THEN
        NEW.stock_draws := '{}'::jsonb;
        RETURN NEW;
    END IF;

    IF v_location_id IS NULL THEN
        RAISE EXCEPTION 'Cannot change stock without a workshop location.';
    END IF;

    v_first  := public.job_card_stock_company(v_job_card_id);
    v_second := CASE v_first WHEN 'nvs_travels' THEN 'nvs_travel_solutions' ELSE 'nvs_travels' END;

    -- Both rows locked, in a fixed order, before either is read.
    PERFORM 1 FROM public.part_stock
    WHERE  part_id = NEW.part_id AND location_id = v_location_id
    ORDER  BY company
    FOR UPDATE;

    SELECT coalesce(sum(quantity) FILTER (WHERE company = v_first), 0), coalesce(sum(quantity), 0)
    INTO   v_have_first, v_have_total
    FROM   public.part_stock
    WHERE  part_id = NEW.part_id AND location_id = v_location_id;

    SELECT name, unit, part_code INTO v_part FROM public.parts WHERE id = NEW.part_id;

    IF v_have_total < NEW.quantity_used THEN
        SELECT name INTO v_location FROM public.workshop_locations WHERE id = v_location_id;
        RAISE EXCEPTION 'Not enough stock: % has % available at %, needed %.',
            COALESCE(public.part_label(NEW.part_id, v_part.name), 'part'), v_have_total, COALESCE(v_location, 'this location'), NEW.quantity_used;
    END IF;

    v_take_first := least(v_have_first, NEW.quantity_used);

    IF NEW.quantity_used - v_take_first > 0
       AND auth.uid() IS NOT NULL
       AND coalesce(current_setting('app.spare_transfer', true), '') <> 'on' THEN
        RAISE EXCEPTION '%: % must be transferred from %, which holds the stock at this workshop.',
            public.part_label(NEW.part_id, v_part.name),
            CASE WHEN v_take_first > 0
                 THEN format('%s %s are under %s, the other %s', v_take_first, coalesce(v_part.unit, ''),
                             public.stock_company_label(v_first), NEW.quantity_used - v_take_first)
                 ELSE format('%s has none, so all %s', public.stock_company_label(v_first), NEW.quantity_used)
            END,
            public.stock_company_label(v_second)
            USING HINT = 'NEEDS_TRANSFER',
                  DETAIL = json_build_object('part_id', NEW.part_id, 'part_name', v_part.name, 'part_code', v_part.part_code, 'unit', v_part.unit,
                                             'to_company', v_first, 'from_company', v_second,
                                             'own_quantity', v_take_first,
                                             'quantity', NEW.quantity_used - v_take_first)::text;
    END IF;

    NEW.stock_draws := '{}'::jsonb;

    IF v_take_first > 0 THEN
        PERFORM public.apply_part_stock_delta(NEW.part_id, v_location_id, v_first, -v_take_first);
        NEW.stock_draws := NEW.stock_draws || jsonb_build_object(v_first, v_take_first);
    END IF;
    IF NEW.quantity_used - v_take_first > 0 THEN
        PERFORM public.apply_part_stock_delta(NEW.part_id, v_location_id, v_second, -(NEW.quantity_used - v_take_first));
        NEW.stock_draws := NEW.stock_draws || jsonb_build_object(v_second, NEW.quantity_used - v_take_first);
    END IF;

    RETURN NEW;
END;
$function$;

-- stock_cost_on_issue_part_change
CREATE OR REPLACE FUNCTION public.stock_cost_on_issue_part_change()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
    v_company text;
    v_qty     numeric;
    v_part    record;
BEGIN
    -- Closure writes outsource_part_disposition onto spares; nothing that costs them.
    IF TG_OP = 'UPDATE'
       AND (NEW.part_id, NEW.issue_id, NEW.quantity_used, NEW.stock_draws, NEW.added_at)
           IS NOT DISTINCT FROM (OLD.part_id, OLD.issue_id, OLD.quantity_used, OLD.stock_draws, OLD.added_at) THEN
        RETURN NULL;
    END IF;

    IF TG_OP IN ('UPDATE', 'DELETE') THEN
        FOR v_company IN
            SELECT k FROM jsonb_object_keys(OLD.stock_draws) k
            UNION SELECT 'nvs_travels' WHERE OLD.stock_draws = '{}'::jsonb
        LOOP
            PERFORM public.rebuild_part_cost(OLD.part_id, v_company);
        END LOOP;
    END IF;

    IF TG_OP IN ('INSERT', 'UPDATE') THEN
        FOR v_company IN
            SELECT k FROM jsonb_object_keys(NEW.stock_draws) k
            UNION SELECT 'nvs_travels' WHERE NEW.stock_draws = '{}'::jsonb
        LOOP
            PERFORM public.rebuild_part_cost(NEW.part_id, v_company);
        END LOOP;

        IF TG_OP = 'INSERT' AND auth.uid() IS NOT NULL THEN
            SELECT d.company, sum(d.quantity) INTO v_company, v_qty
            FROM   public.stock_cost_draws d
            WHERE  d.issue_part_id = NEW.id AND d.unit_cost IS NULL
            GROUP  BY d.company
            LIMIT  1;

            IF v_qty IS NOT NULL THEN
                SELECT name, unit, part_code INTO v_part FROM public.parts WHERE id = NEW.part_id;
                RAISE EXCEPTION 'No price is recorded for % (%): some of its stock never came in on a recorded purchase.',
                    public.part_label(NEW.part_id, v_part.name), public.stock_company_label(v_company)
                    USING HINT = 'PART_NEEDS_PRICE',
                          DETAIL = json_build_object('part_id', NEW.part_id, 'part_name', v_part.name, 'part_code', v_part.part_code,
                                                     'unit', v_part.unit, 'company', v_company,
                                                     'quantity', v_qty)::text;
            END IF;
        END IF;
    END IF;

    RETURN NULL;
END;
$function$;

-- set_stock_audit_reasons
CREATE OR REPLACE FUNCTION public.set_stock_audit_reasons(p_audit_id uuid, p_items jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
    v_role      text;
    v_status    text;
    r           RECORD;
    l           RECORD;
    v_item_id   uuid;
    v_variance  numeric;
    v_part_name text;
    v_total     numeric;
    v_sort      integer;
BEGIN
    SELECT role INTO v_role FROM public.users WHERE id = auth.uid();
    IF v_role IS NULL OR v_role NOT IN ('finance', 'super_admin') THEN
        RAISE EXCEPTION 'Only finance or a super admin can explain an audit mismatch.';
    END IF;

    SELECT status INTO v_status FROM public.stock_audits WHERE id = p_audit_id FOR UPDATE;
    IF v_status IS NULL THEN
        RAISE EXCEPTION 'That audit no longer exists.';
    END IF;
    IF v_status <> 'review' THEN
        RAISE EXCEPTION 'Reasons can only be set while the audit is under review. This one is %.', v_status;
    END IF;

    FOR r IN
        SELECT (elem->>'part_id')::uuid AS part_id,
               COALESCE(NULLIF(elem->>'company', ''), 'nvs_travels') AS company,
               COALESCE(elem->'lines', '[]'::jsonb) AS lines
        FROM   jsonb_array_elements(p_items) AS elem
    LOOP
        v_item_id := NULL;
        SELECT id, variance, public.part_label(part_id, part_name_snapshot) INTO v_item_id, v_variance, v_part_name
        FROM   public.stock_audit_items
        WHERE  audit_id = p_audit_id AND part_id = r.part_id AND company = r.company;

        IF v_item_id IS NULL THEN
            RAISE EXCEPTION 'One of those parts is not part of this audit.';
        END IF;

        DELETE FROM public.stock_audit_item_reasons WHERE audit_item_id = v_item_id;

        v_total := 0;
        v_sort  := 0;

        FOR l IN
            SELECT round((e->>'quantity')::numeric, 2) AS quantity,
                   NULLIF(btrim(COALESCE(e->>'reason', '')), '') AS reason,
                   NULLIF(btrim(COALESCE(e->>'notes',  '')), '') AS notes
            FROM   jsonb_array_elements(r.lines) AS e
        LOOP
            IF l.quantity IS NULL OR l.quantity <= 0 THEN
                RAISE EXCEPTION 'Every reason needs a quantity above zero (%).', v_part_name;
            END IF;
            IF l.reason IS NULL THEN
                RAISE EXCEPTION 'Every line needs a reason (%).', v_part_name;
            END IF;
            IF l.reason NOT IN ('missing', 'stolen', 'damaged', 'found', 'other') THEN
                RAISE EXCEPTION 'Unknown reason "%".', l.reason;
            END IF;
            IF l.reason = 'other' AND l.notes IS NULL THEN
                RAISE EXCEPTION 'A note is required when the reason is Other (%).', v_part_name;
            END IF;
            IF l.reason = 'found' AND COALESCE(v_variance, 0) <= 0 THEN
                RAISE EXCEPTION 'Found / excess only applies where more was counted than expected (%).', v_part_name;
            END IF;
            IF l.reason IN ('missing', 'stolen', 'damaged') AND COALESCE(v_variance, 0) >= 0 THEN
                RAISE EXCEPTION 'Missing, Stolen and Damaged only apply to a shortfall (%).', v_part_name;
            END IF;

            INSERT INTO public.stock_audit_item_reasons (audit_item_id, quantity, reason, notes, sort_order)
            VALUES (v_item_id, l.quantity, l.reason, l.notes, v_sort);

            v_total := v_total + l.quantity;
            v_sort  := v_sort + 1;
        END LOOP;

        IF v_total > abs(COALESCE(v_variance, 0)) THEN
            RAISE EXCEPTION 'The quantities for "%" add up to %, more than the difference of %.',
                v_part_name, v_total, abs(COALESCE(v_variance, 0));
        END IF;
    END LOOP;
END;
$function$;

-- complete_stock_audit
CREATE OR REPLACE FUNCTION public.complete_stock_audit(p_audit_id uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
    v_role        text;
    v_name        text;
    v_status      text;
    v_location    uuid;
    r             RECORD;
    v_live        numeric;
    v_unit_value  numeric;
    v_total       integer := 0;
    v_var_parts   integer := 0;
    v_net_units   numeric := 0;
    v_net_value   numeric := 0;
    v_unvalued    integer := 0;
    v_unexplained integer;
BEGIN
    SELECT role, name INTO v_role, v_name FROM public.users WHERE id = auth.uid();
    IF v_role IS NULL OR v_role NOT IN ('finance', 'super_admin') THEN
        RAISE EXCEPTION 'Only finance or a super admin can complete a stock audit.';
    END IF;

    SELECT status, location_id INTO v_status, v_location
    FROM   public.stock_audits WHERE id = p_audit_id FOR UPDATE;

    IF v_status IS NULL THEN
        RAISE EXCEPTION 'That audit no longer exists.';
    END IF;
    IF v_status <> 'review' THEN
        RAISE EXCEPTION 'Only an audit under review can be completed. This one is %.', v_status;
    END IF;

    SELECT count(*) INTO v_unexplained
    FROM   public.stock_audit_items i
    WHERE  i.audit_id = p_audit_id
      AND  i.variance <> 0
      AND  COALESCE((SELECT sum(l.quantity)
                     FROM   public.stock_audit_item_reasons l
                     WHERE  l.audit_item_id = i.id), 0) <> abs(i.variance);

    IF v_unexplained > 0 THEN
        RAISE EXCEPTION '% mismatch(es) still need reasons that add up to the difference before the audit can be completed.', v_unexplained;
    END IF;

    FOR r IN
        SELECT * FROM public.stock_audit_items
        WHERE  audit_id = p_audit_id
        ORDER  BY part_name_snapshot, company
    LOOP
        SELECT quantity INTO v_live
        FROM   public.part_stock
        WHERE  part_id = r.part_id AND location_id = v_location AND company = r.company;
        v_live := COALESCE(v_live, 0);

        -- Latest purchase price per unit, net of discount and before GST — the same
        -- arithmetic purchase_invoice_items.line_total uses.
        SELECT (pii.quantity * pii.unit_price - pii.discount_amount) / NULLIF(pii.quantity, 0)
        INTO   v_unit_value
        FROM   public.purchase_invoice_items pii
        JOIN   public.purchase_invoices pi ON pi.id = pii.invoice_id
        WHERE  pii.part_id = r.part_id
        ORDER  BY pi.invoice_date DESC, pi.created_at DESC
        LIMIT  1;

        IF COALESCE(r.variance, 0) <> 0 THEN
            -- apply_part_stock_delta guards this too, but it cannot know the count is
            -- what pushed the workshop negative, so check here for a usable message.
            IF v_live + r.variance < 0 THEN
                RAISE EXCEPTION 'Cannot write off % of "%" (%): only % left at this workshop after activity during the audit. Re-count that part and run a fresh audit.',
                    abs(r.variance), public.part_label(r.part_id, r.part_name_snapshot), public.stock_company_label(r.company), v_live;
            END IF;

            PERFORM public.apply_part_stock_delta(r.part_id, v_location, r.company, r.variance);

            v_var_parts := v_var_parts + 1;
            v_net_units := v_net_units + r.variance;

            IF v_unit_value IS NULL THEN
                v_unvalued := v_unvalued + 1;
            ELSE
                v_net_value := v_net_value + round(r.variance * v_unit_value, 2);
            END IF;

            -- One scrap item per Damaged line, so each keeps its own comment. Parts set
            -- to skip scrap at job card closure skip it here too.
            INSERT INTO public.scrap_inventory (
                source_audit_reason_id, part_id_snapshot, part_name_snapshot,
                part_number_snapshot, quantity_snapshot, unit_snapshot, notes,
                status, location_id, company, created_by
            )
            SELECT l.id, r.part_id, r.part_name_snapshot, r.part_number_snapshot,
                   l.quantity, r.unit_snapshot, l.notes,
                   'in_storage'::public.scrap_item_status, v_location, r.company, auth.uid()
            FROM   public.stock_audit_item_reasons l
            JOIN   public.parts p ON p.id = r.part_id
            WHERE  l.audit_item_id = r.id
              AND  l.reason = 'damaged'
              AND  NOT p.default_exclude_from_scrap;
        END IF;

        UPDATE public.stock_audit_items
        SET moved_during_audit  = v_live - r.system_qty,
            applied_delta       = COALESCE(r.variance, 0),
            final_qty           = v_live + COALESCE(r.variance, 0),
            unit_value_snapshot = v_unit_value,
            variance_value      = CASE
                                      WHEN v_unit_value IS NULL THEN NULL
                                      ELSE round(COALESCE(r.variance, 0) * v_unit_value, 2)
                                  END
        WHERE id = r.id;

        v_total := v_total + 1;
    END LOOP;

    UPDATE public.stock_audits
    SET status            = 'completed',
        completed_by      = auth.uid(),
        completed_by_name = COALESCE(v_name, ''),
        completed_at      = now(),
        total_parts       = v_total,
        variance_parts    = v_var_parts,
        net_units         = v_net_units,
        net_value         = v_net_value,
        unvalued_parts    = v_unvalued
    WHERE id = p_audit_id;

    RETURN p_audit_id;
END;
$function$;

-- record_refurbishment
CREATE OR REPLACE FUNCTION public.record_refurbishment(p_invoice jsonb, p_lines jsonb)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
    v_location    uuid := NULLIF(p_invoice->>'location_id', '')::uuid;
    v_supplier_id uuid := NULLIF(p_invoice->>'supplier_id', '')::uuid;
    v_supplier    text;
    v_inv_date    date := NULLIF(p_invoice->>'invoice_date', '')::date;
    v_inv_value   numeric := NULLIF(p_invoice->>'invoice_value', '')::numeric;
    v_approved    numeric := NULLIF(p_invoice->>'approved_amount', '')::numeric;
    v_advance     numeric := NULLIF(p_invoice->>'advance_amount', '')::numeric;
    v_total       numeric;
    v_invoice_id  uuid;
    v_line        jsonb;
    v_scrap_id    uuid;
    v_scrap       public.scrap_inventory%ROWTYPE;
    v_final_scrap uuid;
    v_part_id     uuid;
    v_part_name   text;
    v_part_number text;
    v_part_unit   text;
    v_refurb_id   uuid;
    v_item_id     uuid;
    v_quantity    numeric;
    v_unit_price  numeric;
    v_comment     text;
    v_seen        uuid[] := '{}';
    v_billed_to   text := NULLIF(p_invoice->>'billed_to', '');
    v_refurb_row  uuid;
    v_transfer    numeric;
    v_unit_cost   numeric;
    v_limit       numeric;
    v_gst_rate    numeric;
    v_purchase_no integer;
    v_posted_by   text;
BEGIN
    IF NOT public.is_maintenance_exec() THEN
        RAISE EXCEPTION '%', json_build_object(
            'error_code',    'UNAUTHORIZED',
            'error_message', 'Only maintenance executives can record a refurbishment.',
            'details',       null
        )::text;
    END IF;

    IF NULLIF(btrim(COALESCE(p_invoice->>'invoice_number', '')), '') IS NULL
       OR v_supplier_id IS NULL
       OR v_inv_date IS NULL
       OR v_location IS NULL THEN
        RAISE EXCEPTION '%', json_build_object(
            'error_code',    'INVOICE_INCOMPLETE',
            'error_message', 'Supplier, invoice number, invoice date and workshop are required.',
            'details',       null
        )::text;
    END IF;

    IF v_billed_to IS NULL OR v_billed_to NOT IN ('nvs_travels', 'nvs_travel_solutions') THEN
        RAISE EXCEPTION '%', json_build_object(
            'error_code',    'BILLED_TO_REQUIRED',
            'error_message', 'Choose who the refurbishment is billed to.',
            'details',       null
        )::text;
    END IF;

    SELECT entity_name INTO v_supplier
    FROM   public.suppliers
    WHERE  id = v_supplier_id AND status = 'approved';

    IF NOT FOUND THEN
        RAISE EXCEPTION '%', json_build_object(
            'error_code',    'SUPPLIER_NOT_APPROVED',
            'error_message', 'Choose an approved supplier.',
            'details',       null
        )::text;
    END IF;

    IF NULLIF(btrim(COALESCE(p_invoice->>'invoice_file_url', '')), '') IS NULL THEN
        RAISE EXCEPTION '%', json_build_object(
            'error_code',    'INVOICE_FILE_REQUIRED',
            'error_message', 'Attach the invoice file.',
            'details',       null
        )::text;
    END IF;

    -- The same rules as the invoice form on a job card or multi-vehicle invoice.
    IF v_inv_date > (now() AT TIME ZONE 'Asia/Kolkata')::date
       OR NULLIF(p_invoice->>'paid_by', '') IS NULL
       OR NULLIF(p_invoice->>'maintenance_payment_status', '') IS NULL
       OR v_inv_value IS NULL OR v_inv_value <= 0
       OR v_approved  IS NULL OR v_approved  < 0 OR v_approved > v_inv_value
       OR v_advance   IS NULL OR v_advance   < 0 OR v_advance  > v_approved THEN
        RAISE EXCEPTION '%', json_build_object(
            'error_code',    'INVOICE_DETAILS_INVALID',
            'error_message', 'Check the invoice details.',
            'details',       null
        )::text;
    END IF;

    IF jsonb_array_length(COALESCE(p_lines, '[]'::jsonb)) = 0 THEN
        RAISE EXCEPTION '%', json_build_object(
            'error_code',    'NO_LINES',
            'error_message', 'Add at least one refurbished part.',
            'details',       null
        )::text;
    END IF;

    -- In id order, so two invoices touching the same rows cannot deadlock.
    PERFORM 1
    FROM    public.scrap_inventory
    WHERE   id IN (SELECT (l->>'scrap_inventory_id')::uuid
                   FROM   jsonb_array_elements(p_lines) l
                   WHERE  l->>'scrap_inventory_id' IS NOT NULL)
    ORDER   BY id
    FOR UPDATE;

    -- Only this function may mark an invoice a refurbishment or add lines to one.
    PERFORM set_config('app.recording_refurbishment', 'on', true);

    INSERT INTO public.purchase_invoices
        (kind, invoice_number, supplier_id, supplier_name, invoice_date, notes, invoice_file_url, location_id, billed_to, created_by)
    VALUES (
        'refurbishment',
        btrim(p_invoice->>'invoice_number'),
        v_supplier_id,
        v_supplier,
        v_inv_date,
        NULLIF(p_invoice->>'notes', ''),
        btrim(p_invoice->>'invoice_file_url'),
        v_location,
        v_billed_to,
        auth.uid()
    )
    RETURNING id INTO v_invoice_id;

    FOR v_line IN SELECT * FROM jsonb_array_elements(p_lines)
    LOOP
        v_scrap_id   := NULLIF(v_line->>'scrap_inventory_id', '')::uuid;
        v_quantity   := round((v_line->>'quantity')::numeric, 2);
        v_unit_price := (v_line->>'unit_price')::numeric;
        v_comment    := NULLIF(btrim(COALESCE(v_line->>'comment', '')), '');

        IF v_quantity IS NULL OR v_quantity <= 0 THEN
            RAISE EXCEPTION '%', json_build_object(
                'error_code',    'INVALID_QUANTITY',
                'error_message', 'Every line needs a quantity above zero.',
                'details',       null
            )::text;
        END IF;
        IF v_unit_price IS NULL OR v_unit_price < 0 THEN
            RAISE EXCEPTION '%', json_build_object(
                'error_code',    'INVALID_PRICE',
                'error_message', 'Every line needs a unit price.',
                'details',       null
            )::text;
        END IF;

        IF v_scrap_id IS NOT NULL THEN
            IF v_scrap_id = ANY(v_seen) THEN
                RAISE EXCEPTION '%', json_build_object(
                    'error_code',    'DUPLICATE_SCRAP_ITEM',
                    'error_message', 'The same scrap item appears more than once.',
                    'details',       json_build_object('duplicate_id', v_scrap_id)
                )::text;
            END IF;
            v_seen := v_seen || v_scrap_id;

            SELECT * INTO v_scrap FROM public.scrap_inventory WHERE id = v_scrap_id;

            IF NOT FOUND OR v_scrap.status <> 'in_storage' THEN
                RAISE EXCEPTION '%', json_build_object(
                    'error_code',    'INVALID_SCRAP_ITEM',
                    'error_message', 'One of those scrap items is no longer in storage. Refresh and try again.',
                    'details',       json_build_object('scrap_inventory_id', v_scrap_id)
                )::text;
            END IF;
            IF v_scrap.location_id <> v_location THEN
                RAISE EXCEPTION '%', json_build_object(
                    'error_code',    'WRONG_WORKSHOP',
                    'error_message', format('"%s" is held at another workshop.', public.part_label(v_scrap.part_id_snapshot, v_scrap.part_name_snapshot)),
                    'details',       null
                )::text;
            END IF;
            IF v_quantity > v_scrap.quantity_snapshot THEN
                RAISE EXCEPTION '%', json_build_object(
                    'error_code',    'QUANTITY_EXCEEDS_SCRAP',
                    'error_message', format('Only %s of "%s" is in scrap.', v_scrap.quantity_snapshot, public.part_label(v_scrap.part_id_snapshot, v_scrap.part_name_snapshot)),
                    'details',       null
                )::text;
            END IF;

            -- Scrap belongs to a company too (MAIN-157). The other company's scrap may be
            -- used only as a transfer at a value the exec gives: above zero and below the
            -- part's latest purchase value incl. GST (MAIN-187). The refurbished stock is the
            -- Billed to company's, so the value moves between the companies in their ledgers.
            v_transfer := NULL;
            IF v_scrap.company <> v_billed_to THEN
                v_transfer  := round(NULLIF(v_line->>'transfer_value', '')::numeric, 2);
                v_unit_cost := public.part_latest_unit_cost(v_scrap.part_id_snapshot);

                IF v_unit_cost IS NULL OR v_unit_cost <= 0 THEN
                    RAISE EXCEPTION '%', json_build_object(
                        'error_code',    'TRANSFER_NO_PRICE',
                        'error_message', format('"%s" is %s scrap and has no purchase price, so it cannot be transferred to %s.',
                                                public.part_label(v_scrap.part_id_snapshot, v_scrap.part_name_snapshot),
                                                public.stock_company_label(v_scrap.company),
                                                public.stock_company_label(v_billed_to)),
                        'details',       json_build_object('scrap_inventory_id', v_scrap_id)
                    )::text;
                END IF;

                v_limit := round(v_quantity * v_unit_cost, 2);

                IF v_transfer IS NULL OR v_transfer <= 0 THEN
                    RAISE EXCEPTION '%', json_build_object(
                        'error_code',    'TRANSFER_VALUE_REQUIRED',
                        'error_message', format('"%s" is %s scrap. Enter a transfer value above ₹0 to use it for %s.',
                                                public.part_label(v_scrap.part_id_snapshot, v_scrap.part_name_snapshot),
                                                public.stock_company_label(v_scrap.company),
                                                public.stock_company_label(v_billed_to)),
                        'details',       json_build_object('scrap_inventory_id', v_scrap_id)
                    )::text;
                END IF;
                IF v_transfer >= v_limit THEN
                    RAISE EXCEPTION '%', json_build_object(
                        'error_code',    'TRANSFER_VALUE_TOO_HIGH',
                        'error_message', format('The transfer value of "%s" must be less than ₹%s, its purchase value.',
                                                public.part_label(v_scrap.part_id_snapshot, v_scrap.part_name_snapshot),
                                                to_char(v_limit, 'FM999999999990.00')),
                        'details',       json_build_object('scrap_inventory_id', v_scrap_id, 'limit', v_limit)
                    )::text;
                END IF;
            END IF;

            v_part_id := v_scrap.part_id_snapshot;
        ELSE
            v_part_id := NULLIF(v_line->>'original_part_id', '')::uuid;

            IF v_comment IS NULL THEN
                RAISE EXCEPTION '%', json_build_object(
                    'error_code',    'MISSING_COMMENT',
                    'error_message', 'A comment is required for a part that is not in the scrap list.',
                    'details',       null
                )::text;
            END IF;
        END IF;

        -- Locked so two invoices cannot each create a refurbished part for one original.
        SELECT name, part_number, unit INTO v_part_name, v_part_number, v_part_unit
        FROM   public.parts WHERE id = v_part_id FOR UPDATE;

        IF NOT FOUND THEN
            RAISE EXCEPTION '%', json_build_object(
                'error_code',    'INVALID_PART',
                'error_message', 'Choose the original part for every line.',
                'details',       null
            )::text;
        END IF;

        -- Matching on either side means a refurbished part that is scrapped and
        -- refurbished again goes back to the same part.
        v_refurb_id := NULL;
        SELECT refurbished_part_id INTO v_refurb_id
        FROM   public.refurbished_part_links
        WHERE  original_part_id = v_part_id OR refurbished_part_id = v_part_id
        LIMIT  1;

        IF v_refurb_id IS NULL THEN
            -- A part already carrying the refurbished name is that part (MAIN-148), so
            -- originals of the same name share one refurbished part.
            SELECT id INTO v_refurb_id
            FROM   public.parts
            WHERE  name_key = public.part_name_key(v_part_name || ' (Refurbished)');

            IF v_refurb_id IS NULL THEN
                INSERT INTO public.parts (name, part_number, unit, quantity_in_stock)
                VALUES (v_part_name || ' (Refurbished)', v_part_number, v_part_unit, 0)
                RETURNING id INTO v_refurb_id;
            END IF;

            INSERT INTO public.refurbished_part_links (refurbished_part_id, original_part_id)
            VALUES (v_refurb_id, v_part_id);
        END IF;

        -- The insert trigger adds the stock at the invoice's workshop.
        INSERT INTO public.purchase_invoice_items (invoice_id, part_id, quantity, unit_price, gst_rate)
        VALUES (v_invoice_id, v_refurb_id, v_quantity, v_unit_price, COALESCE((v_line->>'gst_rate')::numeric, 0))
        RETURNING id INTO v_item_id;

        v_final_scrap := NULL;
        IF v_scrap_id IS NOT NULL THEN
            IF v_quantity = v_scrap.quantity_snapshot THEN
                UPDATE public.scrap_inventory
                SET    status = 'refurbished', updated_at = now(), updated_by = auth.uid()
                WHERE  id = v_scrap_id;

                v_final_scrap := v_scrap_id;
            ELSE
                -- The original row keeps the remainder, so a sale or write-off of it
                -- still takes a whole row.
                UPDATE public.scrap_inventory
                SET    quantity_snapshot = quantity_snapshot - v_quantity,
                       updated_at = now(), updated_by = auth.uid()
                WHERE  id = v_scrap_id;

                INSERT INTO public.scrap_inventory (
                    source_ticket_id, source_job_card_id, source_issue_id,
                    source_issue_part_id, source_vehicle_number, source_audit_reason_id,
                    part_id_snapshot, part_name_snapshot, part_number_snapshot,
                    quantity_snapshot, unit_snapshot, description, notes, photos, status,
                    received_by, received_at, current_location,
                    outsource_part_disposition_snapshot,
                    outsource_vendor_credit_amount_snapshot,
                    location_id, company, created_by, updated_by
                ) VALUES (
                    v_scrap.source_ticket_id, v_scrap.source_job_card_id, v_scrap.source_issue_id,
                    v_scrap.source_issue_part_id, v_scrap.source_vehicle_number, v_scrap.source_audit_reason_id,
                    v_scrap.part_id_snapshot, v_scrap.part_name_snapshot, v_scrap.part_number_snapshot,
                    v_quantity, v_scrap.unit_snapshot, v_scrap.description, v_scrap.notes, v_scrap.photos, 'refurbished',
                    v_scrap.received_by, v_scrap.received_at, v_scrap.current_location,
                    v_scrap.outsource_part_disposition_snapshot,
                    v_scrap.outsource_vendor_credit_amount_snapshot,
                    v_scrap.location_id, v_scrap.company, v_scrap.created_by, auth.uid()
                )
                RETURNING id INTO v_final_scrap;

                -- The insert trigger re-derives the workshop and company from the job card.
                UPDATE public.scrap_inventory
                SET    location_id = v_scrap.location_id,
                       company     = v_scrap.company
                WHERE  id = v_final_scrap;
            END IF;
        END IF;

        INSERT INTO public.scrap_refurbishments (
            purchase_invoice_item_id, scrap_inventory_id, original_part_id,
            refurbished_part_id, quantity, comment, created_by
        ) VALUES (
            v_item_id, v_final_scrap, v_part_id, v_refurb_id, v_quantity, v_comment, auth.uid()
        )
        RETURNING id INTO v_refurb_row;

        IF v_transfer IS NOT NULL THEN
            IF v_purchase_no IS NULL THEN
                SELECT purchase_number INTO v_purchase_no FROM public.purchase_invoices WHERE id = v_invoice_id;
                SELECT name INTO v_posted_by FROM public.users WHERE id = auth.uid();
            END IF;
            v_gst_rate := COALESCE(public.part_latest_cost_gst_rate(v_scrap.part_id_snapshot), 0);

            INSERT INTO public.scrap_transfers (
                scrap_refurbishment_id, purchase_invoice_id, purchase_number, scrap_inventory_id,
                part_id, part_name, unit, quantity, from_company, to_company,
                amount, gst, gst_rate, limit_amount, posted_by, posted_by_name
            ) VALUES (
                v_refurb_row, v_invoice_id, v_purchase_no, v_final_scrap,
                v_scrap.part_id_snapshot, v_scrap.part_name_snapshot, v_scrap.unit_snapshot, v_quantity,
                v_scrap.company, v_billed_to,
                v_transfer, round(v_transfer * v_gst_rate / (100 + v_gst_rate), 2), v_gst_rate, v_limit,
                auth.uid(), v_posted_by
            );
        END IF;
    END LOOP;

    PERFORM set_config('app.recording_refurbishment', 'off', true);

    SELECT COALESCE(sum(line_total), 0) INTO v_total
    FROM   public.purchase_invoice_items
    WHERE  invoice_id = v_invoice_id;

    -- Compared in numeric, as on a multi-vehicle invoice.
    IF v_total <> v_approved THEN
        RAISE EXCEPTION '%', json_build_object(
            'error_code',    'AMOUNT_MISMATCH',
            'error_message', format('The parts add up to ₹%s; the approved amount is ₹%s.',
                                    to_char(v_total, 'FM999999999990.00'),
                                    to_char(v_approved, 'FM999999999990.00')),
            'details',       null
        )::text;
    END IF;

    UPDATE public.purchase_invoices SET total_amount = v_total WHERE id = v_invoice_id;

    PERFORM public.save_purchase_finance_invoice(v_invoice_id, p_invoice);

    RETURN v_invoice_id;
END;
$function$;

-- close_job_card_with_scrap
CREATE OR REPLACE FUNCTION public.close_job_card_with_scrap(p_job_card_id uuid, p_remarks text, p_scrap_decisions jsonb, p_invoice_pending boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
    WHERE  id = p_job_card_id AND status = 'Open';

    IF NOT FOUND THEN
        RAISE EXCEPTION '%', json_build_object(
            'error_code',    'JOB_CARD_NOT_FOUND_OR_NOT_OPEN',
            'error_message', 'Job card not found or is not currently Open.',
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

    UPDATE public.job_cards
    SET    status       = CASE WHEN p_invoice_pending
                               THEN 'Completed - Invoice Pending'::public.job_card_status
                               ELSE 'Completed'::public.job_card_status
                          END,
           completed_at = now(),
           remarks      = p_remarks
    WHERE  id = p_job_card_id;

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
$function$;

-- maintenance_cost_lines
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
        -- Outsourced job cards: their own invoice's Approved Amount, split equally
        -- across the card's issues. Rejected invoices are left out.
        SELECT 'outsourced:' || oi.id::text || ':' || i.id::text, 'outsourced',
               coalesce(oi.date_of_activity,
                        ((coalesce(jc.completed_at, jc.created_at) AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Kolkata')::date),
               jc.vehicle_number, jc.company, jc.hub, jc.site,
               i.category::text, n.cnt::integer,
               oi.approved_amount / n.cnt, NULL::numeric,
               false,
               oi.finance_payment_status NOT IN ('Accepted', 'GST reconciled & closed', 'GST not applicable & closed'),
               jc.id, jc.job_card_number, jc.status, jc.type, jc.odometer,
               NULL::integer, NULL::text, NULL::text,
               NULL::text, NULL::numeric, NULL::text, NULL::integer
        FROM   jc
        JOIN   public.outsource_invoices oi ON oi.job_card_id = jc.id
        JOIN   public.issues i ON i.job_card_id = jc.id
        CROSS  JOIN LATERAL (SELECT count(*) AS cnt FROM public.issues i2 WHERE i2.job_card_id = jc.id) n
        WHERE  jc.type = 'Outsource'
          AND  oi.approved_amount IS NOT NULL
          AND  oi.finance_payment_status <> 'Reject'

        UNION ALL
        -- Multi-vehicle invoice lines (cancelled invoices and rejected ones left out).
        SELECT 'mvi:' || bsv.id::text, 'mvi',
               coalesce(oi.date_of_activity, ((bs.created_at) AT TIME ZONE 'Asia/Kolkata')::date),
               bsv.vehicle_number, bs.billed_to, NULL::text, bsv.site,
               NULL::text, NULL::integer,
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

-- get_maintenance_cost
CREATE OR REPLACE FUNCTION public.get_maintenance_cost(p_filters jsonb DEFAULT '{}'::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
    IF NOT (public.is_maintenance_exec() OR public.is_finance()) THEN
        RAISE EXCEPTION 'Only maintenance executives, super admins and finance can see maintenance costs.'
            USING ERRCODE = '42501';
    END IF;

    RETURN jsonb_build_object(
        'columns', jsonb_build_array(
            'line_id', 'kind', 'cost_date', 'vehicle_number', 'company', 'hub', 'site',
            'category', 'split_count', 'amount', 'hours', 'price_missing', 'awaiting_finance',
            'job_card_id', 'job_card_number', 'job_card_status', 'job_card_type', 'job_card_odometer',
            'batch_number', 'work_type', 'work_type_other', 'part_name', 'quantity', 'unit', 'part_code'),
        'rows', coalesce((
            SELECT jsonb_agg(jsonb_build_array(
                       l.line_id, l.kind, l.cost_date, l.vehicle_number, l.company, l.hub, l.site,
                       l.category, l.split_count, l.amount, l.hours, l.price_missing, l.awaiting_finance,
                       l.job_card_id, l.job_card_number, l.job_card_status, l.job_card_type, l.job_card_odometer,
                       l.batch_number, l.work_type, l.work_type_other, l.part_name, l.quantity, l.unit, l.part_code)
                   ORDER BY l.line_id)
            FROM public.maintenance_cost_lines(p_filters) l), '[]'::jsonb)
    );
END;
$function$;

-- maintenance_cost_lines stays service-role only: get_maintenance_cost checks the caller.
REVOKE ALL ON FUNCTION public.maintenance_cost_lines(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.maintenance_cost_lines(jsonb) TO service_role;

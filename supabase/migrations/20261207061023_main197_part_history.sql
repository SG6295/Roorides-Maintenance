-- MAIN-197: the Part page's History tab — price over time, and every purchase and use of
-- the part.
--
-- 1. spare_removals: a spare removed from a job card used to leave no trace (the
--    issue_parts row is deleted and nothing is logged), so "Returned from job card" had
--    nothing to read. From here on, every removal that puts stock back keeps a row: the
--    part, quantity, job card, vehicle, workshop, company split, its cost when removed,
--    who and when. Removals from before cannot be recovered; they are simply absent, which
--    leaves the running stock correct (used and returned cancel out).
-- 2. get_part_history(p_query jsonb): every row that moved the part's stock, with the
--    running "Stock after" across all workshops and both companies. Nothing is stored —
--    it is derived, like the company ledger — so a corrected purchase re-reads correctly.
--    The rows add up to part_stock exactly (checked for every part when this shipped):
--    opening stock + purchases + found in audits − spares − audit losses.

-- ── 1. Removed spares ────────────────────────────────────────────────────────────────
CREATE TABLE public.spare_removals (
    id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    -- Not a foreign key: the spare line is gone by the time this row matters.
    issue_part_id     uuid NOT NULL,
    -- No ON DELETE: a part delete should fail loudly rather than lose history (a merge,
    -- as MAIN-148 did, moves the rows).
    part_id           uuid NOT NULL REFERENCES public.parts(id),
    -- Snapshots, not foreign keys: the history survives the issue or job card changing.
    issue_id          uuid,
    job_card_id       uuid,
    job_card_number   integer,
    vehicle_number    text,
    issue_category    text,
    issue_description text,
    location_id       uuid,
    workshop_name     text,
    quantity          numeric(12,2) NOT NULL,
    -- What went back to each company's stock, e.g. {"nvs_travels": 2}.
    stock_draws       jsonb NOT NULL DEFAULT '{}'::jsonb,
    -- What the spare cost from stock when it was removed (NULL = a price was missing).
    cost              numeric(14,2),
    -- The spare transfer it carried, if it took the other company's stock (MAIN-159).
    transfer_from     text,
    transfer_to       text,
    transfer_quantity numeric(12,2),
    added_at          timestamptz,
    added_by          uuid,
    removed_at        timestamptz NOT NULL DEFAULT now(),
    removed_by        uuid,
    removed_by_name   text,
    CONSTRAINT spare_removals_quantity_check CHECK (quantity > 0)
);

CREATE INDEX spare_removals_part_id_idx ON public.spare_removals (part_id, removed_at DESC);

ALTER TABLE public.spare_removals ENABLE ROW LEVEL SECURITY;

-- SELECT only: rows are written by the trigger below.
CREATE POLICY "Exec and finance view spare removals" ON public.spare_removals
    FOR SELECT USING (public.is_maintenance_exec() OR public.is_finance());

CREATE FUNCTION public.record_spare_removal() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
    v_card     record;
    v_transfer record;
    v_draws    jsonb;
BEGIN
    SELECT jc.id AS job_card_id, jc.job_card_number, jc.vehicle_number, jc.type::text AS type,
           jc.location_id, wl.name AS workshop_name,
           i.category::text AS category, i.description
    INTO   v_card
    FROM   public.issues i
    LEFT JOIN public.job_cards jc          ON jc.id = i.job_card_id
    LEFT JOIN public.workshop_locations wl ON wl.id = jc.location_id
    WHERE  i.id = OLD.issue_id;

    -- The same test restore_part_to_inventory uses: only a removal that puts stock back
    -- is recorded. An outsourced card's spare never touched stock.
    IF v_card.location_id IS NULL THEN
        RETURN OLD;
    END IF;
    IF OLD.stock_draws <> '{}'::jsonb THEN
        v_draws := OLD.stock_draws;
    ELSIF v_card.type = 'Outsource' THEN
        RETURN OLD;
    ELSE
        -- From before MAIN-157, when all stock was NVS Travels.
        v_draws := jsonb_build_object('nvs_travels', OLD.quantity_used);
    END IF;

    -- Runs before trg_reverse_spare_transfer (trigger names fire in alphabetical order),
    -- so the transfer is still Active here.
    SELECT t.from_company, t.to_company, t.quantity
    INTO   v_transfer
    FROM   public.spare_transfers t
    WHERE  t.issue_part_id = OLD.id AND t.status = 'Active';

    INSERT INTO public.spare_removals (
        issue_part_id, part_id, issue_id, job_card_id, job_card_number, vehicle_number,
        issue_category, issue_description, location_id, workshop_name,
        quantity, stock_draws, cost, transfer_from, transfer_to, transfer_quantity,
        added_at, added_by, removed_by, removed_by_name)
    VALUES (
        OLD.id, OLD.part_id, OLD.issue_id, v_card.job_card_id, v_card.job_card_number, v_card.vehicle_number,
        v_card.category, v_card.description, v_card.location_id, v_card.workshop_name,
        OLD.quantity_used, v_draws, public.spare_cost_amount(OLD.id),
        v_transfer.from_company, v_transfer.to_company, v_transfer.quantity,
        OLD.added_at AT TIME ZONE 'UTC', OLD.added_by, auth.uid(),
        coalesce((SELECT name FROM public.users WHERE id = auth.uid()), 'System'));

    RETURN OLD;
END;
$$;

-- Named to sort before trg_reverse_spare_transfer.
CREATE TRIGGER trg_record_spare_removal BEFORE DELETE ON public.issue_parts
    FOR EACH ROW EXECUTE FUNCTION public.record_spare_removal();

REVOKE ALL ON FUNCTION public.record_spare_removal() FROM PUBLIC, anon, authenticated;

-- ── 2. The part's history ────────────────────────────────────────────────────────────
-- p_query = { "part_id": uuid }. jsonb so later keys need no new parameter — do not add a
-- parameter (under CREATE OR REPLACE that makes a second overload).
-- Returns { stock_now, rows: [...] }, rows oldest first, in ONE jsonb: a part can have
-- about 1,000 rows and PostgREST pages a set-returning function at 1,000.
--
-- Order: opening stock first; a purchase at the start of its invoice day (IST) — by
-- invoice date, as the first-in-first-out cost orders it, because bills are often
-- entered weeks late and by entry time stock would read negative; everything else at
-- the moment it happened.
CREATE FUNCTION public.get_part_history(p_query jsonb) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
    v_part_id uuid := (p_query ->> 'part_id')::uuid;
    v_result  jsonb;
BEGIN
    IF NOT (public.is_maintenance_exec() OR public.is_finance()) THEN
        RAISE EXCEPTION 'Only finance and maintenance executives can see a part''s history.' USING ERRCODE = '42501';
    END IF;
    IF v_part_id IS NULL OR NOT EXISTS (SELECT 1 FROM public.parts WHERE id = v_part_id) THEN
        RAISE EXCEPTION 'Unknown part.' USING ERRCODE = '22023';
    END IF;

    WITH ev AS (
        -- Opening stock: what never came in on a recorded purchase (MAIN-158).
        SELECT '-infinity'::timestamptz AS at, 0 AS seq, o.created_at AS recorded, o.id,
               'opening'::text AS kind, NULL::date AS day,
               o.quantity::numeric AS qty_in, 0::numeric AS qty_out,
               o.unit_cost::numeric AS unit_cost,
               jsonb_build_object('company', o.company) AS detail
        FROM   public.opening_stock_lots o
        WHERE  o.part_id = v_part_id

        UNION ALL
        -- Purchases and refurbishments. PI-176/180/183/185 were moves from Bannerghatta
        -- recorded as ₹1 purchases before stock transfers existed: shown as a move.
        SELECT pi.invoice_date::timestamp AT TIME ZONE 'Asia/Kolkata', 1,
               pi.created_at AT TIME ZONE 'UTC', pii.id,
               CASE WHEN mv.is_move THEN 'move' ELSE 'purchase' END,
               pi.invoice_date,
               pii.quantity::numeric,
               CASE WHEN mv.is_move THEN pii.quantity::numeric ELSE 0 END,
               CASE WHEN mv.is_move OR pii.quantity = 0 THEN NULL
                    ELSE ((pii.quantity * pii.unit_price - coalesce(pii.discount_amount, 0))
                          * (1 + coalesce(pii.gst_rate, 0) / 100.0)) / pii.quantity END,
               jsonb_strip_nulls(jsonb_build_object(
                   'company',            pi.billed_to,
                   'workshop',           wl.name,
                   'from_workshop',      CASE WHEN mv.is_move THEN 'Bannerghatta' END,
                   'purchase_number',    pi.purchase_number,
                   'purchase_kind',      pi.kind,
                   'invoice_number',     pi.invoice_number,
                   'supplier_id',        CASE WHEN NOT mv.is_move THEN pi.supplier_id END,
                   'supplier_number',    CASE WHEN NOT mv.is_move THEN s.supplier_number END,
                   'supplier_name',      CASE WHEN NOT mv.is_move THEN pi.supplier_name END,
                   'unit_price',         CASE WHEN NOT mv.is_move THEN pii.unit_price END,
                   'gst_rate',           CASE WHEN NOT mv.is_move THEN pii.gst_rate END,
                   'discount_amount',    CASE WHEN NOT mv.is_move THEN pii.discount_amount END))
        FROM   public.purchase_invoice_items pii
        JOIN   public.purchase_invoices pi         ON pi.id = pii.invoice_id
        CROSS JOIN LATERAL (SELECT public.is_workshop_move_invoice(pi.purchase_number) AS is_move) mv
        LEFT JOIN public.workshop_locations wl     ON wl.id = pi.location_id
        LEFT JOIN public.suppliers s               ON s.id  = pi.supplier_id
        WHERE  pii.part_id = v_part_id

        UNION ALL
        -- Spares on in-house job cards. Cost = what the job card's value uses.
        SELECT ip.added_at AT TIME ZONE 'UTC', 2, ip.added_at AT TIME ZONE 'UTC', ip.id,
               'used', ((ip.added_at AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Kolkata')::date,
               0, ip.quantity_used::numeric,
               public.spare_cost_amount(ip.id) / nullif(ip.quantity_used, 0),
               jsonb_strip_nulls(jsonb_build_object(
                   'company',           coalesce(t.from_company,
                                                 (SELECT k FROM jsonb_object_keys(ip.stock_draws) k
                                                  ORDER BY (k = public.job_card_stock_company(jc.id)) DESC LIMIT 1),
                                                 'nvs_travels'),
                   'workshop',          wl.name,
                   'job_card_number',   jc.job_card_number,
                   'vehicle_number',    jc.vehicle_number,
                   'issue_category',    i.category::text,
                   'issue_description', i.description,
                   'transfer_from',     t.from_company,
                   'transfer_to',       t.to_company,
                   'transfer_quantity', t.quantity))
        FROM   public.issue_parts ip
        JOIN   public.issues i                     ON i.id  = ip.issue_id
        JOIN   public.job_cards jc                 ON jc.id = i.job_card_id
        LEFT JOIN public.workshop_locations wl     ON wl.id = jc.location_id
        LEFT JOIN public.spare_transfers t         ON t.issue_part_id = ip.id AND t.status = 'Active'
        WHERE  ip.part_id = v_part_id
          AND  (ip.stock_draws <> '{}'::jsonb OR jc.type::text = 'InHouse')

        UNION ALL
        -- A spare since removed: its use, as it stood when it was removed …
        SELECT coalesce(r.added_at, r.removed_at), 2, coalesce(r.added_at, r.removed_at), r.issue_part_id,
               'used', (coalesce(r.added_at, r.removed_at) AT TIME ZONE 'Asia/Kolkata')::date,
               0, r.quantity,
               r.cost / nullif(r.quantity, 0),
               jsonb_strip_nulls(jsonb_build_object(
                   'company',           coalesce(r.transfer_from,
                                                 (SELECT k FROM jsonb_object_keys(r.stock_draws) k LIMIT 1), 'nvs_travels'),
                   'workshop',          r.workshop_name,
                   'job_card_number',   r.job_card_number,
                   'vehicle_number',    r.vehicle_number,
                   'issue_category',    r.issue_category,
                   'issue_description', r.issue_description,
                   'transfer_from',     r.transfer_from,
                   'transfer_to',       r.transfer_to,
                   'transfer_quantity', r.transfer_quantity,
                   'removed',           true))
        FROM   public.spare_removals r
        WHERE  r.part_id = v_part_id

        UNION ALL
        -- … and its return to stock.
        SELECT r.removed_at, 3, r.removed_at, r.id,
               'returned', (r.removed_at AT TIME ZONE 'Asia/Kolkata')::date,
               r.quantity, 0,
               r.cost / nullif(r.quantity, 0),
               jsonb_strip_nulls(jsonb_build_object(
                   'company',           coalesce(r.transfer_from,
                                                 (SELECT k FROM jsonb_object_keys(r.stock_draws) k LIMIT 1), 'nvs_travels'),
                   'workshop',          r.workshop_name,
                   'job_card_number',   r.job_card_number,
                   'vehicle_number',    r.vehicle_number,
                   'transfer_from',     r.transfer_from,
                   'transfer_to',       r.transfer_to,
                   'transfer_quantity', r.transfer_quantity,
                   'removed_by_name',   r.removed_by_name))
        FROM   public.spare_removals r
        WHERE  r.part_id = v_part_id

        UNION ALL
        -- Moves between workshops: the same quantity in and out.
        SELECT st.transferred_at AT TIME ZONE 'UTC', 4, st.transferred_at AT TIME ZONE 'UTC', sti.id,
               'move', ((st.transferred_at AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Kolkata')::date,
               sti.quantity::numeric, sti.quantity::numeric, NULL::numeric,
               jsonb_strip_nulls(jsonb_build_object(
                   'company',       sti.company,
                   'from_workshop', wf.name,
                   'workshop',      wt.name,
                   'notes',         st.notes))
        FROM   public.stock_transfer_items sti
        JOIN   public.stock_transfers st           ON st.id = sti.transfer_id
        LEFT JOIN public.workshop_locations wf     ON wf.id = st.from_location_id
        LEFT JOIN public.workshop_locations wt     ON wt.id = st.to_location_id
        WHERE  sti.part_id = v_part_id

        UNION ALL
        -- Completed stock-audit differences. A loss costs what its lots cost; stock found
        -- takes the cost its lot was given.
        SELECT a.completed_at AT TIME ZONE 'UTC', 5, a.completed_at AT TIME ZONE 'UTC', it.id,
               'audit', ((a.completed_at AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Kolkata')::date,
               greatest(it.applied_delta, 0)::numeric, greatest(-it.applied_delta, 0)::numeric,
               CASE WHEN it.applied_delta < 0
                    THEN (SELECT sum(d.amount) / nullif(sum(d.quantity), 0)
                          FROM public.stock_cost_draws d
                          WHERE d.audit_item_id = it.id AND d.unit_cost IS NOT NULL)
                    ELSE coalesce((SELECT max(d.unit_cost) FROM public.stock_cost_draws d
                                   WHERE d.found_audit_item_id = it.id),
                                  public.part_latest_unit_cost(v_part_id)) END,
               jsonb_strip_nulls(jsonb_build_object(
                   'company',      it.company,
                   'workshop',     wl.name,
                   'audit_id',     a.id,
                   'audit_number', a.audit_number,
                   'reasons',      (SELECT jsonb_agg(jsonb_build_object(
                                               'quantity', r.quantity, 'reason', r.reason, 'notes', r.notes)
                                           ORDER BY r.sort_order)
                                    FROM public.stock_audit_item_reasons r WHERE r.audit_item_id = it.id)))
        FROM   public.stock_audit_items it
        JOIN   public.stock_audits a               ON a.id = it.audit_id
        LEFT JOIN public.workshop_locations wl     ON wl.id = a.location_id
        WHERE  it.part_id = v_part_id AND a.status = 'completed' AND it.applied_delta <> 0
    ),
    run AS (
        SELECT ev.*,
               row_number() OVER w AS n,
               sum(ev.qty_in - ev.qty_out) OVER w AS stock_after
        FROM   ev
        WINDOW w AS (ORDER BY ev.at, ev.seq, ev.recorded, ev.id ROWS UNBOUNDED PRECEDING)
    )
    SELECT jsonb_build_object(
        'stock_now', coalesce((SELECT sum(quantity) FROM public.part_stock WHERE part_id = v_part_id), 0),
        'rows', coalesce(jsonb_agg(jsonb_build_object(
                    'id',          run.kind || ':' || run.id,
                    'n',           run.n,
                    'kind',        run.kind,
                    'day',         run.day,
                    'at',          CASE WHEN run.kind <> 'opening' THEN run.at END,
                    'qty_in',      run.qty_in,
                    'qty_out',     run.qty_out,
                    'unit_cost',   round(run.unit_cost, 4),
                    'stock_after', run.stock_after) || run.detail
                 ORDER BY run.n), '[]'::jsonb))
    INTO   v_result
    FROM   run;

    RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.get_part_history(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_part_history(jsonb) TO authenticated, service_role;

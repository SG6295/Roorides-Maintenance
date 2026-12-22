-- MAIN-248: review late entries. Job cards and purchase bills recorded after an audit
-- started change stock but not the frozen sheet; the counted shelf already reflects the
-- ones that happened before the count. Finance takes those in: Expected = system_qty +
-- late_qty, and the difference (what completing adds to stock) is counted − Expected, so
-- nothing is counted twice. Built on stock_movements (MAIN-247). Expected moves only when
-- finance updates it; completing is refused while an entry taken in has changed since.
-- stock_audit_movements stays until the new screens ship (removed by a second migration).

-- ── Lines ──────────────────────────────────────────────────────────────────────────────

ALTER TABLE public.stock_audit_items
    ADD COLUMN late_qty numeric(10,2) DEFAULT 0 NOT NULL,
    ADD COLUMN added_from_late_entry boolean DEFAULT false NOT NULL;

ALTER TABLE public.stock_audit_items
    ALTER COLUMN variance SET EXPRESSION AS ((counted_qty - (system_qty + late_qty)));

COMMENT ON COLUMN public.stock_audit_items.system_qty IS
'What the app believed was here when the count sheet was generated. Never updated. Expected = system_qty + late_qty (MAIN-248).';
COMMENT ON COLUMN public.stock_audit_items.late_qty IS
'MAIN-248: the late entries taken in for this part and company, at the figures they had when taken in. Set only by update_audit_late_entries.';
COMMENT ON COLUMN public.stock_audit_items.added_from_late_entry IS
'MAIN-248: the line was added because a late entry was taken in for a part that was neither printed nor found (counted 0).';

-- ── The record ─────────────────────────────────────────────────────────────────────────

CREATE TABLE public.stock_audit_late_updates (
    id                uuid DEFAULT gen_random_uuid() NOT NULL PRIMARY KEY,
    audit_id          uuid NOT NULL REFERENCES public.stock_audits(id) ON DELETE CASCADE,
    note              text,
    performed_by      uuid,
    performed_by_name text DEFAULT ''::text NOT NULL,
    created_at        timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE public.stock_audit_late_entries (
    id                  uuid DEFAULT gen_random_uuid() NOT NULL PRIMARY KEY,
    audit_id            uuid NOT NULL REFERENCES public.stock_audits(id) ON DELETE CASCADE,
    source_id           uuid NOT NULL,
    part_id             uuid NOT NULL,
    company             text NOT NULL,
    quantity            numeric(10,2) NOT NULL,
    entry               jsonb DEFAULT '{}'::jsonb NOT NULL,
    taken_in_update_id  uuid NOT NULL REFERENCES public.stock_audit_late_updates(id) ON DELETE CASCADE,
    taken_out_update_id uuid REFERENCES public.stock_audit_late_updates(id) ON DELETE CASCADE,
    taken_out_reason    text,
    CONSTRAINT stock_audit_late_entries_company_check CHECK (company = ANY (ARRAY['nvs_travels'::text, 'nvs_travel_solutions'::text])),
    CONSTRAINT stock_audit_late_entries_out_reason_check CHECK (taken_out_reason IS NULL OR taken_out_reason = ANY (ARRAY['unticked'::text, 'replaced'::text]))
);

COMMENT ON TABLE public.stock_audit_late_updates IS
'MAIN-248: each press of "Update expected qty" — who, when, the note.';
COMMENT ON TABLE public.stock_audit_late_entries IS
'MAIN-248: a late entry (one stock_movements source, one part and company) taken into an audit at quantity, and when it was taken out (unticked, or replaced by its new figure). entry snapshots what the screens show, so the record survives the source being deleted. source_id is not a foreign key.';

CREATE UNIQUE INDEX stock_audit_late_entries_active_key
    ON public.stock_audit_late_entries (audit_id, source_id, part_id, company)
    WHERE taken_out_update_id IS NULL;
CREATE INDEX stock_audit_late_entries_audit_idx ON public.stock_audit_late_entries (audit_id);
CREATE INDEX stock_audit_late_updates_audit_idx ON public.stock_audit_late_updates (audit_id);

ALTER TABLE public.stock_audit_late_updates ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.stock_audit_late_entries ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Exec and finance view audit late updates" ON public.stock_audit_late_updates
    FOR SELECT TO authenticated USING (public.is_maintenance_exec() OR public.is_finance());
CREATE POLICY "Exec and finance view audit late entries" ON public.stock_audit_late_entries
    FOR SELECT TO authenticated USING (public.is_maintenance_exec() OR public.is_finance());
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.stock_audit_late_updates FROM anon, authenticated;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.stock_audit_late_entries FROM anon, authenticated;

-- ── The entries ────────────────────────────────────────────────────────────────────────

-- Every stock change at the audit's workshop recorded after it started (up to completion),
-- one row per source and part and company, with its figure now. Not callable by the app.
CREATE FUNCTION public.audit_late_entry_rows(p_audit_id uuid)
RETURNS TABLE(source_id uuid, part_id uuid, company text, quantity numeric, family text, kinds text[],
              reference text, parent_id uuid, detail jsonb, first_at timestamptz, last_at timestamptz, recorded_by text)
    LANGUAGE sql STABLE
    SET search_path TO 'public'
    AS $$
    SELECT m.source_id, m.part_id, m.company,
           sum(m.quantity),
           CASE WHEN min(m.kind) LIKE 'purchase%' THEN 'purchase'
                WHEN min(m.kind) LIKE 'spare%'    THEN 'spare'
                ELSE 'transfer' END,
           array_agg(DISTINCT m.kind ORDER BY m.kind),
           (array_agg(m.reference ORDER BY m.recorded_at DESC))[1],
           (array_agg(m.parent_id ORDER BY m.recorded_at DESC))[1],
           (array_agg(m.detail ORDER BY m.recorded_at DESC))[1],
           min(m.recorded_at), max(m.recorded_at),
           string_agg(DISTINCT nullif(m.performed_by_name, ''), ', ')
    FROM   public.stock_audits a
    JOIN   public.stock_movements m
           ON  m.location_id = a.location_id
           AND m.recorded_at > (a.started_at AT TIME ZONE 'UTC')
           AND (a.completed_at IS NULL OR m.recorded_at <= (a.completed_at AT TIME ZONE 'UTC'))
    WHERE  a.id = p_audit_id
      AND  m.kind NOT IN ('opening', 'audit_difference')
      AND  m.source_id IS NOT NULL
    GROUP  BY m.source_id, m.part_id, m.company
$$;

REVOKE ALL ON FUNCTION public.audit_late_entry_rows(uuid) FROM PUBLIC, anon, authenticated;
GRANT ALL ON FUNCTION public.audit_late_entry_rows(uuid) TO service_role;


-- Each late entry as the screens show it: the stock record's current figure beside the figure
-- taken in, if it is taken in. An entry taken in whose source no longer moves stock here
-- (removed) still shows, at 0. Not callable by the app.
CREATE FUNCTION public.audit_late_entries_now(p_audit_id uuid)
RETURNS SETOF jsonb
    LANGUAGE sql STABLE
    SET search_path TO 'public'
    AS $$
    WITH a AS (
        SELECT * FROM public.stock_audits WHERE id = p_audit_id
    ),
    cur AS (
        SELECT * FROM public.audit_late_entry_rows(p_audit_id)
    ),
    act AS (
        SELECT e.*, u.created_at AS taken_at, u.performed_by_name AS taken_by
        FROM   public.stock_audit_late_entries e
        JOIN   public.stock_audit_late_updates u ON u.id = e.taken_in_update_id
        WHERE  e.audit_id = p_audit_id AND e.taken_out_update_id IS NULL
    ),
    k AS (
        SELECT cur.source_id, cur.part_id, cur.company FROM cur
        UNION
        SELECT act.source_id, act.part_id, act.company FROM act
    ),
    j AS (
        SELECT k.source_id, k.part_id, k.company,
               cur.quantity AS qty_now, cur.family AS c_family, cur.kinds, cur.reference, cur.parent_id,
               cur.detail, cur.first_at, cur.last_at, cur.recorded_by,
               act.id AS act_id, act.quantity AS qty_taken, act.entry AS snap, act.taken_at, act.taken_by
        FROM   k
        LEFT   JOIN cur ON (cur.source_id, cur.part_id, cur.company) = (k.source_id, k.part_id, k.company)
        LEFT   JOIN act ON (act.source_id, act.part_id, act.company) = (k.source_id, k.part_id, k.company)
    )
    SELECT jsonb_strip_nulls(jsonb_build_object(
               'source_id',       j.source_id,
               'part_id',         j.part_id,
               'company',         j.company,
               'part_code',       p.part_code,
               'part_name',       p.name,
               'unit',            p.unit,
               'family',          coalesce(j.c_family, j.snap->>'family'),
               'kinds',           coalesce(to_jsonb(j.kinds), j.snap->'kinds'),
               'reference',       coalesce(j.reference, j.snap->>'reference'),
               'parent_id',       coalesce(j.parent_id::text, j.snap->>'parent_id'),
               'vehicle_number',  coalesce(j.detail->>'vehicle_number', j.snap->>'vehicle_number'),
               'invoice_number',  coalesce(pi.invoice_number, j.detail->>'invoice_number', j.snap->>'invoice_number'),
               'purchase_kind',   coalesce(pi.kind, j.detail->>'purchase_kind', j.snap->>'purchase_kind'),
               -- When it happened: a purchase's invoice date, a spare's work done, a move's time.
               'invoice_date',    coalesce(pi.invoice_date::text, j.detail->>'invoice_date', j.snap->>'invoice_date'),
               'work_done_at',    coalesce(i.completed_at::text, j.snap->>'work_done_at'),
               'moved_at',        CASE WHEN coalesce(j.c_family, j.snap->>'family') = 'transfer'
                                       THEN coalesce(j.first_at::text, j.snap->>'moved_at') END,
               -- A correction to a record from before the audit started.
               'record_before_start',
                   CASE coalesce(j.c_family, j.snap->>'family')
                       WHEN 'purchase' THEN coalesce(pi.created_at < a.started_at,
                                                     (j.snap->>'record_before_start')::boolean, false)
                       WHEN 'spare'    THEN coalesce(NOT ('spare_drawn' = ANY (j.kinds)),
                                                     (j.snap->>'record_before_start')::boolean, false)
                       ELSE false END,
               'entered_at',      coalesce(j.last_at::text, j.snap->>'entered_at'),
               'entered_by',      coalesce(j.recorded_by, j.snap->>'entered_by'),
               'quantity_now',    coalesce(j.qty_now, 0),
               'taken',           j.act_id IS NOT NULL,
               'quantity_taken',  j.qty_taken,
               'taken_at',        j.taken_at,
               'taken_by',        j.taken_by,
               'changed',         j.act_id IS NOT NULL AND coalesce(j.qty_now, 0) <> j.qty_taken,
               'on_sheet',        EXISTS (SELECT 1 FROM public.stock_audit_items it
                                          WHERE it.audit_id = p_audit_id AND it.part_id = j.part_id
                                            AND it.company = j.company)
           ))
    FROM   j
    CROSS  JOIN a
    LEFT   JOIN public.parts p ON p.id = j.part_id
    LEFT   JOIN public.purchase_invoices pi
           ON coalesce(j.c_family, j.snap->>'family') = 'purchase'
          AND pi.id = coalesce(j.parent_id, (j.snap->>'parent_id')::uuid)
    LEFT   JOIN public.issues i
           ON coalesce(j.c_family, j.snap->>'family') = 'spare'
          AND i.id = coalesce(j.detail->>'issue_id', j.snap->>'issue_id')::uuid
    WHERE  coalesce(j.qty_now, 0) <> 0 OR j.act_id IS NOT NULL
    ORDER  BY coalesce(j.last_at::text, j.snap->>'entered_at'), p.name
$$;

REVOKE ALL ON FUNCTION public.audit_late_entries_now(uuid) FROM PUBLIC, anon, authenticated;
GRANT ALL ON FUNCTION public.audit_late_entries_now(uuid) TO service_role;

-- What Review late entries shows. checked_at is when the list was read ("last checked").
CREATE FUNCTION public.get_audit_late_entries(p_audit_id uuid)
RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM public.users u
                   WHERE u.id = auth.uid() AND u.role IN ('finance', 'super_admin', 'maintenance_exec')) THEN
        RAISE EXCEPTION 'Only finance, a super admin or a maintenance exec can see an audit''s late entries.';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.stock_audits WHERE id = p_audit_id) THEN
        RAISE EXCEPTION 'That audit no longer exists.';
    END IF;
    RETURN jsonb_build_object(
        'checked_at', now(),
        'entries',    coalesce((SELECT jsonb_agg(e) FROM public.audit_late_entries_now(p_audit_id) e), '[]'::jsonb));
END;
$$;

REVOKE ALL ON FUNCTION public.get_audit_late_entries(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_audit_late_entries(uuid) TO authenticated, service_role;

-- Update expected qty: take entries in at their figure now, take entries out. p_change =
-- {take_in: [{source_id, part_id, company}], take_out: [...], note}. Do not add a parameter.
CREATE FUNCTION public.update_audit_late_entries(p_audit_id uuid, p_change jsonb)
RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
    v_role     text;
    v_name     text;
    v_status   text;
    v_note     text := nullif(btrim(coalesce(p_change->>'note', '')), '');
    v_update   uuid;
    v_in       integer := 0;
    v_out      integer := 0;
    k          record;
    e          jsonb;
    v_active   record;
    l          record;
    v_old_var  numeric;
    v_new_var  numeric;
    v_late     numeric;
    v_touched  jsonb := '[]'::jsonb;
BEGIN
    SELECT role, name INTO v_role, v_name FROM public.users WHERE id = auth.uid();
    IF v_role IS NULL OR v_role NOT IN ('finance', 'super_admin') THEN
        RAISE EXCEPTION 'Only finance or a super admin can update the expected qty.'
            USING HINT = 'LATE_ENTRY_NOT_ALLOWED';
    END IF;

    SELECT status INTO v_status FROM public.stock_audits WHERE id = p_audit_id FOR UPDATE;
    IF v_status IS NULL THEN
        RAISE EXCEPTION 'That audit no longer exists.';
    END IF;
    IF v_status <> 'review' THEN
        RAISE EXCEPTION 'Late entries can only be taken in while the audit is under review. This one is %.', v_status;
    END IF;

    INSERT INTO public.stock_audit_late_updates (audit_id, note, performed_by, performed_by_name)
    VALUES (p_audit_id, v_note, auth.uid(), coalesce(v_name, ''))
    RETURNING id INTO v_update;

    -- Taken out.
    FOR k IN
        SELECT (x->>'source_id')::uuid AS source_id, (x->>'part_id')::uuid AS part_id, x->>'company' AS company
        FROM   jsonb_array_elements(coalesce(p_change->'take_out', '[]'::jsonb)) x
    LOOP
        UPDATE public.stock_audit_late_entries
        SET    taken_out_update_id = v_update, taken_out_reason = 'unticked'
        WHERE  audit_id = p_audit_id AND source_id = k.source_id AND part_id = k.part_id
          AND  company = k.company AND taken_out_update_id IS NULL;
        IF NOT FOUND THEN
            RAISE EXCEPTION 'One of the entries you unticked is not taken in. Check for new entries and try again.'
                USING HINT = 'LATE_ENTRY_STALE';
        END IF;
        v_out := v_out + 1;
        v_touched := v_touched || jsonb_build_object('part_id', k.part_id, 'company', k.company);
    END LOOP;

    -- Taken in, at the figure the stock record has now.
    FOR k IN
        SELECT (x->>'source_id')::uuid AS source_id, (x->>'part_id')::uuid AS part_id, x->>'company' AS company
        FROM   jsonb_array_elements(coalesce(p_change->'take_in', '[]'::jsonb)) x
    LOOP
        e := NULL;
        SELECT n INTO e FROM public.audit_late_entries_now(p_audit_id) n
        WHERE  (n->>'source_id')::uuid = k.source_id AND (n->>'part_id')::uuid = k.part_id
          AND  n->>'company' = k.company;

        IF e IS NULL OR (e->>'quantity_now')::numeric = 0 THEN
            RAISE EXCEPTION 'One of the entries you ticked no longer changes stock at this workshop. Check for new entries and try again.'
                USING HINT = 'LATE_ENTRY_STALE';
        END IF;
        IF e->>'family' = 'spare' AND v_note IS NULL THEN
            RAISE EXCEPTION 'Say why the job card''s spares were entered after the audit started.'
                USING HINT = 'LATE_ENTRY_NOTE_REQUIRED';
        END IF;

        SELECT * INTO v_active FROM public.stock_audit_late_entries
        WHERE  audit_id = p_audit_id AND source_id = k.source_id AND part_id = k.part_id
          AND  company = k.company AND taken_out_update_id IS NULL;

        CONTINUE WHEN v_active.id IS NOT NULL AND v_active.quantity = (e->>'quantity_now')::numeric;

        IF v_active.id IS NOT NULL THEN
            UPDATE public.stock_audit_late_entries
            SET    taken_out_update_id = v_update, taken_out_reason = 'replaced'
            WHERE  id = v_active.id;
        END IF;

        INSERT INTO public.stock_audit_late_entries (audit_id, source_id, part_id, company, quantity, entry, taken_in_update_id)
        VALUES (p_audit_id, k.source_id, k.part_id, k.company, (e->>'quantity_now')::numeric,
                e - 'taken' - 'quantity_taken' - 'taken_at' - 'taken_by' - 'changed' - 'on_sheet' - 'quantity_now',
                v_update);
        v_in := v_in + 1;
        v_touched := v_touched || jsonb_build_object('part_id', k.part_id, 'company', k.company);
    END LOOP;

    IF v_in + v_out = 0 THEN
        RAISE EXCEPTION 'Nothing to update: every ticked entry is already taken in at its current figure.'
            USING HINT = 'LATE_ENTRY_NOTHING';
    END IF;

    -- Each line touched: add it if the part has no line, set Expected, and clear the reasons
    -- and cost per unit where the difference changed (as a corrected sheet does).
    FOR l IN SELECT DISTINCT (x->>'part_id')::uuid AS part_id, x->>'company' AS company
             FROM jsonb_array_elements(v_touched) x
    LOOP
        IF NOT EXISTS (SELECT 1 FROM public.stock_audit_items
                       WHERE audit_id = p_audit_id AND part_id = l.part_id AND company = l.company) THEN
            INSERT INTO public.stock_audit_items (
                audit_id, part_id, company, part_name_snapshot, part_number_snapshot, unit_snapshot,
                system_qty, counted_qty, added_from_late_entry
            )
            SELECT p_audit_id, p.id, l.company, p.name, p.part_number, coalesce(p.unit, 'pcs'), 0, 0, true
            FROM   public.parts p WHERE p.id = l.part_id;
        END IF;

        SELECT coalesce(sum(quantity), 0) INTO v_late
        FROM   public.stock_audit_late_entries
        WHERE  audit_id = p_audit_id AND part_id = l.part_id AND company = l.company
          AND  taken_out_update_id IS NULL;

        SELECT variance INTO v_old_var FROM public.stock_audit_items
        WHERE  audit_id = p_audit_id AND part_id = l.part_id AND company = l.company;

        UPDATE public.stock_audit_items SET late_qty = v_late
        WHERE  audit_id = p_audit_id AND part_id = l.part_id AND company = l.company
        RETURNING variance INTO v_new_var;

        IF v_new_var IS DISTINCT FROM v_old_var THEN
            DELETE FROM public.stock_audit_item_reasons r
            USING  public.stock_audit_items it
            WHERE  r.audit_item_id = it.id AND it.audit_id = p_audit_id
              AND  it.part_id = l.part_id AND it.company = l.company;
            UPDATE public.stock_audit_items SET found_unit_cost = NULL
            WHERE  audit_id = p_audit_id AND part_id = l.part_id AND company = l.company;
        END IF;

        -- A line added for an entry that is no longer taken in goes again.
        DELETE FROM public.stock_audit_items
        WHERE  audit_id = p_audit_id AND part_id = l.part_id AND company = l.company
          AND  added_from_late_entry AND late_qty = 0 AND counted_qty = 0;
    END LOOP;

    RETURN jsonb_build_object('update_id', v_update, 'taken_in', v_in, 'taken_out', v_out);
END;
$$;

REVOKE ALL ON FUNCTION public.update_audit_late_entries(uuid, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_audit_late_entries(uuid, jsonb) TO authenticated, service_role;

CREATE FUNCTION public.audit_signed_qty(p numeric)
RETURNS text
    LANGUAGE sql IMMUTABLE
    AS $$ SELECT CASE WHEN p > 0 THEN '+' ELSE '' END || trim_scale(p)::text $$;

-- Entries taken in whose figure has changed since: completing is refused until finance
-- updates the expected qty again. Message used by complete_stock_audit.
CREATE FUNCTION public.audit_late_changed_message(p_audit_id uuid)
RETURNS text
    LANGUAGE sql STABLE
    SET search_path TO 'public'
    AS $$
    WITH c AS (
        SELECT e FROM public.audit_late_entries_now(p_audit_id) e WHERE (e->>'changed')::boolean
    )
    SELECT CASE WHEN count(*) = 0 THEN NULL ELSE
        format('Can''t complete AUD-%s: %s taken in %s since you took %s in — %s. Open Review late entries and update expected qty again.',
               (SELECT audit_number FROM public.stock_audits WHERE id = p_audit_id),
               CASE WHEN count(*) = 1 THEN '1 entry' ELSE count(*) || ' entries' END,
               CASE WHEN count(*) = 1 THEN 'has changed' ELSE 'have changed' END,
               CASE WHEN count(*) = 1 THEN 'it' ELSE 'them' END,
               string_agg(format('%s · PRT-%s was %s, now %s',
                                 e->>'reference', e->>'part_code',
                                 public.audit_signed_qty((e->>'quantity_taken')::numeric),
                                 public.audit_signed_qty((e->>'quantity_now')::numeric)), '; '))
    END
    FROM c
$$;


REVOKE ALL ON FUNCTION public.audit_late_changed_message(uuid) FROM PUBLIC, anon, authenticated;
GRANT ALL ON FUNCTION public.audit_late_changed_message(uuid) TO service_role;

-- ── Completing and uploading ──────────────────────────────────────────────────────────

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
    v_no_cost     integer;
    v_no_cost_names text;
    v_changed     text;
    v_audit_ref   text;
BEGIN
    SELECT role, name INTO v_role, v_name FROM public.users WHERE id = auth.uid();
    IF v_role IS NULL OR v_role NOT IN ('finance', 'super_admin') THEN
        RAISE EXCEPTION 'Only finance or a super admin can complete a stock audit.';
    END IF;

    SELECT status, location_id, 'AUD-' || audit_number INTO v_status, v_location, v_audit_ref
    FROM   public.stock_audits WHERE id = p_audit_id FOR UPDATE;

    IF v_status IS NULL THEN
        RAISE EXCEPTION 'That audit no longer exists.';
    END IF;
    IF v_status <> 'review' THEN
        RAISE EXCEPTION 'Only an audit under review can be completed. This one is %.', v_status;
    END IF;

    -- MAIN-248: an entry taken in that has changed since must be taken in again first.
    v_changed := public.audit_late_changed_message(p_audit_id);
    IF v_changed IS NOT NULL THEN
        RAISE EXCEPTION '%', v_changed USING HINT = 'LATE_ENTRY_CHANGED';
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

    -- MAIN-245: stock found is added at the cost per unit finance entered, never at ₹0.
    SELECT count(*), string_agg(public.part_label(i.part_id, i.part_name_snapshot), ', ' ORDER BY i.part_name_snapshot)
    INTO   v_no_cost, v_no_cost_names
    FROM   public.stock_audit_items i
    WHERE  i.audit_id = p_audit_id
      AND  i.variance > 0
      AND  i.found_unit_cost IS NULL;

    IF v_no_cost > 0 THEN
        RAISE EXCEPTION 'Enter the cost per unit (incl. GST) for % found part% before completing: %.',
            v_no_cost, CASE WHEN v_no_cost = 1 THEN '' ELSE 's' END, v_no_cost_names
            USING HINT = 'FOUND_COST_REQUIRED';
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

        -- Stock found is valued at the cost entered, incl. GST (MAIN-245, decision B1).
        -- Shortfalls keep the latest purchase price before GST.
        IF COALESCE(r.variance, 0) > 0 THEN
            v_unit_value := r.found_unit_cost;
        END IF;

        IF COALESCE(r.variance, 0) <> 0 THEN
            -- apply_part_stock_delta guards this too, but it cannot know the count is
            -- what pushed the workshop negative, so check here for a usable message.
            IF v_live + r.variance < 0 THEN
                RAISE EXCEPTION 'Cannot write off % of "%" (%): only % left at this workshop after activity during the audit. Re-count that part and run a fresh audit.',
                    abs(r.variance), public.part_label(r.part_id, r.part_name_snapshot), public.stock_company_label(r.company), v_live;
            END IF;

            PERFORM public.apply_part_stock_delta(r.part_id, v_location, r.company, r.variance,
                jsonb_build_object('kind', 'audit_difference', 'source_id', r.id, 'parent_id', p_audit_id,
                                   'reference', v_audit_ref,
                                   'detail', jsonb_build_object('system_qty', r.system_qty, 'counted_qty', r.counted_qty)));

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
        SET moved_during_audit  = v_live - (r.system_qty + r.late_qty),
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

CREATE OR REPLACE FUNCTION public.submit_stock_audit_counts(p_audit_id uuid, p_counts jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
    v_role     text;
    v_name     text;
    v_status   text;
    v_location uuid;
    v_started  timestamp without time zone;
    r          RECORD;
    v_blank    integer;
BEGIN
    SELECT role, name INTO v_role, v_name FROM public.users WHERE id = auth.uid();
    IF v_role IS NULL OR v_role NOT IN ('finance', 'super_admin') THEN
        RAISE EXCEPTION 'Only finance or a super admin can upload a count sheet.';
    END IF;

    SELECT status, location_id, started_at INTO v_status, v_location, v_started
    FROM   public.stock_audits WHERE id = p_audit_id FOR UPDATE;

    IF v_status IS NULL THEN
        RAISE EXCEPTION 'That audit no longer exists.';
    END IF;
    IF v_status NOT IN ('counting', 'review') THEN
        RAISE EXCEPTION 'This audit is already % and cannot take new counts.', v_status;
    END IF;

    FOR r IN
        SELECT (elem->>'part_id')::uuid        AS part_id,
               (elem->>'counted_qty')::numeric AS counted_qty,
               NULLIF(elem->>'company', '')    AS company
        FROM   jsonb_array_elements(p_counts) AS elem
    LOOP
        IF r.part_id IS NULL OR r.counted_qty IS NULL THEN
            RAISE EXCEPTION 'Every row on the sheet needs a part and a counted quantity.';
        END IF;
        IF r.counted_qty < 0 THEN
            RAISE EXCEPTION 'A counted quantity cannot be negative.';
        END IF;
        IF r.company IS NULL OR r.company NOT IN ('nvs_travels', 'nvs_travel_solutions') THEN
            RAISE EXCEPTION 'Every row on the sheet needs Belongs to: NVS Travels or NVS Travel Solutions Pvt Ltd.';
        END IF;

        -- A changed count makes the explanation of the old difference meaningless.
        DELETE FROM public.stock_audit_item_reasons l
        USING  public.stock_audit_items i
        WHERE  l.audit_item_id = i.id
          AND  i.audit_id = p_audit_id
          AND  i.part_id = r.part_id
          AND  i.company = r.company
          AND  i.counted_qty IS DISTINCT FROM r.counted_qty;

        -- ...and so does a cost per unit typed for the old found quantity (MAIN-245).
        UPDATE public.stock_audit_items
        SET counted_qty     = r.counted_qty,
            found_unit_cost = CASE WHEN counted_qty IS DISTINCT FROM r.counted_qty
                                   THEN NULL ELSE found_unit_cost END
        WHERE audit_id = p_audit_id AND part_id = r.part_id AND company = r.company;

        IF NOT FOUND THEN
            -- Written onto a blank row: stock the app did not know was here.
            INSERT INTO public.stock_audit_items (
                audit_id, part_id, company, part_name_snapshot, part_number_snapshot,
                unit_snapshot, system_qty, counted_qty, was_found_row
            )
            SELECT p_audit_id, p.id, r.company, p.name, p.part_number, COALESCE(p.unit, 'pcs'),
                   -- MAIN-248: what the app held when the sheet was frozen, not at upload —
                   -- stock now less every change recorded since the audit started.
                   COALESCE(ps.quantity, 0) - COALESCE((
                       SELECT sum(m.quantity) FROM public.stock_movements m
                       WHERE  m.part_id = p.id AND m.location_id = v_location AND m.company = r.company
                         AND  m.kind <> 'opening'
                         AND  m.recorded_at > (v_started AT TIME ZONE 'UTC')), 0),
                   r.counted_qty, true
            FROM   public.parts p
            LEFT   JOIN public.part_stock ps
                   ON ps.part_id = p.id AND ps.location_id = v_location AND ps.company = r.company
            WHERE  p.id = r.part_id;

            IF NOT FOUND THEN
                RAISE EXCEPTION 'A part written onto the sheet is no longer in the catalogue. Choose the file again.';
            END IF;
        END IF;
    END LOOP;

    -- A corrected sheet (MAIN-133) replaces the earlier upload: a found row it no longer
    -- has is dropped, with its reasons (ON DELETE CASCADE). Printed lines are never
    -- dropped; the check below requires every one of them.
    -- MAIN-248: a line with late entries taken in is kept, counted 0, never dropped.
    UPDATE public.stock_audit_items i
    SET    counted_qty = 0, was_found_row = false, added_from_late_entry = true
    WHERE  i.audit_id = p_audit_id
      AND  i.was_found_row
      AND  i.late_qty <> 0
      AND  NOT EXISTS (
               SELECT 1 FROM jsonb_array_elements(p_counts) AS elem
               WHERE  (elem->>'part_id')::uuid = i.part_id
                 AND  NULLIF(elem->>'company', '') = i.company);

    DELETE FROM public.stock_audit_items i
    WHERE  i.audit_id = p_audit_id
      AND  i.was_found_row
      AND  NOT EXISTS (
               SELECT 1 FROM jsonb_array_elements(p_counts) AS elem
               WHERE  (elem->>'part_id')::uuid = i.part_id
                 AND  NULLIF(elem->>'company', '') = i.company);

    -- Nothing printed on the sheet may come back blank.
    SELECT count(*) INTO v_blank
    FROM   public.stock_audit_items
    WHERE  audit_id = p_audit_id AND counted_qty IS NULL;

    IF v_blank > 0 THEN
        RAISE EXCEPTION '% part(s) on the sheet have no counted quantity. Every row must be filled in before the sheet can be uploaded.', v_blank;
    END IF;

    UPDATE public.stock_audits
    SET status                  = 'review',
        counts_uploaded_by      = auth.uid(),
        counts_uploaded_by_name = COALESCE(v_name, ''),
        counts_uploaded_at      = now()
    WHERE id = p_audit_id;
END;
$function$;

-- MAIN-249: a stock audit counts each part once; the app splits the difference by company.
--
-- The audit still keeps one stock_audit_items line per part and company. A part's split
-- *is* each company's counted_qty, so Complete, the stock change, scrap, costing, the stock
-- record and the export are unchanged. What changes is how counted_qty is written:
--   * the upload sends one count per part (an older sheet's company rows are added up);
--   * the app fills the split in (stock_audit_fill_split): a shortage takes the oldest
--     stock first across both companies, never more from a company than it holds here; an
--     extra goes to one company (decision 3);
--   * finance changes it through set_stock_audit_split;
--   * a corrected sheet keeps a part's split where its count didn't change; taking late
--     entries in that change a part's difference fills its split in again.

ALTER TABLE public.stock_audit_items
    ADD COLUMN split_by_hand boolean NOT NULL DEFAULT false,
    ADD COLUMN split_note jsonb;

COMMENT ON COLUMN public.stock_audit_items.split_by_hand IS
    'MAIN-249: finance changed this part''s split between the companies (set_stock_audit_split). Kept on every line of the part.';
COMMENT ON COLUMN public.stock_audit_items.split_note IS
    'MAIN-249: why the app last filled this part''s split in again — {"reason":"count_changed","from":20,"to":22} or {"reason":"late_entries"}. NULL when there is nothing to say.';

-- ─── Labels ──────────────────────────────────────────────────────────────────

CREATE FUNCTION public.stock_company_short_label(p_company text) RETURNS text
    LANGUAGE sql IMMUTABLE
    SET search_path TO 'public'
    AS $$
    SELECT CASE p_company
               WHEN 'nvs_travels'          THEN 'NVS Travels'
               WHEN 'nvs_travel_solutions' THEN 'Pvt Ltd'
               ELSE coalesce(p_company, '—')
           END
$$;

-- ─── What each company's unused stock is, oldest first ───────────────────────

-- Every lot of the part, for both companies, with what is still unused, in the cost order
-- (rebuild_part_cost's order: opening stock first, then by bill date); at the same place
-- in that order, NVS Travels first. Lots are kept across all workshops — the order knows
-- which bill a unit came from, not where it sits — so callers cap each company at what it
-- holds at the workshop.
CREATE FUNCTION public.part_unused_lots(p_part_id uuid)
    RETURNS TABLE(company text, quantity_left numeric, rnk integer, at_time timestamp without time zone,
                  recorded_at timestamp without time zone, lot_id uuid)
    LANGUAGE sql STABLE
    SET search_path TO 'public'
    AS $$
    SELECT c.company, l.quantity - coalesce(d.taken, 0), l.rnk, l.at_time, l.recorded_at, l.lot_id
    FROM   (VALUES ('nvs_travels'), ('nvs_travel_solutions')) AS c(company)
    CROSS  JOIN LATERAL public.part_cost_lots(p_part_id, c.company) l
    LEFT   JOIN LATERAL (
               SELECT sum(x.quantity) AS taken
               FROM   public.stock_cost_draws x
               WHERE  x.part_id = p_part_id AND x.company = c.company
                 AND  l.lot_id IN (x.purchase_item_id, x.opening_lot_id, x.found_audit_item_id)
           ) d ON true
    WHERE  l.quantity - coalesce(d.taken, 0) > 0
    ORDER  BY l.rnk, l.at_time, l.recorded_at, (c.company <> 'nvs_travels'), l.lot_id
$$;

-- ─── Writing a part's split ──────────────────────────────────────────────────

-- Writes each company's counted figure for one part of an audit. p_counts is
-- {"nvs_travels": 10, "nvs_travel_solutions": 10}; a company missing from it keeps
-- nothing (counted 0) if it has a line. A company that gets a count but has no line gets
-- one (stock found for a company that held none here: its Expected is what it held when
-- the sheet was frozen, normally 0). A line left with nothing expected and nothing
-- counted goes again, unless it is the part's only line. Reasons and cost per unit are
-- cleared on every line whose difference changed — or on every line of the part when
-- p_clear_all (a changed count, as a corrected sheet always did).
CREATE FUNCTION public.stock_audit_write_split(
    p_audit_id uuid, p_part_id uuid, p_counts jsonb, p_by_hand boolean, p_note jsonb, p_clear_all boolean
) RETURNS void
    LANGUAGE plpgsql
    SET search_path TO 'public'
    AS $$
DECLARE
    v_location uuid;
    v_started  timestamp without time zone;
    c          text;
    v_qty      numeric;
    v_old      numeric;
    v_new      numeric;
    v_found    boolean;
BEGIN
    SELECT location_id, started_at INTO v_location, v_started
    FROM   public.stock_audits WHERE id = p_audit_id;

    -- A part that came only from found rows keeps that mark on any line added for it.
    SELECT bool_and(was_found_row) INTO v_found
    FROM   public.stock_audit_items WHERE audit_id = p_audit_id AND part_id = p_part_id;

    FOREACH c IN ARRAY ARRAY['nvs_travels', 'nvs_travel_solutions'] LOOP
        v_qty := coalesce((p_counts->>c)::numeric, 0);

        IF NOT EXISTS (SELECT 1 FROM public.stock_audit_items
                       WHERE audit_id = p_audit_id AND part_id = p_part_id AND company = c) THEN
            CONTINUE WHEN v_qty = 0;
            INSERT INTO public.stock_audit_items (
                audit_id, part_id, company, part_name_snapshot, part_number_snapshot,
                unit_snapshot, system_qty, counted_qty, was_found_row
            )
            SELECT p_audit_id, p.id, c, p.name, p.part_number, coalesce(p.unit, 'pcs'),
                   -- What this company held here when the sheet was frozen (MAIN-248's rule).
                   coalesce(ps.quantity, 0) - coalesce((
                       SELECT sum(m.quantity) FROM public.stock_movements m
                       WHERE  m.part_id = p.id AND m.location_id = v_location AND m.company = c
                         AND  m.kind <> 'opening'
                         AND  m.recorded_at > (v_started AT TIME ZONE 'UTC')), 0),
                   NULL, coalesce(v_found, true)
            FROM   public.parts p
            LEFT   JOIN public.part_stock ps
                   ON ps.part_id = p.id AND ps.location_id = v_location AND ps.company = c
            WHERE  p.id = p_part_id;
        END IF;

        SELECT variance INTO v_old FROM public.stock_audit_items
        WHERE  audit_id = p_audit_id AND part_id = p_part_id AND company = c;

        UPDATE public.stock_audit_items
        SET    counted_qty = v_qty
        WHERE  audit_id = p_audit_id AND part_id = p_part_id AND company = c
        RETURNING variance INTO v_new;

        IF p_clear_all OR v_new IS DISTINCT FROM v_old THEN
            DELETE FROM public.stock_audit_item_reasons r
            USING  public.stock_audit_items i
            WHERE  r.audit_item_id = i.id AND i.audit_id = p_audit_id
              AND  i.part_id = p_part_id AND i.company = c;
            UPDATE public.stock_audit_items SET found_unit_cost = NULL
            WHERE  audit_id = p_audit_id AND part_id = p_part_id AND company = c;
        END IF;
    END LOOP;

    -- A line with nothing expected and nothing counted says nothing; drop it, but never
    -- the part's last line.
    DELETE FROM public.stock_audit_items i
    WHERE  i.audit_id = p_audit_id AND i.part_id = p_part_id
      AND  i.system_qty = 0 AND i.late_qty = 0 AND i.counted_qty = 0
      AND  EXISTS (SELECT 1 FROM public.stock_audit_items o
                   WHERE o.audit_id = p_audit_id AND o.part_id = p_part_id AND o.id <> i.id
                     AND NOT (o.system_qty = 0 AND o.late_qty = 0 AND o.counted_qty = 0));

    UPDATE public.stock_audit_items
    SET    split_by_hand = p_by_hand, split_note = p_note
    WHERE  audit_id = p_audit_id AND part_id = p_part_id;
END;
$$;

-- The app's split of one part's count p_total (decisions 2 and 3).
--   Shortage: walk both companies' unused stock oldest first, never more from a company
--   than it holds here (its Expected: sheet + late entries taken in); if the lots don't
--   cover it (stock with no recorded lot), NVS Travels first, then Pvt Ltd, still capped.
--   Extra: all to one company — Pvt Ltd when only Pvt Ltd holds the part here, else NVS
--   Travels.
CREATE FUNCTION public.stock_audit_fill_split(
    p_audit_id uuid, p_part_id uuid, p_total numeric, p_note jsonb, p_clear_all boolean
) RETURNS void
    LANGUAGE plpgsql
    SET search_path TO 'public'
    AS $$
DECLARE
    v_holds  jsonb := '{"nvs_travels": 0, "nvs_travel_solutions": 0}'::jsonb;
    v_loss   jsonb := '{"nvs_travels": 0, "nvs_travel_solutions": 0}'::jsonb;
    v_counts jsonb;
    r        record;
    v_sum    numeric;
    v_need   numeric;
    v_take   numeric;
    c        text;
BEGIN
    FOR r IN SELECT company, system_qty + late_qty AS expected
             FROM   public.stock_audit_items
             WHERE  audit_id = p_audit_id AND part_id = p_part_id
    LOOP
        v_holds := jsonb_set(v_holds, ARRAY[r.company], to_jsonb(greatest(r.expected, 0)));
    END LOOP;

    v_sum := (v_holds->>'nvs_travels')::numeric + (v_holds->>'nvs_travel_solutions')::numeric;

    IF p_total >= v_sum THEN
        c := CASE WHEN (v_holds->>'nvs_travels')::numeric = 0
                   AND (v_holds->>'nvs_travel_solutions')::numeric > 0
                  THEN 'nvs_travel_solutions' ELSE 'nvs_travels' END;
        v_counts := jsonb_set(v_holds, ARRAY[c], to_jsonb((v_holds->>c)::numeric + (p_total - v_sum)));
    ELSE
        v_need := v_sum - p_total;
        FOR r IN SELECT * FROM public.part_unused_lots(p_part_id) LOOP
            EXIT WHEN v_need <= 0;
            v_take := least(r.quantity_left, v_need,
                            (v_holds->>r.company)::numeric - (v_loss->>r.company)::numeric);
            CONTINUE WHEN v_take <= 0;
            v_loss := jsonb_set(v_loss, ARRAY[r.company], to_jsonb((v_loss->>r.company)::numeric + v_take));
            v_need := v_need - v_take;
        END LOOP;
        FOREACH c IN ARRAY ARRAY['nvs_travels', 'nvs_travel_solutions'] LOOP
            EXIT WHEN v_need <= 0;
            v_take := least(v_need, (v_holds->>c)::numeric - (v_loss->>c)::numeric);
            CONTINUE WHEN v_take <= 0;
            v_loss := jsonb_set(v_loss, ARRAY[c], to_jsonb((v_loss->>c)::numeric + v_take));
            v_need := v_need - v_take;
        END LOOP;
        v_counts := jsonb_build_object(
            'nvs_travels', (v_holds->>'nvs_travels')::numeric - (v_loss->>'nvs_travels')::numeric,
            'nvs_travel_solutions', (v_holds->>'nvs_travel_solutions')::numeric - (v_loss->>'nvs_travel_solutions')::numeric);
    END IF;

    PERFORM public.stock_audit_write_split(p_audit_id, p_part_id, v_counts, false, p_note, p_clear_all);
END;
$$;

-- ─── Finance changes a split ─────────────────────────────────────────────────

-- p_change: {"part_id": …, "losses": {"nvs_travels": 1, "nvs_travel_solutions": 3}} for a
-- shortage, or {"part_id": …, "company": "nvs_travel_solutions"} for an extra.
-- Do not add a parameter.
CREATE FUNCTION public.set_stock_audit_split(p_audit_id uuid, p_change jsonb) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
    v_role    text;
    v_status  text;
    v_part    uuid := nullif(p_change->>'part_id', '')::uuid;
    v_label   text;
    v_holds   jsonb := '{"nvs_travels": 0, "nvs_travel_solutions": 0}'::jsonb;
    v_counted numeric;
    v_sum     numeric;
    v_diff    numeric;
    v_loss    numeric;
    v_given   numeric := 0;
    v_counts  jsonb;
    r         record;
    c         text;
BEGIN
    SELECT role INTO v_role FROM public.users WHERE id = auth.uid();
    IF v_role IS NULL OR v_role NOT IN ('finance', 'super_admin') THEN
        RAISE EXCEPTION 'Only finance or a super admin can change how a difference is split.';
    END IF;

    SELECT status INTO v_status FROM public.stock_audits WHERE id = p_audit_id FOR UPDATE;
    IF v_status IS NULL THEN
        RAISE EXCEPTION 'That audit no longer exists.';
    END IF;
    IF v_status <> 'review' THEN
        RAISE EXCEPTION 'A split can only be changed while the audit is under review. This one is %.', v_status;
    END IF;

    v_counted := 0;
    FOR r IN SELECT company, system_qty + late_qty AS expected, counted_qty, part_name_snapshot
             FROM   public.stock_audit_items
             WHERE  audit_id = p_audit_id AND part_id = v_part
    LOOP
        v_holds := jsonb_set(v_holds, ARRAY[r.company], to_jsonb(greatest(r.expected, 0)));
        v_counted := v_counted + coalesce(r.counted_qty, 0);
        v_label := public.part_label(v_part, r.part_name_snapshot);
    END LOOP;
    IF v_label IS NULL THEN
        RAISE EXCEPTION 'That part is not part of this audit.';
    END IF;

    v_sum  := (v_holds->>'nvs_travels')::numeric + (v_holds->>'nvs_travel_solutions')::numeric;
    v_diff := v_counted - v_sum;

    IF p_change ? 'losses' THEN
        IF v_diff >= 0 THEN
            RAISE EXCEPTION 'Only a shortage is split between the companies (%).', v_label
                USING HINT = 'SPLIT_NOT_SHORTAGE';
        END IF;
        FOREACH c IN ARRAY ARRAY['nvs_travels', 'nvs_travel_solutions'] LOOP
            v_loss := coalesce(nullif(p_change->'losses'->>c, '')::numeric, 0);
            IF v_loss < 0 THEN
                RAISE EXCEPTION 'A share of the loss can''t be below 0 (%).', v_label
                    USING HINT = 'SPLIT_NEGATIVE';
            END IF;
            IF v_loss > (v_holds->>c)::numeric THEN
                RAISE EXCEPTION '% holds only % here.', public.stock_company_short_label(c),
                    trim_scale((v_holds->>c)::numeric)
                    USING HINT = 'SPLIT_ABOVE_HOLDS';
            END IF;
            v_given := v_given + v_loss;
            v_counts := coalesce(v_counts, '{}'::jsonb)
                        || jsonb_build_object(c, (v_holds->>c)::numeric - v_loss);
        END LOOP;
        IF v_given <> -v_diff THEN
            RAISE EXCEPTION 'The split for % must add up to the difference (%).', v_label, public.audit_signed_qty(v_diff)
                USING HINT = 'SPLIT_DOESNT_ADD_UP';
        END IF;
    ELSIF p_change ? 'company' THEN
        c := p_change->>'company';
        IF c IS NULL OR c NOT IN ('nvs_travels', 'nvs_travel_solutions') THEN
            RAISE EXCEPTION 'Say which company the extra goes to: NVS Travels or NVS Travel Solutions Pvt Ltd.';
        END IF;
        IF v_diff <= 0 THEN
            RAISE EXCEPTION 'Only stock counted above Expected goes to a company (%).', v_label
                USING HINT = 'SPLIT_NOT_EXTRA';
        END IF;
        v_counts := jsonb_set(v_holds, ARRAY[c], to_jsonb((v_holds->>c)::numeric + v_diff));
    ELSE
        RAISE EXCEPTION 'Nothing to change.';
    END IF;

    PERFORM public.stock_audit_write_split(p_audit_id, v_part, v_counts, true, NULL, false);
END;
$$;

COMMENT ON FUNCTION public.set_stock_audit_split(p_audit_id uuid, p_change jsonb) IS
    'MAIN-249: finance changes which company a part''s difference belongs to — each company''s share of a shortage (never more than it holds here, adding up to the difference) or the one company an extra goes to. Clears reasons and cost per unit where a company''s difference changed. Do not add a parameter.';

-- ─── The upload: one count per part ──────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.submit_stock_audit_counts(p_audit_id uuid, p_counts jsonb) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
    v_role     text;
    v_name     text;
    v_status   text;
    v_location uuid;
    v_started  timestamp without time zone;
    r          RECORD;
    v_blank    integer;
    v_before   numeric;
    v_lines    integer;
    v_uncounted integer;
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

    IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_counts) e
               WHERE nullif(e->>'part_id', '') IS NULL OR nullif(e->>'counted_qty', '') IS NULL) THEN
        RAISE EXCEPTION 'Every row on the sheet needs a part and a counted quantity.';
    END IF;

    -- MAIN-249: one count per part. A sheet from before carries a row per company; its
    -- rows are added up and the company ignored.
    FOR r IN
        SELECT (elem->>'part_id')::uuid AS part_id, sum((elem->>'counted_qty')::numeric) AS counted_qty,
               bool_or((elem->>'counted_qty')::numeric < 0) AS negative
        FROM   jsonb_array_elements(p_counts) AS elem
        GROUP  BY 1
    LOOP
        IF r.negative THEN
            RAISE EXCEPTION 'A counted quantity cannot be negative.';
        END IF;

        SELECT count(*), count(*) FILTER (WHERE counted_qty IS NULL), sum(counted_qty)
        INTO   v_lines, v_uncounted, v_before
        FROM   public.stock_audit_items
        WHERE  audit_id = p_audit_id AND part_id = r.part_id;

        IF v_lines = 0 THEN
            -- Written onto a blank row: stock the app did not know was here. Its line starts
            -- on NVS Travels (neither company holds it here — decision 3) at what the app
            -- held when the sheet was frozen (MAIN-248).
            INSERT INTO public.stock_audit_items (
                audit_id, part_id, company, part_name_snapshot, part_number_snapshot,
                unit_snapshot, system_qty, counted_qty, was_found_row
            )
            SELECT p_audit_id, p.id, 'nvs_travels', p.name, p.part_number, COALESCE(p.unit, 'pcs'),
                   COALESCE(ps.quantity, 0) - COALESCE((
                       SELECT sum(m.quantity) FROM public.stock_movements m
                       WHERE  m.part_id = p.id AND m.location_id = v_location AND m.company = 'nvs_travels'
                         AND  m.kind <> 'opening'
                         AND  m.recorded_at > (v_started AT TIME ZONE 'UTC')), 0),
                   NULL, true
            FROM   public.parts p
            LEFT   JOIN public.part_stock ps
                   ON ps.part_id = p.id AND ps.location_id = v_location AND ps.company = 'nvs_travels'
            WHERE  p.id = r.part_id;

            IF NOT FOUND THEN
                RAISE EXCEPTION 'A part written onto the sheet is no longer in the catalogue. Choose the file again.';
            END IF;
            PERFORM public.stock_audit_fill_split(p_audit_id, r.part_id, r.counted_qty, NULL, true);

        ELSIF v_uncounted > 0 THEN
            -- First upload of a printed part: the app fills its split in.
            PERFORM public.stock_audit_fill_split(p_audit_id, r.part_id, r.counted_qty, NULL, true);

        ELSIF v_before IS DISTINCT FROM r.counted_qty THEN
            -- A corrected sheet with a new count: fill the split in again, clearing the
            -- part's reasons and cost, as a changed count always did (MAIN-133).
            PERFORM public.stock_audit_fill_split(p_audit_id, r.part_id, r.counted_qty,
                jsonb_build_object('reason', 'count_changed', 'from', v_before, 'to', r.counted_qty), true);
        END IF;
        -- Same count as before: the split, its reasons and cost stay (decision 5).
    END LOOP;

    -- A corrected sheet (MAIN-133) replaces the earlier upload: a part found on the shelf
    -- that it no longer has is dropped, with its reasons (ON DELETE CASCADE). Printed parts
    -- are never dropped; the check below requires every one of them.
    -- MAIN-248: a line with late entries taken in is kept, counted 0, never dropped.
    UPDATE public.stock_audit_items i
    SET    counted_qty = 0, was_found_row = false, added_from_late_entry = true
    WHERE  i.audit_id = p_audit_id
      AND  i.was_found_row
      AND  i.late_qty <> 0
      AND  NOT EXISTS (SELECT 1 FROM jsonb_array_elements(p_counts) AS elem
                       WHERE (elem->>'part_id')::uuid = i.part_id);

    DELETE FROM public.stock_audit_items i
    WHERE  i.audit_id = p_audit_id
      AND  i.was_found_row
      AND  NOT EXISTS (SELECT 1 FROM jsonb_array_elements(p_counts) AS elem
                       WHERE (elem->>'part_id')::uuid = i.part_id);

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
$$;

-- ─── Late entries: a changed difference fills the split in again ─────────────

CREATE OR REPLACE FUNCTION public.update_audit_late_entries(p_audit_id uuid, p_change jsonb) RETURNS jsonb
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
    p          record;
    v_parts_before jsonb := '{}'::jsonb;
    v_part_var numeric;
    v_part_counted numeric;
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

    -- MAIN-249: each touched part's difference before, to tell whether it changed.
    FOR p IN SELECT DISTINCT (x->>'part_id')::uuid AS part_id FROM jsonb_array_elements(v_touched) x LOOP
        SELECT sum(variance) INTO v_part_var FROM public.stock_audit_items
        WHERE  audit_id = p_audit_id AND part_id = p.part_id;
        v_parts_before := v_parts_before || jsonb_build_object(p.part_id::text, coalesce(v_part_var, 0));
    END LOOP;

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

    -- MAIN-249 (decision 6): a part whose difference changed has its split filled in again.
    FOR p IN SELECT DISTINCT (x->>'part_id')::uuid AS part_id FROM jsonb_array_elements(v_touched) x LOOP
        SELECT sum(variance), sum(counted_qty) INTO v_part_var, v_part_counted
        FROM   public.stock_audit_items
        WHERE  audit_id = p_audit_id AND part_id = p.part_id;
        CONTINUE WHEN v_part_counted IS NULL;
        IF coalesce(v_part_var, 0) <> (v_parts_before->>p.part_id::text)::numeric THEN
            PERFORM public.stock_audit_fill_split(p_audit_id, p.part_id, v_part_counted,
                jsonb_build_object('reason', 'late_entries'), true);
        END IF;
    END LOOP;

    RETURN jsonb_build_object('update_id', v_update, 'taken_in', v_in, 'taken_out', v_out);
END;
$$;

-- ─── Grants ──────────────────────────────────────────────────────────────────

REVOKE ALL ON FUNCTION public.part_unused_lots(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.stock_audit_write_split(uuid, uuid, jsonb, boolean, jsonb, boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.stock_audit_fill_split(uuid, uuid, numeric, jsonb, boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.set_stock_audit_split(uuid, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_stock_audit_split(uuid, jsonb) TO authenticated;

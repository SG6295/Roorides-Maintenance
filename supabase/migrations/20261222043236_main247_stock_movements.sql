-- MAIN-247: record every stock change with where it came from.
--
-- apply_part_stock_delta is the only writer of part_stock. It now takes the cause of the
-- change as a fifth argument and writes one stock_movements row in the same statement, so
-- for every part, workshop and company: opening + changes = stock (stock_movement_gaps()).
-- The four-argument version is dropped so a caller left unchanged fails loudly instead of
-- moving stock unrecorded. Groundwork for reviewing late entries in a stock audit (Part 4).

CREATE TABLE public.stock_movements (
    id                uuid DEFAULT gen_random_uuid() NOT NULL PRIMARY KEY,
    part_id           uuid NOT NULL,
    location_id       uuid NOT NULL,
    company           text NOT NULL,
    quantity          numeric(10,2) NOT NULL,
    stock_after       numeric(10,2) NOT NULL,
    kind              text NOT NULL,
    source_id         uuid,
    parent_id         uuid,
    reference         text,
    detail            jsonb DEFAULT '{}'::jsonb NOT NULL,
    performed_by      uuid,
    performed_by_name text DEFAULT ''::text NOT NULL,
    recorded_at       timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT stock_movements_company_check CHECK (company = ANY (ARRAY['nvs_travels'::text, 'nvs_travel_solutions'::text])),
    CONSTRAINT stock_movements_quantity_check CHECK (quantity <> 0),
    CONSTRAINT stock_movements_kind_check CHECK (kind = ANY (ARRAY[
        'opening'::text,
        'purchase_added'::text, 'purchase_changed'::text, 'purchase_removed'::text, 'purchase_moved'::text,
        'spare_drawn'::text, 'spare_returned'::text,
        'transfer_out'::text, 'transfer_in'::text,
        'audit_difference'::text]))
);

COMMENT ON TABLE public.stock_movements IS
'MAIN-247: one row per change to part_stock, written only by apply_part_stock_delta, plus one opening row per stock line when this began. For every part, workshop and company, the rows add up to part_stock (stock_movement_gaps()). source_id is the row that caused it (purchase_invoice_items / issue_parts / stock_transfer_items / stock_audit_items), parent_id its invoice / job card / transfer / audit; neither is a foreign key, and reference snapshots the readable number, so a record survives its source being deleted.';

CREATE INDEX stock_movements_stock_line_idx ON public.stock_movements (part_id, location_id, company);
CREATE INDEX stock_movements_location_time_idx ON public.stock_movements (location_id, recorded_at);
CREATE INDEX stock_movements_source_idx ON public.stock_movements (source_id);

ALTER TABLE public.stock_movements ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Exec and finance view stock movements" ON public.stock_movements
    FOR SELECT TO authenticated USING (public.is_maintenance_exec() OR public.is_finance());

REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.stock_movements FROM anon, authenticated;

-- Opening stock: what each workshop holds as this begins.
INSERT INTO public.stock_movements (part_id, location_id, company, quantity, stock_after, kind, performed_by_name, detail)
SELECT part_id, location_id, company, quantity, quantity, 'opening', 'System (MAIN-247)',
       jsonb_build_object('note', 'Stock held when stock changes began to be recorded')
FROM   public.part_stock
WHERE  quantity <> 0;

-- ── The writer ─────────────────────────────────────────────────────────────────────────

DROP FUNCTION public.apply_part_stock_delta(uuid, uuid, text, numeric);

CREATE FUNCTION public.apply_part_stock_delta(p_part_id uuid, p_location_id uuid, p_company text, p_delta numeric, p_source jsonb) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
    v_available numeric;
    v_part      text;
    v_location  text;
    v_kind      text := p_source->>'kind';
BEGIN
    IF p_location_id IS NULL THEN
        RAISE EXCEPTION 'Cannot change stock without a workshop location.';
    END IF;
    IF p_company IS NULL OR p_company NOT IN ('nvs_travels', 'nvs_travel_solutions') THEN
        RAISE EXCEPTION 'Cannot change stock without saying which company owns it.';
    END IF;
    IF v_kind IS NULL THEN
        RAISE EXCEPTION 'Cannot change stock without saying what changed it.';
    END IF;

    INSERT INTO public.part_stock (part_id, location_id, company, quantity)
    VALUES (p_part_id, p_location_id, p_company, 0)
    ON CONFLICT (part_id, location_id, company) DO NOTHING;

    SELECT quantity INTO v_available
    FROM   public.part_stock
    WHERE  part_id = p_part_id AND location_id = p_location_id AND company = p_company
    FOR UPDATE;

    IF v_available + p_delta < 0 THEN
        SELECT name INTO v_part     FROM public.parts              WHERE id = p_part_id;
        SELECT name INTO v_location FROM public.workshop_locations WHERE id = p_location_id;
        RAISE EXCEPTION 'Not enough stock: % has % available at % for %, needed %.',
            COALESCE(v_part, 'part'), v_available, COALESCE(v_location, 'this location'),
            public.stock_company_label(p_company), abs(p_delta);
    END IF;

    UPDATE public.part_stock
    SET    quantity   = quantity + p_delta,
           updated_at = now()
    WHERE  part_id = p_part_id AND location_id = p_location_id AND company = p_company;

    -- A change of nothing (a purchase line whose price alone was edited) is not a movement.
    IF p_delta <> 0 THEN
        INSERT INTO public.stock_movements (
            part_id, location_id, company, quantity, stock_after, kind,
            source_id, parent_id, reference, detail, performed_by, performed_by_name
        )
        VALUES (
            p_part_id, p_location_id, p_company, p_delta, v_available + p_delta, v_kind,
            NULLIF(p_source->>'source_id', '')::uuid, NULLIF(p_source->>'parent_id', '')::uuid,
            p_source->>'reference', COALESCE(p_source->'detail', '{}'::jsonb),
            auth.uid(),
            COALESCE((SELECT u.name FROM public.users u WHERE u.id = auth.uid()),
                     CASE WHEN auth.uid() IS NULL THEN 'System' ELSE '' END)
        );
    END IF;
END;
$$;

COMMENT ON FUNCTION public.apply_part_stock_delta(uuid, uuid, text, numeric, jsonb) IS
'The only writer of part_stock (MAIN-157). p_source = {kind, source_id, parent_id, reference, detail}; every non-zero change is recorded in stock_movements (MAIN-247).';

REVOKE ALL ON FUNCTION public.apply_part_stock_delta(uuid, uuid, text, numeric, jsonb) FROM PUBLIC, anon, authenticated;
GRANT ALL ON FUNCTION public.apply_part_stock_delta(uuid, uuid, text, numeric, jsonb) TO service_role;

-- ── Causes ─────────────────────────────────────────────────────────────────────────────

-- A purchase or refurbishment line, referenced by its PI number.
CREATE FUNCTION public.purchase_stock_source(p_kind text, p_item_id uuid, p_invoice_id uuid, p_detail jsonb DEFAULT '{}'::jsonb) RETURNS jsonb
    LANGUAGE sql STABLE
    SET search_path TO 'public'
    AS $$
    SELECT jsonb_build_object(
               'kind',      p_kind,
               'source_id', p_item_id,
               'parent_id', p_invoice_id,
               'reference', 'PI-' || pi.purchase_number,
               'detail',    jsonb_strip_nulls(jsonb_build_object(
                                'invoice_number', pi.invoice_number,
                                'invoice_date',   pi.invoice_date,
                                'purchase_kind',  pi.kind)) || COALESCE(p_detail, '{}'::jsonb))
    FROM   (SELECT 1) one
    LEFT   JOIN public.purchase_invoices pi ON pi.id = p_invoice_id
$$;

-- A spare on a job card, referenced by its JC number.
CREATE FUNCTION public.spare_stock_source(p_kind text, p_issue_part_id uuid, p_issue_id uuid, p_detail jsonb DEFAULT '{}'::jsonb) RETURNS jsonb
    LANGUAGE sql STABLE
    SET search_path TO 'public'
    AS $$
    SELECT jsonb_build_object(
               'kind',      p_kind,
               'source_id', p_issue_part_id,
               'parent_id', jc.id,
               'reference', 'JC-' || jc.job_card_number,
               'detail',    jsonb_strip_nulls(jsonb_build_object(
                                'vehicle_number', jc.vehicle_number,
                                'issue_id',       p_issue_id)) || COALESCE(p_detail, '{}'::jsonb))
    FROM   (SELECT 1) one
    LEFT   JOIN public.issues    i  ON i.id  = p_issue_id
    LEFT   JOIN public.job_cards jc ON jc.id = i.job_card_id
$$;

REVOKE ALL ON FUNCTION public.purchase_stock_source(text, uuid, uuid, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.spare_stock_source(text, uuid, uuid, jsonb) FROM PUBLIC, anon, authenticated;
GRANT ALL ON FUNCTION public.purchase_stock_source(text, uuid, uuid, jsonb) TO service_role;
GRANT ALL ON FUNCTION public.spare_stock_source(text, uuid, uuid, jsonb) TO service_role;

-- ── The check ──────────────────────────────────────────────────────────────────────────

CREATE FUNCTION public.stock_movement_gaps() RETURNS TABLE(part_id uuid, location_id uuid, company text, stock numeric, recorded numeric)
    LANGUAGE sql STABLE
    SET search_path TO 'public'
    AS $$
    SELECT coalesce(ps.part_id, m.part_id), coalesce(ps.location_id, m.location_id), coalesce(ps.company, m.company),
           coalesce(ps.quantity, 0), coalesce(m.total, 0)
    FROM   public.part_stock ps
    FULL   JOIN (SELECT sm.part_id, sm.location_id, sm.company, sum(sm.quantity) AS total
                 FROM   public.stock_movements sm
                 GROUP  BY 1, 2, 3) m
           ON m.part_id = ps.part_id AND m.location_id = ps.location_id AND m.company = ps.company
    WHERE  coalesce(ps.quantity, 0) <> coalesce(m.total, 0)
$$;

COMMENT ON FUNCTION public.stock_movement_gaps() IS
'MAIN-247: every part / workshop / company whose stock_movements do not add up to part_stock. Must return no rows.';

REVOKE ALL ON FUNCTION public.stock_movement_gaps() FROM PUBLIC, anon, authenticated;
GRANT ALL ON FUNCTION public.stock_movement_gaps() TO service_role;

-- ── The seven callers ──────────────────────────────────────────────────────────────────


-- add_part_to_inventory
CREATE OR REPLACE FUNCTION public.add_part_to_inventory()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
    v_location_id uuid;
    v_company     text;
BEGIN
    SELECT pi.location_id, pi.billed_to INTO v_location_id, v_company
    FROM   public.purchase_invoices pi
    WHERE  pi.id = NEW.invoice_id;

    PERFORM public.apply_part_stock_delta(NEW.part_id, v_location_id, v_company, NEW.quantity,
        public.purchase_stock_source('purchase_added', NEW.id, NEW.invoice_id));
    RETURN NEW;
END;
$function$;


-- adjust_part_inventory_on_update
CREATE OR REPLACE FUNCTION public.adjust_part_inventory_on_update()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
    v_location_id uuid;
    v_company     text;
BEGIN
    SELECT pi.location_id, pi.billed_to INTO v_location_id, v_company
    FROM   public.purchase_invoices pi
    WHERE  pi.id = NEW.invoice_id;

    IF NEW.part_id = OLD.part_id THEN
        PERFORM public.apply_part_stock_delta(NEW.part_id, v_location_id, v_company, NEW.quantity - OLD.quantity,
            public.purchase_stock_source('purchase_changed', NEW.id, NEW.invoice_id,
                jsonb_build_object('old_quantity', OLD.quantity, 'new_quantity', NEW.quantity)));
    ELSE
        PERFORM public.apply_part_stock_delta(OLD.part_id, v_location_id, v_company, -OLD.quantity,
            public.purchase_stock_source('purchase_changed', NEW.id, NEW.invoice_id,
                jsonb_build_object('old_quantity', OLD.quantity, 'new_quantity', 0, 'part_changed_to', NEW.part_id)));
        PERFORM public.apply_part_stock_delta(NEW.part_id, v_location_id, v_company, NEW.quantity,
            public.purchase_stock_source('purchase_changed', NEW.id, NEW.invoice_id,
                jsonb_build_object('old_quantity', 0, 'new_quantity', NEW.quantity, 'part_changed_from', OLD.part_id)));
    END IF;

    RETURN NEW;
END;
$function$;


-- reverse_part_inventory_on_delete
CREATE OR REPLACE FUNCTION public.reverse_part_inventory_on_delete()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
    v_location_id uuid;
    v_company     text;
BEGIN
    SELECT pi.location_id, pi.billed_to INTO v_location_id, v_company
    FROM   public.purchase_invoices pi
    WHERE  pi.id = OLD.invoice_id;

    IF v_location_id IS NULL THEN
        RETURN OLD;
    END IF;

    PERFORM public.apply_part_stock_delta(OLD.part_id, v_location_id, v_company, -OLD.quantity,
        public.purchase_stock_source('purchase_removed', OLD.id, OLD.invoice_id,
            jsonb_build_object('old_quantity', OLD.quantity)));
    RETURN OLD;
END;
$function$;


-- move_invoice_stock_on_location_change
CREATE OR REPLACE FUNCTION public.move_invoice_stock_on_location_change()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
    r RECORD;
    v_move jsonb;
BEGIN
    IF (NEW.location_id, NEW.billed_to) IS NOT DISTINCT FROM (OLD.location_id, OLD.billed_to) THEN
        RETURN NEW;
    END IF;

    v_move := jsonb_build_object(
        'from_location_id', OLD.location_id, 'to_location_id', NEW.location_id,
        'from_location', (SELECT name FROM public.workshop_locations WHERE id = OLD.location_id),
        'to_location',   (SELECT name FROM public.workshop_locations WHERE id = NEW.location_id),
        'from_company', OLD.billed_to, 'to_company', NEW.billed_to);

    FOR r IN
        SELECT id, part_id, quantity FROM public.purchase_invoice_items WHERE invoice_id = NEW.id
    LOOP
        PERFORM public.apply_part_stock_delta(r.part_id, OLD.location_id, OLD.billed_to, -r.quantity,
            public.purchase_stock_source('purchase_moved', r.id, NEW.id, v_move));
        PERFORM public.apply_part_stock_delta(r.part_id, NEW.location_id, NEW.billed_to,  r.quantity,
            public.purchase_stock_source('purchase_moved', r.id, NEW.id, v_move));
    END LOOP;

    RETURN NEW;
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
        PERFORM public.apply_part_stock_delta(NEW.part_id, v_location_id, v_first, -v_take_first,
            public.spare_stock_source('spare_drawn', NEW.id, NEW.issue_id));
        NEW.stock_draws := NEW.stock_draws || jsonb_build_object(v_first, v_take_first);
    END IF;
    IF NEW.quantity_used - v_take_first > 0 THEN
        PERFORM public.apply_part_stock_delta(NEW.part_id, v_location_id, v_second, -(NEW.quantity_used - v_take_first),
            public.spare_stock_source('spare_drawn', NEW.id, NEW.issue_id,
                jsonb_build_object('transferred_to', v_first)));
        NEW.stock_draws := NEW.stock_draws || jsonb_build_object(v_second, NEW.quantity_used - v_take_first);
    END IF;

    RETURN NEW;
END;
$function$;


-- restore_part_to_inventory
CREATE OR REPLACE FUNCTION public.restore_part_to_inventory()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
    v_job_card_type text;
    v_location_id   uuid;
    d               RECORD;
BEGIN
    SELECT jc.type, jc.location_id INTO v_job_card_type, v_location_id
    FROM   public.issues    i
    JOIN   public.job_cards jc ON jc.id = i.job_card_id
    WHERE  i.id = OLD.issue_id;

    IF v_location_id IS NULL THEN
        RETURN OLD;
    END IF;

    -- Exactly what was drawn, to the company it came from.
    IF OLD.stock_draws <> '{}'::jsonb THEN
        FOR d IN SELECT key AS company, value::numeric AS quantity FROM jsonb_each_text(OLD.stock_draws)
        LOOP
            PERFORM public.apply_part_stock_delta(OLD.part_id, v_location_id, d.company, d.quantity,
                public.spare_stock_source('spare_returned', OLD.id, OLD.issue_id));
        END LOOP;
        RETURN OLD;
    END IF;

    -- A line with no record of its draws is outsourced (no stock) or from before
    -- MAIN-157, when all stock was NVS Travels.
    IF v_job_card_type = 'Outsource' THEN
        RETURN OLD;
    END IF;

    PERFORM public.apply_part_stock_delta(OLD.part_id, v_location_id, 'nvs_travels', OLD.quantity_used,
        public.spare_stock_source('spare_returned', OLD.id, OLD.issue_id));
    RETURN OLD;
END;
$function$;


-- transfer_stock
CREATE OR REPLACE FUNCTION public.transfer_stock(p_from uuid, p_to uuid, p_items jsonb, p_notes text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
    v_transfer_id uuid;
    v_role        text;
    r             RECORD;
    v_count       integer := 0;
    v_item_id     uuid;
    v_from_name   text;
    v_to_name     text;
BEGIN
    SELECT role INTO v_role FROM public.users WHERE id = auth.uid();
    IF v_role IS NULL OR v_role NOT IN ('maintenance_exec', 'super_admin') THEN
        RAISE EXCEPTION 'Only a maintenance executive or super admin can move stock between workshops.';
    END IF;

    IF p_from = p_to THEN
        RAISE EXCEPTION 'Source and destination workshop must be different.';
    END IF;

    IF NOT EXISTS (SELECT 1 FROM public.workshop_locations WHERE id = p_from AND is_active) THEN
        RAISE EXCEPTION 'The source workshop is not an active location.';
    END IF;

    IF NOT EXISTS (SELECT 1 FROM public.workshop_locations WHERE id = p_to AND is_active) THEN
        RAISE EXCEPTION 'The destination workshop is not an active location.';
    END IF;

    SELECT name INTO v_from_name FROM public.workshop_locations WHERE id = p_from;
    SELECT name INTO v_to_name   FROM public.workshop_locations WHERE id = p_to;

    INSERT INTO public.stock_transfers (from_location_id, to_location_id, notes, transferred_by)
    VALUES (p_from, p_to, NULLIF(btrim(COALESCE(p_notes, '')), ''), auth.uid())
    RETURNING id INTO v_transfer_id;

    FOR r IN
        SELECT (elem->>'part_id')::uuid  AS part_id,
               (elem->>'quantity')::numeric AS quantity,
               NULLIF(elem->>'company', '') AS company
        FROM   jsonb_array_elements(p_items) AS elem
    LOOP
        IF r.part_id IS NULL OR r.quantity IS NULL OR r.quantity <= 0 THEN
            RAISE EXCEPTION 'Every line needs a part and a quantity greater than zero.';
        END IF;
        IF r.company IS NULL OR r.company NOT IN ('nvs_travels', 'nvs_travel_solutions') THEN
            RAISE EXCEPTION 'Say whose stock is moving: NVS Travels or NVS Travel Solutions Pvt Ltd.';
        END IF;

        -- The line first, so each stock record can name it (MAIN-247).
        INSERT INTO public.stock_transfer_items (transfer_id, part_id, quantity, company)
        VALUES (v_transfer_id, r.part_id, r.quantity, r.company)
        RETURNING id INTO v_item_id;

        PERFORM public.apply_part_stock_delta(r.part_id, p_from, r.company, -r.quantity,
            jsonb_build_object('kind', 'transfer_out', 'source_id', v_item_id, 'parent_id', v_transfer_id,
                               'reference', v_to_name, 'detail', jsonb_build_object('to_location_id', p_to)));
        PERFORM public.apply_part_stock_delta(r.part_id, p_to,   r.company,  r.quantity,
            jsonb_build_object('kind', 'transfer_in', 'source_id', v_item_id, 'parent_id', v_transfer_id,
                               'reference', v_from_name, 'detail', jsonb_build_object('from_location_id', p_from)));

        v_count := v_count + 1;
    END LOOP;

    IF v_count = 0 THEN
        RAISE EXCEPTION 'Select at least one part to move.';
    END IF;

    RETURN v_transfer_id;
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
    v_no_cost     integer;
    v_no_cost_names text;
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

-- MAIN-133: a corrected count sheet while the audit is under review, and the refusal
-- no longer points at a Parts Catalog "add" that does not exist.
-- Same signature as before, so this replaces the one function in place.

CREATE OR REPLACE FUNCTION public.submit_stock_audit_counts(p_audit_id uuid, p_counts jsonb) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
    v_role     text;
    v_name     text;
    v_status   text;
    v_location uuid;
    r          RECORD;
    v_blank    integer;
BEGIN
    SELECT role, name INTO v_role, v_name FROM public.users WHERE id = auth.uid();
    IF v_role IS NULL OR v_role NOT IN ('finance', 'super_admin') THEN
        RAISE EXCEPTION 'Only finance or a super admin can upload a count sheet.';
    END IF;

    SELECT status, location_id INTO v_status, v_location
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

        UPDATE public.stock_audit_items
        SET counted_qty = r.counted_qty
        WHERE audit_id = p_audit_id AND part_id = r.part_id AND company = r.company;

        IF NOT FOUND THEN
            -- Written onto a blank row: stock the app did not know was here.
            INSERT INTO public.stock_audit_items (
                audit_id, part_id, company, part_name_snapshot, part_number_snapshot,
                unit_snapshot, system_qty, counted_qty, was_found_row
            )
            SELECT p_audit_id, p.id, r.company, p.name, p.part_number, COALESCE(p.unit, 'pcs'),
                   COALESCE(ps.quantity, 0), r.counted_qty, true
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
$$;

-- MAIN-222 (1 of 4): TDS rates, the supplier's PAN and TDS default, and the supplier's change history.
--
-- * tds_rates: one rate per PAN 4th letter, plus 'NO_PAN' (the rate for a supplier with no PAN).
--   Written only by save_tds_rates (finance / super_admin, with a reason), logged in tds_rate_changes.
--   A letter that suppliers' PANs use can't be removed.
-- * suppliers.tds_default: "TDS applicable by default", fills TDS applicable on invoices that reach
--   finance from then on (migration 2). New suppliers start at No.
-- * A PAN must be 5 letters, 4 digits, 1 letter; its 4th letter must have a rate; two suppliers can't
--   share one (capitals and spaces ignored). guard_supplier_pan holds it for every writer — Quick Add,
--   the public registration form and the setters — and refuses a PAN or TDS-default change made any
--   way but through set_supplier_pan / set_supplier_tds_default (execs hold UPDATE on suppliers).
-- * check_supplier_pan(p_pan, p_supplier_id): the same three checks for the forms. Anonymous callers
--   (the public registration form) never learn which supplier holds a PAN.
-- * get_supplier_change_history: PAN, TDS default and credit-day changes from audit_logs.

-- ── TDS rates ───────────────────────────────────────────────────────────────────────────────
CREATE TABLE public.tds_rates (
    letter     text PRIMARY KEY,
    rate       numeric NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT tds_rates_letter_check CHECK (letter ~ '^[A-Z]$' OR letter = 'NO_PAN'),
    CONSTRAINT tds_rates_rate_check   CHECK (rate >= 0 AND rate <= 100 AND rate = round(rate, 2))
);
COMMENT ON TABLE public.tds_rates IS
    'MAIN-222: TDS rate (%) per PAN 4th letter; NO_PAN is the rate for a supplier with no PAN. Written only by save_tds_rates.';

CREATE TABLE public.tds_rate_changes (
    id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    changes           jsonb NOT NULL,   -- [{letter, old_rate, new_rate}] — old NULL = added, new NULL = removed
    reason            text NOT NULL,
    performed_by      uuid,             -- not a foreign key: history outlives the user
    performed_by_name text,
    created_at        timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE public.tds_rate_changes IS 'MAIN-222: every change to tds_rates, with who, when and why.';

ALTER TABLE public.tds_rates        ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tds_rate_changes ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Exec and finance read TDS rates" ON public.tds_rates
    FOR SELECT USING (public.is_maintenance_exec() OR public.is_finance());
CREATE POLICY "Exec and finance read TDS rate changes" ON public.tds_rate_changes
    FOR SELECT USING (public.is_maintenance_exec() OR public.is_finance());

INSERT INTO public.tds_rates (letter, rate) VALUES
    ('P', 1), ('H', 1),
    ('A', 2), ('B', 2), ('C', 2), ('F', 2), ('G', 2), ('L', 2), ('J', 2), ('T', 2),
    ('NO_PAN', 20);

INSERT INTO public.tds_rate_changes (changes, reason, performed_by_name)
SELECT jsonb_agg(jsonb_build_object('letter', letter, 'old_rate', NULL, 'new_rate', rate)
                 ORDER BY letter = 'NO_PAN', rate, letter),
       'Finance''s list', 'System (MAIN-222)'
FROM   public.tds_rates;

-- ── PAN helpers ─────────────────────────────────────────────────────────────────────────────
-- The stored form of a PAN: capitals, no spaces; blank = NULL.
CREATE FUNCTION public.pan_normalize(p_pan text) RETURNS text
    LANGUAGE sql IMMUTABLE
    SET search_path TO 'public'
    AS $$ SELECT nullif(upper(regexp_replace(coalesce(p_pan, ''), '\s', '', 'g')), '') $$;

-- What is wrong with a PAN, or NULL when it may be saved: {code, message}.
-- p_named: name the supplier that already holds it (false for the public form).
CREATE FUNCTION public.supplier_pan_problem(p_pan text, p_supplier_id uuid, p_named boolean) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
    v_pan   text := public.pan_normalize(p_pan);
    v_taken record;
BEGIN
    IF v_pan IS NULL THEN
        RETURN NULL;
    END IF;
    IF v_pan !~ '^[A-Z]{5}[0-9]{4}[A-Z]$' THEN
        RETURN jsonb_build_object('code', 'PAN_FORMAT',
            'message', 'PAN must be 5 letters, 4 digits, then 1 letter, e.g. ABCPR1234K.');
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.tds_rates WHERE letter = substr(v_pan, 4, 1)) THEN
        RETURN jsonb_build_object('code', 'PAN_LETTER',
            'message', format('Its 4th letter, %s, has no rate in Settings → TDS Rates. Add it there first.', substr(v_pan, 4, 1)));
    END IF;
    SELECT supplier_number, entity_name INTO v_taken
    FROM   public.suppliers
    WHERE  public.pan_normalize(pan_number) = v_pan
      AND  id IS DISTINCT FROM p_supplier_id
    LIMIT  1;
    IF FOUND THEN
        RETURN jsonb_build_object('code', 'PAN_TAKEN',
            'message', CASE WHEN p_named
                            THEN format('SUP-%s · %s already has this PAN.', v_taken.supplier_number, v_taken.entity_name)
                            ELSE 'A supplier with this PAN is already registered.' END);
    END IF;
    RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.supplier_pan_problem(text, uuid, boolean) FROM PUBLIC, anon, authenticated;

-- For the forms (Quick Add, Edit PAN, the public registration form): NULL when the PAN may be saved.
-- Anonymous callers get the unnamed duplicate message.
CREATE FUNCTION public.check_supplier_pan(p_pan text, p_supplier_id uuid DEFAULT NULL) RETURNS jsonb
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
    SELECT public.supplier_pan_problem(p_pan, p_supplier_id,
               auth.uid() IS NOT NULL
               AND EXISTS (SELECT 1 FROM public.users u WHERE u.id = auth.uid()
                           AND u.role IN ('maintenance_exec', 'super_admin', 'finance') AND u.is_active))
$$;
GRANT EXECUTE ON FUNCTION public.check_supplier_pan(text, uuid) TO anon, authenticated;

-- ── suppliers.tds_default and the PAN guard ─────────────────────────────────────────────────
ALTER TABLE public.suppliers ADD COLUMN tds_default boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN public.suppliers.tds_default IS
    'MAIN-222: TDS applicable by default — fills TDS applicable on this supplier''s invoices as they reach finance. Set only through set_supplier_tds_default.';

-- Every stored PAN is already valid in form (none on prod or staging today); store them normalised.
UPDATE public.suppliers SET pan_number = public.pan_normalize(pan_number)
WHERE  pan_number IS DISTINCT FROM public.pan_normalize(pan_number);

CREATE FUNCTION public.guard_supplier_pan() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
    v_claim   text := coalesce(auth.jwt() ->> 'role', '');
    v_problem jsonb;
BEGIN
    NEW.pan_number := public.pan_normalize(NEW.pan_number);

    -- Service-role writes (the prod→staging seed) and direct database work pass.
    IF v_claim NOT IN ('anon', 'authenticated') THEN
        RETURN NEW;
    END IF;

    IF TG_OP = 'INSERT' THEN
        -- A new supplier always starts at No; only finance sets it, later.
        NEW.tds_default := false;
    ELSIF (NEW.pan_number IS DISTINCT FROM OLD.pan_number OR NEW.tds_default IS DISTINCT FROM OLD.tds_default)
          AND coalesce(current_setting('app.supplier_tds_change', true), '') <> 'on' THEN
        RAISE EXCEPTION 'Only finance can change a supplier''s PAN or TDS default, from the supplier page.'
            USING ERRCODE = '42501';
    END IF;

    IF TG_OP = 'INSERT' OR NEW.pan_number IS DISTINCT FROM OLD.pan_number THEN
        v_problem := public.supplier_pan_problem(NEW.pan_number, NEW.id, v_claim = 'authenticated');
        IF v_problem IS NOT NULL THEN
            RAISE EXCEPTION '%', v_problem->>'message' USING HINT = v_problem->>'code';
        END IF;
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER guard_supplier_pan
    BEFORE INSERT OR UPDATE OF pan_number, tds_default ON public.suppliers
    FOR EACH ROW EXECUTE FUNCTION public.guard_supplier_pan();

-- ── Who may change TDS settings: finance and super admin ────────────────────────────────────
CREATE FUNCTION public.assert_tds_writer(p_message text) RETURNS void
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM public.users
                   WHERE id = auth.uid() AND role IN ('finance', 'super_admin') AND is_active) THEN
        RAISE EXCEPTION '%', p_message USING ERRCODE = '42501';
    END IF;
END;
$$;

-- ── Setters ─────────────────────────────────────────────────────────────────────────────────
-- p_change: {pan, reason}. A blank PAN clears it (the No PAN rate then applies).
CREATE FUNCTION public.set_supplier_pan(p_supplier_id uuid, p_change jsonb) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
    v_pan    text := public.pan_normalize(p_change->>'pan');
    v_reason text := nullif(btrim(p_change->>'reason'), '');
    v_old    text;
BEGIN
    PERFORM public.assert_tds_writer('Only finance can change a supplier''s PAN.');
    IF v_reason IS NULL THEN
        RAISE EXCEPTION 'Give the reason for this change.' USING HINT = 'REASON_REQUIRED';
    END IF;

    SELECT pan_number INTO v_old FROM public.suppliers WHERE id = p_supplier_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Supplier not found.';
    END IF;
    IF v_old IS NOT DISTINCT FROM v_pan THEN
        RAISE EXCEPTION 'That is already this supplier''s PAN.' USING HINT = 'NO_CHANGE';
    END IF;

    PERFORM set_config('app.supplier_tds_change', 'on', true);
    UPDATE public.suppliers SET pan_number = v_pan WHERE id = p_supplier_id;
    PERFORM set_config('app.supplier_tds_change', 'off', true);

    INSERT INTO public.audit_logs (table_name, record_id, action, old_data, new_data, changed_fields, performed_by)
    VALUES ('suppliers', p_supplier_id, 'UPDATE',
            jsonb_build_object('pan_number', v_old),
            jsonb_build_object('pan_number', v_pan, 'reason', v_reason),
            array['pan_number'], auth.uid());
END;
$$;

-- p_change: {tds_default, reason}.
CREATE FUNCTION public.set_supplier_tds_default(p_supplier_id uuid, p_change jsonb) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
    v_new    boolean := (p_change->>'tds_default')::boolean;
    v_reason text    := nullif(btrim(p_change->>'reason'), '');
    v_old    boolean;
BEGIN
    PERFORM public.assert_tds_writer('Only finance can change a supplier''s TDS default.');
    IF v_new IS NULL THEN
        RAISE EXCEPTION 'Choose Yes or No.';
    END IF;
    IF v_reason IS NULL THEN
        RAISE EXCEPTION 'Give the reason for this change.' USING HINT = 'REASON_REQUIRED';
    END IF;

    SELECT tds_default INTO v_old FROM public.suppliers WHERE id = p_supplier_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Supplier not found.';
    END IF;
    IF v_old = v_new THEN
        RAISE EXCEPTION 'TDS applicable by default is already %.', CASE WHEN v_new THEN 'Yes' ELSE 'No' END
            USING HINT = 'NO_CHANGE';
    END IF;

    PERFORM set_config('app.supplier_tds_change', 'on', true);
    UPDATE public.suppliers SET tds_default = v_new WHERE id = p_supplier_id;
    PERFORM set_config('app.supplier_tds_change', 'off', true);

    INSERT INTO public.audit_logs (table_name, record_id, action, old_data, new_data, changed_fields, performed_by)
    VALUES ('suppliers', p_supplier_id, 'UPDATE',
            jsonb_build_object('tds_default', v_old),
            jsonb_build_object('tds_default', v_new, 'reason', v_reason),
            array['tds_default'], auth.uid());
END;
$$;

-- ── save_tds_rates ──────────────────────────────────────────────────────────────────────────
-- p_change: {rates: [{letter, rate}] — the full list wanted, NO_PAN included, reason}.
CREATE FUNCTION public.save_tds_rates(p_change jsonb) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
    v_reason  text  := nullif(btrim(p_change->>'reason'), '');
    v_rates   jsonb := p_change->'rates';
    v_changes jsonb;
    v_name    text;
    r         record;
    v_used    integer;
BEGIN
    PERFORM public.assert_tds_writer('Only finance can change the TDS rates.');
    IF v_reason IS NULL THEN
        RAISE EXCEPTION 'Give the reason for this change.' USING HINT = 'REASON_REQUIRED';
    END IF;
    IF jsonb_typeof(v_rates) IS DISTINCT FROM 'array' THEN
        RAISE EXCEPTION 'The rates must be sent as a list.';
    END IF;

    CREATE TEMP TABLE _tds_wanted ON COMMIT DROP AS
    SELECT upper(btrim(e->>'letter')) AS letter, nullif(e->>'rate', '')::numeric AS rate
    FROM   jsonb_array_elements(v_rates) e;

    IF EXISTS (SELECT 1 FROM _tds_wanted WHERE letter IS NULL OR NOT (letter ~ '^[A-Z]$' OR letter = 'NO_PAN')) THEN
        RAISE EXCEPTION 'A PAN''s 4th letter is a single letter, A to Z.' USING HINT = 'BAD_LETTER';
    END IF;
    IF (SELECT count(DISTINCT letter) FROM _tds_wanted) <> (SELECT count(*) FROM _tds_wanted) THEN
        RAISE EXCEPTION 'A letter is listed twice.' USING HINT = 'DUPLICATE_LETTER';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM _tds_wanted WHERE letter = 'NO_PAN') THEN
        RAISE EXCEPTION 'The No PAN recorded rate is required.';
    END IF;
    FOR r IN SELECT * FROM _tds_wanted WHERE rate IS NULL OR rate < 0 OR rate > 100 OR rate <> round(rate, 2) LOOP
        RAISE EXCEPTION 'The rate for % must be a percentage from 0 to 100, with at most two decimals.',
            CASE WHEN r.letter = 'NO_PAN' THEN 'No PAN recorded' ELSE r.letter END
            USING HINT = 'BAD_RATE';
    END LOOP;

    -- A letter that suppliers' PANs use can't be removed.
    FOR r IN SELECT t.letter FROM public.tds_rates t
             WHERE NOT EXISTS (SELECT 1 FROM _tds_wanted w WHERE w.letter = t.letter) LOOP
        SELECT count(*) INTO v_used FROM public.suppliers WHERE substr(pan_number, 4, 1) = r.letter;
        IF v_used > 0 THEN
            RAISE EXCEPTION '% % as their PAN''s 4th letter — change their PAN first.',
                v_used, CASE WHEN v_used = 1 THEN 'supplier has ' ELSE 'suppliers have ' END || r.letter
                USING HINT = 'LETTER_IN_USE';
        END IF;
    END LOOP;

    SELECT coalesce(jsonb_agg(jsonb_build_object('letter', coalesce(w.letter, t.letter),
                                                 'old_rate', t.rate, 'new_rate', w.rate)
                              ORDER BY coalesce(w.letter, t.letter) = 'NO_PAN', coalesce(w.letter, t.letter)), '[]'::jsonb)
    INTO   v_changes
    FROM   _tds_wanted w
    FULL JOIN public.tds_rates t ON t.letter = w.letter
    WHERE  w.rate IS DISTINCT FROM t.rate;

    IF jsonb_array_length(v_changes) = 0 THEN
        RAISE EXCEPTION 'Nothing has changed.' USING HINT = 'NO_CHANGE';
    END IF;

    DELETE FROM public.tds_rates t WHERE NOT EXISTS (SELECT 1 FROM _tds_wanted w WHERE w.letter = t.letter);
    INSERT INTO public.tds_rates (letter, rate)
    SELECT letter, rate FROM _tds_wanted
    ON CONFLICT (letter) DO UPDATE SET rate = excluded.rate, updated_at = now()
        WHERE public.tds_rates.rate IS DISTINCT FROM excluded.rate;

    SELECT name INTO v_name FROM public.users WHERE id = auth.uid();
    INSERT INTO public.tds_rate_changes (changes, reason, performed_by, performed_by_name)
    VALUES (v_changes, v_reason, auth.uid(), v_name);
END;
$$;

-- ── Supplier change history ─────────────────────────────────────────────────────────────────
-- PAN, TDS default and credit-day changes, newest first, with the performer's name (finance can't
-- read exec profiles). Credit days have no reason.
CREATE FUNCTION public.get_supplier_change_history(p_supplier_id uuid)
    RETURNS TABLE(performed_at timestamptz, performed_by_name text, field text, old_value jsonb, new_value jsonb, reason text)
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
BEGIN
    IF NOT (public.is_maintenance_exec() OR public.is_finance()) THEN
        RAISE EXCEPTION 'Only finance and maintenance executives can see a supplier''s change history.' USING ERRCODE = '42501';
    END IF;
    RETURN QUERY
    SELECT a.performed_at, u.name, f.field, a.old_data -> f.field, a.new_data -> f.field, a.new_data ->> 'reason'
    FROM   public.audit_logs a
    CROSS JOIN LATERAL unnest(a.changed_fields) AS f(field)
    LEFT JOIN public.users u ON u.id = a.performed_by
    WHERE  a.table_name = 'suppliers' AND a.record_id = p_supplier_id
      AND  f.field IN ('pan_number', 'tds_default', 'payment_terms_days')
    ORDER  BY a.performed_at DESC, f.field;
END;
$$;

REVOKE ALL ON FUNCTION public.set_supplier_pan(uuid, jsonb)             FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.set_supplier_tds_default(uuid, jsonb)     FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.save_tds_rates(jsonb)                     FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.get_supplier_change_history(uuid)         FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_supplier_pan(uuid, jsonb)          TO authenticated;
GRANT EXECUTE ON FUNCTION public.set_supplier_tds_default(uuid, jsonb)  TO authenticated;
GRANT EXECUTE ON FUNCTION public.save_tds_rates(jsonb)                  TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_supplier_change_history(uuid)      TO authenticated;

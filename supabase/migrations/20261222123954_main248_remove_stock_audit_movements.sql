-- MAIN-248 (2 of 2), shipped with the new screens: the review screen's "During audit" column
-- is replaced by Late entries, so stock_audit_movements has no reader left. The Complete
-- refusal signs quantities with a minus sign, as the screens do, and says "removed".

DROP FUNCTION public.stock_audit_movements(uuid);

CREATE OR REPLACE FUNCTION public.audit_signed_qty(p numeric)
RETURNS text
    LANGUAGE sql IMMUTABLE
    AS $$ SELECT CASE WHEN p > 0 THEN '+' WHEN p < 0 THEN '−' ELSE '' END || trim_scale(abs(p))::text $$;

CREATE OR REPLACE FUNCTION public.audit_late_changed_message(p_audit_id uuid)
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
               string_agg(format('%s · PRT-%s was %s, %s',
                                 e->>'reference', e->>'part_code',
                                 public.audit_signed_qty((e->>'quantity_taken')::numeric),
                                 CASE WHEN (e->>'quantity_now')::numeric = 0 THEN 'now removed'
                                      ELSE 'now ' || public.audit_signed_qty((e->>'quantity_now')::numeric) END), '; '))
    END
    FROM c
$$;

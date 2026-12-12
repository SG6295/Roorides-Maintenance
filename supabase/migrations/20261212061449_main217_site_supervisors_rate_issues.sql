-- MAIN-217: any supervisor of a ticket's site (and super admin) rates its Done issues;
-- the database records who rated; rating the last issue closes the ticket whoever rates it.

-- 1. Who rated. Not a foreign key, name snapshotted (supervisors cannot read other users),
--    like every other "performed_by" in the schema. Nullable for the prod→staging seed.
ALTER TABLE public.issues
    ADD COLUMN IF NOT EXISTS rated_by uuid,
    ADD COLUMN IF NOT EXISTS rated_by_name text;

-- 2. The rating rules.
CREATE OR REPLACE FUNCTION public.guard_issue_rating()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
    v_uid     uuid := auth.uid();
    v_role    text;
    v_name    text;
    v_site    text;
    v_changed boolean;
    v_rating_keys text[] := ARRAY['rating', 'rating_remarks', 'rated_at', 'rated_by', 'rated_by_name'];
BEGIN
    -- Service-role writes (the prod→staging seed, migrations) pass.
    IF v_uid IS NULL THEN
        RETURN NEW;
    END IF;

    SELECT u.role, u.name INTO v_role, v_name FROM users u WHERE u.id = v_uid;

    -- A supervisor may change nothing on an issue but its rating and comment.
    IF v_role = 'supervisor'
       AND (to_jsonb(NEW) - v_rating_keys) IS DISTINCT FROM (to_jsonb(OLD) - v_rating_keys) THEN
        RAISE EXCEPTION 'Supervisors can only rate an issue.'
            USING HINT = 'SUPERVISOR_RATING_ONLY';
    END IF;

    v_changed := NEW.rating IS DISTINCT FROM OLD.rating
              OR NEW.rating_remarks IS DISTINCT FROM OLD.rating_remarks;

    IF NOT v_changed THEN
        -- Who rated and when are stamped here only; nobody sets them by hand.
        NEW.rated_at      := OLD.rated_at;
        NEW.rated_by      := OLD.rated_by;
        NEW.rated_by_name := OLD.rated_by_name;
        RETURN NEW;
    END IF;

    SELECT t.site INTO v_site FROM tickets t WHERE t.id = NEW.ticket_id;

    IF NOT (
        v_role = 'super_admin'
        OR (v_role = 'supervisor' AND EXISTS (
                SELECT 1 FROM user_sites us JOIN sites s ON s.id = us.site_id
                WHERE us.user_id = v_uid AND s.name = v_site))
    ) THEN
        RAISE EXCEPTION 'Only a supervisor of this site can rate this issue.'
            USING HINT = 'RATING_NOT_ALLOWED';
    END IF;

    IF NEW.status IS DISTINCT FROM 'Done' OR OLD.status IS DISTINCT FROM 'Done' THEN
        RAISE EXCEPTION 'Issue % can be rated once it is Done.', OLD.issue_number
            USING HINT = 'RATING_NOT_DONE';
    END IF;

    IF NEW.rating IS NULL THEN
        RAISE EXCEPTION 'A rating can be changed but not removed.'
            USING HINT = 'RATING_REQUIRED';
    END IF;

    -- issues.rated_at is timestamp without time zone holding UTC.
    NEW.rated_at      := now() AT TIME ZONE 'UTC';
    NEW.rated_by      := v_uid;
    NEW.rated_by_name := v_name;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_issue_rating ON public.issues;
CREATE TRIGGER trg_guard_issue_rating
    BEFORE UPDATE ON public.issues
    FOR EACH ROW EXECUTE FUNCTION public.guard_issue_rating();

-- 3. Rating the last issue closes the ticket whoever rates it. Run as invoker, the close was
--    refused silently by RLS for any supervisor but the ticket's creator.
ALTER FUNCTION public.update_ticket_status_on_issue_change() SECURITY DEFINER;
ALTER FUNCTION public.update_ticket_status_on_issue_change() SET search_path TO 'public';

-- 4. Existing ratings: the rater from the change history (all 23 on prod are found there).
UPDATE public.issues i
SET    rated_by = lg.performed_by,
       rated_by_name = u.name
FROM   (
    SELECT DISTINCT ON (al.new_data->>'id') al.new_data->>'id' AS issue_id, al.performed_by
    FROM   public.audit_logs al
    WHERE  al.table_name = 'issues'
      AND  al.new_data->>'rating' IS NOT NULL
      AND  (al.old_data->>'rating') IS DISTINCT FROM (al.new_data->>'rating')
    ORDER  BY al.new_data->>'id', al.performed_at DESC
) lg
LEFT JOIN public.users u ON u.id = lg.performed_by
WHERE  i.id::text = lg.issue_id
  AND  i.rating IS NOT NULL
  AND  i.rated_by IS NULL;

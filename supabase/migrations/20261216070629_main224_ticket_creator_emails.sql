-- MAIN-224: the Tickets export's "Email Address of Creator" for every role that may export.
--
-- The export looked the creators up in public.users, which finance may read only for
-- mechanics and electricians, so finance's file would have had a blank email on every
-- ticket a supervisor or exec raised. This gives exactly those emails, and nothing more:
-- only to exec, super_admin and finance, and only for people who raised a ticket.
-- Returns { "<user id>": "<email>", ... } as one jsonb.

CREATE OR REPLACE FUNCTION public.get_ticket_creator_emails(p_user_ids uuid[])
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $$
BEGIN
    IF NOT (public.is_maintenance_exec() OR public.is_finance()) THEN
        RAISE EXCEPTION 'Only maintenance, super admin and finance can export tickets.'
            USING HINT = 'EXPORT_NOT_ALLOWED', ERRCODE = '42501';
    END IF;

    RETURN coalesce((
        SELECT jsonb_object_agg(u.id, u.email)
        FROM   public.users u
        WHERE  u.id = ANY (p_user_ids)
          AND  EXISTS (SELECT 1 FROM public.tickets t WHERE t.created_by_user_id = u.id)
    ), '{}'::jsonb);
END;
$$;

COMMENT ON FUNCTION public.get_ticket_creator_emails(uuid[]) IS
    'MAIN-224: ticket creators'' emails for the Tickets export (exec, super_admin, finance; only people who raised a ticket).';

REVOKE ALL ON FUNCTION public.get_ticket_creator_emails(uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_ticket_creator_emails(uuid[]) TO authenticated;

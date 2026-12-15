-- MAIN-227: row-level checks on issues, tickets and job_cards run once per request, not once per row.
--
-- Each helper below used to be called for every row a query read (is_maintenance_exec(),
-- is_finance(), has_labour_on_job_card(), and the supervisor's site lookup), which was most
-- of the time of every list on these tables: 0.37 s of each 1,000-row Feedback Report batch
-- for an exec. Wrapped as a scalar subquery — (SELECT f()) — the planner runs it once per
-- statement. Per-row lookups become one array, read once.
--
-- Who can see or change which row is unchanged: every policy keeps its name, command and
-- meaning (changed in place with ALTER POLICY). Checked on staging for 42 users (every supervisor,
-- exec, finance, super admin and three technicians) over issues / tickets / job_cards read
-- directly, the Tickets, Issues, Job Cards and Labour lists, the Feedback Report and
-- Feedback pending: 259,264 row ids, 0 differences.
--
-- Left as they were: the INSERT policies (they check the one new row) and the three that
-- already ran once ("Finance view job cards", "Maintenance exec sees all tickets",
-- "Maintenance exec updates tickets" — uncorrelated EXISTS, planned as an InitPlan).
--
-- `site = ANY ((SELECT f())::text[])`: without the cast, `= ANY (SELECT …)` is read as a
-- subquery returning arrays.

-- A supervisor's site names (empty for anyone else), read once per request.
-- Definer, like is_maintenance_exec(): the caller can read only their own users / user_sites
-- rows and every site, so this returns exactly what the old in-policy subqueries saw.
CREATE OR REPLACE FUNCTION public.rls_supervisor_site_names()
RETURNS text[] LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT coalesce(array_agg(s.name), '{}')
    FROM   public.user_sites us
    JOIN   public.sites s ON s.id = us.site_id
    WHERE  us.user_id = auth.uid()
      AND  EXISTS (SELECT 1 FROM public.users u WHERE u.id = auth.uid() AND u.role = 'supervisor');
$$;

-- The job cards the caller has labour on (has_labour_on_job_card() for every card at once).
CREATE OR REPLACE FUNCTION public.rls_labour_job_card_ids()
RETURNS uuid[] LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT coalesce(array_agg(DISTINCT i.job_card_id), '{}')
    FROM   public.issue_labour il
    JOIN   public.issues i ON i.id = il.issue_id
    WHERE  il.technician_id = auth.uid()
      AND  i.job_card_id IS NOT NULL;
$$;

REVOKE ALL ON FUNCTION public.rls_supervisor_site_names() FROM public, anon;
REVOKE ALL ON FUNCTION public.rls_labour_job_card_ids()   FROM public, anon;
GRANT EXECUTE ON FUNCTION public.rls_supervisor_site_names() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.rls_labour_job_card_ids()   TO authenticated, service_role;

-- issues --------------------------------------------------------------------------------
ALTER POLICY "Execs manage issues" ON public.issues
    USING ((SELECT public.is_maintenance_exec()));

ALTER POLICY "Finance view issues" ON public.issues
    USING ((SELECT public.is_finance()));

ALTER POLICY "Supervisors view site issues" ON public.issues
    USING (ticket_id IN (SELECT t.id FROM public.tickets t
                         WHERE t.site = ANY ((SELECT public.rls_supervisor_site_names())::text[])));

ALTER POLICY "Supervisors update own ratings" ON public.issues
    USING (ticket_id IN (SELECT t.id FROM public.tickets t
                         WHERE t.site = ANY ((SELECT public.rls_supervisor_site_names())::text[])));

ALTER POLICY "Technicians view issues on cards with their labour" ON public.issues
    USING (job_card_id = ANY ((SELECT public.rls_labour_job_card_ids())::uuid[]));

ALTER POLICY "Mechanics view issues on assigned cards" ON public.issues
    USING (job_card_id IN (SELECT jc.id FROM public.job_cards jc
                           WHERE jc.assigned_mechanic_id = (SELECT auth.uid())));

ALTER POLICY "Mechanics update issues on assigned cards" ON public.issues
    USING (job_card_id IN (SELECT jc.id FROM public.job_cards jc
                           WHERE jc.assigned_mechanic_id = (SELECT auth.uid())));

-- tickets -------------------------------------------------------------------------------
ALTER POLICY "Execs can see all tickets" ON public.tickets
    USING ((SELECT public.is_maintenance_exec()));

ALTER POLICY "Execs can update tickets" ON public.tickets
    USING ((SELECT public.is_maintenance_exec()));

ALTER POLICY "Finance view tickets" ON public.tickets
    USING ((SELECT public.is_finance()));

ALTER POLICY "Supervisors see own site tickets" ON public.tickets
    USING (site = ANY ((SELECT public.rls_supervisor_site_names())::text[]));

-- job_cards -----------------------------------------------------------------------------
ALTER POLICY "Execs manage job cards" ON public.job_cards
    USING ((SELECT public.is_maintenance_exec()));

ALTER POLICY "Mechanics view assigned cards" ON public.job_cards
    USING (assigned_mechanic_id = (SELECT auth.uid()) OR (SELECT public.is_maintenance_exec()));

ALTER POLICY "Mechanics update assigned cards" ON public.job_cards
    USING (assigned_mechanic_id = (SELECT auth.uid()));

ALTER POLICY "Technicians view cards with their labour" ON public.job_cards
    USING (id = ANY ((SELECT public.rls_labour_job_card_ids())::uuid[]));

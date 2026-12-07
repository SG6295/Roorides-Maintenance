-- MAIN-179: Reconcile balance on a person's Advances to repay statement.
--
-- Finance could reconcile a supplier's balance against Tally, but not the balance of the
-- people the company repays for advances (advance_people()). A person's reconciliation
-- works like a supplier's: the balance confirmed as of a date is entered, the app's own
-- figure up to the end of that IST day (or now) is frozen, and the difference is the
-- adjustment — a line on the person's statement, per company, reversible with a reason.

-- ── 1. The table ────────────────────────────────────────────────────────────────

CREATE TABLE public.advance_ledger_adjustments (
    id                uuid DEFAULT gen_random_uuid() NOT NULL PRIMARY KEY,
    person            text NOT NULL,
    company           text DEFAULT 'nvs_travels'::text NOT NULL,
    as_of             date NOT NULL,
    confirmed_against text NOT NULL,
    system_balance    numeric(12,2) NOT NULL,
    confirmed_balance numeric(12,2) NOT NULL,
    amount            numeric(12,2) GENERATED ALWAYS AS ((confirmed_balance - system_balance)) STORED,
    reason            text NOT NULL,
    created_by        uuid REFERENCES public.users(id),
    created_at        timestamp with time zone DEFAULT now() NOT NULL,
    status            text DEFAULT 'Active'::text NOT NULL,
    reversed_at       timestamp with time zone,
    reversed_by       uuid REFERENCES public.users(id),
    reverse_reason    text,
    CONSTRAINT advance_ledger_adjustments_person_check CHECK ((person = ANY (public.advance_people()))),
    CONSTRAINT advance_ledger_adjustments_company_check CHECK ((company = ANY (ARRAY['nvs_travels'::text, 'nvs_travel_solutions'::text]))),
    CONSTRAINT advance_ledger_adjustments_source_check CHECK ((confirmed_against = ANY (ARRAY['Tally'::text, 'Person''s statement'::text]))),
    CONSTRAINT advance_ledger_adjustments_reason_check CHECK ((NULLIF(btrim(reason), ''::text) IS NOT NULL)),
    CONSTRAINT advance_ledger_adjustments_status_check CHECK ((status = ANY (ARRAY['Active'::text, 'Reversed'::text]))),
    CONSTRAINT advance_ledger_adjustments_reverse_reason_check CHECK (((status = 'Active'::text) OR ((reversed_at IS NOT NULL) AND (NULLIF(btrim(reverse_reason), ''::text) IS NOT NULL))))
);

COMMENT ON TABLE public.advance_ledger_adjustments IS
    'MAIN-179: reconciliations of a person''s Advances to repay balance, per company. Written only by reconcile_advance_balance / reverse_advance_adjustment.';

CREATE INDEX advance_ledger_adjustments_person_idx ON public.advance_ledger_adjustments USING btree (person, company, as_of);

ALTER TABLE public.advance_ledger_adjustments ENABLE ROW LEVEL SECURITY;

-- SELECT only: every write goes through the functions below.
CREATE POLICY "Exec and finance read advance adjustments" ON public.advance_ledger_adjustments
    FOR SELECT USING ((public.is_maintenance_exec() OR public.is_finance()));

-- ── 2. The person's ledger lines, now with adjustments ──────────────────────────

CREATE OR REPLACE FUNCTION public.advance_ledger_lines() RETURNS TABLE(person text, company text, entry_at timestamp with time zone, line_id uuid, kind text, amount numeric, counts boolean, due_date date, invoice_no text, job_card_number integer, batch_number integer, detail jsonb)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  with active_links as (
      select l.*, r.paid_on, r.amount as using_paid, r.created_at as using_created_at
      from   public.advance_repayment_links l
      join   public.advance_repayments r on r.id = l.repayment_id and r.status = 'Active'
  ),
  inv_paid as (
      select al.invoice_id as iid, sum(al.amount) as paid
      from   active_links al where al.invoice_id is not null group by al.invoice_id
  ),
  adv_used as (
      select al.advance_id as aid, sum(al.amount) as used,
             jsonb_agg(jsonb_build_object('repayment_id', al.repayment_id, 'paid_on', al.paid_on,
                                          'amount', al.amount, 'adjustment_only', al.using_paid = 0)
                       order by al.using_created_at, al.repayment_id) as used_in
      from   active_links al where al.advance_id is not null group by al.advance_id
  ),
  rep_links as (
      select l.repayment_id as rid,
             jsonb_agg(jsonb_build_object('invoice_id', l.invoice_id, 'invoice_no', oi.invoice_no,
                                          'job_card_number', jc.job_card_number, 'batch_number', bs.batch_number,
                                          'purchase_invoice_number', pi.purchase_number, 'purchase_invoice_kind', pi.kind,
                                          'supplier', s.entity_name, 'supplier_number', s.supplier_number, 'amount', l.amount)
                       order by l.created_at, l.id) filter (where l.invoice_id is not null) as paid_against,
             jsonb_agg(jsonb_build_object('advance_id', l.advance_id, 'paid_on', ar.paid_on, 'amount', l.amount)
                       order by l.created_at, l.id) filter (where l.advance_id is not null) as advances_used
      from   public.advance_repayment_links l
      left join public.outsource_invoices oi on oi.id = l.invoice_id
      left join public.job_cards         jc on jc.id = oi.job_card_id
      left join public.batch_services    bs on bs.id = oi.batch_service_id
      left join public.purchase_invoices pi on pi.id = oi.purchase_invoice_id
      left join public.suppliers         s  on s.id  = coalesce(jc.supplier_id, bs.supplier_id, pi.supplier_id)
      left join public.advance_repayments ar on ar.id = l.advance_id
      group  by l.repayment_id
  )
  select oi.paid_by, oi.company, coalesce(oi.accepted_at, oi.updated_at), oi.id, 'advance',
         oi.advance_amount, true, public.invoice_submitted_day(oi),
         oi.invoice_no, jc.job_card_number, bs.batch_number,
         jsonb_build_object(
             'supplier', s.entity_name, 'supplier_number', s.supplier_number, 'supplier_id', s.id,
             'approved', oi.approved_amount, 'to_supplier', oi.approved_amount - oi.advance_amount,
             'purchase_invoice_id', oi.purchase_invoice_id,
             'purchase_invoice_number', pi.purchase_number,
             'purchase_invoice_kind', pi.kind)
         || jsonb_build_object(
             'paid',      coalesce(ip.paid, 0),
             'still_due', oi.advance_amount - coalesce(ip.paid, 0))
  from   public.outsource_invoices oi
  left join public.job_cards         jc on jc.id = oi.job_card_id
  left join public.batch_services    bs on bs.id = oi.batch_service_id
  left join public.purchase_invoices pi on pi.id = oi.purchase_invoice_id
  left join public.suppliers         s  on s.id  = coalesce(jc.supplier_id, bs.supplier_id, pi.supplier_id)
  left join inv_paid ip on ip.iid = oi.id
  where  oi.finance_payment_status in ('Accepted', 'GST reconciled & closed', 'GST not applicable & closed')
    and  (bs.id is null or bs.status = 'Active')
    and  oi.advance_amount > 0
    and  oi.paid_by = any(public.advance_people())

  union all

  select r.person, r.company, r.created_at, r.id,
         case when r.status = 'Cancelled' then 'cancelled'
              when r.is_advance          then 'advance_paid'
              else 'repayment' end,
         -r.amount, r.status = 'Active', null, null, null, null,
         jsonb_build_object(
             'paid_on', r.paid_on, 'payment_method', r.payment_method, 'bank', r.bank, 'utr', r.utr,
             'recorded_by', ru.name, 'cancelled_at', r.cancelled_at,
             'cancelled_by', cu.name, 'cancel_reason', r.cancel_reason)
         || jsonb_build_object(
             'amount',        r.amount,
             'is_advance',    r.is_advance,
             'paid_against',  coalesce(rl.paid_against, '[]'::jsonb),
             'advances_used', coalesce(rl.advances_used, '[]'::jsonb),
             'used',          coalesce(au.used, 0),
             'left',          case when r.is_advance then r.amount - coalesce(au.used, 0) end,
             'used_in',       coalesce(au.used_in, '[]'::jsonb))
  from   public.advance_repayments r
  left join public.users ru on ru.id = r.recorded_by
  left join public.users cu on cu.id = r.cancelled_by
  left join rep_links rl on rl.rid = r.id
  left join adv_used  au on au.aid = r.id

  union all

  -- MAIN-179: a reconciliation adjustment, at the end of its as-of day or when it was
  -- posted, whichever is earlier — as on a supplier's statement.
  select a.person, a.company, least(public.end_of_ist_day(a.as_of), a.created_at), a.id,
         case when a.status = 'Reversed' then 'reversed' else 'adjustment' end,
         a.amount, a.status = 'Active', a.as_of, null, null, null,
         jsonb_build_object(
             'as_of', a.as_of, 'confirmed_against', a.confirmed_against,
             'system_balance', a.system_balance, 'confirmed_balance', a.confirmed_balance,
             'reason', a.reason, 'created_by', u.name, 'created_at', a.created_at,
             'reversed_at', a.reversed_at, 'reversed_by', ru.name, 'reverse_reason', a.reverse_reason)
  from   public.advance_ledger_adjustments a
  left join public.users u  on u.id  = a.created_by
  left join public.users ru on ru.id = a.reversed_by
$$;

-- ── 3. Open items: an adjustment that raises what is owed is an item of its own ──
-- The return types gain a column, so the functions are dropped and recreated.

DROP FUNCTION public.get_advance_open_items(text, text);
DROP FUNCTION public.get_advance_balances(text);
DROP FUNCTION public.advance_open_items(date);

CREATE FUNCTION public.advance_open_items(p_today date) RETURNS TABLE(person text, company text, line_id uuid, kind text, entry_at timestamp with time zone, due_date date, run_date date, amount numeric, remaining numeric, bucket text, invoice_no text, job_card_number integer, batch_number integer, supplier text)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  with lines as (
      select * from public.advance_ledger_lines() where counts
  ),
  -- `amount` is what the item asks for, `open` what its own repayments leave of it.
  items as (
      select l.person, l.company, l.line_id, l.kind, l.entry_at, l.due_date,
             l.amount, greatest(0, (l.detail->>'still_due')::numeric) as open,
             l.invoice_no, l.job_card_number, l.batch_number,
             -- MAIN-196: "SUP-5 · Name", the code beside the name.
             coalesce('SUP-' || (l.detail->>'supplier_number') || ' · ', '') || (l.detail->>'supplier') as supplier
      from   lines l
      where  l.kind = 'advance'
      union all
      select l.person, l.company, l.line_id, l.kind, l.entry_at, l.due_date,
             l.amount, l.amount,
             null, null, null, null
      from   lines l
      where  l.kind = 'adjustment' and l.amount > 0
  ),
  -- Credit tied to no advance: repayments, money given ahead and adjustments that lower
  -- what is owed, less what repayments paid against advances still on the ledger.
  credit as (
      select l.person, l.company,
             coalesce(-sum(l.amount) filter (where l.amount < 0), 0)
             - coalesce(sum((l.detail->>'paid')::numeric) filter (where l.kind = 'advance'), 0) as total
      from   lines l
      group  by l.person, l.company
  ),
  ranked as (
      select i.*, sum(i.open) over (partition by i.person, i.company
                                    order by i.due_date, i.entry_at, i.line_id) as cum
      from   items i
      where  i.open > 0
  ),
  open_items as (
      select r.*, greatest(0, least(r.open, r.cum - greatest(coalesce(c.total, 0), 0))) as remaining
      from   ranked r
      left join credit c on c.person = r.person and c.company = r.company
  )
  select o.person, o.company, o.line_id, o.kind, o.entry_at, o.due_date, public.payment_run_for(o.due_date),
         o.amount, o.remaining, public.ledger_bucket(o.due_date, p_today),
         o.invoice_no, o.job_card_number, o.batch_number, o.supplier
  from   open_items o
  where  o.remaining > 0
$$;

REVOKE ALL ON FUNCTION public.advance_open_items(date) FROM PUBLIC, anon, authenticated;
GRANT ALL ON FUNCTION public.advance_open_items(date) TO service_role;

CREATE FUNCTION public.get_advance_open_items(p_company text, p_person text) RETURNS TABLE(line_id uuid, kind text, entry_at timestamp with time zone, due_date date, run_date date, amount numeric, remaining numeric, bucket text, invoice_no text, job_card_number integer, batch_number integer, supplier text)
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
#variable_conflict use_column
BEGIN
    IF NOT (public.is_maintenance_exec() OR public.is_finance()) THEN
        RAISE EXCEPTION 'Only finance and maintenance executives can see the supplier ledger.' USING ERRCODE = '42501';
    END IF;
    PERFORM public.assert_ledger_company(p_company);

    RETURN QUERY
    SELECT o.line_id, o.kind, o.entry_at, o.due_date, o.run_date, o.amount, o.remaining, o.bucket,
           o.invoice_no, o.job_card_number, o.batch_number, o.supplier
    FROM   public.advance_open_items((now() AT TIME ZONE 'Asia/Kolkata')::date) o
    WHERE  o.person = p_person AND o.company = p_company
    ORDER  BY o.due_date, o.entry_at;
END;
$$;

REVOKE ALL ON FUNCTION public.get_advance_open_items(text, text) FROM PUBLIC, anon;
GRANT ALL ON FUNCTION public.get_advance_open_items(text, text) TO authenticated, service_role;

CREATE FUNCTION public.get_advance_balances(p_company text) RETURNS TABLE(person text, owed numeric, overdue numeric, due_this_wednesday numeric, due_next_wednesday numeric, later numeric, last_repaid_on date, last_reconciled_on date)
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
#variable_conflict use_column
DECLARE
    v_today date := (now() AT TIME ZONE 'Asia/Kolkata')::date;
BEGIN
    IF NOT (public.is_maintenance_exec() OR public.is_finance()) THEN
        RAISE EXCEPTION 'Only finance and maintenance executives can see the supplier ledger.' USING ERRCODE = '42501';
    END IF;
    PERFORM public.assert_ledger_company(p_company);

    RETURN QUERY
    WITH people(person, ord) AS (
        SELECT * FROM unnest(public.advance_people()) WITH ORDINALITY
    ),
    bal AS (
        SELECT l.person AS p, sum(l.amount) FILTER (WHERE l.counts) AS total
        FROM   public.advance_ledger_lines() l
        WHERE  l.company = p_company
        GROUP  BY l.person
    ),
    open_items AS (
        SELECT o.person AS p,
               sum(o.remaining) FILTER (WHERE o.bucket = 'overdue')        AS overdue,
               sum(o.remaining) FILTER (WHERE o.bucket = 'this_wednesday') AS this_wed,
               sum(o.remaining) FILTER (WHERE o.bucket = 'next_wednesday') AS next_wed,
               sum(o.remaining) FILTER (WHERE o.bucket = 'later')          AS later
        FROM   public.advance_open_items(v_today) o
        WHERE  o.company = p_company
        GROUP  BY o.person
    )
    SELECT pe.person, coalesce(bal.total, 0),
           coalesce(oi.overdue, 0), coalesce(oi.this_wed, 0), coalesce(oi.next_wed, 0), coalesce(oi.later, 0),
           (SELECT max(r.paid_on) FROM public.advance_repayments r
            WHERE r.person = pe.person AND r.company = p_company AND r.status = 'Active'),
           (SELECT max(a.as_of) FROM public.advance_ledger_adjustments a
            WHERE a.person = pe.person AND a.company = p_company AND a.status = 'Active')
    FROM   people pe
    LEFT JOIN bal        ON bal.p = pe.person
    LEFT JOIN open_items oi ON oi.p = pe.person
    ORDER  BY pe.ord;
END;
$$;

REVOKE ALL ON FUNCTION public.get_advance_balances(text) FROM PUBLIC, anon;
GRANT ALL ON FUNCTION public.get_advance_balances(text) TO authenticated, service_role;

-- ── 4. Reconcile and reverse ────────────────────────────────────────────────────

-- p_reconciliation: { company, as_of, confirmed_against, confirmed_balance, reason }.
-- confirmed_balance is what the company owes the person; negative when the person holds
-- company money. It travels as jsonb so the signature never needs another parameter.
CREATE FUNCTION public.reconcile_advance_balance(p_person text, p_reconciliation jsonb) RETURNS uuid
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
    v_company   text    := p_reconciliation->>'company';
    v_as_of     date    := nullif(p_reconciliation->>'as_of', '')::date;
    v_source    text    := p_reconciliation->>'confirmed_against';
    v_confirmed numeric := nullif(p_reconciliation->>'confirmed_balance', '')::numeric;
    v_reason    text    := btrim(coalesce(p_reconciliation->>'reason', ''));
    v_system    numeric;
    v_id        uuid;
BEGIN
    PERFORM public.assert_ledger_writer();
    PERFORM public.assert_ledger_company(v_company);

    IF p_person IS NULL OR NOT (p_person = ANY (public.advance_people())) THEN
        RAISE EXCEPTION 'Choose whose balance is being reconciled.';
    END IF;
    IF v_as_of IS NULL OR v_as_of > (now() AT TIME ZONE 'Asia/Kolkata')::date THEN
        RAISE EXCEPTION 'Choose a date that is not in the future.';
    END IF;
    IF v_source IS NULL OR v_source NOT IN ('Tally', 'Person''s statement') THEN
        RAISE EXCEPTION 'Choose what the balance was confirmed against.';
    END IF;
    IF v_confirmed IS NULL OR v_confirmed <> round(v_confirmed, 2) THEN
        RAISE EXCEPTION 'Enter the confirmed balance, with at most two decimals.';
    END IF;
    IF v_reason = '' THEN
        RAISE EXCEPTION 'Give a reason.';
    END IF;

    -- The same lock a repayment takes, so the frozen figure cannot miss one being recorded.
    PERFORM pg_advisory_xact_lock(hashtext('advance_repayments:' || p_person || ':' || v_company));

    SELECT coalesce(sum(l.amount), 0) INTO v_system
    FROM   public.advance_ledger_lines() l
    WHERE  l.person = p_person
      AND  l.company = v_company
      AND  l.counts
      AND  l.entry_at <= least(public.end_of_ist_day(v_as_of), now());

    INSERT INTO public.advance_ledger_adjustments
        (person, company, as_of, confirmed_against, system_balance, confirmed_balance, reason, created_by)
    VALUES (p_person, v_company, v_as_of, v_source, v_system, v_confirmed, v_reason, auth.uid())
    RETURNING id INTO v_id;

    RETURN v_id;
END;
$$;

REVOKE ALL ON FUNCTION public.reconcile_advance_balance(text, jsonb) FROM PUBLIC, anon;
GRANT ALL ON FUNCTION public.reconcile_advance_balance(text, jsonb) TO authenticated, service_role;

CREATE FUNCTION public.reverse_advance_adjustment(p_adjustment_id uuid, p_reason text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
    v_status text;
BEGIN
    PERFORM public.assert_ledger_writer();

    IF nullif(btrim(p_reason), '') IS NULL THEN
        RAISE EXCEPTION 'Give a reason for reversing this adjustment.';
    END IF;

    SELECT status INTO v_status FROM public.advance_ledger_adjustments WHERE id = p_adjustment_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Adjustment not found.';
    END IF;
    IF v_status = 'Reversed' THEN
        RAISE EXCEPTION 'This adjustment is already reversed.';
    END IF;

    UPDATE public.advance_ledger_adjustments
    SET    status         = 'Reversed',
           reversed_at    = now(),
           reversed_by    = auth.uid(),
           reverse_reason = btrim(p_reason)
    WHERE  id = p_adjustment_id;
END;
$$;

REVOKE ALL ON FUNCTION public.reverse_advance_adjustment(uuid, text) FROM PUBLIC, anon;
GRANT ALL ON FUNCTION public.reverse_advance_adjustment(uuid, text) TO authenticated, service_role;

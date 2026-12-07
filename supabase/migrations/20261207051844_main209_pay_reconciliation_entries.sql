-- MAIN-209: Pay or use a reconciliation entry in Record payment and Record repayment.
--
-- A reconciliation adjustment (a supplier's, or since MAIN-179 a person's) could not be
-- ticked in Record payment / Record repayment: one the company owes could only be paid as
-- an "advance", and one in the company's favour could not be chosen against an invoice.
-- Now a payment's links have a third target, the adjustment: one that raised what the
-- company owes is paid like an invoice (payable / paid / still_due), one that lowered it is
-- used like an advance paid ahead (used / left / used_in). Which it is follows from the
-- adjustment's sign. The ids travel in the lists p_payment already carries (`invoices`,
-- `advances_used`), so no function gains a parameter. Balances do not change.

-- ── 1. The links' third target ──────────────────────────────────────────────────

ALTER TABLE public.supplier_payment_links
    ADD COLUMN adjustment_id uuid REFERENCES public.supplier_ledger_adjustments(id);
ALTER TABLE public.supplier_payment_links
    DROP CONSTRAINT supplier_payment_links_one_target_check,
    ADD CONSTRAINT supplier_payment_links_one_target_check CHECK ((num_nonnulls(invoice_id, advance_id, adjustment_id) = 1));
CREATE INDEX supplier_payment_links_adjustment_idx ON public.supplier_payment_links USING btree (adjustment_id) WHERE (adjustment_id IS NOT NULL);
CREATE UNIQUE INDEX supplier_payment_links_adjustment_key ON public.supplier_payment_links USING btree (payment_id, adjustment_id) WHERE (adjustment_id IS NOT NULL);
COMMENT ON COLUMN public.supplier_payment_links.adjustment_id IS
    'MAIN-209: the reconciliation adjustment this payment paid (one that raised what the company owes) or used (one that lowered it).';

ALTER TABLE public.advance_repayment_links
    ADD COLUMN adjustment_id uuid REFERENCES public.advance_ledger_adjustments(id);
ALTER TABLE public.advance_repayment_links
    DROP CONSTRAINT advance_repayment_links_one_target_check,
    ADD CONSTRAINT advance_repayment_links_one_target_check CHECK ((num_nonnulls(invoice_id, advance_id, adjustment_id) = 1));
CREATE INDEX advance_repayment_links_adjustment_idx ON public.advance_repayment_links USING btree (adjustment_id) WHERE (adjustment_id IS NOT NULL);
CREATE UNIQUE INDEX advance_repayment_links_adjustment_key ON public.advance_repayment_links USING btree (repayment_id, adjustment_id) WHERE (adjustment_id IS NOT NULL);
COMMENT ON COLUMN public.advance_repayment_links.adjustment_id IS
    'MAIN-209: the reconciliation adjustment this repayment paid (one that raised what the company owes) or used (one that lowered it).';

-- How an error names what a payment was ticked against: an invoice, or a reconciliation.
CREATE FUNCTION public.ledger_item_ref(p_id uuid) RETURNS text
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  select coalesce(
      public.ledger_invoice_ref(p_id),
      (select 'the reconciliation of ' || to_char(a.as_of, 'FMDD Mon YYYY') from public.supplier_ledger_adjustments a where a.id = p_id),
      (select 'the reconciliation of ' || to_char(a.as_of, 'FMDD Mon YYYY') from public.advance_ledger_adjustments a where a.id = p_id),
      'an entry')
$$;
REVOKE ALL ON FUNCTION public.ledger_item_ref(uuid) FROM PUBLIC, anon;
GRANT ALL ON FUNCTION public.ledger_item_ref(uuid) TO authenticated, service_role;

-- ── 2. Ledger lines: what is paid, due, used and left of each adjustment ─────────

CREATE OR REPLACE FUNCTION public.supplier_ledger_lines()
 RETURNS TABLE(supplier_id uuid, company text, entry_at timestamp with time zone, seq integer, line_id uuid, kind text, amount numeric, counts boolean, due_date date, invoice_id uuid, invoice_no text, job_card_number integer, batch_number integer, detail jsonb)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  with inv as (
      select oi.*,
             coalesce(jc.supplier_id, bs.supplier_id, pi.supplier_id) as sup_id,
             public.invoice_submitted_day(oi)               as submitted_day,
             coalesce(oi.accepted_at, oi.updated_at)        as entered_at,
             oi.paid_by = any(public.advance_people()) as by_person,
             jc.job_card_number, bs.batch_number,
             pi.kind as purchase_invoice_kind,
             pi.purchase_number as purchase_invoice_number
      from   public.outsource_invoices oi
      left join public.job_cards         jc on jc.id = oi.job_card_id
      left join public.batch_services    bs on bs.id = oi.batch_service_id
      left join public.purchase_invoices pi on pi.id = oi.purchase_invoice_id
      where  oi.finance_payment_status in ('Accepted', 'GST reconciled & closed', 'GST not applicable & closed')
        and  (bs.id is null or bs.status = 'Active')
  ),
  active_links as (
      select l.*, p.paid_on, p.amount_paid as using_paid, p.created_at as using_created_at
      from   public.supplier_payment_links l
      join   public.supplier_payments p on p.id = l.payment_id and p.status = 'Active'
  ),
  inv_paid as (
      select al.invoice_id as iid, sum(al.amount) as paid
      from   active_links al where al.invoice_id is not null group by al.invoice_id
  ),
  adv_used as (
      select al.advance_id as aid, sum(al.amount) as used,
             jsonb_agg(jsonb_build_object('payment_id', al.payment_id, 'paid_on', al.paid_on,
                                          'amount', al.amount, 'adjustment_only', al.using_paid = 0)
                       order by al.using_created_at, al.payment_id) as used_in
      from   active_links al where al.advance_id is not null group by al.advance_id
  ),
  -- MAIN-209: what active payments paid of, or used from, each reconciliation adjustment.
  adj_links as (
      select al.adjustment_id as jid, sum(al.amount) as tied,
             jsonb_agg(jsonb_build_object('payment_id', al.payment_id, 'paid_on', al.paid_on,
                                          'amount', al.amount, 'adjustment_only', al.using_paid = 0)
                       order by al.using_created_at, al.payment_id) as used_in
      from   active_links al where al.adjustment_id is not null group by al.adjustment_id
  ),
  pay_links as (
      select l.payment_id as pid,
             jsonb_agg(jsonb_build_object('invoice_id', l.invoice_id, 'invoice_no', oi.invoice_no,
                                          'job_card_number', jc.job_card_number, 'batch_number', bs.batch_number,
                                          'purchase_invoice_number', pi.purchase_number, 'purchase_invoice_kind', pi.kind,
                                          'adjustment_id', l.adjustment_id, 'as_of', ja.as_of,
                                          'amount', l.amount)
                       order by l.created_at, l.id) filter (where l.invoice_id is not null or ja.amount > 0) as paid_against,
             jsonb_agg(jsonb_build_object('advance_id', l.advance_id, 'paid_on', ap.paid_on,
                                          'adjustment_id', l.adjustment_id, 'as_of', ja.as_of, 'amount', l.amount)
                       order by l.created_at, l.id) filter (where l.advance_id is not null or ja.amount < 0) as advances_used
      from   public.supplier_payment_links l
      left join public.outsource_invoices oi on oi.id = l.invoice_id
      left join public.job_cards         jc on jc.id = oi.job_card_id
      left join public.batch_services    bs on bs.id = oi.batch_service_id
      left join public.purchase_invoices pi on pi.id = oi.purchase_invoice_id
      left join public.supplier_payments ap on ap.id = l.advance_id
      left join public.supplier_ledger_adjustments ja on ja.id = l.adjustment_id
      group  by l.payment_id
  )
  select inv.sup_id, inv.company, inv.entered_at, 1, inv.id, 'invoice',
         inv.approved_amount, true,
         inv.submitted_day + coalesce(s.payment_terms_days, 0),
         inv.id, inv.invoice_no, inv.job_card_number, inv.batch_number,
         jsonb_build_object(
             'finance_status',  inv.finance_payment_status,
             'submitted_on',    inv.submitted_day,
             'paid_by',         inv.paid_by,
             'advance',         inv.advance_amount,
             'to_supplier',     inv.approved_amount - inv.advance_amount,
             'advance_by_person', inv.by_person,
             'purchase_invoice_id', inv.purchase_invoice_id,
             'purchase_invoice_number', inv.purchase_invoice_number,
             'purchase_invoice_kind', inv.purchase_invoice_kind)
         || jsonb_build_object(
             'payable',   coalesce(inv.approved_amount, 0) - coalesce(inv.advance_amount, 0),
             'paid',      coalesce(ip.paid, 0),
             'still_due', coalesce(inv.approved_amount, 0) - coalesce(inv.advance_amount, 0) - coalesce(ip.paid, 0))
  from   inv join public.suppliers s on s.id = inv.sup_id
  left join inv_paid ip on ip.iid = inv.id

  union all

  select inv.sup_id, inv.company, inv.entered_at, 2, inv.id, 'advance',
         -inv.advance_amount, true, null,
         inv.id, inv.invoice_no, inv.job_card_number, inv.batch_number,
         jsonb_build_object('paid_by', inv.paid_by, 'advance_by_person', inv.by_person,
                            'purchase_invoice_id', inv.purchase_invoice_id,
                            'purchase_invoice_number', inv.purchase_invoice_number,
                            'purchase_invoice_kind', inv.purchase_invoice_kind)
  from   inv
  where  inv.advance_amount > 0

  union all

  select p.supplier_id, p.company, p.created_at, 3, p.id,
         case when p.status = 'Cancelled' then 'cancelled'
              when p.is_advance          then 'advance_paid'
              else 'payment' end,
         -(p.amount_paid + p.tds_amount),
         p.status = 'Active',
         null, null, null, null, null,
         jsonb_build_object(
             'paid_on', p.paid_on, 'amount_paid', p.amount_paid, 'tds_amount', p.tds_amount,
             'payment_method', p.payment_method, 'bank', p.bank, 'utr', p.utr,
             'recorded_by', ru.name, 'cancelled_at', p.cancelled_at,
             'cancelled_by', cu.name, 'cancel_reason', p.cancel_reason)
         || jsonb_build_object(
             'is_advance',    p.is_advance,
             'paid_against',  coalesce(pl.paid_against, '[]'::jsonb),
             'advances_used', coalesce(pl.advances_used, '[]'::jsonb),
             'used',          coalesce(au.used, 0),
             'left',          case when p.is_advance then p.amount_paid + p.tds_amount - coalesce(au.used, 0) end,
             'used_in',       coalesce(au.used_in, '[]'::jsonb))
  from   public.supplier_payments p
  left join public.users ru on ru.id = p.recorded_by
  left join public.users cu on cu.id = p.cancelled_by
  left join pay_links pl on pl.pid = p.id
  left join adv_used  au on au.aid = p.id

  union all

  select a.supplier_id, a.company, least(public.end_of_ist_day(a.as_of), a.created_at), 4, a.id,
         case when a.status = 'Reversed' then 'reversed' else 'adjustment' end,
         a.amount, a.status = 'Active', a.as_of, null, null, null, null,
         jsonb_build_object(
             'as_of', a.as_of, 'confirmed_against', a.confirmed_against,
             'system_balance', a.system_balance, 'confirmed_balance', a.confirmed_balance,
             'reason', a.reason, 'created_by', u.name, 'created_at', a.created_at,
             'reversed_at', a.reversed_at, 'reversed_by', ru.name, 'reverse_reason', a.reverse_reason)
         || case when a.status = 'Active' and a.amount > 0 then jsonb_build_object(
                     'payable',   a.amount,
                     'paid',      coalesce(jl.tied, 0),
                     'still_due', a.amount - coalesce(jl.tied, 0),
                     'paid_in',   coalesce(jl.used_in, '[]'::jsonb))
                 when a.status = 'Active' and a.amount < 0 then jsonb_build_object(
                     'used',    coalesce(jl.tied, 0),
                     'left',    -a.amount - coalesce(jl.tied, 0),
                     'used_in', coalesce(jl.used_in, '[]'::jsonb))
                 else '{}'::jsonb end
  from   public.supplier_ledger_adjustments a
  left join public.users u  on u.id  = a.created_by
  left join public.users ru on ru.id = a.reversed_by
  left join adj_links jl on jl.jid = a.id
$function$;

CREATE OR REPLACE FUNCTION public.advance_ledger_lines()
 RETURNS TABLE(person text, company text, entry_at timestamp with time zone, line_id uuid, kind text, amount numeric, counts boolean, due_date date, invoice_no text, job_card_number integer, batch_number integer, detail jsonb)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
  -- MAIN-209: what active repayments paid of, or used from, each reconciliation adjustment.
  adj_links as (
      select al.adjustment_id as jid, sum(al.amount) as tied,
             jsonb_agg(jsonb_build_object('repayment_id', al.repayment_id, 'paid_on', al.paid_on,
                                          'amount', al.amount, 'adjustment_only', al.using_paid = 0)
                       order by al.using_created_at, al.repayment_id) as used_in
      from   active_links al where al.adjustment_id is not null group by al.adjustment_id
  ),
  rep_links as (
      select l.repayment_id as rid,
             jsonb_agg(jsonb_build_object('invoice_id', l.invoice_id, 'invoice_no', oi.invoice_no,
                                          'job_card_number', jc.job_card_number, 'batch_number', bs.batch_number,
                                          'purchase_invoice_number', pi.purchase_number, 'purchase_invoice_kind', pi.kind,
                                          'supplier', s.entity_name, 'supplier_number', s.supplier_number,
                                          'adjustment_id', l.adjustment_id, 'as_of', ja.as_of, 'amount', l.amount)
                       order by l.created_at, l.id) filter (where l.invoice_id is not null or ja.amount > 0) as paid_against,
             jsonb_agg(jsonb_build_object('advance_id', l.advance_id, 'paid_on', ar.paid_on,
                                          'adjustment_id', l.adjustment_id, 'as_of', ja.as_of, 'amount', l.amount)
                       order by l.created_at, l.id) filter (where l.advance_id is not null or ja.amount < 0) as advances_used
      from   public.advance_repayment_links l
      left join public.outsource_invoices oi on oi.id = l.invoice_id
      left join public.job_cards         jc on jc.id = oi.job_card_id
      left join public.batch_services    bs on bs.id = oi.batch_service_id
      left join public.purchase_invoices pi on pi.id = oi.purchase_invoice_id
      left join public.suppliers         s  on s.id  = coalesce(jc.supplier_id, bs.supplier_id, pi.supplier_id)
      left join public.advance_repayments ar on ar.id = l.advance_id
      left join public.advance_ledger_adjustments ja on ja.id = l.adjustment_id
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
         || case when a.status = 'Active' and a.amount > 0 then jsonb_build_object(
                     'payable',   a.amount,
                     'paid',      coalesce(jl.tied, 0),
                     'still_due', a.amount - coalesce(jl.tied, 0),
                     'paid_in',   coalesce(jl.used_in, '[]'::jsonb))
                 when a.status = 'Active' and a.amount < 0 then jsonb_build_object(
                     'used',    coalesce(jl.tied, 0),
                     'left',    -a.amount - coalesce(jl.tied, 0),
                     'used_in', coalesce(jl.used_in, '[]'::jsonb))
                 else '{}'::jsonb end
  from   public.advance_ledger_adjustments a
  left join public.users u  on u.id  = a.created_by
  left join public.users ru on ru.id = a.reversed_by
  left join adj_links jl on jl.jid = a.id
$function$;


-- ── 3. Open items count each adjustment after its own payments ──────────────────

CREATE OR REPLACE FUNCTION public.supplier_open_items(p_today date)
 RETURNS TABLE(supplier_id uuid, company text, line_id uuid, kind text, entry_at timestamp with time zone, due_date date, run_date date, amount numeric, remaining numeric, bucket text, invoice_no text, job_card_number integer, batch_number integer)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  with lines as (
      select * from public.supplier_ledger_lines() where counts
  ),
  -- `amount` is what the item asks for (an invoice's approved − advance), `open` what its
  -- own payments leave of it.
  items as (
      select l.supplier_id, l.company, l.line_id, l.kind, l.entry_at, l.due_date,
             (l.detail->>'payable')::numeric as amount,
             greatest(0, (l.detail->>'still_due')::numeric) as open,
             l.invoice_no, l.job_card_number, l.batch_number
      from   lines l
      where  l.kind = 'invoice'
      union all
      select l.supplier_id, l.company, l.line_id, l.kind, l.entry_at, l.due_date,
             l.amount, greatest(0, (l.detail->>'still_due')::numeric),
             l.invoice_no, l.job_card_number, l.batch_number
      from   lines l
      where  l.kind = 'adjustment' and l.amount > 0
  ),
  -- Credit tied to no invoice: payments and negative adjustments, less what payments paid
  -- against invoices still on the ledger. An invoice's own advance is netted in `payable`.
  credit as (
      select l.supplier_id, l.company,
             coalesce(-sum(l.amount) filter (where l.amount < 0 and l.kind <> 'advance'), 0)
             - coalesce(sum((l.detail->>'paid')::numeric) filter (where l.kind in ('invoice', 'adjustment')), 0) as total
      from   lines l
      group  by l.supplier_id, l.company
  ),
  ranked as (
      select i.*, sum(i.open) over (partition by i.supplier_id, i.company
                                    order by i.due_date, i.entry_at, i.line_id) as cum
      from   items i
      where  i.open > 0
  ),
  open_items as (
      select r.*, greatest(0, least(r.open, r.cum - greatest(coalesce(c.total, 0), 0))) as remaining
      from   ranked r
      left join credit c on c.supplier_id = r.supplier_id and c.company = r.company
  )
  select o.supplier_id, o.company, o.line_id, o.kind, o.entry_at, o.due_date,
         public.payment_run_for(o.due_date), o.amount, o.remaining,
         public.ledger_bucket(o.due_date, p_today),
         o.invoice_no, o.job_card_number, o.batch_number
  from   open_items o
  where  o.remaining > 0
$function$;

CREATE OR REPLACE FUNCTION public.advance_open_items(p_today date)
 RETURNS TABLE(person text, company text, line_id uuid, kind text, entry_at timestamp with time zone, due_date date, run_date date, amount numeric, remaining numeric, bucket text, invoice_no text, job_card_number integer, batch_number integer, supplier text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
             l.amount, greatest(0, (l.detail->>'still_due')::numeric),
             null, null, null, null
      from   lines l
      where  l.kind = 'adjustment' and l.amount > 0
  ),
  -- Credit tied to no advance: repayments, money given ahead and adjustments that lower
  -- what is owed, less what repayments paid against advances still on the ledger.
  credit as (
      select l.person, l.company,
             coalesce(-sum(l.amount) filter (where l.amount < 0), 0)
             - coalesce(sum((l.detail->>'paid')::numeric) filter (where l.kind in ('advance', 'adjustment')), 0) as total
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
$function$;


-- ── 4. What Record payment / Record repayment offer ─────────────────────────────

CREATE OR REPLACE FUNCTION public.get_supplier_payment_choices(p_company text, p_supplier_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
    v_today date := (now() AT TIME ZONE 'Asia/Kolkata')::date;
    v_inv   jsonb;
    v_adv   jsonb;
BEGIN
    IF NOT (public.is_maintenance_exec() OR public.is_finance()) THEN
        RAISE EXCEPTION 'Only finance and maintenance executives can see the supplier ledger.' USING ERRCODE = '42501';
    END IF;
    PERFORM public.assert_ledger_company(p_company);

    SELECT coalesce(jsonb_agg(jsonb_build_object(
               'invoice_id', l.line_id, 'invoice_no', l.invoice_no,
               'job_card_number', l.job_card_number, 'batch_number', l.batch_number,
               'purchase_invoice_id', l.detail->'purchase_invoice_id',
               'purchase_invoice_number', l.detail->'purchase_invoice_number',
               'purchase_invoice_kind', l.detail->'purchase_invoice_kind',
               'kind', l.kind, 'as_of', l.detail->'as_of', 'confirmed_against', l.detail->'confirmed_against', 'reason', l.detail->'reason',
               'approved', l.amount, 'advance', l.detail->'advance', 'paid_by', l.detail->'paid_by',
               'advance_by_person', l.detail->'advance_by_person',
               'payable', l.detail->'payable', 'paid', l.detail->'paid', 'still_due', l.detail->'still_due',
               'due_date', l.due_date, 'run_date', public.payment_run_for(l.due_date),
               'bucket', public.ledger_bucket(l.due_date, v_today))
             ORDER BY l.due_date, l.entry_at, l.line_id), '[]'::jsonb)
    INTO   v_inv
    FROM   public.supplier_ledger_lines() l
    WHERE  l.supplier_id = p_supplier_id AND l.company = p_company
      AND  l.kind IN ('invoice', 'adjustment') AND l.counts AND (l.detail->>'still_due')::numeric > 0;

    SELECT coalesce(jsonb_agg(jsonb_build_object(
               'id', l.line_id, 'paid_on', l.detail->'paid_on', 'amount', -l.amount,
               'kind', l.kind, 'as_of', l.detail->'as_of', 'confirmed_against', l.detail->'confirmed_against', 'reason', l.detail->'reason',
               'used', l.detail->'used', 'left', l.detail->'left',
               'payment_method', l.detail->'payment_method', 'bank', l.detail->'bank', 'utr', l.detail->'utr')
             ORDER BY l.entry_at, l.line_id), '[]'::jsonb)
    INTO   v_adv
    FROM   public.supplier_ledger_lines() l
    WHERE  l.supplier_id = p_supplier_id AND l.company = p_company
      AND  (l.kind = 'advance_paid' OR (l.kind = 'adjustment' AND l.counts)) AND (l.detail->>'left')::numeric > 0;

    RETURN jsonb_build_object('invoices', v_inv, 'advances', v_adv);
END;
$function$;

CREATE OR REPLACE FUNCTION public.get_advance_repayment_choices(p_company text, p_person text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
    v_today date := (now() AT TIME ZONE 'Asia/Kolkata')::date;
    v_inv   jsonb;
    v_adv   jsonb;
BEGIN
    IF NOT (public.is_maintenance_exec() OR public.is_finance()) THEN
        RAISE EXCEPTION 'Only finance and maintenance executives can see the supplier ledger.' USING ERRCODE = '42501';
    END IF;
    PERFORM public.assert_ledger_company(p_company);

    SELECT coalesce(jsonb_agg(jsonb_build_object(
               'invoice_id', l.line_id, 'invoice_no', l.invoice_no,
               'job_card_number', l.job_card_number, 'batch_number', l.batch_number,
               'purchase_invoice_id', l.detail->'purchase_invoice_id',
               'purchase_invoice_number', l.detail->'purchase_invoice_number',
               'purchase_invoice_kind', l.detail->'purchase_invoice_kind',
               'supplier', l.detail->'supplier', 'supplier_number', l.detail->'supplier_number', 'approved', l.detail->'approved',
               'kind', l.kind, 'as_of', l.detail->'as_of', 'confirmed_against', l.detail->'confirmed_against', 'reason', l.detail->'reason',
               'payable', l.amount, 'paid', l.detail->'paid', 'still_due', l.detail->'still_due',
               'due_date', l.due_date, 'run_date', public.payment_run_for(l.due_date),
               'bucket', public.ledger_bucket(l.due_date, v_today))
             ORDER BY l.due_date, l.entry_at, l.line_id), '[]'::jsonb)
    INTO   v_inv
    FROM   public.advance_ledger_lines() l
    WHERE  l.person = p_person AND l.company = p_company
      AND  l.kind IN ('advance', 'adjustment') AND l.counts AND (l.detail->>'still_due')::numeric > 0;

    SELECT coalesce(jsonb_agg(jsonb_build_object(
               'id', l.line_id, 'paid_on', l.detail->'paid_on', 'amount', -l.amount,
               'kind', l.kind, 'as_of', l.detail->'as_of', 'confirmed_against', l.detail->'confirmed_against', 'reason', l.detail->'reason',
               'used', l.detail->'used', 'left', l.detail->'left',
               'payment_method', l.detail->'payment_method', 'bank', l.detail->'bank', 'utr', l.detail->'utr')
             ORDER BY l.entry_at, l.line_id), '[]'::jsonb)
    INTO   v_adv
    FROM   public.advance_ledger_lines() l
    WHERE  l.person = p_person AND l.company = p_company
      AND  (l.kind = 'advance_paid' OR (l.kind = 'adjustment' AND l.counts)) AND (l.detail->>'left')::numeric > 0;

    RETURN jsonb_build_object('invoices', v_inv, 'advances', v_adv);
END;
$function$;


-- ── 5. Recording: an id in `invoices` / `advances_used` may be an adjustment's ──

CREATE OR REPLACE FUNCTION public.record_supplier_payment(p_supplier_id uuid, p_payment jsonb)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
    v_amount   numeric := coalesce(nullif(p_payment->>'amount_paid', '')::numeric, 0);
    v_tds      numeric := coalesce(nullif(p_payment->>'tds_amount', '')::numeric, 0);
    v_paid_on  date    := nullif(p_payment->>'paid_on', '')::date;
    v_method   text    := nullif(p_payment->>'payment_method', '');
    v_company  text    := nullif(p_payment->>'company', '');
    v_is_adv   boolean := coalesce(nullif(p_payment->>'is_advance', '')::boolean, false);
    v_invoices jsonb   := coalesce(p_payment->'invoices', '[]'::jsonb);
    v_advances jsonb   := coalesce(p_payment->'advances_used', '[]'::jsonb);
    v_open     jsonb;
    v_inv_total numeric := 0;
    v_adv_total numeric := 0;
    v_due      numeric;
    v_left     numeric;
    v_id       uuid;
    r          record;
BEGIN
    PERFORM public.assert_ledger_writer();
    PERFORM public.assert_ledger_company(v_company);

    PERFORM 1 FROM public.suppliers WHERE id = p_supplier_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Supplier not found.';
    END IF;

    IF jsonb_typeof(v_invoices) <> 'array' OR jsonb_typeof(v_advances) <> 'array' THEN
        RAISE EXCEPTION 'Invoices and advances must be sent as lists.';
    END IF;
    IF v_amount <> round(v_amount, 2) OR v_tds <> round(v_tds, 2) THEN
        RAISE EXCEPTION 'Amounts can have at most two decimals.';
    END IF;
    IF v_amount < 0 OR v_tds < 0 THEN
        RAISE EXCEPTION 'Amounts cannot be negative.';
    END IF;
    IF v_paid_on IS NULL THEN
        RAISE EXCEPTION 'Enter the date the payment was made.';
    END IF;
    -- India time: the server's date is still yesterday until 05:30 IST.
    IF v_paid_on > (now() AT TIME ZONE 'Asia/Kolkata')::date THEN
        RAISE EXCEPTION 'The payment date cannot be in the future.';
    END IF;

    IF v_is_adv THEN
        IF jsonb_array_length(v_invoices) > 0 OR jsonb_array_length(v_advances) > 0 THEN
            RAISE EXCEPTION 'An advance is paid ahead of the bill, so it covers no invoice and uses no other advance.';
        END IF;
        IF v_amount + v_tds <= 0 THEN
            RAISE EXCEPTION 'Enter a paid value or a TDS amount.';
        END IF;
    ELSE
        IF jsonb_array_length(v_invoices) = 0 THEN
            RAISE EXCEPTION 'Choose the invoices this payment covers, or record it as an advance.'
                USING HINT = 'INVOICES_REQUIRED';
        END IF;
        IF (SELECT count(DISTINCT e->>'invoice_id') FROM jsonb_array_elements(v_invoices) e) <> jsonb_array_length(v_invoices)
           OR (SELECT count(DISTINCT e->>'id') FROM jsonb_array_elements(v_advances) e) <> jsonb_array_length(v_advances) THEN
            RAISE EXCEPTION 'An invoice or advance is listed twice.';
        END IF;

        -- Lock the invoices before reading what is due on them, so finance can't move one
        -- off Accepted mid-save (guard_paid_invoice_status reads these links).
        PERFORM 1 FROM public.outsource_invoices
        WHERE  id IN (SELECT (e->>'invoice_id')::uuid FROM jsonb_array_elements(v_invoices) e)
        ORDER  BY id FOR UPDATE;
        -- And the advances, so one can't be cancelled while it is being used.
        PERFORM 1 FROM public.supplier_payments
        WHERE  id IN (SELECT (e->>'id')::uuid FROM jsonb_array_elements(v_advances) e)
        ORDER  BY id FOR UPDATE;
        -- MAIN-209: and the reconciliation adjustments, so one can't be reversed mid-save.
        PERFORM 1 FROM public.supplier_ledger_adjustments
        WHERE  id IN (SELECT (e->>'invoice_id')::uuid FROM jsonb_array_elements(v_invoices) e
                      UNION SELECT (e->>'id')::uuid FROM jsonb_array_elements(v_advances) e)
        ORDER  BY id FOR UPDATE;

        SELECT coalesce(jsonb_object_agg(l.line_id::text, l.detail), '{}'::jsonb) INTO v_open
        FROM   public.supplier_ledger_lines() l
        WHERE  l.supplier_id = p_supplier_id AND l.company = v_company
          AND  (   (l.kind = 'invoice' AND l.counts)
                OR (l.kind = 'advance_paid')
                OR (l.kind = 'adjustment' AND l.counts));

        FOR r IN SELECT (e->>'invoice_id')::uuid AS id, nullif(e->>'amount', '')::numeric AS amount
                 FROM jsonb_array_elements(v_invoices) e
        LOOP
            IF r.amount IS NULL OR r.amount <= 0 OR r.amount <> round(r.amount, 2) THEN
                RAISE EXCEPTION 'Enter the amount paid against %, with at most two decimals.', public.ledger_item_ref(r.id);
            END IF;
            v_due := (v_open -> r.id::text ->> 'still_due')::numeric;
            IF v_due IS NULL OR (v_open -> r.id::text ->> 'payable') IS NULL THEN
                RAISE EXCEPTION '% is not open on this supplier''s ledger for this company — finance may not have accepted it yet.', public.ledger_item_ref(r.id)
                    USING HINT = 'INVOICE_NOT_OPEN';
            END IF;
            IF r.amount > v_due THEN
                RAISE EXCEPTION 'Only % is still due on % — the rest would be an overpayment. Record extra money separately as an advance.',
                    public.ledger_rupees(v_due), public.ledger_item_ref(r.id)
                    USING HINT = 'OVERPAYMENT';
            END IF;
            v_inv_total := v_inv_total + r.amount;
        END LOOP;

        FOR r IN SELECT (e->>'id')::uuid AS id, nullif(e->>'amount', '')::numeric AS amount
                 FROM jsonb_array_elements(v_advances) e
        LOOP
            IF r.amount IS NULL OR r.amount <= 0 OR r.amount <> round(r.amount, 2) THEN
                RAISE EXCEPTION 'Enter how much of the advance to use, with at most two decimals.';
            END IF;
            v_left := (v_open -> r.id::text ->> 'left')::numeric;
            IF v_left IS NULL THEN
                RAISE EXCEPTION 'That advance is not one of this supplier''s unadjusted advances for this company.'
                    USING HINT = 'ADVANCE_NOT_OPEN';
            END IF;
            IF r.amount > v_left THEN
                RAISE EXCEPTION 'Only % of % is left.',
                    public.ledger_rupees(v_left),
                    CASE WHEN (v_open -> r.id::text ->> 'as_of') IS NOT NULL
                         THEN 'the reconciliation of ' || to_char((v_open -> r.id::text ->> 'as_of')::date, 'FMDD Mon YYYY')
                         ELSE 'the advance paid on ' || to_char((v_open -> r.id::text ->> 'paid_on')::date, 'FMDD Mon YYYY') END
                    USING HINT = 'ADVANCE_OVERUSED';
            END IF;
            v_adv_total := v_adv_total + r.amount;
        END LOOP;

        IF v_inv_total <> v_amount + v_tds + v_adv_total THEN
            RAISE EXCEPTION 'The invoices chosen come to %, but paid value, TDS and advances used come to %.',
                public.ledger_rupees(v_inv_total), public.ledger_rupees(v_amount + v_tds + v_adv_total)
                USING HINT = 'AMOUNTS_DONT_ADD_UP';
        END IF;
    END IF;

    IF v_amount > 0 THEN
        IF v_method IS NULL THEN
            RAISE EXCEPTION 'Choose the payment method.';
        END IF;
        IF v_method <> 'Cash' AND (nullif(p_payment->>'bank', '') IS NULL OR nullif(btrim(p_payment->>'utr'), '') IS NULL) THEN
            RAISE EXCEPTION 'Bank and UTR are required for every method except Cash.';
        END IF;
    ELSE
        v_method := NULL;   -- nothing paid out: an "Advance adjusted" entry, or TDS only
    END IF;

    INSERT INTO public.supplier_payments
        (supplier_id, company, paid_on, amount_paid, tds_amount, ledger, payment_method, bank, utr, recorded_by, is_advance)
    VALUES (
        p_supplier_id, v_company, v_paid_on, v_amount, v_tds, 'Bill accounted', v_method,
        CASE WHEN v_method IS NULL OR v_method = 'Cash' THEN NULL ELSE p_payment->>'bank' END,
        CASE WHEN v_method IS NULL OR v_method = 'Cash' THEN NULL ELSE btrim(p_payment->>'utr') END,
        auth.uid(), v_is_adv
    )
    RETURNING id INTO v_id;

    -- MAIN-209: an id that is a reconciliation adjustment's is linked as one — paid when it
    -- came in `invoices`, used when it came in `advances_used` (v_open has already held
    -- each to its own list: only one that is owed has still_due, only one in credit has left).
    INSERT INTO public.supplier_payment_links (payment_id, invoice_id, adjustment_id, amount)
    SELECT v_id,
           CASE WHEN a.id IS NULL THEN (e->>'invoice_id')::uuid END, a.id, (e->>'amount')::numeric
    FROM   jsonb_array_elements(v_invoices) WITH ORDINALITY AS t(e, n)
    LEFT JOIN public.supplier_ledger_adjustments a ON a.id = (e->>'invoice_id')::uuid
    ORDER  BY n;

    INSERT INTO public.supplier_payment_links (payment_id, advance_id, adjustment_id, amount)
    SELECT v_id,
           CASE WHEN a.id IS NULL THEN (e->>'id')::uuid END, a.id, (e->>'amount')::numeric
    FROM   jsonb_array_elements(v_advances) WITH ORDINALITY AS t(e, n)
    LEFT JOIN public.supplier_ledger_adjustments a ON a.id = (e->>'id')::uuid
    ORDER  BY n;

    RETURN v_id;
END;
$function$;

CREATE OR REPLACE FUNCTION public.record_advance_repayment(p_person text, p_payment jsonb)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
    v_amount   numeric := coalesce(nullif(p_payment->>'amount', '')::numeric, 0);
    v_paid_on  date    := nullif(p_payment->>'paid_on', '')::date;
    v_method   text    := nullif(p_payment->>'payment_method', '');
    v_company  text    := nullif(p_payment->>'company', '');
    v_is_adv   boolean := coalesce(nullif(p_payment->>'is_advance', '')::boolean, false);
    v_invoices jsonb   := coalesce(p_payment->'invoices', '[]'::jsonb);
    v_advances jsonb   := coalesce(p_payment->'advances_used', '[]'::jsonb);
    v_open     jsonb;
    v_inv_total numeric := 0;
    v_adv_total numeric := 0;
    v_due      numeric;
    v_left     numeric;
    v_id       uuid;
    r          record;
BEGIN
    PERFORM public.assert_ledger_writer();
    PERFORM public.assert_ledger_company(v_company);

    IF p_person IS NULL OR NOT (p_person = any(public.advance_people())) THEN
        RAISE EXCEPTION 'Choose who is being repaid.';
    END IF;
    -- One repayment at a time per person and company.
    PERFORM pg_advisory_xact_lock(hashtext('advance_repayments:' || p_person || ':' || v_company));

    IF jsonb_typeof(v_invoices) <> 'array' OR jsonb_typeof(v_advances) <> 'array' THEN
        RAISE EXCEPTION 'Invoices and advances must be sent as lists.';
    END IF;
    IF v_amount <> round(v_amount, 2) THEN
        RAISE EXCEPTION 'Amounts can have at most two decimals.';
    END IF;
    IF v_amount < 0 THEN
        RAISE EXCEPTION 'Amounts cannot be negative.';
    END IF;
    IF v_paid_on IS NULL THEN
        RAISE EXCEPTION 'Enter the date the repayment was made.';
    END IF;
    IF v_paid_on > (now() AT TIME ZONE 'Asia/Kolkata')::date THEN
        RAISE EXCEPTION 'The repayment date cannot be in the future.';
    END IF;

    IF v_is_adv THEN
        IF jsonb_array_length(v_invoices) > 0 OR jsonb_array_length(v_advances) > 0 THEN
            RAISE EXCEPTION 'Money given ahead of time repays no advance and uses no other money given.';
        END IF;
        IF v_amount <= 0 THEN
            RAISE EXCEPTION 'Enter the amount.';
        END IF;
    ELSE
        IF jsonb_array_length(v_invoices) = 0 THEN
            RAISE EXCEPTION 'Choose the advances this repayment covers, or record it as money given ahead of time.'
                USING HINT = 'INVOICES_REQUIRED';
        END IF;
        IF (SELECT count(DISTINCT e->>'invoice_id') FROM jsonb_array_elements(v_invoices) e) <> jsonb_array_length(v_invoices)
           OR (SELECT count(DISTINCT e->>'id') FROM jsonb_array_elements(v_advances) e) <> jsonb_array_length(v_advances) THEN
            RAISE EXCEPTION 'An invoice or advance is listed twice.';
        END IF;

        PERFORM 1 FROM public.outsource_invoices
        WHERE  id IN (SELECT (e->>'invoice_id')::uuid FROM jsonb_array_elements(v_invoices) e)
        ORDER  BY id FOR UPDATE;
        PERFORM 1 FROM public.advance_repayments
        WHERE  id IN (SELECT (e->>'id')::uuid FROM jsonb_array_elements(v_advances) e)
        ORDER  BY id FOR UPDATE;
        -- MAIN-209: and the reconciliation adjustments, so one can't be reversed mid-save.
        PERFORM 1 FROM public.advance_ledger_adjustments
        WHERE  id IN (SELECT (e->>'invoice_id')::uuid FROM jsonb_array_elements(v_invoices) e
                      UNION SELECT (e->>'id')::uuid FROM jsonb_array_elements(v_advances) e)
        ORDER  BY id FOR UPDATE;

        SELECT coalesce(jsonb_object_agg(l.line_id::text, l.detail), '{}'::jsonb) INTO v_open
        FROM   public.advance_ledger_lines() l
        WHERE  l.person = p_person AND l.company = v_company
          AND  (   (l.kind = 'advance' AND l.counts)
                OR (l.kind = 'advance_paid')
                OR (l.kind = 'adjustment' AND l.counts));

        FOR r IN SELECT (e->>'invoice_id')::uuid AS id, nullif(e->>'amount', '')::numeric AS amount
                 FROM jsonb_array_elements(v_invoices) e
        LOOP
            IF r.amount IS NULL OR r.amount <= 0 OR r.amount <> round(r.amount, 2) THEN
                RAISE EXCEPTION 'Enter the amount repaid against %, with at most two decimals.', public.ledger_item_ref(r.id);
            END IF;
            v_due := (v_open -> r.id::text ->> 'still_due')::numeric;
            IF v_due IS NULL OR coalesce(v_open -> r.id::text ->> 'approved', v_open -> r.id::text ->> 'payable') IS NULL THEN
                RAISE EXCEPTION 'The advance on % is not open on this person''s statement for this company.', public.ledger_item_ref(r.id)
                    USING HINT = 'INVOICE_NOT_OPEN';
            END IF;
            IF r.amount > v_due THEN
                RAISE EXCEPTION 'Only % is still to be repaid on % — the rest would be an overpayment. Record extra money separately as an advance.',
                    public.ledger_rupees(v_due), public.ledger_item_ref(r.id)
                    USING HINT = 'OVERPAYMENT';
            END IF;
            v_inv_total := v_inv_total + r.amount;
        END LOOP;

        FOR r IN SELECT (e->>'id')::uuid AS id, nullif(e->>'amount', '')::numeric AS amount
                 FROM jsonb_array_elements(v_advances) e
        LOOP
            IF r.amount IS NULL OR r.amount <= 0 OR r.amount <> round(r.amount, 2) THEN
                RAISE EXCEPTION 'Enter how much of the money given to use, with at most two decimals.';
            END IF;
            v_left := (v_open -> r.id::text ->> 'left')::numeric;
            IF v_left IS NULL THEN
                RAISE EXCEPTION 'That is not money given to this person ahead of time for this company.'
                    USING HINT = 'ADVANCE_NOT_OPEN';
            END IF;
            IF r.amount > v_left THEN
                RAISE EXCEPTION 'Only % of % is left.',
                    public.ledger_rupees(v_left),
                    CASE WHEN (v_open -> r.id::text ->> 'as_of') IS NOT NULL
                         THEN 'the reconciliation of ' || to_char((v_open -> r.id::text ->> 'as_of')::date, 'FMDD Mon YYYY')
                         ELSE 'the money given on ' || to_char((v_open -> r.id::text ->> 'paid_on')::date, 'FMDD Mon YYYY') END
                    USING HINT = 'ADVANCE_OVERUSED';
            END IF;
            v_adv_total := v_adv_total + r.amount;
        END LOOP;

        IF v_inv_total <> v_amount + v_adv_total THEN
            RAISE EXCEPTION 'The advances chosen come to %, but the amount and money already given come to %.',
                public.ledger_rupees(v_inv_total), public.ledger_rupees(v_amount + v_adv_total)
                USING HINT = 'AMOUNTS_DONT_ADD_UP';
        END IF;
    END IF;

    IF v_amount > 0 THEN
        IF v_method IS NULL THEN
            RAISE EXCEPTION 'Choose the payment method.';
        END IF;
        IF v_method <> 'Cash' AND (nullif(p_payment->>'bank', '') IS NULL OR nullif(btrim(p_payment->>'utr'), '') IS NULL) THEN
            RAISE EXCEPTION 'Bank and UTR are required for every method except Cash.';
        END IF;
    ELSE
        v_method := NULL;
    END IF;

    INSERT INTO public.advance_repayments (person, company, paid_on, amount, payment_method, bank, utr, recorded_by, is_advance)
    VALUES (
        p_person, v_company, v_paid_on, v_amount, v_method,
        CASE WHEN v_method IS NULL OR v_method = 'Cash' THEN NULL ELSE p_payment->>'bank' END,
        CASE WHEN v_method IS NULL OR v_method = 'Cash' THEN NULL ELSE btrim(p_payment->>'utr') END,
        auth.uid(), v_is_adv
    )
    RETURNING id INTO v_id;

    -- MAIN-209: an id that is a reconciliation adjustment's is linked as one — paid when it
    -- came in `invoices`, used when it came in `advances_used` (v_open has already held
    -- each to its own list: only one that is owed has still_due, only one in credit has left).
    INSERT INTO public.advance_repayment_links (repayment_id, invoice_id, adjustment_id, amount)
    SELECT v_id,
           CASE WHEN a.id IS NULL THEN (e->>'invoice_id')::uuid END, a.id, (e->>'amount')::numeric
    FROM   jsonb_array_elements(v_invoices) WITH ORDINALITY AS t(e, n)
    LEFT JOIN public.advance_ledger_adjustments a ON a.id = (e->>'invoice_id')::uuid
    ORDER  BY n;

    INSERT INTO public.advance_repayment_links (repayment_id, advance_id, adjustment_id, amount)
    SELECT v_id,
           CASE WHEN a.id IS NULL THEN (e->>'id')::uuid END, a.id, (e->>'amount')::numeric
    FROM   jsonb_array_elements(v_advances) WITH ORDINALITY AS t(e, n)
    LEFT JOIN public.advance_ledger_adjustments a ON a.id = (e->>'id')::uuid
    ORDER  BY n;

    RETURN v_id;
END;
$function$;


-- ── 6. An adjustment a payment covers can't be reversed ─────────────────────────

CREATE OR REPLACE FUNCTION public.reverse_ledger_adjustment(p_adjustment_id uuid, p_reason text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
    v_status text;
    v_amount numeric;
    v_hit    record;
BEGIN
    PERFORM public.assert_ledger_writer();

    IF nullif(btrim(p_reason), '') IS NULL THEN
        RAISE EXCEPTION 'Give a reason for reversing this adjustment.';
    END IF;

    SELECT status, amount INTO v_status, v_amount FROM public.supplier_ledger_adjustments WHERE id = p_adjustment_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Adjustment not found.';
    END IF;
    IF v_status = 'Reversed' THEN
        RAISE EXCEPTION 'This adjustment is already reversed.';
    END IF;

    -- MAIN-209: not while an active payment has paid it or used it.
    SELECT p.paid_on, p.amount_paid AS paid_out INTO v_hit
    FROM   public.supplier_payment_links l
    JOIN   public.supplier_payments p ON p.id = l.payment_id AND p.status = 'Active'
    WHERE  l.adjustment_id = p_adjustment_id
    ORDER  BY p.created_at
    LIMIT  1;
    IF FOUND THEN
        RAISE EXCEPTION '% in the % of % — cancel that first.',
            CASE WHEN v_amount > 0 THEN 'Paid' ELSE 'Used' END,
            CASE WHEN v_hit.paid_out > 0 THEN 'payment' ELSE 'Advance adjusted entry' END,
            to_char(v_hit.paid_on, 'FMDD Mon YYYY')
            USING HINT = 'ADJUSTMENT_PAID';
    END IF;

    UPDATE public.supplier_ledger_adjustments
    SET    status         = 'Reversed',
           reversed_at    = now(),
           reversed_by    = auth.uid(),
           reverse_reason = btrim(p_reason)
    WHERE  id = p_adjustment_id;
END;
$function$;

CREATE OR REPLACE FUNCTION public.reverse_advance_adjustment(p_adjustment_id uuid, p_reason text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
    v_status text;
    v_amount numeric;
    v_hit    record;
BEGIN
    PERFORM public.assert_ledger_writer();

    IF nullif(btrim(p_reason), '') IS NULL THEN
        RAISE EXCEPTION 'Give a reason for reversing this adjustment.';
    END IF;

    SELECT status, amount INTO v_status, v_amount FROM public.advance_ledger_adjustments WHERE id = p_adjustment_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Adjustment not found.';
    END IF;
    IF v_status = 'Reversed' THEN
        RAISE EXCEPTION 'This adjustment is already reversed.';
    END IF;

    -- MAIN-209: not while an active repayment has paid it or used it.
    SELECT p.paid_on, p.amount AS paid_out INTO v_hit
    FROM   public.advance_repayment_links l
    JOIN   public.advance_repayments p ON p.id = l.repayment_id AND p.status = 'Active'
    WHERE  l.adjustment_id = p_adjustment_id
    ORDER  BY p.created_at
    LIMIT  1;
    IF FOUND THEN
        RAISE EXCEPTION '% in the % of % — cancel that first.',
            CASE WHEN v_amount > 0 THEN 'Paid' ELSE 'Used' END,
            CASE WHEN v_hit.paid_out > 0 THEN 'repayment' ELSE 'Advance adjusted entry' END,
            to_char(v_hit.paid_on, 'FMDD Mon YYYY')
            USING HINT = 'ADJUSTMENT_PAID';
    END IF;

    UPDATE public.advance_ledger_adjustments
    SET    status         = 'Reversed',
           reversed_at    = now(),
           reversed_by    = auth.uid(),
           reverse_reason = btrim(p_reason)
    WHERE  id = p_adjustment_id;
END;
$function$;

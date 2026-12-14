-- MAIN-222 (5): a TDS reconciliation difference is due like the TDS of its month — by the 7th of
-- the month after its as-of date — rather than on the as-of date itself, so every TDS due date is a
-- 7th and the To pay tiles (overdue / due by the next 7th / later) place it correctly.

CREATE OR REPLACE FUNCTION public.tds_ledger_lines() RETURNS TABLE(company text, entry_at timestamp with time zone, seq integer, line_id uuid, kind text, amount numeric, counts boolean, due_date date, detail jsonb)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  with active_links as (
      select l.*, p.paid_on, p.challan_no
      from   public.tds_payment_links l
      join   public.tds_payments p on p.id = l.payment_id and p.status = 'Active'
  ),
  pay_links as (
      select l.payment_id as pid,
             jsonb_agg(jsonb_build_object(
                 'invoice_id', l.invoice_id, 'adjustment_id', l.adjustment_id, 'amount', l.amount,
                 'ref', public.tds_invoice_ref(oi), 'invoice_no', oi.invoice_no,
                 'supplier', s.entity_name, 'supplier_number', s.supplier_number, 'as_of', ja.as_of)
               order by l.created_at, l.id) as covered
      from   public.tds_payment_links l
      left join public.outsource_invoices oi on oi.id = l.invoice_id
      left join public.job_cards       jc on jc.id = oi.job_card_id
      left join public.batch_services  bs on bs.id = oi.batch_service_id
      left join public.suppliers       s  on s.id = coalesce(jc.supplier_id, bs.supplier_id)
      left join public.tds_ledger_adjustments ja on ja.id = l.adjustment_id
      group  by l.payment_id
  )
  select oi.company, oi.accepted_at, 1, oi.id, 'tds', oi.tds_amount, true,
         public.tds_due_date((oi.accepted_at at time zone 'Asia/Kolkata')::date),
         jsonb_build_object(
             'ref', public.tds_invoice_ref(oi), 'invoice_no', oi.invoice_no,
             'job_card_number', jc.job_card_number, 'batch_number', bs.batch_number,
             'supplier', s.entity_name, 'supplier_number', s.supplier_number,
             'pan', oi.tds_pan, 'rate', oi.tds_rate, 'labour', oi.tds_labour,
             'invoice_date', oi.date_of_activity,
             'accepted_on', (oi.accepted_at at time zone 'Asia/Kolkata')::date,
             'paid', al.payment_id is not null,
             'payment_id', al.payment_id, 'challan_no', al.challan_no, 'paid_on', al.paid_on)
  from   public.outsource_invoices oi
  left join public.job_cards      jc on jc.id = oi.job_card_id
  left join public.batch_services bs on bs.id = oi.batch_service_id
  left join public.suppliers      s  on s.id = coalesce(jc.supplier_id, bs.supplier_id)
  left join active_links al on al.invoice_id = oi.id
  where  oi.finance_payment_status in ('Accepted', 'GST reconciled & closed', 'GST not applicable & closed')
    and  oi.tds_amount > 0

  union all

  select p.company, p.created_at, 2, p.id,
         case when p.status = 'Cancelled' then 'cancelled' else 'payment' end,
         -p.amount, p.status = 'Active', null,
         jsonb_build_object(
             'challan_no', p.challan_no, 'paid_on', p.paid_on, 'amount', p.amount,
             'payment_method', p.payment_method, 'bank', p.bank, 'utr', p.utr,
             'recorded_by', ru.name, 'cancelled_at', p.cancelled_at, 'cancelled_by', cu.name,
             'cancel_reason', p.cancel_reason, 'covered', coalesce(pl.covered, '[]'::jsonb))
  from   public.tds_payments p
  left join public.users ru on ru.id = p.recorded_by
  left join public.users cu on cu.id = p.cancelled_by
  left join pay_links pl on pl.pid = p.id

  union all

  select a.company, least(public.end_of_ist_day(a.as_of), a.created_at), 3, a.id,
         case when a.status = 'Reversed' then 'reversed' else 'adjustment' end,
         a.amount, a.status = 'Active', public.tds_due_date(a.as_of),
         jsonb_build_object(
             'as_of', a.as_of, 'confirmed_against', a.confirmed_against,
             'system_balance', a.system_balance, 'confirmed_balance', a.confirmed_balance,
             'reason', a.reason, 'created_by', u.name, 'created_at', a.created_at,
             'reversed_at', a.reversed_at, 'reversed_by', ru.name, 'reverse_reason', a.reverse_reason,
             'paid', al.payment_id is not null,
             'payment_id', al.payment_id, 'challan_no', al.challan_no, 'paid_on', al.paid_on)
  from   public.tds_ledger_adjustments a
  left join public.users u  on u.id  = a.created_by
  left join public.users ru on ru.id = a.reversed_by
  left join active_links al on al.adjustment_id = a.id
$$;

-- MAIN-222 (3 of 4): the supplier ledger takes the TDS off each accepted invoice.
--
-- * supplier_ledger_lines: a "TDS deducted" line (kind tds, the invoice's id, seq 3) after the invoice
--   and its advance, for the TDS frozen on Accept; an invoice's payable / still_due / to_supplier are
--   now Approved − Advance − TDS. Payments move to seq 4, adjustments to seq 5.
-- * supplier_open_items: the TDS, like the advance, is netted in payable, not free credit.
-- * get_supplier_payment_choices: each invoice carries its tds.
-- * record_supplier_payment: a new payment carries no TDS (the box is gone); old ones keep theirs.

CREATE OR REPLACE FUNCTION public.supplier_ledger_lines() RETURNS TABLE(supplier_id uuid, company text, entry_at timestamp with time zone, seq integer, line_id uuid, kind text, amount numeric, counts boolean, due_date date, invoice_id uuid, invoice_no text, job_card_number integer, batch_number integer, detail jsonb)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  with inv as (
      select oi.*,
             coalesce(jc.supplier_id, bs.supplier_id, pi.supplier_id) as sup_id,
             public.invoice_submitted_day(oi)               as submitted_day,
             coalesce(oi.accepted_at, oi.updated_at)        as entered_at,
             oi.paid_by = any(public.advance_people()) as by_person,
             jc.job_card_number, bs.batch_number,
             pi.kind as purchase_invoice_kind,
             pi.purchase_number as purchase_invoice_number,
             coalesce(oi.tds_amount, 0) as tds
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
             'to_supplier',     inv.approved_amount - inv.advance_amount - inv.tds,
             'tds',             inv.tds,
             'advance_by_person', inv.by_person,
             'purchase_invoice_id', inv.purchase_invoice_id,
             'purchase_invoice_number', inv.purchase_invoice_number,
             'purchase_invoice_kind', inv.purchase_invoice_kind)
         || jsonb_build_object(
             'payable',   coalesce(inv.approved_amount, 0) - coalesce(inv.advance_amount, 0) - inv.tds,
             'paid',      coalesce(ip.paid, 0),
             'still_due', coalesce(inv.approved_amount, 0) - coalesce(inv.advance_amount, 0) - inv.tds - coalesce(ip.paid, 0))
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

  -- MAIN-222: the TDS kept back from the supplier, to be paid to the government.
  select inv.sup_id, inv.company, inv.entered_at, 3, inv.id, 'tds',
         -inv.tds, true, null,
         inv.id, inv.invoice_no, inv.job_card_number, inv.batch_number,
         jsonb_build_object('rate', inv.tds_rate, 'labour', inv.tds_labour, 'pan', inv.tds_pan,
                            'purchase_invoice_id', inv.purchase_invoice_id,
                            'purchase_invoice_number', inv.purchase_invoice_number,
                            'purchase_invoice_kind', inv.purchase_invoice_kind)
  from   inv
  where  inv.tds > 0

  union all

  select p.supplier_id, p.company, p.created_at, 4, p.id,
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

  select a.supplier_id, a.company, least(public.end_of_ist_day(a.as_of), a.created_at), 5, a.id,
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
$$;

CREATE OR REPLACE FUNCTION public.supplier_open_items(p_today date) RETURNS TABLE(supplier_id uuid, company text, line_id uuid, kind text, entry_at timestamp with time zone, due_date date, run_date date, amount numeric, remaining numeric, bucket text, invoice_no text, job_card_number integer, batch_number integer)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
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
  -- against invoices still on the ledger. An invoice's own advance and TDS are netted in `payable`.
  credit as (
      select l.supplier_id, l.company,
             coalesce(-sum(l.amount) filter (where l.amount < 0 and l.kind not in ('advance', 'tds')), 0)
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
$$;

CREATE OR REPLACE FUNCTION public.get_supplier_payment_choices(p_company text, p_supplier_id uuid) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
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
               'approved', l.amount, 'advance', l.detail->'advance', 'tds', l.detail->'tds', 'paid_by', l.detail->'paid_by',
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
$$;

CREATE OR REPLACE FUNCTION public.record_supplier_payment(p_supplier_id uuid, p_payment jsonb) RETURNS uuid
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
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
    -- MAIN-222: TDS is taken off each invoice when finance accepts it, so a payment carries none.
    IF v_tds <> 0 THEN
        RAISE EXCEPTION 'TDS is now taken off each invoice when finance accepts it, so a payment carries none.'
            USING HINT = 'TDS_ON_INVOICE';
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
            RAISE EXCEPTION 'Enter the paid value.';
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
            RAISE EXCEPTION 'The invoices chosen come to %, but paid value and advances used come to %.',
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
$$;

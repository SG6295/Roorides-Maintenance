-- MAIN-222 (4 of 4): TDS to pay the government — a ledger per company.
--
-- * Owed: each accepted invoice's frozen TDS (outsource_invoices.tds_amount > 0), in the invoice's
--   company, at accepted_at, due by the 7th of the month after it was accepted (IST).
-- * Paid: tds_payments (challan, date paid, method, bank, UTR), each covering whole entries through
--   tds_payment_links — a TDS entry (invoice_id) or a reconciliation difference that raised what is
--   owed (adjustment_id). Cancelled with a reason, never deleted; cancelling releases its entries.
-- * Reconciled: tds_ledger_adjustments, as on the other ledgers; reversible with a reason.
-- * Nothing here is written from the browser: SELECT policies only, writes through the functions
--   below (finance / super admin); reads through get_tds_* (exec, finance, super admin).
-- * guard_paid_invoice_status: an invoice whose TDS is in an active TDS payment can't leave Accepted.

CREATE TABLE public.tds_payments (
    id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    company        text NOT NULL DEFAULT 'nvs_travels',
    challan_no     text NOT NULL,
    paid_on        date NOT NULL,
    amount         numeric(12,2) NOT NULL,
    payment_method text NOT NULL,
    bank           text,
    utr            text,
    status         text NOT NULL DEFAULT 'Active',
    recorded_by    uuid,
    created_at     timestamptz NOT NULL DEFAULT now(),
    cancelled_at   timestamptz,
    cancelled_by   uuid,
    cancel_reason  text,
    CONSTRAINT tds_payments_company_check   CHECK (company IN ('nvs_travels', 'nvs_travel_solutions')),
    CONSTRAINT tds_payments_challan_check   CHECK (nullif(btrim(challan_no), '') IS NOT NULL),
    CONSTRAINT tds_payments_amount_check    CHECK (amount > 0),
    CONSTRAINT tds_payments_method_check    CHECK (payment_method IN ('UPI', 'NEFT', 'RTGS', 'IMPS', 'Cash')),
    CONSTRAINT tds_payments_bank_check      CHECK (bank IS NULL OR bank IN ('Union Bank of India', 'Kotak Mahindra')),
    CONSTRAINT tds_payments_bank_trail_check CHECK (payment_method = 'Cash' OR (bank IS NOT NULL AND nullif(btrim(utr), '') IS NOT NULL)),
    CONSTRAINT tds_payments_status_check    CHECK (status IN ('Active', 'Cancelled')),
    CONSTRAINT tds_payments_cancel_reason_check CHECK (status = 'Active' OR (cancelled_at IS NOT NULL AND nullif(btrim(cancel_reason), '') IS NOT NULL))
);
COMMENT ON TABLE public.tds_payments IS 'MAIN-222: TDS paid to the government (one challan). Written only by record_tds_payment / cancel_tds_payment.';

CREATE TABLE public.tds_ledger_adjustments (
    id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    company           text NOT NULL DEFAULT 'nvs_travels',
    as_of             date NOT NULL,
    confirmed_against text NOT NULL,
    system_balance    numeric(12,2) NOT NULL,
    confirmed_balance numeric(12,2) NOT NULL,
    amount            numeric(12,2) GENERATED ALWAYS AS (confirmed_balance - system_balance) STORED,
    reason            text NOT NULL,
    created_by        uuid,
    created_at        timestamptz NOT NULL DEFAULT now(),
    status            text NOT NULL DEFAULT 'Active',
    reversed_at       timestamptz,
    reversed_by       uuid,
    reverse_reason    text,
    CONSTRAINT tds_ledger_adjustments_company_check CHECK (company IN ('nvs_travels', 'nvs_travel_solutions')),
    CONSTRAINT tds_ledger_adjustments_source_check  CHECK (confirmed_against IN ('Tally', 'TRACES')),
    CONSTRAINT tds_ledger_adjustments_reason_check  CHECK (nullif(btrim(reason), '') IS NOT NULL),
    CONSTRAINT tds_ledger_adjustments_status_check  CHECK (status IN ('Active', 'Reversed')),
    CONSTRAINT tds_ledger_adjustments_reverse_reason_check CHECK (status = 'Active' OR (reversed_at IS NOT NULL AND nullif(btrim(reverse_reason), '') IS NOT NULL))
);
COMMENT ON TABLE public.tds_ledger_adjustments IS 'MAIN-222: a TDS balance confirmed against Tally or TRACES; amount = confirmed − the app''s figure. Written only by reconcile_tds_balance / reverse_tds_adjustment.';

CREATE TABLE public.tds_payment_links (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    payment_id    uuid NOT NULL REFERENCES public.tds_payments(id),
    invoice_id    uuid,   -- not a foreign key, like the other ledgers' links: history outlives the row
    adjustment_id uuid REFERENCES public.tds_ledger_adjustments(id),
    amount        numeric(12,2) NOT NULL,
    created_at    timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT tds_payment_links_one_target_check CHECK ((invoice_id IS NULL) <> (adjustment_id IS NULL)),
    CONSTRAINT tds_payment_links_amount_check     CHECK (amount > 0)
);
CREATE INDEX tds_payment_links_payment_idx    ON public.tds_payment_links (payment_id);
CREATE INDEX tds_payment_links_invoice_idx    ON public.tds_payment_links (invoice_id);
CREATE INDEX tds_payment_links_adjustment_idx ON public.tds_payment_links (adjustment_id);
COMMENT ON TABLE public.tds_payment_links IS 'MAIN-222: the whole TDS entries a TDS payment covers. A cancelled payment''s links stay and stop counting.';

ALTER TABLE public.tds_payments           ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tds_ledger_adjustments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tds_payment_links      ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Exec and finance read TDS payments" ON public.tds_payments
    FOR SELECT USING (public.is_maintenance_exec() OR public.is_finance());
CREATE POLICY "Exec and finance read TDS adjustments" ON public.tds_ledger_adjustments
    FOR SELECT USING (public.is_maintenance_exec() OR public.is_finance());
CREATE POLICY "Exec and finance read TDS payment links" ON public.tds_payment_links
    FOR SELECT USING (public.is_maintenance_exec() OR public.is_finance());

-- The 7th of the month after p_day.
CREATE FUNCTION public.tds_due_date(p_day date) RETURNS date
    LANGUAGE sql IMMUTABLE
    AS $$ SELECT (date_trunc('month', p_day) + interval '1 month' + interval '6 days')::date $$;

-- The next TDS due date on or after p_today.
CREATE FUNCTION public.tds_next_due(p_today date) RETURNS date
    LANGUAGE sql IMMUTABLE
    AS $$ SELECT CASE WHEN extract(day FROM p_today) <= 7
                      THEN (date_trunc('month', p_today) + interval '6 days')::date
                      ELSE public.tds_due_date(p_today) END $$;

-- ── The lines ───────────────────────────────────────────────────────────────────────────────
-- kind: tds (owed, the invoice's id) | payment | cancelled | adjustment | reversed.
CREATE FUNCTION public.tds_ledger_lines()
    RETURNS TABLE(company text, entry_at timestamptz, seq integer, line_id uuid, kind text, amount numeric,
                  counts boolean, due_date date, detail jsonb)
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
         a.amount, a.status = 'Active', a.as_of,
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
REVOKE ALL ON FUNCTION public.tds_ledger_lines() FROM PUBLIC, anon, authenticated;

-- Owed entries not yet in a TDS payment, earliest due first, with what remains of each after
-- credit tied to no entry (a reconciliation difference in the company's favour).
CREATE FUNCTION public.tds_open_items(p_today date)
    RETURNS TABLE(company text, line_id uuid, kind text, entry_at timestamptz, due_date date,
                  amount numeric, remaining numeric, bucket text, detail jsonb)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  with lines as (
      select * from public.tds_ledger_lines() where counts
  ),
  items as (
      select l.* from lines l
      where  (l.kind = 'tds' or (l.kind = 'adjustment' and l.amount > 0))
        and  not (l.detail->>'paid')::boolean
  ),
  credit as (
      select l.company, -sum(l.amount) as total
      from   lines l where l.kind = 'adjustment' and l.amount < 0
      group  by l.company
  ),
  ranked as (
      select i.*, sum(i.amount) over (partition by i.company order by i.due_date, i.entry_at, i.line_id) as cum
      from   items i
  )
  select r.company, r.line_id, r.kind, r.entry_at, r.due_date, r.amount,
         greatest(0, least(r.amount, r.cum - coalesce(c.total, 0))),
         case when r.due_date < p_today then 'overdue'
              when r.due_date = public.tds_next_due(p_today) then 'due_next'
              else 'later' end,
         r.detail
  from   ranked r
  left join credit c on c.company = r.company
  where  r.cum - coalesce(c.total, 0) > 0
$$;
REVOKE ALL ON FUNCTION public.tds_open_items(date) FROM PUBLIC, anon, authenticated;

-- ── Readers (exec, finance, super admin) ────────────────────────────────────────────────────
CREATE FUNCTION public.assert_tds_reader() RETURNS void
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
BEGIN
    IF NOT (public.is_maintenance_exec() OR public.is_finance()) THEN
        RAISE EXCEPTION 'Only finance and maintenance executives can see the TDS to pay.' USING ERRCODE = '42501';
    END IF;
END;
$$;

CREATE FUNCTION public.get_tds_balance(p_company text)
    RETURNS TABLE(owed numeric, overdue numeric, due_next numeric, next_due_date date, later numeric,
                  last_paid_on date, last_reconciled_on date)
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
    v_today date := (now() AT TIME ZONE 'Asia/Kolkata')::date;
BEGIN
    PERFORM public.assert_tds_reader();
    PERFORM public.assert_ledger_company(p_company);
    RETURN QUERY
    SELECT coalesce((SELECT sum(l.amount) FROM public.tds_ledger_lines() l WHERE l.company = p_company AND l.counts), 0),
           coalesce(sum(o.remaining) FILTER (WHERE o.bucket = 'overdue'), 0),
           coalesce(sum(o.remaining) FILTER (WHERE o.bucket = 'due_next'), 0),
           public.tds_next_due(v_today),
           coalesce(sum(o.remaining) FILTER (WHERE o.bucket = 'later'), 0),
           (SELECT max(p.paid_on) FROM public.tds_payments p WHERE p.company = p_company AND p.status = 'Active'),
           (SELECT max(a.as_of) FROM public.tds_ledger_adjustments a WHERE a.company = p_company AND a.status = 'Active')
    FROM   public.tds_open_items(v_today) o
    WHERE  o.company = p_company;
END;
$$;

CREATE FUNCTION public.get_tds_statement(p_company text)
    RETURNS TABLE(entry_at timestamptz, kind text, line_id uuid, amount numeric, counts boolean,
                  balance numeric, due_date date, detail jsonb)
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
#variable_conflict use_column
BEGIN
    PERFORM public.assert_tds_reader();
    PERFORM public.assert_ledger_company(p_company);
    RETURN QUERY
    SELECT l.entry_at, l.kind, l.line_id, l.amount, l.counts,
           sum(CASE WHEN l.counts THEN l.amount ELSE 0 END)
               OVER (ORDER BY l.entry_at, l.seq, l.line_id ROWS UNBOUNDED PRECEDING),
           l.due_date, l.detail
    FROM   public.tds_ledger_lines() l
    WHERE  l.company = p_company
    ORDER  BY l.entry_at, l.seq, l.line_id;
END;
$$;

-- The entries a TDS payment can tick: TDS entries and reconciliation differences that raised what is
-- owed, not yet in a TDS payment, earliest due first.
CREATE FUNCTION public.get_tds_payment_choices(p_company text) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
    v_today date := (now() AT TIME ZONE 'Asia/Kolkata')::date;
BEGIN
    PERFORM public.assert_tds_reader();
    PERFORM public.assert_ledger_company(p_company);
    RETURN (
        SELECT coalesce(jsonb_agg(jsonb_build_object(
                   'id', l.line_id, 'kind', l.kind, 'amount', l.amount, 'due_date', l.due_date,
                   'bucket', CASE WHEN l.due_date < v_today THEN 'overdue'
                                  WHEN l.due_date = public.tds_next_due(v_today) THEN 'due_next' ELSE 'later' END)
                   || l.detail
                 ORDER BY l.due_date, l.entry_at, l.line_id), '[]'::jsonb)
        FROM   public.tds_ledger_lines() l
        WHERE  l.company = p_company AND l.counts
          AND  (l.kind = 'tds' OR (l.kind = 'adjustment' AND l.amount > 0))
          AND  NOT (l.detail->>'paid')::boolean
    );
END;
$$;

-- ── Writers (finance, super admin) ──────────────────────────────────────────────────────────
-- p_payment: {company, challan_no, paid_on, payment_method, bank, utr, entries: [line id, …]}.
-- The amount is the total of the entries, each taken whole.
CREATE FUNCTION public.record_tds_payment(p_payment jsonb) RETURNS uuid
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
    v_company text := nullif(p_payment->>'company', '');
    v_challan text := nullif(btrim(p_payment->>'challan_no'), '');
    v_paid_on date := nullif(p_payment->>'paid_on', '')::date;
    v_method  text := nullif(p_payment->>'payment_method', '');
    v_bank    text := nullif(p_payment->>'bank', '');
    v_utr     text := nullif(btrim(p_payment->>'utr'), '');
    v_entries jsonb := coalesce(p_payment->'entries', '[]'::jsonb);
    v_open    jsonb;
    v_total   numeric := 0;
    v_id      uuid;
    r         record;
BEGIN
    PERFORM public.assert_tds_writer('Only finance can record TDS payments.');
    PERFORM public.assert_ledger_company(v_company);

    IF jsonb_typeof(v_entries) <> 'array' OR jsonb_array_length(v_entries) = 0 THEN
        RAISE EXCEPTION 'Tick the TDS entries this payment covers.' USING HINT = 'ENTRIES_REQUIRED';
    END IF;
    IF (SELECT count(DISTINCT e) FROM jsonb_array_elements_text(v_entries) e) <> jsonb_array_length(v_entries) THEN
        RAISE EXCEPTION 'An entry is ticked twice.';
    END IF;
    IF v_challan IS NULL THEN
        RAISE EXCEPTION 'Enter the Challan No.' USING HINT = 'CHALLAN_REQUIRED';
    END IF;
    IF v_paid_on IS NULL THEN
        RAISE EXCEPTION 'Enter the date the TDS was paid.';
    END IF;
    IF v_paid_on > (now() AT TIME ZONE 'Asia/Kolkata')::date THEN
        RAISE EXCEPTION 'The payment date cannot be in the future.';
    END IF;
    IF v_method IS NULL THEN
        RAISE EXCEPTION 'Choose the payment method.';
    END IF;
    IF v_method <> 'Cash' AND (v_bank IS NULL OR v_utr IS NULL) THEN
        RAISE EXCEPTION 'Bank and UTR are required for every method except Cash.';
    END IF;

    -- One TDS payment at a time per company, so two can't take the same entry.
    PERFORM pg_advisory_xact_lock(hashtext('tds_payments:' || v_company));
    -- And the invoices, so finance can't move one off Accepted mid-save.
    PERFORM 1 FROM public.outsource_invoices
    WHERE  id IN (SELECT e::uuid FROM jsonb_array_elements_text(v_entries) e) ORDER BY id FOR UPDATE;

    SELECT coalesce(jsonb_object_agg(l.line_id::text, jsonb_build_object('kind', l.kind, 'amount', l.amount, 'paid', l.detail->'paid')), '{}'::jsonb)
    INTO   v_open
    FROM   public.tds_ledger_lines() l
    WHERE  l.company = v_company AND l.counts AND (l.kind = 'tds' OR (l.kind = 'adjustment' AND l.amount > 0));

    FOR r IN SELECT e::uuid AS id FROM jsonb_array_elements_text(v_entries) e LOOP
        IF v_open -> r.id::text IS NULL THEN
            RAISE EXCEPTION 'That entry is not TDS owed by this company — finance may have moved its invoice off Accepted.'
                USING HINT = 'ENTRY_NOT_OPEN';
        END IF;
        IF (v_open -> r.id::text ->> 'paid')::boolean THEN
            RAISE EXCEPTION 'That entry is already in another TDS payment.' USING HINT = 'ENTRY_PAID';
        END IF;
        v_total := v_total + (v_open -> r.id::text ->> 'amount')::numeric;
    END LOOP;

    INSERT INTO public.tds_payments (company, challan_no, paid_on, amount, payment_method, bank, utr, recorded_by)
    VALUES (v_company, v_challan, v_paid_on, v_total, v_method,
            CASE WHEN v_method = 'Cash' THEN NULL ELSE v_bank END,
            CASE WHEN v_method = 'Cash' THEN NULL ELSE v_utr END, auth.uid())
    RETURNING id INTO v_id;

    INSERT INTO public.tds_payment_links (payment_id, invoice_id, adjustment_id, amount)
    SELECT v_id,
           CASE WHEN v_open -> e ->> 'kind' = 'tds' THEN e::uuid END,
           CASE WHEN v_open -> e ->> 'kind' = 'adjustment' THEN e::uuid END,
           (v_open -> e ->> 'amount')::numeric
    FROM   jsonb_array_elements_text(v_entries) WITH ORDINALITY AS t(e, n)
    ORDER  BY n;

    RETURN v_id;
END;
$$;

CREATE FUNCTION public.cancel_tds_payment(p_payment_id uuid, p_reason text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
    v_status  text;
    v_company text;
BEGIN
    PERFORM public.assert_tds_writer('Only finance can cancel TDS payments.');
    IF nullif(btrim(p_reason), '') IS NULL THEN
        RAISE EXCEPTION 'Give a reason for cancelling this TDS payment.';
    END IF;
    SELECT status, company INTO v_status, v_company FROM public.tds_payments WHERE id = p_payment_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'TDS payment not found.';
    END IF;
    IF v_status = 'Cancelled' THEN
        RAISE EXCEPTION 'This TDS payment is already cancelled.';
    END IF;
    PERFORM pg_advisory_xact_lock(hashtext('tds_payments:' || v_company));
    UPDATE public.tds_payments
    SET    status = 'Cancelled', cancelled_at = now(), cancelled_by = auth.uid(), cancel_reason = btrim(p_reason)
    WHERE  id = p_payment_id;
END;
$$;

-- p_reconciliation: {company, as_of, confirmed_against (Tally | TRACES), confirmed_balance, reason}.
CREATE FUNCTION public.reconcile_tds_balance(p_reconciliation jsonb) RETURNS uuid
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
    PERFORM public.assert_tds_writer('Only finance can reconcile the TDS to pay.');
    PERFORM public.assert_ledger_company(v_company);
    IF v_as_of IS NULL OR v_as_of > (now() AT TIME ZONE 'Asia/Kolkata')::date THEN
        RAISE EXCEPTION 'Choose a date that is not in the future.';
    END IF;
    IF v_source IS NULL OR v_source NOT IN ('Tally', 'TRACES') THEN
        RAISE EXCEPTION 'Choose what the balance was confirmed against.';
    END IF;
    IF v_confirmed IS NULL OR v_confirmed <> round(v_confirmed, 2) THEN
        RAISE EXCEPTION 'Enter the confirmed balance, with at most two decimals.';
    END IF;
    IF v_reason = '' THEN
        RAISE EXCEPTION 'Give a reason.';
    END IF;

    PERFORM pg_advisory_xact_lock(hashtext('tds_payments:' || v_company));
    SELECT coalesce(sum(l.amount), 0) INTO v_system
    FROM   public.tds_ledger_lines() l
    WHERE  l.company = v_company AND l.counts
      AND  l.entry_at <= least(public.end_of_ist_day(v_as_of), now());

    INSERT INTO public.tds_ledger_adjustments
        (company, as_of, confirmed_against, system_balance, confirmed_balance, reason, created_by)
    VALUES (v_company, v_as_of, v_source, v_system, v_confirmed, v_reason, auth.uid())
    RETURNING id INTO v_id;
    RETURN v_id;
END;
$$;

CREATE FUNCTION public.reverse_tds_adjustment(p_adjustment_id uuid, p_reason text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
    v_status  text;
    v_company text;
    v_hit     record;
BEGIN
    PERFORM public.assert_tds_writer('Only finance can reverse a TDS reconciliation.');
    IF nullif(btrim(p_reason), '') IS NULL THEN
        RAISE EXCEPTION 'Give a reason for reversing this adjustment.';
    END IF;
    SELECT status, company INTO v_status, v_company FROM public.tds_ledger_adjustments WHERE id = p_adjustment_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Adjustment not found.';
    END IF;
    IF v_status = 'Reversed' THEN
        RAISE EXCEPTION 'This adjustment is already reversed.';
    END IF;
    PERFORM pg_advisory_xact_lock(hashtext('tds_payments:' || v_company));
    SELECT p.paid_on, p.challan_no INTO v_hit
    FROM   public.tds_payment_links l
    JOIN   public.tds_payments p ON p.id = l.payment_id AND p.status = 'Active'
    WHERE  l.adjustment_id = p_adjustment_id
    LIMIT  1;
    IF FOUND THEN
        RAISE EXCEPTION 'Paid in the TDS payment of % (challan %) — cancel that first.',
            to_char(v_hit.paid_on, 'FMDD Mon YYYY'), v_hit.challan_no
            USING HINT = 'ADJUSTMENT_PAID';
    END IF;
    UPDATE public.tds_ledger_adjustments
    SET    status = 'Reversed', reversed_at = now(), reversed_by = auth.uid(), reverse_reason = btrim(p_reason)
    WHERE  id = p_adjustment_id;
END;
$$;

REVOKE ALL ON FUNCTION public.get_tds_balance(text)              FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.get_tds_statement(text)            FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.get_tds_payment_choices(text)      FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.record_tds_payment(jsonb)          FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.cancel_tds_payment(uuid, text)     FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.reconcile_tds_balance(jsonb)       FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.reverse_tds_adjustment(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_tds_balance(text)              TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_tds_statement(text)            TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_tds_payment_choices(text)      TO authenticated;
GRANT EXECUTE ON FUNCTION public.record_tds_payment(jsonb)          TO authenticated;
GRANT EXECUTE ON FUNCTION public.cancel_tds_payment(uuid, text)     TO authenticated;
GRANT EXECUTE ON FUNCTION public.reconcile_tds_balance(jsonb)       TO authenticated;
GRANT EXECUTE ON FUNCTION public.reverse_tds_adjustment(uuid, text) TO authenticated;

CREATE OR REPLACE FUNCTION public.guard_paid_invoice_status() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
    v_hit record;
BEGIN
    IF auth.uid() IS NULL THEN
        RETURN NEW;
    END IF;
    IF NOT (OLD.finance_payment_status IN ('Accepted', 'GST reconciled & closed', 'GST not applicable & closed')
            AND NEW.finance_payment_status NOT IN ('Accepted', 'GST reconciled & closed', 'GST not applicable & closed')) THEN
        RETURN NEW;
    END IF;

    SELECT p.paid_on, p.amount_paid INTO v_hit
    FROM   public.supplier_payment_links l
    JOIN   public.supplier_payments p ON p.id = l.payment_id AND p.status = 'Active'
    WHERE  l.invoice_id = OLD.id
    ORDER  BY p.created_at
    LIMIT  1;
    IF FOUND THEN
        RAISE EXCEPTION 'Paid in the % of % — cancel that payment first.',
            CASE WHEN v_hit.amount_paid > 0 THEN 'payment' ELSE 'Advance adjusted entry' END,
            to_char(v_hit.paid_on, 'FMDD Mon YYYY')
            USING HINT = 'INVOICE_PAID';
    END IF;

    SELECT r.paid_on, r.person INTO v_hit
    FROM   public.advance_repayment_links l
    JOIN   public.advance_repayments r ON r.id = l.repayment_id AND r.status = 'Active'
    WHERE  l.invoice_id = OLD.id
    ORDER  BY r.created_at
    LIMIT  1;
    IF FOUND THEN
        RAISE EXCEPTION 'The advance on this invoice was repaid to % on % — cancel that repayment first.',
            v_hit.person, to_char(v_hit.paid_on, 'FMDD Mon YYYY')
            USING HINT = 'INVOICE_PAID';
    END IF;

    -- MAIN-222: not while its TDS is in a TDS payment.
    SELECT p.paid_on, p.challan_no INTO v_hit
    FROM   public.tds_payment_links l
    JOIN   public.tds_payments p ON p.id = l.payment_id AND p.status = 'Active'
    WHERE  l.invoice_id = OLD.id
    LIMIT  1;
    IF FOUND THEN
        RAISE EXCEPTION 'Can''t move % %: its % TDS is in the TDS payment of % (challan %). Cancel that TDS payment first.',
            public.tds_invoice_ref(OLD),
            CASE WHEN NEW.finance_payment_status = 'Hold' THEN 'back to Hold' ELSE 'to ' || NEW.finance_payment_status END,
            public.ledger_rupees(OLD.tds_amount),
            to_char(v_hit.paid_on, 'FMDD Mon YYYY'), v_hit.challan_no
            USING HINT = 'TDS_PAID';
    END IF;

    RETURN NEW;
END;
$$;


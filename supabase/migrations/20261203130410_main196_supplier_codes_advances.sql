-- MAIN-196 (part 2): supplier codes where the first migration left a supplier's name alone —
-- a person's open advances (as "SUP-5 · Name", keeping the column's type), the repayment
-- choices (supplier_number beside supplier) and the history entry a resubmission writes
-- when it changes the supplier (older entries keep the name only).

-- advance_open_items
CREATE OR REPLACE FUNCTION public.advance_open_items(p_today date)
 RETURNS TABLE(person text, company text, line_id uuid, entry_at timestamp with time zone, due_date date, run_date date, amount numeric, remaining numeric, bucket text, invoice_no text, job_card_number integer, batch_number integer, supplier text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  with lines as (
      select * from public.advance_ledger_lines() where counts
  ),
  credit as (
      select l.person, l.company,
             coalesce(-sum(l.amount) filter (where l.amount < 0), 0)
             - coalesce(sum((l.detail->>'paid')::numeric) filter (where l.kind = 'advance'), 0) as total
      from   lines l
      group  by l.person, l.company
  ),
  ranked as (
      select l.*, greatest(0, (l.detail->>'still_due')::numeric) as open,
             sum(greatest(0, (l.detail->>'still_due')::numeric))
                 over (partition by l.person, l.company order by l.due_date, l.entry_at, l.line_id) as cum
      from   lines l
      where  l.kind = 'advance' and (l.detail->>'still_due')::numeric > 0
  ),
  open_items as (
      select r.*, greatest(0, least(r.open, r.cum - greatest(coalesce(c.total, 0), 0))) as remaining
      from   ranked r
      left join credit c on c.person = r.person and c.company = r.company
  )
  select o.person, o.company, o.line_id, o.entry_at, o.due_date, public.payment_run_for(o.due_date),
         o.amount, o.remaining, public.ledger_bucket(o.due_date, p_today),
         o.invoice_no, o.job_card_number, o.batch_number,
         -- MAIN-196: "SUP-5 · Name", the code beside the name.
         coalesce('SUP-' || (o.detail->>'supplier_number') || ' · ', '') || (o.detail->>'supplier')
  from   open_items o
  where  o.remaining > 0
$function$;

-- get_advance_repayment_choices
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
               'payable', l.amount, 'paid', l.detail->'paid', 'still_due', l.detail->'still_due',
               'due_date', l.due_date, 'run_date', public.payment_run_for(l.due_date),
               'bucket', public.ledger_bucket(l.due_date, v_today))
             ORDER BY l.due_date, l.entry_at, l.line_id), '[]'::jsonb)
    INTO   v_inv
    FROM   public.advance_ledger_lines() l
    WHERE  l.person = p_person AND l.company = p_company
      AND  l.kind = 'advance' AND l.counts AND (l.detail->>'still_due')::numeric > 0;

    SELECT coalesce(jsonb_agg(jsonb_build_object(
               'id', l.line_id, 'paid_on', l.detail->'paid_on', 'amount', -l.amount,
               'used', l.detail->'used', 'left', l.detail->'left',
               'payment_method', l.detail->'payment_method', 'bank', l.detail->'bank', 'utr', l.detail->'utr')
             ORDER BY l.entry_at, l.line_id), '[]'::jsonb)
    INTO   v_adv
    FROM   public.advance_ledger_lines() l
    WHERE  l.person = p_person AND l.company = p_company
      AND  l.kind = 'advance_paid' AND (l.detail->>'left')::numeric > 0;

    RETURN jsonb_build_object('invoices', v_inv, 'advances', v_adv);
END;
$function$;

-- complete_invoice_resubmission
CREATE OR REPLACE FUNCTION public.complete_invoice_resubmission(p_invoice_id uuid, p_before jsonb, p_note text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
    v_inv      public.outsource_invoices%ROWTYPE;
    v_after    jsonb;
    v_changed  text[];
    v_status   text;
    v_remark   text;
    v_today    date := (now() AT TIME ZONE 'Asia/Kolkata')::date;
    v_old_data jsonb;
    v_new_data jsonb;
BEGIN
    -- Only the resubmission functions raise the flag; called directly this does nothing.
    IF current_setting('app.invoice_resubmission', true) IS DISTINCT FROM 'on' THEN
        RAISE EXCEPTION 'Resubmit the invoice from its Resubmit button or its own page.'
            USING ERRCODE = '42501';
    END IF;

    SELECT * INTO v_inv FROM public.outsource_invoices WHERE id = p_invoice_id FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Invoice not found.';
    END IF;

    IF v_inv.finance_payment_status IS DISTINCT FROM 'Reject' THEN
        RAISE EXCEPTION 'Only a rejected invoice can be resubmitted.';
    END IF;

    IF v_inv.maintenance_payment_status NOT IN ('Approved', 'Hold') THEN
        RAISE EXCEPTION 'Set the payment status reported by maintenance to Approved or Hold to resubmit.';
    END IF;

    v_after := public.outsource_invoice_snapshot(p_invoice_id);

    IF nullif(btrim(v_after->>'invoice_file'), '') IS NULL THEN
        RAISE EXCEPTION 'Upload the invoice file to resubmit.';
    END IF;

    -- MAIN-166: a job card or multi-vehicle invoice goes back to finance with its GST.
    IF v_inv.purchase_invoice_id IS NULL AND v_inv.gst_breakdown IS NULL THEN
        RAISE EXCEPTION 'Add the GST breakdown to resubmit.';
    END IF;

    -- Compared in numeric, as the save functions do.
    IF v_after->'lines' IS NOT NULL AND v_after->'lines' <> 'null'::jsonb
       AND (v_after->>'lines_total')::numeric <> v_inv.approved_amount THEN
        RAISE EXCEPTION 'The lines add up to ₹% but the approved amount is ₹%. Change the lines on the invoice''s own page.',
            to_char((v_after->>'lines_total')::numeric, 'FM999999999990.00'),
            to_char(v_inv.approved_amount, 'FM999999999990.00');
    END IF;

    SELECT array_agg(k ORDER BY k) INTO v_changed
    FROM   jsonb_object_keys(v_after) k
    WHERE  k <> 'lines_total'
      AND  v_after->k IS DISTINCT FROM p_before->k;

    IF v_changed IS NULL THEN
        RAISE EXCEPTION 'Nothing has changed. Replace the file or correct at least one detail before resubmitting.';
    END IF;

    -- As on first submission: maintenance's Hold starts finance at Hold.
    IF v_inv.maintenance_payment_status = 'Hold' THEN
        v_status := 'Hold';
        v_remark := 'Hold set by maintenance exec';
    ELSE
        v_status := 'Resubmitted';
        v_remark := NULL;
    END IF;

    UPDATE public.outsource_invoices
    SET    finance_payment_status = v_status,
           finance_remark         = v_remark,
           submitted_on           = v_today
    WHERE  id = p_invoice_id;

    -- One entry for the whole save. Lines are named, not copied: a batch's line changes
    -- are logged per line by log_batch_service_change, and the drawer folds them in.
    SELECT jsonb_object_agg(k, CASE WHEN k = 'lines' THEN NULL ELSE p_before->k END),
           jsonb_object_agg(k, CASE WHEN k = 'lines' THEN NULL ELSE v_after->k END)
    INTO   v_old_data, v_new_data
    FROM   unnest(v_changed) k;

    IF 'supplier_id' = ANY (v_changed) THEN
        -- MAIN-196: the supplier's code too, so the history reads "SUP-5 · Name".
        v_old_data := v_old_data || coalesce((SELECT jsonb_build_object('supplier_name', entity_name, 'supplier_number', supplier_number)
                                     FROM public.suppliers WHERE id = (p_before->>'supplier_id')::uuid),
                                    jsonb_build_object('supplier_name', NULL));
        v_new_data := v_new_data || coalesce((SELECT jsonb_build_object('supplier_name', entity_name, 'supplier_number', supplier_number)
                                     FROM public.suppliers WHERE id = (v_after->>'supplier_id')::uuid),
                                    jsonb_build_object('supplier_name', NULL));
    END IF;

    INSERT INTO public.audit_logs (table_name, record_id, action, old_data, new_data, changed_fields, performed_by)
    VALUES ('outsource_invoices', p_invoice_id, 'UPDATE',
            v_old_data || jsonb_build_object(
                'finance_payment_status', v_inv.finance_payment_status,
                'finance_remark',         v_inv.finance_remark,
                'submitted_on',           v_inv.submitted_on),
            v_new_data || jsonb_build_object(
                'finance_payment_status', v_status,
                'finance_remark',         v_remark,
                'submitted_on',           v_today,
                'resubmitted',            true,
                'note',                   nullif(btrim(p_note), '')),
            v_changed || array['finance_payment_status', 'finance_remark', 'submitted_on'],
            auth.uid());
END;
$function$;

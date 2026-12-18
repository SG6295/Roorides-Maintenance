-- MAIN-241: a multi-vehicle invoice with bill lines gets TDS on its Labour lines, as a job card
-- invoice does (MAIN-222). MAIN-242: the Advance is checked against the vendor the invoice is
-- saved with, also when only the vendor changes.

-- ── invoice_tds: only a multi-vehicle invoice without bill lines is left out ──────────────────
CREATE OR REPLACE FUNCTION public.invoice_tds(p_invoice outsource_invoices, p_live boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
    v_sup     record;
    v_pan     text;
    v_letter  text;
    v_rate    numeric;
    v_labour  numeric;
    v_full    numeric;
BEGIN
    IF p_invoice.purchase_invoice_id IS NOT NULL THEN
        RETURN jsonb_build_object('basis', 'purchase');
    END IF;

    SELECT s.pan_number, s.tds_default INTO v_sup
    FROM   public.suppliers s
    WHERE  s.id = coalesce((SELECT supplier_id FROM public.job_cards      WHERE id = p_invoice.job_card_id),
                           (SELECT supplier_id FROM public.batch_services WHERE id = p_invoice.batch_service_id));

    -- MAIN-241: a multi-vehicle invoice with bill lines is worked out like a job card invoice;
    -- one from before its bill lines (MAIN-234) has no labour to work from.
    IF p_invoice.invoice_lines IS NULL THEN
        RETURN jsonb_build_object('basis', CASE WHEN p_invoice.batch_service_id IS NOT NULL THEN 'mvi' ELSE 'no_lines' END,
                                  'applicable', p_invoice.tds_applicable, 'supplier_default', v_sup.tds_default);
    END IF;

    IF NOT p_live AND p_invoice.tds_amount IS NOT NULL THEN
        RETURN jsonb_build_object('basis', 'lines', 'frozen', true,
            'applicable', p_invoice.tds_applicable, 'supplier_default', v_sup.tds_default,
            'labour', p_invoice.tds_labour, 'pan', p_invoice.tds_pan,
            'letter', substr(p_invoice.tds_pan, 4, 1), 'rate', p_invoice.tds_rate,
            'tds_full', p_invoice.tds_amount, 'tds', p_invoice.tds_amount);
    END IF;

    v_pan    := v_sup.pan_number;
    v_letter := substr(v_pan, 4, 1);
    v_rate   := coalesce((SELECT rate FROM public.tds_rates WHERE letter = v_letter),
                         (SELECT rate FROM public.tds_rates WHERE letter = 'NO_PAN'), 0);
    IF v_pan IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.tds_rates WHERE letter = v_letter) THEN
        v_letter := NULL;   -- can't happen (a used letter can't be removed); the No PAN rate then applies
        v_pan    := NULL;
    END IF;
    SELECT coalesce(sum((l->>'before_gst')::numeric), 0) INTO v_labour
    FROM   jsonb_array_elements(p_invoice.invoice_lines) l
    WHERE  l->>'type' = 'labour';
    v_full := round(v_labour * v_rate / 100, 0);

    RETURN jsonb_build_object('basis', 'lines', 'frozen', false,
        'applicable', p_invoice.tds_applicable, 'supplier_default', v_sup.tds_default,
        'labour', v_labour, 'pan', v_pan, 'letter', v_letter, 'rate', v_rate,
        'tds_full', v_full, 'tds', CASE WHEN p_invoice.tds_applicable THEN v_full ELSE 0 END);
END;
$function$;

-- ── Accept refused: a multi-vehicle invoice's Advance is lowered on its own page ──────────────
CREATE OR REPLACE FUNCTION public.invoice_accept_tds_problem(p_invoice outsource_invoices)
 RETURNS text
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
    v     jsonb := public.invoice_tds(p_invoice, true);
    v_tds numeric := coalesce((v->>'tds')::numeric, 0);
    v_max numeric := coalesce(p_invoice.approved_amount, 0) - coalesce(p_invoice.advance_amount, 0);
BEGIN
    IF v->>'basis' <> 'lines' OR v_tds = 0 OR v_tds <= v_max THEN
        RETURN NULL;
    END IF;
    RETURN format('Can''t accept %s: its %s TDS is more than Approved − Advance (%s), because the TDS rate or PAN changed after the advance was entered. %s',
                  public.tds_invoice_ref(p_invoice), public.ledger_rupees(v_tds), public.ledger_rupees(v_max),
                  CASE WHEN p_invoice.batch_service_id IS NOT NULL
                       THEN 'Ask maintenance to lower the Advance on ' || public.tds_invoice_ref(p_invoice) || '.'
                       ELSE 'Ask maintenance to reopen the job card and lower the Advance.' END);
END;
$function$;

-- ── MAIN-242: the Advance checked against the vendor the invoice ends up with ─────────────────
-- guard_invoice_gst_breakdown checks it when the invoice's lines or amounts are written. A vendor
-- changed on its own (a job card's vendor box, then Complete; Resubmit; a multi-vehicle invoice's
-- vendor) left it unchecked. This runs at the end of the save, once the vendor and the invoice
-- have both been written, whatever order the save wrote them in.
CREATE OR REPLACE FUNCTION public.check_invoice_advance_tds()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
    v_inv     public.outsource_invoices;
    v_problem text;
BEGIN
    IF auth.uid() IS NULL THEN
        RETURN NULL;   -- service-role writes (the prod→staging seed) pass
    END IF;

    IF TG_TABLE_NAME = 'job_cards' THEN
        -- On an Open card the vendor may change and the Advance be lowered afterwards; the
        -- check comes when the card leaves Open, or when the vendor changes on a card that isn't.
        IF NOT ((OLD.status = 'Open' AND NEW.status <> 'Open')
                OR (NEW.status <> 'Open' AND OLD.supplier_id IS DISTINCT FROM NEW.supplier_id)) THEN
            RETURN NULL;
        END IF;
        SELECT * INTO v_inv FROM public.outsource_invoices WHERE job_card_id = NEW.id;
    ELSE
        SELECT * INTO v_inv FROM public.outsource_invoices WHERE batch_service_id = NEW.id;
    END IF;

    IF v_inv.id IS NULL OR v_inv.invoice_lines IS NULL THEN
        RETURN NULL;
    END IF;
    v_problem := public.invoice_advance_tds_problem(v_inv);
    IF v_problem IS NOT NULL THEN
        RAISE EXCEPTION '%', v_problem USING HINT = 'ADVANCE_OVER_TDS';
    END IF;
    RETURN NULL;
END;
$function$;

REVOKE ALL ON FUNCTION public.check_invoice_advance_tds() FROM PUBLIC, anon, authenticated;

CREATE CONSTRAINT TRIGGER job_cards_check_advance_tds
    AFTER UPDATE OF status, supplier_id ON public.job_cards
    DEFERRABLE INITIALLY DEFERRED
    FOR EACH ROW
    WHEN (OLD.status IS DISTINCT FROM NEW.status OR OLD.supplier_id IS DISTINCT FROM NEW.supplier_id)
    EXECUTE FUNCTION public.check_invoice_advance_tds();

CREATE CONSTRAINT TRIGGER batch_services_check_advance_tds
    AFTER UPDATE OF supplier_id ON public.batch_services
    DEFERRABLE INITIALLY DEFERRED
    FOR EACH ROW
    WHEN (OLD.supplier_id IS DISTINCT FROM NEW.supplier_id)
    EXECUTE FUNCTION public.check_invoice_advance_tds();

-- ── Multi-vehicle invoices already accepted with bill lines: TDS fixed at ₹0, as MAIN-222 did for
--    job card invoices. Written with the history, accept-stamp and updated-at triggers off.
ALTER TABLE public.outsource_invoices DISABLE TRIGGER outsource_invoices_audit;
ALTER TABLE public.outsource_invoices DISABLE TRIGGER outsource_invoices_stamp_accepted_at;
ALTER TABLE public.outsource_invoices DISABLE TRIGGER outsource_invoices_set_updated_at;
UPDATE public.outsource_invoices oi
SET    tds_amount = 0,
       tds_rate   = NULL,
       tds_pan    = NULL,
       tds_labour = (SELECT coalesce(sum((l->>'before_gst')::numeric), 0)
                     FROM jsonb_array_elements(oi.invoice_lines) l WHERE l->>'type' = 'labour')
WHERE  oi.batch_service_id IS NOT NULL
  AND  oi.invoice_lines IS NOT NULL
  AND  oi.tds_amount IS NULL
  AND  oi.finance_payment_status IN ('Accepted', 'GST reconciled & closed', 'GST not applicable & closed');
ALTER TABLE public.outsource_invoices ENABLE TRIGGER outsource_invoices_audit;
ALTER TABLE public.outsource_invoices ENABLE TRIGGER outsource_invoices_stamp_accepted_at;
ALTER TABLE public.outsource_invoices ENABLE TRIGGER outsource_invoices_set_updated_at;

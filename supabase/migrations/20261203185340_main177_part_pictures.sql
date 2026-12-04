-- MAIN-177: part pictures. A part can have several pictures, stored in Google Drive (the
-- app's single folder, shared by link so a thumbnail loads inside the app); one in use is
-- its Main picture. Pictures are never deleted: one taken out of use keeps who, when and
-- why, and can be put back. Every change is a row in part_picture_events (Picture history).
--
-- Both tables are SELECT-only for exec, super_admin and finance. Every write goes through
-- add_part_pictures / change_part_picture / stamp_part_picture_purchase (exec and
-- super_admin), which hold the Main-picture rules. Their arguments are jsonb — do not add a
-- parameter (under CREATE OR REPLACE that makes a second overload).

-- ── 1. Pictures ──────────────────────────────────────────────────────────────────────
CREATE TABLE public.part_pictures (
    id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    -- No ON DELETE: nothing in the app deletes a part, and a delete should fail loudly
    -- rather than lose its pictures (a merge, as MAIN-148 did, moves them).
    part_id             uuid NOT NULL REFERENCES public.parts(id),
    drive_file_id       text NOT NULL,
    drive_url           text NOT NULL,
    caption             text,
    is_main             boolean NOT NULL DEFAULT false,
    in_use              boolean NOT NULL DEFAULT true,
    added_at            timestamptz NOT NULL DEFAULT now(),
    -- Not foreign keys, names snapshotted: history survives a user being renamed or removed,
    -- and finance (who cannot read exec profiles) can see who added it.
    added_by            uuid,
    added_by_name       text,
    -- Where it was added; a purchase's number is read through purchase_invoice_id.
    added_where         text NOT NULL DEFAULT 'part_page',
    purchase_invoice_id uuid REFERENCES public.purchase_invoices(id) ON DELETE SET NULL,
    taken_out_at        timestamptz,
    taken_out_by        uuid,
    taken_out_by_name   text,
    taken_out_reason    text,
    CONSTRAINT part_pictures_drive_file_id_key UNIQUE (drive_file_id),
    CONSTRAINT part_pictures_added_where_check
        CHECK (added_where IN ('record_purchase', 'edit_purchase', 'record_refurbishment', 'part_page')),
    CONSTRAINT part_pictures_main_in_use_check CHECK (NOT is_main OR in_use),
    CONSTRAINT part_pictures_taken_out_check CHECK (
        in_use = (taken_out_at IS NULL)
        AND (in_use OR coalesce(btrim(taken_out_reason), '') <> '')),
    CONSTRAINT part_pictures_caption_check CHECK (caption IS NULL OR (btrim(caption) = caption AND caption <> ''))
);

CREATE UNIQUE INDEX part_pictures_one_main ON public.part_pictures (part_id) WHERE is_main;
CREATE INDEX part_pictures_part_id_idx ON public.part_pictures (part_id);

COMMENT ON TABLE public.part_pictures IS
  'MAIN-177: pictures of a part, in Google Drive. One in use is Main (part_pictures_one_main). Never deleted; written only by add_part_pictures / change_part_picture.';

-- ── 2. Picture history ───────────────────────────────────────────────────────────────
CREATE TABLE public.part_picture_events (
    id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    part_id             uuid NOT NULL REFERENCES public.parts(id),
    action              text NOT NULL,
    picture_ids         uuid[] NOT NULL DEFAULT '{}',
    -- taken_out: the reason. caption_changed: old and new caption.
    -- taken_out / put_back may name the picture that became Main as a result (new_main_id).
    reason              text,
    detail              jsonb NOT NULL DEFAULT '{}'::jsonb,
    where_kind          text NOT NULL DEFAULT 'part_page',
    purchase_invoice_id uuid REFERENCES public.purchase_invoices(id) ON DELETE SET NULL,
    performed_by        uuid,
    performed_by_name   text,
    created_at          timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT part_picture_events_action_check
        CHECK (action IN ('added', 'made_main', 'taken_out', 'put_back', 'caption_changed')),
    CONSTRAINT part_picture_events_where_check
        CHECK (where_kind IN ('record_purchase', 'edit_purchase', 'record_refurbishment', 'part_page'))
);

CREATE INDEX part_picture_events_part_id_idx ON public.part_picture_events (part_id, created_at DESC);

COMMENT ON TABLE public.part_picture_events IS
  'MAIN-177: Picture history — every add, Make Main, take out of use, put back and caption change, with where and who.';

-- ── 3. Who may read ──────────────────────────────────────────────────────────────────
ALTER TABLE public.part_pictures ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.part_picture_events ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Exec and finance view part pictures" ON public.part_pictures
    FOR SELECT USING (public.is_maintenance_exec() OR public.is_finance());
CREATE POLICY "Exec and finance view part picture history" ON public.part_picture_events
    FOR SELECT USING (public.is_maintenance_exec() OR public.is_finance());

-- ── 4. Helpers ───────────────────────────────────────────────────────────────────────
CREATE FUNCTION public.part_picture_assert_writer()
RETURNS void
LANGUAGE plpgsql
STABLE
SET search_path TO 'public'
AS $$
BEGIN
    IF NOT public.is_maintenance_exec() THEN
        RAISE EXCEPTION 'Only a maintenance exec can change part pictures.' USING ERRCODE = '42501';
    END IF;
END;
$$;

CREATE FUNCTION public.part_picture_actor_name()
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $$
    SELECT coalesce((SELECT name FROM public.users WHERE id = auth.uid()), 'Unknown');
$$;

-- Where a change was made, checked against the list.
CREATE FUNCTION public.part_picture_where(p_where text)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
AS $$
BEGIN
    IF coalesce(p_where, 'part_page') NOT IN ('record_purchase', 'edit_purchase', 'record_refurbishment', 'part_page') THEN
        RAISE EXCEPTION 'Unknown place: %', p_where;
    END IF;
    RETURN coalesce(p_where, 'part_page');
END;
$$;

-- ── 5. Add pictures ──────────────────────────────────────────────────────────────────
-- p_change: { where, purchase_invoice_id?, pictures: [{ drive_file_id, drive_url, caption? }] }
-- If the part has no Main picture, the first one added becomes Main.
-- Returns { event_id, pictures: [rows] }.
CREATE FUNCTION public.add_part_pictures(p_part_id uuid, p_change jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
    v_where   text := public.part_picture_where(p_change->>'where');
    v_pi      uuid := nullif(p_change->>'purchase_invoice_id', '')::uuid;
    v_name    text := public.part_picture_actor_name();
    v_has_main boolean;
    v_pic     jsonb;
    v_id      uuid;
    v_ids     uuid[] := '{}';
    v_file    text;
    v_url     text;
    v_caption text;
    v_event   uuid;
BEGIN
    PERFORM public.part_picture_assert_writer();

    PERFORM 1 FROM public.parts WHERE id = p_part_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Part not found.';
    END IF;

    IF jsonb_typeof(p_change->'pictures') IS DISTINCT FROM 'array' OR jsonb_array_length(p_change->'pictures') = 0 THEN
        RAISE EXCEPTION 'No pictures to add.';
    END IF;

    SELECT EXISTS (SELECT 1 FROM public.part_pictures WHERE part_id = p_part_id AND is_main) INTO v_has_main;

    FOR v_pic IN SELECT * FROM jsonb_array_elements(p_change->'pictures') LOOP
        v_file    := nullif(btrim(v_pic->>'drive_file_id'), '');
        v_url     := nullif(btrim(v_pic->>'drive_url'), '');
        v_caption := nullif(btrim(v_pic->>'caption'), '');
        IF v_file IS NULL OR v_url IS NULL OR v_url <> 'https://drive.google.com/file/d/' || v_file || '/view' THEN
            RAISE EXCEPTION 'A picture is missing its Google Drive file.';
        END IF;

        INSERT INTO public.part_pictures
            (part_id, drive_file_id, drive_url, caption, is_main, added_at, added_by, added_by_name, added_where, purchase_invoice_id)
        VALUES
            -- clock_timestamp(), not now(): pictures added together keep the order they were
            -- picked in, which decides the next Main picture.
            (p_part_id, v_file, v_url, v_caption, NOT v_has_main, clock_timestamp(), auth.uid(), v_name, v_where, v_pi)
        RETURNING id INTO v_id;

        v_has_main := true;
        v_ids := v_ids || v_id;
    END LOOP;

    INSERT INTO public.part_picture_events
        (part_id, action, picture_ids, where_kind, purchase_invoice_id, performed_by, performed_by_name)
    VALUES
        (p_part_id, 'added', v_ids, v_where, v_pi, auth.uid(), v_name)
    RETURNING id INTO v_event;

    RETURN jsonb_build_object(
        'event_id', v_event,
        'pictures', (SELECT jsonb_agg(to_jsonb(pp) ORDER BY array_position(v_ids, pp.id))
                     FROM public.part_pictures pp WHERE pp.id = ANY (v_ids)));
END;
$$;

COMMENT ON FUNCTION public.add_part_pictures(uuid, jsonb) IS
  'MAIN-177: add pictures to a part (exec/super_admin). The first becomes Main when the part has none. p_change is jsonb — do not add a parameter.';

-- ── 6. Change one picture ────────────────────────────────────────────────────────────
-- p_change: { action: 'make_main' | 'take_out' | 'put_back' | 'set_caption', reason?, caption? }
-- Changes made here are made on the Part page.
CREATE FUNCTION public.change_part_picture(p_picture_id uuid, p_change jsonb)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
    v_action  text := p_change->>'action';
    v_name    text := public.part_picture_actor_name();
    v_pic     public.part_pictures;
    v_reason  text;
    v_caption text;
    v_next    uuid;
BEGIN
    PERFORM public.part_picture_assert_writer();

    SELECT * INTO v_pic FROM public.part_pictures WHERE id = p_picture_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Picture not found.';
    END IF;
    -- One change to a part's pictures at a time, so the Main rules hold.
    PERFORM 1 FROM public.parts WHERE id = v_pic.part_id FOR UPDATE;
    SELECT * INTO v_pic FROM public.part_pictures WHERE id = p_picture_id;

    IF v_action = 'make_main' THEN
        IF NOT v_pic.in_use THEN
            RAISE EXCEPTION 'Put this picture back in use before making it Main.';
        END IF;
        IF v_pic.is_main THEN
            RETURN;
        END IF;
        UPDATE public.part_pictures SET is_main = false WHERE part_id = v_pic.part_id AND is_main;
        UPDATE public.part_pictures SET is_main = true WHERE id = p_picture_id;
        INSERT INTO public.part_picture_events (part_id, action, picture_ids, performed_by, performed_by_name)
        VALUES (v_pic.part_id, 'made_main', ARRAY[p_picture_id], auth.uid(), v_name);

    ELSIF v_action = 'take_out' THEN
        v_reason := nullif(btrim(p_change->>'reason'), '');
        IF v_reason IS NULL THEN
            RAISE EXCEPTION 'Enter a reason.';
        END IF;
        IF NOT v_pic.in_use THEN
            RETURN;
        END IF;
        UPDATE public.part_pictures
        SET    in_use = false, is_main = false, taken_out_at = now(), taken_out_by = auth.uid(),
               taken_out_by_name = v_name, taken_out_reason = v_reason
        WHERE  id = p_picture_id;
        -- The Main picture went: the oldest picture still in use takes its place.
        IF v_pic.is_main THEN
            SELECT id INTO v_next FROM public.part_pictures
            WHERE  part_id = v_pic.part_id AND in_use
            ORDER  BY added_at, id LIMIT 1;
            IF v_next IS NOT NULL THEN
                UPDATE public.part_pictures SET is_main = true WHERE id = v_next;
            END IF;
        END IF;
        INSERT INTO public.part_picture_events (part_id, action, picture_ids, reason, detail, performed_by, performed_by_name)
        VALUES (v_pic.part_id, 'taken_out', ARRAY[p_picture_id], v_reason,
                CASE WHEN v_next IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('new_main_id', v_next) END,
                auth.uid(), v_name);

    ELSIF v_action = 'put_back' THEN
        IF v_pic.in_use THEN
            RETURN;
        END IF;
        -- With no Main picture left, the picture put back becomes Main.
        IF NOT EXISTS (SELECT 1 FROM public.part_pictures WHERE part_id = v_pic.part_id AND is_main) THEN
            v_next := p_picture_id;
        END IF;
        UPDATE public.part_pictures
        SET    in_use = true, is_main = (v_next IS NOT NULL), taken_out_at = NULL, taken_out_by = NULL,
               taken_out_by_name = NULL, taken_out_reason = NULL
        WHERE  id = p_picture_id;
        INSERT INTO public.part_picture_events (part_id, action, picture_ids, detail, performed_by, performed_by_name)
        VALUES (v_pic.part_id, 'put_back', ARRAY[p_picture_id],
                CASE WHEN v_next IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('new_main_id', v_next) END,
                auth.uid(), v_name);

    ELSIF v_action = 'set_caption' THEN
        v_caption := nullif(btrim(p_change->>'caption'), '');
        IF v_caption IS NOT DISTINCT FROM v_pic.caption THEN
            RETURN;
        END IF;
        IF length(v_caption) > 200 THEN
            RAISE EXCEPTION 'Keep the caption to 200 characters.';
        END IF;
        UPDATE public.part_pictures SET caption = v_caption WHERE id = p_picture_id;
        INSERT INTO public.part_picture_events (part_id, action, picture_ids, detail, performed_by, performed_by_name)
        VALUES (v_pic.part_id, 'caption_changed', ARRAY[p_picture_id],
                jsonb_build_object('old_caption', v_pic.caption, 'new_caption', v_caption),
                auth.uid(), v_name);

    ELSE
        RAISE EXCEPTION 'Unknown picture change: %', v_action;
    END IF;
END;
$$;

COMMENT ON FUNCTION public.change_part_picture(uuid, jsonb) IS
  'MAIN-177: Make Main, take out of use (reason required; the oldest in use becomes Main), put back in use, or change the caption (exec/super_admin). p_change is jsonb — do not add a parameter.';

-- ── 7. Give a new purchase's pictures its number ─────────────────────────────────────
-- Pictures added while recording a purchase or refurbishment exist before the invoice
-- does. Once it is saved, the form calls this so their history reads "Record Purchase
-- PI-257". Only the caller's own unstamped entries from that form are changed.
-- p_change: { event_ids: [uuid], purchase_invoice_id }
CREATE FUNCTION public.stamp_part_picture_purchase(p_change jsonb)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
    v_pi     uuid := nullif(p_change->>'purchase_invoice_id', '')::uuid;
    v_events uuid[] := ARRAY(SELECT jsonb_array_elements_text(coalesce(p_change->'event_ids', '[]'::jsonb))::uuid);
BEGIN
    PERFORM public.part_picture_assert_writer();
    IF v_pi IS NULL OR NOT EXISTS (SELECT 1 FROM public.purchase_invoices WHERE id = v_pi) THEN
        RAISE EXCEPTION 'Purchase invoice not found.';
    END IF;

    UPDATE public.part_picture_events
    SET    purchase_invoice_id = v_pi
    WHERE  id = ANY (v_events)
      AND  performed_by = auth.uid()
      AND  purchase_invoice_id IS NULL
      AND  where_kind IN ('record_purchase', 'record_refurbishment');

    UPDATE public.part_pictures pp
    SET    purchase_invoice_id = v_pi
    FROM   public.part_picture_events e
    WHERE  e.id = ANY (v_events)
      AND  e.purchase_invoice_id = v_pi
      AND  pp.id = ANY (e.picture_ids)
      AND  pp.purchase_invoice_id IS NULL;
END;
$$;

COMMENT ON FUNCTION public.stamp_part_picture_purchase(jsonb) IS
  'MAIN-177: after Record Purchase / Record Refurbishment saves, link the pictures added in it to the new invoice. p_change is jsonb — do not add a parameter.';

-- ── 8. Grants ────────────────────────────────────────────────────────────────────────
REVOKE ALL ON FUNCTION public.add_part_pictures(uuid, jsonb) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.change_part_picture(uuid, jsonb) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.stamp_part_picture_purchase(jsonb) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.part_picture_actor_name() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.add_part_pictures(uuid, jsonb) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.change_part_picture(uuid, jsonb) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.stamp_part_picture_purchase(jsonb) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.part_picture_actor_name() TO authenticated, service_role;

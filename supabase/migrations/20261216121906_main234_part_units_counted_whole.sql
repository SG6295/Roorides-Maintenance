-- MAIN-234: which part units are counted in whole numbers.
--
-- A bill line on a multi-vehicle invoice may be shared between several vehicles. A part
-- counted in whole numbers (pcs, set, pkts) can only be shared evenly — 2 tyre tubes
-- can't go to 3 vehicles — while a measured part (kg, litre, metre) can be shared to 0.001.
--
-- parts.unit is free text and not every value is a Part Units row (prod: No's 86 parts,
-- Pcs 9, Set 2, Electrical 2, Mechanical 2, sqft 1). Owner decision D3 (16 Dec 2026):
-- a part's unit is matched to Part Units ignoring capitals and spaces at the ends, and a
-- unit that isn't in Part Units counts as whole numbers — the safe side: the exec is only
-- asked to enter one line per vehicle. Tidying the odd units stays with MAIN-150.

ALTER TABLE public.part_units
    ADD COLUMN counted_whole boolean NOT NULL DEFAULT false;

COMMENT ON COLUMN public.part_units.counted_whole IS
    'MAIN-234: "Counted in whole numbers" — a part in this unit is shared between vehicles only evenly.';

UPDATE public.part_units
SET    counted_whole = true
WHERE  lower(btrim(name)) IN ('pcs', 'set', 'pkts');

CREATE OR REPLACE FUNCTION public.unit_counted_whole(p_unit text)
RETURNS boolean
LANGUAGE sql STABLE
SET search_path TO 'public'
AS $$
    SELECT coalesce(
        (SELECT bool_or(u.counted_whole)
         FROM   public.part_units u
         WHERE  lower(btrim(u.name)) = lower(btrim(coalesce(p_unit, 'pcs')))),
        true);
$$;

COMMENT ON FUNCTION public.unit_counted_whole(text) IS
    'MAIN-234: true when a part in this unit is counted in whole numbers (Part Units tick, matched ignoring capitals; a unit not in Part Units counts as whole numbers — decision D3). A NULL unit is the parts default, pcs.';

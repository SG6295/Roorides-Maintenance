-- MAIN-218: ratings are per issue. The two ticket fields from an early one-rating-per-ticket
-- design were never read or written (0 of 5,320 prod tickets have a value), and the policy that
-- came with them let a ticket's creator change any field of it, status included.
DROP POLICY IF EXISTS "Creators can rate tickets" ON public.tickets;

ALTER TABLE public.tickets
    DROP COLUMN IF EXISTS rating_comment,
    DROP COLUMN IF EXISTS rated_at;

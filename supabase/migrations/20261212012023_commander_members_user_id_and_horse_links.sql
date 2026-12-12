-- @live-proof: EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='commander_members' AND column_name='user_id' AND data_type='uuid') AND EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.commander_members'::regclass AND conname='commander_members_user_id_fkey' AND contype='f') AND EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.commander_members'::regclass AND conname='uq_commander_members_venue_user_id' AND contype='u')
-- 20261212012023_commander_members_user_id_and_horse_links
--
-- Reserved by scripts/reserve-migration-version.sh on 2026-12-12 01:20:23 UTC.
--
-- Why:
--   Commander room members (public.commander_members) had no column linking a
--   club member record to a Smarter.Poker platform player account (profiles.id).
--   As a result, direct and seated notifications could not deliver push or
--   in-app messages to club members, and self check-in and churn prediction
--   code that already reads commander_members.user_id could never match a
--   player account.
--
-- What this changes:
--   1. Adds nullable public.commander_members.user_id referencing
--      public.profiles(id) ON DELETE SET NULL (two-phase NOT VALID + VALIDATE).
--   2. Adds a UNIQUE (venue_id, user_id) constraint (NULLS DISTINCT by default
--      in PostgreSQL, so multiple unlinked members per venue are permitted while
--      one player account cannot be linked twice in the same venue). The
--      concurrent partial reverse-lookup index on (user_id) follows in its own
--      migration file.
--   3. Deterministically links all existing unlinked test club members
--      (146 rows across 7 venues measured on 2026-12-12) to distinct available
--      horse profiles (is_horse IS TRUE AND horse_status = 'available', 1,000
--      available measured on 2026-12-12), each horse used at most once in
--      fixed id order. Staff can link, relink, or unlink any member later by
--      updating or clearing user_id.
BEGIN;
SET LOCAL lock_timeout = '2s';

ALTER TABLE public.commander_members
  ADD COLUMN IF NOT EXISTS user_id uuid;

ALTER TABLE public.commander_members
  DROP CONSTRAINT IF EXISTS commander_members_user_id_fkey;

ALTER TABLE public.commander_members
  ADD CONSTRAINT commander_members_user_id_fkey
  FOREIGN KEY (user_id) REFERENCES public.profiles(id) ON DELETE SET NULL NOT VALID;

ALTER TABLE public.commander_members
  VALIDATE CONSTRAINT commander_members_user_id_fkey;

DO $uq$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.commander_members'::regclass
       AND conname = 'uq_commander_members_venue_user_id'
  ) THEN
    ALTER TABLE public.commander_members
      ADD CONSTRAINT uq_commander_members_venue_user_id
      UNIQUE (venue_id, user_id);
  END IF;
END $uq$;

WITH unlinked_members AS (
  SELECT id, row_number() OVER (ORDER BY venue_id, created_at NULLS LAST, id) AS rn
  FROM public.commander_members
  WHERE user_id IS NULL
),
unused_horses AS (
  SELECT p.id, row_number() OVER (ORDER BY p.id) AS rn
  FROM public.profiles p
  WHERE p.is_horse IS TRUE
    AND p.horse_status = 'available'
    AND NOT EXISTS (
      SELECT 1 FROM public.commander_members m WHERE m.user_id = p.id
    )
)
UPDATE public.commander_members m
SET user_id = h.id
FROM unlinked_members u
JOIN unused_horses h ON h.rn = u.rn
WHERE m.id = u.id;

COMMIT;

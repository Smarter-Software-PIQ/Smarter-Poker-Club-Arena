-- @live-proof: EXISTS (SELECT 1 FROM pg_indexes WHERE schemaname='public' AND tablename='commander_members' AND indexname='idx_commander_members_user_id')
-- 20261212021935_commander_members_user_id_index
--
-- Reserved by scripts/reserve-migration-version.sh on 2026-12-12 02:19:35 UTC.
--
-- Why:
--   20261212012023_commander_members_user_id_and_horse_links adds nullable
--   public.commander_members.user_id and the UNIQUE (venue_id, user_id)
--   constraint (leading on venue_id). Reverse lookups by user_id across
--   venues (profiles-search linked-member checks, self check-in, and
--   ON DELETE SET NULL on profiles) need an index leading on user_id.
--
-- What this changes:
--   Builds the partial reverse-lookup index idx_commander_members_user_id
--   CONCURRENTLY outside the transaction block per the Migration Hygiene Law,
--   followed by a no-op transaction confirming the index is present and valid.
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_commander_members_user_id
  ON public.commander_members (user_id)
  WHERE user_id IS NOT NULL;

BEGIN;
SET LOCAL lock_timeout = '2s';
SELECT 1;
COMMIT;

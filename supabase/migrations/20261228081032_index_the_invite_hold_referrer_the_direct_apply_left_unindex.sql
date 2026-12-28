-- @live-proof: (SELECT count(*) = 1 FROM pg_catalog.pg_index x JOIN pg_catalog.pg_class i ON i.oid = x.indexrelid WHERE x.indisvalid AND i.relnamespace = 'public'::regnamespace AND i.relname = 'idx_growth_referral_holds_referrer_id')
-- 20261228081032_index_the_invite_hold_referrer_the_direct_apply_left_unindex.sql
--
-- World Hub made public.growth_referral_holds by a direct apply on December 27
-- (recorded byte-exact as 20261227183614) with a foreign key no index leads on:
-- referrer_id. Deleting an account would scan the whole relation under its lock.
-- The recording cannot gain a line, so the index arrives here. Read on production
-- 2026-12-28 2:06 AM Chicago: only the primary key on referee_id, zero rows. No
-- hot relation, money or seat row is touched.
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_growth_referral_holds_referrer_id
  ON public.growth_referral_holds (referrer_id);

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';
DO $verify$
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM pg_catalog.pg_index x
      JOIN pg_catalog.pg_class i ON i.oid = x.indexrelid
     WHERE x.indisvalid
       AND i.relnamespace = 'public'::regnamespace
       AND i.relname = 'idx_growth_referral_holds_referrer_id'
  ) THEN
    RAISE EXCEPTION 'the invite hold referrer index is missing or invalid';
  END IF;
END
$verify$;
COMMIT;

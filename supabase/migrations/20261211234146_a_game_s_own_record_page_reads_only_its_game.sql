-- 20261211234146_a_game_s_own_record_page_reads_only_its_game.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- WHAT THIS CHANGES, AND WHY:
--
-- omahaBetReadIsLifetime (lead-19 record19 2026-12-11) loads each game's lifetime bet record on its own chain from
-- public.horse_own_record_hands. fn_horse_own_record_page has no game filter, so each chain paged EVERY family and
-- dropped the others: about 55 MB a chain on the Dec 11 volume and 165 MB at three times it (27.6 s at 6 MB/s, past the
-- 15 s start-up budget), growing with every game's lifetime. This adds fn_horse_own_record_family_page: the same keyset
-- page for ONE family (plo4 | plo5 | nlh), on a (family, accepted_at, hand_key) index. The shared function is unchanged
-- (the long layer reads it; an engine ahead of this migration falls back to it). The index is built CONCURRENTLY
-- ahead of the transaction (the one considered exception to one-transaction DDL, scripts/ci/
-- migration-concurrent-preamble.mjs): the worker appends to this table after every accepted hand, and a plain
-- CREATE INDEX would make those appends wait for the whole build. The transaction then refuses an INVALID leftover
-- of an interrupted build by name before it adds the function.
--
-- Wrap ALL DDL for one change in ONE transaction: every DDL statement fires
-- Supabase's schema-cache reload, which takes ~28s on this database, and ten
-- loose statements mean ten reloads (club-arena CLAUDE.md, production DDL policy).
--
-- Needs ACCESS EXCLUSIVE (or SHARE / SHARE ROW EXCLUSIVE) on a hot table such as
-- clubs, tables or hand_history? Then it waits for the daily 04:00 America/Chicago
-- break (CLAUDE.md section 2 rule 10). Declare it with the rule's header line
-- "install-window: daily-maintenance" (prefixed "-- @", on a line of its own),
-- and optionally name the hot relations this file locks on a second header
-- line "locks: public.clubs, public.tables" (same "-- @" prefix, comma
-- separated, schema-qualified) so the installer sends files sharing a relation
-- together. The locks line orders only; it never widens a timeout.

-- @live-proof: (to_regprocedure('public.fn_horse_own_record_family_page(timestamptz,timestamptz,timestamptz,text,integer,text)') IS NOT NULL) AND EXISTS (SELECT 1 FROM pg_catalog.pg_index i JOIN pg_catalog.pg_class c ON c.oid = i.indexrelid JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relname = 'horse_own_record_hands_family_accepted' AND i.indisvalid AND i.indisready) AND has_function_privilege('service_role', 'public.fn_horse_own_record_family_page(timestamptz,timestamptz,timestamptz,text,integer,text)', 'EXECUTE') AND NOT has_function_privilege('anon', 'public.fn_horse_own_record_family_page(timestamptz,timestamptz,timestamptz,text,integer,text)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_horse_own_record_family_page(timestamptz,timestamptz,timestamptz,text,integer,text)', 'EXECUTE')

CREATE INDEX CONCURRENTLY IF NOT EXISTS horse_own_record_hands_family_accepted
  ON public.horse_own_record_hands (family, accepted_at, hand_key);

BEGIN;

SET LOCAL lock_timeout = '3s';

DO $index_is_valid$
BEGIN
  -- An INVALID leftover of an interrupted build is refused, never accepted.
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_index i
     WHERE i.indexrelid = to_regclass('public.horse_own_record_hands_family_accepted')
       AND i.indrelid = to_regclass('public.horse_own_record_hands')
       AND i.indisvalid AND i.indisready AND i.indislive
       AND pg_catalog.pg_get_indexdef(i.indexrelid) = 'CREATE INDEX horse_own_record_hands_family_accepted ON public.horse_own_record_hands USING btree (family, accepted_at, hand_key)'
  ) THEN
    RAISE EXCEPTION 'horse_own_record_hands_family_accepted is missing, invalid or not the reviewed definition';
  END IF;
END $index_is_valid$;

CREATE OR REPLACE FUNCTION public.fn_horse_own_record_family_page(
  p_from timestamptz, p_through timestamptz, p_after_at timestamptz, p_after_key text, p_limit integer, p_family text)
RETURNS TABLE (hand_key text, family text, accepted_at timestamptz, speed text, version smallint, increments jsonb)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT h.hand_key, h.family, h.accepted_at, h.speed, h.version, h.increments
  FROM public.horse_own_record_hands h
  WHERE h.family = p_family
    AND h.accepted_at > p_from
    AND h.accepted_at <= p_through
    AND (p_after_at IS NULL OR (h.accepted_at, h.hand_key) > (p_after_at, p_after_key))
  ORDER BY h.accepted_at, h.hand_key
  LIMIT least(greatest(coalesce(p_limit, 0), 0), 5000);
$$;

REVOKE ALL ON FUNCTION public.fn_horse_own_record_family_page(timestamptz, timestamptz, timestamptz, text, integer, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_horse_own_record_family_page(timestamptz, timestamptz, timestamptz, text, integer, text)
  TO service_role;

COMMIT;

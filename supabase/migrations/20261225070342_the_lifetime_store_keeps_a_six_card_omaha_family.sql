-- 20261225070342_the_lifetime_store_keeps_a_six_card_omaha_family.sql
-- @live-proof: (SELECT to_regprocedure('public.fn_opponent_hud_store_families()') IS NOT NULL AND to_regprocedure('public.fn_opponent_hud_hands_page_v3(timestamp with time zone,uuid,timestamp with time zone,integer,text)') IS NOT NULL AND EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'opponent_hud_profiles_family_check' AND pg_get_constraintdef(oid) LIKE '%plo6%'))
--
-- THE LIFETIME STORE KEEPS A SIX-CARD OMAHA FAMILY (PLO lane worker plo6mem31, lead-26, 2026-12-25).
--
-- ROOT CAUSE (docs/horse-root-causes.d/six-card-omaha-had-no-lifetime-profile.md). opponent_hud_profiles was created
-- for 'plo4' and 'plo5' (20261120223000) and widened to 'nlh' (20261122024808). Six-card Omaha was never added: the
-- table's family check and the profile functions name three families, the engine's family list names the same three,
-- so the platform kept no lifetime record of anyone's PLO6 play and no PLO6 Horse decision record could store what
-- the platform held on an opponent (`kh`): measured Dec 23 2026, 5,312 of 5,312 PLO6 decisions.
--
-- WHAT THIS CHANGES (additive; no row is rewritten, nothing on the hand-write path, no trigger):
--   1. opponent_hud_profiles_family_check accepts 'plo6' beside the three (NOT VALID + VALIDATE CONSTRAINT, as
--      20261122024808 did: the ADD takes its lock for an instant, the validation reads about 3,700 rows' family).
--   2. fn_opponent_hud_profiles_read / _recent / _upsert accept 'plo6'. Each body below is the function AS INSTALLED
--      in production on 2026-12-25 (pg_get_functiondef, read-only) with the family list widened and nothing else
--      changed: same signature, same compare-and-swap revision rule, same service_role-only EXECUTE.
--   3. fn_opponent_hud_hands_page_v3 (NEW; expand-and-contract): fn_opponent_hud_hands_page_v2 with 'plo6' hands in
--      the page. v2 and fn_opponent_hud_hands_page are left exactly as they are, so the serving engine and the
--      player HUD's catch-up keep reading the three families they read today. PUBLIC FIELDS ONLY, as v2: each player
--      is seat, userId and stack; the only cards returned are the holdings an unmucked showdown revealed. One more
--      argument, p_family (default NULL = every family): the backfill of ONE family pages that family's hands only
--      (server/scripts/opponent-hud-build.ts --family plo6), so the rebuild of 262,000 PLO6 hands does not page the
--      4,000,000 hands of the other three.
--   4. fn_opponent_hud_store_families (NEW): the families this database accepts a profile row for. The engine keeps
--      a store-only family (plo6) only when this function names it, so an engine released before this migration
--      writes no row the check would refuse, and the two lists cannot drift unseen
--      (scripts/ci/test-opponent-hud-upsert-postgres.sh proves the upsert accepts every family it names).
--
-- PLO6 IS ITS OWN FAMILY: its rows, its population row ('*', family 'plo6') and its hands are never a PLO5 row.
-- NO HORSE DECISION CHANGES: nothing reads a 'plo6' profile to decide (the engine's decision families stay plo4,
-- plo5 and nlh); the rows are the platform's record and the decision record's `kh` count only.
--
-- COST: three CREATE OR REPLACE and two CREATE of STABLE/plpgsql service functions and one check constraint on a
-- 3,700-row table the engine writes every 30 minutes. No lock on hand_history, clubs or tables.
-- ROLLBACK: delete family = 'plo6' rows, narrow the check and the three lists back to ('plo4','plo5','nlh'), drop
-- fn_opponent_hud_hands_page_v3 and fn_opponent_hud_store_families (the engine then keeps the three families).
BEGIN;
SET LOCAL lock_timeout = '3s';

ALTER TABLE public.opponent_hud_profiles
  DROP CONSTRAINT IF EXISTS opponent_hud_profiles_family_check,
  ADD CONSTRAINT opponent_hud_profiles_family_check CHECK (family IN ('plo4', 'plo5', 'nlh', 'plo6')) NOT VALID;

ALTER TABLE public.opponent_hud_profiles
  VALIDATE CONSTRAINT opponent_hud_profiles_family_check;

-- The families this database accepts a profile row for (the check above, said once for the engine).
CREATE FUNCTION public.fn_opponent_hud_store_families()
 RETURNS text[]
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
  SELECT ARRAY['plo4', 'plo5', 'nlh', 'plo6']::text[];
$function$;
REVOKE ALL ON FUNCTION public.fn_opponent_hud_store_families() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_opponent_hud_store_families() TO service_role;

-- fn_opponent_hud_profiles_read: as installed, the family list widened to include 'plo6'.
CREATE OR REPLACE FUNCTION public.fn_opponent_hud_profiles_read(p_user_ids text[], p_family text)
 RETURNS SETOF opponent_hud_profiles
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
BEGIN
  IF p_family NOT IN ('plo4','plo5','nlh','plo6') OR coalesce(cardinality(p_user_ids), 0) NOT BETWEEN 1 AND 50 THEN RETURN; END IF;
  RETURN QUERY SELECT p.* FROM public.opponent_hud_profiles p
   WHERE p.family = p_family AND p.user_id = ANY(p_user_ids) ORDER BY p.user_id;
END $function$;
REVOKE ALL ON FUNCTION public.fn_opponent_hud_profiles_read(text[], text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_opponent_hud_profiles_read(text[], text) TO service_role;

-- @probe-for: public.fn_opponent_hud_profiles_read
-- Runs the new body once for the new family (no row yet: an empty read), always undone.
DO $probe$
BEGIN
  PERFORM count(*) FROM public.fn_opponent_hud_profiles_read(ARRAY['*'], 'plo6');
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- fn_opponent_hud_profiles_recent: as installed, the family list widened to include 'plo6'.
CREATE OR REPLACE FUNCTION public.fn_opponent_hud_profiles_recent(p_family text, p_since timestamp with time zone, p_after_user text, p_limit integer)
 RETURNS SETOF opponent_hud_profiles
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
BEGIN
  IF p_family NOT IN ('plo4','plo5','nlh','plo6') OR p_limit NOT BETWEEN 1 AND 500 THEN RETURN; END IF;
  RETURN QUERY SELECT p.* FROM public.opponent_hud_profiles p
   WHERE p.family = p_family AND p.updated_at >= p_since AND p.user_id > coalesce(p_after_user, '')
   ORDER BY p.user_id LIMIT p_limit;
END $function$;
REVOKE ALL ON FUNCTION public.fn_opponent_hud_profiles_recent(text, timestamp with time zone, text, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_opponent_hud_profiles_recent(text, timestamp with time zone, text, integer) TO service_role;

-- @probe-for: public.fn_opponent_hud_profiles_recent
-- Runs the new body once for the new family (nothing updated since now: an empty page), always undone.
DO $probe$
BEGIN
  PERFORM count(*) FROM public.fn_opponent_hud_profiles_recent('plo6', now(), NULL, 1);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- fn_opponent_hud_profiles_upsert: as installed, the family list widened to include 'plo6'.
CREATE OR REPLACE FUNCTION public.fn_opponent_hud_profiles_upsert(p_rows jsonb)
 RETURNS text[]
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  r jsonb;
  refused text[] := '{}';
  n integer := 0;
  k integer;
  uid text;
  fam text;
  base bigint;
  rebuild boolean;
  cur public.opponent_hud_profiles;
BEGIN
  IF jsonb_typeof(p_rows) <> 'array' OR jsonb_array_length(p_rows) > 200 THEN
    RAISE EXCEPTION 'opponent hud upsert: an array of at most 200 rows';
  END IF;
  -- rows are taken in key order whatever order the caller sent them: two callers never lock in opposite orders
  FOR r IN SELECT e FROM jsonb_array_elements(p_rows) e ORDER BY e->>'user_id', e->>'family' LOOP
    n := n + 1;
    uid := coalesce(r->>'user_id', '');
    fam := r->>'family';
    IF fam IS NULL OR fam NOT IN ('plo4','plo5','nlh','plo6') OR uid = ''
       OR jsonb_typeof(r->'profile') IS DISTINCT FROM 'object' OR coalesce((r->>'hands')::bigint, -1) < 0
       OR (r->>'version') IS NULL OR (r->>'wm_ms') IS NULL THEN
      refused := refused || (coalesce(fam, '') || '|' || uid);
      CONTINUE;
    END IF;
    rebuild := coalesce((r->>'rebuild')::boolean, false);
    base := (r->>'base_rev')::bigint;
    IF rebuild THEN
      -- the backfill: the row is replaced whole and its revision moves, so an engine process holding the old row is
      -- refused at its next save and merges its own hands onto this one
      INSERT INTO public.opponent_hud_profiles (user_id, family, version, hands, wm_ms, rev, profile, updated_at)
      VALUES (uid, fam, (r->>'version')::integer, (r->>'hands')::bigint, (r->>'wm_ms')::bigint, 1, r->'profile', now())
      ON CONFLICT (user_id, family) DO UPDATE SET
        version = excluded.version, hands = excluded.hands, wm_ms = excluded.wm_ms,
        rev = public.opponent_hud_profiles.rev + 1, profile = excluded.profile, updated_at = now();
      CONTINUE;
    END IF;
    IF uid IN ('*', '#sync') THEN
      -- the population rows and the sync point hold no per-hand record: the later watermark wins, atomically
      INSERT INTO public.opponent_hud_profiles (user_id, family, version, hands, wm_ms, rev, profile, updated_at)
      VALUES (uid, fam, (r->>'version')::integer, (r->>'hands')::bigint, (r->>'wm_ms')::bigint, 1, r->'profile', now())
      ON CONFLICT (user_id, family) DO UPDATE SET
        version = excluded.version, hands = excluded.hands, wm_ms = excluded.wm_ms,
        rev = public.opponent_hud_profiles.rev + 1, profile = excluded.profile, updated_at = now()
      WHERE NOT (excluded.version = public.opponent_hud_profiles.version AND (
        excluded.hands < public.opponent_hud_profiles.hands OR excluded.wm_ms < public.opponent_hud_profiles.wm_ms));
      GET DIAGNOSTICS k = ROW_COUNT;
      IF k = 0 THEN refused := refused || (fam || '|' || uid); END IF;
      CONTINUE;
    END IF;
    -- A PLAYER'S PROFILE: compare-and-swap on the row revision. The writer names the revision it built on (0: it
    -- found no row). One statement decides under the row's lock; a writer that did not start from the stored row
    -- changes nothing and is told so. No whole-row write can erase hands another process counted.
    IF base IS NULL OR base < 0 THEN
      refused := refused || (fam || '|' || uid);
      CONTINUE;
    END IF;
    UPDATE public.opponent_hud_profiles SET
      version = (r->>'version')::integer, hands = (r->>'hands')::bigint, wm_ms = (r->>'wm_ms')::bigint,
      rev = rev + 1, profile = r->'profile', updated_at = now()
     WHERE user_id = uid AND family = fam AND rev = base;
    GET DIAGNOSTICS k = ROW_COUNT;
    IF k = 0 THEN
      -- no row at that revision: either the row has moved (refused), or there is no row at all (first save)
      INSERT INTO public.opponent_hud_profiles (user_id, family, version, hands, wm_ms, rev, profile, updated_at)
      VALUES (uid, fam, (r->>'version')::integer, (r->>'hands')::bigint, (r->>'wm_ms')::bigint, base + 1,
              r->'profile', now())
      ON CONFLICT (user_id, family) DO NOTHING;
      GET DIAGNOSTICS k = ROW_COUNT;
      IF k = 0 THEN refused := refused || (fam || '|' || uid); END IF;
    END IF;
  END LOOP;
  RETURN refused;
END $function$;
REVOKE ALL ON FUNCTION public.fn_opponent_hud_profiles_upsert(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_opponent_hud_profiles_upsert(jsonb) TO service_role;

-- @probe-for: public.fn_opponent_hud_profiles_upsert
-- Runs the new body once with no row (writes nothing), always undone.
DO $probe$
BEGIN
  PERFORM public.fn_opponent_hud_profiles_upsert('[]'::jsonb);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- fn_opponent_hud_hands_page_v3: fn_opponent_hud_hands_page_v2 as installed, with 'plo6' hands in the page.
CREATE FUNCTION public.fn_opponent_hud_hands_page_v3(p_after_at timestamp with time zone, p_after_id uuid, p_until timestamp with time zone, p_limit integer, p_family text DEFAULT NULL)
 RETURNS TABLE(id uuid, created_at timestamp with time zone, ended_at timestamp with time zone, game_variant text, tournament_id uuid, big_blind numeric, button_seat smallint, bomb_pot jsonb, community_cards text[], community_cards2 text[], rit_boards jsonb, showdown jsonb, winners jsonb, players jsonb, actions jsonb, public_memory_domain jsonb, showdown_reveal jsonb)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
BEGIN
  IF p_limit NOT BETWEEN 1 AND 2000 THEN RETURN; END IF;
  RETURN QUERY
  SELECT h.id, h.created_at, h.ended_at, h.game_variant, h.tournament_id, h.big_blind, h.button_seat,
    h.bomb_pot, h.community_cards, h.community_cards2, h.rit_boards, h.showdown, h.winners,
    (SELECT coalesce(jsonb_agg(jsonb_build_object('seat', p->'seat', 'userId', p->'userId', 'stack', p->'stack')),
       '[]'::jsonb) FROM jsonb_array_elements(h.players) p),
    (SELECT coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
        'seat', a->'seat', 'userId', a->'userId', 'action', a->'action', 'amount', a->'amount', 'stage', a->'stage',
        'dead', a->'dead',
        'publicNode', CASE WHEN a ? 'publicNode' THEN jsonb_build_object(
            'pot', a->'publicNode'->'pot', 'toCall', a->'publicNode'->'toCall',
            'currentBet', a->'publicNode'->'currentBet',
            'seats', (SELECT coalesce(jsonb_agg(s), '[]'::jsonb) FROM jsonb_array_elements(a->'publicNode'->'seats') s
                       WHERE (s->>0)::int = (a->>'seat')::int)) END)) ORDER BY o), '[]'::jsonb)
       FROM jsonb_array_elements(h.actions) WITH ORDINALITY AS x(a, o)),
    h.public_memory_domain,
    (SELECT jsonb_object_agg(e->>'user_id', h.hole_cards -> (e->>'user_id'))
       FROM jsonb_array_elements(CASE WHEN jsonb_typeof(h.showdown) = 'array' THEN h.showdown ELSE '[]'::jsonb END) e
      WHERE e->>'mucked' = 'false'
        AND jsonb_typeof(h.hole_cards) = 'object'
        AND jsonb_typeof(h.hole_cards -> (e->>'user_id')) = 'array')
  FROM public.hand_history h
  WHERE h.game_variant IN ('plo4','plo5','nlh','plo6')
    AND (p_family IS NULL OR h.game_variant = p_family)
    AND h.created_at >= p_after_at
    AND (h.created_at > p_after_at OR (h.created_at = p_after_at AND h.id > p_after_id))
    AND h.created_at <= p_until
  ORDER BY h.created_at, h.id
  LIMIT p_limit;
END $function$;
REVOKE ALL ON FUNCTION public.fn_opponent_hud_hands_page_v3(timestamp with time zone, uuid, timestamp with time zone, integer, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_opponent_hud_hands_page_v3(timestamp with time zone, uuid, timestamp with time zone, integer, text) TO service_role;

-- @probe-for: public.fn_opponent_hud_hands_page_v3
-- Runs the new body once (the last five minutes' hands, at most 5, by the created_at index), always undone.
DO $probe$
BEGIN
  PERFORM count(*) FROM public.fn_opponent_hud_hands_page_v3(now() - interval '5 minutes', '00000000-0000-0000-0000-000000000000'::uuid, now(), 5);
  PERFORM count(*) FROM public.fn_opponent_hud_hands_page_v3(now() - interval '5 minutes', '00000000-0000-0000-0000-000000000000'::uuid, now(), 5, 'plo6');
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;

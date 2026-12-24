-- 20261223045900_a_player_is_told_what_the_24_hour_rule_paid.sql
--
-- OWNER RULE (Dan, 2026-12-22, verbatim): "games are lost or voided 24 hours
-- after they aren't played. make that a rule as well. and it auto pays 1.5x
-- there spin in chips if not played".
--
-- WHY. Migration 20261223021500 settles a Diamond Spins game nobody played and
-- records each settlement in public.diamond_spins_unplayed_settlements. That
-- table is service-role only, so the player whose game was settled had no way
-- to learn it happened: chips arrived in the club wallet with nothing on
-- screen saying why. The client's notice (UnplayedGameNotice) is built and
-- dark, waiting for exactly these two doors.
--
-- WHAT THIS ADDS. Nothing moves a chip or a diamond here.
--   * fn_diamond_spins_unplayed_notices(p_club_id): the caller's own paid or
--     finished settlements in that club that the caller has not acknowledged,
--     oldest first, at most twenty. A voided settlement is never returned: its
--     owner left the club and nothing was paid.
--   * fn_diamond_spins_unplayed_ack(p_club_id, p_ids): records that the caller
--     has read those notices. Idempotent: a second call for the same ids
--     acknowledges nothing and still answers ok. An id that is not the
--     caller's own settlement in that club is ignored, never an error that
--     would reveal it exists.
--   * diamond_spins_unplayed_notice_acks: one row per settlement read. The
--     settlement table itself is not altered (it belongs to 20261223021500 and
--     is insert-only for the rule).
-- NO INDEX. The settlement table gains one row per game left unplayed for a day
-- (nine rows on its first night), so the owner's read is a scan of a page or
-- two. If it ever grows, the index is built CONCURRENTLY in its own migration.
--
-- WHO MAY CALL. Both functions are SECURITY DEFINER, read auth.uid() and act
-- only on the caller's own rows. EXECUTE is granted to authenticated and to
-- nobody else; the tables stay closed to every client role.
--
-- ORDER. This migration refuses to run unless the settlement table of
-- 20261223021500 exists with the columns it reads.
--
-- @live-proof: EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'fn_diamond_spins_unplayed_notices' AND pronamespace = 'public'::regnamespace) AND EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'fn_diamond_spins_unplayed_ack' AND pronamespace = 'public'::regnamespace) AND to_regclass('public.diamond_spins_unplayed_notice_acks') IS NOT NULL

BEGIN;
SET LOCAL lock_timeout = '4s';
SET LOCAL statement_timeout = '8s';

DO $pre$
BEGIN
  IF to_regclass('public.diamond_spins_unplayed_settlements') IS NULL THEN
    RAISE EXCEPTION 'Unplayed Notices Preimage Missing: install 20261223021500 first';
  END IF;
  IF (SELECT count(*) FROM information_schema.columns c
       WHERE c.table_schema = 'public' AND c.table_name = 'diamond_spins_unplayed_settlements'
         AND c.column_name IN ('ref_id', 'kind', 'user_id', 'club_id', 'game', 'outcome',
                               'paid_chips', 'paid_diamonds', 'won_at', 'settled_at')) <> 10 THEN
    RAISE EXCEPTION 'Unplayed Notices Preimage Changed: the settlement table is not the shape this reads';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace
              AND p.proname IN ('fn_diamond_spins_unplayed_notices', 'fn_diamond_spins_unplayed_ack')) THEN
    RAISE EXCEPTION 'Unplayed Notices Preimage Changed: a notice function already exists';
  END IF;
  IF to_regclass('public.diamond_spins_unplayed_notice_acks') IS NOT NULL THEN
    RAISE EXCEPTION 'Unplayed Notices Preimage Changed: the acknowledgement table already exists';
  END IF;
END
$pre$;

CREATE TABLE public.diamond_spins_unplayed_notice_acks (
  ref_id          uuid PRIMARY KEY
                  REFERENCES public.diamond_spins_unplayed_settlements (ref_id),
  user_id         uuid NOT NULL,
  acknowledged_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
COMMENT ON TABLE public.diamond_spins_unplayed_notice_acks IS
  'One row per 24 hour rule settlement its owner has read (20261223045900). Written only by fn_diamond_spins_unplayed_ack; moves no chips and no diamonds.';
ALTER TABLE public.diamond_spins_unplayed_notice_acks ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.diamond_spins_unplayed_notice_acks FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.diamond_spins_unplayed_notice_acks TO service_role;

CREATE FUNCTION public.fn_diamond_spins_unplayed_notices(p_club_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $fn$
DECLARE
  v_user uuid := auth.uid();
BEGIN
  IF v_user IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Sign In To See Your Games');
  END IF;
  IF p_club_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Choose A Club First');
  END IF;
  RETURN jsonb_build_object('ok', true, 'notices', COALESCE((
    SELECT jsonb_agg(jsonb_build_object(
             'id', n.ref_id,
             'kind', n.kind,
             'game', n.game,
             'outcome', n.outcome,
             'paid_chips', n.paid_chips,
             'paid_diamonds', n.paid_diamonds,
             'won_at', n.won_at,
             'settled_at', n.settled_at)
           ORDER BY n.settled_at, n.ref_id)
      FROM (SELECT s.ref_id, s.kind, s.game, s.outcome, s.paid_chips, s.paid_diamonds,
                   s.won_at, s.settled_at
              FROM public.diamond_spins_unplayed_settlements s
             WHERE s.user_id = v_user
               AND s.club_id = p_club_id
               AND s.outcome IN ('paid', 'finished')
               AND (s.paid_chips > 0 OR s.paid_diamonds > 0)
               AND NOT EXISTS (SELECT 1 FROM public.diamond_spins_unplayed_notice_acks k
                                WHERE k.ref_id = s.ref_id)
             ORDER BY s.settled_at, s.ref_id
             LIMIT 20) n), '[]'::jsonb));
END
$fn$;
COMMENT ON FUNCTION public.fn_diamond_spins_unplayed_notices(uuid) IS
  'The caller''s own 24 hour rule settlements in a club that they have not acknowledged: paid or finished only, oldest first, at most twenty (20261223045900). Reads only; moves nothing.';
REVOKE ALL ON FUNCTION public.fn_diamond_spins_unplayed_notices(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_diamond_spins_unplayed_notices(uuid) TO authenticated;

CREATE FUNCTION public.fn_diamond_spins_unplayed_ack(p_club_id uuid, p_ids uuid[])
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $fn$
DECLARE
  v_user uuid := auth.uid();
  v_done integer := 0;
BEGIN
  IF v_user IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Sign In To See Your Games');
  END IF;
  IF p_club_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Choose A Club First');
  END IF;
  IF p_ids IS NULL OR cardinality(p_ids) = 0 THEN
    RETURN jsonb_build_object('ok', true, 'acknowledged', 0);
  END IF;
  IF cardinality(p_ids) > 100 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Too Many Notices At Once');
  END IF;
  -- Only the caller's own settlements in this club. Anything else is ignored,
  -- so the answer never says whether another player's settlement exists.
  INSERT INTO public.diamond_spins_unplayed_notice_acks (ref_id, user_id)
  SELECT s.ref_id, v_user
    FROM public.diamond_spins_unplayed_settlements s
   WHERE s.ref_id = ANY (p_ids)
     AND s.user_id = v_user
     AND s.club_id = p_club_id
  ON CONFLICT (ref_id) DO NOTHING;
  GET DIAGNOSTICS v_done = ROW_COUNT;
  RETURN jsonb_build_object('ok', true, 'acknowledged', v_done);
END
$fn$;
COMMENT ON FUNCTION public.fn_diamond_spins_unplayed_ack(uuid, uuid[]) IS
  'Records that the caller has read their own 24 hour rule notices in a club (20261223045900). Idempotent; ignores ids that are not the caller''s; moves nothing.';
REVOKE ALL ON FUNCTION public.fn_diamond_spins_unplayed_ack(uuid, uuid[]) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_diamond_spins_unplayed_ack(uuid, uuid[]) TO authenticated;

-- Both doors are run once before COMMIT, as a signed-in player, on a
-- settlement built and undone inside the probe: the list returns it, the
-- acknowledgement takes it once and only once, and the list is then empty.
-- @probe-for: public.fn_diamond_spins_unplayed_notices
-- @probe-for: public.fn_diamond_spins_unplayed_ack
DO $probe$
DECLARE
  v_user uuid := md5('unplayed-notices-probe-user')::uuid;
  v_club uuid := md5('unplayed-notices-probe-club')::uuid;
  v_ref  uuid := md5('unplayed-notices-probe-ref')::uuid;
  v_res  jsonb;
BEGIN
  INSERT INTO public.diamond_spins_unplayed_settlements
    (ref_id, kind, user_id, club_id, game, outcome, paid_chips, won_at)
  VALUES (v_ref, 'award', v_user, v_club, 'plinko', 'paid', 1.5, now() - interval '25 hours');
  PERFORM set_config('request.jwt.claims',
    jsonb_build_object('sub', v_user, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', v_user::text, true);
  v_res := public.fn_diamond_spins_unplayed_notices(v_club);
  IF v_res->>'ok' IS DISTINCT FROM 'true' OR jsonb_array_length(v_res->'notices') <> 1
     OR v_res->'notices'->0->>'id' IS DISTINCT FROM v_ref::text THEN
    RAISE EXCEPTION 'Unplayed Notices Probe Failed: the list answered %', v_res;
  END IF;
  v_res := public.fn_diamond_spins_unplayed_ack(v_club, ARRAY[v_ref]);
  IF v_res IS DISTINCT FROM jsonb_build_object('ok', true, 'acknowledged', 1) THEN
    RAISE EXCEPTION 'Unplayed Notices Probe Failed: the first acknowledgement answered %', v_res;
  END IF;
  v_res := public.fn_diamond_spins_unplayed_ack(v_club, ARRAY[v_ref]);
  IF v_res IS DISTINCT FROM jsonb_build_object('ok', true, 'acknowledged', 0) THEN
    RAISE EXCEPTION 'Unplayed Notices Probe Failed: the second acknowledgement answered %', v_res;
  END IF;
  v_res := public.fn_diamond_spins_unplayed_notices(v_club);
  IF jsonb_array_length(v_res->'notices') <> 0 THEN
    RAISE EXCEPTION 'Unplayed Notices Probe Failed: an acknowledged notice was listed again';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;

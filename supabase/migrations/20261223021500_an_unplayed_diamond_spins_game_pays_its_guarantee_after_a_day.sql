-- 20261223021500_an_unplayed_diamond_spins_game_pays_its_guarantee_after_a_day.sql
--
-- OWNER RULE (Dan, 2026-12-22 19:47 Chicago, verbatim): "games are lost or
-- voided 24 hours after they aren't played. make that a rule as well. and it
-- auto pays 1.5x there spin in chips if not played".
--
-- WHY. A bonus game won on the wheel had one way to end: its owner playing it.
-- An award nobody could play stayed pending for ever and kept its reservation:
-- five horses suspended from KINGS CLUB by the 2026-11-09 club split still hold
-- Mines awards from 2026-11-02 (start refused: "Join The Club Before You Play",
-- 6,641.20 chips of Midway cover reserved), two people left Donkey Cross rounds
-- open (2026-10-26, 2026-12-13) and two people never started an award
-- (2026-10-17, 2026-11-09). Crash already settles an abandoned round
-- (20260923173830); the other games had no rule at all.
--
-- THE RULE, IN ONE PLACE. Twenty-four hours after it was won:
--   * an award never started pays its sealed guarantee (150% of the spin, in
--     chips, exactly what fn_wheel_bonus_guarantee already promises) through
--     fn_diamond_game_pay_chips, releases its reservation and becomes 'expired';
--   * an award whose owner is no longer an active member of that club cannot be
--     paid anywhere: it is voided, its reservation released, nothing moves;
--   * a Donkey Cross or Mines round left open is finished through the player's
--     own door (fn_choice_act): one step if none was taken, then cash out. That
--     door already pays at least the guarantee.
-- No new payout arithmetic: every chip moves through the existing audited paths.
-- The schedule is the rule itself (explicit owner instruction above), not a
-- repair of some other path.
--
-- @live-proof: EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'diamond-spins-unplayed-games-24h') AND EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'fn_diamond_spins_expire_unplayed' AND pronamespace = 'public'::regnamespace)

BEGIN;
SET LOCAL lock_timeout = '4s';
SET LOCAL statement_timeout = '60s';

DO $pre$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace
              AND p.proname = 'fn_diamond_spins_expire_unplayed') THEN
    RAISE EXCEPTION 'Unplayed Games Preimage Changed: the function already exists';
  END IF;
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'diamond-spins-unplayed-games-24h') THEN
    RAISE EXCEPTION 'Unplayed Games Preimage Changed: the schedule already exists';
  END IF;
  IF COALESCE(current_setting('cron.timezone', true), '') NOT IN ('GMT', 'UTC', 'Etc/UTC') THEN
    RAISE EXCEPTION 'Unplayed Games Require The Verified UTC Cron Clock';
  END IF;
  IF (SELECT pg_get_constraintdef(c.oid) FROM pg_constraint c
       WHERE c.conrelid = 'public.wheel_bonus_awards'::regclass
         AND c.conname = 'wheel_bonus_awards_status_check')
     IS DISTINCT FROM $c$CHECK ((status = ANY (ARRAY['pending'::text, 'starting'::text, 'redeemed'::text])))$c$ THEN
    RAISE EXCEPTION 'Unplayed Games Preimage Changed: the award status vocabulary moved';
  END IF;
END
$pre$;

ALTER TABLE public.wheel_bonus_awards
  DROP CONSTRAINT wheel_bonus_awards_status_check,
  ADD CONSTRAINT wheel_bonus_awards_status_check
    CHECK (status = ANY (ARRAY['pending'::text, 'starting'::text, 'redeemed'::text, 'expired'::text])),
  DROP CONSTRAINT wheel_bonus_awards_check2,
  ADD CONSTRAINT wheel_bonus_awards_check2 CHECK (
       (status = 'pending'  AND commit_id IS NULL     AND request IS NULL     AND result IS NULL)
    OR (status = 'starting' AND commit_id IS NOT NULL AND request IS NOT NULL AND result IS NULL)
    OR (status = 'redeemed' AND commit_id IS NOT NULL AND request IS NOT NULL AND result IS NOT NULL)
    OR (status = 'expired'  AND commit_id IS NULL     AND request IS NULL     AND result IS NULL));

CREATE TABLE public.diamond_spins_unplayed_settlements (
  ref_id     uuid PRIMARY KEY,
  kind       text NOT NULL CHECK (kind IN ('award', 'round')),
  user_id    uuid NOT NULL,
  club_id    uuid NOT NULL,
  game       text NOT NULL,
  outcome    text NOT NULL CHECK (outcome IN ('paid', 'voided', 'finished')),
  paid_chips numeric NOT NULL DEFAULT 0 CHECK (paid_chips >= 0),
  won_at     timestamptz NOT NULL,
  settled_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK (outcome <> 'voided' OR paid_chips = 0)
);
COMMENT ON TABLE public.diamond_spins_unplayed_settlements IS
  'One row per Diamond Spins award or round the 24 hour rule settled (20261223021500): paid its guarantee, voided because its owner left the club, or finished through the player''s own door.';
ALTER TABLE public.diamond_spins_unplayed_settlements ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.diamond_spins_unplayed_settlements FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON TABLE public.diamond_spins_unplayed_settlements TO service_role;

CREATE FUNCTION public.fn_diamond_spins_expire_unplayed(p_limit integer DEFAULT 100)
RETURNS TABLE(awards_paid integer, awards_voided integer, rounds_finished integer,
              waiting integer, failed integer, ran boolean)
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $fn$
DECLARE
  a public.wheel_bonus_awards;
  r public.diamond_choice_rounds;
  v_id uuid; v_res jsonb; v_pay numeric; v_member boolean;
  v_paid integer := 0; v_void integer := 0; v_fin integer := 0; v_wait integer := 0; v_fail integer := 0;
  v_msg text; v_state text;
  v_cutoff timestamptz := clock_timestamp() - interval '24 hours';
  v_claims text := current_setting('request.jwt.claims', true);
  v_sub text := current_setting('request.jwt.claim.sub', true);
  v_role text := current_setting('request.jwt.claim.role', true);
BEGIN
  IF COALESCE(auth.role(), '') <> 'service_role' AND current_user NOT IN ('postgres', 'supabase_admin') THEN
    RAISE EXCEPTION 'fn_diamond_spins_expire_unplayed: service_role required';
  END IF;
  -- Frozen is WAIT: the rule is the same after the thaw.
  IF public.fn_platform_frozen() THEN
    RETURN QUERY SELECT 0, 0, 0, 0, 0, false; RETURN;
  END IF;
  IF NOT pg_try_advisory_xact_lock(hashtext('fn_diamond_spins_expire_unplayed')) THEN
    RETURN QUERY SELECT 0, 0, 0, 0, 0, false; RETURN;
  END IF;

  -- 1. AWARDS NEVER STARTED.
  FOR v_id IN
    SELECT w.id FROM public.wheel_bonus_awards w
     WHERE w.status = 'pending' AND w.created_at < v_cutoff
     ORDER BY w.created_at, w.id
     LIMIT GREATEST(COALESCE(p_limit, 100), 1)
  LOOP
    BEGIN
      -- The award row first, then config, pool, cover: fn_wheel_bonus_start's order.
      SELECT * INTO a FROM public.wheel_bonus_awards WHERE id = v_id FOR UPDATE;
      IF a.status = 'pending' THEN
        PERFORM 1 FROM public.diamond_game_configs WHERE host_id = a.host_id AND game = a.game FOR UPDATE;
        PERFORM 1 FROM public.diamond_game_pools WHERE host_id = a.host_id AND game = a.game FOR UPDATE;
        PERFORM public.fn_diamond_game_cover_lock(a.host_id, a.host_kind);
        v_member := EXISTS (SELECT 1 FROM public.club_members m
                             WHERE m.club_id = a.club_id AND m.user_id = a.user_id
                               AND COALESCE(m.status, 'active') IN ('active', 'approved'));
        v_pay := 0;
        IF v_member THEN
          v_pay := (public.fn_wheel_bonus_guarantee(a)->>'wheel_minimum_payout_chips')::numeric;
          IF v_pay IS NULL OR v_pay <= 0 OR v_pay > a.reserved_chips THEN
            RAISE EXCEPTION 'Unplayed award % guarantee % is outside its reservation %', a.id, v_pay, a.reserved_chips;
          END IF;
        END IF;
        UPDATE public.diamond_game_pools
           SET reserved_chips = reserved_chips - a.reserved_chips,
               chips_paid = chips_paid + v_pay, updated_at = now()
         WHERE host_id = a.host_id AND game = a.game;
        IF NOT FOUND THEN RAISE EXCEPTION 'Unplayed award % has no pool', a.id; END IF;
        IF v_pay > 0 THEN
          PERFORM public.fn_diamond_game_pay_chips(a.game || '_prize', a.host_id, a.host_kind, a.club_id, a.user_id,
            v_pay, 'unplayed-prize:' || a.id, 'Unplayed Bonus Game Paid 1.5x',
            jsonb_build_object('game', a.game, 'award_id', a.id, 'host_id', a.host_id,
                               'result', 'expired', 'rule', 'unplayed_24h'));
        END IF;
        UPDATE public.wheel_bonus_awards SET status = 'expired' WHERE id = a.id;
        INSERT INTO public.diamond_spins_unplayed_settlements (ref_id, kind, user_id, club_id, game, outcome, paid_chips, won_at)
        VALUES (a.id, 'award', a.user_id, a.club_id, a.game,
                CASE WHEN v_member THEN 'paid' ELSE 'voided' END, v_pay, a.created_at);
        IF v_member THEN v_paid := v_paid + 1; ELSE v_void := v_void + 1; END IF;
      END IF;
    EXCEPTION
      WHEN SQLSTATE 'PMW01' OR lock_not_available OR serialization_failure OR deadlock_detected THEN
        v_wait := v_wait + 1;   -- funding or a live page holds it: next run
      WHEN OTHERS THEN
        GET STACKED DIAGNOSTICS v_msg = MESSAGE_TEXT, v_state = RETURNED_SQLSTATE;
        v_fail := v_fail + 1;
        BEGIN
          PERFORM public.fn_ca_diamond_incident('SPINS:unplayed_award_unsettled', 'warning', NULL, NULL,
            'fn_diamond_spins_expire_unplayed', jsonb_build_object('award_id', v_id, 'sqlstate', v_state, 'sqlerrm', v_msg));
        EXCEPTION WHEN OTHERS THEN NULL;
        END;
    END;
  END LOOP;

  -- 2. DONKEY CROSS AND MINES ROUNDS LEFT OPEN: the player's own door, as the player.
  FOR v_id IN
    SELECT c.id FROM public.diamond_choice_rounds c
     WHERE c.status = 'open' AND c.created_at < v_cutoff
     ORDER BY c.created_at, c.id
     LIMIT GREATEST(COALESCE(p_limit, 100), 1)
  LOOP
    BEGIN
      SELECT * INTO r FROM public.diamond_choice_rounds WHERE id = v_id;
      IF NOT EXISTS (SELECT 1 FROM public.club_members m
                      WHERE m.club_id = r.club_id AND m.user_id = r.user_id
                        AND COALESCE(m.status, 'active') IN ('active', 'approved')) THEN
        v_wait := v_wait + 1;   -- nowhere to pay: it waits for the membership
      ELSE
        PERFORM set_config('request.jwt.claims',
          jsonb_build_object('sub', r.user_id, 'role', 'authenticated')::text, true);
        PERFORM set_config('request.jwt.claim.sub', r.user_id::text, true);
        PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
        IF cardinality(r.picked) = 0 THEN
          v_res := public.fn_choice_act(r.id, 'pick', 0, 0);
          IF v_res->>'ok' IS DISTINCT FROM 'true' THEN
            RAISE EXCEPTION USING ERRCODE = 'PDX01', MESSAGE = COALESCE(v_res->>'error', 'No Answer');
          END IF;
          SELECT * INTO r FROM public.diamond_choice_rounds WHERE id = v_id;
        END IF;
        IF r.status = 'open' THEN
          v_res := public.fn_choice_act(r.id, 'cashout', NULL, cardinality(r.picked));
          IF v_res->>'ok' IS DISTINCT FROM 'true' THEN
            RAISE EXCEPTION USING ERRCODE = 'PDX01', MESSAGE = COALESCE(v_res->>'error', 'No Answer');
          END IF;
          SELECT * INTO r FROM public.diamond_choice_rounds WHERE id = v_id;
        END IF;
        PERFORM set_config('request.jwt.claims', COALESCE(v_claims, ''), true);
        PERFORM set_config('request.jwt.claim.sub', COALESCE(v_sub, ''), true);
        PERFORM set_config('request.jwt.claim.role', COALESCE(v_role, ''), true);
        IF r.status = 'open' THEN
          RAISE EXCEPTION USING ERRCODE = 'PDX01', MESSAGE = 'The Round Is Still Open';
        END IF;
        INSERT INTO public.diamond_spins_unplayed_settlements (ref_id, kind, user_id, club_id, game, outcome, paid_chips, won_at)
        VALUES (r.id, 'round', r.user_id, r.club_id, r.game, 'finished', COALESCE(r.payout_chips, 0), r.created_at);
        v_fin := v_fin + 1;
      END IF;
    EXCEPTION
      WHEN SQLSTATE 'PDX01' OR SQLSTATE 'PMW01' OR lock_not_available OR serialization_failure OR deadlock_detected THEN
        PERFORM set_config('request.jwt.claims', COALESCE(v_claims, ''), true);
        PERFORM set_config('request.jwt.claim.sub', COALESCE(v_sub, ''), true);
        PERFORM set_config('request.jwt.claim.role', COALESCE(v_role, ''), true);
        v_wait := v_wait + 1;
      WHEN OTHERS THEN
        GET STACKED DIAGNOSTICS v_msg = MESSAGE_TEXT, v_state = RETURNED_SQLSTATE;
        PERFORM set_config('request.jwt.claims', COALESCE(v_claims, ''), true);
        PERFORM set_config('request.jwt.claim.sub', COALESCE(v_sub, ''), true);
        PERFORM set_config('request.jwt.claim.role', COALESCE(v_role, ''), true);
        v_fail := v_fail + 1;
        BEGIN
          PERFORM public.fn_ca_diamond_incident('SPINS:unplayed_round_unsettled', 'warning', NULL, NULL,
            'fn_diamond_spins_expire_unplayed', jsonb_build_object('round_id', v_id, 'sqlstate', v_state, 'sqlerrm', v_msg));
        EXCEPTION WHEN OTHERS THEN NULL;
        END;
    END;
  END LOOP;

  RETURN QUERY SELECT v_paid, v_void, v_fin, v_wait, v_fail, true;
END
$fn$;

COMMENT ON FUNCTION public.fn_diamond_spins_expire_unplayed(integer) IS
  'Owner rule 2026-12-22: 24 hours after it was won, an unstarted Diamond Spins award pays its sealed 150% guarantee (or is voided when its owner left the club) and an open Donkey Cross or Mines round is finished through fn_choice_act. Holds no payout arithmetic of its own. Waits out fn_platform_frozen(). Added 20261223021500.';

REVOKE ALL ON FUNCTION public.fn_diamond_spins_expire_unplayed(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_diamond_spins_expire_unplayed(integer) TO service_role;

INSERT INTO public.ca_guard_inventory (kind, object_a, note)
VALUES ('cron', 'diamond-spins-unplayed-games-24h',
        'owner rule 2026-12-22: an unplayed Diamond Spins game pays its 150% guarantee (or is voided) 24 hours after it was won (20261223021500)');

SELECT cron.schedule('diamond-spins-unplayed-games-24h', '7-59/10 * * * *',
  $job$SET statement_timeout = '45s'; SET lock_timeout = '5s'; SELECT public.fn_diamond_spins_expire_unplayed(100);$job$);

COMMIT;

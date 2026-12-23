-- 20261223021500_an_unplayed_diamond_spins_game_pays_its_guarantee_after_24h.sql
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
-- THE RULE, IN ONE PLACE. After twenty-four hours:
--   * an award never started pays its sealed guarantee (150% of the spin, in
--     chips, exactly what fn_wheel_bonus_guarantee already promises) through
--     fn_diamond_game_pay_chips, releases its reservation and becomes 'expired';
--   * an award whose owner is no longer an active member of that club cannot be
--     paid anywhere: it is voided, its reservation released, nothing moves;
--   * a Plinko batch begun and not fully released drops the rest through
--     fn_wheel_plinko_release. Its result was sealed when it began, so the
--     player receives exactly the chips his own drops would have paid;
--   * a Donkey Cross or Mines round left open is finished through the player's
--     own door (fn_choice_act): one step if none was taken, then cash out. That
--     door already pays at least the guarantee. Its day runs from the player's
--     LAST MOVE, so a round being played is never finished under the player;
--   * a Diamonds card never picked is picked through fn_wheel_diamond_cards_pick
--     (card one; the sealed permutation is uniform, so this is a blind pick).
-- No new payout arithmetic: every chip and diamond moves through the existing
-- audited doors. The schedule is the rule itself (explicit owner instruction
-- above), not a repair of some other path.
--
-- periodic-work: the 24 hour rule is the product (owner instruction 2026-12-22, quoted above). Nothing upstream failed, was missed or landed late: a game nobody plays makes no request that could end it, so only the clock can.
--
-- THE LAST MOVE. diamond_choice_rounds has only created_at and a strict
-- immutability trigger (fn_choice_immutable). Neither is touched: an AFTER
-- UPDATE trigger writes the time of each new pick to a side table
-- (diamond_choice_round_moves). This migration refuses to run unless
-- fn_choice_immutable is the body it was written against, and checks after its
-- own DDL that the body and its BEFORE trigger are still exactly that.
--
-- THE ROOT CAUSE. fn_ca_horse_club_split_preflight checked seats, tournaments,
-- cash-outs and balances before a horse left a club, not unfinished Diamond
-- Spins work. It now reports the blocker horse_unfinished_diamond_spins.
--
-- WHO READS THE NEW STATUS. Two readers knew only pending, starting and
-- redeemed. fn_wheel_bonus_state served every award to the game page, whose
-- parser refuses any other status: one expired award among a player's last 50
-- would have left him on "Reconnecting To Your Wheel Award" for that game, with
-- a new award waiting. It now serves no expired award, so cached and native
-- clients need no change. fn_wheel_v2_welcome_spent counted every award that is
-- not redeemed at its full reservation, so an expired welcome award would have
-- held 256.00 chips of the welcome budget after paying 1.50. It now counts what
-- was paid.
--
-- @live-proof: EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'diamond-spins-unplayed-games-24h') AND EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'fn_diamond_spins_expire_unplayed' AND pronamespace = 'public'::regnamespace) AND EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'diamond_choice_round_moved' AND tgrelid = 'public.diamond_choice_rounds'::regclass)

BEGIN;
SET LOCAL lock_timeout = '4s';
SET LOCAL statement_timeout = '8s';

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
  -- The bodies this migration must not weaken or silently replace are the
  -- ones read on production on 2026-12-23.
  IF (SELECT md5(p.prosrc) FROM pg_proc p WHERE p.oid = 'public.fn_choice_immutable()'::regprocedure)
     IS DISTINCT FROM '79d92490b9c8c48f0c64bf4a93745ad1' THEN
    RAISE EXCEPTION 'Unplayed Games Preimage Changed: fn_choice_immutable moved; re-read it first';
  END IF;
  IF (SELECT md5(p.prosrc) FROM pg_proc p WHERE p.oid = 'public.fn_ca_horse_club_split_preflight()'::regprocedure)
     IS DISTINCT FROM '7304cccb250272b9b31ad4c56042ba48' THEN
    RAISE EXCEPTION 'Unplayed Games Preimage Changed: fn_ca_horse_club_split_preflight moved; re-read it first';
  END IF;
  IF (SELECT md5(p.prosrc) FROM pg_proc p WHERE p.oid = 'public.fn_wheel_bonus_state(uuid,text,boolean,text,uuid)'::regprocedure)
     IS DISTINCT FROM '4ae5f5d024940d214c1d3e44fb011530' THEN
    RAISE EXCEPTION 'Unplayed Games Preimage Changed: fn_wheel_bonus_state moved; re-read it first';
  END IF;
  IF (SELECT md5(p.prosrc) FROM pg_proc p WHERE p.oid = 'public.fn_wheel_v2_welcome_spent(uuid)'::regprocedure)
     IS DISTINCT FROM 'b26bf100181d71408221941509808479' THEN
    RAISE EXCEPTION 'Unplayed Games Preimage Changed: fn_wheel_v2_welcome_spent moved; re-read it first';
  END IF;
  -- The three doors this rule only CALLS are held to their contract, not to a
  -- body. Another lane may change what a door does inside without changing
  -- what the rule asks of it (20261223012628 added a promo notice to
  -- fn_wheel_plinko_release while this was written), and a body pin here would
  -- refuse this install for it. The isolated test runs the rule through the
  -- doors' real bodies.
  IF to_regprocedure('public.fn_choice_act(uuid,text,integer,integer)') IS NULL
     OR to_regprocedure('public.fn_wheel_plinko_release(uuid,uuid,boolean)') IS NULL
     OR to_regprocedure('public.fn_wheel_diamond_cards_pick(uuid,smallint)') IS NULL
     OR EXISTS (SELECT 1 FROM pg_proc p
                 WHERE p.oid IN (to_regprocedure('public.fn_choice_act(uuid,text,integer,integer)'),
                                 to_regprocedure('public.fn_wheel_plinko_release(uuid,uuid,boolean)'),
                                 to_regprocedure('public.fn_wheel_diamond_cards_pick(uuid,smallint)'))
                   AND p.prorettype <> 'jsonb'::regtype) THEN
    RAISE EXCEPTION 'Unplayed Games Preimage Changed: a game door is missing or no longer answers jsonb';
  END IF;
END
$pre$;

-- Two phases: added NOT VALID, then validated. Every existing row passed the
-- narrower rules these replace, so the validation finds nothing.
ALTER TABLE public.wheel_bonus_awards
  DROP CONSTRAINT wheel_bonus_awards_status_check,
  ADD CONSTRAINT wheel_bonus_awards_status_check
    CHECK (status = ANY (ARRAY['pending'::text, 'starting'::text, 'redeemed'::text, 'expired'::text])) NOT VALID,
  DROP CONSTRAINT wheel_bonus_awards_check2,
  ADD CONSTRAINT wheel_bonus_awards_check2 CHECK (
       (status = 'pending'  AND commit_id IS NULL     AND request IS NULL     AND result IS NULL)
    OR (status = 'starting' AND commit_id IS NOT NULL AND request IS NOT NULL AND result IS NULL)
    OR (status = 'redeemed' AND commit_id IS NOT NULL AND request IS NOT NULL AND result IS NOT NULL)
    OR (status = 'expired'  AND commit_id IS NULL     AND request IS NULL     AND result IS NULL)) NOT VALID;
ALTER TABLE public.wheel_bonus_awards VALIDATE CONSTRAINT wheel_bonus_awards_status_check;
ALTER TABLE public.wheel_bonus_awards VALIDATE CONSTRAINT wheel_bonus_awards_check2;

CREATE TABLE public.diamond_spins_unplayed_settlements (
  ref_id        uuid PRIMARY KEY,
  kind          text NOT NULL CHECK (kind IN ('award', 'round', 'plinko', 'card')),
  user_id       uuid NOT NULL,
  club_id       uuid NOT NULL,
  game          text NOT NULL,
  outcome       text NOT NULL CHECK (outcome IN ('paid', 'voided', 'finished')),
  paid_chips    numeric NOT NULL DEFAULT 0 CHECK (paid_chips >= 0),
  paid_diamonds bigint NOT NULL DEFAULT 0 CHECK (paid_diamonds >= 0),
  won_at        timestamptz NOT NULL,
  settled_at    timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK (outcome <> 'voided' OR (paid_chips = 0 AND paid_diamonds = 0))
);
COMMENT ON TABLE public.diamond_spins_unplayed_settlements IS
  'One row per Diamond Spins award, Plinko batch, round or Diamonds card the 24 hour rule settled (20261223021500): paid its guarantee, voided because its owner left the club, or finished through the player''s own door.';
ALTER TABLE public.diamond_spins_unplayed_settlements ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.diamond_spins_unplayed_settlements FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT ON TABLE public.diamond_spins_unplayed_settlements TO service_role;

-- THE LAST MOVE OF A ROUND. A side table, written after the fact: the sealed
-- round and fn_choice_immutable are not touched.
CREATE TABLE public.diamond_choice_round_moves (
  round_id uuid PRIMARY KEY REFERENCES public.diamond_choice_rounds(id),
  moved_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
COMMENT ON TABLE public.diamond_choice_round_moves IS
  'When the player last opened a tile or took a step in a Donkey Cross or Mines round. Written by trigger diamond_choice_round_moved; the 24 hour rule counts an open round''s day from here (20261223021500).';
ALTER TABLE public.diamond_choice_round_moves ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.diamond_choice_round_moves FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.diamond_choice_round_moves TO service_role;

CREATE FUNCTION public.fn_choice_round_moved()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $fn$
BEGIN
  INSERT INTO public.diamond_choice_round_moves (round_id, moved_at)
  VALUES (NEW.id, clock_timestamp())
  ON CONFLICT (round_id) DO UPDATE SET moved_at = EXCLUDED.moved_at;
  RETURN NULL;
END
$fn$;
COMMENT ON FUNCTION public.fn_choice_round_moved() IS
  'AFTER UPDATE trigger of diamond_choice_rounds: records the time of each new pick in diamond_choice_round_moves. Reads NEW only and returns NULL, so it cannot change a sealed round. Added 20261223021500.';
REVOKE ALL ON FUNCTION public.fn_choice_round_moved() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER diamond_choice_round_moved
  AFTER UPDATE OF picked ON public.diamond_choice_rounds
  FOR EACH ROW WHEN (NEW.picked IS DISTINCT FROM OLD.picked)
  EXECUTE FUNCTION public.fn_choice_round_moved();

CREATE FUNCTION public.fn_diamond_spins_expire_unplayed(p_limit integer DEFAULT 100)
RETURNS TABLE(awards_paid integer, awards_voided integer, rounds_finished integer,
              plinko_finished integer, cards_picked integer,
              waiting integer, failed integer, ran boolean)
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $fn$
DECLARE
  a public.wheel_bonus_awards;
  r public.diamond_choice_rounds;
  s public.wheel_plinko_sessions;
  s2 public.wheel_plinko_sessions;
  k public.wheel_card_awards;
  v_id uuid; v_res jsonb; v_pay numeric; v_member boolean; v_all boolean;
  v_paid integer := 0; v_void integer := 0; v_fin integer := 0; v_plinko integer := 0; v_cards integer := 0;
  v_wait integer := 0; v_fail integer := 0;
  v_msg text; v_state text;
  v_limit integer := GREATEST(COALESCE(p_limit, 100), 1);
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
    RETURN QUERY SELECT 0, 0, 0, 0, 0, 0, 0, false; RETURN;
  END IF;
  IF NOT pg_try_advisory_xact_lock(hashtext('fn_diamond_spins_expire_unplayed')) THEN
    RETURN QUERY SELECT 0, 0, 0, 0, 0, 0, 0, false; RETURN;
  END IF;

  -- 1. AWARDS NEVER STARTED.
  FOR v_id IN
    SELECT w.id FROM public.wheel_bonus_awards w
     WHERE w.status = 'pending' AND w.created_at < v_cutoff
     ORDER BY w.created_at, w.id
     LIMIT v_limit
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

  -- 2. PLINKO BATCHES BEGUN AND NOT FULLY RELEASED: the player's own door, as
  --    the player. The batch was sealed when it began, so dropping the rest
  --    pays exactly what the player's own drops would have paid; its day runs
  --    from the win.
  FOR v_id IN
    SELECT p.award_id FROM public.wheel_plinko_sessions p
      JOIN public.wheel_bonus_awards w ON w.id = p.award_id
     WHERE NOT p.complete AND p.sealed_result IS NOT NULL AND w.created_at < v_cutoff
     ORDER BY w.created_at, p.award_id
     LIMIT v_limit
  LOOP
    BEGIN
      SELECT * INTO s FROM public.wheel_plinko_sessions WHERE award_id = v_id;
      SELECT * INTO a FROM public.wheel_bonus_awards WHERE id = v_id;
      IF s.complete THEN
        NULL;
      ELSIF NOT EXISTS (SELECT 1 FROM public.club_members m
                         WHERE m.club_id = s.club_id AND m.user_id = s.user_id
                           AND COALESCE(m.status, 'active') IN ('active', 'approved')) THEN
        v_wait := v_wait + 1;   -- nowhere to pay: it waits for the membership
      ELSE
        -- A drop whose funding was refused is retried as the player chose it.
        v_all := COALESCE((SELECT (q.decision->>'all')::boolean FROM public.wheel_midway_prize_claims q
                            WHERE q.prize_key LIKE 'plinko-drop:' || v_id || ':%' AND q.paid_at IS NULL
                            ORDER BY q.created_at LIMIT 1), true);
        PERFORM set_config('request.jwt.claims',
          jsonb_build_object('sub', s.user_id, 'role', 'authenticated')::text, true);
        PERFORM set_config('request.jwt.claim.sub', s.user_id::text, true);
        PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
        -- One request per step, so a run repeated after an unknown outcome
        -- replays the door's own receipt.
        v_res := public.fn_wheel_plinko_release(v_id,
          md5('unplayed-24h:' || v_id || ':' || s.released_count || ':' || v_all)::uuid, v_all);
        PERFORM set_config('request.jwt.claims', COALESCE(v_claims, ''), true);
        PERFORM set_config('request.jwt.claim.sub', COALESCE(v_sub, ''), true);
        PERFORM set_config('request.jwt.claim.role', COALESCE(v_role, ''), true);
        SELECT * INTO s2 FROM public.wheel_plinko_sessions WHERE award_id = v_id;
        IF s2.complete THEN
          INSERT INTO public.diamond_spins_unplayed_settlements (ref_id, kind, user_id, club_id, game, outcome, paid_chips, won_at)
          VALUES (v_id, 'plinko', s.user_id, s.club_id, 'plinko', 'finished',
                  s2.released_chips - s.released_chips, a.created_at);
          v_plinko := v_plinko + 1;
        ELSIF s2.released_count > s.released_count THEN
          v_wait := v_wait + 1;   -- one reserved drop paid; the rest on the next run
        ELSE
          RAISE EXCEPTION USING ERRCODE = 'PDX01', MESSAGE = COALESCE(v_res->>'error', 'The Batch Is Still Open');
        END IF;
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
          PERFORM public.fn_ca_diamond_incident('SPINS:unplayed_plinko_unsettled', 'warning', NULL, NULL,
            'fn_diamond_spins_expire_unplayed', jsonb_build_object('award_id', v_id, 'sqlstate', v_state, 'sqlerrm', v_msg));
        EXCEPTION WHEN OTHERS THEN NULL;
        END;
    END;
  END LOOP;

  -- 3. DONKEY CROSS AND MINES ROUNDS LEFT OPEN: the player's own door, as the
  --    player. The day runs from the LAST MOVE (diamond_choice_round_moves),
  --    read again under the round's own locks, so a round being played is
  --    never finished under the player.
  FOR v_id IN
    SELECT c.id FROM public.diamond_choice_rounds c
      LEFT JOIN public.diamond_choice_round_moves mv ON mv.round_id = c.id
     WHERE c.status = 'open' AND COALESCE(mv.moved_at, c.created_at) < v_cutoff
     ORDER BY c.created_at, c.id
     LIMIT v_limit
  LOOP
    BEGIN
      SELECT * INTO r FROM public.diamond_choice_rounds WHERE id = v_id;
      -- fn_choice_act's own order: config, pool, cover, then the round.
      PERFORM 1 FROM public.diamond_game_configs WHERE host_id = r.host_id AND game = r.game FOR UPDATE;
      PERFORM 1 FROM public.diamond_game_pools WHERE host_id = r.host_id AND game = r.game FOR UPDATE;
      PERFORM public.fn_diamond_game_cover_lock(r.host_id, r.host_kind);
      SELECT * INTO r FROM public.diamond_choice_rounds WHERE id = v_id FOR UPDATE;
      IF r.status <> 'open'
         OR COALESCE((SELECT mv.moved_at FROM public.diamond_choice_round_moves mv WHERE mv.round_id = r.id),
                     r.created_at) >= v_cutoff THEN
        NULL;   -- the player finished it or moved again: it is his
      ELSIF NOT EXISTS (SELECT 1 FROM public.club_members m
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

  -- 4. DIAMONDS CARDS NEVER PICKED: the player's own door. It checks that the
  --    caller's session is live, and a schedule has no browser session, so the
  --    sweep goes in as what it is (service_role) acting for the card's owner.
  --    After the sections above, so an earlier prize in the same queue is
  --    settled first; a card still behind one waits for the next run.
  FOR v_id IN
    SELECT c.id FROM public.wheel_card_awards c
     WHERE c.status = 'pending' AND c.created_at < v_cutoff
     ORDER BY c.created_at, c.id
     LIMIT v_limit
  LOOP
    BEGIN
      SELECT * INTO k FROM public.wheel_card_awards WHERE id = v_id;
      IF k.status <> 'pending' THEN
        NULL;
      ELSIF NOT EXISTS (SELECT 1 FROM public.club_members m
                         WHERE m.club_id = k.club_id AND m.user_id = k.user_id
                           AND COALESCE(m.status, 'active') IN ('active', 'approved')) THEN
        v_wait := v_wait + 1;   -- it waits for the membership
      ELSE
        PERFORM set_config('request.jwt.claims',
          jsonb_build_object('sub', k.user_id, 'role', 'service_role')::text, true);
        PERFORM set_config('request.jwt.claim.sub', k.user_id::text, true);
        PERFORM set_config('request.jwt.claim.role', 'service_role', true);
        v_res := public.fn_wheel_diamond_cards_pick(v_id, 1::smallint);
        PERFORM set_config('request.jwt.claims', COALESCE(v_claims, ''), true);
        PERFORM set_config('request.jwt.claim.sub', COALESCE(v_sub, ''), true);
        PERFORM set_config('request.jwt.claim.role', COALESCE(v_role, ''), true);
        IF v_res->>'ok' IS DISTINCT FROM 'true' THEN
          RAISE EXCEPTION USING ERRCODE = 'PDX01', MESSAGE = COALESCE(v_res->>'error', 'No Answer');
        END IF;
        INSERT INTO public.diamond_spins_unplayed_settlements (ref_id, kind, user_id, club_id, game, outcome, paid_diamonds, won_at)
        VALUES (v_id, 'card', k.user_id, k.club_id, 'cards', 'finished',
                COALESCE((v_res->>'paid_diamonds')::bigint, 0), k.created_at);
        v_cards := v_cards + 1;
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
          PERFORM public.fn_ca_diamond_incident('SPINS:unplayed_card_unsettled', 'warning', NULL, NULL,
            'fn_diamond_spins_expire_unplayed', jsonb_build_object('card_award_id', v_id, 'sqlstate', v_state, 'sqlerrm', v_msg));
        EXCEPTION WHEN OTHERS THEN NULL;
        END;
    END;
  END LOOP;

  RETURN QUERY SELECT v_paid, v_void, v_fin, v_plinko, v_cards, v_wait, v_fail, true;
END
$fn$;

COMMENT ON FUNCTION public.fn_diamond_spins_expire_unplayed(integer) IS
  'Owner rule 2026-12-22: after 24 hours an unstarted Diamond Spins award pays its sealed 150% guarantee (or is voided when its owner left the club), a Plinko batch drops the rest through fn_wheel_plinko_release, an open Donkey Cross or Mines round idle since its last move is finished through fn_choice_act, and an unpicked Diamonds card is picked through fn_wheel_diamond_cards_pick. Holds no payout arithmetic of its own. Waits out fn_platform_frozen(). Added 20261223021500.';

REVOKE ALL ON FUNCTION public.fn_diamond_spins_expire_unplayed(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_diamond_spins_expire_unplayed(integer) TO service_role;

-- THE ROOT CAUSE: the horse club split's departure check now names unfinished
-- Diamond Spins work. The body is production's (md5 pinned above) with one
-- declaration and one blocker added; nothing else is changed.
CREATE OR REPLACE FUNCTION public.fn_ca_horse_club_split_preflight()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_blockers jsonb := '[]'::jsonb;
  v_week_end timestamptz := '2026-11-02 08:00:00+00';
  v_n bigint;
  v_owed jsonb;
  v_spins bigint;
BEGIN
  IF NOT public.fn_caller_is_engine() THEN RAISE EXCEPTION 'service_role_required' USING ERRCODE='42501'; END IF;

  -- The week's rakeback must be paid first, and nothing of it still owed.
  IF NOT EXISTS (SELECT 1 FROM public.weekly_accounting_payout_pauses p
                  WHERE p.period_end = v_week_end AND p.phase = 'released'
                    AND coalesce(p.result->>'success','') = 'true') THEN
    v_blockers := v_blockers || jsonb_build_array(jsonb_build_object('blocker','weekly_payout_not_released','period_end',v_week_end));
  END IF;
  BEGIN
    v_owed := smarter_private.weekly_payout_scope_plan(v_week_end, now());
  EXCEPTION WHEN OTHERS THEN
    v_owed := jsonb_build_array(jsonb_build_object('error', SQLERRM));
  END;
  IF jsonb_array_length(coalesce(v_owed,'[]'::jsonb)) > 0 THEN
    v_blockers := v_blockers || jsonb_build_array(jsonb_build_object('blocker','weekly_payout_scopes_still_owed','owed',v_owed));
  END IF;

  IF EXISTS (SELECT 1 FROM public.ca_horse_fleet_policy f WHERE f.scope='global' AND coalesce(f.enabled,true)) THEN
    v_blockers := v_blockers || jsonb_build_array(jsonb_build_object('blocker','horse_fleet_enabled'));
  END IF;

  SELECT count(*) INTO v_n FROM public.table_seats ts JOIN public.profiles p ON p.id=ts.user_id AND p.is_horse
    JOIN public.tables t ON t.id = ts.table_id
   WHERE ts.left_at IS NULL AND t.tournament_id IS NULL;
  IF v_n > 0 THEN v_blockers := v_blockers || jsonb_build_array(jsonb_build_object('blocker','horse_live_cash_seats','count',v_n)); END IF;

  -- Tournament entries no longer block (20261102191900): a membership an open entry is
  -- paid from is swept now and departs when its events finish (stage settling).
  SELECT count(*) INTO v_n FROM public.tournament_players tp JOIN public.profiles p ON p.id=tp.user_id AND p.is_horse
    JOIN public.tournaments t ON t.id=tp.tournament_id
   WHERE lower(coalesce(tp.status::text,'')) IN ('registered','playing')
     AND upper(coalesce(t.status::text,'')) NOT IN ('COMPLETED','CANCELLED');

  SELECT count(*) INTO v_n FROM public.cashout_requests cr JOIN public.profiles p ON p.id=cr.player_id AND p.is_horse
   WHERE cr.status IN ('pending','approved');
  IF v_n > 0 THEN v_blockers := v_blockers || jsonb_build_array(jsonb_build_object('blocker','horse_cashouts','count',v_n)); END IF;

  SELECT count(*) INTO v_n FROM public.chip_escrow_holds h JOIN public.profiles p ON p.id=h.user_id AND p.is_horse
   WHERE h.status='held';
  IF v_n > 0 THEN v_blockers := v_blockers || jsonb_build_array(jsonb_build_object('blocker','horse_escrow','count',v_n)); END IF;

  SELECT count(*) INTO v_n FROM public.tournament_tickets tt JOIN public.profiles p ON p.id=tt.holder_id AND p.is_horse
   WHERE tt.status='issued';
  IF v_n > 0 THEN v_blockers := v_blockers || jsonb_build_array(jsonb_build_object('blocker','horse_tickets','count',v_n)); END IF;

  SELECT count(*) INTO v_n FROM public.club_members cm JOIN public.profiles p ON p.id=cm.user_id AND p.is_horse
   WHERE abs(coalesce(cm.held_chips,0))+abs(coalesce(cm.locked_chips,0))+abs(coalesce(cm.promo_balance,0))
        +abs(coalesce(cm.credit_used,0))+abs(coalesce(cm.diamonds,0)) <> 0;
  IF v_n > 0 THEN v_blockers := v_blockers || jsonb_build_array(jsonb_build_object('blocker','horse_unreconciled_member_balances','count',v_n)); END IF;

  SELECT count(*) INTO v_n FROM public.agents a JOIN public.profiles p ON p.id=a.user_id AND p.is_horse
   WHERE abs(coalesce(a.player_wallet_balance,0))+abs(coalesce(a.player_balance,0))+abs(coalesce(a.promo_balance,0))
        +abs(coalesce(a.credit_used,0)) <> 0;
  IF v_n > 0 THEN v_blockers := v_blockers || jsonb_build_array(jsonb_build_object('blocker','horse_unreconciled_agent_balances','count',v_n)); END IF;

  -- Unfinished Diamond Spins work blocks a departure (20261223021500). The
  -- 2026-11-09 split suspended five horses that held unplayed Mines awards; a
  -- departed member cannot start an award, so 6,641.20 chips stayed reserved.
  SELECT count(*) INTO v_spins
    FROM (SELECT a.user_id, a.club_id FROM public.wheel_bonus_awards a WHERE public.fn_wheel_bonus_unfinished(a)
          UNION
          SELECT r.user_id, r.club_id FROM public.diamond_choice_rounds r WHERE r.status = 'open'
          UNION
          SELECT c.user_id, c.club_id FROM public.wheel_card_awards c WHERE c.status = 'pending'
          UNION
          SELECT s.user_id, s.club_id FROM public.wheel_plinko_sessions s WHERE NOT s.complete) w
    JOIN public.profiles p ON p.id = w.user_id AND p.is_horse
   WHERE w.club_id IS DISTINCT FROM public.fn_ca_horse_assigned_club(w.user_id);
  IF v_spins > 0 THEN v_blockers := v_blockers || jsonb_build_array(jsonb_build_object('blocker','horse_unfinished_diamond_spins','memberships',v_spins)); END IF;

  RETURN jsonb_build_object('ready', jsonb_array_length(v_blockers) = 0, 'blockers', v_blockers,
    'open_horse_tournament_entries', v_n,
    'phase', public.fn_ca_horse_split_phase(), 'checked_at', clock_timestamp());
END $function$;
-- @probe-exempt: public.fn_ca_horse_club_split_preflight measured 61 s on production (it reads the week's payout plan), beyond the 12 s install budget; its exact preimage md5 is pinned above, the one added query measured 43 ms on production read-only, and the whole new body runs on isolated PostgreSQL in tests/unit/anUnplayedDiamondSpinsGameSettlesAfterADay.pg.test.ts
-- Production's grants, restated: the operator and the engine only.
REVOKE ALL ON FUNCTION public.fn_ca_horse_club_split_preflight() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_horse_club_split_preflight() TO service_role;

-- THE READERS OF THE NEW STATUS. Production's bodies (md5 pinned above) with only
-- the expired award added; no quote, prize or payout line is changed.
CREATE OR REPLACE FUNCTION public.fn_wheel_bonus_state(p_club_id uuid, p_game text, p_double boolean DEFAULT false, p_mode text DEFAULT NULL::text, p_award_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE a public.wheel_bonus_awards;awards jsonb;v_state jsonb;v_award jsonb;total bigint;cap integer;rate integer;prizes numeric[];lim integer:=0;k integer;v_paid bigint;v_floor numeric;
BEGIN
 IF auth.uid() IS NULL THEN RETURN jsonb_build_object('ok',false,'error','Sign In To Play'); END IF;
 IF p_game IS NULL OR p_game NOT IN('plinko','crash','crossing','mines') OR p_double IS NULL THEN RETURN jsonb_build_object('ok',false,'error','Choose A Bonus Game'); END IF;
 SELECT * INTO a FROM public.wheel_bonus_awards WHERE user_id=auth.uid() AND club_id=p_club_id AND game=p_game AND status<>'expired' AND (p_award_id IS NULL OR id=p_award_id)
 ORDER BY (status='pending') DESC,created_at DESC LIMIT 1;
 -- An award the 24 hour rule ended is served to no page: every client reads only pending and redeemed (20261223021500).
 IF p_award_id IS NOT NULL AND a.id IS NULL AND NOT EXISTS(SELECT 1 FROM public.wheel_bonus_awards x WHERE x.id=p_award_id AND x.user_id=auth.uid() AND x.club_id=p_club_id AND x.game=p_game AND x.status='expired') THEN RETURN jsonb_build_object('ok',false,'error','This Bonus Award Does Not Match This Game'); END IF;
 SELECT COALESCE(jsonb_agg(public.fn_wheel_bonus_public_award(x,p_double) ORDER BY (x.status='pending') DESC,x.created_at DESC),'[]') INTO awards FROM
  (SELECT * FROM public.wheel_bonus_awards WHERE user_id=auth.uid() AND club_id=p_club_id AND game=p_game AND status<>'expired' ORDER BY (status='pending') DESC,created_at DESC LIMIT 50) x;
 IF p_game IN('crossing','mines') THEN v_state:=public.fn_choice_state(p_club_id,p_game,public.fn_choice_mode(p_game),100);
 ELSE v_state:=public.fn_diamond_game_state(p_club_id,p_game); END IF;
 v_state:=v_state||jsonb_build_object('club_id',p_club_id,'game',p_game);
 IF a.id IS NOT NULL THEN
  v_award:=public.fn_wheel_bonus_public_award(a,p_double);total:=(v_award->>'bet_diamonds')::bigint;cap:=(v_award->>'cap_cents')::integer;rate:=public.fn_ca_bridge_rate();
  v_state:=v_state||jsonb_build_object('cap_cents',cap,'bet_diamonds',total,'bets',jsonb_build_array(jsonb_build_object('bet_diamonds',total,'bet_chips',total::numeric/rate,'cap_cents',cap,'playable',cap>=101)));
  IF v_award->>'payout_rules_version'='2' THEN v_state:=v_state||jsonb_build_object('payout_rules_version',2,'wheel_minimum_payout_chips',v_award->'wheel_minimum_payout_chips','wheel_diamonds_per_chip',v_award->'wheel_diamonds_per_chip')||jsonb_strip_nulls(jsonb_build_object('wheel_contract_version',v_award->'wheel_contract_version')); END IF;
  v_paid:=a.entry_diamonds+(total-a.base_diamonds);
  v_floor:=public.fn_diamond_bonus_floor(total::numeric/rate,a.boost_multiplier,v_paid,rate);
  -- What this award starts with, from the server, so the client can show the guarantee before Start.
  v_state:=v_state||jsonb_build_object('mode',public.fn_choice_mode(p_game),'plinko_table',public.fn_plinko_table_for_floor(total::numeric/rate,v_floor),
   'minimum_payout_chips',v_floor,'guarantee',CASE WHEN a.boost_multiplier=2 THEN 'super' ELSE 'standard' END,
   'payout_version',CASE WHEN p_game='crossing' THEN 8 WHEN p_game='crash' THEN 7 WHEN p_game='mines' AND COALESCE((v_award->>'wheel_minimum_payout_chips')::numeric,0)>0 THEN 9 WHEN p_game='mines' THEN 5 ELSE 4 END,'paid_diamonds',v_paid,'cashout_floor_cents',CASE WHEN p_game='crash' THEN 126 ELSE 111 END,'crash_floor_cents',CASE WHEN p_game='crash' THEN (SELECT div(t.return_cents*100,t.bet_cents) FROM public.fn_crash_v7_terms(total::numeric/rate,v_floor,(v_award->>'wheel_minimum_payout_chips')::numeric) t) ELSE 110 END,
   'crash_return_ppm',CASE WHEN p_game='crash' THEN (SELECT div(t.return_cents*1000000,t.bet_cents)::integer FROM public.fn_crash_v7_terms(total::numeric/rate,v_floor,(v_award->>'wheel_minimum_payout_chips')::numeric) t) END,
   'plinko_denominations',(SELECT COALESCE(jsonb_agg(DISTINCT d ORDER BY d),'[]'::jsonb) FROM unnest(ARRAY[1,2,4,5,10,20,25,50,100,250,500,total]) d WHERE total%d=0 AND total/d BETWEEN 1 AND 100));

  IF p_game IN('crossing','mines') THEN
   IF p_game='crossing' AND v_award->>'wheel_minimum_payout_chips' IS NOT NULL THEN
    v_floor:=greatest(v_floor,(v_award->>'wheel_minimum_payout_chips')::numeric);
   END IF;
   prizes:=public.fn_choice_prizes_v9(p_game,public.fn_choice_mode(p_game),total::numeric/rate,v_floor,COALESCE((v_award->>'wheel_minimum_payout_chips')::numeric,0));
   FOR k IN 1..cardinality(prizes) LOOP EXIT WHEN ceil(prizes[k]*100)/100>total::numeric/rate*cap/100;lim:=k;END LOOP;
   v_state:=v_state||jsonb_build_object('max_steps',lim,'prizes',to_jsonb(COALESCE(prizes[1:lim],'{}'::numeric[])));
  ELSIF p_game='plinko' THEN
   v_state:=jsonb_set(v_state,'{tables}',COALESCE((SELECT jsonb_agg(t||jsonb_build_object('available',(t->>'max_multiplier_cents')::integer<=cap)) FROM jsonb_array_elements(v_state->'tables') t),'[]'::jsonb));
  END IF;
 END IF;
 RETURN jsonb_build_object('ok',true,'contract_version',2,'enabled',public.fn_wheel_v2_enabled(),'award',v_award,'awards',awards,'game_state',v_state);
END $function$;
REVOKE ALL ON FUNCTION public.fn_wheel_bonus_state(uuid,text,boolean,text,uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_wheel_bonus_state(uuid,text,boolean,text,uuid) TO authenticated, service_role;

-- @probe-for: public.fn_wheel_bonus_state
DO $probe$
BEGIN
  -- A signed-in stranger asking for an award that does not exist runs the changed lookup and nothing after it.
  PERFORM set_config('request.jwt.claim.sub', gen_random_uuid()::text, true);
  IF public.fn_wheel_bonus_state(gen_random_uuid(), 'mines', false, NULL, gen_random_uuid())->>'error'
     IS DISTINCT FROM 'This Bonus Award Does Not Match This Game' THEN
    RAISE EXCEPTION 'fn_wheel_bonus_state no longer refuses an award that is not the caller''s';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

CREATE OR REPLACE FUNCTION public.fn_wheel_v2_welcome_spent(p_host uuid)
 RETURNS numeric
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
 SELECT COALESCE(sum(CASE WHEN a.id IS NULL THEN s.prize_value_chips
 WHEN a.status='expired' THEN COALESCE((SELECT u.paid_chips FROM public.diamond_spins_unplayed_settlements u WHERE u.ref_id=a.id),0)
 WHEN a.status<>'redeemed' THEN a.reserved_chips
 WHEN a.game='crash' THEN COALESCE((SELECT CASE WHEN r.status='open' THEN r.reserved_chips ELSE r.payout_chips END FROM public.crash_rounds r WHERE r.commit_id=a.commit_id),a.reserved_chips)
 WHEN a.game IN('crossing','mines') THEN COALESCE((SELECT CASE WHEN r.status='open' THEN r.reserved_chips ELSE r.payout_chips END FROM public.diamond_choice_rounds r WHERE r.commit_id=a.commit_id),a.reserved_chips)
 ELSE COALESCE((a.result->>'payout_chips')::numeric,a.reserved_chips) END),0)
 FROM public.wheel_spins s JOIN public.wheel_configs cfg ON cfg.host_id=s.host_id LEFT JOIN public.wheel_bonus_awards a ON a.spin_id=s.id
 WHERE s.host_id=p_host AND s.is_welcome AND (cfg.welcome_budget_period_days=0 OR s.created_at>=now()-make_interval(days=>cfg.welcome_budget_period_days))
$function$;
REVOKE ALL ON FUNCTION public.fn_wheel_v2_welcome_spent(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_wheel_v2_welcome_spent(uuid) TO service_role;

-- NOTHING ABOVE WEAKENED THE SEALED ROUND: same body, same BEFORE trigger.
DO $post$
BEGIN
  IF (SELECT md5(p.prosrc) FROM pg_proc p WHERE p.oid = 'public.fn_choice_immutable()'::regprocedure)
     IS DISTINCT FROM '79d92490b9c8c48f0c64bf4a93745ad1' THEN
    RAISE EXCEPTION 'Unplayed Games Postimage Wrong: fn_choice_immutable changed';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger t
                  WHERE t.tgrelid = 'public.diamond_choice_rounds'::regclass
                    AND t.tgname = 'diamond_choice_immutable' AND t.tgenabled = 'O'
                    AND t.tgfoid = 'public.fn_choice_immutable()'::regprocedure
                    AND (t.tgtype & 2) = 2 AND (t.tgtype & 8) = 8 AND (t.tgtype & 16) = 16) THEN
    RAISE EXCEPTION 'Unplayed Games Postimage Wrong: the immutability trigger is not the BEFORE DELETE OR UPDATE row trigger';
  END IF;
  -- Post-images: the three functions redefined here are the bodies written above.
  IF (SELECT md5(p.prosrc) FROM pg_proc p WHERE p.oid = 'public.fn_wheel_bonus_state(uuid,text,boolean,text,uuid)'::regprocedure)
     IS DISTINCT FROM '2233c22566ba1e46eb1f0841b19bfcb6' THEN
    RAISE EXCEPTION 'Unplayed Games Postimage Wrong: fn_wheel_bonus_state';
  END IF;
  IF (SELECT md5(p.prosrc) FROM pg_proc p WHERE p.oid = 'public.fn_wheel_v2_welcome_spent(uuid)'::regprocedure)
     IS DISTINCT FROM 'f74f70a3b0804395e273c31f4d24403a' THEN
    RAISE EXCEPTION 'Unplayed Games Postimage Wrong: fn_wheel_v2_welcome_spent';
  END IF;
  IF (SELECT md5(p.prosrc) FROM pg_proc p WHERE p.oid = 'public.fn_ca_horse_club_split_preflight()'::regprocedure)
     IS DISTINCT FROM '2502b81244aa934dc851ddecfee83b2b' THEN
    RAISE EXCEPTION 'Unplayed Games Postimage Wrong: fn_ca_horse_club_split_preflight';
  END IF;
END
$post$;

INSERT INTO public.ca_guard_inventory (kind, object_a, note)
VALUES ('cron', 'diamond-spins-unplayed-games-24h',
        'owner rule 2026-12-22: an unplayed Diamond Spins game pays its 150% guarantee (or is voided) 24 hours after it was won (20261223021500)');

SELECT cron.schedule('diamond-spins-unplayed-games-24h', '2-59/10 * * * *',
  $job$SET statement_timeout = '45s'; SET lock_timeout = '5s'; SELECT public.fn_diamond_spins_expire_unplayed(100);$job$);

COMMIT;

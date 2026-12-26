-- PROMO CHIPS CAN BE CASHED OUT WHEN THE WHOLE 4X IS PAID. NO STEPS.
--
-- Dan, December 25, 2026, 17:14 Chicago: "REMOVE ANYTHING AND EVERYTHING RELATED TO
-- A 5% RULE AND MAKE SURE THAT WE ARE STRICTLY USING THE 4X AND 2X PROFIT RULES,
-- WITH THE 14 DAY WAITING PERIOD". This replaces 20261225164854 (5% steps) and the
-- quarters of 20261224210848.
--
-- A player has all his promo chips from the first second and can play every one.
-- To cash them out: 4x their amount in fees, then 2x what he won with them, and 14
-- days since signup (ca_promo_only_policy, unchanged and checked below).
--
-- Chips a step already freed stay free: nothing is taken back. The fees those steps
-- used still count toward the same promo's 4x, through fn_ca_promo_fees_spent, which
-- is unchanged. Their receipts stay as history; the CHECK refuses a new one.
-- The December 26 Terms say the same and are accepted here before the app asks.
--
-- LOCKS: ca_promo_unlock_receipts, for one CHECK on a few thousand rows.
-- No chips move in this file.
--
-- @replaces-md5: public.fn_ca_promo_unlock_paid(uuid,uuid,boolean)=49fcbd80b608a564b3868c0a3e95c43b
-- @replaces-md5: public.fn_ca_promo_unlock_is_due(uuid,uuid,boolean)=5bacc1104979700c5873bbc1c315a700
-- @replaces-md5: public.fn_ca_promo_play_through_summary(uuid,uuid)=cb926fa10884f276357a9f632546621d
-- @replaces-md5: smarter_private.promo_rule_words(text,uuid,uuid,uuid[],text,numeric,numeric)=533520ad83a530e61533700593aff37b
-- @replaces-md5: public.sp_ca_promo_profit_hourly_sweep(integer)=e65a9ebb9c078bf1ae325292edd27c5c
-- @replaces-md5: public.fn_ca_accept_terms_revision(uuid,text)=6622fa978a73b53eef7c66ac1edce82e
-- @live-proof: position('WHOLE_4X_20261225' in pg_get_functiondef('public.fn_ca_promo_unlock_paid(uuid,uuid,boolean)'::regprocedure)) > 0 AND to_regprocedure('public.fn_ca_promo_unlock_parts(numeric)') IS NULL AND position('2026-12-26-c88157f0fe748ea6' in pg_get_functiondef('public.fn_ca_accept_terms_revision(uuid,text)'::regprocedure)) > 0

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

-- A part-unlock can no longer be written. The ones before this date are history.
ALTER TABLE public.ca_promo_unlock_receipts DROP CONSTRAINT ca_promo_unlock_receipts_step_check;
ALTER TABLE public.ca_promo_unlock_receipts ADD CONSTRAINT ca_promo_unlock_receipts_step_check
  CHECK (step IN ('final', 'winnings') OR unlocked_at < timestamptz '2026-12-27 00:00:00-06') NOT VALID;
ALTER TABLE public.ca_promo_unlock_receipts VALIDATE CONSTRAINT ca_promo_unlock_receipts_step_check;

CREATE OR REPLACE FUNCTION public.fn_ca_promo_unlock_paid(p_club uuid, p_user uuid, p_winnings boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  s record;
  v_state jsonb;
  v_remaining numeric;
  v_chips numeric;
  v_fees numeric;
  v_spent numeric;
  v_charge numeric;
  v_closed integer := 0;
  v_gates integer := 0;
BEGIN
  SELECT jsonb_agg(to_jsonb(x) ORDER BY x.ord) INTO v_state
    FROM public.fn_ca_promo_shared_fee_state(p_club, p_user) WITH ORDINALITY
         AS x(grant_id, own, fees, target, winnings_target, principal_state, profit_state, pool_target, phase_id, phase_kind, winnings_paid, ord);
  IF v_state IS NULL THEN RETURN jsonb_build_object('closed', 0, 'winnings', 0); END IF;
  SELECT max((x ->> 'fees')::numeric) INTO v_fees FROM jsonb_array_elements(v_state) x;
  SELECT COALESCE(sum(public.fn_ca_promo_fees_spent(g.id)), 0) INTO v_spent
    FROM public.ca_promo_play_through_grants g
   WHERE g.club_id = p_club AND g.user_id = p_user
     AND (g.closed_at IS NULL OR g.closed_at > public.fn_ca_promo_pool_start(p_club, p_user));

  -- WHOLE_4X_20261225: a promo is freed when its whole 4x is paid, never before.
  FOR s IN
    SELECT (x ->> 'grant_id')::uuid AS grant_id, (x ->> 'target')::numeric AS target
      FROM jsonb_array_elements(v_state) WITH ORDINALITY AS e(x, n)
     WHERE x ->> 'phase_kind' = 'gift' AND x ->> 'principal_state' = 'met_pending'
     ORDER BY n
  LOOP
    SELECT g.remaining INTO v_remaining FROM public.ca_promo_play_through_grants g
     WHERE g.id = s.grant_id AND g.closed_at IS NULL FOR UPDATE;
    CONTINUE WHEN NOT FOUND;

    v_charge := s.target - public.fn_ca_promo_fees_spent(s.grant_id);
    INSERT INTO public.ca_promo_unlock_receipts (grant_id, step, chips, fees_spent, pool_fees, pool_spent_before)
    VALUES (s.grant_id, 'final', v_remaining, v_charge, v_fees, v_spent);
    v_spent := v_spent + v_charge;
    UPDATE public.ca_promo_play_through_grants
       SET closed_at = clock_timestamp(), close_reason = 'met', remaining = 0
     WHERE id = s.grant_id AND closed_at IS NULL;
    v_closed := v_closed + 1;
  END LOOP;

  IF p_winnings THEN
    FOR s IN
      SELECT DISTINCT (x ->> 'grant_id')::uuid AS grant_id FROM jsonb_array_elements(v_state) x
       WHERE x ->> 'profit_state' = 'met_pending' ORDER BY 1
    LOOP
      CONTINUE WHEN NOT EXISTS (SELECT 1 FROM public.ca_promo_profit_gates w WHERE w.grant_id = s.grant_id AND w.unlocked_at IS NULL)
                 OR EXISTS (SELECT 1 FROM public.ca_promo_profit_overrides o WHERE o.grant_id = s.grant_id);
      SELECT COALESCE(sum(k.amount), 0) INTO v_chips FROM public.ca_promo_profit_custody k WHERE k.grant_id = s.grant_id;
      INSERT INTO public.ca_promo_unlock_receipts (grant_id, step, chips, fees_spent, pool_fees, pool_spent_before)
      VALUES (s.grant_id, 'winnings', v_chips, v_chips * 2, v_fees, v_spent);
      v_spent := v_spent + v_chips * 2;
      UPDATE public.ca_promo_profit_gates SET unlocked_at = clock_timestamp()
       WHERE grant_id = s.grant_id AND unlocked_at IS NULL;
      v_gates := v_gates + 1;
    END LOOP;
  END IF;

  RETURN jsonb_build_object('closed', v_closed, 'winnings', v_gates);
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_ca_promo_unlock_is_due(p_club uuid, p_user uuid, p_winnings boolean)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT EXISTS (
    SELECT 1 FROM public.fn_ca_promo_shared_fee_state(p_club, p_user) s
     WHERE (s.phase_kind = 'gift' AND s.principal_state = 'met_pending')
        OR (p_winnings AND s.profit_state = 'met_pending'
            AND EXISTS (SELECT 1 FROM public.ca_promo_profit_gates w WHERE w.grant_id = s.grant_id AND w.unlocked_at IS NULL)
            AND NOT EXISTS (SELECT 1 FROM public.ca_promo_profit_overrides o WHERE o.grant_id = s.grant_id)));
$function$;

CREATE OR REPLACE FUNCTION public.fn_ca_promo_play_through_summary(p_club_id uuid, p_user_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_locked      numeric := 0;
  v_target      numeric := 0;
  v_fees        numeric := 0;
  v_open        integer := 0;
  v_next_expiry timestamptz;
  v_balance     numeric := 0;
  v_progress    numeric := 0;
  v_expired numeric := 0;
  v_next_fees numeric := 0;
  v_next_chips numeric := 0;
BEGIN
  SELECT COALESCE(sum(s.remaining) FILTER (WHERE s.state IN ('locked', 'expired_pending')), 0),
         COALESCE(max(s.cum_target), 0),
         COALESCE(max(s.cycle_fees), 0),
         count(*) FILTER (WHERE s.state IN ('locked', 'expired_pending')),
         COALESCE(sum(s.remaining) FILTER (WHERE s.state = 'expired_pending'),0),
         min(s.expires_at) FILTER (WHERE s.state = 'locked')
    INTO v_locked, v_target, v_fees, v_open, v_expired, v_next_expiry
    FROM public.fn_ca_promo_play_through_state(p_club_id, p_user_id) s;

  SELECT COALESCE(m.chip_balance, 0) INTO v_balance
    FROM public.club_members m
   WHERE m.club_id = p_club_id AND m.user_id = p_user_id;

  v_balance  := COALESCE(v_balance, 0);
  v_progress := LEAST(v_fees, v_target);

  -- WHOLE_4X_20261225: what the oldest open promo still owes of its 4x, and the chips that frees.
  SELECT GREATEST(s.principal_target - s.fee_start, 0), g.remaining
    INTO v_next_fees, v_next_chips
    FROM public.fn_ca_promo_shared_fee_state(p_club_id, p_user_id) WITH ORDINALITY
         AS s(grant_id, fee_start, fees, principal_target, profit_target, principal_state, profit_state, consumed_prefix, phase_id, phase_kind, profit_earned, ord)
    JOIN public.ca_promo_play_through_grants g ON g.id = s.grant_id
   WHERE s.phase_kind = 'gift' AND s.principal_state = 'locked'
   ORDER BY s.ord LIMIT 1;

  RETURN public.fn_ca_promo_profit_summary(p_club_id,p_user_id)||jsonb_build_object(
    'locked',        v_locked,
    'next_unlock_fees', COALESCE(v_next_fees, 0),
    'next_unlock_chips', COALESCE(v_next_chips, 0),
    'open_grants',   v_open,
    'fee_target',    v_target,
    'fee_progress',  v_progress,
    'fee_remaining', GREATEST(v_target - v_progress, 0),
    'percent',       CASE WHEN v_locked <= 0 THEN 100
                          WHEN v_target <= 0 THEN 0
                          ELSE LEAST(99, floor(100 * v_progress / v_target)::integer) END,
    'wallet',        v_balance,
    'cashable', GREATEST(v_balance-public.fn_ca_promo_restricted_at(p_club_id,p_user_id,'player_wallet',p_user_id),0),
    'integrity_held',public.fn_ca_promo_integrity_locked_at(p_club_id,p_user_id,'player_wallet',p_user_id),
    'agent_integrity_held',public.fn_ca_promo_integrity_locked_at(p_club_id,p_user_id,'agent_wallet',p_user_id),
    'integrity_total_held',(SELECT COALESCE(sum(c.amount),0) FROM public.ca_promo_integrity_custody c WHERE c.club_id=p_club_id AND c.user_id=p_user_id AND c.amount>0 AND NOT EXISTS(SELECT 1 FROM public.ca_promo_integrity_releases r WHERE r.case_id=c.case_id)),
    'expired_locked',v_expired,
    'wallet_locked',public.fn_ca_promo_locked_at(p_club_id,p_user_id,'player_wallet',p_user_id),
    'agent_locked',public.fn_ca_promo_locked_at(p_club_id,p_user_id,'agent_wallet',p_user_id),
    'next_expiry_at', v_next_expiry
  );
END;
$function$;

CREATE OR REPLACE FUNCTION smarter_private.promo_rule_words(p_milestone text, p_club uuid, p_user uuid, p_grants uuid[], p_from text, p_chips numeric, p_fees numeric)
RETURNS text LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $fn$
DECLARE
  v_x numeric := smarter_private.promo_winnings_play_through();
  v_held numeric;
  v_others boolean;
BEGIN
  IF p_milestone = 'received' THEN
    -- Another lot still open, or paid off with its winnings still held, is on the same bill.
    SELECT EXISTS (SELECT 1 FROM public.ca_promo_play_through_grants g
      WHERE g.club_id = p_club AND g.user_id = p_user AND NOT g.id = ANY (p_grants)
        AND (g.closed_at IS NULL OR EXISTS (SELECT 1 FROM public.ca_promo_profit_custody c JOIN public.ca_promo_profit_gates w ON w.grant_id = c.grant_id
               WHERE c.grant_id = g.id AND c.amount > 0 AND w.unlocked_at IS NULL
                 AND NOT EXISTS (SELECT 1 FROM public.ca_promo_profit_overrides o WHERE o.grant_id = g.id)))) INTO v_others;
    RETURN 'You Got ' || trim_scale(p_chips)::text || ' Free Chips' || COALESCE(' From ' || p_from, '') || '.'
      -- WHOLE_4X_WORDS_20261225: the whole 4x, then the 2x. Nothing in between.
      || ' Play With All Of Them Right Away.'
      || ' Pay ' || trim_scale(p_fees)::text || ' In Fees'
      || CASE WHEN v_others THEN ', On Top Of What You Still Owe On Your Other Promo Chips,' ELSE '' END
      || ' To Cash Them All Out, Then ' || trim_scale(v_x)::text || 'x In Fees On What You Win With Them.';
  END IF;
  -- The winnings the check holds: every locked lot in this club, wherever the chips are now.
  SELECT COALESCE(sum(c.amount), 0) INTO v_held FROM public.ca_promo_profit_custody c JOIN public.ca_promo_profit_gates w ON w.grant_id = c.grant_id
   WHERE c.club_id = p_club AND c.user_id = p_user AND c.amount > 0 AND w.unlocked_at IS NULL
     AND NOT EXISTS (SELECT 1 FROM public.ca_promo_profit_overrides o WHERE o.grant_id = c.grant_id);
  IF p_milestone = 'unlocked' THEN
    RETURN trim_scale(p_chips)::text || ' Free Chips' || COALESCE(' From ' || p_from, '') || ' Can Be Cashed Out Now.'
      || CASE WHEN v_held > 0 THEN ' The ' || trim_scale(v_held)::text || ' You Won With Your Promo Chips Can Be Cashed Out After ' || trim_scale(v_x)::text
           || 'x That In Fees, ' || trim_scale(round(v_held * v_x, 2))::text || ' In All.' ELSE '' END;
  END IF;
  RETURN 'Pay ' || trim_scale(p_fees)::text || ' More In Fees To Cash Out The Rest Of Your Free Chips'
    || CASE WHEN v_held > 0 THEN ', Then ' || trim_scale(round(v_held * v_x, 2))::text || ' To Cash Out The ' || trim_scale(v_held)::text || ' You Won With Them' ELSE '' END || '.';
END
$fn$;

CREATE OR REPLACE PROCEDURE public.sp_ca_promo_profit_hourly_sweep(IN p_budget_seconds integer DEFAULT 15)
 LANGUAGE plpgsql
AS $procedure$
DECLARE
  -- PROMO_P2_20261221
  r             record;
  -- SWEEP_CLOCK_20261225: set at the first player, so a slow list never uses up his turn.
  t_start       timestamptz;
  t0            timestamptz;
  v_err         text;
  v_due         boolean;
  v_act_mutated boolean;
  v_paid        jsonb;
  v_budget      integer := GREATEST(5, LEAST(COALESCE(p_budget_seconds, 15), 100));
  v_key         integer := hashtext('ca-promo-profit-hourly-sweep');
BEGIN
  IF public.fn_platform_frozen() THEN RETURN; END IF;
  IF NOT pg_try_advisory_lock(v_key) THEN RETURN; END IF;

  IF (clock_timestamp() AT TIME ZONE 'America/Chicago')::time BETWEEN time '19:45' AND time '22:30' THEN
    v_budget := LEAST(v_budget, 6);
  END IF;

  FOR r IN
    SELECT a.club_id, a.user_id
      FROM (
        SELECT g.club_id, g.user_id
          FROM public.ca_promo_play_through_grants g
          JOIN public.ca_promo_profit_gates w ON w.grant_id = g.id
         WHERE w.unlocked_at IS NULL
           AND NOT EXISTS (SELECT 1 FROM public.ca_promo_profit_overrides o
                            WHERE o.grant_id = g.id)
        UNION
        SELECT g.club_id, g.user_id
          FROM public.ca_promo_play_through_grants g
         WHERE g.closed_at IS NULL
      ) a
      LEFT JOIN public.profiles p
        ON p.id = a.user_id
      LEFT JOIN public.ca_promo_profit_sweep_state s
        ON s.club_id = a.club_id AND s.user_id = a.user_id
      LEFT JOIN public.ca_promo_fee_state_cache k
        ON k.club_id = a.club_id AND k.user_id = a.user_id
      CROSS JOIN LATERAL (
        SELECT CASE
          WHEN k.club_id IS NULL
            OR k.valid_until <= clock_timestamp()
            OR k.computed_at <= clock_timestamp() - interval '6 hours'
            OR (s.last_swept_at IS NOT NULL AND k.computed_at > s.last_swept_at + interval '10 seconds')
          THEN true
          ELSE k.signature IS DISTINCT FROM public.fn_ca_promo_fee_state_signature(a.club_id, a.user_id)
        END AS sig_stale
      ) st
     WHERE s.last_swept_at IS NULL
        OR (
          st.sig_stale
          AND (s.last_error IS NULL OR s.last_swept_at <= clock_timestamp() - interval '5 minutes')
        )
        OR (
          s.last_swept_at <= clock_timestamp() - interval '1 hour'
          AND (
            EXISTS (
              SELECT 1 FROM public.rake_attributions ra
               WHERE ra.player_id = a.user_id AND ra.club_id = a.club_id
                 AND ra.created_at >= LEAST(k.computed_at, s.last_swept_at) - interval '2 minutes'
            )
            OR EXISTS (
              SELECT 1 FROM public.accounting_tournament_fee_sources fs
               WHERE fs.club_id = a.club_id AND fs.player_id = a.user_id
                 AND fs.charged_at >= LEAST(k.computed_at, s.last_swept_at) - interval '2 minutes'
            )
            OR EXISTS (
              SELECT 1 FROM public.ca_promo_event_fee_consumption_receipts cr
               WHERE cr.club_id = a.club_id AND cr.player_id = a.user_id
                 AND cr.earned_at >= LEAST(k.computed_at, s.last_swept_at) - interval '2 minutes'
            )
          )
        )
     ORDER BY
       COALESCE((to_jsonb(p)->>'is_horse')::boolean, false) ASC,
       st.sig_stale DESC,
       s.last_swept_at NULLS FIRST,
       a.club_id,
       a.user_id
  LOOP
    t_start := COALESCE(t_start, clock_timestamp());
    EXIT WHEN clock_timestamp() - t_start > make_interval(secs => v_budget);
    EXIT WHEN public.fn_platform_frozen();
    t0 := clock_timestamp();
    v_err := NULL;
    v_due := false;
    v_act_mutated := false;

    BEGIN
      IF public.fn_ca_promo_fee_state_refresh(r.club_id, r.user_id) THEN
        v_due := public.fn_ca_promo_unlock_is_due(r.club_id, r.user_id, true);
      END IF;
    EXCEPTION WHEN OTHERS THEN
      v_err := left(SQLERRM, 500);
    END;
    COMMIT;

    IF v_err IS NULL AND v_due THEN
      BEGIN
        PERFORM set_config('lock_timeout', '1s', true);
        IF pg_try_advisory_xact_lock(hashtextextended(
             'ca_promo_play_through:' || r.club_id::text || ':' || r.user_id::text, 0)) THEN
          -- The member first, then his promos: the order every other path takes.
          PERFORM 1 FROM public.club_members m
            WHERE m.club_id = r.club_id AND m.user_id = r.user_id FOR NO KEY UPDATE NOWAIT;
          PERFORM 1 FROM public.ca_promo_play_through_grants g
            WHERE g.club_id = r.club_id AND g.user_id = r.user_id
            ORDER BY g.granted_at, g.id FOR UPDATE NOWAIT;
          v_paid := public.fn_ca_promo_unlock_paid(r.club_id, r.user_id, true);
          v_act_mutated := (v_paid ->> 'closed')::integer > 0
                           OR (v_paid ->> 'winnings')::integer > 0;
        ELSE
          v_err := 'busy';
        END IF;
      EXCEPTION WHEN OTHERS THEN
        v_err := CASE WHEN SQLSTATE = '55P03' THEN 'busy' ELSE left(SQLERRM, 500) END;
      END;
    END IF;

    IF v_err IS DISTINCT FROM 'busy' THEN
      INSERT INTO public.ca_promo_profit_sweep_state AS st
        (club_id, user_id, last_swept_at, last_ms, last_error)
      VALUES (r.club_id, r.user_id, clock_timestamp(),
              (extract(epoch FROM clock_timestamp() - t0) * 1000)::integer, v_err)
      ON CONFLICT (club_id, user_id) DO UPDATE
        SET last_swept_at = EXCLUDED.last_swept_at,
            last_ms       = EXCLUDED.last_ms,
            last_error    = EXCLUDED.last_error;
    END IF;
    COMMIT;

    -- POST-ACT CACHE SYNC (20261122205903)
    IF v_act_mutated AND v_err IS NULL AND NOT public.fn_platform_frozen() THEN
      IF EXISTS (
        SELECT 1 FROM public.ca_promo_play_through_grants g
         WHERE g.club_id = r.club_id AND g.user_id = r.user_id AND g.closed_at IS NULL
      ) OR EXISTS (
        SELECT 1 FROM public.ca_promo_play_through_grants g
          JOIN public.ca_promo_profit_gates w ON w.grant_id = g.id
         WHERE g.club_id = r.club_id AND g.user_id = r.user_id
           AND w.unlocked_at IS NULL
           AND NOT EXISTS (SELECT 1 FROM public.ca_promo_profit_overrides o WHERE o.grant_id = g.id)
      ) THEN
        BEGIN
          IF public.fn_ca_promo_fee_state_refresh(r.club_id, r.user_id) THEN
            UPDATE public.ca_promo_profit_sweep_state
               SET last_swept_at = clock_timestamp()
             WHERE club_id = r.club_id AND user_id = r.user_id;
          END IF;
        EXCEPTION WHEN OTHERS THEN
          NULL;
        END;
        COMMIT;
      END IF;
    END IF;
  END LOOP;

  PERFORM pg_advisory_unlock(v_key);
END
$procedure$;

-- Oldest first. A player can take any of these, never one older than he already accepted.
-- A revision this function does not list still raises current_terms_revision_required,
-- which the site words as "Terms have changed" and PlayersLockedOutByTerms counts.
CREATE OR REPLACE FUNCTION public.fn_ca_accept_terms_revision(p_user_id uuid, p_terms_revision text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  c_accepted CONSTANT text[] := ARRAY['2026-12-23-18f2aacce0a36ac0', '2026-12-24-8dec828dc0465029', '2026-12-25-b78e4875a8dde5a0', '2026-12-26-c88157f0fe748ea6'];
  accepted_at timestamptz;
  revision text;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'terms_acceptance_service_role_required' USING ERRCODE = '42501';
  END IF;
  IF p_user_id IS NULL OR p_terms_revision IS NULL OR array_position(c_accepted, p_terms_revision) IS NULL THEN
    RAISE EXCEPTION 'current_terms_revision_required' USING ERRCODE = '22023';
  END IF;
  SELECT p.club_arena_tos_accepted_at, p.club_arena_tos_revision
    INTO accepted_at, revision
    FROM public.profiles p
   WHERE p.id = p_user_id
     FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'terms_acceptance_profile_missing' USING ERRCODE = 'P0002';
  END IF;
  IF array_position(c_accepted, revision) > array_position(c_accepted, p_terms_revision) THEN
    RAISE EXCEPTION 'current_terms_revision_required' USING ERRCODE = '22023';
  END IF;
  IF revision IS DISTINCT FROM p_terms_revision OR accepted_at IS NULL OR NOT isfinite(accepted_at) THEN
    UPDATE public.profiles
       SET club_arena_tos_accepted_at = clock_timestamp(),
           club_arena_tos_revision = p_terms_revision
     WHERE id = p_user_id
     RETURNING club_arena_tos_accepted_at, club_arena_tos_revision INTO accepted_at, revision;
  END IF;
  RETURN jsonb_build_object('termsRevision', revision, 'acceptedAt', accepted_at);
END
$function$;

DROP FUNCTION public.fn_ca_promo_unlock_progress(uuid);
DROP FUNCTION public.fn_ca_promo_unlock_parts(numeric);

REVOKE ALL ON FUNCTION public.fn_ca_promo_unlock_is_due(uuid, uuid, boolean) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.fn_ca_promo_unlock_paid(uuid, uuid, boolean) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION smarter_private.promo_rule_words(text, uuid, uuid, uuid[], text, numeric, numeric) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.fn_ca_promo_play_through_summary(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_play_through_summary(uuid, uuid) TO service_role;
REVOKE ALL ON PROCEDURE public.sp_ca_promo_profit_hourly_sweep(integer) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.fn_ca_accept_terms_revision(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_accept_terms_revision(uuid, text) TO service_role;

-- @probe-exempt: public.fn_ca_promo_unlock_paid and the functions it reads move real promos; tests/promo-unlock-rules.law.test.ts plays them
-- @probe-exempt: public.fn_ca_promo_unlock_is_due tests/promo-unlock-rules.law.test.ts
-- @probe-exempt: public.sp_ca_promo_profit_hourly_sweep tests/promo-unlock-rules.law.test.ts
-- @probe-exempt: smarter_private.promo_rule_words tests/promo-notices-state-the-rule-the-cash-out-enforces.law.test.ts
-- @probe-for: public.fn_ca_promo_play_through_summary
DO $probe$
DECLARE r record;
BEGIN
  SELECT g.club_id, g.user_id INTO r FROM public.ca_promo_play_through_grants g WHERE g.closed_at IS NULL LIMIT 1;
  IF FOUND THEN PERFORM public.fn_ca_promo_play_through_summary(r.club_id, r.user_id); END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_ca_accept_terms_revision
DO $probe$
BEGIN
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  BEGIN
    PERFORM public.fn_ca_accept_terms_revision('00000000-0000-0000-0000-000000000000'::uuid, '2026-12-26-c88157f0fe748ea6');
  EXCEPTION WHEN no_data_found THEN NULL; -- no such player: the body ran to its lookup
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;

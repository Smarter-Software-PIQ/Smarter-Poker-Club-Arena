-- CAP-DEFERRED HORSE CLAIMS NEVER PAGE DR0:HEALTH_CRITICAL (2027-01-01).
--
-- WHAT HAPPENED. On 2026-12-23 migration 20261223065439 installed the owner-approved
-- combined daily activity cap (300/day standard, 600/day VIP) and partial payouts
-- (smarter_private.diamond_challenge_parts) for monthly challenges larger than one
-- day's cap (such as mo_bp_2500_25 at 650 diamonds). At month-end on 2026-12-31
-- Chicago (2027-01-01 00:48..03:38 UTC), 138+ horses completed mo_bp_2500_25.
-- fn_ca_horse_claim_due pressed every horse's claim button, paid the day's remaining
-- room into diamond_challenge_parts, and deferred the unpaid remainder in
-- public.ca_horse_claim_deferrals under DR7:user_over_daily_cap until Chicago midnight
-- (2027-01-01 06:00:00+00).
--
-- TWO ROOT CAUSES:
-- 1. public.fn_ca_diamond_health()'s 'horse claims' area counted every unclaimed
--    completed horse row older than 5 minutes without joining
--    public.ca_horse_claim_deferrals, so 119+ lawfully cap-deferred rewards paged
--    DR0:health_critical ("nothing but fn_ca_horse_claim_due presses a horse's button").
-- 2. public.fn_ca_horse_claim_due(integer) discarded the jsonb return value of
--    claim_daily_challenge_serialized_body via PERFORM, so after paying a partial
--    installment (limitReached = true) it left the row un-deferred until a second
--    tick two minutes later re-locked the horse just to hit DR7:user_over_daily_cap.
--
-- FIX:
-- 1. fn_ca_diamond_health() joins public.ca_horse_claim_deferrals and excludes
--    rows lawfully deferred by DR7:user_over_daily_cap whose retry_after is still
--    within the 5-minute sweep grace window (> now() - interval '5 minutes') AND
--    whose completed_at still has at least 48 hours before 7-day expiry
--    (>= now() - interval '5 days'). Any un-deferred row, CH3 failure, expired
--    retry_after past the 5-minute sweep grace, or cap-deferred row within 48 hours
--    of expiring still alerts. When ok, the detail transparently reports how many
--    horse rewards are waiting on the daily cap reset.
-- 2. fn_ca_horse_claim_due(integer) reads v_res from claim_daily_challenge_serialized_body
--    and, when limitReached is true, immediately upserts the DR7:user_over_daily_cap
--    deferral to v_cap_resets in the same transaction.
--
-- @replaces-md5: public.fn_ca_diamond_health()=65fa9b6813b84e762d64b298f7a5a427
-- @replaces-md5: public.fn_ca_horse_claim_due(integer)=88cfc5b8cbde2247e42b41cdbf457d09
-- @probe-exempt: public.fn_ca_horse_claim_due mutates player balances, challenge claims and deferral rows across live horses; exercised by the minute cron and pinned by exact preimage/postimage md5
-- @live-proof: (SELECT md5(pg_get_functiondef('public.fn_ca_diamond_health()'::regprocedure)) = '81ea174963701dbc7e2212e67b35eab6' AND md5(pg_get_functiondef('public.fn_ca_horse_claim_due(integer)'::regprocedure)) = '35513f71fe746d5710a31d1ea88c5f67')
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '10s';

DO $patch$
DECLARE
  before_health text := pg_get_functiondef('public.fn_ca_diamond_health()'::regprocedure);
  after_health  text;
  before_claim  text := pg_get_functiondef('public.fn_ca_horse_claim_due(integer)'::regprocedure);
  after_claim   text;

  health_old constant text := $h_old$  BEGIN
    SELECT count(*) FILTER (WHERE p.is_horse), count(*) FILTER (WHERE NOT COALESCE(p.is_horse, false))
      INTO v_h, v_n
      FROM public.user_daily_challenges u JOIN public.profiles p ON p.id = u.user_id
     WHERE u.completed AND NOT u.claimed AND u.expired_at IS NULL
       AND u.completed_at >= now() - interval '7 days'
       AND u.completed_at < now() - interval '5 minutes';
    RETURN QUERY SELECT 'horse claims'::text,
      CASE WHEN v_h = 0 THEN 'ok' WHEN v_h < 50 THEN 'attention' ELSE 'critical' END,
      CASE WHEN v_h = 0
           THEN 'No horse is owed a reward it cannot claim. ' || v_n || ' human reward(s) are '
                || 'unclaimed, which is a person choosing not to press a button, not a defect.'
           ELSE v_h || ' horse reward(s) are owed past the sweep interval; nothing but '
                || 'fn_ca_horse_claim_due presses a horse''s button.' END;
  EXCEPTION WHEN OTHERS THEN$h_old$;

  health_new constant text := $h_new$  -- CAP-DEFERRED HORSE REWARDS ARE NOT A BROKEN CLAIM BUTTON (2027-01-01).
  -- Migration 20261223065439 installed the combined daily activity cap (300/600 VIP)
  -- and partial payouts (smarter_private.diamond_challenge_parts) for monthly rewards
  -- larger than one day's cap (e.g. mo_bp_2500_25 at 650 diamonds). fn_ca_horse_claim_due
  -- presses the button, pays the day's remaining room, and defers the rest in
  -- ca_horse_claim_deferrals under DR7:user_over_daily_cap until the next Chicago date.
  -- Exclude active DR7 cap deferrals while they have >= 48 hours before the 7-day expiry
  -- and are within 5 minutes of their reset; any un-deferred row, CH3 failure, expired
  -- retry_after, or row within 48 hours of expiring still alerts.
  BEGIN
    SELECT count(*) FILTER (
             WHERE p.is_horse
               AND NOT (d.refused_by = 'DR7:user_over_daily_cap'
                        AND d.retry_after > now() - interval '5 minutes'
                        AND u.completed_at >= now() - interval '5 days')),
           count(*) FILTER (WHERE NOT COALESCE(p.is_horse, false)),
           count(*) FILTER (
             WHERE p.is_horse
               AND d.refused_by = 'DR7:user_over_daily_cap'
               AND d.retry_after > now() - interval '5 minutes'
               AND u.completed_at >= now() - interval '5 days')
      INTO v_h, v_n, v_m
      FROM public.user_daily_challenges u
      JOIN public.profiles p ON p.id = u.user_id
      LEFT JOIN public.ca_horse_claim_deferrals d ON d.challenge_row_id = u.id
     WHERE u.completed AND NOT u.claimed AND u.expired_at IS NULL
       AND u.completed_at >= now() - interval '7 days'
       AND u.completed_at < now() - interval '5 minutes';
    RETURN QUERY SELECT 'horse claims'::text,
      CASE WHEN v_h = 0 THEN 'ok' WHEN v_h < 50 THEN 'attention' ELSE 'critical' END,
      CASE WHEN v_h = 0
           THEN 'No horse is owed a reward it cannot claim. ' || v_n || ' human reward(s) are '
                || 'unclaimed, which is a person choosing not to press a button, not a defect.'
                || CASE WHEN v_m > 0
                        THEN ' ' || v_m::bigint || ' horse reward(s) are deferred until the daily activity cap resets.'
                        ELSE '' END
           ELSE v_h || ' horse reward(s) are owed past the sweep interval; nothing but '
                || 'fn_ca_horse_claim_due presses a horse''s button.' END;
  EXCEPTION WHEN OTHERS THEN$h_new$;

  claim_decl_old constant text := $c_decl_old$  v_started timestamptz := clock_timestamp();$c_decl_old$;
  claim_decl_new constant text := $c_decl_new$  v_started timestamptz := clock_timestamp();
  v_res jsonb;$c_decl_new$;

  claim_loop_old constant text := $c_loop_old$    BEGIN
      PERFORM public.claim_daily_challenge_serialized_body(r.user_id, r.id, NULL);
      v_claimed := v_claimed + 1;
    EXCEPTION WHEN OTHERS THEN$c_loop_old$;

  claim_loop_new constant text := $c_loop_new$    BEGIN
      v_res := public.claim_daily_challenge_serialized_body(r.user_id, r.id, NULL);
      v_claimed := v_claimed + 1;
      -- PARTIAL PAYOUT FILLED TODAY'S CAP (2027-01-01): defer the unpaid remainder
      -- immediately to v_cap_resets instead of waiting for the next sweep tick to
      -- re-lock the horse and hit DR7:user_over_daily_cap.
      IF COALESCE((v_res->>'limitReached')::boolean, false) THEN
        v_capped := v_capped + 1;
        BEGIN
          INSERT INTO public.ca_horse_claim_deferrals AS d
                 (challenge_row_id, user_id, refused_by, detail, retry_after)
          VALUES (r.id, r.user_id, 'DR7:user_over_daily_cap',
                  'DR7:user_over_daily_cap: partial payout filled the daily activity cap; remainder deferred to next Chicago date',
                  v_cap_resets)
          ON CONFLICT (challenge_row_id) DO UPDATE
             SET refused_by = EXCLUDED.refused_by,
                 detail = EXCLUDED.detail,
                 refusals = d.refusals + 1,
                 last_refused_at = now(),
                 retry_after = EXCLUDED.retry_after;
        EXCEPTION WHEN OTHERS THEN
          RAISE WARNING 'fn_ca_horse_claim_due could not defer partial challenge row %: %', r.id, SQLERRM;
        END;
      END IF;
    EXCEPTION WHEN OTHERS THEN$c_loop_new$;
BEGIN
  IF md5(before_health) <> '65fa9b6813b84e762d64b298f7a5a427' THEN
    RAISE EXCEPTION 'preimage: fn_ca_diamond_health changed (md5 %)', md5(before_health);
  END IF;
  IF (length(before_health) - length(replace(before_health, health_old, ''))) <> length(health_old) THEN
    RAISE EXCEPTION 'fn_ca_diamond_health: anchor was expected exactly once';
  END IF;
  EXECUTE replace(before_health, health_old, health_new);
  after_health := pg_get_functiondef('public.fn_ca_diamond_health()'::regprocedure);
  IF md5(after_health) <> '81ea174963701dbc7e2212e67b35eab6' THEN
    RAISE EXCEPTION 'postimage: fn_ca_diamond_health md5 % differs from tested text', md5(after_health);
  END IF;

  IF md5(before_claim) <> '88cfc5b8cbde2247e42b41cdbf457d09' THEN
    RAISE EXCEPTION 'preimage: fn_ca_horse_claim_due changed (md5 %)', md5(before_claim);
  END IF;
  IF (length(before_claim) - length(replace(before_claim, claim_decl_old, ''))) <> length(claim_decl_old)
     OR (length(before_claim) - length(replace(before_claim, claim_loop_old, ''))) <> length(claim_loop_old) THEN
    RAISE EXCEPTION 'fn_ca_horse_claim_due: anchor was expected exactly once';
  END IF;
  EXECUTE replace(replace(before_claim, claim_decl_old, claim_decl_new), claim_loop_old, claim_loop_new);
  after_claim := pg_get_functiondef('public.fn_ca_horse_claim_due(integer)'::regprocedure);
  IF md5(after_claim) <> '35513f71fe746d5710a31d1ea88c5f67' THEN
    RAISE EXCEPTION 'postimage: fn_ca_horse_claim_due md5 % differs from tested text', md5(after_claim);
  END IF;
END $patch$;

-- @probe-for: public.fn_ca_diamond_health
DO $probe$
DECLARE r record;
BEGIN
  BEGIN
    PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
    SELECT * INTO r FROM public.fn_ca_diamond_health() h WHERE h.area = 'horse claims';
    IF r.status IS NULL THEN
      RAISE EXCEPTION 'fn_ca_diamond_health() returned no horse claims row';
    END IF;
    IF r.status = 'unknown' THEN
      RAISE EXCEPTION 'fn_ca_diamond_health() horse claims read unknown: %', r.detail;
    END IF;
    RAISE EXCEPTION 'probe-unwind';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
  END;
END $probe$;

COMMIT;

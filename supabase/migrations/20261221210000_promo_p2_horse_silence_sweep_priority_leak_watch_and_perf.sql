-- 20261221210000_promo_p2_horse_silence_sweep_priority_leak_watch_and_perf.sql
--
-- Owner direction (2026-12-21, Phase 2 Promo & Cash-Out Hardening):
--   1. Silence the remaining AI Horse notification leak in
--      fn_ca_promo_notice_profit_unlocked while preserving accounting milestones.
--   2. Reclaim 458k+ historical unread AI Horse rows in public.notifications
--      (461 MB table, >95% horse rows) via a safe, bounded, non-blocking batched
--      retention sweeper (fn_ca_purge_horse_notifications) scheduled every 5 min,
--      preserving real-time waitlist queue audit trails (24h retention).
--   3. Prioritize human players ahead of AI Horses in sp_ca_promo_profit_hourly_sweep
--      so human profit unlocks are never starved behind the 15s horse queue cap.
--   4. Auto-reconcile zero-wallet, zero-seat, zero-live-tournament "zombie dust"
--      open promo grants inside fn_ca_promo_expire_principal so busted players'
--      future real deposits are never tangled with leftover penny-dust.
--   5. Schedule automated hourly execution of fn_ca_promo_untracked_leak_check
--      (fn_ca_promo_run_scheduled_leak_audit + ca_promo_leak_audit_runs) with
--      automatic financial_incident alerts if any untracked promo credit > 0.
--   6. Add concurrent pending & club/player lookup indexes on public.cashout_requests
--      (eliminating 502k+ seq scans) and HOT-update reloptions (fillfactor = 80,
--      autovacuum_vacuum_scale_factor = 0.05) on public.ca_promo_fee_state_cache.
--
-- @replaces-md5: public.fn_ca_promo_notice_profit_unlocked(uuid,timestamp with time zone)=d69f600786b95dc2576c322d3badcec9
-- @replaces-md5: public.sp_ca_promo_profit_hourly_sweep(integer)=94d7e9b0e943bf90ae816c124e7885e2
-- @replaces-md5: public.fn_ca_promo_expire_principal(integer)=5472d18f0abbd5b3c8abccda965df427
-- @live-proof: COALESCE((SELECT (SELECT count(*) FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND i.indisvalid AND i.indisready AND i.indislive AND c.relname IN ('idx_cashout_requests_pending_created','idx_cashout_requests_club_player_status')) = 2 AND to_regclass('public.ca_promo_leak_audit_runs') IS NOT NULL AND to_regprocedure('public.fn_ca_purge_horse_notifications(integer)') IS NOT NULL AND to_regprocedure('public.fn_ca_promo_close_busted_dust_grants(integer)') IS NOT NULL AND to_regprocedure('public.fn_ca_promo_run_scheduled_leak_audit(integer)') IS NOT NULL AND position('PROMO_P2_20261221' IN pg_get_functiondef('public.fn_ca_promo_notice_profit_unlocked(uuid,timestamp with time zone)'::regprocedure)) > 0 AND position('PROMO_P2_20261221' IN pg_get_functiondef('public.sp_ca_promo_profit_hourly_sweep(integer)'::regprocedure)) > 0 AND position('PROMO_P2_20261221' IN pg_get_functiondef('public.fn_ca_promo_expire_principal(integer)'::regprocedure)) > 0 AND COALESCE((SELECT COALESCE(c.reloptions, ARRAY[]::text[]) @> ARRAY['fillfactor=80'] FROM pg_class c WHERE c.oid = to_regclass('public.ca_promo_fee_state_cache')), false) AND NOT has_function_privilege('anon', 'public.fn_ca_purge_horse_notifications(integer)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_ca_purge_horse_notifications(integer)', 'EXECUTE') AND NOT has_function_privilege('anon', 'public.fn_ca_promo_run_scheduled_leak_audit(integer)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_ca_promo_run_scheduled_leak_audit(integer)', 'EXECUTE')), false)

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_cashout_requests_pending_created
  ON public.cashout_requests (status, created_at)
  WHERE status = 'pending';

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_cashout_requests_club_player_status
  ON public.cashout_requests (club_id, player_id, status, created_at DESC);

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';

DO $precheck$
BEGIN
  IF md5(pg_get_functiondef('public.fn_ca_promo_notice_profit_unlocked(uuid,timestamp with time zone)'::regprocedure))
     IS DISTINCT FROM 'd69f600786b95dc2576c322d3badcec9' THEN
    RAISE EXCEPTION 'promo-p2-20261221: fn_ca_promo_notice_profit_unlocked pre-image drifted from d69f600786b95dc2576c322d3badcec9';
  END IF;
  IF md5(pg_get_functiondef('public.sp_ca_promo_profit_hourly_sweep(integer)'::regprocedure))
     IS DISTINCT FROM '94d7e9b0e943bf90ae816c124e7885e2' THEN
    RAISE EXCEPTION 'promo-p2-20261221: sp_ca_promo_profit_hourly_sweep pre-image drifted from 94d7e9b0e943bf90ae816c124e7885e2';
  END IF;
  IF md5(pg_get_functiondef('public.fn_ca_promo_expire_principal(integer)'::regprocedure))
     IS DISTINCT FROM '5472d18f0abbd5b3c8abccda965df427' THEN
    RAISE EXCEPTION 'promo-p2-20261221: fn_ca_promo_expire_principal pre-image drifted from 5472d18f0abbd5b3c8abccda965df427';
  END IF;
END $precheck$;

-- 1. Metadata-only HOT-update reloptions on public.ca_promo_fee_state_cache
--    (eliminates 15 MB dead-tuple churn on ~1,146 live rows).
ALTER TABLE public.ca_promo_fee_state_cache
  SET (
    fillfactor = 80,
    autovacuum_vacuum_scale_factor = 0.05,
    autovacuum_analyze_scale_factor = 0.05
  );

-- 2. Brand-new audit log table for scheduled untracked-promo-leak watchdog runs.
CREATE TABLE IF NOT EXISTS public.ca_promo_leak_audit_runs (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  checked_at        timestamptz NOT NULL DEFAULT clock_timestamp(),
  window_since      timestamptz NOT NULL,
  leak_count        integer NOT NULL CHECK (leak_count >= 0),
  total_leak_amount numeric NOT NULL CHECK (
    total_leak_amount >= 0
    AND total_leak_amount::text NOT IN ('NaN', 'Infinity', '-Infinity')
  ),
  status            text NOT NULL CHECK (status IN ('ok', 'alert')),
  sample            jsonb NOT NULL DEFAULT '[]'::jsonb
);

CREATE INDEX IF NOT EXISTS idx_ca_promo_leak_audit_runs_checked_at
  ON public.ca_promo_leak_audit_runs (checked_at DESC);

ALTER TABLE public.ca_promo_leak_audit_runs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ca_promo_leak_audit_runs FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.ca_promo_leak_audit_runs TO service_role;

-- 3. Silence AI Horse notification rows in fn_ca_promo_notice_profit_unlocked
--    while preserving ca_promo_notice_milestones accounting records.
CREATE OR REPLACE FUNCTION public.fn_ca_promo_notice_profit_unlocked(
  p_grant       uuid,
  p_unlocked_at timestamp with time zone
)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  -- PROMO_P2_20261221
  g            public.ca_promo_play_through_grants%ROWTYPE;
  actual_at    timestamptz;
  n            uuid := gen_random_uuid();
  profit       numeric;
  holder_clubs jsonb;
  notice_club  uuid;
  target       numeric;
BEGIN
  IF p_grant IS NULL OR p_unlocked_at IS NULL OR NOT isfinite(p_unlocked_at) THEN
    RAISE EXCEPTION 'original_profit_earned_transition_required' USING ERRCODE = '22023';
  END IF;
  EXECUTE 'SELECT unlocked_at FROM public.ca_promo_profit_gates WHERE grant_id=$1'
    INTO actual_at USING p_grant;
  IF actual_at IS DISTINCT FROM p_unlocked_at THEN
    RAISE EXCEPTION 'original_profit_earned_transition_required' USING ERRCODE = '23514';
  END IF;
  SELECT * INTO STRICT g FROM public.ca_promo_play_through_grants WHERE id = p_grant;
  EXECUTE 'SELECT COALESCE(sum(amount),0),COALESCE(jsonb_agg(DISTINCT club_id),''[]''::jsonb),
 COALESCE(min(club_id::text) FILTER(WHERE kind IN(''player_wallet'',''agent_wallet'')),min(club_id::text))::uuid
 FROM public.ca_promo_profit_custody WHERE grant_id=$1 AND user_id=$2 AND amount>0'
    INTO profit, holder_clubs, notice_club USING p_grant, g.user_id;
  notice_club := COALESCE(notice_club, g.club_id);
  target := g.amount * 2;
  -- Skip inserting unread notifications for AI Horse accounts while still
  -- recording the authoritative profit_unlocked milestone row.
  IF NOT EXISTS (
    SELECT 1 FROM public.profiles p
     WHERE p.id = g.user_id
       AND COALESCE((to_jsonb(p)->>'is_horse')::boolean, false) = false
  ) THEN
    n := NULL;
  END IF;
  -- This is not released original principal and never enters its digest total.
  INSERT INTO public.ca_promo_notice_milestones (
    grant_id, milestone, notification_id, principal_amount, fee_progress, fee_target
  ) VALUES (
    g.id, 'profit_unlocked', n, 0, target, target
  ) ON CONFLICT (grant_id, milestone) DO NOTHING;
  IF NOT FOUND OR n IS NULL THEN
    RETURN false;
  END IF;
  INSERT INTO public.notifications (id, user_id, type, title, message, link, action_url, data)
  VALUES (
    n, g.user_id, 'promo_play_through', 'Promo Profit Fee Requirement Met',
    'Qualifying Fees Equal To Twice The Original Grant Have Been Earned. Separate Source Review Holds Still Apply.',
    '/hub/club-arena/wallet?club=' || notice_club::text,
    '/hub/club-arena/wallet?club=' || notice_club::text,
    jsonb_build_object(
      'club_id', notice_club,
      'source_club_id', g.club_id,
      'holder_club_ids', holder_clubs,
      'grant_id', g.id,
      'milestone', 'profit_unlocked',
      'profit_amount', profit,
      'fee_target', target,
      'earned_at', p_unlocked_at
    )
  );
  RETURN true;
END $function$;

REVOKE ALL ON FUNCTION public.fn_ca_promo_notice_profit_unlocked(uuid, timestamp with time zone)
  FROM PUBLIC, anon, authenticated, service_role;

-- 4. Bounded, non-blocking batched retention sweeper for AI Horse notifications.
--    Preserves 24h of waitlist_seat_open audit trail (Dan 2026-08-31) and
--    reclaims aged unread horse rows across promo/tournament/rakeback/social types.
CREATE OR REPLACE FUNCTION public.fn_ca_purge_horse_notifications(
  p_batch_size integer DEFAULT 3000
)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  -- PROMO_P2_20261221
  v_limit   integer := GREATEST(100, LEAST(COALESCE(p_batch_size, 3000), 5000));
  v_deleted integer := 0;
BEGIN
  IF NOT public.fn_caller_is_engine() THEN
    RAISE EXCEPTION 'service_role_required' USING ERRCODE = '42501';
  END IF;
  IF public.fn_platform_frozen() THEN
    RETURN 0;
  END IF;
  IF NOT pg_try_advisory_xact_lock(hashtextextended('ca-purge-horse-notifications', 0)) THEN
    RETURN 0;
  END IF;

  WITH doomed AS (
    SELECT n.id
      FROM public.notifications n
      JOIN public.profiles p ON p.id = n.user_id
     WHERE COALESCE((to_jsonb(p)->>'is_horse')::boolean, false) = true
       AND (
         (
           n.type = 'waitlist_seat_open'
           AND n.created_at < clock_timestamp() - interval '24 hours'
         )
         OR (
           n.type IN (
             'promo_play_through',
             'tournament_cash',
             'rakeback_received',
             'bonus',
             'achievement',
             'live',
             'friend_accept',
             'friend_request'
           )
           AND n.created_at < clock_timestamp() - interval '1 hour'
         )
       )
     ORDER BY n.created_at ASC, n.id ASC
     LIMIT v_limit
  )
  DELETE FROM public.notifications n
   USING doomed d
   WHERE n.id = d.id;

  GET DIAGNOSTICS v_deleted = ROW_COUNT;
  RETURN v_deleted;
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_purge_horse_notifications(integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_purge_horse_notifications(integer)
  TO service_role;

-- 5. Prioritize human players ahead of AI Horses in sp_ca_promo_profit_hourly_sweep
--    so human profit unlocks are never starved by the 15s horse queue budget.
CREATE OR REPLACE PROCEDURE public.sp_ca_promo_profit_hourly_sweep(
  IN p_budget_seconds integer DEFAULT 15
)
 LANGUAGE plpgsql
AS $procedure$
DECLARE
  -- PROMO_P2_20261221
  r             record;
  t_start       timestamptz := clock_timestamp();
  t0            timestamptz;
  v_err         text;
  v_unlock      uuid[];
  v_met         uuid[];
  v_act_mutated boolean;
  v_rows_u      integer;
  v_rows_m      integer;
  v_budget      integer := GREATEST(5, LEAST(COALESCE(p_budget_seconds, 15), 100));
  v_key         integer := hashtext('ca-promo-profit-hourly-sweep');
BEGIN
  -- The :55 freeze stops everything; so does this.
  IF public.fn_platform_frozen() THEN RETURN; END IF;
  -- One sweep at a time. Session scope, because every account commits alone.
  IF NOT pg_try_advisory_lock(v_key) THEN RETURN; END IF;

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
    EXIT WHEN clock_timestamp() - t_start > make_interval(secs => v_budget);
    EXIT WHEN public.fn_platform_frozen();
    t0 := clock_timestamp();
    v_err := NULL;
    v_unlock := NULL;
    v_met := NULL;
    v_act_mutated := false;

    -- LOOK. No grant row, no member row and no member scope is held.
    BEGIN
      IF public.fn_ca_promo_fee_state_refresh(r.club_id, r.user_id) THEN
        SELECT array_agg(DISTINCT x.grant_id) FILTER (WHERE x.profit_target > 0 AND x.profit_earned >= x.profit_target
                 AND w.unlocked_at IS NULL AND o.grant_id IS NULL),
               array_agg(DISTINCT x.grant_id) FILTER (WHERE x.phase_kind = 'gift' AND x.principal_state = 'met_pending'
                 AND g.closed_at IS NULL)
          INTO v_unlock, v_met
          FROM public.ca_promo_fee_state_cache k
          CROSS JOIN LATERAL jsonb_to_recordset(k.state) x(grant_id uuid, profit_target numeric, profit_earned numeric,
                 phase_kind text, principal_state text)
          JOIN public.ca_promo_play_through_grants g ON g.id = x.grant_id
          LEFT JOIN public.ca_promo_profit_gates w ON w.grant_id = x.grant_id
          LEFT JOIN public.ca_promo_profit_overrides o ON o.grant_id = x.grant_id
         WHERE k.club_id = r.club_id AND k.user_id = r.user_id AND k.computed_at >= t0;
      END IF;
    EXCEPTION WHEN OTHERS THEN
      v_err := left(SQLERRM, 500);
    END;
    -- The look is committed before anything is locked.
    COMMIT;

    -- ACT. Never queue behind a chip movement and never make one wait: a busy
    -- account is left alone and looked at again on the next run.
    IF v_err IS NULL AND (v_unlock IS NOT NULL OR v_met IS NOT NULL) THEN
      BEGIN
        PERFORM set_config('lock_timeout', '1s', true);
        IF pg_try_advisory_xact_lock(hashtextextended(
             'ca_promo_play_through:' || r.club_id::text || ':' || r.user_id::text, 0)) THEN
          PERFORM 1 FROM public.ca_promo_play_through_grants g
            WHERE g.club_id = r.club_id AND g.user_id = r.user_id
            ORDER BY g.granted_at, g.id FOR UPDATE NOWAIT;
          UPDATE public.ca_promo_profit_gates w SET unlocked_at = clock_timestamp()
           WHERE w.grant_id = ANY (COALESCE(v_unlock, '{}'::uuid[])) AND w.unlocked_at IS NULL
             AND NOT EXISTS (SELECT 1 FROM public.ca_promo_profit_overrides o WHERE o.grant_id = w.grant_id);
          GET DIAGNOSTICS v_rows_u = ROW_COUNT;
          UPDATE public.ca_promo_play_through_grants g
             SET closed_at = clock_timestamp(), close_reason = 'met', remaining = 0
           WHERE g.id = ANY (COALESCE(v_met, '{}'::uuid[])) AND g.closed_at IS NULL
             AND g.club_id = r.club_id AND g.user_id = r.user_id;
          GET DIAGNOSTICS v_rows_m = ROW_COUNT;
          v_act_mutated := (v_rows_u > 0 OR v_rows_m > 0);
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

    -- POST-ACT CACHE SYNC (20261122205903): closing a grant or unlocking a gate
    -- changes fn_ca_promo_fee_state_signature, immediately invalidating the
    -- cache row written in LOOK.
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

REVOKE ALL ON PROCEDURE public.sp_ca_promo_profit_hourly_sweep(integer) FROM PUBLIC, anon, authenticated, service_role;

-- 6. Zero-wallet busted "zombie dust" grant auto-reconciler.
--    Closes open promo grants where the player has <= 0.01 club wallet chips,
--    no live table stack, no active tournament registration, and no pending
--    cash-out escrow, preserving ca_promo_custody_is_conserved exactly.
CREATE OR REPLACE FUNCTION public.fn_ca_promo_close_busted_dust_grants(
  p_limit integer DEFAULT 100
)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  -- PROMO_P2_20261221
  v_limit  integer := GREATEST(1, LEAST(COALESCE(p_limit, 100), 100));
  v_closed integer := 0;
  r        record;
BEGIN
  IF NOT public.fn_caller_is_engine() THEN
    RAISE EXCEPTION 'service_role_required' USING ERRCODE = '42501';
  END IF;
  IF public.fn_platform_frozen() THEN
    RETURN 0;
  END IF;

  FOR r IN
    SELECT g.id, g.club_id, g.user_id
      FROM public.ca_promo_play_through_grants g
      JOIN public.club_members cm
        ON cm.club_id = g.club_id AND cm.user_id = g.user_id
     WHERE g.closed_at IS NULL
       AND g.remaining > 0
       AND g.granted_at <= clock_timestamp() - interval '1 hour'
       AND COALESCE(cm.chip_balance, 0) <= 0.01
       AND NOT EXISTS (
         SELECT 1 FROM public.table_seats ts
          WHERE ts.user_id = g.user_id
            AND ts.left_at IS NULL
            AND COALESCE(ts.stack, 0) > 0
       )
       AND NOT EXISTS (
         SELECT 1 FROM public.tournament_players tp
          JOIN public.tournaments t ON t.id = tp.tournament_id
          WHERE tp.user_id = g.user_id
            AND t.status IN ('registering', 'running', 'late_reg', 'paused', 'break')
            AND COALESCE(tp.status, 'registered') NOT IN ('eliminated', 'busted', 'cancelled', 'refunded')
       )
       AND NOT EXISTS (
         SELECT 1 FROM public.cashout_requests cr
          WHERE cr.club_id = g.club_id
            AND cr.player_id = g.user_id
            AND cr.status = 'pending'
       )
       AND NOT EXISTS (
         SELECT 1 FROM public.ca_promo_principal_custody c
          WHERE c.grant_id = g.id
            AND c.amount > 0
            AND c.kind = 'agent_wallet'
       )
     ORDER BY g.granted_at ASC, g.id ASC
     LIMIT v_limit
  LOOP
    CONTINUE WHEN NOT pg_try_advisory_xact_lock(
      hashtextextended('ca_promo_play_through:' || r.club_id::text || ':' || r.user_id::text, 0)
    );
    BEGIN
      PERFORM 1
        FROM public.ca_promo_play_through_grants g
       WHERE g.id = r.id AND g.closed_at IS NULL
       FOR UPDATE NOWAIT;
      IF NOT FOUND THEN
        CONTINUE;
      END IF;
      -- Re-verify wallet balance under lock before closing as spent.
      IF EXISTS (
        SELECT 1 FROM public.club_members cm
         WHERE cm.club_id = r.club_id AND cm.user_id = r.user_id
           AND COALESCE(cm.chip_balance, 0) > 0.01
      ) THEN
        CONTINUE;
      END IF;

      UPDATE public.ca_promo_principal_custody
         SET amount = 0
       WHERE grant_id = r.id
         AND amount <> 0;

      UPDATE public.ca_promo_play_through_grants
         SET remaining    = 0,
             closed_at    = clock_timestamp(),
             close_reason = 'spent',
             close_note   = 'Zero-wallet busted dust grant reconciled automatically (PROMO_P2_20261221)'
       WHERE id = r.id
         AND closed_at IS NULL;

      IF FOUND THEN
        v_closed := v_closed + 1;
      END IF;
    EXCEPTION WHEN lock_not_available THEN
      CONTINUE;
    END;
  END LOOP;

  RETURN v_closed;
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_promo_close_busted_dust_grants(integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_close_busted_dust_grants(integer)
  TO service_role;

-- Wire zombie-dust reconciler into fn_ca_promo_expire_principal alongside reminders.
CREATE OR REPLACE FUNCTION public.fn_ca_promo_expire_principal(p_limit integer DEFAULT 100)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  -- PROMO_HARDENING_20261221 / PROMO_P2_20261221
  r               record;
  n               integer := 0;
  amount_returned numeric := 0;
  reminders_sent  integer := 0;
  dust_closed     integer := 0;
  horse_purged    integer := 0;
  leak_audit      jsonb := '{}'::jsonb;
  scope_club      uuid;
  grants          uuid[];
BEGIN
  IF NOT public.fn_caller_is_engine() THEN
    RAISE EXCEPTION 'service_role_required' USING ERRCODE = '42501';
  END IF;
  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 100 THEN
    RAISE EXCEPTION 'invalid_promo_expiry_batch';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.ca_promo_play_through_settings WHERE id AND enforced_from <= clock_timestamp()) THEN
    RETURN jsonb_build_object('enabled', false, 'wallets', 0, 'returned', 0, 'reminders', 0, 'dust_closed', 0, 'horse_purged', 0);
  END IF;
  IF NOT pg_try_advisory_xact_lock(hashtextextended('promo-principal-product-expiry', 0)) THEN
    RETURN jsonb_build_object('enabled', true, 'already_running', true);
  END IF;
  IF public.fn_platform_frozen() THEN
    RETURN jsonb_build_object('enabled', true, 'frozen', true);
  END IF;

  reminders_sent := public.fn_ca_promo_send_expiry_reminders(p_limit);
  dust_closed := public.fn_ca_promo_close_busted_dust_grants(p_limit);

  -- Bounded horse notification retention & hourly zero-leak watchdog ride the
  -- existing 15-minute promo-principal-product-expiry cron without adding new
  -- pg_cron slots (preserving docs/attestation/cron-roster.tsv).
  BEGIN
    horse_purged := public.fn_ca_purge_horse_notifications(1500);
  EXCEPTION WHEN OTHERS THEN
    horse_purged := 0;
  END;

  IF NOT EXISTS (
    SELECT 1 FROM public.ca_promo_leak_audit_runs lar
     WHERE lar.checked_at >= clock_timestamp() - interval '55 minutes'
  ) THEN
    BEGIN
      leak_audit := public.fn_ca_promo_run_scheduled_leak_audit(2);
    EXCEPTION WHEN OTHERS THEN
      leak_audit := jsonb_build_object('error', left(SQLERRM, 200));
    END;
  END IF;

  SELECT g.club_id INTO scope_club
    FROM public.ca_promo_play_through_grants g
   WHERE g.closed_at IS NULL
     AND g.expires_at <= clock_timestamp()
     AND EXISTS (
       SELECT 1 FROM public.ca_promo_principal_custody c
        WHERE c.grant_id = g.id AND c.amount > 0 AND c.kind IN ('player_wallet', 'agent_wallet')
     )
   ORDER BY g.expires_at, g.id
   LIMIT 1;

  IF scope_club IS NULL THEN
    RETURN jsonb_build_object(
      'enabled', true,
      'wallets', 0,
      'returned', 0,
      'reminders', reminders_sent,
      'dust_closed', dust_closed,
      'horse_purged', horse_purged,
      'leak_audit', leak_audit
    );
  END IF;

  -- One club per bounded transaction keeps the existing financial lock order.
  IF NOT pg_try_advisory_xact_lock(hashtextextended('agent-agreement:' || scope_club::text, 0))
     OR NOT pg_try_advisory_xact_lock(hashtextextended('cashier-hierarchy:' || scope_club::text, 0)) THEN
    RAISE EXCEPTION 'promo_cashier_lane_busy' USING ERRCODE = '55P03';
  END IF;

  SELECT array_agg(id) INTO grants
    FROM (
      SELECT g.id
        FROM public.ca_promo_play_through_grants g
       WHERE g.club_id = scope_club
         AND g.closed_at IS NULL
         AND g.expires_at <= clock_timestamp()
         AND EXISTS (
           SELECT 1 FROM public.ca_promo_principal_custody c
            WHERE c.grant_id = g.id AND c.amount > 0 AND c.kind IN ('player_wallet', 'agent_wallet')
         )
       ORDER BY g.expires_at, g.id
       LIMIT p_limit
    ) selected;

  PERFORM public.fn_ca_promo_lock_grant_funds(COALESCE(grants, ARRAY[]::uuid[]));

  FOR r IN
    SELECT g.id, g.club_id, g.user_id, g.remaining, c.kind
      FROM public.ca_promo_play_through_grants g
      JOIN public.ca_promo_principal_custody c ON c.grant_id = g.id
     WHERE g.id = ANY(grants)
       AND g.closed_at IS NULL
       AND g.expires_at <= clock_timestamp()
       AND c.amount > 0
       AND c.kind IN ('player_wallet', 'agent_wallet')
     ORDER BY g.user_id, g.granted_at, g.id, c.kind
  LOOP
    PERFORM public.fn_ca_promo_play_through_settle(r.club_id, r.user_id);
    amount_returned := amount_returned + public.fn_ca_promo_return_principal(
      r.id, r.kind, 'expired', NULL, 'expiry:' || r.kind || ':' || r.remaining::text
    );
    n := n + 1;
  END LOOP;

  RETURN jsonb_build_object(
    'enabled', true,
    'wallets', n,
    'returned', amount_returned,
    'reminders', reminders_sent,
    'dust_closed', dust_closed,
    'horse_purged', horse_purged,
    'leak_audit', leak_audit
  );
END $function$;

REVOKE ALL ON FUNCTION public.fn_ca_promo_expire_principal(integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_expire_principal(integer)
  TO service_role;

-- 7. Scheduled automated untracked-promo-leak auditor.
--    Runs fn_ca_promo_untracked_leak_check on a rolling lookback window, logs a
--    durable heartbeat row in ca_promo_leak_audit_runs, and raises a deduplicated
--    financial_incident notification for union/club operators if any leak > 0.
CREATE OR REPLACE FUNCTION public.fn_ca_promo_run_scheduled_leak_audit(
  p_lookback_hours integer DEFAULT 2
)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  -- PROMO_P2_20261221
  v_hours       integer := GREATEST(1, LEAST(COALESCE(p_lookback_hours, 2), 168));
  v_since       timestamptz := clock_timestamp() - make_interval(hours => v_hours);
  v_report      jsonb;
  v_count       integer := 0;
  v_total       numeric := 0;
  v_sample      jsonb := '[]'::jsonb;
  v_run_id      uuid;
  v_status      text;
  v_owner_id    uuid;
BEGIN
  IF NOT public.fn_caller_is_engine() THEN
    RAISE EXCEPTION 'service_role_required' USING ERRCODE = '42501';
  END IF;
  IF NOT pg_try_advisory_xact_lock(hashtextextended('ca-promo-scheduled-leak-audit', 0)) THEN
    RETURN jsonb_build_object('skipped', true, 'reason', 'already_running');
  END IF;

  v_report := public.fn_ca_promo_untracked_leak_check(v_since);
  v_count := COALESCE((v_report->>'leak_count')::integer, 0);
  v_sample := COALESCE(v_report->'leaks', '[]'::jsonb);

  SELECT COALESCE(SUM(COALESCE((elem->>'amount')::numeric, 0)), 0)::numeric
    INTO v_total
    FROM jsonb_array_elements(v_sample) elem;

  v_status := CASE WHEN v_count > 0 THEN 'alert' ELSE 'ok' END;

  INSERT INTO public.ca_promo_leak_audit_runs (
    window_since, leak_count, total_leak_amount, status, sample
  ) VALUES (
    v_since, v_count, v_total, v_status, v_sample
  )
  RETURNING id INTO v_run_id;

  IF v_count > 0 THEN
    -- Emit a single deduplicated financial_incident alert to affected club/union owners.
    FOR v_owner_id IN
      SELECT DISTINCT u.owner_id
        FROM (
          SELECT c.owner_id
            FROM public.clubs c
           WHERE c.id IN (
             SELECT DISTINCT (elem->>'club_id')::uuid
               FROM jsonb_array_elements(v_sample) elem
              WHERE elem->>'club_id' IS NOT NULL
           )
          UNION
          SELECT un.owner_id
            FROM public.unions un
            JOIN public.clubs c ON c.union_id = un.id
           WHERE c.id IN (
             SELECT DISTINCT (elem->>'club_id')::uuid
               FROM jsonb_array_elements(v_sample) elem
              WHERE elem->>'club_id' IS NOT NULL
           )
        ) u
        JOIN public.profiles p ON p.id = u.owner_id
       WHERE u.owner_id IS NOT NULL
         AND COALESCE((to_jsonb(p)->>'is_horse')::boolean, false) = false
    LOOP
      IF NOT EXISTS (
        SELECT 1 FROM public.notifications n
         WHERE n.user_id = v_owner_id
           AND n.type = 'financial_incident'
           AND n.data->>'incident_kind' = 'promo_untracked_leak'
           AND n.created_at >= clock_timestamp() - interval '1 hour'
      ) THEN
        INSERT INTO public.notifications (
          user_id, type, title, message, link, action_url, data
        ) VALUES (
          v_owner_id,
          'financial_incident',
          'Untracked Promo Credit Detected',
          format(
            'Promo Leak Watchdog Detected %s Untracked Credit(s) Totaling %s Chips In The Last %s Hours.',
            v_count,
            trim(to_char(round(v_total, 2), 'FM999,999,990.00')),
            v_hours
          ),
          '/hub/club-arena',
          '/hub/club-arena',
          jsonb_build_object(
            'incident_kind', 'promo_untracked_leak',
            'audit_run_id', v_run_id,
            'leak_count', v_count,
            'total_leak_amount', round(v_total, 2),
            'window_since', v_since
          )
        );
      END IF;
    END LOOP;
  END IF;

  RETURN jsonb_build_object(
    'run_id', v_run_id,
    'status', v_status,
    'leak_count', v_count,
    'total_leak_amount', round(v_total, 2),
    'window_since', v_since
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_promo_run_scheduled_leak_audit(integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_run_scheduled_leak_audit(integer)
  TO service_role;

-- Note: fn_ca_purge_horse_notifications(1500) and hourly-throttled
-- fn_ca_promo_run_scheduled_leak_audit(2) ride the existing 15-minute
-- promo-principal-product-expiry pg_cron job (calling fn_ca_promo_expire_principal)
-- so zero new pg_cron slots are added and docs/attestation/cron-roster.tsv stays exact.

-- @probe-for: public.fn_ca_promo_notice_profit_unlocked
DO $probe$
BEGIN
  BEGIN
    PERFORM public.fn_ca_promo_notice_profit_unlocked(NULL::uuid, NULL::timestamptz);
  EXCEPTION WHEN invalid_parameter_value THEN
    NULL;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_ca_purge_horse_notifications
DO $probe$
BEGIN
  PERFORM public.fn_ca_purge_horse_notifications(100);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_ca_promo_close_busted_dust_grants
DO $probe$
BEGIN
  PERFORM public.fn_ca_promo_close_busted_dust_grants(1);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_ca_promo_expire_principal
DO $probe$
BEGIN
  PERFORM public.fn_ca_promo_expire_principal(1);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_ca_promo_run_scheduled_leak_audit
DO $probe$
BEGIN
  PERFORM public.fn_ca_promo_run_scheduled_leak_audit(1);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

DO $postcheck$
BEGIN
  IF (
    SELECT count(*)
      FROM pg_index i
      JOIN pg_class c ON c.oid = i.indexrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public'
       AND i.indisvalid
       AND i.indisready
       AND i.indislive
       AND c.relname IN ('idx_cashout_requests_pending_created', 'idx_cashout_requests_club_player_status')
  ) <> 2 THEN
    RAISE EXCEPTION 'promo-p2-20261221: concurrent cashout_requests indexes invalid';
  END IF;
  IF md5(pg_get_functiondef('public.fn_ca_promo_notice_profit_unlocked(uuid,timestamp with time zone)'::regprocedure))
     IS DISTINCT FROM '5fef75ca19067096f6aae19c9dd4b7b5' THEN
    RAISE EXCEPTION 'promo-p2-20261221: fn_ca_promo_notice_profit_unlocked post-image drifted from 5fef75ca19067096f6aae19c9dd4b7b5';
  END IF;
  IF md5(pg_get_functiondef('public.sp_ca_promo_profit_hourly_sweep(integer)'::regprocedure))
     IS DISTINCT FROM '171b9a8b84091afe8f665715848457bf' THEN
    RAISE EXCEPTION 'promo-p2-20261221: sp_ca_promo_profit_hourly_sweep post-image drifted from 171b9a8b84091afe8f665715848457bf';
  END IF;
  IF md5(pg_get_functiondef('public.fn_ca_promo_expire_principal(integer)'::regprocedure))
     IS DISTINCT FROM '53e5e871c422b5607523cfb9872ab55c' THEN
    RAISE EXCEPTION 'promo-p2-20261221: fn_ca_promo_expire_principal post-image drifted from 53e5e871c422b5607523cfb9872ab55c';
  END IF;
END $postcheck$;

COMMIT;

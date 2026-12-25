-- The promo sweep unlocked nothing at 04:14 UTC on 2026-12-25. Its time limit
-- started before it built its list. Between 19:45 and 22:30 Chicago the limit is
-- 6 seconds, the list took 12 (about 6 once warm), and it left at the first
-- player with nobody checked, reporting success. Players were still unlocked when
-- they sat, left or cashed out; only the sweep stood still.
-- The limit now starts at the first player. A run lasts the list plus the limit,
-- and two runs never overlap: the lock and the ten minute schedule are unchanged.
-- @replaces-md5: public.sp_ca_promo_profit_hourly_sweep(integer)=37d92b5140272514eb9dab447864ccc0
-- @live-proof: position('SWEEP_CLOCK_20261225' in pg_get_functiondef('public.sp_ca_promo_profit_hourly_sweep(integer)'::regprocedure)) > 0
-- @probe-exempt: public.sp_ca_promo_profit_hourly_sweep It commits after every player, so it cannot run inside a migration; tests/promo-unlock-rules.law.test.ts calls it.
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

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
          v_act_mutated := (v_paid ->> 'quarter_chips')::numeric > 0 OR (v_paid ->> 'closed')::integer > 0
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

REVOKE ALL ON PROCEDURE public.sp_ca_promo_profit_hourly_sweep(integer) FROM PUBLIC, anon, authenticated, service_role;

COMMIT;

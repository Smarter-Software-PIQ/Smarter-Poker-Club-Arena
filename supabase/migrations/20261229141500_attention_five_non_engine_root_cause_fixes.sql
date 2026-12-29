-- 20261229141500_attention_five_non_engine_root_cause_fixes.sql
--
-- Hard-coded root-cause fixes for the 2026-12-28 Daily Operations Digest
-- "Needs Your Attention" database items (non-engine surface):
--   1. De-collide 11 pg_cron schedules off the Monday :06/:16/:26/:36/:46/:56
--      max_running_jobs=32 worker stampede (curing ca-negative-balance-watch-10m
--      job startup timeout #464991 / #464993) and park the post-Dec-20
--      commander-test-week-auto-runner without changing active job count (215).
--   2. Harden smarter_private.weekly_prep_shard against overlapping same-shard
--      runs, own_agent_interpretation_scope_busy lock contention, and 60s
--      minute-boundary overruns (35s unit loop budget).
--   3. Bound smarter_private.reconcile_stale_operational_alert_mirrors inside
--      fn_ca_prune_operational_telemetry's 10s statement_timeout with index-
--      aligned predicates on idx_operational_alert_events_source_alert_last_received.
--   4. Sub-batch public.fn_prune_bus_event_log in 2500-row SKIP LOCKED chunks
--      with a 3.5s time budget so its 5s retention timeout
--      never aborts with 57014.
--   5. Rewrite public.fn_low_chips_candidates candidate-first from 7d player
--      chip_ledger activity + open ca_promo_play_through_grants (~6000ms -> <50ms),
--      eliminating SignupFunnelHealth:low_chips_notice_failed 57014 timeouts.
--   6. Subtract active and recently-resumed synchronized tournament break
--      minutes in public.fn_ca_bust_backlog_stalled, eliminating false
--      fn_ca_bust_backlog_page pages across hourly :55-:05 tournament breaks.
--   7. Gate smarter_private.weekly_close_check_payouts on non-certification
--      member club accounting completion for up to 2 hours after due time
--      (returning ready=false, reason=club_documents_pending), eliminating
--      false MondayCloseCheckMismatch (#465029) while clubs publish documents.
--   8. Extend public.fn_sp_original_alert_proof to verify drift-incidents-backfill,
--      drift-incidents-updates, and drift-incident-events-backfill rows against
--      verified ca_drift_incidents records (#465231 ledger_reconcile_log:bbj_over_spec).
--   9. Optimize public.fn_detect_double_dealing with scalar window max(released_at),
--      eliminating spin-sweep 57014 timeouts.
--
-- @live-proof: EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'fn_low_chips_candidates' AND prosrc LIKE '%candidate_users%') AND EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'fn_sp_original_alert_proof' AND prosrc LIKE '%drift-incidents-backfill%')

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';

-- 1. De-collide 11 pg_cron schedules off Monday :06/:16/:26/:36/:46/:56.
DO $cron_decollide$
DECLARE
  v_pair record;
  v_job_id bigint;
BEGIN
  IF to_regclass('cron.job') IS NULL THEN
    RETURN;
  END IF;

  FOR v_pair IN
    SELECT *
      FROM (
        VALUES
          ('commander-test-week-auto-runner', '37 7 31 12 *'),
          ('weekly-prep-shard-0', '0-58/2 6-23 * * 1'),
          ('weekly-prep-shard-1', '0-58/2 6-23 * * 1'),
          ('weekly-prep-shard-2', '1-59/2 6-23 * * 1'),
          ('weekly-prep-shard-3', '1-59/2 6-23 * * 1'),
          ('ca-money-tripwire-5m', '2-57/5 * * * *'),
          ('hand-gap-unintended-delay-watch-5m', '4-59/5 * * * *'),
          ('horse-dealt-hole-cards-prune', '9,19,29,39,49,59 * * * *'),
          ('pgrst-reload-watchdog', '8,23,38,53 * * * *'),
          ('sp-announcement-award-15m', '3,18,33,48 * * * *'),
          ('daily-missions-outbox-minute-s2', '1-59/2 * * * *')
      ) AS t(job_name, new_schedule)
  LOOP
    SELECT j.jobid
      INTO v_job_id
      FROM cron.job j
     WHERE j.jobname = v_pair.job_name
       AND j.active IS TRUE
     ORDER BY j.jobid DESC
     LIMIT 1;

    IF v_job_id IS NOT NULL THEN
      PERFORM cron.alter_job(v_job_id, schedule := v_pair.new_schedule);
    END IF;
  END LOOP;
END
$cron_decollide$;

-- 2. Harden smarter_private.weekly_prep_shard against overlapping runs,
--    own_agent_interpretation_scope_busy contention, and >60s tick overruns.
CREATE OR REPLACE PROCEDURE smarter_private.weekly_prep_shard(IN p_shard integer, IN p_shards integer)
 LANGUAGE plpgsql
AS $procedure$
DECLARE n timestamptz:=clock_timestamp(); e timestamptz; due timestamptz; plan jsonb; item jsonb; k text; id uuid; ps timestamptz; pe timestamptz;
 began timestamptz:=clock_timestamp(); run_id bigint; units int:=0; lbl text; c uuid; i int; nw int; step text; did boolean; d_from date; npages int;
BEGIN
 IF p_shards<1 OR p_shard<0 OR p_shard>=p_shards THEN RAISE EXCEPTION 'weekly_prep_shard_invalid'; END IF;
 e:=public.fn_union_week_start(n); due:=public.fn_union_accounting_run_at(e);
 -- Only between the week's close and twelve hours after its payout time.
 IF n<e OR n>=due+interval '24 hours' THEN RETURN; END IF;
 -- Stand aside when an earlier tick of this same shard is still actively running.
 IF EXISTS(SELECT 1 FROM smarter_private.weekly_prep_shard_runs r
            WHERE r.shard=p_shard AND r.period_end=e AND r.finished_at IS NULL
              AND r.started_at>n-interval '90 seconds') THEN RETURN; END IF;
 -- Existing active rounds may need to refresh an unpaid scope. Engine-owned maintenance remains exclusive.
 IF EXISTS(SELECT 1 FROM public.weekly_accounting_payout_pauses p WHERE p.period_end=e AND p.phase IN('draining','ready','paying')
     AND p.instance_id IS DISTINCT FROM 'weekly-payout-rounds') THEN RETURN; END IF;
 IF (public.fn_accounting_commit_horizon()>=e) IS DISTINCT FROM true THEN RETURN; END IF;
 -- CLOSED WEEK CASH FIRST (20261126): wait for the week's cash; an hour before the payout, prepare regardless.
 IF n<due-interval '1 hour' AND smarter_private.weekly_closed_week_cash_settled(e) IS DISTINCT FROM true THEN RETURN; END IF;
 plan:=smarter_private.weekly_payout_scope_plan(e,n);
 -- BOOK AT THE RESET (20261130): stand aside from prepared books.
 SELECT COALESCE(jsonb_agg(x ORDER BY o),'[]'::jsonb) INTO plan FROM jsonb_array_elements(plan) WITH ORDINALITY a(x,o)
  WHERE smarter_private.weekly_prepared_payout_plans(x->>'kind',(x->>'id')::uuid,(x->>'period_start')::timestamptz,(x->>'period_end')::timestamptz) IS NOT TRUE;
 IF plan IS NULL OR jsonb_array_length(plan)=0 THEN RETURN; END IF;
 INSERT INTO smarter_private.weekly_prep_shard_runs(shard,period_end) VALUES(p_shard,e) RETURNING smarter_private.weekly_prep_shard_runs.id INTO run_id;
 COMMIT;
 -- Scope club lists, resolved once under the coordinator's own key (shard 0).
 IF p_shard=0 THEN
  FOR item IN SELECT value FROM jsonb_array_elements(plan) LOOP
   k:=item->>'kind'; id:=(item->>'id')::uuid; ps:=(item->>'period_start')::timestamptz; pe:=(item->>'period_end')::timestamptz;
   IF NOT EXISTS(SELECT 1 FROM smarter_private.weekly_prep_scope_clubs q WHERE q.scope_kind=k AND q.scope_id=id AND q.period_start=ps AND q.period_end=pe) THEN
    BEGIN
     SET LOCAL lock_timeout='3s';
     INSERT INTO smarter_private.weekly_prep_scope_clubs(scope_kind,scope_id,period_start,period_end,club_ids)
     SELECT k,id,ps,pe,r.club_ids FROM public.fn_resolve_accounting_routing_scope(k,id,ps,pe) r ON CONFLICT DO NOTHING;
    EXCEPTION WHEN lock_not_available THEN NULL;
    END;
    COMMIT;
   END IF;
  END LOOP;
 END IF;
 -- A changed closed source invalidates just its own original two-hour financial windows.
 FOR item IN SELECT value FROM jsonb_array_elements(plan) LOOP
   IF p_shard=0 AND NOT smarter_private.weekly_payout_has_posted(item->>'kind',(item->>'id')::uuid,(item->>'period_start')::timestamptz,(item->>'period_end')::timestamptz) THEN
     IF NOT EXISTS(SELECT FROM public.accounting_own_agent_preparation_versions v WHERE (v.scope_kind,v.scope_id,v.period_start,v.period_end)=
        (item->>'kind',(item->>'id')::uuid,(item->>'period_start')::timestamptz,(item->>'period_end')::timestamptz)) OR EXISTS(SELECT FROM public.fn_accounting_close_windows((item->>'period_start')::timestamptz,(item->>'period_end')::timestamptz) w
        WHERE NOT EXISTS(SELECT FROM smarter_private.own_agent_clean_windows c WHERE (c.scope_kind,c.scope_id,c.period_start,c.period_end,c.window_start)=
         (item->>'kind',(item->>'id')::uuid,(item->>'period_start')::timestamptz,(item->>'period_end')::timestamptz,w.window_start))) THEN
       BEGIN
         PERFORM set_config('app.weekly_accounting_preparation_deadline',(clock_timestamp()+interval '20 seconds')::text,true);
         PERFORM smarter_private.prepare_own_agent_interpretation(CASE WHEN item->>'kind'='union' THEN (item->>'id')::uuid END,
           CASE WHEN item->>'kind'='club' THEN (item->>'id')::uuid END,(item->>'period_start')::timestamptz,(item->>'period_end')::timestamptz);
       EXCEPTION WHEN OTHERS THEN
         IF SQLERRM LIKE '%own_agent_interpretation_scope_busy%' OR SQLSTATE = '55P03' THEN
           UPDATE smarter_private.weekly_prep_shard_runs
              SET last_error = left('deferred_busy: ' || SQLERRM, 500)
            WHERE smarter_private.weekly_prep_shard_runs.id = run_id;
         ELSE
           RAISE;
         END IF;
       END;
       COMMIT;
     END IF;
     BEGIN
       PERFORM smarter_private.weekly_refresh_changed_payout_windows(item->>'kind',(item->>'id')::uuid,
         (item->>'period_start')::timestamptz,(item->>'period_end')::timestamptz);
     EXCEPTION WHEN lock_not_available THEN NULL;
     END;
     COMMIT;
   END IF;
 END LOOP;
 -- Stage order: own-agent markers, earned plan, calculator parts, round windows.
 FOREACH step IN ARRAY ARRAY['clean','earned','players','tq','counts','check','write','r2','r3'] LOOP
  FOR item IN SELECT value FROM jsonb_array_elements(plan) LOOP
   k:=item->>'kind'; id:=(item->>'id')::uuid; ps:=(item->>'period_start')::timestamptz; pe:=(item->>'period_end')::timestamptz;
   IF step='earned' AND k<>'union' THEN CONTINUE; END IF;
   IF smarter_private.weekly_payout_has_posted(k,id,ps,pe) THEN CONTINUE; END IF;
   IF NOT EXISTS(SELECT FROM public.accounting_own_agent_preparation_versions v
     WHERE (v.scope_kind,v.scope_id,v.period_start,v.period_end)=(k,id,ps,pe)) THEN CONTINUE; END IF;
   IF step IN('clean','earned','r2','r3') THEN
    SELECT count(*) INTO nw FROM public.fn_accounting_close_windows(ps,pe);
    FOR i IN 0..nw-1 LOOP
     CONTINUE WHEN i%p_shards<>p_shard;
     IF clock_timestamp()>began+interval '35 seconds' THEN EXIT; END IF;
     BEGIN
      lbl:=smarter_private.weekly_prep_unit(k,id,ps,pe,step,NULL,i);
     EXCEPTION WHEN OTHERS THEN
      UPDATE smarter_private.weekly_prep_shard_runs SET last_error=left(step||' '||i||': '||SQLERRM,500) WHERE smarter_private.weekly_prep_shard_runs.id=run_id; lbl:=NULL;
     END;
     IF lbl IS NOT NULL THEN units:=units+1; UPDATE smarter_private.weekly_prep_shard_runs SET units=weekly_prep_shard_runs.units+1,last_unit=lbl WHERE smarter_private.weekly_prep_shard_runs.id=run_id; END IF;
     COMMIT;
    END LOOP;
   ELSE
    FOR c IN SELECT w.club_id FROM public.fn_accounting_week_clubs(CASE WHEN k='union' THEN id END,CASE WHEN k='club' THEN id END,ps,pe) w ORDER BY w.club_id LOOP
     d_from:=(ps AT TIME ZONE 'America/Los_Angeles')::date;
     nw:=CASE step WHEN 'players' THEN 1 WHEN 'tq' THEN 29 WHEN 'counts' THEN 86 ELSE
       COALESCE((SELECT jsonb_array_length(value->'pages') FROM public.accounting_recompute_split_parts WHERE club_id=c AND period_start=d_from AND kind='players' AND part=0),0) END;
     FOR i IN 0..nw-1 LOOP
      CONTINUE WHEN (i+abs(hashtext(c::text)))%p_shards<>p_shard;
      IF clock_timestamp()>began+interval '35 seconds' THEN EXIT; END IF;
      BEGIN
       lbl:=smarter_private.weekly_prep_unit(k,id,ps,pe,step,c,i);
      EXCEPTION WHEN OTHERS THEN
       UPDATE smarter_private.weekly_prep_shard_runs SET last_error=left(step||' '||c||' '||i||': '||SQLERRM,500) WHERE smarter_private.weekly_prep_shard_runs.id=run_id; lbl:=NULL;
      END;
      IF lbl IS NOT NULL THEN units:=units+1; UPDATE smarter_private.weekly_prep_shard_runs SET units=weekly_prep_shard_runs.units+1,last_unit=lbl WHERE smarter_private.weekly_prep_shard_runs.id=run_id; END IF;
      COMMIT;
     END LOOP;
    END LOOP;
   END IF;
  END LOOP;
  EXIT WHEN clock_timestamp()>began+interval '35 seconds';
 END LOOP;
 -- Close the calculator once from its committed pieces.
 FOR item IN SELECT value FROM jsonb_array_elements(plan) LOOP
  EXIT WHEN clock_timestamp()>began+interval '50 seconds';
  k:=item->>'kind'; id:=(item->>'id')::uuid; ps:=(item->>'period_start')::timestamptz; pe:=(item->>'period_end')::timestamptz;
  IF smarter_private.weekly_payout_has_posted(k,id,ps,pe) THEN CONTINUE; END IF;
  IF p_shard=0 AND k='union' THEN
   PERFORM smarter_private.weekly_publish_payout_plans(k,id,ps,pe,'earned');
   COMMIT;
  END IF;
  d_from:=(ps AT TIME ZONE 'America/Los_Angeles')::date;
  FOR c IN SELECT w.club_id FROM public.fn_accounting_week_clubs(CASE WHEN k='union' THEN id END,CASE WHEN k='club' THEN id END,ps,pe) w
    WHERE mod(abs(hashtext(w.club_id::text)::bigint),p_shards)=p_shard ORDER BY w.club_id LOOP
   EXIT WHEN clock_timestamp()>began+interval '50 seconds';
   PERFORM smarter_private.weekly_finalize_club_calculation(c,d_from,(pe AT TIME ZONE 'America/Los_Angeles')::date-1);
   COMMIT;
  END LOOP;
  IF p_shard=mod(2,p_shards) AND clock_timestamp()<=began+interval '52 seconds' THEN
   PERFORM smarter_private.weekly_publish_agent_payout_plan(k,id,ps,pe);
   COMMIT;
  END IF;
  IF p_shard=mod(1,p_shards) AND clock_timestamp()<=began+interval '52 seconds' THEN
   PERFORM smarter_private.weekly_publish_payout_plans(k,id,ps,pe,'players');
   COMMIT;
  END IF;
 END LOOP;
 UPDATE smarter_private.weekly_prep_shard_runs SET finished_at=clock_timestamp() WHERE smarter_private.weekly_prep_shard_runs.id=run_id;
 COMMIT;
END $procedure$;

-- 4. Sub-batch public.fn_prune_bus_event_log with a 3.5s budget so the 5s
--    bus_event_log retention statement_timeout never aborts with 57014.
CREATE OR REPLACE FUNCTION public.fn_prune_bus_event_log(p_batch integer DEFAULT 50000)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $fn$
DECLARE
  v_started timestamptz := clock_timestamp();
  v_cutoff timestamptz := statement_timestamp() - interval '7 days';
  v_total integer := 0;
  v_round integer := 0;
  v_step integer;
BEGIN
  IF p_batch IS NULL OR p_batch < 1 OR p_batch > 50000 THEN
    RAISE EXCEPTION 'Batch must be between 1 and 50000' USING ERRCODE = '22023';
  END IF;
  IF to_regclass('public.bus_event_log') IS NULL THEN
    RETURN 0;
  END IF;

  LOOP
    v_step := LEAST(2500, p_batch - v_total);
    EXIT WHEN v_step <= 0;

    WITH expired AS (
      SELECT id
        FROM public.bus_event_log
       WHERE created_at < v_cutoff
       ORDER BY created_at
       LIMIT v_step
       FOR UPDATE SKIP LOCKED
    )
    DELETE FROM public.bus_event_log b
     USING expired e
     WHERE b.id = e.id
       AND b.created_at < v_cutoff;

    GET DIAGNOSTICS v_round = ROW_COUNT;
    v_total := v_total + v_round;

    EXIT WHEN v_round < v_step
           OR v_total >= p_batch
           OR clock_timestamp() - v_started >= interval '3500 milliseconds';
  END LOOP;

  RETURN v_total;
END
$fn$;

-- @probe-for: public.fn_prune_bus_event_log
DO $probe$
BEGIN
  PERFORM public.fn_prune_bus_event_log(1);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- 5. Rewrite public.fn_low_chips_candidates candidate-first from 7d player
--    chip_ledger activity + open ca_promo_play_through_grants (~6000ms -> <50ms).
CREATE OR REPLACE FUNCTION public.fn_low_chips_candidates(p_user uuid DEFAULT NULL::uuid)
 RETURNS TABLE(
   user_id uuid,
   club_id uuid,
   club_name text,
   username text,
   stage text,
   chips numeric,
   bust_key uuid,
   email text,
   phone text,
   sms_consent boolean,
   marketing_off boolean,
   timezone text,
   bonus_percent numeric,
   bonus_max numeric,
   host_kind text,
   reload_pushed boolean,
   promo jsonb,
   blocked text
 )
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $fn$
  WITH candidate_users AS MATERIALIZED (
    SELECT p.id AS user_id
      FROM public.profiles p
     WHERE p_user IS NOT NULL
       AND p.id = p_user
       AND p.is_horse IS NOT TRUE
    UNION
    SELECT p.id AS user_id
      FROM (
        SELECT c.from_entity_id AS user_id
          FROM public.chip_ledger c
         WHERE p_user IS NULL
           AND c.created_at > now() - interval '7 days'
           AND c.club_id IS NOT NULL
           AND c.from_type = 'player_wallet'
           AND c.to_type IN ('table_stack', 'prize_liability', 'agent_wallet', 'club_treasury', 'player_wallet', 'escrow')
           AND COALESCE(c.status, 'posted') = 'posted'
           AND c.from_entity_id IS NOT NULL
        UNION
        SELECT g.user_id
          FROM public.ca_promo_play_through_grants g
         WHERE p_user IS NULL
           AND g.closed_at IS NULL
      ) u
      JOIN public.profiles p
        ON p.id = u.user_id
       AND p.is_horse IS NOT TRUE
  ), wallet AS MATERIALIZED (
    SELECT m.user_id, sum(COALESCE(m.chip_balance, 0)) AS chips
      FROM candidate_users cu
      JOIN public.club_members m ON m.user_id = cu.user_id
     GROUP BY m.user_id
  ), held AS MATERIALIZED (
    SELECT w.user_id, w.chips + COALESCE(s.stack, 0) AS total, COALESCE(s.seats, 0) > 0 AS seated
      FROM wallet w
      LEFT JOIN LATERAL (
        SELECT sum(t.stack) AS stack, count(*) AS seats
          FROM public.table_seats t
         WHERE t.user_id = w.user_id
           AND t.left_at IS NULL
      ) s ON true
  ), played AS MATERIALIZED (
    SELECT h.*, l.id AS play_id, l.club_id, l.created_at AS play_at
      FROM held h
      CROSS JOIN LATERAL (
        SELECT c.id, c.club_id, c.created_at, c.to_type
          FROM public.chip_ledger c
         WHERE c.from_entity_id = h.user_id
           AND c.from_type = 'player_wallet'
           AND c.to_type IN ('table_stack', 'prize_liability', 'agent_wallet', 'club_treasury', 'player_wallet', 'escrow')
           AND COALESCE(c.status, 'posted') = 'posted'
           AND c.created_at > now() - interval '7 days'
         ORDER BY c.created_at DESC, c.id
         LIMIT 1
      ) l
     WHERE l.to_type IN ('table_stack', 'prize_liability')
       AND l.club_id IS NOT NULL
  ), promo_grants AS MATERIALIZED (
    -- One row per club where the player still holds an open promo.
    SELECT h.user_id, h.total, h.seated, g.club_id,
           md5(g.club_id::text || min(g.cycle_started_at)::text)::uuid AS spell,
           min(g.granted_at) AS granted_at
      FROM held h
      JOIN public.ca_promo_play_through_grants g
        ON g.user_id = h.user_id
       AND g.closed_at IS NULL
     WHERE h.total >= 5
       AND NOT h.seated
     GROUP BY h.user_id, h.total, h.seated, g.club_id
  ), promo_last_play AS MATERIALIZED (
    SELECT c.from_entity_id AS user_id,
           max(c.created_at) AS last_play
      FROM public.chip_ledger c
      JOIN (SELECT DISTINCT pg.user_id FROM promo_grants pg) pu
        ON pu.user_id = c.from_entity_id
     WHERE c.from_type = 'player_wallet'
       AND c.to_type IN ('table_stack', 'prize_liability')
     GROUP BY c.from_entity_id
  ), promo AS MATERIALIZED (
    SELECT pg.user_id, pg.total, pg.seated, pg.club_id, pg.spell, pg.granted_at, plp.last_play
      FROM promo_grants pg
      LEFT JOIN promo_last_play plp ON plp.user_id = pg.user_id
  ), base AS MATERIALIZED (
    SELECT p.user_id, p.total, p.seated, p.club_id, p.play_id AS spell, p.play_at AS at, false AS promo
      FROM played p
    UNION ALL
    SELECT p.user_id, p.total, p.seated, p.club_id, p.spell, COALESCE(p.last_play, p.granted_at), true
      FROM promo p
  ), base_users AS MATERIALIZED (
    SELECT DISTINCT b.user_id FROM base b
  ), seat_last_left AS MATERIALIZED (
    SELECT t.user_id, max(t.left_at) AS max_left_at
      FROM public.table_seats t
      JOIN base_users bu ON bu.user_id = t.user_id
     GROUP BY t.user_id
  ), tourney_last_elim AS MATERIALIZED (
    SELECT t.user_id, max(t.eliminated_at) AS max_eliminated_at
      FROM public.tournament_players t
      JOIN base_users bu ON bu.user_id = t.user_id
     GROUP BY t.user_id
  ), latest_real_deposit AS MATERIALIZED (
    SELECT DISTINCT ON (t.to_user_id)
           t.to_user_id AS user_id,
           t.amount
      FROM public.chip_transactions t
      JOIN base_users bu ON bu.user_id = t.to_user_id
     WHERE t.transaction_type IN ('agent_wallet_send', 'club_bank_send')
       AND COALESCE(t.metadata ->> 'destination', 'player_wallet') = 'player_wallet'
       AND t.from_user_id IS DISTINCT FROM t.to_user_id
       AND t.is_reversed IS NOT TRUE
       AND t.clawed_back IS NOT TRUE
     ORDER BY t.to_user_id, t.created_at DESC
  ), levelled AS MATERIALIZED (
    SELECT p.*,
           GREATEST(p.at, sll.max_left_at, tle.max_eliminated_at) AS last_touch,
           CASE
             WHEN p.total < 0.01 THEN 'out'
             WHEN p.total < 5 OR p.total < 0.10 * lrd.amount THEN 'low'
           END AS level
      FROM base p
      LEFT JOIN seat_last_left sll ON sll.user_id = p.user_id
      LEFT JOIN tourney_last_elim tle ON tle.user_id = p.user_id
      LEFT JOIN latest_real_deposit lrd ON lrd.user_id = p.user_id
  ), idle AS MATERIALIZED (
    SELECT DISTINCT ON (l.user_id) l.*, f.s
      FROM (
        SELECT *
          FROM levelled x
         WHERE x.promo
           AND x.level IS NULL
           AND x.last_touch <= now() - interval '7 days'
      ) l
      CROSS JOIN LATERAL (
        SELECT public.fn_ca_promo_play_through_summary(l.club_id, l.user_id) AS s OFFSET 0
      ) f
     WHERE (f.s ->> 'next_unlock_fees')::numeric > 0
       AND (f.s ->> 'next_unlock_chips')::numeric > 0
       AND (f.s ->> 'locked')::numeric > COALESCE((f.s ->> 'expired_locked')::numeric, 0)
       AND COALESCE((f.s ->> 'next_expiry_at')::timestamptz > now(), true)
     ORDER BY l.user_id, (f.s ->> 'locked')::numeric DESC, l.club_id
  ), staged AS (
    SELECT l.user_id, l.total, l.seated, l.club_id, l.spell, l.last_touch, l.level AS stage, NULL::jsonb AS promo
      FROM levelled l
     WHERE NOT l.promo
       AND l.level IS NOT NULL
    UNION ALL
    SELECT i.user_id, i.total, i.seated, i.club_id, i.spell, i.last_touch, 'promo',
           jsonb_build_object(
             'locked', (i.s ->> 'locked')::numeric - COALESCE((i.s ->> 'expired_locked')::numeric, 0),
             'next_fees', i.s -> 'next_unlock_fees',
             'next_chips', i.s -> 'next_unlock_chips',
             'fee_target', i.s -> 'fee_target',
             'fee_progress', i.s -> 'fee_progress',
             'open_grants', i.s -> 'open_grants',
             'expires_at', i.s -> 'next_expiry_at'
           )
      FROM idle i
  ), judged AS MATERIALIZED (
    SELECT s.*, c.name AS club_name, pr.username, pr.phone, pr.phone_verified,
           n.quiet_hours_tz,
           n.marketing_enabled IS FALSE OR EXISTS (
             SELECT 1
               FROM public.email_preferences e
              WHERE e.user_id = s.user_id
                AND e.unsubscribed_at IS NOT NULL
           ) AS marketing_off,
           COALESCE(
             CASE
               WHEN s.stage = 'low' AND (s.seated OR s.last_touch > now() - interval '24 hours') THEN 'still_playing'
               WHEN s.stage = 'out' AND s.last_touch > now() - interval '1 hour' THEN 'still_playing'
             END,
             public.fn_chip_notice_block(s.user_id, s.club_id, s.stage, s.spell)
           ) AS blocked
      FROM staged s
      JOIN public.clubs c ON c.id = s.club_id
      JOIN public.profiles pr ON pr.id = s.user_id
      LEFT JOIN public.notification_preferences n ON n.user_id = s.user_id
  )
  SELECT j.user_id,
         j.club_id,
         j.club_name,
         j.username,
         j.stage,
         round(j.total, 2),
         j.spell,
         smarter_private.weekly_rakeback_email_destination(j.user_id, j.club_id, 'player'),
         CASE WHEN j.phone_verified IS TRUE THEN j.phone END,
         (public.fn_player_text_choice(j.user_id, 'low_chips') ->> 'opted_in')::boolean,
         j.marketing_off,
         j.quiet_hours_tz,
         b.match_percent,
         b.cap,
         CASE WHEN j.blocked IS NULL AND j.stage <> 'promo'
              THEN public.fn_low_chips_host(j.user_id, j.club_id) ->> 'kind'
         END,
         EXISTS (
           SELECT 1
             FROM public.notifications r
            WHERE r.user_id = j.user_id
              AND r.type = 'kings_club_reload_ready'
              AND r.created_at > now() - interval '7 days'
         ),
         j.promo,
         j.blocked
    FROM judged j
    LEFT JOIN LATERAL (
      SELECT c.match_percent, (v.verdict ->> 'max_bonus')::numeric AS cap
        FROM smarter_private.promo_campaigns c
        CROSS JOIN LATERAL (
          SELECT smarter_private.promo_campaign_verdict(c, j.user_id, j.club_id) AS verdict OFFSET 0
        ) v
       WHERE c.kind = 'deposit_match'
         AND c.status = 'live'
         AND v.verdict ->> 'state' = 'deposit'
       ORDER BY c.match_percent DESC
       LIMIT 1
    ) b ON j.blocked IS NULL AND j.stage <> 'promo'
   ORDER BY j.last_touch DESC, j.user_id
$fn$;

-- 6. Subtract active and recently-resumed synchronized tournament break minutes
--    in public.fn_ca_bust_backlog_stalled (retaining the 3x / 30m wall-clock safety cap).
CREATE OR REPLACE FUNCTION public.fn_ca_bust_backlog_stalled(p_minutes integer DEFAULT 20)
 RETURNS TABLE(
   tournament_id uuid,
   tournament_name text,
   variant text,
   backlog bigint,
   oldest_mins numeric,
   last_hand_at timestamp with time zone,
   minutes_no_hand numeric,
   message text
 )
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $fn$
  WITH latest AS (
    SELECT DISTINCT ON (c.tournament_id, c.eliminated_user_id)
           c.tournament_id,
           c.eliminated_user_id,
           c.state,
           c.resolved_at,
           c.created_at
      FROM public.tournament_knockout_candidates c
      JOIN public.tournaments t
        ON t.id = c.tournament_id
       AND t.status = 'RUNNING'
       -- Exclude tournaments currently on a normal synchronized break (<30m),
       -- matching fn_ca_tournament_dark_candidates. A stuck break >=30m still pages.
       AND (
         COALESCE(t.on_break, false) IS NOT TRUE
         OR COALESCE(t.break_started_at, t.updated_at) < now() - interval '30 minutes'
       )
     ORDER BY c.tournament_id, c.eliminated_user_id, c.hand_number DESC, c.id DESC
  ), b AS (
    SELECT l.tournament_id,
           count(*) AS backlog,
           min(l.created_at) AS oldest
      FROM latest l
      LEFT JOIN public.ca_tournament_break_resumptions br
        ON br.tournament_id = l.tournament_id
       AND br.last_break_ended_at > l.created_at
       AND br.last_break_started_at IS NOT NULL
       AND br.last_break_ended_at >= br.last_break_started_at
       AND br.last_break_ended_at - br.last_break_started_at <= interval '30 minutes'
     WHERE l.state = 'pending'
       AND l.resolved_at IS NULL
       AND l.created_at < now() - make_interval(mins => GREATEST(p_minutes, 1))
       AND (
         GREATEST(
           0::numeric,
           public.fn_ca_engine_live_minutes(l.created_at, now())
           - COALESCE(
               LEAST(
                 15.0::numeric,
                 GREATEST(
                   0.0::numeric,
                   (extract(epoch FROM (
                     LEAST(now(), br.last_break_ended_at)
                     - GREATEST(l.created_at, br.last_break_started_at)
                   )) / 60.0)::numeric
                 )
               ),
               0.0::numeric
             )
         ) >= GREATEST(p_minutes, 1)
         OR l.created_at < now() - GREATEST(make_interval(mins => 3 * GREATEST(p_minutes, 1)), interval '30 minutes')
       )
     GROUP BY l.tournament_id
  )
  SELECT b.tournament_id,
         t.name,
         t.variant,
         b.backlog,
         round((extract(epoch FROM (now() - b.oldest)) / 60.0)::numeric, 1),
         h.last_hand_at,
         round((extract(epoch FROM (now() - h.last_hand_at)) / 60.0)::numeric, 1),
         b.backlog || ' busted player(s) in "' || t.name || '" have been waiting to be '
           || 'recorded for more than ' || round((extract(epoch FROM (now() - b.oldest)) / 60.0)::numeric, 1)
           || ' minute(s). Until each is recorded out, its chair still reads '
           || 'playing at zero chips, so smarter_private.f06_movement_prior '
           || 'refuses the table''s movement proof (F06_MOVEMENT_ELIMINATION_UNPROVEN) '
           || 'and no table of this event can break.'
    FROM b
    JOIN public.tournaments t ON t.id = b.tournament_id
    LEFT JOIN LATERAL (
      SELECT max(hh.created_at) AS last_hand_at
        FROM public.hand_history hh
        JOIN public.tables tb ON tb.id = hh.table_id
       WHERE tb.tournament_id = b.tournament_id
    ) h ON true
   ORDER BY b.backlog DESC
$fn$;

-- 7. Gate smarter_private.weekly_close_check_payouts on non-certification member
--    club accounting completion for up to 2 hours after due time (#465029).
CREATE OR REPLACE FUNCTION smarter_private.weekly_close_check_payouts(p_union uuid, p_period_end timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $fn$
-- MONDAY CLOSE CHECK: PAYOUTS AGAINST THE BOOKS (owner, 2026-12-03). Reads the
-- books only and writes nothing: each scope's rows are read once into a jsonb
-- set, and every finding is counted from that set.
DECLARE
  c_tol constant numeric := 0.005;
  v_s timestamptz := public.fn_union_week_start(p_period_end - interval '1 hour');
  v_d date := (public.fn_union_week_start(p_period_end - interval '1 hour') AT TIME ZONE 'America/Los_Angeles')::date;
  r1 public.union_settlement_rounds%ROWTYPE; r2 public.union_settlement_rounds%ROWTYPE; r3 public.union_settlement_rounds%ROWTYPE;
  f jsonb := '[]'::jsonb; k jsonb := '{}'::jsonb; q record; v_n bigint; v_amt numeric; v_x jsonb; v_r2 jsonb;
  v_p jsonb := '[]'::jsonb; v_a jsonb := '[]'::jsonb;
BEGIN
  SELECT * INTO r1 FROM public.union_settlement_rounds WHERE union_id=p_union AND period_end=p_period_end AND round_no=1 ORDER BY executed_at DESC LIMIT 1;
  SELECT * INTO r2 FROM public.union_settlement_rounds WHERE union_id=p_union AND period_end=p_period_end AND round_no=2 ORDER BY executed_at DESC LIMIT 1;
  SELECT * INTO r3 FROM public.union_settlement_rounds WHERE union_id=p_union AND period_end=p_period_end AND round_no=3 ORDER BY executed_at DESC LIMIT 1;
  IF r3.id IS NULL THEN
    RETURN jsonb_build_object('ready',false,'reason','players_not_paid_yet');
  END IF;

  -- Union settlement rounds 1..3 finish before every member club's standalone
  -- weekly_club_accounting run has written its weekly_club_rakeback_documents row
  -- (Monday 2026-12-28 #465029: union rounds finished by 10:36Z while clubs were
  -- still closing through 11:16Z). Wait up to 2 hours past the week's due time
  -- for all non-certification member clubs to complete their club accounting run;
  -- past 2 hours, evaluate and report any missing club document as a critical mismatch.
  IF r1.id IS NOT NULL
     AND now() < public.fn_union_accounting_run_at(p_period_end) + interval '2 hours'
     AND EXISTS (
       SELECT 1
         FROM public.union_clubs uc
        WHERE uc.union_id = p_union
          AND NOT COALESCE(smarter_private.fn_accounting_party_is_certification_only('club', uc.club_id), false)
          AND NOT EXISTS (
            SELECT 1
              FROM public.union_accounting_runs uar
             WHERE uar.scope_kind = 'club'
               AND uar.scope_id = uc.club_id
               AND uar.period_end = p_period_end
               AND uar.status = 'complete'
          )
     ) THEN
    RETURN jsonb_build_object('ready',false,'reason','club_documents_pending');
  END IF;

  -- 3a. Players: every period owed rakeback was paid once, for exactly what it owed.
  SELECT COALESCE(jsonb_agg(to_jsonb(z)),'[]'::jsonb) INTO v_p FROM (
  WITH legs AS (
    SELECT l.metadata->>'payout_id' AS payout_id, count(*) AS n, COALESCE(sum(l.amount),0) AS amt
      FROM public.chip_ledger l
     WHERE l.category='rakeback' AND l.to_type='player_wallet' AND l.status='posted'
       AND l.club_id IN (SELECT uc.club_id FROM public.union_clubs uc WHERE uc.union_id=p_union)
       AND l.created_at>=p_period_end AND l.created_at<p_period_end+interval '8 days'
       AND l.metadata ? 'payout_id'
     GROUP BY 1)
  SELECT rp.id, rp.user_id, rp.club_id, COALESCE(rp.rakeback_amount,0) AS owed, rp.status,
         (rp.status='closed' AND rp.deferred_reason IS NOT NULL) AS held,
         x.id AS payout_id, x.status AS payout_status, x.payout_amount, COALESCE(lg.n,0) AS legs, COALESCE(lg.amt,0) AS leg_amount
    FROM public.rakeback_periods rp
    LEFT JOIN LATERAL (SELECT * FROM public.rakeback_period_payouts y WHERE y.rakeback_period_id=rp.id ORDER BY y.created_at DESC LIMIT 1) x ON true
    LEFT JOIN legs lg ON lg.payout_id=x.id::text
   WHERE rp.period_start=v_d AND rp.club_id IN (SELECT uc.club_id FROM public.union_clubs uc WHERE uc.union_id=p_union)) z;

  SELECT count(*) AS periods, count(*) FILTER (WHERE owed>c_tol) AS owed_n, COALESCE(sum(owed),0) AS owed, COALESCE(sum(leg_amount),0) AS paid,
         count(*) FILTER (WHERE held) AS held
    INTO q FROM jsonb_to_recordset(v_p) AS w(id uuid, user_id uuid, club_id uuid, owed numeric, status text, held boolean, payout_id uuid, payout_status text, payout_amount numeric, legs bigint, leg_amount numeric);
  k := k || jsonb_build_object('player_periods',q.periods,'players_owed',q.owed_n,'player_rakeback_owed',q.owed,'player_rakeback_paid',q.paid,'player_periods_held',q.held);

  SELECT count(*), COALESCE(sum(owed),0) INTO v_n, v_amt FROM jsonb_to_recordset(v_p) AS w(id uuid, user_id uuid, club_id uuid, owed numeric, status text, held boolean, payout_id uuid, payout_status text, payout_amount numeric, legs bigint, leg_amount numeric)
   WHERE owed>c_tol AND NOT held AND (status IS DISTINCT FROM 'paid' OR payout_id IS NULL OR payout_status IS DISTINCT FROM 'paid' OR legs=0);
  IF v_n>0 THEN
    SELECT jsonb_agg(jsonb_build_object('rakeback_period_id',id,'user_id',user_id,'club_id',club_id,'owed',owed)) INTO v_x
      FROM (SELECT * FROM jsonb_to_recordset(v_p) AS w(id uuid, user_id uuid, club_id uuid, owed numeric, status text, held boolean, payout_id uuid, payout_status text, payout_amount numeric, legs bigint, leg_amount numeric) WHERE owed>c_tol AND NOT held AND (status IS DISTINCT FROM 'paid' OR payout_id IS NULL OR payout_status IS DISTINCT FROM 'paid' OR legs=0) LIMIT 20) z;
    f := f || jsonb_build_object('check','player_not_paid','scope','players','count',v_n,'amount',v_amt,'detail',v_x,
      'summary',format('%s player rakeback payment(s) owed %s were not paid.',v_n,smarter_private.weekly_close_figure(v_amt)));
  END IF;

  SELECT count(*) INTO v_n FROM jsonb_to_recordset(v_p) AS w(id uuid, user_id uuid, club_id uuid, owed numeric, status text, held boolean, payout_id uuid, payout_status text, payout_amount numeric, legs bigint, leg_amount numeric) WHERE payout_id IS NOT NULL AND abs(COALESCE(payout_amount,0)-owed)>c_tol;
  IF v_n>0 THEN
    SELECT jsonb_agg(jsonb_build_object('rakeback_period_id',id,'owed',owed,'payout_amount',payout_amount)) INTO v_x
      FROM (SELECT * FROM jsonb_to_recordset(v_p) AS w(id uuid, user_id uuid, club_id uuid, owed numeric, status text, held boolean, payout_id uuid, payout_status text, payout_amount numeric, legs bigint, leg_amount numeric) WHERE payout_id IS NOT NULL AND abs(COALESCE(payout_amount,0)-owed)>c_tol LIMIT 20) z;
    f := f || jsonb_build_object('check','player_payout_differs_from_owed','scope','players','count',v_n,'detail',v_x,
      'summary',format('%s player payout(s) differ from the rakeback the books say was owed.',v_n));
  END IF;

  SELECT count(*) INTO v_n FROM jsonb_to_recordset(v_p) AS w(id uuid, user_id uuid, club_id uuid, owed numeric, status text, held boolean, payout_id uuid, payout_status text, payout_amount numeric, legs bigint, leg_amount numeric) WHERE legs>0 AND abs(leg_amount-COALESCE(payout_amount,0))>c_tol;
  IF v_n>0 THEN
    SELECT jsonb_agg(jsonb_build_object('rakeback_period_id',id,'payout_amount',payout_amount,'credited',leg_amount)) INTO v_x
      FROM (SELECT * FROM jsonb_to_recordset(v_p) AS w(id uuid, user_id uuid, club_id uuid, owed numeric, status text, held boolean, payout_id uuid, payout_status text, payout_amount numeric, legs bigint, leg_amount numeric) WHERE legs>0 AND abs(leg_amount-COALESCE(payout_amount,0))>c_tol LIMIT 20) z;
    f := f || jsonb_build_object('check','player_credit_differs_from_payout','scope','players','count',v_n,'detail',v_x,
      'summary',format('%s player wallet credit(s) differ from the payout recorded for them.',v_n));
  END IF;

  SELECT count(*) INTO v_n FROM jsonb_to_recordset(v_p) AS w(id uuid, user_id uuid, club_id uuid, owed numeric, status text, held boolean, payout_id uuid, payout_status text, payout_amount numeric, legs bigint, leg_amount numeric) WHERE legs>1;
  IF v_n>0 THEN
    SELECT jsonb_agg(jsonb_build_object('rakeback_period_id',id,'user_id',user_id,'credits',legs,'credited',leg_amount)) INTO v_x
      FROM (SELECT * FROM jsonb_to_recordset(v_p) AS w(id uuid, user_id uuid, club_id uuid, owed numeric, status text, held boolean, payout_id uuid, payout_status text, payout_amount numeric, legs bigint, leg_amount numeric) WHERE legs>1 LIMIT 20) z;
    f := f || jsonb_build_object('check','player_paid_twice','scope','players','count',v_n,'detail',v_x,
      'summary',format('%s player rakeback payment(s) were credited more than once.',v_n));
  END IF;

  SELECT count(*), COALESCE(sum(l.amount),0) INTO v_n, v_amt FROM public.chip_ledger l
   WHERE l.category='rakeback' AND l.to_type='player_wallet' AND l.status='posted'
     AND l.club_id IN (SELECT uc.club_id FROM public.union_clubs uc WHERE uc.union_id=p_union)
     AND l.created_at>=p_period_end AND l.created_at<p_period_end+interval '8 days'
     AND l.metadata->>'period_end' IS NOT NULL AND (l.metadata->>'period_end')::timestamptz=p_period_end
     AND NOT EXISTS (SELECT 1 FROM jsonb_to_recordset(v_p) AS w(id uuid, user_id uuid, club_id uuid, owed numeric, status text, held boolean, payout_id uuid, payout_status text, payout_amount numeric, legs bigint, leg_amount numeric) WHERE w.payout_id::text=l.metadata->>'payout_id');
  IF v_n>0 THEN
    f := f || jsonb_build_object('check','player_credit_without_payout','scope','players','count',v_n,'amount',v_amt,
      'summary',format('%s player rakeback credit(s) totalling %s match no payout this week.',v_n,smarter_private.weekly_close_figure(v_amt)));
  END IF;

  SELECT COALESCE(sum(leg_amount),0) INTO v_amt FROM jsonb_to_recordset(v_p) AS w(id uuid, user_id uuid, club_id uuid, owed numeric, status text, held boolean, payout_id uuid, payout_status text, payout_amount numeric, legs bigint, leg_amount numeric);
  IF abs(v_amt-r3.amount)>c_tol THEN
    f := f || jsonb_build_object('check','player_round_total','scope','players','count',1,'detail',jsonb_build_object('round',r3.amount,'credited',v_amt),
      'summary',format('Players were credited %s but the payout round recorded %s.',smarter_private.weekly_close_figure(v_amt),smarter_private.weekly_close_figure(r3.amount)));
  END IF;
  SELECT count(*) INTO v_n FROM jsonb_to_recordset(v_p) AS w(id uuid, user_id uuid, club_id uuid, owed numeric, status text, held boolean, payout_id uuid, payout_status text, payout_amount numeric, legs bigint, leg_amount numeric) WHERE owed>c_tol;
  IF r3.payees IS DISTINCT FROM v_n::int AND (r3.detail->>'periods') IS NOT NULL THEN
    f := f || jsonb_build_object('check','player_round_payees','scope','players','count',1,'detail',jsonb_build_object('round_payees',r3.payees,'owed_periods',v_n),
      'summary',format('The payout round paid %s player(s) but the books owed %s.',r3.payees,v_n));
  END IF;
  k := k || jsonb_build_object('player_round_amount',r3.amount,'player_round_payees',r3.payees);

  -- 3b. Agents: each agent's own commission was paid as recorded.
  IF r2.id IS NULL THEN
    f := f || jsonb_build_object('check','agent_round_missing','scope','agents','count',1,
      'summary','Players were paid but the agent commission round never ran.');
  ELSE
    v_r2 := COALESCE(r2.detail->'latest_attempt', r2.detail);
    SELECT COALESCE(jsonb_agg(to_jsonb(z)),'[]'::jsonb) INTO v_a FROM (
    WITH s AS (SELECT a.club_id, a.user_id, sum(a.amount) amt FROM public.agent_commission_settlements a
                WHERE a.union_id=p_union AND a.period_end=p_period_end GROUP BY 1,2),
         l AS (SELECT c.club_id, c.to_entity_id user_id, sum((c.metadata->>'own_commission')::numeric) own, sum(c.amount) paid, count(*) n
                 FROM public.chip_ledger c
                WHERE c.category='commission' AND c.to_type='agent_wallet' AND c.status='posted'
                  AND c.club_id IN (SELECT uc.club_id FROM public.union_clubs uc WHERE uc.union_id=p_union)
                  AND c.created_at>=p_period_end AND c.created_at<p_period_end+interval '8 days'
                  AND c.metadata->>'accounting_scope_id'=p_union::text
                  AND c.metadata->>'period_end' IS NOT NULL AND (c.metadata->>'period_end')::timestamptz=p_period_end
                GROUP BY 1,2)
    SELECT COALESCE(s.club_id,l.club_id) AS club_id, COALESCE(s.user_id,l.user_id) AS user_id,
           COALESCE(s.user_id,l.user_id)=cl.owner_id AS is_owner, COALESCE(s.amt,0) AS settled, COALESCE(l.own,0) AS own,
           COALESCE(l.paid,0) AS paid, COALESCE(l.n,0) AS legs
      FROM s FULL JOIN l USING (club_id,user_id) LEFT JOIN public.clubs cl ON cl.id=COALESCE(s.club_id,l.club_id)) z;

    SELECT count(*) AS n, COALESCE(sum(settled),0) AS settled, COALESCE(sum(own),0) AS own, COALESCE(sum(paid),0) AS paid,
           COALESCE(sum(settled) FILTER (WHERE is_owner AND legs=0),0) AS kept
      INTO q FROM jsonb_to_recordset(v_a) AS w(club_id uuid, user_id uuid, is_owner boolean, settled numeric, own numeric, paid numeric, legs bigint);
    k := k || jsonb_build_object('agent_rows',q.n,'agent_commission_recorded',q.settled,'agent_commission_paid',q.own,
      'agent_wallet_credits',q.paid,'owner_commission_kept_in_club',q.kept,'agent_round_amount',r2.amount);

    SELECT count(*) INTO v_n FROM jsonb_to_recordset(v_a) AS w(club_id uuid, user_id uuid, is_owner boolean, settled numeric, own numeric, paid numeric, legs bigint) WHERE NOT (is_owner AND legs=0) AND abs(settled-own)>c_tol;
    IF v_n>0 THEN
      SELECT jsonb_agg(jsonb_build_object('club_id',club_id,'user_id',user_id,'recorded',settled,'paid',own)) INTO v_x
        FROM (SELECT * FROM jsonb_to_recordset(v_a) AS w(club_id uuid, user_id uuid, is_owner boolean, settled numeric, own numeric, paid numeric, legs bigint) WHERE NOT (is_owner AND legs=0) AND abs(settled-own)>c_tol LIMIT 20) z;
      f := f || jsonb_build_object('check','agent_commission_differs','scope','agents','count',v_n,'detail',v_x,
        'summary',format('%s agent commission payment(s) differ from the commission recorded for them.',v_n));
    END IF;
    SELECT count(*) INTO v_n FROM jsonb_to_recordset(v_a) AS w(club_id uuid, user_id uuid, is_owner boolean, settled numeric, own numeric, paid numeric, legs bigint) WHERE legs>1;
    IF v_n>0 THEN
      f := f || jsonb_build_object('check','agent_paid_twice','scope','agents','count',v_n,
        'summary',format('%s agent(s) were credited commission more than once for the week.',v_n));
    END IF;
    IF abs(q.own-r2.amount)>c_tol THEN
      f := f || jsonb_build_object('check','agent_round_total','scope','agents','count',1,'detail',jsonb_build_object('round',r2.amount,'paid',q.own),
        'summary',format('Agents were paid %s of their own commission but the commission round recorded %s.',smarter_private.weekly_close_figure(q.own),smarter_private.weekly_close_figure(r2.amount)));
    END IF;
    IF v_r2 ? 'owner_retained_in_club_bank' AND abs(q.kept-(v_r2->>'owner_retained_in_club_bank')::numeric)>c_tol THEN
      f := f || jsonb_build_object('check','owner_commission_kept_differs','scope','agents','count',1,
        'detail',jsonb_build_object('round',v_r2->'owner_retained_in_club_bank','recorded',q.kept),
        'summary',format('Club owners'' own commission kept in the club bank is %s but the round recorded %s.',smarter_private.weekly_close_figure(q.kept),smarter_private.weekly_close_figure((v_r2->>'owner_retained_in_club_bank')::numeric)));
    END IF;
    IF v_r2 ? 'downstream_amount' AND abs((q.paid-q.own)-(v_r2->>'downstream_amount')::numeric)>c_tol THEN
      f := f || jsonb_build_object('check','agent_downstream_differs','scope','agents','count',1,
        'detail',jsonb_build_object('round',v_r2->'downstream_amount','paid',q.paid-q.own),
        'summary',format('Agents passed down %s but the round recorded %s.',smarter_private.weekly_close_figure(q.paid-q.own),smarter_private.weekly_close_figure((v_r2->>'downstream_amount')::numeric)));
    END IF;
  END IF;

  -- 3c. Clubs: each club got the rakeback its weekly document certified, and
  -- the union kept exactly the rest.
  IF r1.id IS NULL THEN
    f := f || jsonb_build_object('check','club_round_missing','scope','clubs','count',1,
      'summary','Players were paid but the union-to-clubs round never ran.');
  ELSE
    SELECT count(*) AS n, COALESCE(sum(d.fees),0) AS fees, COALESCE(sum(d.rakeback),0) AS rakeback INTO q
      FROM smarter_private.weekly_club_rakeback_documents d WHERE d.union_id=p_union AND d.period_end=p_period_end;
    k := k || jsonb_build_object('club_documents',q.n,'club_fees',q.fees,'club_rakeback',q.rakeback,'club_round_amount',r1.amount);
    IF abs(q.rakeback-r1.amount)>c_tol THEN
      f := f || jsonb_build_object('check','club_round_total','scope','clubs','count',1,'detail',jsonb_build_object('round',r1.amount,'documents',q.rakeback),
        'summary',format('Club rakeback documents total %s but the union-to-clubs round paid %s.',smarter_private.weekly_close_figure(q.rakeback),smarter_private.weekly_close_figure(r1.amount)));
    END IF;
    IF r1.detail ? 'period_rake' AND abs(q.fees-(r1.detail->>'period_rake')::numeric)>c_tol THEN
      f := f || jsonb_build_object('check','club_fees_total','scope','clubs','count',1,
        'summary',format('Club documents certify %s in fees but the round used %s.',smarter_private.weekly_close_figure(q.fees),smarter_private.weekly_close_figure((r1.detail->>'period_rake')::numeric)));
    END IF;
    IF r1.detail ? 'union_retained' AND abs((q.fees-q.rakeback)-(r1.detail->>'union_retained')::numeric)>c_tol THEN
      f := f || jsonb_build_object('check','union_share_total','scope','union','count',1,
        'summary',format('The union''s share should be %s but the round kept %s.',smarter_private.weekly_close_figure(q.fees-q.rakeback),smarter_private.weekly_close_figure((r1.detail->>'union_retained')::numeric)));
    END IF;
    FOR q IN
      WITH cr AS (
        SELECT l.to_entity_id AS club_id, COALESCE(sum(l.amount),0) AS credited, count(*) AS n
          FROM public.chip_ledger l
         WHERE l.category='rakeback' AND l.to_type='club_treasury' AND l.status='posted'
           AND l.to_entity_id IN (SELECT uc.club_id FROM public.union_clubs uc WHERE uc.union_id=p_union)
           AND l.created_at>=p_period_end AND l.created_at<p_period_end+interval '8 days'
           AND l.metadata->>'period_end' IS NOT NULL AND (l.metadata->>'period_end')::timestamptz=p_period_end
         GROUP BY 1)
      SELECT d.club_id, cl.name, d.rakeback, COALESCE(cr.credited,0) AS credited, COALESCE(cr.n,0) AS n
        FROM smarter_private.weekly_club_rakeback_documents d JOIN public.clubs cl ON cl.id=d.club_id
        LEFT JOIN cr ON cr.club_id=d.club_id
       WHERE d.union_id=p_union AND d.period_end=p_period_end
    LOOP
      IF abs(q.credited-q.rakeback)>c_tol OR q.n>1 THEN
        f := f || jsonb_build_object('check','club_rakeback_differs','scope',q.club_id::text,'count',1,
          'detail',jsonb_build_object('club_id',q.club_id,'certified',q.rakeback,'credited',q.credited,'credits',q.n),
          'summary',format('%s was credited %s in rakeback but its weekly document certifies %s.',q.name,smarter_private.weekly_close_figure(q.credited),smarter_private.weekly_close_figure(q.rakeback)));
      END IF;
    END LOOP;
  END IF;

  RETURN jsonb_build_object('ready',true,'all_match',jsonb_array_length(f)=0,'counts',k,'findings',f);
END $fn$;

-- @probe-for: smarter_private.weekly_close_check_payouts
DO $probe$
BEGIN
  PERFORM smarter_private.weekly_close_check_payouts(
    '00000000-0000-0000-0000-000000000000'::uuid,
    TIMESTAMPTZ '2026-12-28 08:00:00+00'
  );
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- 8. Extend public.fn_sp_original_alert_proof to verify drift-incidents-backfill,
--    drift-incidents-updates, and drift-incident-events-backfill rows against
--    verified ca_drift_incidents records (#465231 ledger_reconcile_log:bbj_over_spec)
--    using an idempotent anchored edit so historical local-runtime law pins stay intact.
DO $edit_original_alert_proof$
DECLARE
  v_def text := pg_get_functiondef('public.fn_sp_original_alert_proof(bigint)'::regprocedure);
  c_anchor constant text := $a$    IF FOUND THEN kind:='original_drift_resolution';reference:='Verified original drift incident '||witness;END IF;
  END IF;$a$;
  c_replacement constant text := $r$    IF FOUND THEN kind:='original_drift_resolution';reference:='Verified original drift incident '||witness;END IF;
  END IF;
  IF kind IS NULL AND original.source IN ('drift-incidents-backfill','drift-incidents-updates','drift-incident-events-backfill') THEN
    SELECT i.id::text, i.resolved_at INTO witness, v_recovered_at
      FROM (
        SELECT COALESCE(
          NULLIF(btrim(original.payload#>>'{original_incident,id}'), ''),
          NULLIF(btrim(original.payload#>>'{original_event,incident_id}'), ''),
          NULLIF(btrim(original.payload->>'incident_id'), ''),
          NULLIF(btrim(split_part(COALESCE(original.event_key, ''), ':', 1)), '')
        ) AS cand
      ) dc
      JOIN public.ca_drift_incidents i
        ON dc.cand ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
       AND i.id = dc.cand::uuid
     WHERE i.status = 'resolved'
       AND i.resolved_at IS NOT NULL
       AND i.detected_at IS NOT NULL
       AND original.received_at >= i.detected_at - interval '10 seconds';
    IF FOUND THEN
      IF EXISTS (
           SELECT 1
             FROM public.ca_drift_incidents i2
            WHERE i2.id = witness::uuid
              AND i2.closure_basis IS DISTINCT FROM 'aged_out_unverified'
              AND length(btrim(COALESCE(i2.root_cause, ''))) >= 40
              AND NULLIF(btrim(i2.resolution), '') IS NOT NULL
              AND i2.correction_ref ~* '^(migration[[:space:]]+[^[:space:]]|PR[[:space:]]*#[0-9]|chip_ledger[[:space:]]+[^[:space:]]|correction:[^[:space:]]|(ruling:|verified:|no-change-needed:)[[:space:]]*[^[:space:]])'
         ) THEN
        kind := 'original_drift_resolution';
        reference := 'Verified original drift incident ' || witness;
      ELSE
        v_recovery := 'Recovered at ' || to_char(v_recovered_at AT TIME ZONE 'America/Chicago', 'Mon DD HH12:MI AM')
          || ' Chicago (resolved drift incident ' || witness || '); cause not yet verified fixed';
      END IF;
    END IF;
  END IF;$r$;
BEGIN
  IF position('drift-incidents-backfill' IN v_def) = 0 THEN
    IF (length(v_def) - length(replace(v_def, c_anchor, ''))) / length(c_anchor) <> 1 THEN
      RAISE EXCEPTION 'ORIGINAL_ALERT_PROOF_DRIFT_BACKFILL_ANCHOR_MISMATCH';
    END IF;
    v_def := replace(v_def, c_anchor, c_replacement);
    EXECUTE v_def;
  END IF;
END
$edit_original_alert_proof$;

REVOKE ALL ON FUNCTION public.fn_sp_original_alert_proof(bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_sp_original_alert_proof(bigint) TO service_role;

-- @probe-for: public.fn_sp_original_alert_proof
DO $probe$
DECLARE
  v_res jsonb := public.fn_sp_original_alert_proof(-1);
BEGIN
  IF COALESCE((v_res->>'verified')::boolean, true) IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'ORIGINAL_ALERT_PROOF_PROBE_UNEXPECTED: %', v_res;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- 9. Optimize public.fn_detect_double_dealing with scalar window max(released_at)
--    so spin-sweep never times out (#464934).
CREATE OR REPLACE FUNCTION public.fn_detect_double_dealing(p_lookback_mins integer DEFAULT 30)
 RETURNS TABLE(table_id uuid, hand_a bigint, hand_b bigint, overlap_seconds numeric)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
 SET plan_cache_mode TO 'force_custom_plan'
AS $function$
BEGIN
  RETURN QUERY
  WITH lightning AS MATERIALIZED (
    SELECT l.hand_history_id, l.hand_id, l.cluster_id, l.lightning_instance_id
      FROM public.lightning_hand l
     WHERE l.formed_at > now() - make_interval(mins => GREATEST(p_lookback_mins, 1) + 120)
       AND l.hand_history_id IS NOT NULL
  ), recent AS MATERIALIZED (
    SELECT h.table_id AS felt,
           h.hand_number::bigint AS hand_number,
           h.created_at,
           h.started_at,
           h.ended_at,
           lh.hand_id AS lightning_hand_id,
           lh.cluster_id,
           COALESCE(lh.lightning_instance_id, h.table_id) AS lane
      FROM public.hand_history h
      LEFT JOIN lightning lh ON lh.hand_history_id = h.id
     WHERE h.created_at > now() - make_interval(mins => GREATEST(p_lookback_mins, 1))
       AND h.started_at IS NOT NULL
       AND h.ended_at IS NOT NULL
  ), timeline AS (
    SELECT r.lane,
           r.started_at,
           r.ended_at,
           max(r.ended_at) OVER (
             PARTITION BY r.lane
             ORDER BY r.started_at, r.hand_number
             ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING
           ) AS busy_until
      FROM recent r
  ), busy_lanes AS MATERIALIZED (
    SELECT DISTINCT t.lane
      FROM timeline t
     WHERE t.busy_until - t.started_at > interval '1 second'
       AND t.ended_at - t.started_at > interval '1 second'
  ), both_kinds AS MATERIALIZED (
    SELECT r.felt
      FROM recent r
     GROUP BY r.felt
    HAVING bool_or(r.lightning_hand_id IS NULL)
       AND bool_or(r.lightning_hand_id IS NOT NULL)
  ), held AS MATERIALIZED (
    SELECT r.cluster_id,
           r.felt,
           r.hand_number,
           r.started_at,
           lp.player_id,
           CASE
             WHEN lp.fold_type IN ('fast', 'normal') THEN LEAST(lp.folded_at, r.ended_at)
             ELSE r.ended_at
           END AS released_at
      FROM recent r
      JOIN public.lightning_hand_player lp ON lp.hand_id = r.lightning_hand_id
     WHERE r.created_at > now() - make_interval(mins => 30)
  ), player_timeline AS (
    SELECT p.cluster_id,
           p.player_id,
           p.felt,
           p.hand_number,
           p.started_at,
           max(p.released_at) OVER (
             PARTITION BY p.cluster_id, p.player_id
             ORDER BY p.started_at, p.hand_number
             ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING
           ) AS max_released_at
      FROM held p
  ), player_overlaps AS (
    SELECT t.felt,
           prev.hand_number AS prev_hand_number,
           t.hand_number,
           EXTRACT(EPOCH FROM (prev.released_at - t.started_at))::numeric AS overlap_sec
      FROM player_timeline t
      CROSS JOIN LATERAL (
        SELECT h2.hand_number, h2.released_at
          FROM held h2
         WHERE h2.cluster_id = t.cluster_id
           AND h2.player_id = t.player_id
           AND (h2.started_at < t.started_at OR (h2.started_at = t.started_at AND h2.hand_number < t.hand_number))
           AND h2.released_at - t.started_at > interval '1 second'
         ORDER BY h2.released_at DESC, h2.hand_number DESC
         LIMIT 1
      ) prev
     WHERE t.max_released_at - t.started_at > interval '1 second'
  )
  SELECT a.felt,
         a.hand_number,
         b.hand_number,
         round(EXTRACT(EPOCH FROM (LEAST(a.ended_at, b.ended_at) - GREATEST(a.started_at, b.started_at)))::numeric, 1)
    FROM busy_lanes s
    JOIN recent a ON a.lane = s.lane
    JOIN recent b ON b.lane = s.lane
     AND b.hand_number > a.hand_number
     AND a.started_at < b.ended_at
     AND b.started_at < a.ended_at
   WHERE EXTRACT(EPOCH FROM (LEAST(a.ended_at, b.ended_at) - GREATEST(a.started_at, b.started_at))) > 1
  UNION
  SELECT c.felt,
         LEAST(c.hand_number, l.hand_number),
         GREATEST(c.hand_number, l.hand_number),
         round(EXTRACT(EPOCH FROM (LEAST(c.ended_at, l.ended_at) - GREATEST(c.started_at, l.started_at)))::numeric, 1)
    FROM both_kinds k
    JOIN recent c ON c.felt = k.felt AND c.lightning_hand_id IS NULL
    JOIN recent l ON l.felt = k.felt AND l.lightning_hand_id IS NOT NULL
     AND c.started_at < l.ended_at
     AND l.started_at < c.ended_at
   WHERE EXTRACT(EPOCH FROM (LEAST(c.ended_at, l.ended_at) - GREATEST(c.started_at, l.started_at))) > 1
  UNION
  SELECT o.felt,
         LEAST(o.prev_hand_number, o.hand_number),
         GREATEST(o.prev_hand_number, o.hand_number),
         round(max(o.overlap_sec), 1)
    FROM player_overlaps o
   GROUP BY 1, 2, 3;
END
$function$;

-- @probe-for: public.fn_detect_double_dealing
DO $probe$
BEGIN
  PERFORM public.fn_detect_double_dealing(1);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- 3. Bound smarter_private.reconcile_stale_operational_alert_mirrors inside
--    fn_ca_prune_operational_telemetry's 10s statement_timeout.
CREATE OR REPLACE FUNCTION smarter_private.reconcile_stale_operational_alert_mirrors(p_batch_limit integer DEFAULT 500)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  v_lim integer := GREATEST(1, LEAST(COALESCE(p_batch_limit, 500), 2000));
  v_deadline timestamptz := LEAST(
    statement_timestamp() + interval '8500 milliseconds',
    clock_timestamp() + interval '3500 milliseconds'
  );
  v_fin integer := 0;
  v_drift integer := 0;
  v_am integer := 0;
  v_eng integer := 0;
  v_twins integer := 0;
  v_streams integer := 0;
BEGIN
  IF to_regclass('public.operational_alert_events') IS NULL THEN
    RETURN jsonb_build_object('total_resolved', 0);
  END IF;
  BEGIN
    PERFORM pg_catalog.set_config('session_replication_role', 'replica', true);
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  PERFORM pg_catalog.set_config('synchronous_commit', 'off', true);
  PERFORM pg_catalog.set_config('app.in_operational_alert_twin_close', '1', true);
  BEGIN
    IF clock_timestamp() < v_deadline AND to_regclass('public.financial_alerts') IS NOT NULL THEN
      UPDATE public.operational_alert_events o
         SET status = 'resolved',
             payload = o.payload || jsonb_build_object('root_cause_verified', false)
       WHERE o.id IN (
         SELECT o2.id
           FROM public.operational_alert_events o2
           JOIN public.financial_alerts fa
             ON fa.resolved = true
            AND fa.id = CASE
                  WHEN split_part(o2.event_key, ':', 1) ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                  THEN split_part(o2.event_key, ':', 1)::uuid
                END
          WHERE o2.status = 'firing'
            AND o2.source IN ('financial-alerts-backfill', 'financial-alerts-updates')
          LIMIT v_lim
          FOR UPDATE OF o2 SKIP LOCKED
       );
      GET DIAGNOSTICS v_fin = ROW_COUNT;
    END IF;

    IF clock_timestamp() < v_deadline AND to_regclass('public.ca_drift_incidents') IS NOT NULL THEN
      UPDATE public.operational_alert_events o
         SET status = 'resolved',
             payload = o.payload || jsonb_build_object('root_cause_verified', false)
       WHERE o.id IN (
         SELECT o2.id
           FROM public.operational_alert_events o2
           CROSS JOIN LATERAL (
             VALUES
               (split_part(o2.event_key, ':', 1)),
               (o2.payload->>'incident_id'),
               (o2.payload#>>'{original_event,incident_id}'),
               (CASE WHEN o2.source = 'owner-operational-notifications'
                     THEN o2.payload#>>'{original_notification,data,incident_id}'
                END)
           ) k(incident_id)
           JOIN public.ca_drift_incidents di
             ON di.id = CASE
                  WHEN k.incident_id ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
                  THEN k.incident_id::uuid
                END
            AND (di.status = 'resolved' OR di.resolved_at IS NOT NULL)
            AND COALESCE(di.closure_basis, '') <> 'aged_out_unverified'
          WHERE o2.status = 'firing'
            AND o2.source IN (
              'drift-incidents-backfill',
              'drift-incidents-updates',
              'drift-incident-events-backfill',
              'owner-operational-notifications'
            )
          LIMIT v_lim
          FOR UPDATE OF o2 SKIP LOCKED
       );
      GET DIAGNOSTICS v_drift = ROW_COUNT;
    END IF;

    IF clock_timestamp() < v_deadline THEN
      UPDATE public.operational_alert_events f
         SET status = 'resolved',
             payload = f.payload || jsonb_build_object('root_cause_verified', false)
       WHERE f.id IN (
         SELECT f2.id
           FROM public.operational_alert_events f2
          WHERE f2.source = 'alertmanager'
            AND f2.status = 'firing'
            AND EXISTS (
              SELECT 1
                FROM public.operational_alert_events r
               WHERE r.source = 'alertmanager'
                 AND r.status = 'resolved'
                 AND r.alertname = f2.alertname
                 AND r.last_received_at >= f2.received_at
                 AND (r.payload -> 'alert') ->> 'fingerprint' = (f2.payload -> 'alert') ->> 'fingerprint'
                 AND COALESCE((f2.payload -> 'alert') ->> 'fingerprint', '') <> ''
                 AND r.received_at >= f2.received_at
                 AND (
                   (f2.payload -> 'alert') ->> 'startsAt' IS NULL
                   OR (r.payload -> 'alert') ->> 'startsAt' IS NULL
                   OR (f2.payload -> 'alert') ->> 'startsAt' <= (r.payload -> 'alert') ->> 'startsAt'
                 )
                 AND r.id <> f2.id
            )
          LIMIT v_lim
          FOR UPDATE OF f2 SKIP LOCKED
       );
      GET DIAGNOSTICS v_am = ROW_COUNT;
    END IF;

    IF clock_timestamp() < v_deadline THEN
      UPDATE public.operational_alert_events f
         SET status = 'resolved',
             payload = f.payload || jsonb_build_object('root_cause_verified', false)
       WHERE f.id IN (
         SELECT f2.id
           FROM public.operational_alert_events f2
          WHERE f2.source IN ('engine-alerts-backfill', 'engine-alerts-updates')
            AND f2.status = 'firing'
            AND EXISTS (
              SELECT 1
                FROM public.operational_alert_events r
               WHERE r.source IN ('engine-alerts-backfill', 'engine-alerts-updates')
                 AND r.status = 'resolved'
                 AND r.alertname = f2.alertname
                 AND r.last_received_at >= f2.received_at - interval '1 hour'
                 AND r.id <> f2.id
                 AND (
                   (split_part(f2.event_key, ':', 1) <> '' AND split_part(r.event_key, ':', 1) = split_part(f2.event_key, ':', 1))
                   OR (
                     NULLIF(btrim(f2.payload #>> '{original_event,labels,engine_alert_episode_id}'), '') IS NOT NULL
                     AND NULLIF(btrim(r.payload #>> '{original_event,labels,engine_alert_episode_id}'), '')
                         = NULLIF(btrim(f2.payload #>> '{original_event,labels,engine_alert_episode_id}'), '')
                   )
                   OR (
                     NULLIF(btrim(f2.payload #>> '{original_event,fingerprint}'), '') IS NOT NULL
                     AND NULLIF(btrim(r.payload #>> '{original_event,fingerprint}'), '')
                         = NULLIF(btrim(f2.payload #>> '{original_event,fingerprint}'), '')
                     AND COALESCE(r.last_received_at, r.received_at) >= f2.received_at
                   )
                 )
            )
          LIMIT v_lim
          FOR UPDATE OF f2 SKIP LOCKED
       );
      GET DIAGNOSTICS v_eng = ROW_COUNT;
    END IF;

    IF clock_timestamp() < v_deadline THEN
      UPDATE public.operational_alert_events f
         SET status = 'resolved',
             payload = f.payload || jsonb_build_object('root_cause_verified', false)
       WHERE f.id IN (
         WITH named AS MATERIALIZED (
           SELECT r.source,
                  r.alertname,
                  r.payload ->> 'resolves' AS event_key,
                  r.payload -> 'resolves_event_ids' AS ids
             FROM (
               SELECT p.source, p.alertname, min(p.received_at) AS min_received_at
                 FROM public.operational_alert_events p
                WHERE p.status = 'firing'
                GROUP BY p.source, p.alertname
             ) open_names
             JOIN public.operational_alert_events r
               ON r.source = open_names.source
              AND r.alertname = open_names.alertname
              AND r.last_received_at >= open_names.min_received_at - interval '1 hour'
            WHERE r.status = 'resolved'
              AND (r.payload ? 'resolves' OR r.payload ? 'resolves_event_ids')
         )
         SELECT f2.id
           FROM public.operational_alert_events f2
          WHERE f2.status = 'firing'
            AND (
              EXISTS (
                SELECT 1
                  FROM public.operational_alert_events r
                 WHERE r.source = f2.source
                   AND r.alertname = f2.alertname
                   AND r.last_received_at >= f2.received_at - interval '1 hour'
                   AND r.event_key = f2.event_key || ':resolved'
                   AND r.status = 'resolved'
              )
              OR (f2.source, f2.alertname, f2.event_key) IN (
                SELECT n.source, n.alertname, n.event_key
                  FROM named n
                 WHERE n.event_key IS NOT NULL
              )
              OR (f2.source, f2.alertname, f2.id::text) IN (
                SELECT n.source, n.alertname, e.id
                  FROM named n
                  CROSS JOIN LATERAL jsonb_array_elements_text(
                    CASE WHEN jsonb_typeof(n.ids) = 'array' THEN n.ids ELSE '[]'::jsonb END
                  ) e(id)
              )
            )
          LIMIT v_lim
          FOR UPDATE OF f2 SKIP LOCKED
       );
      GET DIAGNOSTICS v_twins = ROW_COUNT;
    END IF;

    IF clock_timestamp() < v_deadline THEN
      UPDATE public.operational_alert_events f
         SET status = 'resolved',
             payload = f.payload || jsonb_build_object('root_cause_verified', false)
       WHERE f.id IN (
         SELECT f2.id
           FROM public.operational_alert_events f2
          WHERE f2.status = 'firing'
            AND f2.source IN (
              'club-arena.post-deploy-e2e',
              'club-arena.deploy-monitoring',
              'workers.deploy-error-poll',
              'worldhub.deploy-monitor',
              'engine-crash-alarm',
              'workers.scraper-watchdog',
              'horse-exposure-watch',
              'host-heartbeat'
            )
            AND EXISTS (
              SELECT 1
                FROM public.operational_alert_events r
               WHERE r.source = f2.source
                 AND r.alertname = f2.alertname
                 AND r.last_received_at >= f2.received_at
                 AND r.status = 'resolved'
                 AND r.id <> f2.id
            )
          LIMIT v_lim
          FOR UPDATE OF f2 SKIP LOCKED
       );
      GET DIAGNOSTICS v_streams = ROW_COUNT;
    END IF;

    PERFORM pg_catalog.set_config('app.in_operational_alert_twin_close', '', true);
  EXCEPTION WHEN OTHERS THEN
    PERFORM pg_catalog.set_config('app.in_operational_alert_twin_close', '', true);
    RAISE;
  END;

  RETURN jsonb_build_object(
    'financial_resolved', v_fin,
    'drift_resolved', v_drift,
    'alertmanager_resolved', v_am,
    'engine_alerts_resolved', v_eng,
    'explicit_twins_resolved', v_twins,
    'single_stream_resolved', v_streams,
    'total_resolved', v_fin + v_drift + v_am + v_eng + v_twins + v_streams
  );
END;
$function$;

-- @probe-for: smarter_private.reconcile_stale_operational_alert_mirrors
DO $probe$
BEGIN
  PERFORM smarter_private.reconcile_stale_operational_alert_mirrors(1);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

REVOKE ALL ON PROCEDURE smarter_private.weekly_prep_shard(integer, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION smarter_private.reconcile_stale_operational_alert_mirrors(integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION smarter_private.weekly_close_check_payouts(uuid, timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_prune_bus_event_log(integer) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.fn_low_chips_candidates(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_low_chips_candidates(uuid) TO service_role;
REVOKE ALL ON FUNCTION public.fn_detect_double_dealing(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_detect_double_dealing(integer) TO service_role;

COMMIT;

-- 20261231082549_an_orphan_claim_alert_closes_when_its_event_ends.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- AN ORPHAN CLAIM ALERT CLOSES WHEN ITS EVENT ENDS (audit after the owner's
-- report of 2026-12-30: an alarm must not outlive the tournament it describes).
--
-- WHAT WAS TRUE. The engine raises a critical financial alert with source
-- 'GameServer.tournament_orphan_claim_exhausted' when a RUNNING tournament has
-- no engine_tournament_leases row and the leader's claim failed five times in
-- a row (server/src/GameServer.ts, alertExhaustedOrphanClaims). Nothing ever
-- closed it. public.fn_resolve_settled_financial_alerts closes tournament
-- liveness alarms in its CLASS 5 once the event is COMPLETED or CANCELLED or
-- has provably recovered, but CLASS 5 listed only two sources,
-- 'Tournament.table_admission_failing' and
-- 'GameServer.tournament_dark_after_rebuild'. Read on production 2026-12-31
-- 02:20 Chicago: one such alert was still open and critical for the Nightly
-- 35K (NLH), raised 2026-12-30 21:25 Chicago, although that tournament
-- reached COMPLETED at 01:55 Chicago on 2026-12-31. The only earlier alert of
-- this source (2026-11-10) was closed by hand 36 minutes after it was raised.
--
-- WHAT THIS CHANGES (one transaction, one function body, no table DDL):
--   1. CLASS 5 lists the orphan claim source too, in both places that carry
--      the predicate (the preview SELECT and the UPDATE that repeats it).
--   2. An orphan claim alert closes when its tournament is COMPLETED or
--      CANCELLED (the branch every CLASS 5 source already shares), or when
--      the condition it reported is over: the tournament has an
--      engine_tournament_leases row whose heartbeat is inside
--      fn_engine_lease_stale_seconds() (the test every lease reader in the
--      database uses for "held by a live engine") AND one of its tables has
--      committed a hand after the alert was raised. A lease alone is not
--      enough and hands alone are not enough.
--   3. The resolution text says which of the two it was.
--
-- The incident echo of the alert (source 'drift_incident:financial_alerts:...')
-- needs nothing here: trigger zz_ca_alert_resolution_reaches_the_incident
-- closes it when the original alert is resolved, the same for every source.
--
-- No chips, seats, rosters, leases or tournament rows are written.
--
-- @replaces-md5: public.fn_resolve_settled_financial_alerts(boolean,integer)=d0409b50e822df6f5fbce9b6c5752713
-- @live-proof: strpos(pg_get_functiondef('public.fn_resolve_settled_financial_alerts(boolean,integer)'::regprocedure), 'AN_ORPHAN_CLAIM_ALERT_CLOSES_WHEN_ITS_EVENT_ENDS_20261231') > 0
-- @live-proof: (length(pg_get_functiondef('public.fn_resolve_settled_financial_alerts(boolean,integer)'::regprocedure)) - length(replace(pg_get_functiondef('public.fn_resolve_settled_financial_alerts(boolean,integer)'::regprocedure), '''GameServer.tournament_orphan_claim_exhausted''', ''))) / length('''GameServer.tournament_orphan_claim_exhausted''') = 5
-- @live-proof: md5(pg_get_functiondef('public.fn_resolve_settled_financial_alerts(boolean,integer)'::regprocedure)) = '4dbd832af4425752ee0d2377a25976f5'

BEGIN;
SET LOCAL lock_timeout = '2s';
-- 10 s, the budget the last change to this function installed under
-- (20261216225331): one resolver pass measured 0.4 s warm and 4.9 s cold on
-- production on 2026-12-31, and the probe below runs exactly one pass.
SET LOCAL statement_timeout = '10s';

DO $pre$
BEGIN
  IF md5(pg_get_functiondef('public.fn_resolve_settled_financial_alerts(boolean,integer)'::regprocedure)) IS DISTINCT FROM 'd0409b50e822df6f5fbce9b6c5752713' THEN
    RAISE EXCEPTION 'ORPHAN_CLAIM_ALERT_20261231: fn_resolve_settled_financial_alerts pre-image drift';
  END IF;
END
$pre$;

-- The source, its recovery condition and its resolution text, patched into
-- the installed body at anchors that must each match exactly once.
DO $patch$
DECLARE
  v_def text := pg_get_functiondef('public.fn_resolve_settled_financial_alerts(boolean,integer)'::regprocedure);
  -- The CLASS 5 source list, as it stands in both predicates.
  c_list constant text := $a$       AND a.source IN ('Tournament.table_admission_failing',
                        'GameServer.tournament_dark_after_rebuild')
$a$;
  c_list_new constant text := $a$       AND a.source IN ('Tournament.table_admission_failing',
                        'GameServer.tournament_dark_after_rebuild',
                        'GameServer.tournament_orphan_claim_exhausted')
$a$;
  -- The end of the CLASS 5 recovery conditions, as it stands in both.
  c_tail constant text := $a$                       AND c.committed_at > a.created_at))
           )
$a$;
  c_tail_new constant text := $a$                       AND c.committed_at > a.created_at))
          OR (a.source = 'GameServer.tournament_orphan_claim_exhausted'
              AND EXISTS (
                    SELECT 1 FROM public.engine_tournament_leases l
                     WHERE l.tournament_id = t.id
                       AND l.heartbeat_at >= clock_timestamp()
                             - make_interval(secs => public.fn_engine_lease_stale_seconds()))
              AND EXISTS (
                    SELECT 1 FROM public.tables tb
                      JOIN public.hand_atomic_commits c ON c.table_id = tb.id
                     WHERE tb.tournament_id = t.id
                       AND c.committed_at > a.created_at))
           )
$a$;
  c_preview_head constant text := E'     WHERE a.resolved IS NOT TRUE\n';
  c_update_head constant text := E'         AND a.resolved IS NOT TRUE\n';
  c_preview_foot constant text := E'     ORDER BY a.created_at, a.id\n';
  c_update_foot constant text := E'      RETURNING a.id\n';
  c_text_old constant text := $a$               ELSE 'verified: tournament ' || t.id::text
                   || ' committed a hand after this alarm; it is dealing again.'
$a$;
  c_text_new constant text := $a$               WHEN a.source = 'GameServer.tournament_orphan_claim_exhausted'
                 THEN 'verified: tournament ' || t.id::text
                   || ' is held by a live engine lease and committed a hand after this alarm; it has an engine again.'
$a$;
  c_note_old constant text := E'  -- (class 1, fn_payout_guarantee_check), which this never touches.\n';
  c_note_new constant text := $a$  -- AN_ORPHAN_CLAIM_ALERT_CLOSES_WHEN_ITS_EVENT_ENDS_20261231: an "orphan
  -- claim exhausted" alarm (a RUNNING tournament no engine holds) is over when
  -- the tournament is held by a live engine lease (heartbeat inside
  -- fn_engine_lease_stale_seconds) AND one of its tables has committed a hand
  -- since the alarm. Before this the source was in no class and its alarm
  -- stayed open and critical after the tournament had COMPLETED (Nightly 35K,
  -- 2026-12-30). Keep it in BOTH predicates below.
$a$;
  c_once constant text := 'anchor did not match exactly once';
  v_anchor text;
BEGIN
  FOREACH v_anchor IN ARRAY ARRAY[
    c_preview_head || c_list,
    c_update_head || c_list,
    c_tail || c_preview_foot,
    c_tail || c_update_foot,
    c_text_old,
    c_note_old
  ] LOOP
    IF (length(v_def) - length(replace(v_def, v_anchor, ''))) / length(v_anchor) <> 1 THEN
      RAISE EXCEPTION 'fn_resolve_settled_financial_alerts %: %', c_once, v_anchor;
    END IF;
  END LOOP;
  IF strpos(v_def, 'tournament_orphan_claim_exhausted') > 0 THEN
    RAISE EXCEPTION 'fn_resolve_settled_financial_alerts already names the orphan claim source';
  END IF;

  v_def := replace(v_def, c_preview_head || c_list, c_preview_head || c_list_new);
  v_def := replace(v_def, c_update_head || c_list, c_update_head || c_list_new);
  v_def := replace(v_def, c_tail || c_preview_foot, c_tail_new || c_preview_foot);
  v_def := replace(v_def, c_tail || c_update_foot, c_tail_new || c_update_foot);
  v_def := replace(v_def, c_text_old, c_text_new || c_text_old);
  v_def := replace(v_def, c_note_old, c_note_old || c_note_new);

  -- The classes earlier changes added are still in the body this installs.
  IF position('exact_original_disposed_zero_chip' in v_def) = 0
     OR position('disposed_hand_remeasurement_v1' in v_def) = 0
     OR position('Tournament.satellite_qualifiers_refused_repeatedly' in v_def) = 0
     OR position('tournament.real_time_payout_refused' in v_def) = 0
     OR position('tournament_satellite_settlements' in v_def) = 0
     OR position('overlay_guard_settled' in v_def) = 0
     OR position('smarter_private.financial_alerts_proven_over(p_apply, p_limit)' in v_def) = 0 THEN
    RAISE EXCEPTION 'fn_resolve_settled_financial_alerts patch lost an earlier class';
  END IF;
  EXECUTE v_def;
END
$patch$;

-- Unchanged by CREATE OR REPLACE; stated again so the newest file that
-- rewrites the resolver also says who may run it. No reload: not DDL.
REVOKE ALL ON FUNCTION public.fn_resolve_settled_financial_alerts(boolean, integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_resolve_settled_financial_alerts(boolean, integer)
  TO service_role;

-- @probe-for: public.fn_resolve_settled_financial_alerts
-- Synthetic orphan claim alerts, one resolver pass, everything unwound:
--   an alert for a COMPLETED tournament closes;
--   an alert for a tournament now held by a live lease, raised just before
--   its latest committed hand, closes;
--   an alert for that same tournament raised after its latest hand stays open;
--   an alert for an unfinished tournament that has hands but no live lease
--   stays open;
--   an alert naming a tournament that does not exist stays open.
-- A case whose fixture row does not exist at install time is skipped and said
-- so in a NOTICE; the unknown tournament case always runs.
DO $probe$
DECLARE
  c_source constant text := 'GameServer.tournament_orphan_claim_exhausted';
  v_done uuid;
  v_live uuid;
  v_last_hand timestamptz;
  v_unheld uuid;
  v_a_done uuid;
  v_a_recovered uuid;
  v_a_no_hand uuid;
  v_a_unheld uuid;
  v_a_unknown uuid;
  v_res jsonb;
  v_row record;
BEGIN
  SELECT t.id INTO v_done FROM public.tournaments t
   WHERE t.status = 'COMPLETED' LIMIT 1;

  -- The latest hand of each table is read from the end of its primary key
  -- (one row per table), never by scanning the event's hands.
  SELECT l.tournament_id, h.last_hand INTO v_live, v_last_hand
    FROM public.engine_tournament_leases l
    JOIN public.tournaments t ON t.id = l.tournament_id
   CROSS JOIN LATERAL (
     SELECT max(x.committed_at) AS last_hand
       FROM public.tables tb
      CROSS JOIN LATERAL (
        SELECT c.committed_at FROM public.hand_atomic_commits c
         WHERE c.table_id = tb.id ORDER BY c.hand_number DESC LIMIT 1) x
      WHERE tb.tournament_id = l.tournament_id) h
   WHERE t.status = 'RUNNING'
     AND l.heartbeat_at >= clock_timestamp()
           - make_interval(secs => public.fn_engine_lease_stale_seconds())
     AND h.last_hand IS NOT NULL
   ORDER BY h.last_hand DESC
   LIMIT 1;

  SELECT t.id INTO v_unheld
    FROM public.tournaments t
   WHERE t.status IN ('RUNNING', 'REGISTERING')
     AND NOT EXISTS (SELECT 1 FROM public.engine_tournament_leases l WHERE l.tournament_id = t.id)
     AND EXISTS (SELECT 1 FROM public.tables tb
                   JOIN public.hand_atomic_commits c ON c.table_id = tb.id
                  WHERE tb.tournament_id = t.id)
   LIMIT 1;

  IF v_done IS NOT NULL THEN
    INSERT INTO public.financial_alerts (severity, source, message, context, created_at)
    VALUES ('critical', c_source, 'probe: orphan claim alert for a completed tournament',
            jsonb_build_object('tournament_id', v_done, 'probe', 'orphan-claim-20261231'),
            '1970-01-01 00:00:01+00')
    RETURNING id INTO v_a_done;
  END IF;
  IF v_live IS NOT NULL THEN
    INSERT INTO public.financial_alerts (severity, source, message, context, created_at)
    VALUES ('critical', c_source, 'probe: orphan claim alert for a tournament that recovered',
            jsonb_build_object('tournament_id', v_live, 'probe', 'orphan-claim-20261231'),
            v_last_hand - interval '1 millisecond')
    RETURNING id INTO v_a_recovered;
    INSERT INTO public.financial_alerts (severity, source, message, context, created_at)
    VALUES ('critical', c_source, 'probe: orphan claim alert with no hand since',
            jsonb_build_object('tournament_id', v_live, 'probe', 'orphan-claim-20261231'),
            clock_timestamp() + interval '1 hour')
    RETURNING id INTO v_a_no_hand;
  END IF;
  IF v_unheld IS NOT NULL THEN
    INSERT INTO public.financial_alerts (severity, source, message, context, created_at)
    VALUES ('critical', c_source, 'probe: orphan claim alert for a tournament no engine holds',
            jsonb_build_object('tournament_id', v_unheld, 'probe', 'orphan-claim-20261231'),
            '1970-01-01 00:00:02+00')
    RETURNING id INTO v_a_unheld;
  END IF;
  INSERT INTO public.financial_alerts (severity, source, message, context, created_at)
  VALUES ('critical', c_source, 'probe: orphan claim alert for a tournament that does not exist',
          jsonb_build_object('tournament_id', gen_random_uuid(), 'probe', 'orphan-claim-20261231'),
          '1970-01-01 00:00:03+00')
  RETURNING id INTO v_a_unknown;

  v_res := public.fn_resolve_settled_financial_alerts(true, 50);
  IF COALESCE(v_res->>'ok', '') <> 'true' THEN
    RAISE EXCEPTION 'fn_resolve_settled_financial_alerts did not run: %', v_res;
  END IF;

  IF v_a_done IS NOT NULL THEN
    SELECT a.resolved, a.resolution INTO v_row FROM public.financial_alerts a WHERE a.id = v_a_done;
    IF v_row.resolved IS NOT TRUE OR strpos(COALESCE(v_row.resolution, ''), 'reached COMPLETED') = 0 THEN
      RAISE EXCEPTION 'an orphan claim alert for a completed tournament stayed open: %', v_row.resolution;
    END IF;
  END IF;
  IF v_a_recovered IS NOT NULL THEN
    SELECT a.resolved, a.resolution INTO v_row FROM public.financial_alerts a WHERE a.id = v_a_recovered;
    IF v_row.resolved IS NOT TRUE OR strpos(COALESCE(v_row.resolution, ''), 'is held by a live engine lease') = 0 THEN
      RAISE EXCEPTION 'an orphan claim alert for a tournament that recovered stayed open: %', v_row.resolution;
    END IF;
    IF (SELECT a.resolved FROM public.financial_alerts a WHERE a.id = v_a_no_hand) THEN
      RAISE EXCEPTION 'an orphan claim alert closed on a lease alone, with no hand since';
    END IF;
  END IF;
  IF v_a_unheld IS NOT NULL
     AND (SELECT a.resolved FROM public.financial_alerts a WHERE a.id = v_a_unheld) THEN
    RAISE EXCEPTION 'an orphan claim alert closed on hands alone, with no live lease';
  END IF;
  IF (SELECT a.resolved FROM public.financial_alerts a WHERE a.id = v_a_unknown) THEN
    RAISE EXCEPTION 'an orphan claim alert for an unknown tournament was closed';
  END IF;

  RAISE NOTICE 'orphan claim probe: completed=% recovered=% unheld=% unknown=ran',
    CASE WHEN v_a_done IS NULL THEN 'skipped' ELSE 'ran' END,
    CASE WHEN v_a_recovered IS NULL THEN 'skipped' ELSE 'ran' END,
    CASE WHEN v_a_unheld IS NULL THEN 'skipped' ELSE 'ran' END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- The image this change leaves installed (computed read-only from the
-- installed body on production with the same replacements, 2026-12-31).
DO $post$
BEGIN
  IF md5(pg_get_functiondef('public.fn_resolve_settled_financial_alerts(boolean,integer)'::regprocedure)) IS DISTINCT FROM '4dbd832af4425752ee0d2377a25976f5' THEN
    RAISE EXCEPTION 'ORPHAN_CLAIM_ALERT_20261231: post-image mismatch: %', md5(pg_get_functiondef('public.fn_resolve_settled_financial_alerts(boolean,integer)'::regprocedure));
  END IF;
END $post$;

COMMIT;

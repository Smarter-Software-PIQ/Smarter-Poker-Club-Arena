-- 20270102152636_a_table_waiting_for_a_second_player_is_not_a_late_hand.sql
--
-- A cash table with one player has no hand to deal. Waiting for the next player is not a late hand.
--
-- WHY. On January 1 and 2 every cash delay over 5 seconds in the late-hand record was this: a heads-up
-- table, one player left, the next one sat down 30 to 55 seconds later (hands 64130586, 64158846, 64168201,
-- 64169302, 64171148). Each raised the record's longest delay, up to 52,139 ms, and hid the real ones, which
-- were under 4.2 seconds. The engine knew: its own next-hand line said "excluded": "waiting_for_players".
-- The ruler never read what the engine writes on the next hand, cadence.top_phase, the step the table spent
-- most of the gap in. Those four steps run only while fewer players are ready than the table needs.
--
-- WHAT. For cash tables only:
--   * fn_ca_hand_gap_unintended_delay leaves the pair out, as it leaves out a break;
--   * reliability_runbook_hand_gap_classification names it waiting_for_players and counts it intended;
--   * fn_ca_felt_latency marks it idle, as it marks a gap of a minute.
-- A tournament table that is short is the balancer's to fill, so it is still graded. A table that is held
-- short with enough players in their seats shows in the stall watch, which does not read this.
--
-- Proof: scripts/ci/test-hand-gap-watch.py, on PostgreSQL 16, on production's own text.
--
-- @replaces-md5: public.fn_ca_hand_gap_unintended_delay(timestamp with time zone,integer)=41ffc8ff5e4bdb5882f42776bde9f676
-- @replaces-md5: smarter_private.reliability_runbook_hand_gap_classification(uuid,boolean,jsonb,timestamp with time zone)=2aff011a40b8f8ff2f999e5fb7fd0ad5
-- @replaces-md5: public.fn_ca_felt_latency(timestamp with time zone,timestamp with time zone)=6d67ba91c8406c13daed8c7012924c7b
-- @live-proof: (md5(pg_get_functiondef('public.fn_ca_hand_gap_unintended_delay(timestamp with time zone,integer)'::regprocedure)) = 'f990592d385731f6ad0050b148bd1456' AND md5(pg_get_functiondef('smarter_private.reliability_runbook_hand_gap_classification(uuid,boolean,jsonb,timestamp with time zone)'::regprocedure)) = '12f3b7b0ced6d4aa5f18c76f3b4ff9e6' AND md5(pg_get_functiondef('public.fn_ca_felt_latency(timestamp with time zone,timestamp with time zone)'::regprocedure)) = '3d372acb9bd839e93aeb6c5c36951f4d')

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $edit$
DECLARE
  r record;
  v_def text;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.fn_ca_hand_gap_unintended_delay(timestamp with time zone,integer)',
     '41ffc8ff5e4bdb5882f42776bde9f676', 'f990592d385731f6ad0050b148bd1456',
     $a$     AND NOT EXISTS (SELECT 1 FROM lightning_hand lh WHERE lh.hand_history_id IN (nx.id, p.id))
$a$,
     $b$     AND NOT EXISTS (SELECT 1 FROM lightning_hand lh WHERE lh.hand_history_id IN (nx.id, p.id))
     AND (p.tournament_id IS NOT NULL OR coalesce(nx.next_cadence->>'top_phase', '') NOT IN
          ('idle_not_enough_players', 'idle_seat_moves', 'idle_cluster_closed', 'start_wait_for_players'))
$b$),
    ('smarter_private.reliability_runbook_hand_gap_classification(uuid,boolean,jsonb,timestamp with time zone)',
     '2aff011a40b8f8ff2f999e5fb7fd0ad5', NULL,
     $a$            WHEN sh.tournament_id IS NULL AND sh.someone_busted THEN 'rebuy'
$a$,
     $b$            WHEN sh.tournament_id IS NULL AND sh.next_cadence->>'top_phase' IN
                 ('idle_not_enough_players', 'idle_seat_moves', 'idle_cluster_closed', 'start_wait_for_players') THEN 'waiting_for_players'
            WHEN sh.tournament_id IS NULL AND sh.someone_busted THEN 'rebuy'
$b$),
    ('smarter_private.reliability_runbook_hand_gap_classification(uuid,boolean,jsonb,timestamp with time zone)',
     NULL, '12f3b7b0ced6d4aa5f18c76f3b4ff9e6',
     $a$'maintenance_break', 'rebuy'))$a$,
     $b$'maintenance_break', 'rebuy', 'waiting_for_players'))$b$),
    ('public.fn_ca_felt_latency(timestamp with time zone,timestamp with time zone)',
     '6d67ba91c8406c13daed8c7012924c7b', '3d372acb9bd839e93aeb6c5c36951f4d',
     $a$               WHEN s.next_start - s.ended_at >= interval '60 seconds' THEN 'idle'
$a$,
     $b$               WHEN s.next_start - s.ended_at >= interval '60 seconds' THEN 'idle'
               WHEN s.tournament_id IS NULL AND s.next_cadence->>'top_phase' IN
                    ('idle_not_enough_players', 'idle_seat_moves', 'idle_cluster_closed', 'start_wait_for_players') THEN 'idle'
$b$)
  ) AS e(sig, pre, post, c_old, c_new)
  LOOP
    v_def := pg_get_functiondef(r.sig::regprocedure);
    IF r.pre IS NOT NULL AND md5(v_def) IS DISTINCT FROM r.pre THEN
      RAISE EXCEPTION 'short-table-wait-20270102: pre-image drift on %: %', r.sig, md5(v_def);
    END IF;
    IF (length(v_def) - length(replace(v_def, r.c_old, ''))) / length(r.c_old) <> 1 THEN
      RAISE EXCEPTION 'short-table-wait-20270102: the anchor is not there exactly once in %', r.sig;
    END IF;
    EXECUTE replace(v_def, r.c_old, r.c_new);
    IF r.post IS NOT NULL AND md5(pg_get_functiondef(r.sig::regprocedure)) IS DISTINCT FROM r.post THEN
      RAISE EXCEPTION 'short-table-wait-20270102: post-image mismatch on %: %', r.sig, md5(pg_get_functiondef(r.sig::regprocedure));
    END IF;
  END LOOP;
END $edit$;

-- @probe-for: public.fn_ca_hand_gap_unintended_delay
-- @probe-for: smarter_private.reliability_runbook_hand_gap_classification
-- @probe-for: public.fn_ca_felt_latency
DO $probe$
BEGIN
  PERFORM count(*) FROM public.fn_ca_hand_gap_unintended_delay(now(), 1);
  PERFORM smarter_private.reliability_runbook_hand_gap_classification(NULL, true, '{"max_alerts_per_attempt": 1}'::jsonb, now());
  PERFORM count(*) FROM public.fn_ca_felt_latency(now() - interval '1 minute', now());
END $probe$;

COMMIT;

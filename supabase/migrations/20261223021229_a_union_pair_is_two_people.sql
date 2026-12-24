-- @live-proof: (SELECT md5(pg_get_functiondef('public.fn_union_integrity_sweep(uuid,integer)'::regprocedure)) = '9ae71ac1daaae002764253ae1c25aef7')
-- 20261223021229_a_union_pair_is_two_people.sql
--
-- A UNION PAIR IS TWO PEOPLE (2026-12-22).
--
-- Owner ruling 2026-12-22: "there can never be collusion if its against a horse".
-- 20261222195500 applied it to every detector but this one: the hourly union check
-- left out only pairs of two Horses, so it named Thediamond and the Horse acejessup
-- (alert 376845, open since 2026-11-11). That file left the check alone because a
-- change must run the whole check before COMMIT, which was not shown to fit.
--
-- WHAT WAS SLOW. The pair search asks for the seats of 8,077 people, who hold 1,678
-- of the 3.4 million rows in table_seats. The planner expects each to hold the
-- average, 2,600, so it read the whole table (84,000 pages) every hour.
--
-- WHAT CHANGES, in fn_union_integrity_sweep only:
--   1. A pair is counted only when neither player is a Horse.
--   2. The search looks up each person's own seats. Measured on production in rolled
--      back runs, 2026-12-23: the whole check 5.3 s before and 2.1 s after with warm
--      storage, and 31.7 s before on a cold run.
--   3. An open warning whose every named pair includes a Horse can close on the
--      check's own re-measurement. One that names two people still waits for a person.
-- The 8 table threshold, the winning-agent and chip-transfer signals, the order and
-- the limit are unchanged. No row is written by this file and no chips move.
--
-- UNDO: a new migration that restores the previous text of the three blocks.
-- Native proof: scripts/ci/test-a-union-pair-is-two-people-postgres.py.

BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '10s';

DO $edit$
DECLARE
  v_sig constant regprocedure := 'public.fn_union_integrity_sweep(uuid,integer)'::regprocedure;
  v_def text := pg_get_functiondef(v_sig);
  v_before text;
  o1 constant text := $o1$  -- Co-seating, excluding horse-vs-horse (simulated players always co-seat).
  /* EVERY PAIR THIS COUNTS HAS A PLAYER WHO IS NOT A HORSE (2026-10-22), so
     the pairs are found from those players' seats, read through
     idx_table_seats_user, and their tablemates through idx_table_seats_table.
     It read every seat joined in the window (87,000 a day, all but a few
     dozen of them horses' seats, with no index on joined_at) and joined each
     one to its table: 41 s cold inside union-integrity-sweep. A seat whose
     player has no profile row cannot exist (fk_table_seats_user_id_profiles)
     and a seat with no player cannot pair. Same pairs, same counts, same
     order and limit. */
$o1$;
  n1 constant text := $n1$  /* A PAIR IS TWO PEOPLE (20261223021229). Owner ruling 2026-12-22: "there can
     never be collusion if its against a horse", so neither player is a Horse.
     The people's own seats are read first, each through idx_table_seats_user,
     and their tablemates through idx_table_seats_table. Every OFFSET 0 keeps
     that order: the planner takes the average player's seat count (2,600,
     nearly all Horses') for a person's (8) and read all of table_seats every
     hour. */
$n1$;
  o2 constant text := $o2$              FROM profiles hp
              CROSS JOIN LATERAL (
                SELECT ts.user_id, ts.table_id
                  FROM table_seats ts
                 WHERE ts.user_id = hp.id AND ts.joined_at >= v_from) h
              JOIN tables t ON t.id = h.table_id AND t.union_id = p_union_id
              JOIN table_seats o ON o.table_id = h.table_id AND o.user_id <> h.user_id
                                AND o.joined_at >= v_from
             WHERE NOT COALESCE(hp.is_horse, false)) pr
$o2$;
  n2 constant text := $n2$              FROM (SELECT p.id FROM profiles p
                     WHERE NOT COALESCE(p.is_horse, false) OFFSET 0) hp
              CROSS JOIN LATERAL (
                SELECT ts.user_id, ts.table_id
                  FROM table_seats ts
                 WHERE ts.user_id = hp.id AND ts.joined_at >= v_from OFFSET 0) h
              CROSS JOIN LATERAL (
                SELECT 1 FROM tables t
                 WHERE t.id = h.table_id AND t.union_id = p_union_id OFFSET 0) t
              CROSS JOIN LATERAL (
                SELECT ts.user_id
                  FROM table_seats ts
                 WHERE ts.table_id = h.table_id AND ts.user_id <> h.user_id
                   AND ts.joined_at >= v_from
                   AND NOT EXISTS (SELECT 1 FROM profiles op
                                    WHERE op.id = ts.user_id AND COALESCE(op.is_horse, false))
                OFFSET 0) o) pr
$n2$;
  o3 constant text := $o3$     AND jsonb_array_length(COALESCE(a.context->'co_seating', '[]'::jsonb)) = 0
$o3$;
  n3 constant text := $n3$     AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(COALESCE(a.context->'co_seating', '[]'::jsonb)) s
                      WHERE NOT EXISTS (SELECT 1 FROM profiles sp
                                         WHERE sp.id IN ((s->>'player_a')::uuid, (s->>'player_b')::uuid)
                                           AND COALESCE(sp.is_horse, false)))
$n3$;
BEGIN
  IF md5(v_def) IS DISTINCT FROM 'f764df872c6812b8186bf2329e670f76' THEN
    RAISE EXCEPTION 'union_pair_predecessor_changed:%', md5(v_def);
  END IF;
  SELECT concat_ws('|', p.proowner::regrole, p.prosecdef, p.provolatile,
                   array_to_string(p.proconfig, ','), array_to_string(p.proacl, ','))
    INTO v_before FROM pg_proc p WHERE p.oid = v_sig;
  EXECUTE replace(replace(replace(v_def, o1, n1), o2, n2), o3, n3);
  IF (SELECT concat_ws('|', p.proowner::regrole, p.prosecdef, p.provolatile,
                       array_to_string(p.proconfig, ','), array_to_string(p.proacl, ','))
        FROM pg_proc p WHERE p.oid = v_sig) IS DISTINCT FROM v_before THEN
    RAISE EXCEPTION 'union_pair_security_changed';
  END IF;
  IF md5(pg_get_functiondef(v_sig)) IS DISTINCT FROM '9ae71ac1daaae002764253ae1c25aef7' THEN
    RAISE EXCEPTION 'union_pair_postimage_refused:%', md5(pg_get_functiondef(v_sig));
  END IF;
END $edit$;

-- @probe-for: public.fn_union_integrity_sweep
DO $probe$
DECLARE t0 timestamptz := clock_timestamp(); u record;
BEGIN
  FOR u IN SELECT id FROM public.unions LOOP
    PERFORM public.fn_union_integrity_sweep(u.id, 24);
  END LOOP;
  IF clock_timestamp() - t0 > interval '9 seconds' THEN
    RAISE EXCEPTION 'the union sweep is not as fast as measured: %', clock_timestamp() - t0;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;

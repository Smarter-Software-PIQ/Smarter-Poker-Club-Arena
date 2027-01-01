-- 20261230235044_the_weekly_payout_books_the_union_first.sql
--
-- THE WEEKLY PAYOUT BOOKS THE UNION FIRST, IN A RUN OF ITS OWN.
--
-- smarter_private.weekly_payout_next_round() books every owed book in one run
-- and pays one unit a tick: round 1 of every book, then round 2 of every book,
-- then round 3. So the union's agents and players wait for two ticks of every
-- standalone club, everyone's Rakeback Received notice waits for all three,
-- and one club that is not prepared holds the whole booking until 45 minutes
-- past the payout time.
--
-- Most Mondays had no standalone club. On 2026-12-28 there were nine, all
-- certification clubs with 0.16 to 0.25 of fees: the union's players were paid
-- at 4:29 AM Chicago instead of 4:10. On 2026-12-30 the plan for January 4
-- already held 23 clubs, 22 of them certification clubs, and seven to fifteen
-- are created a day.
--
-- NOW: until 45 minutes past the payout time, a plan that owes a union books
-- only the union. It is released after its own three rounds, and the next tick
-- books the clubs, in a second run of the same week. Two runs in one week are
-- not new: the week of 2026-11-09 was paid that way. From those 45 minutes on,
-- whatever is ready is booked together, exactly as before. No amount, round,
-- proof, lock or receipt changes. The payout report is sent once for each run.
--
-- Horses are players: nothing here reads is_horse.
--
-- @replaces-md5: smarter_private.weekly_payout_next_round()=28641b9af424d7d35e306c6adae1a64a
-- @live-proof: md5(pg_get_functiondef('smarter_private.weekly_payout_next_round()'::regprocedure)) = '2417757715091d3ce72d9bfe364999cf'

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';

DO $union_first$
DECLARE
  c_sig constant regprocedure := 'smarter_private.weekly_payout_next_round()'::regprocedure;
  c_anchor constant text := $a$  IF EXISTS(SELECT 1 FROM public.weekly_accounting_payout_pauses p WHERE p.period_end=e AND p.phase IN('draining','ready','paying')) THEN RETURN jsonb_build_object('stage','engine_boundary_open'); END IF;
$a$;
  c_added constant text := $a$  -- THE UNION IS BOOKED FIRST, ON ITS OWN (20261231): a run pays round 1 of every book, then
  -- round 2, then round 3, one a tick, so each standalone club in it put three ticks in front
  -- of the union's players, and one unready club held them all until 45 minutes past the payout
  -- time. The clubs are booked by the next run, as soon as this one is released. From those 45
  -- minutes on, whatever is ready is booked together, exactly as before.
  IF n<due+interval '45 minutes' AND plan @> '[{"kind":"union"}]'::jsonb THEN
   SELECT jsonb_agg(s ORDER BY o) INTO STRICT plan FROM jsonb_array_elements(plan) WITH ORDINALITY a(s,o) WHERE s->>'kind'='union';
  END IF;
$a$;
  v_def text := pg_get_functiondef(c_sig);
  v_meta jsonb;
BEGIN
  IF md5(v_def) <> '28641b9af424d7d35e306c6adae1a64a' THEN
    RAISE EXCEPTION 'UNION_FIRST_PREIMAGE: %', md5(v_def) USING ERRCODE = '55000';
  END IF;
  IF EXISTS (SELECT 1 FROM public.weekly_accounting_payout_pauses p WHERE p.phase <> 'released') THEN
    RAISE EXCEPTION 'UNION_FIRST_PAYOUT_RUNNING' USING ERRCODE = '55000';
  END IF;
  IF (length(v_def) - length(replace(v_def, c_anchor, ''))) / length(c_anchor) <> 1 THEN
    RAISE EXCEPTION 'UNION_FIRST_ANCHOR' USING ERRCODE = '55000';
  END IF;
  SELECT jsonb_build_object('o', proowner, 'a', proacl, 's', prosecdef, 'c', proconfig, 'v', provolatile)
    INTO v_meta FROM pg_catalog.pg_proc WHERE oid = c_sig;
  EXECUTE replace(v_def, c_anchor, c_anchor || c_added);
  IF md5(pg_get_functiondef(c_sig)) <> '2417757715091d3ce72d9bfe364999cf' OR v_meta IS DISTINCT FROM (
      SELECT jsonb_build_object('o', proowner, 'a', proacl, 's', prosecdef, 'c', proconfig, 'v', provolatile)
        FROM pg_catalog.pg_proc WHERE oid = c_sig) THEN
    RAISE EXCEPTION 'UNION_FIRST_POSTIMAGE: %', md5(pg_get_functiondef(c_sig)) USING ERRCODE = '55000';
  END IF;
END
$union_first$;

-- @probe-for: smarter_private.weekly_payout_next_round
-- Outside the twenty-four hours after a payout time the runner answers NULL and writes nothing. Inside them this refuses.
DO $probe$
DECLARE v_due timestamptz := public.fn_union_accounting_run_at(public.fn_union_week_start(clock_timestamp()));
BEGIN
  IF clock_timestamp() >= v_due - interval '10 minutes' AND clock_timestamp() < v_due + interval '24 hours' THEN
    RAISE EXCEPTION 'UNION_FIRST_ON_PAYOUT_DAY: install it on another day' USING ERRCODE = '55000';
  END IF;
  IF smarter_private.weekly_payout_next_round() IS NOT NULL THEN
    RAISE EXCEPTION 'UNION_FIRST_PROBE: the runner acted outside its payout day' USING ERRCODE = '55000';
  END IF;
END
$probe$;

COMMIT;

-- @live-proof: EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public' AND p.proname = 'fn_commander_record_tournament_payouts' AND p.prosecdef AND has_function_privilege('service_role', p.oid, 'EXECUTE') AND NOT has_function_privilege('authenticated', p.oid, 'EXECUTE') AND NOT has_function_privilege('anon', p.oid, 'EXECUTE'))
--
-- 20261210071238_commander_tournament_payouts_recheck_the_total_under_a_lock.sql
--
-- Version reserved by scripts/new-migration.mjs.
--
-- COMMANDER TOURNAMENT PAYOUTS RE-CHECK THE TOTAL UNDER A LOCK (2026-12-10).
-- Continuation of the 2026-12-08 security review, Commander lane CMD-C.
-- commander_tournaments (191 rows) and commander_tournament_entries (402 rows)
-- read from production's catalog on 2026-12-10 (columns, constraints,
-- triggers; no user rows).
--
-- WHAT WAS WRONG:
--   pages/api/tournaments/[id]/payout.js (refuseIfOverPrizePool) reads every
--   entry's recorded payout, adds the amounts this request would record,
--   compares the total with the prize pool, and then writes. Read, compare,
--   write, in separate requests to the database: two payout saves for the same
--   tournament at the same moment both read the total before either wrote,
--   both pass, and together they record more than the pool. The cage then pays
--   what is recorded.
--
-- WHAT THIS CHANGES:
--   fn_commander_record_tournament_payouts(tournament, rows, ceiling) takes a
--   per-tournament advisory lock for the transaction, re-reads the recorded
--   total inside it, and writes the rows only when the new total does not go
--   over the ceiling (or does not rise at all, so a correction downwards
--   always goes through, as in the route). All rows are written or none.
--   The CEILING stays the route's: it is the tournament's own payout table
--   (percentages or fixed places, satellite seats, denomination rounding, the
--   bounty slice, the guarantee, a manager's Actual Prize Pool) and lives in
--   one place, payoutCeilingFor in payout.js. Restating those rules in SQL
--   would give the room two prize-pool definitions that drift. The function
--   closes the race that was open: the total it compares is the one committed
--   when it holds the lock, not the one the route read earlier.
--   An advisory lock, not a row lock on commander_tournaments: every entry
--   write fires update_tournament_stats, which locks the tournament row AFTER
--   the entry row. Locking the tournament first would take the two in the
--   opposite order to every other writer and could deadlock with a chip count
--   or a bust. The advisory lock serialises payout saves and nothing else.
--   SECURITY DEFINER, executable by service_role only: the route calls it with
--   the service role after its staff, role and venue checks.
--
-- CALLERS TRACED (Commander wip/security-cmd-integration-2026-12-10): writers
-- of commander_tournament_entries.payout_amount are payout.js (single and
-- bulk, staff-typed amounts: the two this function is for), eliminate.js (the
-- amount the payout table assigns to the finishing place), entries/.../pay.js
-- (pays out what is recorded, never raises it) and restore.js (clears it).
-- Nothing changes for any of them until payout.js calls the function.
--
-- WHY NOT THE WINDOW: one new function. Neither Commander table is held by
-- play, and no table is altered.
-- Nothing here writes a row that outlives its probe. periodic-work: none added.

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '10s';

CREATE OR REPLACE FUNCTION public.fn_commander_record_tournament_payouts(
  p_tournament_id uuid,
  p_rows jsonb,
  p_ceiling numeric
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  c_epsilon constant numeric := 0.01;
  v_bad jsonb;
  v_before numeric;
  v_after numeric;
  v_entries jsonb;
  v_written integer;
  v_wanted integer;
BEGIN
  IF NOT public.fn_caller_is_engine() THEN
    RAISE EXCEPTION 'fn_commander_record_tournament_payouts is called by the server only' USING ERRCODE = '42501';
  END IF;
  IF p_tournament_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'tournament_required');
  END IF;
  IF p_rows IS NULL OR jsonb_typeof(p_rows) <> 'array' OR jsonb_array_length(p_rows) = 0 THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'rows_required');
  END IF;
  IF jsonb_array_length(p_rows) > 5000 THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'too_many_rows');
  END IF;

  -- Every row names one entry and a non-negative amount; status, when given,
  -- is one of the two a payout sets.
  SELECT r INTO v_bad
    FROM jsonb_array_elements(p_rows) r
   WHERE jsonb_typeof(r) <> 'object'
      OR COALESCE(r->>'entry_id', '') !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
      OR CASE WHEN jsonb_typeof(r->'payout_amount') = 'number' THEN (r->>'payout_amount')::numeric < 0 ELSE true END
      OR (r ? 'payout_position' AND jsonb_typeof(r->'payout_position') NOT IN ('number', 'null'))
      OR (r ? 'finish_position' AND jsonb_typeof(r->'finish_position') NOT IN ('number', 'null'))
      OR (r ? 'status' AND COALESCE(r->>'status', '') NOT IN ('winner', 'cashed'))
   LIMIT 1;
  IF v_bad IS NOT NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'invalid_row', 'row', v_bad);
  END IF;
  IF (SELECT count(DISTINCT lower(r->>'entry_id')) FROM jsonb_array_elements(p_rows) r) <> jsonb_array_length(p_rows) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'an_entry_is_named_twice');
  END IF;

  -- One payout save per tournament at a time. Held to the end of the
  -- transaction, so the total read below is still the total when the rows are
  -- written.
  PERFORM pg_advisory_xact_lock(hashtextextended('commander-tournament-payouts:' || p_tournament_id::text, 0));

  IF NOT EXISTS (SELECT 1 FROM public.commander_tournaments t WHERE t.id = p_tournament_id) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'tournament_not_found');
  END IF;

  SELECT r INTO v_bad
    FROM jsonb_array_elements(p_rows) r
   WHERE NOT EXISTS (SELECT 1 FROM public.commander_tournament_entries e
                      WHERE e.id = (r->>'entry_id')::uuid AND e.tournament_id = p_tournament_id)
   LIMIT 1;
  IF v_bad IS NOT NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'entry_not_in_tournament', 'entry_id', v_bad->>'entry_id');
  END IF;

  -- The recorded total before and after, counted as the route counts it: a
  -- cancelled entry's old amount does not count, and an amount written onto a
  -- cancelled entry does (it brings the entry back as a finisher).
  SELECT COALESCE(sum(GREATEST(COALESCE(e.payout_amount, 0), 0)) FILTER (WHERE e.status IS DISTINCT FROM 'cancelled'), 0),
         COALESCE(sum(CASE WHEN c.entry_id IS NOT NULL THEN c.amount
                           WHEN e.status IS DISTINCT FROM 'cancelled' THEN GREATEST(COALESCE(e.payout_amount, 0), 0)
                           ELSE 0 END), 0)
    INTO v_before, v_after
    FROM public.commander_tournament_entries e
    LEFT JOIN (SELECT (r->>'entry_id')::uuid AS entry_id, (r->>'payout_amount')::numeric AS amount
                 FROM jsonb_array_elements(p_rows) r) c ON c.entry_id = e.id
   WHERE e.tournament_id = p_tournament_id;

  IF v_after > v_before + c_epsilon THEN
    IF p_ceiling IS NULL THEN
      RETURN jsonb_build_object('ok', false, 'reason', 'ceiling_required',
                                'recorded_before', v_before, 'recorded_total', v_after);
    END IF;
    IF v_after > p_ceiling + c_epsilon THEN
      RETURN jsonb_build_object('ok', false, 'reason', 'payouts_exceed_prize_pool',
                                'recorded_before', v_before, 'recorded_total', v_after, 'ceiling', p_ceiling);
    END IF;
  END IF;

  WITH wanted AS (
    SELECT (r->>'entry_id')::uuid AS entry_id, r
      FROM jsonb_array_elements(p_rows) r
  ), written AS (
    UPDATE public.commander_tournament_entries e
       SET payout_amount   = (w.r->>'payout_amount')::numeric,
           payout_position = CASE WHEN w.r ? 'payout_position' THEN round((w.r->>'payout_position')::numeric)::integer ELSE e.payout_position END,
           finish_position = CASE WHEN w.r ? 'finish_position' THEN round((w.r->>'finish_position')::numeric)::integer ELSE e.finish_position END,
           status          = CASE WHEN w.r ? 'status' THEN w.r->>'status' ELSE e.status END
      FROM wanted w
     WHERE e.id = w.entry_id AND e.tournament_id = p_tournament_id
    RETURNING e.*
  )
  SELECT count(*), COALESCE(jsonb_agg(to_jsonb(written)), '[]'::jsonb) INTO v_written, v_entries FROM written;

  v_wanted := jsonb_array_length(p_rows);
  IF v_written <> v_wanted THEN
    RAISE EXCEPTION 'fn_commander_record_tournament_payouts: % of % rows were written; nothing is recorded', v_written, v_wanted;
  END IF;

  RETURN jsonb_build_object('ok', true, 'recorded_before', v_before, 'recorded_total', v_after,
                            'ceiling', p_ceiling, 'entries', v_entries);
END;
$function$;

COMMENT ON FUNCTION public.fn_commander_record_tournament_payouts(uuid, jsonb, numeric) IS
  'Records tournament payouts ([{entry_id, payout_amount, payout_position?, finish_position?, status?}]) under a per-tournament advisory lock: re-reads the recorded total inside the transaction and writes all rows only when the new total does not rise above the ceiling the caller computed from the payout table. Returns {ok, recorded_total, entries} or {ok:false, reason}. Server only.';

REVOKE ALL ON FUNCTION public.fn_commander_record_tournament_payouts(uuid, jsonb, numeric) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_commander_record_tournament_payouts(uuid, jsonb, numeric) TO service_role;

-- Probes (scripts/ci/templates/function-probe.sql): each body runs once before
-- COMMIT inside a subtransaction that is always undone, with arguments that
-- reach the changed code; anything but the expected answer rolls the whole
-- migration back.

-- @probe-for: public.fn_commander_record_tournament_payouts
DO $probe$
DECLARE v jsonb;
BEGIN
  -- A well-formed save for a tournament that does not exist: validation, the
  -- advisory lock and the existence check run; nothing is written.
  v := public.fn_commander_record_tournament_payouts(gen_random_uuid(),
         jsonb_build_array(jsonb_build_object('entry_id', gen_random_uuid(), 'payout_amount', 1)), 1);
  IF v->>'reason' IS DISTINCT FROM 'tournament_not_found' THEN
    RAISE EXCEPTION 'fn_commander_record_tournament_payouts probe answered %', v;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;

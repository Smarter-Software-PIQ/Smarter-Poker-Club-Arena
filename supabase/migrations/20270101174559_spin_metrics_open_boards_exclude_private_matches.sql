-- 20270101174559_spin_metrics_open_boards_exclude_private_matches.sql
--
-- PRIVATE FRIEND-INVITE SPINS ARE NOT PUBLIC OPEN BOARDS IN fn_spin_metrics (2027-01-01).
--
-- Root cause (SpinFleetProducingNothing recurring 8x in 7d):
-- Migration 20261231060810 excluded active private_seat_first_matches from
-- fn_spin_fill_waits(), while sibling engine-telemetry RPC
-- public.fn_spin_metrics(integer) still counted active private_seat_first_matches
-- in its `boards` CTE (`open_boards`). Because fn_private_game_entry_refusal
-- forbids every Horse and uninvited player from joining a private match, an
-- idle private Spin waiting for its creator's friends caused `open_boards > 0`
-- during quiet public windows and tripped `SpinFleetProducingNothing` (and
-- fn_ca_cutover_readiness_watch).
--
-- Fix: exclude open private_seat_first_matches (`m.status <> 'closed'`) from
-- the `boards` CTE in `public.fn_spin_metrics(integer)`. Separate PR from
-- non-engine migrations because `fn_spin_metrics` is on the engine DB surface.
--
-- @replaces-md5: public.fn_spin_metrics(integer)=c3eec000c70e31cfcc3c38b8bac998fe
-- @live-proof: md5(pg_get_functiondef('public.fn_spin_metrics(integer)'::regprocedure)) = 'e67dcb4393120e0f0084c840f8247a6c' AND NOT has_function_privilege('anon', 'public.fn_spin_metrics(integer)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_spin_metrics(integer)', 'EXECUTE')

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '10s';

DO $patch$
DECLARE
  v_fn constant regprocedure := 'public.fn_spin_metrics(integer)'::regprocedure;
  v_def text := pg_get_functiondef(v_fn);
  v_anchor constant text := $a$    where t.variant = 'spin' and t.status = 'REGISTERING'
      -- A board an owner floor park refuses to start is held, not open
      -- (2026-10-15, migration 20261015222118).
      and not public.fn_ca_operator_floor_park_holds(t.club_id, t.union_id)
  ),
  up as ($a$;
  v_new constant text := $a$    where t.variant = 'spin' and t.status = 'REGISTERING'
      -- A board an owner floor park refuses to start is held, not open
      -- (2026-10-15, migration 20261015222118).
      and not public.fn_ca_operator_floor_park_holds(t.club_id, t.union_id)
      -- A private Spin waits for its creator's invited friends, never Horses
      -- (2027-01-01, sibling of 20261231060810).
      and not exists (
        select 1 from public.private_seat_first_matches m
         where m.tournament_id = t.id and m.status <> 'closed'
      )
  ),
  up as ($a$;
BEGIN
  IF md5(v_def) IS DISTINCT FROM 'c3eec000c70e31cfcc3c38b8bac998fe' THEN
    RAISE EXCEPTION 'SPIN_METRICS_PREIMAGE_MISMATCH: got %', md5(v_def);
  END IF;
  IF (length(v_def) - length(replace(v_def, v_anchor, ''))) / length(v_anchor) <> 1 THEN
    RAISE EXCEPTION 'SPIN_METRICS_ANCHOR_MISMATCH';
  END IF;
  EXECUTE replace(v_def, v_anchor, v_new);
END
$patch$;

DO $postimage$
BEGIN
  IF md5(pg_get_functiondef('public.fn_spin_metrics(integer)'::regprocedure))
     IS DISTINCT FROM 'e67dcb4393120e0f0084c840f8247a6c' THEN
    RAISE EXCEPTION 'SPIN_METRICS_POSTIMAGE_MISMATCH: got %',
      md5(pg_get_functiondef('public.fn_spin_metrics(integer)'::regprocedure));
  END IF;
END
$postimage$;

-- @probe-for: public.fn_spin_metrics
DO $probe$
DECLARE
  v_row record;
BEGIN
  SELECT * INTO v_row FROM public.fn_spin_metrics(60);
  IF v_row.open_boards IS NULL THEN
    RAISE EXCEPTION 'SPIN_METRICS_PROBE_OPEN_BOARDS_NULL';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;

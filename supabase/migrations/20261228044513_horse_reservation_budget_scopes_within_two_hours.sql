-- Reserved by scripts/new-migration.mjs against main and remote branches.
-- Owner December 27, 2026: scope the four-promise horse tournament reservation
-- budget to unresolved events that are already running, have no scheduled start
-- (seat-first), or start within two hours, so 8-hour early direct MTT buy-ins,
-- 24-hour Free Buys, and all-day satellite seats do not lock hundreds of horses
-- out of the fleet hours ahead of start.
-- Patches only the qualified installed bodies of:
--   1. public.fn_horses_at_tournament_reservation_budget()
--   2. public.fn_register_horse_for_tournament(uuid,uuid,boolean)
--   3. public.fn_seat_horse_in_seat_first_game(uuid,uuid)
-- All locks, freeze, solvency, capacity, ACL, and purchase-window guards remain
-- byte-for-byte intact.
-- @live-proof: position('interval ''2 hours''' IN pg_get_functiondef('public.fn_horses_at_tournament_reservation_budget()'::regprocedure))>0 AND position('interval ''2 hours''' IN pg_get_functiondef('public.fn_register_horse_for_tournament(uuid,uuid,boolean)'::regprocedure))>0 AND position('interval ''2 hours''' IN pg_get_functiondef('public.fn_seat_horse_in_seat_first_game(uuid,uuid)'::regprocedure))>0
BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '5s';

DO $budget2h$
DECLARE
  v_item record;
  v_source text;
  v_definition text;
  v_after text;
  v_before_metadata jsonb;
  v_after_metadata jsonb;
  v_anchor text := 'AND upper(COALESCE(promised.status,'''')) NOT IN (''COMPLETING'',''COMPLETED'',''CANCELLED'')';
  v_replacement text := E'AND upper(COALESCE(promised.status,'''')) NOT IN (''COMPLETING'',''COMPLETED'',''CANCELLED'')\n             AND (promised.start_time IS NULL OR promised.start_time <= clock_timestamp() + interval ''2 hours'')';
BEGIN
  FOR v_item IN
    SELECT * FROM (VALUES
      ('public.fn_horses_at_tournament_reservation_budget()', '4cbe1a408b516eacbaf829d434184f42', 'budget_helper'),
      ('public.fn_register_horse_for_tournament(uuid,uuid,boolean)', '701fb2b2444894b230b4a9629c2848a3', 'register_wrapper'),
      ('public.fn_seat_horse_in_seat_first_game(uuid,uuid)', '843fa74ef64b7d591c3d84bfba4e07eb', 'seat_wrapper')
    ) AS t(sig, expected_md5, label)
  LOOP
    SELECT p.prosrc, pg_get_functiondef(p.oid),
           jsonb_build_object('owner',p.proowner,'acl',p.proacl,'secdef',p.prosecdef,
             'config',p.proconfig,'volatile',p.provolatile,'parallel',p.proparallel,
             'strict',p.proisstrict,'leakproof',p.proleakproof)
      INTO v_source, v_definition, v_before_metadata
      FROM pg_proc p WHERE p.oid = v_item.sig::regprocedure;
    IF md5(v_source) IS DISTINCT FROM v_item.expected_md5 THEN
      RAISE EXCEPTION 'horse_reservation_budget_2h_preimage_changed_%', v_item.label;
    END IF;
    IF (length(v_definition) - length(replace(v_definition, v_anchor, ''))) / length(v_anchor) <> 1 THEN
      RAISE EXCEPTION 'horse_reservation_budget_2h_anchor_changed_%', v_item.label;
    END IF;
    v_after := replace(v_definition, v_anchor, v_replacement);
    EXECUTE v_after;
    SELECT jsonb_build_object('owner',p.proowner,'acl',p.proacl,'secdef',p.prosecdef,
             'config',p.proconfig,'volatile',p.provolatile,'parallel',p.proparallel,
             'strict',p.proisstrict,'leakproof',p.proleakproof)
      INTO v_after_metadata
      FROM pg_proc p WHERE p.oid = v_item.sig::regprocedure;
    IF v_after_metadata IS DISTINCT FROM v_before_metadata THEN
      RAISE EXCEPTION 'horse_reservation_budget_2h_authority_changed_%', v_item.label;
    END IF;
  END LOOP;
END;
$budget2h$;
COMMIT;

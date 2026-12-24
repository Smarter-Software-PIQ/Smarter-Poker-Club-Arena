-- 20261224032509_a_folded_lightning_hand_settles_after_a_later_win.sql
--
-- A PROMO PLAYER'S FOLDED LIGHTNING HAND WAS VOIDED WHEN THEIR NEXT HAND WON
-- FIRST. Five hands between 01:34 and 03:21 UTC on 2026-12-24, two people.
--
-- In Lightning a player who folds is dealt a new hand while the old one is
-- still running. When they win the new hand and it settles first, their locked
-- promo chips at the anchor seat rise with the win. The old hand then settles
-- from its own, older stack and fn_ca_promo_profit_capture_cash refuses it:
-- 'original_winnings_sources_exceed_accepted_stack'. Read from the rows of hand
-- 5406e119: dealt at 83.24, all of it locked; the next hand won 8.10 and settled
-- at 03:14:43; from 03:14:48 the old hand was refused five times at 91.34
-- against 83.24. Ten minutes later the reaper voids the hand, so whoever won
-- its pot is not paid.
--
-- 20261124162105 answered the mirror case (chips still in an EARLIER hand).
--
-- WHAT THIS CHANGES. fn_ca_promo_position_stacks() adds the net result of the
-- player's later hands that have already settled to BOTH ends of this hand,
-- stack_before and stack. Both, because loss is charged against the absolute
-- stack after: moving only the start would let the old hand settle and strike
-- 8.10 of locked winnings off as lost. A later loss is carried the same way. It
-- reads this transaction's own settlement markers, so a physical hand, and a
-- Lightning hand settled in order, is unchanged.
--
-- The promo and integrity doors take it on entry. The integrity receipt still
-- records the request as it was sent, so a replay compares equal, and its
-- starting stack now also counts chips in an earlier unsettled hand, as the
-- promo door has since November. Both bodies are edited in place from their
-- exact live preimages; owner, security and grants stay. No row is written here:
-- the hands already voided are not settled by this file.
--
-- @replaces-md5: public.fn_ca_promo_accept_cash_hand(uuid,uuid,jsonb,jsonb,jsonb)=fdf1a3f0a90d66179c8ec29d538a9b09
-- @replaces-md5: public.fn_ca_promo_integrity_accept_hand(uuid,uuid,jsonb,jsonb,jsonb,numeric)=1c6a8d5a1bdfb9d7386fbf6758ad8922
-- @live-proof: to_regprocedure('public.fn_ca_promo_position_stacks(jsonb,uuid,jsonb)') IS NOT NULL AND position('fn_ca_promo_position_stacks' in pg_get_functiondef('public.fn_ca_promo_accept_cash_hand(uuid,uuid,jsonb,jsonb,jsonb)'::regprocedure)) > 0 AND position('fn_ca_promo_position_stacks' in pg_get_functiondef('public.fn_ca_promo_integrity_accept_hand(uuid,uuid,jsonb,jsonb,jsonb,numeric)'::regprocedure)) > 0

BEGIN;

SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

CREATE OR REPLACE FUNCTION public.fn_ca_promo_position_stacks(p_stacks jsonb, p_table uuid, p_places jsonb)
 RETURNS jsonb
 LANGUAGE sql
 VOLATILE
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
 -- A hand formed after this one, in the same sitting, that has already settled
 -- moved the anchor seat and the promo custody on it. This hand was dealt
 -- before that, so both its ends are carried forward by those results.
 SELECT CASE WHEN jsonb_typeof(p_stacks) IS DISTINCT FROM 'array'
   OR NOT EXISTS (SELECT 1 FROM public.lightning_settlement_marker m WHERE m.txid = pg_current_xact_id())
  THEN p_stacks
  ELSE COALESCE((
   SELECT jsonb_agg(CASE WHEN later.net = 0 THEN e.value
            ELSE e.value || jsonb_build_object(
              'stack_before', (e.value->>'stack_before')::numeric + later.net,
              'stack', (e.value->>'stack')::numeric + later.net) END ORDER BY e.ordinality)
     FROM jsonb_array_elements(p_stacks) WITH ORDINALITY e
     CROSS JOIN LATERAL (
       SELECT COALESCE(sum(hp.net_result), 0) AS net
         FROM public.lightning_settlement_marker m
         JOIN public.lightning_hand cur ON cur.hand_id = m.hand_id
         JOIN public.lightning_hand_player me ON me.hand_id = m.hand_id AND me.player_id = m.player_id
         JOIN public.lightning_hand_player hp ON hp.pool_slot_id = me.pool_slot_id
                                            AND hp.player_id = m.player_id
                                            AND hp.hand_id <> m.hand_id
         JOIN public.lightning_hand lh ON lh.hand_id = hp.hand_id
        WHERE m.txid = pg_current_xact_id()
          AND m.player_id = (e.value->>'user_id')::uuid
          AND m.anchor_table_id = COALESCE((p_places->>(e.value->>'user_id'))::uuid, p_table)
          AND lh.settled_at IS NOT NULL
          AND lh.formed_at > cur.formed_at) later), p_stacks) END;
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_promo_position_stacks(jsonb, uuid, jsonb) FROM PUBLIC, anon, authenticated, service_role;

DO $migration$
DECLARE
  v_edit record;
  v_fn regprocedure;
  v_def text;
  v_before jsonb;
  v_after jsonb;
BEGIN
  FOR v_edit IN SELECT * FROM (VALUES
    (1, 'public.fn_ca_promo_accept_cash_hand(uuid,uuid,jsonb,jsonb,jsonb)', '84e9b8714123cdd08bdf41411585b432',
     E' PERFORM public.fn_ca_promo_profit_capture_cash(p_hand,p_table,p_stacks,p_facts,p_places);\n',
     E' p_stacks:=public.fn_ca_promo_position_stacks(p_stacks,p_table,p_places);\n PERFORM public.fn_ca_promo_profit_capture_cash(p_hand,p_table,p_stacks,p_facts,p_places);\n'),
    (2, 'public.fn_ca_promo_integrity_accept_hand(uuid,uuid,jsonb,jsonb,jsonb,numeric)', 'bed82bfdb3473f57c49d4750c6691dd3',
     E' place_ids:=ARRAY[p_table] || COALESCE((\n',
     E' p_stacks:=public.fn_ca_promo_position_stacks(p_stacks,p_table,p_places);\n place_ids:=ARRAY[p_table] || COALESCE((\n'),
    (3, 'public.fn_ca_promo_integrity_accept_hand(uuid,uuid,jsonb,jsonb,jsonb,numeric)', NULL,
     E'  starting:=(s->>''stack_before'')::numeric;ending:=(s->>''stack'')::numeric;\n',
     E'  starting:=public.fn_ca_promo_position_stack_before((r->>''user_id'')::uuid,place,(s->>''stack_before'')::numeric);ending:=(s->>''stack'')::numeric;\n')
  ) e(step, fn, preimage, old_text, new_text) ORDER BY step LOOP
    v_fn := v_edit.fn::regprocedure;
    v_def := pg_get_functiondef(v_fn);
    IF v_edit.preimage IS NOT NULL AND md5(v_def) <> v_edit.preimage THEN
      RAISE EXCEPTION 'lightning_late_settle_preimage_refused: %', v_edit.fn;
    END IF;
    IF (length(v_def) - length(replace(v_def, v_edit.old_text, ''))) / length(v_edit.old_text) <> 1 THEN
      RAISE EXCEPTION 'lightning_late_settle_anchor_refused: % step %', v_edit.fn, v_edit.step;
    END IF;
    SELECT jsonb_build_array(pg_get_userbyid(p.proowner), p.prosecdef, p.provolatile, p.proacl::text, p.proconfig)
      INTO v_before FROM pg_proc p WHERE p.oid = v_fn;
    EXECUTE replace(v_def, v_edit.old_text, v_edit.new_text);
    SELECT jsonb_build_array(pg_get_userbyid(p.proowner), p.prosecdef, p.provolatile, p.proacl::text, p.proconfig)
      INTO v_after FROM pg_proc p WHERE p.oid = v_fn;
    IF v_after IS DISTINCT FROM v_before THEN
      RAISE EXCEPTION 'lightning_late_settle_identity_changed: %', v_edit.fn;
    END IF;
  END LOOP;
END
$migration$;

-- @probe-for: public.fn_ca_promo_position_stacks
-- @probe-for: public.fn_ca_promo_accept_cash_hand
-- @probe-for: public.fn_ca_promo_integrity_accept_hand
DO $probe$
DECLARE
  v_stacks jsonb := '[{"user_id":"00000000-0000-4000-8000-000000000001","stack_before":48,"stack":46}]';
BEGIN
  IF public.fn_ca_promo_position_stacks(v_stacks, gen_random_uuid(), '{}'::jsonb) IS DISTINCT FROM v_stacks THEN
    RAISE EXCEPTION 'probe_position_stacks_without_marker_changed';
  END IF;
  BEGIN
    -- With live promo settings a hand with no record is refused by name. A
    -- database that holds no promo rows, as the rehearsal copy, just returns.
    PERFORM public.fn_ca_promo_accept_cash_hand(gen_random_uuid(), gen_random_uuid(), '[]'::jsonb, '{}'::jsonb, '{}'::jsonb);
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM <> 'promo_cash_original_accepted_hand_missing' THEN RAISE; END IF;
  END;
  -- No restricted chips at a table that does not exist: the door returns.
  PERFORM public.fn_ca_promo_integrity_accept_hand(gen_random_uuid(), gen_random_uuid(), '[]'::jsonb, '{}'::jsonb, '{}'::jsonb, 0);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;

-- 20261224031828_every_recovery_event_the_engine_writes_is_recorded
--
-- The engine writes nine recovery events and the table's CHECK admitted six,
-- so three were refused and their record lost:
--   prepared_hand_refused_and_redealt     a refused hand was dealt again
--   in_life_reserved_permit_resolved      a reserved hand permit was resolved
--   horse_turn_resolved_without_decision  a turn ended with no decision
-- Read on 2026-12-24: two refusals at 02:54:51 UTC, after two tables met
-- HAND_CONTINUATION_ROSTER_CHANGED as the add-on break closed. The engine logs
-- the refusal and carries on, so the recovery worked and left no evidence.
-- 20261017010023 fixed the same fault for one name; the law beside this file
-- now holds every name the engine writes to this list.
--
-- NOT VALID as before: the CHECK is enforced for every new row, and the old
-- rows, which satisfy the narrower list, are not scanned under the lock.
--
-- @live-proof: (SELECT pg_get_constraintdef(c.oid) LIKE '%''horse_turn_resolved_without_decision''::text%' AND pg_get_constraintdef(c.oid) LIKE '%''in_life_reserved_permit_resolved''::text%' AND pg_get_constraintdef(c.oid) LIKE '%''prepared_hand_refused_and_redealt''::text%' FROM pg_constraint c WHERE c.conrelid = 'public.engine_recovery_events'::regclass AND c.conname = 'engine_recovery_events_event_check')

BEGIN;

SET LOCAL lock_timeout = '2s';

DO $preimage$
DECLARE v_def text;
BEGIN
  SELECT pg_get_constraintdef(c.oid) INTO v_def
    FROM pg_constraint c
   WHERE c.conrelid = 'public.engine_recovery_events'::regclass
     AND c.conname = 'engine_recovery_events_event_check';
  IF v_def IS DISTINCT FROM
     'CHECK ((event = ANY (ARRAY[''watchdog_rearm_clock''::text, ''watchdog_forced_action''::text, ''watchdog_kill_rebuild''::text, ''paused_too_long''::text, ''table_closed_under_live_tournament''::text, ''unstarted_hand_permit_released''::text]))) NOT VALID'
  THEN
    RAISE EXCEPTION 'RECOVERY_EVENT_CHECK_PREIMAGE: engine_recovery_events_event_check moved: %', v_def;
  END IF;
END
$preimage$;

ALTER TABLE public.engine_recovery_events
  DROP CONSTRAINT engine_recovery_events_event_check;

ALTER TABLE public.engine_recovery_events
  ADD CONSTRAINT engine_recovery_events_event_check
  CHECK (event = ANY (ARRAY[
    'watchdog_rearm_clock'::text,
    'watchdog_forced_action'::text,
    'watchdog_kill_rebuild'::text,
    'paused_too_long'::text,
    'table_closed_under_live_tournament'::text,
    'unstarted_hand_permit_released'::text,
    'horse_turn_resolved_without_decision'::text,
    'in_life_reserved_permit_resolved'::text,
    'prepared_hand_refused_and_redealt'::text
  ])) NOT VALID;

DO $postimage$
DECLARE v_def text;
BEGIN
  SELECT pg_get_constraintdef(c.oid) INTO v_def
    FROM pg_constraint c
   WHERE c.conrelid = 'public.engine_recovery_events'::regclass
     AND c.conname = 'engine_recovery_events_event_check';
  IF v_def IS DISTINCT FROM
     'CHECK ((event = ANY (ARRAY[''watchdog_rearm_clock''::text, ''watchdog_forced_action''::text, ''watchdog_kill_rebuild''::text, ''paused_too_long''::text, ''table_closed_under_live_tournament''::text, ''unstarted_hand_permit_released''::text, ''horse_turn_resolved_without_decision''::text, ''in_life_reserved_permit_resolved''::text, ''prepared_hand_refused_and_redealt''::text]))) NOT VALID'
  THEN
    RAISE EXCEPTION 'RECOVERY_EVENT_CHECK_POSTIMAGE: unexpected definition %', v_def;
  END IF;
END
$postimage$;

COMMIT;

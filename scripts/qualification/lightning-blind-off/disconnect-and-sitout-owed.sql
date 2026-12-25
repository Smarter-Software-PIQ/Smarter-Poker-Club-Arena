\set QUIET 1
\pset tuples_only on
\pset format unaligned
SELECT set_config('test.mode', :'mode', false);

-- D1. EXPIRED UNCONFIRMED DISCONNECT OWING HANDS (solrac719, 2026-12-12):
-- Before 20261212214541, fn_lightning_reap_expired_disconnects passed
-- p_confirmed_only = true, closing the pool session ('disconnect_expired')
-- with hr_blind_off = false so 0 hands were dealt and the seat stayed locked.
-- After, before expiry the player is NOT auto-blinded-off; once the disconnect
-- expires, the reaper transitions hr_blind_off = true, keeps the pool & slot
-- open, deals out the owed hands, and the seat releases cleanly.
SELECT sim.reset();
SELECT sim.disconnect('10 seconds');
SELECT sim.ok(sim.deal_many(2, ARRAY[sim.h()]) = 0 AND NOT (sim.state() ->> 'blind_off')::boolean,
  'D1 unexpired disconnect is neither dealt nor auto-blinded-off');
SELECT sim.ok((fn_lightning_reap_expired_disconnects(sim.c()) ->> 'expired')::int = 0
  AND (sim.state() ->> 'pool_open')::boolean AND NOT (sim.state() ->> 'blind_off')::boolean,
  'D1 reaper leaves unexpired disconnect alone');
UPDATE lightning_pool_session SET disconnected_at = clock_timestamp() - interval '10 minutes'
 WHERE player_id = sim.h() AND exited_at IS NULL;
SELECT set_config('test.d1r', fn_lightning_reap_expired_disconnects(sim.c())::text, false);
SELECT sim.ok(CASE sim.mode()
  WHEN 'before' THEN (current_setting('test.d1r')::jsonb ->> 'expired')::int = 1
    AND NOT (sim.state() ->> 'pool_open')::boolean AND NOT (sim.state() ->> 'blind_off')::boolean
  ELSE (current_setting('test.d1r')::jsonb ->> 'expired')::int = 0
    AND current_setting('test.d1r')::jsonb -> 'skipped' @> '[{"reason":"blind_off_hands_owed","hands_owed":7}]'
    AND (sim.state() ->> 'pool_open')::boolean AND (sim.state() ->> 'blind_off')::boolean
    AND (sim.state() ->> 'open_slots')::int = 1 END,
  'D1 expired disconnect reaper transition');
SELECT set_config('test.d1n', sim.deal_many(12, ARRAY[sim.h()])::text, false);
SELECT sim.ok(current_setting('test.d1n')::int = CASE sim.mode() WHEN 'before' THEN 0 ELSE 7 END,
  'D1 owed hands dealt after expired disconnect: ' || current_setting('test.d1n'));
SELECT sim.ok(sim.release() = (sim.mode() = 'after'), 'D1 held leave release');
SELECT CASE sim.mode() WHEN 'before' THEN 'D1 STRAND REPRODUCED' ELSE 'D1 COMPLETES' END;

-- D2. NON-EXPIRED STOP WITH OWED HANDS STILL PRESERVES PLAYER STAY/LEAVE CHOICE:
-- When stop_requested_at is set without an expired disconnect, the reaper only
-- clears stop_requested_at and leaves hr_blind_off = false so a live player
-- keeps their Stay/Leave prompt choice.
SELECT sim.reset();
UPDATE lightning_pool_session SET stop_requested_at = clock_timestamp()
 WHERE player_id = sim.h() AND exited_at IS NULL;
SELECT fn_lightning_reap_expired_disconnects(sim.c()) IS NOT NULL;
SELECT sim.ok((sim.state() ->> 'pool_open')::boolean
  AND NOT (sim.state() ->> 'stop_mark')::boolean
  AND NOT (sim.state() ->> 'blind_off')::boolean,
  'D2 non-expired stop preserves Stay/Leave choice');

-- D3. UNCONFIRMED RESPONSIBLE-GAMING EXCLUSION OWING HANDS:
-- Before 20261212214541, both fn_lightning_reap_expired_disconnects and
-- fn_lightning_blind_off_waive required hr_blind_off = true, so an excluded
-- player who had not confirmed blind-off lost their pool session without any
-- waiver and stayed locked in their anchor seat.
SELECT sim.reset();
SELECT sim.ok(fn_lightning_blind_off_waive(sim.h(), sim.t(), sim.c(), 'rg_limit') IS FALSE
  AND (sim.state() ->> 'leave_allowed')::boolean IS FALSE,
  'D3b non-excluded unconfirmed player cannot waive owed hands via rg_limit');
INSERT INTO responsible_gaming_limits VALUES (sim.h());
SELECT sim.ok(sim.deal_many(2) = 0, 'D3 excluded player is never dealt');
SELECT fn_lightning_reap_expired_disconnects(sim.c()) IS NOT NULL;
SELECT sim.ok(sim.state() @> '{"pool_open":false,"last_exit":"rg_limit"}', 'D3 RG ends pool session');
SELECT sim.ok((SELECT count(*) FROM cash_cluster_events
                WHERE kind = 'blind_off_waived'
                  AND payload @> '{"reason":"rg_limit","hands_played":3}')
              = CASE sim.mode() WHEN 'before' THEN 0 ELSE 1 END,
  'D3 RG waiver recorded for unconfirmed session');
SELECT sim.ok(sim.release() = (sim.mode() = 'after'), 'D3 anchor seat releases after RG exit');
SELECT CASE sim.mode() WHEN 'before' THEN 'D3 STRAND REPRODUCED' ELSE 'D3 COMPLETES' END;

-- D4. SAT-OUT LIGHTNING ANCHOR SEAT ENTERING BLIND-OFF:
-- Before 20261212214541, a Lightning anchor seat that sat out before owing
-- hands (is_sitting_out = true) and later entered blind-off via
-- fn_cash_session_set_blind_off kept is_sitting_out = true, causing
-- fn_lightning_pool_enter to return NULL and the matcher to refuse SITTING_OUT.
SELECT sim.reset();
UPDATE lightning_pool_session SET exited_at = clock_timestamp(), state = 'closed', exit_reason = 'stop_playing'
 WHERE player_id = sim.h() AND exited_at IS NULL;
UPDATE lightning_pool_slot SET closed_at = clock_timestamp(), close_reason = 'pool_session_exited'
 WHERE player_id = sim.h() AND closed_at IS NULL;
UPDATE table_seats SET is_sitting_out = true, status = 'sitting_out'
 WHERE table_id = sim.t() AND user_id = sim.h() AND left_at IS NULL;
SELECT sim.confirm() IS NOT NULL;
SELECT sim.ok(CASE sim.mode()
  WHEN 'before' THEN (SELECT is_sitting_out FROM table_seats WHERE table_id = sim.t() AND user_id = sim.h())
    AND NOT (sim.state() ->> 'pool_open')::boolean
  ELSE NOT (SELECT is_sitting_out FROM table_seats WHERE table_id = sim.t() AND user_id = sim.h())
    AND (SELECT status = 'active' FROM table_seats WHERE table_id = sim.t() AND user_id = sim.h())
    AND (sim.state() ->> 'pool_open')::boolean
    AND (sim.state() ->> 'open_slots')::int = 1 END,
  'D4 sat-out Lightning seat clears sit-out and re-enters pool on blind-off');
SELECT set_config('test.d4n', sim.deal_many(12, ARRAY[sim.h()])::text, false);
SELECT sim.ok(current_setting('test.d4n')::int = CASE sim.mode() WHEN 'before' THEN 0 ELSE 7 END,
  'D4 owed hands dealt after sat-out blind-off: ' || current_setting('test.d4n'));
SELECT sim.ok(sim.release() = (sim.mode() = 'after'), 'D4 held leave release');
-- D4b. Without an open cash_player_session, fn_cash_session_set_blind_off must
-- NOT un-sit-out a Lightning anchor seat.
SELECT sim.reset();
UPDATE cash_player_session SET closed_at = clock_timestamp() WHERE player_id = sim.h();
UPDATE table_seats SET is_sitting_out = true, status = 'sitting_out'
 WHERE table_id = sim.t() AND user_id = sim.h() AND left_at IS NULL;
SELECT set_config('test.engine', 'true', false);
SELECT sim.ok(fn_cash_session_set_blind_off(sim.t(), sim.h(), true) IS FALSE
  AND (SELECT is_sitting_out FROM table_seats WHERE table_id = sim.t() AND user_id = sim.h()),
  'D4b no open cash session refuses to un-sit-out Lightning seat');
SELECT CASE sim.mode() WHEN 'before' THEN 'D4 STRAND REPRODUCED' ELSE 'D4 COMPLETES' END;

-- D5. CLASSIC NON-LIGHTNING TABLE STILL WORKS WITH fn_cash_session_set_blind_off:
-- Exercises the v_is_lightning_seat = false path (no unassigned-record error,
-- classic table keeps its own is_sitting_out flag untouched).
SELECT sim.reset();
INSERT INTO tables(id, club_id, cluster_id)
VALUES ('30000000-0000-4000-8000-000000000099', 'c0000000-0000-4000-8000-000000000001', NULL);
INSERT INTO cash_player_session(player_id, scope_type, scope_id, table_id, cluster_id, baseline,
    hr_engine_ack, hr_hands_required, hr_hands_played, hr_reference_stack, hr_started_at)
VALUES ('10000000-0000-4000-8000-000000000099', 'table', '30000000-0000-4000-8000-000000000099',
    '30000000-0000-4000-8000-000000000099', NULL, 25, true, 10, 0, 40, now() - interval '1 minute');
INSERT INTO table_seats(table_id, user_id, seat_number, stack, is_sitting_out)
VALUES ('30000000-0000-4000-8000-000000000099', '10000000-0000-4000-8000-000000000099', 1, 40, true);
SELECT set_config('test.engine', 'true', false);
SELECT sim.ok(fn_cash_session_set_blind_off('30000000-0000-4000-8000-000000000099',
    '10000000-0000-4000-8000-000000000099', true) IS TRUE,
  'D5 classic cash table blind-off returns true');
SELECT sim.ok((SELECT hr_blind_off FROM cash_player_session
        WHERE table_id = '30000000-0000-4000-8000-000000000099'
          AND player_id = '10000000-0000-4000-8000-000000000099')
  AND (SELECT is_sitting_out FROM table_seats
        WHERE table_id = '30000000-0000-4000-8000-000000000099'
          AND user_id = '10000000-0000-4000-8000-000000000099'),
  'D5 classic cash table blind-off preserves sit-out and sets flag');

-- D6. IDEMPOTENT ROOM DEPARTURE WHEN hr_blind_off IS ALREADY TRUE:
-- If the disconnect reaper (or an earlier confirmation) already set hr_blind_off
-- = true, a reconnecting client confirming Leave through
-- fn_lightning_request_room_departure must succeed cleanly instead of throwing
-- 'Blind off not confirmed'.
SELECT sim.reset();
SELECT set_config('test.engine', 'true', false);
SELECT fn_cash_session_set_blind_off(sim.t(), sim.h(), true) IS TRUE;
DO $$
DECLARE
  v_room uuid;
  v_occ  uuid;
  v_res  jsonb;
  v_err  text := NULL;
BEGIN
  SELECT id INTO v_room FROM lightning_pool_session WHERE player_id = sim.h() AND exited_at IS NULL;
  SELECT occupancy_id INTO v_occ FROM table_seats WHERE table_id = sim.t() AND user_id = sim.h() AND left_at IS NULL;
  BEGIN
    v_res := fn_lightning_request_room_departure(v_room, sim.h(), sim.t(), 1, v_occ, true);
  EXCEPTION WHEN OTHERS THEN
    v_err := SQLERRM;
  END;
  IF sim.mode() = 'before' THEN
    IF v_err IS DISTINCT FROM 'Blind off not confirmed' THEN
      RAISE EXCEPTION 'D6 before expected Blind off not confirmed, got err=% res=%', v_err, v_res;
    END IF;
  ELSE
    IF v_err IS NOT NULL OR NOT (v_res @> '{"ok":true,"blind_off":true,"hands_remaining":7}') THEN
      RAISE EXCEPTION 'D6 after expected ok blind_off, got err=% res=%', v_err, v_res;
    END IF;
  END IF;
END $$;
SELECT CASE sim.mode() WHEN 'before' THEN 'D6 STRAND REPRODUCED' ELSE 'D6 COMPLETES' END;

-- D7. ACLs AND SECURITY DEFINER POSTURE (after):
SELECT sim.ok(sim.mode() = 'before' OR (
  has_function_privilege('service_role', 'public.fn_lightning_reap_expired_disconnects(uuid,timestamptz,integer)', 'EXECUTE')
  AND NOT has_function_privilege('anon', 'public.fn_lightning_reap_expired_disconnects(uuid,timestamptz,integer)', 'EXECUTE')
  AND NOT has_function_privilege('authenticated', 'public.fn_lightning_reap_expired_disconnects(uuid,timestamptz,integer)', 'EXECUTE')
  AND has_function_privilege('service_role', 'public.fn_lightning_blind_off_waive(uuid,uuid,uuid,text)', 'EXECUTE')
  AND NOT has_function_privilege('anon', 'public.fn_lightning_blind_off_waive(uuid,uuid,uuid,text)', 'EXECUTE')
  AND NOT has_function_privilege('authenticated', 'public.fn_lightning_blind_off_waive(uuid,uuid,uuid,text)', 'EXECUTE')
  AND has_function_privilege('service_role', 'public.fn_cash_session_set_blind_off(uuid,uuid,boolean)', 'EXECUTE')
  AND NOT has_function_privilege('anon', 'public.fn_cash_session_set_blind_off(uuid,uuid,boolean)', 'EXECUTE')
  AND NOT has_function_privilege('authenticated', 'public.fn_cash_session_set_blind_off(uuid,uuid,boolean)', 'EXECUTE')
  AND has_function_privilege('service_role', 'public.fn_lightning_request_room_departure(uuid,uuid,uuid,integer,uuid,boolean)', 'EXECUTE')
  AND NOT has_function_privilege('anon', 'public.fn_lightning_request_room_departure(uuid,uuid,uuid,integer,uuid,boolean)', 'EXECUTE')
  AND NOT has_function_privilege('authenticated', 'public.fn_lightning_request_room_departure(uuid,uuid,uuid,integer,uuid,boolean)', 'EXECUTE')
  AND NOT (SELECT prosecdef FROM pg_proc WHERE oid = 'public.fn_lightning_reap_expired_disconnects(uuid,timestamptz,integer)'::regprocedure)
  AND (SELECT prosecdef FROM pg_proc WHERE oid = 'public.fn_lightning_blind_off_waive(uuid,uuid,uuid,text)'::regprocedure)
  AND (SELECT prosecdef FROM pg_proc WHERE oid = 'public.fn_cash_session_set_blind_off(uuid,uuid,boolean)'::regprocedure)
  AND (SELECT prosecdef FROM pg_proc WHERE oid = 'public.fn_lightning_request_room_departure(uuid,uuid,uuid,integer,uuid,boolean)'::regprocedure)),
  'D7 ACLs and SECURITY DEFINER posture preserved');

SELECT 'LIGHTNING_DISCONNECT_SITOUT_OWED_POSTGRES_PASS ' || sim.mode();

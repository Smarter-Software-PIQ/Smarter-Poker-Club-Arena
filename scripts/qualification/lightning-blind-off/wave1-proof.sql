\set QUIET 1
\pset tuples_only on
\pset format unaligned
SELECT set_config('test.mode', :'mode', false);

-- ===========================================================================
-- W1. SITTING_OUT BLIND-OFF EXEMPTION + LEAVE_PENDING GUARD + FORM_HAND PARITY
-- ===========================================================================
SELECT sim.wave1_reset();
-- W1a: non-blind-off sitting-out seat stays refused in both modes.
UPDATE public.table_seats SET is_sitting_out = true WHERE table_id = sim.t() AND user_id = sim.h();
UPDATE public.lightning_pool_session SET state = 'sit_out' WHERE player_id = sim.h() AND exited_at IS NULL;
SELECT sim.ok(
  (SELECT NOT legal AND reason_code = 'SITTING_OUT'
     FROM public.fn_lightning_player_legality(sim.c(), clock_timestamp(), ARRAY[]::uuid[], NULL)
    WHERE player_id = sim.h()),
  'W1a non-blind-off sit-out refused as SITTING_OUT');

-- W1b: confirmed blind-off with transient sit-out (both table_seats and pool_session)
-- must stay legal, form hands through fn_lightning_form_hand, and complete all 7 hands.
UPDATE public.cash_player_session SET hr_blind_off = true WHERE player_id = sim.h() AND closed_at IS NULL;
SELECT set_config('test.w1_leg', (
  SELECT jsonb_build_object('legal', legal, 'reason', reason_code)::text
    FROM public.fn_lightning_player_legality(sim.c(), clock_timestamp(), ARRAY[]::uuid[], NULL)
   WHERE player_id = sim.h()
), false);
SELECT set_config('test.w1_form', (
  SELECT public.fn_lightning_form_hand(
    sim.c(),
    ARRAY(SELECT user_id FROM public.table_seats WHERE table_id = sim.t() ORDER BY seat_number),
    6::smallint, 6::smallint, NULL, interval '20 seconds', interval '45 seconds',
    clock_timestamp(), 'wave1-test', gen_random_uuid(), NULL
  )::text
), false);
SELECT set_config('test.w1_deal', CASE
  WHEN (current_setting('test.w1_form')::jsonb ->> 'formed')::boolean THEN
    public.fn_lightning_instance_begin_dealing(
      (current_setting('test.w1_form')::jsonb ->> 'instance_id')::uuid
    )::text
  ELSE '{"ok":false,"dealing":false}' END, false);
SELECT sim.ok(CASE sim.mode()
  WHEN 'before' THEN NOT (current_setting('test.w1_leg')::jsonb ->> 'legal')::boolean
    AND current_setting('test.w1_leg')::jsonb ->> 'reason' = 'SITTING_OUT'
    AND NOT (current_setting('test.w1_form')::jsonb ->> 'formed')::boolean
  ELSE (current_setting('test.w1_leg')::jsonb ->> 'legal')::boolean
    AND (current_setting('test.w1_form')::jsonb ->> 'formed')::boolean
    AND (current_setting('test.w1_form')::jsonb ->> 'players')::int = 6
    AND (current_setting('test.w1_deal')::jsonb ->> 'dealing')::boolean END,
  'W1b confirmed blind-off transient sit-out legality + form_hand + begin_dealing parity');
-- Clear the formed test hand reservations, prove disconnected confirmed blind-off also forms hands,
-- then restore sit-out and drain all 7 hands through sim.deal_many.
DELETE FROM public.lightning_reservation; DELETE FROM public.lightning_hand_player; DELETE FROM public.lightning_hand; DELETE FROM public.lightning_instance;
UPDATE public.table_seats SET is_sitting_out = false WHERE table_id = sim.t() AND user_id = sim.h();
UPDATE public.lightning_pool_session SET state = 'disconnected', disconnected_at = clock_timestamp() - interval '5 minutes'
 WHERE player_id = sim.h() AND exited_at IS NULL;
SELECT set_config('test.w1_disc_form', (
  SELECT public.fn_lightning_form_hand(
    sim.c(),
    ARRAY(SELECT user_id FROM public.table_seats WHERE table_id = sim.t() ORDER BY seat_number),
    6::smallint, 6::smallint, NULL, interval '20 seconds', interval '45 seconds',
    clock_timestamp(), 'wave1-test', gen_random_uuid(), NULL
  )::text
), false);
SELECT sim.ok(CASE sim.mode()
  WHEN 'before' THEN NOT (current_setting('test.w1_disc_form')::jsonb ->> 'formed')::boolean
  ELSE (current_setting('test.w1_disc_form')::jsonb ->> 'formed')::boolean
    AND (current_setting('test.w1_disc_form')::jsonb ->> 'players')::int = 6 END,
  'W1b-disc confirmed blind-off disconnected pool session passes fn_lightning_form_hand');
DELETE FROM public.lightning_reservation; DELETE FROM public.lightning_hand_player; DELETE FROM public.lightning_hand; DELETE FROM public.lightning_instance;
UPDATE public.table_seats SET is_sitting_out = true WHERE table_id = sim.t() AND user_id = sim.h();
UPDATE public.lightning_pool_session SET state = 'sit_out' WHERE player_id = sim.h() AND exited_at IS NULL;
SELECT set_config('test.w1_n', sim.deal_many(12)::text, false);
SELECT sim.ok(current_setting('test.w1_n')::int = CASE sim.mode() WHEN 'before' THEN 0 ELSE 7 END,
  'W1b sit-out confirmed blind-off dealt count: ' || current_setting('test.w1_n'));
SELECT sim.ok(sim.release() = (sim.mode() = 'after'), 'W1b sit-out blind-off releases after completion');

-- W1c: leave_pending = true STILL refuses confirmed blind-off as CASHOUT_PENDING.
SELECT sim.wave1_reset();
UPDATE public.cash_player_session SET hr_blind_off = true WHERE player_id = sim.h() AND closed_at IS NULL;
UPDATE public.table_seats SET is_sitting_out = true, leave_pending = true WHERE table_id = sim.t() AND user_id = sim.h();
SELECT sim.ok(
  (SELECT NOT legal AND reason_code = 'CASHOUT_PENDING'
     FROM public.fn_lightning_player_legality(sim.c(), clock_timestamp(), ARRAY[]::uuid[], NULL)
    WHERE player_id = sim.h()),
  'W1c leave_pending + sit-out still refused as CASHOUT_PENDING');
SELECT CASE sim.mode() WHEN 'before' THEN 'W1 STRAND REPRODUCED' ELSE 'W1 COMPLETES' END;

-- ===========================================================================
-- W2. TOP_UP_PENDING: CANCEL UNCHARGED INTENTS ON BLIND-OFF, KEEP PENDING ADDONS HELD
-- ===========================================================================
SELECT sim.wave1_reset();
-- W2a: uncharged lightning_top_up_intents blocks non-blind-off as TOP_UP_PENDING,
-- and is cancelled via smarter_private.lightning_top_up_finish(..., 'blind_off')
-- when blind-off is confirmed through fn_cash_session_set_blind_off.
INSERT INTO smarter_private.lightning_top_up_intents(table_id, user_id, anchor_seat_id, pool_session_id, cluster_id, status)
SELECT sim.t(), sim.h(), ts.id, ps.id, sim.c(), 'pending'
  FROM public.table_seats ts
  JOIN public.lightning_pool_session ps ON ps.anchor_seat_id = ts.id AND ps.exited_at IS NULL
 WHERE ts.table_id = sim.t() AND ts.user_id = sim.h();
SELECT sim.ok(
  (SELECT NOT legal AND reason_code = 'TOP_UP_PENDING'
     FROM public.fn_lightning_player_legality(sim.c(), clock_timestamp(), ARRAY[]::uuid[], NULL)
    WHERE player_id = sim.h()),
  'W2a non-blind-off uncharged top-up intent refused as TOP_UP_PENDING');
SELECT sim.ok(
  (public.fn_lightning_form_hand(
    sim.c(),
    ARRAY(SELECT user_id FROM public.table_seats WHERE table_id = sim.t() ORDER BY seat_number),
    6::smallint, 6::smallint, NULL, interval '20 seconds', interval '45 seconds',
    clock_timestamp(), 'wave1-test', gen_random_uuid(), NULL
  ) ->> 'reason') = 'top_up_pending',
  'W2a non-blind-off uncharged top-up intent refused by fn_lightning_form_hand');
SELECT sim.confirm() IS NOT NULL;
SELECT set_config('test.w2_leg', (
  SELECT jsonb_build_object('legal', legal, 'reason', reason_code)::text
    FROM public.fn_lightning_player_legality(sim.c(), clock_timestamp(), ARRAY[]::uuid[], NULL)
   WHERE player_id = sim.h()
), false);
SELECT set_config('test.w2_form', (
  SELECT public.fn_lightning_form_hand(
    sim.c(),
    ARRAY(SELECT user_id FROM public.table_seats WHERE table_id = sim.t() ORDER BY seat_number),
    6::smallint, 6::smallint, NULL, interval '20 seconds', interval '45 seconds',
    clock_timestamp(), 'wave1-test', gen_random_uuid(), NULL
  )::text
), false);
SELECT sim.ok(CASE sim.mode()
  WHEN 'before' THEN NOT (current_setting('test.w2_leg')::jsonb ->> 'legal')::boolean
    AND current_setting('test.w2_leg')::jsonb ->> 'reason' = 'TOP_UP_PENDING'
    AND current_setting('test.w2_form')::jsonb ->> 'reason' = 'top_up_pending'
  ELSE (current_setting('test.w2_leg')::jsonb ->> 'legal')::boolean
    AND (current_setting('test.w2_form')::jsonb ->> 'formed')::boolean
    AND (current_setting('test.w2_form')::jsonb ->> 'players')::int = 6
    AND EXISTS (SELECT 1 FROM smarter_private.lightning_top_up_intents
                 WHERE table_id = sim.t() AND user_id = sim.h()
                   AND status = 'refused' AND reason = 'blind_off') END,
  'W2a confirm blind-off cancels uncharged top-up intent so seat deals cleanly');
DELETE FROM public.lightning_reservation; DELETE FROM public.lightning_hand_player; DELETE FROM public.lightning_hand; DELETE FROM public.lightning_instance;
SELECT sim.ok(sim.deal_many(12) = CASE sim.mode() WHEN 'before' THEN 0 ELSE 7 END, 'W2a blind-off after intent cancel drains 7 hands');
SELECT sim.ok(sim.release() = (sim.mode() = 'after'), 'W2a blind-off after intent cancel releases');

-- W2b: expired disconnect reaper also cancels uncharged top-up intent on blind-off transition.
SELECT sim.wave1_reset();
INSERT INTO smarter_private.lightning_top_up_intents(table_id, user_id, anchor_seat_id, pool_session_id, cluster_id, status)
SELECT sim.t(), sim.h(), ts.id, ps.id, sim.c(), 'pending'
  FROM public.table_seats ts
  JOIN public.lightning_pool_session ps ON ps.anchor_seat_id = ts.id AND ps.exited_at IS NULL
 WHERE ts.table_id = sim.t() AND ts.user_id = sim.h();
SELECT sim.disconnect('10 minutes');
SELECT public.fn_lightning_reap_expired_disconnects(sim.c()) IS NOT NULL;
SELECT sim.ok(CASE sim.mode()
  WHEN 'before' THEN EXISTS (SELECT 1 FROM smarter_private.lightning_top_up_intents WHERE table_id = sim.t() AND user_id = sim.h() AND status = 'pending')
  ELSE NOT EXISTS (SELECT 1 FROM smarter_private.lightning_top_up_intents WHERE table_id = sim.t() AND user_id = sim.h() AND status = 'pending')
    AND (SELECT legal FROM public.fn_lightning_player_legality(sim.c(), clock_timestamp(), ARRAY[sim.h()], NULL) WHERE player_id = sim.h()) END,
  'W2b disconnect reaper cancels uncharged top-up intent on blind-off transition');

-- W2c: unresolved table_pending_addons (already charged) MUST STILL be held by
-- TOP_UP_PENDING across BOTH legality and form_hand even when hr_blind_off = true
-- (protects incident b1d02d32 post-commit add-on barrier).
SELECT sim.wave1_reset();
INSERT INTO public.table_pending_addons(table_id, user_id, amount, resolved_at)
VALUES (sim.t(), sim.h(), 20, NULL);
SELECT sim.confirm() IS NOT NULL;
SELECT sim.ok(
  (SELECT NOT legal AND reason_code = 'TOP_UP_PENDING'
     FROM public.fn_lightning_player_legality(sim.c(), clock_timestamp(), ARRAY[]::uuid[], NULL)
    WHERE player_id = sim.h())
  AND (public.fn_lightning_form_hand(
        sim.c(),
        ARRAY(SELECT user_id FROM public.table_seats WHERE table_id = sim.t() ORDER BY seat_number),
        6::smallint, 6::smallint, NULL, interval '20 seconds', interval '45 seconds',
        clock_timestamp(), 'wave1-test', gen_random_uuid(), NULL
      ) ->> 'reason') = 'top_up_pending'
  AND EXISTS (SELECT 1 FROM public.table_pending_addons WHERE table_id = sim.t() AND user_id = sim.h() AND resolved_at IS NULL),
  'W2c unresolved table_pending_addons remains strictly held by TOP_UP_PENDING even under blind-off');
SELECT CASE sim.mode() WHEN 'before' THEN 'W2 STRAND REPRODUCED' ELSE 'W2 COMPLETES' END;

-- ===========================================================================
-- W3. CASH_HOURLY_CAP_DRAIN BLIND-OFF EXEMPTION
-- ===========================================================================
SELECT sim.wave1_reset();
SELECT set_config('test.drain_table', sim.t()::text, false);
SELECT sim.ok(
  (SELECT NOT legal AND reason_code = 'CASH_HOURLY_CAP_DRAIN'
     FROM public.fn_lightning_player_legality(sim.c(), clock_timestamp(), ARRAY[]::uuid[], NULL)
    WHERE player_id = sim.h()),
  'W3a non-blind-off draining table refused as CASH_HOURLY_CAP_DRAIN');
-- Seat the other 5 players on a non-draining sibling table so a 6-handed pool can deal hero out.
INSERT INTO public.tables(id, club_id, cluster_id, name, main_index)
VALUES ('30000000-0000-4000-8000-000000000002', 'c0000000-0000-4000-8000-000000000001', sim.c(), 'Main 2', 2);
UPDATE public.table_seats SET table_id = '30000000-0000-4000-8000-000000000002'
 WHERE table_id = sim.t() AND user_id <> sim.h();
UPDATE public.cash_player_session SET scope_id = '30000000-0000-4000-8000-000000000002', table_id = '30000000-0000-4000-8000-000000000002'
 WHERE player_id <> sim.h();
UPDATE public.cash_player_session SET hr_blind_off = true WHERE player_id = sim.h() AND closed_at IS NULL;
SELECT sim.ok(
  (SELECT legal FROM public.fn_lightning_player_legality(sim.c(), clock_timestamp(), ARRAY[]::uuid[], NULL) WHERE player_id = sim.h())
    = (sim.mode() = 'after'),
  'W3b confirmed blind-off exempt on CASH_HOURLY_CAP_DRAIN');
SELECT sim.ok(sim.deal_many(12) = CASE sim.mode() WHEN 'before' THEN 0 ELSE 7 END, 'W3b draining table blind-off deals 7 hands');
SELECT sim.ok(sim.mode() = 'before' OR (
  SELECT NOT legal AND reason_code = 'CASH_HOURLY_CAP_DRAIN'
    FROM public.fn_lightning_player_legality(sim.c(), clock_timestamp(), ARRAY[]::uuid[], NULL)
   WHERE player_id = sim.h()),
  'W3c once 0 hands owed, draining table returns to CASH_HOURLY_CAP_DRAIN');
SELECT sim.ok(sim.release() = (sim.mode() = 'after'), 'W3c draining table seat releases');
SELECT CASE sim.mode() WHEN 'before' THEN 'W3 STRAND REPRODUCED' ELSE 'W3 COMPLETES' END;

-- ===========================================================================
-- W4. LIGHTNING_JOINS_DISABLED: POOL RE-ENTRY + LEGALITY EXEMPTION
-- ===========================================================================
SELECT sim.wave1_reset();
-- Close joins with joins_disabled_at in the past relative to re-entry,
-- and make the other 5 players pre-existing entrants (entered before disable).
UPDATE public.lightning_pool_session SET entered_at = clock_timestamp() - interval '5 minutes';
SELECT set_config('test.joins_enabled', 'false', false);
SELECT set_config('test.joins_disabled_at', (clock_timestamp() - interval '1 minute')::text, false);
-- Close hero's pool session (as after a prior Stop Playing).
UPDATE public.lightning_pool_session SET exited_at = clock_timestamp() - interval '30 seconds', state = 'closed', exit_reason = 'stop_playing'
 WHERE player_id = sim.h() AND exited_at IS NULL;
UPDATE public.lightning_pool_slot SET closed_at = clock_timestamp() - interval '30 seconds', close_reason = 'pool_session_exited'
 WHERE player_id = sim.h() AND closed_at IS NULL;
-- W4a: newcomer / non-blind-off anchor MUST be refused by fn_lightning_pool_enter.
SELECT sim.ok(
  public.fn_lightning_pool_enter((SELECT id FROM public.table_seats WHERE table_id = sim.t() AND user_id = sim.h()), clock_timestamp()) IS NULL,
  'W4a non-blind-off seat refused by fn_lightning_pool_enter when joins disabled');
-- W4b: confirmed hr_blind_off anchor MUST re-enter pool AND be legal until 0 hands owed.
SELECT sim.confirm() IS NOT NULL;
SELECT sim.ok(
  (sim.state() ->> 'pool_open')::boolean = (sim.mode() = 'after'),
  'W4b confirmed blind-off anchor re-enters pool while joins disabled');
SELECT sim.ok(sim.mode() = 'before' OR (
  SELECT legal FROM public.fn_lightning_player_legality(sim.c(), clock_timestamp(), ARRAY[]::uuid[], NULL)
   WHERE player_id = sim.h()),
  'W4b re-entered blind-off exempt on LIGHTNING_JOINS_DISABLED while owing hands');
SELECT sim.ok(sim.deal_many(12) = CASE sim.mode() WHEN 'before' THEN 0 ELSE 7 END, 'W4b joins-disabled blind-off completes 7 hands');
SELECT sim.ok(sim.mode() = 'before' OR (
  SELECT NOT legal AND reason_code = 'LIGHTNING_JOINS_DISABLED'
    FROM public.fn_lightning_player_legality(sim.c(), clock_timestamp(), ARRAY[]::uuid[], NULL)
   WHERE player_id = sim.h()),
  'W4c once 0 hands owed, re-entered seat returns to LIGHTNING_JOINS_DISABLED');
SELECT sim.ok(sim.release() = (sim.mode() = 'after'), 'W4c joins-disabled blind-off releases');
-- W4d: hr_blind_off = true with 0 hands owed MUST NOT open an un-dealable pool session while joins disabled.
SELECT sim.wave1_reset(25);
SELECT set_config('test.joins_enabled', 'false', false);
SELECT set_config('test.joins_disabled_at', (clock_timestamp() - interval '1 minute')::text, false);
UPDATE public.lightning_pool_session SET exited_at = clock_timestamp() - interval '30 seconds', state = 'closed', exit_reason = 'stop_playing'
 WHERE player_id = sim.h() AND exited_at IS NULL;
UPDATE public.lightning_pool_slot SET closed_at = clock_timestamp() - interval '30 seconds', close_reason = 'pool_session_exited'
 WHERE player_id = sim.h() AND closed_at IS NULL;
UPDATE public.cash_player_session SET hr_blind_off = true WHERE player_id = sim.h() AND closed_at IS NULL;
SELECT sim.ok(
  public.fn_lightning_pool_enter((SELECT id FROM public.table_seats WHERE table_id = sim.t() AND user_id = sim.h()), clock_timestamp()) IS NULL,
  'W4d hr_blind_off=true with 0 hands owed refused by fn_lightning_pool_enter when joins disabled');
SELECT CASE sim.mode() WHEN 'before' THEN 'W4 STRAND REPRODUCED' ELSE 'W4 COMPLETES' END;

-- ===========================================================================
-- W5. MULTI_TABLE_LIMIT BLIND-OFF EXEMPTION + FORM_HAND RECOUNT PARITY
-- ===========================================================================
SELECT sim.wave1_reset();
-- Seed 2 other Lightning clusters with live committed reservations for hero (mobile cap = 2).
INSERT INTO public.cash_games(id, cluster_mode) VALUES
  ('70000000-0000-4000-8000-000000000002', 'lightning'),
  ('70000000-0000-4000-8000-000000000003', 'lightning');
INSERT INTO public.lightning_instance(id, cluster_id, cluster_epoch, state, created_at, deadline_at) VALUES
  ('80000000-0000-4000-8000-000000000002', '70000000-0000-4000-8000-000000000002', 1, 'dealing', now(), now() + interval '1 minute'),
  ('80000000-0000-4000-8000-000000000003', '70000000-0000-4000-8000-000000000003', 1, 'dealing', now(), now() + interval '1 minute');
INSERT INTO public.lightning_reservation(cluster_id, cluster_epoch, player_id, state, lightning_instance_id) VALUES
  ('70000000-0000-4000-8000-000000000002', 1, sim.h(), 'committed', '80000000-0000-4000-8000-000000000002'),
  ('70000000-0000-4000-8000-000000000003', 1, sim.h(), 'committed', '80000000-0000-4000-8000-000000000003');
-- W5a: non-blind-off MUST be refused on both legality and fn_lightning_form_hand.
SELECT sim.ok(
  (SELECT NOT legal AND reason_code = 'MULTI_TABLE_LIMIT'
     FROM public.fn_lightning_player_legality(sim.c(), clock_timestamp(), ARRAY[]::uuid[], NULL)
    WHERE player_id = sim.h()),
  'W5a non-blind-off refused as MULTI_TABLE_LIMIT');
SELECT sim.ok(
  NOT (public.fn_lightning_form_hand(
    sim.c(),
    ARRAY(SELECT user_id FROM public.table_seats WHERE table_id = sim.t() ORDER BY seat_number),
    6::smallint, 6::smallint, NULL, interval '20 seconds', interval '45 seconds',
    clock_timestamp(), 'wave1-test', gen_random_uuid(), NULL
  ) ->> 'formed')::boolean,
  'W5a non-blind-off rolled back by fn_lightning_form_hand multi-table recount');
-- W5b: confirmed blind-off MUST pass both legality and fn_lightning_form_hand recount.
UPDATE public.cash_player_session SET hr_blind_off = true WHERE player_id = sim.h() AND closed_at IS NULL;
SELECT set_config('test.w5_leg', (
  SELECT jsonb_build_object('legal', legal, 'reason', reason_code)::text
    FROM public.fn_lightning_player_legality(sim.c(), clock_timestamp(), ARRAY[]::uuid[], NULL)
   WHERE player_id = sim.h()
), false);
SELECT set_config('test.w5_form', (
  SELECT public.fn_lightning_form_hand(
    sim.c(),
    ARRAY(SELECT user_id FROM public.table_seats WHERE table_id = sim.t() ORDER BY seat_number),
    6::smallint, 6::smallint, NULL, interval '20 seconds', interval '45 seconds',
    clock_timestamp(), 'wave1-test', gen_random_uuid(), NULL
  )::text
), false);
SELECT sim.ok(CASE sim.mode()
  WHEN 'before' THEN NOT (current_setting('test.w5_leg')::jsonb ->> 'legal')::boolean
    AND current_setting('test.w5_leg')::jsonb ->> 'reason' = 'MULTI_TABLE_LIMIT'
    AND NOT (current_setting('test.w5_form')::jsonb ->> 'formed')::boolean
  ELSE (current_setting('test.w5_leg')::jsonb ->> 'legal')::boolean
    AND (current_setting('test.w5_form')::jsonb ->> 'formed')::boolean
    AND (current_setting('test.w5_form')::jsonb ->> 'players')::int = 6 END,
  'W5b confirmed blind-off exempt on MULTI_TABLE_LIMIT + form_hand recount');
DELETE FROM public.lightning_reservation WHERE cluster_id = sim.c();
DELETE FROM public.lightning_hand_player; DELETE FROM public.lightning_hand;
DELETE FROM public.lightning_instance WHERE cluster_id = sim.c();
SELECT sim.ok(sim.deal_many(12) = CASE sim.mode() WHEN 'before' THEN 0 ELSE 7 END, 'W5b multi-table blind-off deals 7 hands');
SELECT sim.ok(sim.release() = (sim.mode() = 'after'), 'W5b multi-table blind-off releases');
SELECT CASE sim.mode() WHEN 'before' THEN 'W5 STRAND REPRODUCED' ELSE 'W5 COMPLETES' END;

-- ===========================================================================
-- W6. RESTRICTED WAIVER PARITY ACROSS ALL LIGHTNING DOORS + NEGATIVE GUARDS
-- ===========================================================================
SELECT sim.wave1_reset();
-- W6a: negative guards — non-excluded, non-restricted player with hr_blind_off = true
-- MUST be refused by fn_lightning_blind_off_waive for 'rg_limit', 'restricted', AND unknown reasons!
UPDATE public.cash_player_session SET hr_blind_off = true WHERE player_id = sim.h() AND closed_at IS NULL;
SELECT sim.ok(
  sim.mode() = 'before' OR (
    public.fn_lightning_blind_off_waive(sim.h(), sim.t(), sim.c(), 'rg_limit') IS FALSE
    AND public.fn_lightning_blind_off_waive(sim.h(), sim.t(), sim.c(), 'restricted') IS FALSE
    AND public.fn_lightning_blind_off_waive(sim.h(), sim.t(), sim.c(), 'bogus_reason') IS FALSE
    AND (sim.state() ->> 'leave_allowed')::boolean IS FALSE),
  'W6a healthy player with hr_blind_off=true refused by fn_lightning_blind_off_waive for rg_limit, restricted, and bogus_reason');
-- Negative guard when restricted BUT restrictions_enforced = false.
INSERT INTO public.ca_player_restrictions(user_id, scope) VALUES (sim.h(), 'cash');
UPDATE public.ca_operator_policy SET restrictions_enforced = false;
SELECT sim.ok(
  sim.mode() = 'before' OR (
    public.fn_lightning_blind_off_waive(sim.h(), sim.t(), sim.c(), 'restricted') IS FALSE
    AND (sim.state() ->> 'leave_allowed')::boolean IS FALSE),
  'W6a restrictions_enforced=false refuses fn_lightning_blind_off_waive(restricted)');

-- W6b: fn_lightning_pool_enter refuses restricted player when restrictions_enforced = true.
SELECT sim.wave1_reset();
UPDATE public.lightning_pool_session SET exited_at = clock_timestamp(), state = 'closed', exit_reason = 'stop_playing'
 WHERE player_id = sim.h() AND exited_at IS NULL;
UPDATE public.lightning_pool_slot SET closed_at = clock_timestamp(), close_reason = 'pool_session_exited'
 WHERE player_id = sim.h() AND closed_at IS NULL;
INSERT INTO public.ca_player_restrictions(user_id, scope) VALUES (sim.h(), 'cash');
SELECT set_config('test.w6b_ps', coalesce(
  public.fn_lightning_pool_enter((SELECT id FROM public.table_seats WHERE table_id = sim.t() AND user_id = sim.h()), clock_timestamp())::text,
  'NULL'
), false);
SELECT sim.ok(
  (current_setting('test.w6b_ps') = 'NULL') = (sim.mode() = 'after'),
  'W6b fn_lightning_pool_enter refuses restricted player when enforced');

-- W6c: fn_lightning_reap_expired_disconnects waives UNCONFIRMED restricted player & exits 'restricted'.
SELECT sim.wave1_reset();
INSERT INTO public.ca_player_restrictions(user_id, scope) VALUES (sim.h(), 'cash');
SELECT sim.ok(
  (SELECT NOT legal AND reason_code = 'RESTRICTED'
     FROM public.fn_lightning_player_legality(sim.c(), clock_timestamp(), ARRAY[]::uuid[], NULL)
    WHERE player_id = sim.h()),
  'W6c matcher refuses RESTRICTED player');
SELECT set_config('test.w6c_reap', public.fn_lightning_reap_expired_disconnects(sim.c())::text, false);
SELECT sim.ok(CASE sim.mode()
  WHEN 'before' THEN (current_setting('test.w6c_reap')::jsonb ->> 'expired')::int = 0
    AND (sim.state() ->> 'pool_open')::boolean
    AND NOT (sim.state() ->> 'leave_allowed')::boolean
  ELSE (current_setting('test.w6c_reap')::jsonb ->> 'expired')::int = 1
    AND sim.state() @> '{"pool_open":false,"last_exit":"restricted","leave_allowed":true}'
    AND NOT EXISTS (SELECT 1 FROM public.cash_cluster_events WHERE kind = 'player_expired')
    AND EXISTS (SELECT 1 FROM public.cash_cluster_events
                 WHERE kind = 'blind_off_waived' AND payload @> '{"reason":"restricted"}') END,
  'W6c reaper waives unconfirmed restricted player and omits from player_expired');
SELECT sim.ok(sim.release() = (sim.mode() = 'after'), 'W6c restricted anchor releases after reap');

-- W6d: fn_cash_session_set_blind_off waives restricted Lightning anchor when pool closed.
SELECT sim.wave1_reset();
UPDATE public.lightning_pool_session SET exited_at = clock_timestamp(), state = 'closed', exit_reason = 'stop_playing'
 WHERE player_id = sim.h() AND exited_at IS NULL;
UPDATE public.lightning_pool_slot SET closed_at = clock_timestamp(), close_reason = 'pool_session_exited'
 WHERE player_id = sim.h() AND closed_at IS NULL;
INSERT INTO public.ca_player_restrictions(user_id, scope) VALUES (sim.h(), 'cash');
SELECT sim.confirm() IS NOT NULL;
SELECT sim.ok(
  sim.release() = (sim.mode() = 'after'),
  'W6d set_blind_off waives restricted Lightning anchor and allows release');

-- W6e: fn_lightning_blind_off_waive handles p_cluster_id IS NULL on standalone Classic table.
SELECT sim.wave1_reset();
INSERT INTO public.tables(id, club_id, cluster_id)
VALUES ('30000000-0000-4000-8000-000000000091', 'c0000000-0000-4000-8000-000000000001', NULL);
INSERT INTO public.cash_player_session(player_id, scope_type, scope_id, table_id, cluster_id, baseline,
    hr_engine_ack, hr_hands_required, hr_hands_played, hr_reference_stack, hr_started_at,
    hr_big_win_required, hr_big_win_played)
VALUES ('10000000-0000-4000-8000-000000000091', 'table', '30000000-0000-4000-8000-000000000091',
    '30000000-0000-4000-8000-000000000091', NULL, 25, true, 10, 2, 40, now() - interval '1 minute', 10, 1);
INSERT INTO public.table_seats(table_id, user_id, seat_number, stack)
VALUES ('30000000-0000-4000-8000-000000000091', '10000000-0000-4000-8000-000000000091', 1, 40);
INSERT INTO public.ca_player_restrictions(user_id, scope) VALUES ('10000000-0000-4000-8000-000000000091', 'cash');
SELECT sim.ok(
  sim.mode() = 'before' OR (
    public.fn_lightning_blind_off_waive('10000000-0000-4000-8000-000000000091', '30000000-0000-4000-8000-000000000091', NULL, 'restricted') IS TRUE
    AND (public.fn_cash_leave_check('10000000-0000-4000-8000-000000000091', '30000000-0000-4000-8000-000000000091') ->> 'allowed')::boolean IS TRUE),
  'W6e fn_lightning_blind_off_waive waives standalone Classic table with NULL cluster_id');
SELECT CASE sim.mode() WHEN 'before' THEN 'W6 STRAND REPRODUCED' ELSE 'W6 COMPLETES' END;

-- ===========================================================================
-- W7. CLASSIC CASH & MUST MOVE COMPLIANCE PARITY (evaluate + set_blind_off)
-- ===========================================================================
SELECT sim.wave1_reset();
-- Standalone Classic table (cluster_id = NULL) + RG excluded player owing H&R + Big Win hands.
INSERT INTO public.tables(id, club_id, cluster_id)
VALUES ('30000000-0000-4000-8000-000000000092', 'c0000000-0000-4000-8000-000000000001', NULL);
INSERT INTO public.cash_player_session(player_id, scope_type, scope_id, table_id, cluster_id, baseline,
    hr_engine_ack, hr_hands_required, hr_hands_played, hr_reference_stack, hr_started_at,
    hr_big_win_required, hr_big_win_played)
VALUES ('10000000-0000-4000-8000-000000000092', 'table', '30000000-0000-4000-8000-000000000092',
    '30000000-0000-4000-8000-000000000092', NULL, 25, true, 10, 3, 40, now() - interval '2 minutes', 10, 2);
INSERT INTO public.table_seats(table_id, user_id, seat_number, stack)
VALUES ('30000000-0000-4000-8000-000000000092', '10000000-0000-4000-8000-000000000092', 1, 40);
INSERT INTO public.responsible_gaming_limits(user_id) VALUES ('10000000-0000-4000-8000-000000000092');
SELECT set_config('test.w7a_eval', (
  public.fn_cash_session_evaluate('30000000-0000-4000-8000-000000000092',
    jsonb_build_array(jsonb_build_object('user_id', '10000000-0000-4000-8000-000000000092', 'active', true, 'stack', 40))) -> 0
)::text, false);
SELECT sim.ok(CASE sim.mode()
  WHEN 'before' THEN (current_setting('test.w7a_eval')::jsonb ->> 'leave_locked')::boolean IS TRUE
    AND (current_setting('test.w7a_eval')::jsonb ->> 'hands_remaining')::int = 8
  ELSE (current_setting('test.w7a_eval')::jsonb ->> 'leave_locked')::boolean IS FALSE
    AND (current_setting('test.w7a_eval')::jsonb ->> 'hands_remaining')::int = 0
    AND (current_setting('test.w7a_eval')::jsonb ->> 'hit_run_completed')::boolean IS TRUE
    AND (current_setting('test.w7a_eval')::jsonb ->> 'big_win_hands_remaining')::int = 0
    AND (public.fn_cash_leave_check('10000000-0000-4000-8000-000000000092', '30000000-0000-4000-8000-000000000092') ->> 'allowed')::boolean IS TRUE END,
  'W7a Classic Cash evaluate waives RG_EXCLUDED H&R + Big Win hands without crashing on NULL cluster');

-- Must Move table (cluster_mode = 'must_move') + RESTRICTED player owing H&R hands.
INSERT INTO public.cash_games(id, cluster_mode, lightning_enabled)
VALUES ('70000000-0000-4000-8000-000000000093', 'must_move', false);
INSERT INTO public.tables(id, club_id, cluster_id)
VALUES ('30000000-0000-4000-8000-000000000093', 'c0000000-0000-4000-8000-000000000001', '70000000-0000-4000-8000-000000000093');
INSERT INTO public.cash_player_session(player_id, scope_type, scope_id, table_id, cluster_id, baseline,
    hr_engine_ack, hr_hands_required, hr_hands_played, hr_reference_stack, hr_started_at)
VALUES ('10000000-0000-4000-8000-000000000093', 'table', '30000000-0000-4000-8000-000000000093',
    '30000000-0000-4000-8000-000000000093', '70000000-0000-4000-8000-000000000093', 25, true, 10, 3, 40, now() - interval '2 minutes');
INSERT INTO public.table_seats(table_id, user_id, seat_number, stack)
VALUES ('30000000-0000-4000-8000-000000000093', '10000000-0000-4000-8000-000000000093', 1, 40);
INSERT INTO public.ca_player_restrictions(user_id, scope) VALUES ('10000000-0000-4000-8000-000000000093', 'cash');
SELECT set_config('test.w7b_eval', (
  public.fn_cash_session_evaluate('30000000-0000-4000-8000-000000000093',
    jsonb_build_array(jsonb_build_object('user_id', '10000000-0000-4000-8000-000000000093', 'active', true, 'stack', 40))) -> 0
)::text, false);
SELECT sim.ok(CASE sim.mode()
  WHEN 'before' THEN (current_setting('test.w7b_eval')::jsonb ->> 'leave_locked')::boolean IS TRUE
  ELSE (current_setting('test.w7b_eval')::jsonb ->> 'leave_locked')::boolean IS FALSE
    AND (current_setting('test.w7b_eval')::jsonb ->> 'hands_remaining')::int = 0
    AND EXISTS (SELECT 1 FROM public.cash_cluster_events
                 WHERE game_id = '70000000-0000-4000-8000-000000000093'
                   AND kind = 'blind_off_waived'
                   AND payload @> '{"reason":"restricted","via":"fn_cash_session_evaluate"}') END,
  'W7b Must Move evaluate waives RESTRICTED player and logs cluster audit event');

-- W7c: fn_cash_session_set_blind_off on Classic Cash waives RG_EXCLUDED & RESTRICTED while preserving healthy Classic blind-off.
INSERT INTO public.tables(id, club_id, cluster_id)
VALUES ('30000000-0000-4000-8000-000000000094', 'c0000000-0000-4000-8000-000000000001', NULL);
INSERT INTO public.cash_player_session(player_id, scope_type, scope_id, table_id, cluster_id, baseline,
    hr_engine_ack, hr_hands_required, hr_hands_played, hr_reference_stack, hr_started_at)
VALUES
  ('10000000-0000-4000-8000-000000000094', 'table', '30000000-0000-4000-8000-000000000094',
   '30000000-0000-4000-8000-000000000094', NULL, 25, true, 10, 3, 40, now() - interval '2 minutes'),
  ('10000000-0000-4000-8000-000000000095', 'table', '30000000-0000-4000-8000-000000000094',
   '30000000-0000-4000-8000-000000000094', NULL, 25, true, 10, 3, 40, now() - interval '2 minutes'),
  ('10000000-0000-4000-8000-000000000096', 'table', '30000000-0000-4000-8000-000000000094',
   '30000000-0000-4000-8000-000000000094', NULL, 25, true, 10, 3, 40, now() - interval '2 minutes');
INSERT INTO public.table_seats(table_id, user_id, seat_number, stack) VALUES
  ('30000000-0000-4000-8000-000000000094', '10000000-0000-4000-8000-000000000094', 1, 40),
  ('30000000-0000-4000-8000-000000000094', '10000000-0000-4000-8000-000000000095', 2, 40),
  ('30000000-0000-4000-8000-000000000094', '10000000-0000-4000-8000-000000000096', 3, 40);
INSERT INTO public.responsible_gaming_limits(user_id) VALUES ('10000000-0000-4000-8000-000000000094');
INSERT INTO public.ca_player_restrictions(user_id, scope) VALUES ('10000000-0000-4000-8000-000000000095', 'cash');
SELECT public.fn_cash_session_set_blind_off('30000000-0000-4000-8000-000000000094', '10000000-0000-4000-8000-000000000094', true) IS TRUE;
SELECT public.fn_cash_session_set_blind_off('30000000-0000-4000-8000-000000000094', '10000000-0000-4000-8000-000000000095', true) IS TRUE;
SELECT public.fn_cash_session_set_blind_off('30000000-0000-4000-8000-000000000094', '10000000-0000-4000-8000-000000000096', true) IS TRUE;
SELECT sim.ok(
  (public.fn_cash_leave_check('10000000-0000-4000-8000-000000000094', '30000000-0000-4000-8000-000000000094') ->> 'allowed')::boolean = (sim.mode() = 'after')
  AND (public.fn_cash_leave_check('10000000-0000-4000-8000-000000000095', '30000000-0000-4000-8000-000000000094') ->> 'allowed')::boolean = (sim.mode() = 'after')
  AND (public.fn_cash_leave_check('10000000-0000-4000-8000-000000000096', '30000000-0000-4000-8000-000000000094') ->> 'allowed')::boolean IS FALSE,
  'W7c Classic Cash set_blind_off waives RG/Restricted and keeps healthy player locked');

-- W7d: Lightning table in fn_cash_session_evaluate does NOT auto-waive (reaper owns Lightning waivers).
INSERT INTO public.ca_player_restrictions(user_id, scope) VALUES (sim.h(), 'cash');
SELECT sim.ok(
  (public.fn_cash_session_evaluate(sim.t(),
    jsonb_build_array(jsonb_build_object('user_id', sim.h(), 'active', true, 'stack', 40))) -> 0 ->> 'leave_locked')::boolean IS TRUE,
  'W7d Lightning table evaluate does not bypass Lightning reaper waiver path');
-- W7e: Forensic frozen cluster is NEVER auto-waived by fn_cash_session_evaluate.
UPDATE public.cash_games SET cluster_mode = 'frozen' WHERE id = sim.c();
SELECT sim.ok(
  (public.fn_cash_session_evaluate(sim.t(),
    jsonb_build_array(jsonb_build_object('user_id', sim.h(), 'active', true, 'stack', 40))) -> 0 ->> 'leave_locked')::boolean IS TRUE,
  'W7e frozen cluster is never mutated by fn_cash_session_evaluate');
SELECT CASE sim.mode() WHEN 'before' THEN 'W7 STRAND REPRODUCED' ELSE 'W7 COMPLETES' END;

-- ===========================================================================
-- W8. fn_lightning_alert_sweep OBSERVATION-ONLY ALERTS + AUTO-RESOLUTION
-- ===========================================================================
SELECT sim.wave1_reset();
-- W8a: Healthy Lightning cluster raises 0 alerts for all 3 new checks.
SELECT set_config('test.w8_healthy', public.fn_lightning_alert_sweep(clock_timestamp())::text, false);
SELECT sim.ok(
  (SELECT count(*) FROM public.financial_alerts WHERE source = 'lightning_alerts' AND NOT resolved) = 0,
  'W8a healthy cluster raises 0 observation alerts');

-- W8b: stranded_anchor_seat (> 5m closed pool, no live hand) -> raises alert, zero mutations,
-- ignores seat-id reuse by a brand-new occupant, ignored while in live hand, auto-resolves once seat leaves.
-- Negative check: brand-new occupant reusing a table_seats.id whose previous occupant exited 40m ago MUST NOT fire!
UPDATE public.table_seats SET joined_at = now() - interval '1 minute' WHERE table_id = sim.t() AND user_id = sim.h();
UPDATE public.lightning_pool_session
   SET exited_at = clock_timestamp() - interval '40 minutes',
       entered_at = clock_timestamp() - interval '50 minutes',
       player_id = '10000000-0000-4000-8000-000000000098',
       state = 'closed', exit_reason = 'stop_playing'
 WHERE player_id = sim.h() AND exited_at IS NULL;
UPDATE public.lightning_pool_slot
   SET closed_at = clock_timestamp() - interval '40 minutes', close_reason = 'pool_session_exited'
 WHERE player_id = sim.h() AND closed_at IS NULL;
SELECT public.fn_lightning_alert_sweep(clock_timestamp()) IS NOT NULL;
SELECT sim.ok(
  (SELECT count(*) FROM public.financial_alerts
    WHERE source = 'lightning_alerts' AND NOT resolved AND context ->> 'check' = 'stranded_anchor_seat') = 0,
  'W8b-reuse brand-new occupant reusing anchor seat_id after prior occupant exited 40m ago is NOT flagged');

-- Now test an actual stranded current occupant (> 7m closed pool for same player_id, entered_at >= joined_at).
UPDATE public.table_seats SET joined_at = now() - interval '20 minutes' WHERE table_id = sim.t() AND user_id = sim.h();
UPDATE public.lightning_pool_session
   SET player_id = sim.h(),
       entered_at = clock_timestamp() - interval '15 minutes',
       exited_at = clock_timestamp() - interval '7 minutes',
       state = 'closed', exit_reason = 'disconnect_expired'
 WHERE anchor_seat_id = (SELECT id FROM public.table_seats WHERE table_id = sim.t() AND user_id = sim.h());
-- While in a live Lightning hand, MUST NOT raise stranded_anchor_seat!
INSERT INTO public.lightning_instance(id, cluster_id, hand_id, state)
VALUES ('80000000-0000-4000-8000-000000000081', sim.c(), '90000000-0000-4000-8000-000000000081', 'dealing');
INSERT INTO public.lightning_hand_player(hand_id, player_id)
VALUES ('90000000-0000-4000-8000-000000000081', sim.h());
SELECT public.fn_lightning_alert_sweep(clock_timestamp()) IS NOT NULL;
SELECT sim.ok(
  (SELECT count(*) FROM public.financial_alerts
    WHERE source = 'lightning_alerts' AND NOT resolved AND context ->> 'check' = 'stranded_anchor_seat') = 0,
  'W8b seat in active Lightning hand is NOT flagged as stranded_anchor_seat');
-- End live hand -> now stranded!
DELETE FROM public.lightning_hand_player; DELETE FROM public.lightning_instance;
SELECT set_config('test.w8b', public.fn_lightning_alert_sweep(clock_timestamp())::text, false);
SELECT sim.ok(CASE sim.mode()
  WHEN 'before' THEN NOT ((current_setting('test.w8b')::jsonb -> 'raised') ? 'stranded_anchor_seat')
  ELSE (current_setting('test.w8b')::jsonb -> 'raised' ->> 'stranded_anchor_seat')::int = 1
    AND EXISTS (SELECT 1 FROM public.financial_alerts
                 WHERE source = 'lightning_alerts' AND NOT resolved
                   AND severity = 'warning' AND context ->> 'check' = 'stranded_anchor_seat')
    AND (SELECT left_at IS NULL FROM public.table_seats WHERE table_id = sim.t() AND user_id = sim.h()) END,
  'W8b stranded_anchor_seat raised observation-only without mutating seat');
-- Clear strand -> Section C auto-resolves!
UPDATE public.table_seats SET left_at = now() WHERE table_id = sim.t() AND user_id = sim.h();
SELECT set_config('test.w8b_res', public.fn_lightning_alert_sweep(clock_timestamp())::text, false);
SELECT sim.ok(sim.mode() = 'before' OR (
  (current_setting('test.w8b_res')::jsonb -> 'resolved' ->> 'stranded_anchor_seat')::int = 1
  AND NOT EXISTS (SELECT 1 FROM public.financial_alerts
                   WHERE source = 'lightning_alerts' AND NOT resolved
                     AND context ->> 'check' = 'stranded_anchor_seat')),
  'W8b stranded_anchor_seat auto-resolves once cleared');

-- W8c: stalled_blind_off (Lightning + Classic) -> raises when >15m stale + active cluster/table,
-- suppressed when a 20m-idle session JUST confirmed hr_blind_off=true (stay_last_tick_at stamped),
-- suppressed when recent hand progress exists, auto-resolves when cleared.
SELECT sim.wave1_reset();
-- Negative check: 20m-idle session that JUST turned hr_blind_off=true via fn_cash_session_set_blind_off MUST NOT fire!
UPDATE public.cash_player_session
   SET opened_at = now() - interval '30 minutes',
       hr_started_at = now() - interval '20 minutes',
       stay_last_tick_at = now() - interval '20 minutes'
 WHERE player_id = sim.h() AND closed_at IS NULL;
UPDATE public.lightning_pool_session SET updated_at = now() - interval '20 minutes'
 WHERE player_id = sim.h() AND exited_at IS NULL;
INSERT INTO public.lightning_hand(hand_id, cluster_id, cluster_epoch, formed_at, settled_at)
VALUES ('90000000-0000-4000-8000-000000000082', sim.c(), 1, now() - interval '2 minutes', now() - interval '2 minutes');
SELECT sim.confirm() IS NOT NULL;
SELECT public.fn_lightning_alert_sweep(clock_timestamp()) IS NOT NULL;
SELECT sim.ok(
  (SELECT count(*) FROM public.financial_alerts
    WHERE source = 'lightning_alerts' AND NOT resolved AND context ->> 'check' = 'stalled_blind_off') = 0,
  'W8c-fresh 20m-idle session that just confirmed blind-off is NOT flagged as stalled_blind_off');

-- Age hero's stay_last_tick_at past 15m, then simulate BOTH a 30s continuity poll
-- (fn_cash_session_evaluate without hand_id) AND pool_session.updated_at flapping
-- on Lightning, plus a non-dealt fn_cash_session_evaluate poll on Classic,
-- immediately BEFORE calling fn_lightning_alert_sweep. Neither may mask the stall!
UPDATE public.cash_player_session
   SET stay_last_tick_at = now() - interval '20 minutes'
 WHERE player_id = sim.h() AND closed_at IS NULL;
UPDATE public.lightning_pool_session SET updated_at = clock_timestamp()
 WHERE player_id = sim.h() AND exited_at IS NULL;
-- Standalone Classic stalled blind-off (cluster_id IS NULL): hr_started_at = 20m ago, hand_history 2m ago.
INSERT INTO public.tables(id, club_id, cluster_id)
VALUES ('30000000-0000-4000-8000-000000000083', 'c0000000-0000-4000-8000-000000000001', NULL);
INSERT INTO public.cash_player_session(player_id, scope_type, scope_id, table_id, cluster_id, baseline,
    opened_at, stay_last_tick_at, hr_engine_ack, hr_hands_required, hr_hands_played, hr_reference_stack, hr_started_at, hr_blind_off)
VALUES ('10000000-0000-4000-8000-000000000083', 'table', '30000000-0000-4000-8000-000000000083',
    '30000000-0000-4000-8000-000000000083', NULL, 25, now() - interval '30 minutes', now() - interval '20 minutes',
    true, 10, 3, 40, now() - interval '20 minutes', true);
INSERT INTO public.table_seats(table_id, user_id, seat_number, stack)
VALUES ('30000000-0000-4000-8000-000000000083', '10000000-0000-4000-8000-000000000083', 1, 40);
INSERT INTO public.hand_history(id, table_id, big_blind, created_at)
VALUES ('90000000-0000-4000-8000-000000000083', '30000000-0000-4000-8000-000000000083', 2, now() - interval '2 minutes');
-- Simulate 30s refreshAnchorContinuity() and non-dealt Classic evaluate polls right before sweep.
SELECT public.fn_cash_session_evaluate(sim.t(),
  jsonb_build_array(jsonb_build_object('user_id', sim.h(), 'active', false, 'stack', 40))) IS NOT NULL;
SELECT public.fn_cash_session_evaluate('30000000-0000-4000-8000-000000000083',
  jsonb_build_array(jsonb_build_object('user_id', '10000000-0000-4000-8000-000000000083', 'active', false, 'stack', 40))) IS NOT NULL;
SELECT set_config('test.w8c', public.fn_lightning_alert_sweep(clock_timestamp())::text, false);
SELECT sim.ok(CASE sim.mode()
  WHEN 'before' THEN NOT ((current_setting('test.w8c')::jsonb -> 'raised') ? 'stalled_blind_off')
  ELSE (current_setting('test.w8c')::jsonb -> 'raised' ->> 'stalled_blind_off')::int = 2
    AND (SELECT count(*) FROM public.financial_alerts
          WHERE source = 'lightning_alerts' AND NOT resolved AND context ->> 'check' = 'stalled_blind_off') = 2
    AND (SELECT hr_hands_played = 3 FROM public.cash_player_session WHERE player_id = sim.h() AND closed_at IS NULL) END,
  'W8c stalled_blind_off raises for both Lightning and standalone Classic despite continuity polls and pool_session flapping');
-- Another no-op evaluate poll MUST NOT cause Section C to auto-resolve either open alert!
SELECT public.fn_cash_session_evaluate(sim.t(),
  jsonb_build_array(jsonb_build_object('user_id', sim.h(), 'active', false, 'stack', 40))) IS NOT NULL;
SELECT public.fn_cash_session_evaluate('30000000-0000-4000-8000-000000000083',
  jsonb_build_array(jsonb_build_object('user_id', '10000000-0000-4000-8000-000000000083', 'active', false, 'stack', 40))) IS NOT NULL;
SELECT set_config('test.w8c_still_open', public.fn_lightning_alert_sweep(clock_timestamp())::text, false);
SELECT sim.ok(sim.mode() = 'before' OR (
  (current_setting('test.w8c_still_open')::jsonb -> 'resolved' ->> 'stalled_blind_off')::int = 0
  AND (SELECT count(*) FROM public.financial_alerts
        WHERE source = 'lightning_alerts' AND NOT resolved AND context ->> 'check' = 'stalled_blind_off') = 2),
  'W8c no-op continuity polls do NOT falsely auto-resolve open stalled_blind_off alerts');
-- Progress hero's last hand ref to the recent settled hand, complete Classic blind-off -> both auto-resolve!
UPDATE public.cash_player_session SET hr_last_hand_ref = '90000000-0000-4000-8000-000000000082'
 WHERE player_id = sim.h() AND closed_at IS NULL;
UPDATE public.cash_player_session SET hr_completed = true
 WHERE player_id = '10000000-0000-4000-8000-000000000083' AND closed_at IS NULL;
SELECT set_config('test.w8c_res', public.fn_lightning_alert_sweep(clock_timestamp())::text, false);
SELECT sim.ok(sim.mode() = 'before' OR (
  (current_setting('test.w8c_res')::jsonb -> 'resolved' ->> 'stalled_blind_off')::int = 2
  AND NOT EXISTS (SELECT 1 FROM public.financial_alerts
                   WHERE source = 'lightning_alerts' AND NOT resolved
                     AND context ->> 'check' = 'stalled_blind_off')),
  'W8c stalled_blind_off auto-resolves on hand progress or completion');

-- W8d: stuck_leave_pending (> 5m leave_pending, no active physical or Lightning hand).
SELECT sim.wave1_reset();
INSERT INTO public.tables(id, club_id, cluster_id)
VALUES ('30000000-0000-4000-8000-000000000084', 'c0000000-0000-4000-8000-000000000001', NULL);
INSERT INTO public.table_seats(table_id, user_id, seat_number, stack, leave_pending, occupancy_id, joined_at)
VALUES ('30000000-0000-4000-8000-000000000084', '10000000-0000-4000-8000-000000000084', 1, 40, true,
    '50000000-0000-4000-8000-000000000084', now() - interval '20 minutes');
INSERT INTO public.seat_departure_requests(occupancy_id, user_id, table_id, seat_number, leave_mode, created_at)
VALUES ('50000000-0000-4000-8000-000000000084', '10000000-0000-4000-8000-000000000084',
    '30000000-0000-4000-8000-000000000084', 1, 'voluntary', now() - interval '8 minutes');
-- While an active physical hand exists in hand_state_snapshots, MUST NOT raise!
INSERT INTO public.hand_state_snapshots(table_id, is_complete)
VALUES ('30000000-0000-4000-8000-000000000084', false);
SELECT public.fn_lightning_alert_sweep(clock_timestamp()) IS NOT NULL;
SELECT sim.ok(
  (SELECT count(*) FROM public.financial_alerts
    WHERE source = 'lightning_alerts' AND NOT resolved AND context ->> 'check' = 'stuck_leave_pending') = 0,
  'W8d seat in active physical hand is NOT flagged as stuck_leave_pending');
-- Complete the physical hand -> now stuck_leave_pending raises!
UPDATE public.hand_state_snapshots SET is_complete = true WHERE table_id = '30000000-0000-4000-8000-000000000084';
SELECT set_config('test.w8d', public.fn_lightning_alert_sweep(clock_timestamp())::text, false);
SELECT sim.ok(CASE sim.mode()
  WHEN 'before' THEN NOT ((current_setting('test.w8d')::jsonb -> 'raised') ? 'stuck_leave_pending')
  ELSE (current_setting('test.w8d')::jsonb -> 'raised' ->> 'stuck_leave_pending')::int = 1
    AND (SELECT leave_pending AND left_at IS NULL FROM public.table_seats WHERE occupancy_id = '50000000-0000-4000-8000-000000000084') END,
  'W8d stuck_leave_pending raised observation-only once physical hand completes');
-- Seat leaves -> auto-resolves!
UPDATE public.table_seats SET left_at = now() WHERE occupancy_id = '50000000-0000-4000-8000-000000000084';
SELECT set_config('test.w8d_res', public.fn_lightning_alert_sweep(clock_timestamp())::text, false);
SELECT sim.ok(sim.mode() = 'before' OR (
  (current_setting('test.w8d_res')::jsonb -> 'resolved' ->> 'stuck_leave_pending')::int = 1
  AND NOT EXISTS (SELECT 1 FROM public.financial_alerts
                   WHERE source = 'lightning_alerts' AND NOT resolved
                     AND context ->> 'check' = 'stuck_leave_pending')),
  'W8d stuck_leave_pending auto-resolves once seat leaves');
SELECT CASE sim.mode() WHEN 'before' THEN 'W8 STRAND REPRODUCED' ELSE 'W8 COMPLETES' END;

-- ===========================================================================
-- W9. fn_cash_game_lobby READ-ONLY SEAT STATUS ENRICHMENT & ZERO DUPLICATES
-- ===========================================================================
SELECT sim.wave1_reset();
-- Seat 1 (hero): confirmed blind-off with 7 H&R hands remaining + historical closed session row (must NOT duplicate!).
UPDATE public.cash_player_session SET hr_blind_off = true WHERE player_id = sim.h() AND closed_at IS NULL;
INSERT INTO public.cash_player_session(player_id, scope_type, scope_id, table_id, cluster_id, baseline, opened_at, closed_at, hr_blind_off)
VALUES (sim.h(), 'table', sim.t(), sim.t(), sim.c(), 25, now() - interval '2 hours', now() - interval '1 hour', false);
-- Seat 2: leave_pending = true + 10 Big Win hands remaining (hr_hands_required = 0, hr_big_win_required = 10).
UPDATE public.table_seats SET leave_pending = true
 WHERE table_id = sim.t() AND user_id = '10000000-0000-4000-8000-000000000002';
UPDATE public.cash_player_session SET hr_big_win_required = 10, hr_big_win_played = 0
 WHERE player_id = '10000000-0000-4000-8000-000000000002' AND closed_at IS NULL;
-- Seat 3: NO open cash_player_session (closed) -> defaults to hr_blind_off=false, hr_hands_remaining=0.
UPDATE public.cash_player_session SET closed_at = now()
 WHERE player_id = '10000000-0000-4000-8000-000000000003' AND closed_at IS NULL;
SELECT set_config('test.w9_seats', (public.fn_cash_game_lobby(sim.c()) -> 'tables' -> 0 -> 'seats')::text, false);
SELECT sim.ok(jsonb_array_length(current_setting('test.w9_seats')::jsonb) = 6,
  'W9 lobby returns exact 6 seats with zero duplicate rows');
SELECT sim.ok(CASE sim.mode()
  WHEN 'before' THEN NOT ((current_setting('test.w9_seats')::jsonb -> 0) ? 'hr_blind_off')
    AND NOT ((current_setting('test.w9_seats')::jsonb -> 0) ? 'hr_hands_remaining')
    AND NOT ((current_setting('test.w9_seats')::jsonb -> 0) ? 'leave_pending')
  ELSE (current_setting('test.w9_seats')::jsonb -> 0) @> '{"seat_number":1,"leave_pending":false,"hr_blind_off":true,"hr_hands_remaining":7}'
    AND (current_setting('test.w9_seats')::jsonb -> 1) @> '{"seat_number":2,"leave_pending":true,"hr_blind_off":false,"hr_hands_remaining":10}'
    AND (current_setting('test.w9_seats')::jsonb -> 2) @> '{"seat_number":3,"leave_pending":false,"hr_blind_off":false,"hr_hands_remaining":0}' END,
  'W9 lobby seat enrichment exact values');
SELECT CASE sim.mode() WHEN 'before' THEN 'W9 STRAND REPRODUCED' ELSE 'W9 COMPLETES' END;

-- ===========================================================================
-- W10. EXACT ACLs AND SECURITY DEFINER POSTURE ON ALL 10 MODIFIED FUNCTIONS
-- ===========================================================================
SELECT sim.ok(sim.mode() = 'before' OR (
  -- 9 internal functions: service_role ONLY
  has_function_privilege('service_role', 'public.fn_lightning_player_legality(uuid,timestamptz,uuid[],jsonb)', 'EXECUTE')
  AND NOT has_function_privilege('anon', 'public.fn_lightning_player_legality(uuid,timestamptz,uuid[],jsonb)', 'EXECUTE')
  AND NOT has_function_privilege('authenticated', 'public.fn_lightning_player_legality(uuid,timestamptz,uuid[],jsonb)', 'EXECUTE')
  AND NOT (SELECT prosecdef FROM pg_proc WHERE oid = 'public.fn_lightning_player_legality(uuid,timestamptz,uuid[],jsonb)'::regprocedure)

  AND has_function_privilege('service_role', 'public.fn_lightning_form_hand(uuid,uuid[],smallint,smallint,uuid,interval,interval,timestamptz,text,uuid,jsonb)', 'EXECUTE')
  AND NOT has_function_privilege('anon', 'public.fn_lightning_form_hand(uuid,uuid[],smallint,smallint,uuid,interval,interval,timestamptz,text,uuid,jsonb)', 'EXECUTE')
  AND NOT has_function_privilege('authenticated', 'public.fn_lightning_form_hand(uuid,uuid[],smallint,smallint,uuid,interval,interval,timestamptz,text,uuid,jsonb)', 'EXECUTE')
  AND NOT (SELECT prosecdef FROM pg_proc WHERE oid = 'public.fn_lightning_form_hand(uuid,uuid[],smallint,smallint,uuid,interval,interval,timestamptz,text,uuid,jsonb)'::regprocedure)

  AND has_function_privilege('service_role', 'public.fn_lightning_instance_begin_dealing(uuid,interval,timestamptz)', 'EXECUTE')
  AND NOT has_function_privilege('anon', 'public.fn_lightning_instance_begin_dealing(uuid,interval,timestamptz)', 'EXECUTE')
  AND NOT has_function_privilege('authenticated', 'public.fn_lightning_instance_begin_dealing(uuid,interval,timestamptz)', 'EXECUTE')
  AND NOT (SELECT prosecdef FROM pg_proc WHERE oid = 'public.fn_lightning_instance_begin_dealing(uuid,interval,timestamptz)'::regprocedure)

  AND has_function_privilege('service_role', 'public.fn_lightning_pool_enter(uuid,timestamptz)', 'EXECUTE')
  AND NOT has_function_privilege('anon', 'public.fn_lightning_pool_enter(uuid,timestamptz)', 'EXECUTE')
  AND NOT has_function_privilege('authenticated', 'public.fn_lightning_pool_enter(uuid,timestamptz)', 'EXECUTE')
  AND NOT (SELECT prosecdef FROM pg_proc WHERE oid = 'public.fn_lightning_pool_enter(uuid,timestamptz)'::regprocedure)

  AND has_function_privilege('service_role', 'public.fn_lightning_blind_off_waive(uuid,uuid,uuid,text)', 'EXECUTE')
  AND NOT has_function_privilege('anon', 'public.fn_lightning_blind_off_waive(uuid,uuid,uuid,text)', 'EXECUTE')
  AND NOT has_function_privilege('authenticated', 'public.fn_lightning_blind_off_waive(uuid,uuid,uuid,text)', 'EXECUTE')
  AND (SELECT prosecdef FROM pg_proc WHERE oid = 'public.fn_lightning_blind_off_waive(uuid,uuid,uuid,text)'::regprocedure)

  AND has_function_privilege('service_role', 'public.fn_lightning_reap_expired_disconnects(uuid,timestamptz,integer)', 'EXECUTE')
  AND NOT has_function_privilege('anon', 'public.fn_lightning_reap_expired_disconnects(uuid,timestamptz,integer)', 'EXECUTE')
  AND NOT has_function_privilege('authenticated', 'public.fn_lightning_reap_expired_disconnects(uuid,timestamptz,integer)', 'EXECUTE')
  AND NOT (SELECT prosecdef FROM pg_proc WHERE oid = 'public.fn_lightning_reap_expired_disconnects(uuid,timestamptz,integer)'::regprocedure)

  AND has_function_privilege('service_role', 'public.fn_cash_session_set_blind_off(uuid,uuid,boolean)', 'EXECUTE')
  AND NOT has_function_privilege('anon', 'public.fn_cash_session_set_blind_off(uuid,uuid,boolean)', 'EXECUTE')
  AND NOT has_function_privilege('authenticated', 'public.fn_cash_session_set_blind_off(uuid,uuid,boolean)', 'EXECUTE')
  AND (SELECT prosecdef FROM pg_proc WHERE oid = 'public.fn_cash_session_set_blind_off(uuid,uuid,boolean)'::regprocedure)

  AND has_function_privilege('service_role', 'public.fn_cash_session_evaluate(uuid,jsonb)', 'EXECUTE')
  AND NOT has_function_privilege('anon', 'public.fn_cash_session_evaluate(uuid,jsonb)', 'EXECUTE')
  AND NOT has_function_privilege('authenticated', 'public.fn_cash_session_evaluate(uuid,jsonb)', 'EXECUTE')
  AND (SELECT prosecdef FROM pg_proc WHERE oid = 'public.fn_cash_session_evaluate(uuid,jsonb)'::regprocedure)

  AND has_function_privilege('service_role', 'public.fn_lightning_alert_sweep(timestamptz)', 'EXECUTE')
  AND NOT has_function_privilege('anon', 'public.fn_lightning_alert_sweep(timestamptz)', 'EXECUTE')
  AND NOT has_function_privilege('authenticated', 'public.fn_lightning_alert_sweep(timestamptz)', 'EXECUTE')
  AND (SELECT prosecdef FROM pg_proc WHERE oid = 'public.fn_lightning_alert_sweep(timestamptz)'::regprocedure)

  -- Lobby reader: authenticated + service_role ONLY (never anon), SECURITY DEFINER
  AND has_function_privilege('authenticated', 'public.fn_cash_game_lobby(uuid)', 'EXECUTE')
  AND has_function_privilege('service_role', 'public.fn_cash_game_lobby(uuid)', 'EXECUTE')
  AND NOT has_function_privilege('anon', 'public.fn_cash_game_lobby(uuid)', 'EXECUTE')
  AND (SELECT prosecdef FROM pg_proc WHERE oid = 'public.fn_cash_game_lobby(uuid)'::regprocedure)
), 'W10 exact ACLs and SECURITY DEFINER posture preserved on all 10 functions');

SELECT 'LIGHTNING_WAVE1_POSTGRES_PASS ' || sim.mode();

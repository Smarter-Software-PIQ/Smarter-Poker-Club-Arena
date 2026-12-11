-- Cases for 20261211142826_a_player_notice_that_fails_keeps_a_durable_receipt.
-- Every DO block is its own committed transaction, as a real payment is.
\set ON_ERROR_STOP on
SET client_min_messages = error;

-- 1. A paid place with a healthy notice: one notice under the stable id, no receipt.
DO $c$
DECLARE o uuid := gen_random_uuid();
BEGIN
  INSERT INTO tournament_obligations(id,tournament_id,user_id,kind,place,amount_paid,settled_at)
  VALUES (o,'22222222-0000-0000-0000-000000000001','cccccccc-0000-0000-0000-000000000003','place',3,120,now());
  ASSERT (SELECT count(*) FROM notifications
           WHERE id = smarter_private.notification_producer_id('tournament-cash', o::text)
             AND type='tournament_cash' AND title='You Finished 3th') = 1, 'case 1: notice under stable id';
  ASSERT NOT EXISTS (SELECT 1 FROM smarter_private.notification_producer_receipts), 'case 1: no receipt on success';
END $c$;

-- 2. THE DEFECT: the notice insert fails. Before, the payment committed and
--    nothing at all recorded that a notice was owed. Now the payment still
--    commits and a durable receipt plus a fleet-addressed alert commit with it.
SET test.notice_fault = 'fail:tournament_cash';
INSERT INTO tournament_obligations(id,tournament_id,user_id,kind,place,amount_paid,settled_at)
VALUES ('33333333-0000-0000-0000-000000000002','22222222-0000-0000-0000-000000000001','cccccccc-0000-0000-0000-000000000003','place',1,500,now());
RESET test.notice_fault;
DO $c$
DECLARE v uuid := smarter_private.notification_producer_id('tournament-cash','33333333-0000-0000-0000-000000000002');
BEGIN
  ASSERT EXISTS (SELECT 1 FROM tournament_obligations WHERE id='33333333-0000-0000-0000-000000000002'), 'case 2: payment kept';
  ASSERT NOT EXISTS (SELECT 1 FROM notifications WHERE id=v), 'case 2: notice was not written';
  ASSERT (SELECT state='failed' AND attempts=1 AND last_sqlstate='22023'
                 AND recipient_user_id='cccccccc-0000-0000-0000-000000000003'
                 AND notice->>'title'='You Won The Tournament'
                 AND notice->'data'->>'obligation_id'='33333333-0000-0000-0000-000000000002'
            FROM smarter_private.notification_producer_receipts WHERE notification_id=v), 'case 2: failed receipt holds the owed notice';
  ASSERT (SELECT status='firing' AND payload->>'target_task_id'='01a09b86-5ba8-7290-8657-1041f13dd3ca'
                 AND payload->>'producer'='tournament-cash'
            FROM operational_alert_events WHERE source='notification-producers' AND event_key='notice-failed:'||v), 'case 2: alert addressed to the fleet';
END $c$;

-- 3. The explicit delivery writes the owed notice once, under the same id,
--    and resolves only that alert. A second call is a replay.
DO $c$
DECLARE v uuid := smarter_private.notification_producer_id('tournament-cash','33333333-0000-0000-0000-000000000002'); r jsonb;
BEGIN
  r := public.fn_notification_producer_redeliver(v);
  ASSERT r->>'ok'='true' AND r->>'replayed'='false', 'case 3: delivered '||r::text;
  r := public.fn_notification_producer_redeliver(v);
  ASSERT r->>'ok'='true' AND r->>'replayed'='true', 'case 3: replay '||r::text;
  ASSERT (SELECT count(*) FROM notifications WHERE id=v AND user_id='cccccccc-0000-0000-0000-000000000003'
             AND title='You Won The Tournament' AND (data->>'delayed_notice')::boolean
             AND link='/hub/club-arena/tournaments/22222222-0000-0000-0000-000000000001') = 1, 'case 3: one notice';
  ASSERT (SELECT state='delivered' AND delivered_at IS NOT NULL FROM smarter_private.notification_producer_receipts WHERE notification_id=v), 'case 3: receipt delivered';
  ASSERT (SELECT status FROM operational_alert_events WHERE event_key='notice-failed:'||v)='resolved', 'case 3: alert resolved';
  -- The original evidence stays on the alert.
  ASSERT (SELECT payload->>'sqlstate' FROM operational_alert_events WHERE event_key='notice-failed:'||v)='22023', 'case 3: evidence kept';
END $c$;

-- 4. A BEFORE trigger that drops the notice without an error is a failure too.
SET test.notice_fault = 'drop:tournament_cash';
INSERT INTO tournament_obligations(id,tournament_id,user_id,kind,place,amount_paid,settled_at)
VALUES ('33333333-0000-0000-0000-000000000004','22222222-0000-0000-0000-000000000001','cccccccc-0000-0000-0000-000000000003','place',2,250,now());
DO $c$
DECLARE v uuid := smarter_private.notification_producer_id('tournament-cash','33333333-0000-0000-0000-000000000004'); r jsonb;
BEGIN
  ASSERT (SELECT state='failed' AND last_error='tournament_cash_notice_not_stored'
            FROM smarter_private.notification_producer_receipts WHERE notification_id=v), 'case 4: silent drop recorded';
  -- Delivery while the cause is still present fails and says so; the receipt stays failed.
  r := public.fn_notification_producer_redeliver(v);
  ASSERT r->>'ok'='false' AND r->>'reason'='notice_not_written', 'case 4: refused while broken '||r::text;
  ASSERT (SELECT state='failed' AND attempts=2 FROM smarter_private.notification_producer_receipts WHERE notification_id=v), 'case 4: still failed';
END $c$;
RESET test.notice_fault;
DO $c$
DECLARE v uuid := smarter_private.notification_producer_id('tournament-cash','33333333-0000-0000-0000-000000000004');
BEGIN
  ASSERT public.fn_notification_producer_redeliver(v)->>'ok'='true', 'case 4: delivered after the fix';
END $c$;

-- 5. A notice that already exists under the stable id is never a failure.
DO $c$
DECLARE o uuid := '33333333-0000-0000-0000-000000000005';
        v uuid := smarter_private.notification_producer_id('tournament-cash','33333333-0000-0000-0000-000000000005');
BEGIN
  INSERT INTO notifications(id,user_id,type,title,data) VALUES (v,'cccccccc-0000-0000-0000-000000000003','tournament_cash','Earlier','{}');
  INSERT INTO tournament_obligations(id,tournament_id,user_id,kind,place,amount_paid,settled_at)
  VALUES (o,'22222222-0000-0000-0000-000000000001','cccccccc-0000-0000-0000-000000000003','place',4,90,now());
  ASSERT (SELECT count(*) FROM notifications WHERE id=v)=1, 'case 5: one notice';
  ASSERT NOT EXISTS (SELECT 1 FROM smarter_private.notification_producer_receipts WHERE notification_id=v), 'case 5: no false failure';
END $c$;

-- 6. If even the receipt cannot be written, the payment still commits.
ALTER TABLE smarter_private.notification_producer_receipts
  ADD CONSTRAINT test_block_receipts CHECK (producer <> 'tournament-cash') NOT VALID;
SET test.notice_fault = 'fail:tournament_cash';
INSERT INTO tournament_obligations(id,tournament_id,user_id,kind,place,amount_paid,settled_at)
VALUES ('33333333-0000-0000-0000-000000000006','22222222-0000-0000-0000-000000000001','cccccccc-0000-0000-0000-000000000003','place',5,60,now());
RESET test.notice_fault;
ALTER TABLE smarter_private.notification_producer_receipts DROP CONSTRAINT test_block_receipts;
DO $c$ BEGIN
  ASSERT EXISTS (SELECT 1 FROM tournament_obligations WHERE id='33333333-0000-0000-0000-000000000006'), 'case 6: payment kept';
END $c$;

-- 7. Satellite seat award: the seat stays, the owed notice keeps a receipt.
SET test.notice_fault = 'fail:tournament_cash';
INSERT INTO tournament_satellite_awards(tournament_id,user_id,delivery_kind,place,amount)
VALUES ('22222222-0000-0000-0000-000000000002','dddddddd-0000-0000-0000-000000000004','seat',1,100);
RESET test.notice_fault;
DO $c$
DECLARE v uuid := smarter_private.notification_producer_id('satellite-seat',
  'satellite_seat:22222222-0000-0000-0000-000000000002:dddddddd-0000-0000-0000-000000000004');
BEGIN
  ASSERT (SELECT count(*) FROM tournament_satellite_awards WHERE user_id='dddddddd-0000-0000-0000-000000000004')=1, 'case 7: award kept';
  ASSERT (SELECT notice->>'title' FROM smarter_private.notification_producer_receipts WHERE notification_id=v)='You Won A Seat Into Sunday Major', 'case 7: receipt';
  ASSERT public.fn_notification_producer_redeliver(v)->>'ok'='true', 'case 7: delivered';
  ASSERT (SELECT data->>'notice_key' FROM notifications WHERE id=v)='satellite_seat:22222222-0000-0000-0000-000000000002:dddddddd-0000-0000-0000-000000000004', 'case 7: dedupe key kept';
END $c$;
-- A second award for the same seat finds the delivered notice: still one.
INSERT INTO tournament_satellite_awards(tournament_id,user_id,delivery_kind,place,amount)
VALUES ('22222222-0000-0000-0000-000000000002','dddddddd-0000-0000-0000-000000000004','seat',1,100);
DO $c$ BEGIN
  ASSERT (SELECT count(*) FROM notifications WHERE user_id='dddddddd-0000-0000-0000-000000000004' AND type='tournament_cash')=1, 'case 7: no duplicate';
END $c$;

-- 8. Ticket received: the ticket stays, the notice keeps a receipt.
SET test.notice_fault = 'fail:ticket_received';
INSERT INTO tournament_tickets(id,club_id,issued_by,holder_id,value)
VALUES ('44444444-0000-0000-0000-000000000008','11111111-1111-1111-1111-111111111111','bbbbbbbb-0000-0000-0000-000000000002','cccccccc-0000-0000-0000-000000000003',35);
RESET test.notice_fault;
DO $c$
DECLARE v uuid := smarter_private.notification_producer_id('ticket-received','44444444-0000-0000-0000-000000000008');
BEGIN
  ASSERT EXISTS (SELECT 1 FROM tournament_tickets WHERE id='44444444-0000-0000-0000-000000000008'), 'case 8: ticket kept';
  ASSERT (SELECT notice->>'message' LIKE 'AgentAl Sent You A 35.00 Chip Ticket In Kings Club.%'
                 AND notice->>'actor_id'='bbbbbbbb-0000-0000-0000-000000000002'
            FROM smarter_private.notification_producer_receipts WHERE notification_id=v), 'case 8: receipt';
  ASSERT public.fn_notification_producer_redeliver(v)->>'ok'='true', 'case 8: delivered';
  ASSERT (SELECT actor_id FROM notifications WHERE id=v)='bbbbbbbb-0000-0000-0000-000000000002', 'case 8: actor kept';
END $c$;

-- 9. Ticket taken back. Before, the kept reason row was read as proof the
--    holder was told, so a failed notice was lost for good. Now it keeps a
--    receipt, and a replay of the same request neither duplicates nor hides it.
SELECT set_config('request.jwt.claim.sub','bbbbbbbb-0000-0000-0000-000000000002', false);
SET test.notice_fault = 'fail:ticket_cancelled';
DO $c$
DECLARE r jsonb;
BEGIN
  r := public.fn_cashier_cancel_ticket_with_reason('44444444-0000-0000-0000-000000000008','Sent By Mistake');
  ASSERT r->>'success'='true', 'case 9: take-back succeeds '||r::text;
END $c$;
RESET test.notice_fault;
DO $c$
DECLARE r jsonb; v uuid := smarter_private.notification_producer_id('ticket-cancelled','44444444-0000-0000-0000-000000000008');
BEGIN
  r := public.fn_cashier_cancel_ticket_with_reason('44444444-0000-0000-0000-000000000008','Sent By Mistake');
  ASSERT r->>'success'='true', 'case 9: replay '||r::text;
  ASSERT (SELECT count(*) FROM ca_ticket_cancel_reasons WHERE ticket_id='44444444-0000-0000-0000-000000000008')=1, 'case 9: reason kept once';
  ASSERT (SELECT state='failed' AND attempts=1 AND notice->>'message' LIKE '%Reason: Sent By Mistake'
            FROM smarter_private.notification_producer_receipts WHERE notification_id=v), 'case 9: receipt kept through replay';
  ASSERT public.fn_notification_producer_redeliver(v)->>'ok'='true', 'case 9: delivered';
  ASSERT (SELECT count(*) FROM notifications WHERE type='ticket_cancelled')=1, 'case 9: one notice';
END $c$;
SELECT set_config('request.jwt.claim.sub','', false);

-- 10. Achievement: the unlock stays, the notice keeps a receipt.
SET test.notice_fault = 'fail:achievement';
INSERT INTO training_user_achievements(user_id,achievement_id,unlocked_at)
VALUES ('cccccccc-0000-0000-0000-000000000003','hands_100',now());
RESET test.notice_fault;
DO $c$
DECLARE v uuid := smarter_private.notification_producer_id('achievement','cccccccc-0000-0000-0000-000000000003:hands_100');
BEGIN
  ASSERT EXISTS (SELECT 1 FROM training_user_achievements WHERE achievement_id='hands_100'), 'case 10: unlock kept';
  ASSERT (SELECT notice->>'message' FROM smarter_private.notification_producer_receipts WHERE notification_id=v)='Hundred Hands', 'case 10: receipt';
  ASSERT public.fn_notification_producer_redeliver(v)->>'ok'='true', 'case 10: delivered';
END $c$;
-- A healthy unlock writes its notice and no receipt.
INSERT INTO training_user_achievements(user_id,achievement_id,unlocked_at)
VALUES ('cccccccc-0000-0000-0000-000000000003','streak_30',now());
DO $c$ BEGIN
  ASSERT EXISTS (SELECT 1 FROM notifications WHERE id=smarter_private.notification_producer_id('achievement','cccccccc-0000-0000-0000-000000000003:streak_30')), 'case 10: healthy notice';
  ASSERT NOT EXISTS (SELECT 1 FROM smarter_private.notification_producer_receipts WHERE producer='achievement' AND state='failed'), 'case 10: nothing failed';
END $c$;

-- 11. Browser roles cannot read receipts or call either function.
DO $c$ BEGIN
  ASSERT NOT has_function_privilege('authenticated','public.fn_notification_producer_redeliver(uuid)','EXECUTE'), 'case 11: redeliver';
  ASSERT NOT has_function_privilege('anon','public.fn_notification_producer_redeliver(uuid)','EXECUTE'), 'case 11: redeliver anon';
  ASSERT NOT has_function_privilege('authenticated','smarter_private.notification_producer_failed(text,text,jsonb,text,text)','EXECUTE'), 'case 11: failed';
  ASSERT NOT has_table_privilege('authenticated','smarter_private.notification_producer_receipts','SELECT'), 'case 11: table';
  ASSERT has_function_privilege('authenticated','public.fn_cashier_cancel_ticket_with_reason(uuid,text)','EXECUTE'), 'case 11: cancel stays callable';
  ASSERT has_function_privilege('service_role','public.fn_notification_producer_redeliver(uuid)','EXECUTE'), 'case 11: service';
END $c$;

SELECT 'ALL_NOTIFICATION_PRODUCER_CASES_PASSED';

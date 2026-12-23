-- One notice per Plinko game at each stage, whether the balls are dropped one
-- at a time or all together. Run by tests/unit/plinkoOnePromoNotice.pg.test.ts.
\set ON_ERROR_STOP on
CREATE TRIGGER grant_notice AFTER INSERT OR UPDATE OF closed_at ON ca_promo_play_through_grants FOR EACH ROW EXECUTE FUNCTION fn_ca_promo_grant_notice();
CREATE TRIGGER earned_notice AFTER UPDATE OF unlocked_at ON ca_promo_profit_gates FOR EACH ROW EXECUTE FUNCTION fn_ca_promo_profit_earned_notice();
CREATE FUNCTION pg_temp.expect(label text,actual text,wanted text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN IF actual IS DISTINCT FROM wanted THEN RAISE EXCEPTION '%: got [%] wanted [%]',label,actual,wanted; END IF; RAISE NOTICE 'ok %',label; END $$;
CREATE FUNCTION pg_temp.game(who uuid,balls integer,each numeric) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE a uuid:=gen_random_uuid(); BEGIN
 INSERT INTO wheel_bonus_awards VALUES(a,who,'union');
 INSERT INTO wheel_plinko_sessions(award_id,user_id,club_id,commit_id,sealed_result) VALUES(a,who,'00000000-0000-0000-0000-0000000000c1',gen_random_uuid(),
  jsonb_build_object('payout_chips',balls*each,'drops',(SELECT jsonb_agg(jsonb_build_object('payout_chips',each)) FROM generate_series(1,balls))));
 RETURN a; END $$;
CREATE FUNCTION pg_temp.said(who uuid) RETURNS text LANGUAGE sql AS $$ SELECT COALESCE(string_agg(title||' | '||message,' // ' ORDER BY created_at,title),'nothing') FROM notifications WHERE user_id=who $$;
INSERT INTO profiles VALUES('00000000-0000-0000-0000-000000000001',false),('00000000-0000-0000-0000-000000000002',false),('00000000-0000-0000-0000-000000000003',true),('00000000-0000-0000-0000-000000000004',false);
DO $$
DECLARE one uuid:='00000000-0000-0000-0000-000000000001';two uuid:='00000000-0000-0000-0000-000000000002';horse uuid:='00000000-0000-0000-0000-000000000003';plain uuid:='00000000-0000-0000-0000-000000000004';a uuid;b uuid;h uuid;last_request uuid:=gen_random_uuid();r jsonb;
BEGIN
 -- A hundred balls, one at a time.
 PERFORM set_config('test.user',one::text,true); a:=pg_temp.game(one,100,0.02);
 FOR i IN 1..99 LOOP PERFORM fn_wheel_plinko_release(a,gen_random_uuid(),false); END LOOP;
 PERFORM pg_temp.expect('nothing is sent before the last ball',pg_temp.said(one),'nothing');
 r:=fn_wheel_plinko_release(a,last_request,false);
 PERFORM pg_temp.expect('the game is complete',r->>'complete','true');
 PERFORM pg_temp.expect('one notice for one hundred balls',pg_temp.said(one),'Promo Chips Received | You Got 2 Free Chips From Plinko. Pay 8 In Fees To Cash Them Out, Plus Anything You Win With Them.');
 PERFORM fn_wheel_plinko_release(a,last_request,false); PERFORM fn_wheel_plinko_release(a,gen_random_uuid(),true);
 PERFORM pg_temp.expect('a replay sends nothing more',(SELECT count(*)::text FROM notifications WHERE user_id=one),'1');
 PERFORM pg_temp.expect('every ball keeps its milestone',(SELECT count(*)::text FROM ca_promo_notice_milestones WHERE milestone='received' AND notification_id IS NULL),'100');
 -- Some one at a time, then the rest together.
 PERFORM set_config('test.user',two::text,true); b:=pg_temp.game(two,50,0.03);
 PERFORM fn_wheel_plinko_release(b,gen_random_uuid(),false); PERFORM fn_wheel_plinko_release(b,gen_random_uuid(),false); PERFORM fn_wheel_plinko_release(b,gen_random_uuid(),true);
 PERFORM pg_temp.expect('drop all carries the whole game',pg_temp.said(two),'Promo Chips Received | You Got 1.50 Free Chips From Plinko. Pay 6 In Fees To Cash Them Out, Plus Anything You Win With Them.');
 -- A game that wins nothing on its last ball still ends with its total.
 DELETE FROM notifications WHERE user_id=two; b:=pg_temp.game(two,2,0.50);
 UPDATE wheel_plinko_sessions SET sealed_result=jsonb_build_object('payout_chips',0.50,'drops','[{"payout_chips":0.50},{"payout_chips":0}]'::jsonb) WHERE award_id=b;
 PERFORM fn_wheel_plinko_release(b,gen_random_uuid(),false); PERFORM fn_wheel_plinko_release(b,gen_random_uuid(),false);
 PERFORM pg_temp.expect('an empty last ball still reports the game',pg_temp.said(two),'Promo Chips Received | You Got 0.50 Free Chips From Plinko. Pay 2 In Fees To Cash Them Out, Plus Anything You Win With Them.');
 -- Winnings, unlock one ball, then the rest at once.
 DELETE FROM notifications; PERFORM set_config('test.user',one::text,true);
 INSERT INTO ca_promo_profit_gates SELECT id,NULL FROM fn_ca_promo_plinko_grants(a); UPDATE ca_promo_profit_gates SET unlocked_at=now();
 PERFORM pg_temp.expect('winnings of a ball send nothing',pg_temp.said(one),'nothing');
 UPDATE ca_promo_play_through_grants SET closed_at=now(),close_reason='met',remaining=0 WHERE id=(SELECT id FROM fn_ca_promo_plinko_grants(a) LIMIT 1);
 PERFORM pg_temp.expect('one unlocked ball sends nothing',pg_temp.said(one),'nothing');
 UPDATE ca_promo_play_through_grants SET closed_at=now(),close_reason='met',remaining=0 WHERE closed_at IS NULL AND user_id=one AND id<>(SELECT id FROM ca_promo_play_through_grants WHERE closed_at IS NULL AND user_id=one ORDER BY granted_at DESC LIMIT 1);
 PERFORM pg_temp.expect('ninety-nine unlocked balls send nothing',pg_temp.said(one),'nothing');
 UPDATE ca_promo_play_through_grants SET closed_at=now(),close_reason='busted',remaining=0 WHERE closed_at IS NULL AND user_id=one;
 PERFORM pg_temp.expect('the last ball ends it with what was unlocked',pg_temp.said(one),'Your Free Chips Are Unlocked | 1.98 Free Chips From Plinko Are Now Unlocked.');
 -- Expiry.
 DELETE FROM notifications; PERFORM set_config('test.user',two::text,true); b:=pg_temp.game(two,40,0.05); PERFORM fn_wheel_plinko_release(b,gen_random_uuid(),false);
 FOR i IN 1..39 LOOP PERFORM fn_wheel_plinko_release(b,gen_random_uuid(),false); END LOOP; DELETE FROM notifications;
 UPDATE ca_promo_play_through_grants g SET expires_at=now()+interval '6 days' WHERE g.id IN(SELECT id FROM fn_ca_promo_plinko_grants(b));
 PERFORM pg_temp.expect('one expiry reminder is counted',fn_ca_promo_send_expiry_reminders(100)::text,'1');
 PERFORM pg_temp.expect('a second sweep sends none',fn_ca_promo_send_expiry_reminders(100)::text,'0');
 PERFORM pg_temp.expect('one expiry reminder for forty balls',pg_temp.said(two),'Promo Chips Expiring Within 7 Days | 2 Free Chips From Plinko Start To Expire Within 7 Days. Finish Paying The Fees To Keep Them.');
 -- A horse keeps its records and no unread rows; an ordinary gift is unchanged.
 PERFORM set_config('test.user',horse::text,true); h:=pg_temp.game(horse,3,0.10); PERFORM fn_wheel_plinko_release(h,gen_random_uuid(),true);
 PERFORM pg_temp.expect('a horse gets no unread row',pg_temp.said(horse),'nothing');
 INSERT INTO ca_promo_play_through_grants(club_id,user_id,amount,remaining,fee_target,source_ref,expires_at) VALUES(gen_random_uuid(),plain,25,25,100,'gift',now()+interval '6 days');
 PERFORM pg_temp.expect('an ordinary gift still says received',pg_temp.said(plain),'per grant | received');
 PERFORM fn_ca_promo_send_expiry_reminders(100);
 PERFORM pg_temp.expect('an ordinary reminder is unchanged',(SELECT message FROM notifications WHERE user_id=plain AND title LIKE 'Promo Chips Expiring%'),'25 Free Chips Expire Within 7 Days. Finish Paying The Fees To Keep Them.');
END $$;

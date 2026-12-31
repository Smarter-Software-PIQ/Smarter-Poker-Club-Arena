-- The promo engine end to end on the real fn_promo_disburse. Run by scripts/ci/test-promo-engine.py
-- on a disposable PostgreSQL cluster, which passes the maintained migration files.
CREATE ROLE anon;
CREATE ROLE authenticated;
CREATE ROLE service_role;
CREATE SCHEMA smarter_private;
CREATE SCHEMA auth;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
CREATE FUNCTION fn_caller_is_engine() RETURNS boolean LANGUAGE sql AS $$ SELECT COALESCE(current_setting('request.jwt.claim.role',true)='service_role',false) $$;
CREATE FUNCTION fn_caller_session_is_live() RETURNS boolean LANGUAGE sql AS $$ SELECT public.fn_caller_is_engine() OR auth.uid() IS NOT NULL $$;
CREATE TABLE test_switch(frozen boolean);
INSERT INTO test_switch VALUES(false);
CREATE FUNCTION fn_platform_frozen() RETURNS boolean LANGUAGE sql AS $$ SELECT frozen FROM public.test_switch $$;
CREATE FUNCTION fn_entry_purchases_frozen() RETURNS boolean LANGUAGE sql AS $$ SELECT false $$;
CREATE FUNCTION fn_ca_require_second_factor() RETURNS void LANGUAGE sql AS $$ SELECT $$;
CREATE FUNCTION fn_ca_is_fixture_account(uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT false $$;
CREATE FUNCTION fn_player_display_name(uuid) RETURNS text LANGUAGE sql AS $$ SELECT 'Player'::text $$;
CREATE FUNCTION smarter_private.bankroll_challenge_has_chip_dumping(uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT false $$;
CREATE FUNCTION fn_ca_promo_referral_status(uuid) RETURNS jsonb LANGUAGE sql AS $$ SELECT '{}'::jsonb $$;
CREATE FUNCTION fn_wheel_state_v2(uuid,integer) RETURNS jsonb LANGUAGE sql AS $$ SELECT '{}'::jsonb $$;
CREATE FUNCTION fn_wheel_welcome_state(uuid) RETURNS jsonb LANGUAGE sql AS $$ SELECT '{}'::jsonb $$;
CREATE FUNCTION fn_wheel_daily_bonus_state(uuid) RETURNS jsonb LANGUAGE sql AS $$ SELECT '{}'::jsonb $$;
CREATE FUNCTION fn_ca_declare_ledger(text,text,uuid,uuid,text,text[]) RETURNS void LANGUAGE sql AS $$ SELECT $$;
CREATE TABLE auth.users(id uuid, email_confirmed_at timestamptz, raw_app_meta_data jsonb);
CREATE TABLE profiles(id uuid, phone_verified boolean, email_verified boolean, is_horse boolean DEFAULT false, player_number text);
CREATE TABLE club_member_daily_stats(user_id uuid, club_id uuid, stat_date date, hands_played integer DEFAULT 1);
CREATE TABLE ca_signup_promo_verified_phones(user_id uuid, phone_hash text);
CREATE TABLE anti_cheat_device_sightings(user_id uuid, device_id text);
CREATE TABLE ca_money_rpc_registry(proname text, status text, notes text);
CREATE TABLE ca_bankroll_challenge_entries(user_id uuid, status text, started_at timestamptz);
CREATE TABLE ca_promo_play_through_settings(id boolean, multiplier numeric, enforced_from timestamptz);
INSERT INTO ca_promo_play_through_settings VALUES(true,4,now()-interval '1 day');
CREATE TABLE notifications(id uuid DEFAULT gen_random_uuid(),user_id uuid,type text,title text,message text,data jsonb,action_url text,link text);
CREATE TABLE unions(id uuid, owner_id uuid);
CREATE TABLE union_clubs(union_id uuid, club_id uuid);
CREATE TABLE clubs(id uuid, owner_id uuid, union_id uuid, is_union boolean, promo_balance numeric, updated_at timestamptz);
CREATE TABLE club_members(club_id uuid,user_id uuid,agent_id uuid,role text DEFAULT 'player',status text DEFAULT 'active',is_active boolean DEFAULT true,membership_lifecycle_status text DEFAULT 'active',chip_balance numeric DEFAULT 0,updated_at timestamptz);
CREATE TABLE union_wallets(union_id uuid,promo_wallet numeric,updated_at timestamptz);
CREATE TABLE chip_ledger(id uuid DEFAULT gen_random_uuid(),performed_by uuid,from_type text,from_entity_id uuid,from_label text,to_type text,to_entity_id uuid,to_label text,amount numeric,category text,club_id uuid,union_id uuid,description text,pre_from_balance numeric,post_from_balance numeric,pre_to_balance numeric,post_to_balance numeric,status text,created_at timestamptz DEFAULT clock_timestamp());
CREATE TABLE chip_transactions(id uuid DEFAULT gen_random_uuid(),club_id uuid,from_user_id uuid,to_user_id uuid,amount numeric,transaction_type text,notes text,metadata jsonb,balance_after numeric,created_at timestamptz DEFAULT clock_timestamp(),reversible_until timestamptz,is_reversed boolean,clawed_back boolean);
CREATE TABLE union_wallet_transactions(union_id uuid,club_id uuid,wallet text,direction text,amount numeric,balance_after numeric,tx_type text,notes text,created_by uuid);
-- The play-through grant every promo credit writes, with the REAL notice it sends.
CREATE TABLE ca_promo_play_through_grants(id uuid DEFAULT gen_random_uuid(),club_id uuid,user_id uuid,amount numeric,fee_target numeric,closed_at timestamptz,close_reason text,award uuid);
CREATE TABLE ca_promo_notice_milestones(grant_id uuid,milestone text,notification_id uuid,principal_amount numeric,fee_progress numeric,fee_target numeric,UNIQUE(grant_id,milestone));
CREATE TABLE ca_promo_profit_custody(grant_id uuid,club_id uuid,user_id uuid,kind text,amount numeric);
CREATE TABLE ca_promo_profit_gates(grant_id uuid,unlocked_at timestamptz);
CREATE TABLE ca_promo_profit_overrides(grant_id uuid);
CREATE TABLE wheel_plinko_sessions(award_id uuid,user_id uuid,club_id uuid,complete boolean);
CREATE FUNCTION fn_ca_promo_plinko_grants(uuid) RETURNS SETOF ca_promo_play_through_grants LANGUAGE sql AS $$ SELECT * FROM ca_promo_play_through_grants WHERE award=$1 $$;
CREATE FUNCTION test_grant() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE g uuid;
BEGIN
 INSERT INTO ca_promo_play_through_grants(club_id,user_id,amount,fee_target) VALUES(NEW.club_id,NEW.to_entity_id,NEW.amount,NEW.amount*4) RETURNING id INTO g;
 PERFORM fn_ca_promo_emit_notice(g,'received',NEW.amount,0,NEW.amount*4);
 RETURN NULL;
END $$;
CREATE TRIGGER test_grant AFTER INSERT ON chip_ledger FOR EACH ROW WHEN (NEW.category='promo' AND NEW.to_type='player_wallet') EXECUTE FUNCTION test_grant();
SELECT substring(pg_read_file(:'words_file') from '(?s)CREATE OR REPLACE FUNCTION public.fn_ca_promo_emit_notice\(.*?\$function\$;') \gexec
CREATE TABLE smarter_private.club_promo_offer_taps(day date, club_id uuid, offer text, user_id uuid, taps integer NOT NULL DEFAULT 1, PRIMARY KEY(day,club_id,offer,user_id));
SELECT set_config('t.o', gen_random_uuid()::text, false);
INSERT INTO unions VALUES('fade0000-0000-0000-0000-000000000001', current_setting('t.o')::uuid);
SELECT substring(pg_read_file(:'transfer_file') from '(?s)CREATE OR REPLACE FUNCTION public.fn_promo_disburse\(.*?\$function\$;') \gexec
SELECT substring(pg_read_file(:'ready_file') from '(?s)CREATE FUNCTION public.fn_club_promo_offer_tap\(.*?\$fn\$;') \gexec
-- The migration edits the function the referral migration installed.
SELECT substring(pg_read_file(:'ready_file') from '(?s)CREATE FUNCTION public.fn_club_promo_ready\(.*?\$fn\$;') \gexec
SELECT regexp_replace(pg_read_file(:'engine_file'), '(?s)DO \$precheck\$.*?\$precheck\$;', '') AS mig \gset
:mig
-- The host's switch (20261223045702) over the engine it edits.
SELECT regexp_replace(pg_read_file(:'host_file'), '(?s)DO \$precheck\$.*?\$precheck\$;', '') AS host_mig \gset
:host_mig
-- Requests, reloads, audience, held-out group and results over both.
SELECT pg_read_file(:'asked_file') AS asked_mig \gset
:asked_mig
ALTER TABLE clubs ADD COLUMN name text DEFAULT 'Demo';
CREATE TABLE messenger_blocked(blocker_id uuid,blocked_id uuid);
CREATE FUNCTION fn_ca_assert_player_action(uuid,text,text) RETURNS void LANGUAGE sql AS $$ SELECT $$;
CREATE TABLE social_conversations(id uuid DEFAULT gen_random_uuid(),is_group boolean,is_request boolean,context_entity_id uuid,last_message_at timestamptz);
CREATE TABLE social_conversation_participants(conversation_id uuid,user_id uuid,context_entity_id uuid);
CREATE TABLE social_messages(id uuid DEFAULT gen_random_uuid(),conversation_id uuid,sender_id uuid,content text NOT NULL,message_type text,media_metadata jsonb);
SELECT pg_read_file(:'dm_file') AS dm_mig \gset
:dm_mig
-- Only in scripts/ci/test-promo-engine.py's isolated cluster.
ALTER TABLE profiles ADD COLUMN created_at timestamptz DEFAULT now(), ADD COLUMN username text;
ALTER TABLE social_messages ADD COLUMN created_at timestamptz DEFAULT clock_timestamp(), ADD COLUMN is_deleted boolean DEFAULT false;
ALTER TABLE social_conversation_participants ADD COLUMN last_read_at timestamptz, ADD COLUMN read_receipts_enabled boolean DEFAULT true, ADD COLUMN is_muted boolean DEFAULT false;
CREATE TABLE responsible_gaming_limits(user_id uuid,self_excluded_until timestamptz,cooling_off_until timestamptz);
CREATE TABLE ca_player_restrictions(user_id uuid,status text,scope text,expires_at timestamptz);
CREATE TABLE notification_preferences(user_id uuid,marketing_enabled boolean,push_enabled boolean,mute_all boolean,browser_push boolean);
CREATE TABLE user_notification_preferences(user_id uuid,messenger_alerts boolean);
CREATE TABLE push_subscriptions(user_id uuid,is_active boolean);
CREATE TABLE push_outbox(id uuid DEFAULT gen_random_uuid(),recipient_user_id uuid,related_entity_id uuid,status text);
CREATE TABLE bug_report_routing(id boolean,sender_user_id uuid,recipient_user_id uuid,conversation_id uuid);
CREATE FUNCTION fn_rg_check_deposit(uuid,numeric) RETURNS jsonb LANGUAGE sql AS $$ SELECT jsonb_build_object('ok',NOT EXISTS(SELECT 1 FROM responsible_gaming_limits WHERE user_id=$1 AND greatest(self_excluded_until,cooling_off_until)>now())) $$;
CREATE FUNCTION t_notice_mirror() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.data->>'_push' IS NULL THEN INSERT INTO push_outbox(recipient_user_id,related_entity_id,status) VALUES(NEW.user_id,NEW.id,'pending'); END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER t_notice_push AFTER INSERT ON notifications FOR EACH ROW EXECUTE FUNCTION t_notice_mirror();
CREATE FUNCTION fn_messenger_message_visible_to(uuid,uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT EXISTS(SELECT FROM social_messages m JOIN social_conversation_participants p USING(conversation_id) WHERE m.id=$1 AND p.user_id=$2 AND NOT m.is_deleted) $$;
SELECT pg_read_file(:'request_tools_file') AS request_tools_mig \gset
:request_tools_mig
SELECT pg_read_file(:'record_contact_file') AS record_contact_mig \gset
:record_contact_mig
DO $$ BEGIN
 ASSERT NOT EXISTS(SELECT 1 FROM notifications) AND NOT EXISTS(SELECT 1 FROM smarter_private.promo_campaign_claims)
  AND (SELECT count(*) FROM smarter_private.promo_campaigns)=1, 'the install launched, paid or notified';
END $$;

DO $$
DECLARE
 u uuid := 'fade0000-0000-0000-0000-000000000001';
 o uuid := current_setting('t.o')::uuid;
 c uuid := gen_random_uuid(); d uuid := gen_random_uuid(); w uuid := gen_random_uuid(); ag uuid := gen_random_uuid();
 p uuid[] := ARRAY(SELECT gen_random_uuid() FROM generate_series(1, 8));
 x uuid; r jsonb; e jsonb; dep uuid; drop_id uuid; task_id uuid; k uuid; n numeric;
BEGIN
 INSERT INTO clubs VALUES(c,o,u,false,0),(d,w,NULL,false,30);
 INSERT INTO union_clubs VALUES(u,c);
 INSERT INTO union_wallets VALUES(u,1000);
 FOREACH x IN ARRAY p LOOP
  INSERT INTO auth.users VALUES(x); INSERT INTO profiles VALUES(x,true,true);
  INSERT INTO ca_signup_promo_verified_phones VALUES(x,x::text);
  INSERT INTO club_members(club_id,user_id) VALUES(c,x);
 END LOOP;
 SELECT id INTO STRICT dep FROM smarter_private.promo_campaigns WHERE kind='deposit_match';
 UPDATE smarter_private.promo_campaigns SET starts_at=now()-interval '2 days' WHERE id=dep;

 -- 0. THE HOST TURNS IT ON. Until the club's owner does, no player sees it.
 PERFORM set_config('request.jwt.claim.sub',p[1]::text,true);
 ASSERT fn_club_promo_ready(c)->'campaigns' = '[]'::jsonb, 'shown before the owner turned it on';
 ASSERT fn_club_promo_claim(c,dep)->>'state' = 'hidden';
 ASSERT fn_club_promo_deposit_host(c)->>'allowed' = 'false', 'a player reached the switch';
 ASSERT fn_club_promo_deposit_host(c,'{"enabled":true,"phone":"7085550100"}')->>'allowed' = 'false';
 ASSERT NOT EXISTS(SELECT 1 FROM smarter_private.promo_deposit_hosts);
 INSERT INTO club_members(club_id,user_id,role) VALUES(c,o,'owner');
 PERFORM set_config('request.jwt.claim.sub',o::text,true);
 r := fn_club_promo_ready(c);
 ASSERT r #>> '{campaigns,0,reason}' = 'setup', r::text;
 e := fn_club_promo_deposit_host(c);
 ASSERT e->>'scope'='club' AND e->>'enabled'='false' AND (e->>'ceiling')::numeric=250, e::text;
 BEGIN
  PERFORM fn_club_promo_deposit_host(c,'{"enabled":true}');
  RAISE EXCEPTION 'On With No Number';
 EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
 BEGIN
  PERFORM fn_club_promo_deposit_host(c,'{"enabled":true,"phone":"555"}');
  RAISE EXCEPTION 'Bad Number Saved';
 EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
 BEGIN
  PERFORM fn_club_promo_deposit_host(c,'{"enabled":true,"phone":"7085550100","max_bonus":251}');
  RAISE EXCEPTION 'Award Above The Offer';
 EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
 e := fn_club_promo_deposit_host(c,'{"enabled":true,"phone":"(708) 555-0100"}');
 ASSERT e->>'enabled'='true' AND e->>'phone'='+17085550100' AND e->>'club_on'='true', e::text;
 ASSERT fn_club_promo_ready(c) #>> '{campaigns,0,reason}' = 'staff';
 ASSERT (SELECT count(*) FROM smarter_private.promo_campaign_log WHERE action='deposit_host')=1;
 -- The other club's owner cannot switch this club.
 PERFORM set_config('request.jwt.claim.sub',w::text,true);
 ASSERT fn_club_promo_deposit_host(c,'{"enabled":false}')->>'allowed' = 'false';

 -- 1. FIRST DEPOSIT.
 PERFORM set_config('request.jwt.claim.sub',p[1]::text,true);
 r := fn_club_promo_ready(c);
 ASSERT r #>> '{campaigns,0,contact_phone}' = '+17085550100', r::text;
 ASSERT r #>> '{campaigns,0,state}' = 'deposit', r::text;
 ASSERT fn_club_promo_claim(c,dep)->>'state' = 'deposit';
 -- A send still inside the take-back window waits.
 INSERT INTO chip_transactions(club_id,from_user_id,to_user_id,amount,transaction_type,metadata,reversible_until,created_at)
  VALUES(c,ag,p[1],200,'agent_wallet_send','{"destination":"player_wallet","claimed_back":0}',now()+interval '10 minutes',now()-interval '1 hour');
 r := fn_club_promo_claim(c,dep);
 ASSERT r->>'state'='waiting' AND (r->>'amount')::numeric=50 AND r ? 'ready_at', r::text;
 ASSERT (SELECT promo_wallet FROM union_wallets)=1000;
 -- The window closed; 40 was handed back, so 160 was kept.
 UPDATE chip_transactions SET reversible_until=now()-interval '1 minute' WHERE to_user_id=p[1];
 INSERT INTO chip_ledger(from_type,from_entity_id,to_type,to_entity_id,amount,category,club_id) VALUES('player_wallet',p[1],'agent_wallet',ag,40,'club_bank_claim',c);
 UPDATE profiles SET phone_verified=false WHERE id=p[1];
 ASSERT fn_club_promo_claim(c,dep)->>'state'='verify_phone';
 UPDATE profiles SET phone_verified=true WHERE id=p[1];
 UPDATE test_switch SET frozen=true;
 ASSERT fn_club_promo_claim(c,dep)->>'reason'='frozen';
 UPDATE test_switch SET frozen=false;
 ASSERT NOT EXISTS(SELECT 1 FROM smarter_private.promo_campaign_claims);
 INSERT INTO ca_bankroll_challenge_entries VALUES(p[1],'active',now());
 ASSERT fn_club_promo_claim(c,dep)->>'reason'='bankroll_challenge';
 DELETE FROM ca_bankroll_challenge_entries;
 r := fn_club_promo_claim(c,dep);
 ASSERT r->>'paid'='true' AND (r->>'amount')::numeric=40, r::text;
 ASSERT auth.uid()=p[1] AND NOT fn_caller_is_engine();
 ASSERT fn_club_promo_claim(c,dep)->>'state'='claimed';
 ASSERT (SELECT promo_wallet FROM union_wallets)=960;
 ASSERT (SELECT chip_balance FROM club_members WHERE user_id=p[1])=40;
 ASSERT (SELECT count(*) FROM chip_ledger WHERE category='promo' AND to_entity_id=p[1] AND from_label='union_wallets.promo_wallet')=1;
 ASSERT (SELECT count(*) FROM notifications WHERE user_id=p[1])=1;
 -- An earlier deposit means it is not the first one.
 PERFORM set_config('request.jwt.claim.sub',p[2]::text,true);
 INSERT INTO chip_transactions(club_id,from_user_id,to_user_id,amount,transaction_type,metadata,created_at) VALUES
  (c,ag,p[2],20,'agent_wallet_send','{"destination":"player_wallet"}',now()-interval '30 days'),
  (c,ag,p[2],500,'agent_wallet_send','{"destination":"player_wallet"}',now()-interval '1 hour');
 ASSERT fn_club_promo_claim(c,dep)->>'state'='hidden';
 -- The cap, a promo send that is not a deposit, and a deposit cashed straight out.
 PERFORM set_config('request.jwt.claim.sub',p[3]::text,true);
 INSERT INTO chip_transactions(club_id,from_user_id,to_user_id,amount,transaction_type,metadata,created_at) VALUES
  (c,ag,p[3],25,'promo_wallet_send','{"destination":"player_wallet"}',now()-interval '3 hours'),
  (c,ag,p[3],5000,'agent_wallet_send','{"destination":"player_wallet"}',now()-interval '1 hour');
 ASSERT (fn_club_promo_claim(c,dep)->>'amount')::numeric=250;
 PERFORM set_config('request.jwt.claim.sub',p[4]::text,true);
 INSERT INTO chip_transactions(club_id,from_user_id,to_user_id,amount,transaction_type,metadata,created_at) VALUES
  (c,ag,p[4],100,'agent_wallet_send','{"destination":"player_wallet"}',now()-interval '1 hour');
 INSERT INTO chip_ledger(from_type,from_entity_id,to_type,to_entity_id,amount,category,club_id) VALUES('player_wallet',p[4],'escrow',p[4],100,'escrow_hold',c);
 ASSERT fn_club_promo_claim(c,dep)->>'reason'='returned';
 INSERT INTO chip_ledger(from_type,from_entity_id,to_type,to_entity_id,amount,category,club_id) VALUES('escrow',p[4],'player_wallet',p[4],100,'escrow_release',c);
 ASSERT (fn_club_promo_claim(c,dep)->>'amount')::numeric=25;
 ASSERT (SELECT promo_wallet FROM union_wallets)=685;

 -- 2. THE ENGINE IS THE OWNER'S.
 ASSERT fn_club_promo_engine(c)->>'allowed'='false';
 ASSERT fn_club_promo_engine(c,'save','[{}]')->>'allowed'='false';
 PERFORM set_config('request.jwt.claim.sub',o::text,true);
 e := fn_club_promo_engine(c);
 ASSERT e->>'allowed'='true' AND (e #>> '{funds,union}')::numeric=685 AND (e #>> '{campaigns,0,claims}')::int=3, e::text;
 -- Out of range is refused, and a bad promo in a set saves none of the set.
 BEGIN
  PERFORM fn_club_promo_engine(c,'save','[{"fund":"union","kind":"chip_drop","title":"Good Drop","banner":"fallback","icon":"claim-reward","reward":5,"weekly_budget":20},{"fund":"union","kind":"chip_drop","title":"Bad Drop","banner":"fallback","icon":"claim-reward","reward":5000,"weekly_budget":20}]');
  RAISE EXCEPTION 'Bad Set Saved';
 EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
 ASSERT (SELECT count(*) FROM smarter_private.promo_campaigns)=1;
 BEGIN
  PERFORM fn_club_promo_engine(c,'save','[{"fund":"union","kind":"micro_task","title":"Bad Link","banner":"fallback","icon":"claim-reward","reward":1,"weekly_budget":20,"task_url":"javascript:alert(1)","task_steps":"Do It"}]');
  RAISE EXCEPTION 'Bad Link Saved';
 EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
 -- 3. A DROP: 5 chips, daily, two claims a day, 12 a week.
 e := fn_club_promo_engine(c,'save','[{"fund":"union","kind":"chip_drop","title":"Midnight Drop","blurb":"5 Free Chips","banner":"midnight-free-buy","icon":"claim-reward","reward":5,"weekly_budget":12,"max_claims":2,"cadence":"daily"},{"fund":"union","kind":"micro_task","title":"Join The Site","banner":"fallback","icon":"claim-reward","reward":3,"weekly_budget":100,"task_url":"https://example.com/offer?a=1","task_steps":"Sign Up And Send Your Username"},{"fund":"union","kind":"spotlight","title":"Play Tonight","banner":"header","icon":"claim-reward","destination":"tournaments"}]');
 drop_id := (e #>> '{saved,0}')::uuid; task_id := (e #>> '{saved,1}')::uuid;
 PERFORM set_config('request.jwt.claim.sub',p[5]::text,true);
 ASSERT fn_club_promo_claim(c,drop_id)->>'state'='hidden', 'a draft can be claimed';
 PERFORM set_config('request.jwt.claim.sub',o::text,true);
 PERFORM fn_club_promo_engine(c,'status',jsonb_build_object('id',drop_id,'status','live'));
 PERFORM fn_club_promo_engine(c,'status',jsonb_build_object('id',task_id,'status','live'));
 PERFORM fn_club_promo_engine(c,'status',jsonb_build_object('id',e #>> '{saved,2}','status','live'));
 ASSERT fn_club_promo_claim(c,drop_id)->>'state' IN ('hidden','blocked');
 PERFORM set_config('request.jwt.claim.sub',p[5]::text,true);
 ASSERT fn_club_promo_claim(c,drop_id)->>'paid'='true';
 ASSERT fn_club_promo_claim(c,drop_id)->>'state'='claimed';
 -- Same phone, then same device, then the second and last place.
 PERFORM set_config('request.jwt.claim.sub',p[6]::text,true);
 UPDATE ca_signup_promo_verified_phones SET phone_hash=p[5]::text WHERE user_id=p[6];
 ASSERT fn_club_promo_claim(c,drop_id)->>'reason'='phone_used';
 UPDATE ca_signup_promo_verified_phones SET phone_hash='six' WHERE user_id=p[6];
 INSERT INTO anti_cheat_device_sightings VALUES(p[5],'dev'),(p[6],'dev');
 ASSERT fn_club_promo_claim(c,drop_id)->>'reason'='device_used';
 DELETE FROM anti_cheat_device_sightings;
 ASSERT fn_club_promo_claim(c,drop_id)->>'paid'='true';
 PERFORM set_config('request.jwt.claim.sub',p[7]::text,true);
 ASSERT fn_club_promo_claim(c,drop_id)->>'reason'='all_claimed';
 UPDATE smarter_private.promo_campaigns SET max_claims=NULL WHERE id=drop_id;
 ASSERT fn_club_promo_claim(c,drop_id)->>'reason'='budget', 'the weekly budget is not held';
 -- Tomorrow the same player may claim again.
 UPDATE smarter_private.promo_campaign_claims SET period='2000-01-01', paid_at=now()-interval '20 days' WHERE campaign_id=drop_id;
 PERFORM set_config('request.jwt.claim.sub',p[5]::text,true);
 ASSERT fn_club_promo_claim(c,drop_id)->>'paid'='true';

 -- 4. A MICRO TASK: proof, review, decline, resend, approve, paid once.
 ASSERT fn_club_promo_claim(c,task_id)->>'reason'='proof_needed';
 ASSERT fn_club_promo_claim(c,task_id,'my username')->>'state'='pending';
 ASSERT fn_club_promo_claim(c,task_id,'again')->>'state'='pending';
 ASSERT (SELECT count(*) FROM chip_transactions WHERE transaction_type='promo_disbursement' AND notes='Promotion: Join The Site')=0;
 PERFORM set_config('request.jwt.claim.sub',o::text,true);
 e := fn_club_promo_engine(c); k := (e #>> '{reviews,0,id}')::uuid;
 ASSERT e #>> '{reviews,0,proof}'='my username';
 PERFORM fn_club_promo_engine(c,'review',jsonb_build_object('id',k,'approve',false,'note','No Such User.'));
 PERFORM set_config('request.jwt.claim.sub',p[5]::text,true);
 ASSERT fn_club_promo_claim(c,task_id,'fixed username')->>'state'='pending';
 ASSERT fn_club_promo_engine(c,'review',jsonb_build_object('id',k,'approve',true))->>'allowed'='false';
 PERFORM set_config('request.jwt.claim.sub',o::text,true);
 k := (fn_club_promo_engine(c) #>> '{reviews,0,id}')::uuid;
 n := (SELECT promo_wallet FROM union_wallets);
 e := fn_club_promo_engine(c,'review',jsonb_build_object('id',k,'approve',true));
 ASSERT e->'reviews'='[]'::jsonb AND (SELECT promo_wallet FROM union_wallets)=n-3;
 BEGIN
  PERFORM fn_club_promo_engine(c,'review',jsonb_build_object('id',k,'approve',true));
  RAISE EXCEPTION 'Paid Twice';
 EXCEPTION WHEN invalid_parameter_value THEN NULL; END;

 -- 5. ANOTHER CLUB'S OWNER uses only that club's own wallet and never sees the Union's.
 PERFORM set_config('request.jwt.claim.sub',w::text,true);
 ASSERT fn_club_promo_engine(c)->>'allowed'='false';
 e := fn_club_promo_engine(d);
 ASSERT e->'campaigns'='[]'::jsonb AND NOT (e->'funds' ? 'union');
 BEGIN
  PERFORM fn_club_promo_engine(d,'save','[{"fund":"union","kind":"chip_drop","title":"Steal It","banner":"fallback","icon":"claim-reward","reward":5,"weekly_budget":20}]');
  RAISE EXCEPTION 'Union Fund Used';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 e := fn_club_promo_engine(d,'save','[{"fund":"club","kind":"chip_drop","title":"House Drop","banner":"fallback","icon":"claim-reward","reward":31,"weekly_budget":100}]');
 BEGIN
  PERFORM fn_club_promo_engine(d,'status',jsonb_build_object('id',e #>> '{saved,0}','status','live'));
  RAISE EXCEPTION 'Unfunded Promo Launched';
 EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
 UPDATE smarter_private.promo_campaigns SET reward=30 WHERE id=(e #>> '{saved,0}')::uuid;
 PERFORM fn_club_promo_engine(d,'status',jsonb_build_object('id',e #>> '{saved,0}','status','live'));
 INSERT INTO club_members(club_id,user_id) VALUES(d,p[8]);
 PERFORM set_config('request.jwt.claim.sub',p[8]::text,true);
 ASSERT fn_club_promo_claim(c,(e #>> '{saved,0}')::uuid)->>'state'='hidden', 'claimed through the wrong club';
 ASSERT fn_club_promo_claim(d,(e #>> '{saved,0}')::uuid)->>'paid'='true';
 ASSERT (SELECT promo_balance FROM clubs WHERE id=d)=0;
END $$;

-- 5b. AN AGENT'S DOWNLINE sees the bonus only when that agent turns it on, texts
-- the agent, and gets at most the agent's figure.
DO $$
DECLARE
 c uuid := (SELECT club_id FROM union_clubs LIMIT 1);
 o uuid := current_setting('t.o')::uuid;
 dep uuid := (SELECT id FROM smarter_private.promo_campaigns WHERE kind='deposit_match');
 ag uuid := gen_random_uuid(); dn uuid := gen_random_uuid(); direct uuid := gen_random_uuid();
 x uuid; r jsonb; e jsonb;
BEGIN
 UPDATE union_wallets SET promo_wallet=1000;
 FOREACH x IN ARRAY ARRAY[ag,dn,direct] LOOP
  INSERT INTO auth.users VALUES(x); INSERT INTO profiles VALUES(x,true,true);
  INSERT INTO ca_signup_promo_verified_phones VALUES(x,x::text);
 END LOOP;
 INSERT INTO club_members(club_id,user_id,role) VALUES(c,ag,'agent');
 INSERT INTO club_members(club_id,user_id,agent_id) VALUES(c,dn,ag),(c,direct,NULL);
 -- The club is on, the agent is not: the downline sees nothing, a direct player does.
 PERFORM set_config('request.jwt.claim.sub',dn::text,true);
 ASSERT fn_club_promo_ready(c)->'campaigns' @> '[{"kind":"deposit_match"}]' IS NOT TRUE, 'shown before the agent turned it on';
 PERFORM set_config('request.jwt.claim.sub',direct::text,true);
 ASSERT fn_club_promo_claim(c,dep)->>'contact_phone' = '+17085550100';
 PERFORM set_config('request.jwt.claim.sub',ag::text,true);
 ASSERT fn_club_promo_claim(c,dep)->>'reason' = 'setup';
 e := fn_club_promo_deposit_host(c);
 ASSERT e->>'scope'='agent' AND e->>'club_on'='true' AND e->>'enabled'='false', e::text;
 e := fn_club_promo_deposit_host(c,'{"enabled":true,"phone":"+1 312 555 0199","max_bonus":40}');
 ASSERT e->>'phone'='+13125550199' AND (e->>'max_bonus')::numeric=40, e::text;
 ASSERT fn_club_promo_claim(c,dep)->>'reason' = 'host_on';
 PERFORM set_config('request.jwt.claim.sub',dn::text,true);
 r := fn_club_promo_claim(c,dep);
 ASSERT r->>'state'='deposit' AND r->>'contact_phone'='+13125550199' AND (r->>'max_bonus')::numeric=40, r::text;
 -- 25% of 1,000 is 250; the agent's figure is 40.
 INSERT INTO chip_transactions(club_id,from_user_id,to_user_id,amount,transaction_type,metadata,created_at) VALUES
  (c,ag,dn,1000,'agent_wallet_send','{"destination":"player_wallet"}',now()-interval '1 hour');
 r := fn_club_promo_claim(c,dep);
 ASSERT r->>'paid'='true' AND (r->>'amount')::numeric=40, r::text;
 -- The owner turns the club off: the agent is told, and a new downline player sees nothing.
 PERFORM set_config('request.jwt.claim.sub',o::text,true);
 PERFORM fn_club_promo_deposit_host(c,'{"enabled":false}');
 ASSERT (SELECT phone FROM smarter_private.promo_deposit_hosts WHERE scope='club')='+17085550100', 'the number was lost with the switch';
 PERFORM set_config('request.jwt.claim.sub',ag::text,true);
 ASSERT fn_club_promo_claim(c,dep)->>'reason' = 'club_off';
 PERFORM set_config('request.jwt.claim.sub',direct::text,true);
 ASSERT fn_club_promo_claim(c,dep)->>'state' = 'hidden';
 ASSERT NOT has_function_privilege('authenticated','smarter_private.promo_deposit_host(uuid,numeric,uuid,uuid,text)','execute');
 ASSERT NOT has_table_privilege('authenticated','smarter_private.promo_deposit_hosts','select');
 ASSERT NOT has_function_privilege('anon','public.fn_club_promo_deposit_host(uuid,jsonb)','execute');
END $$;

-- 6. REPEATING WINDOWS open themselves, in Chicago hours, on both sides of a clock change.
DO $$
DECLARE c smarter_private.promo_campaigns; r record;
BEGIN
 SELECT * INTO c FROM smarter_private.promo_campaigns WHERE kind='chip_drop' LIMIT 1;
 c.starts_at := '2026-01-01'; c.ends_at := NULL; c.weekdays := '{0}'; c.from_minute := 1200; c.to_minute := 1320;
 SELECT * INTO r FROM smarter_private.promo_campaign_window(c,'2026-10-31 12:00-05');
 ASSERT r.opens_at='2026-11-01 20:00-06' AND r.closes_at='2026-11-01 22:00-06', r::text;
 SELECT * INTO r FROM smarter_private.promo_campaign_window(c,'2026-11-01 21:00-06');
 ASSERT r.opens_at='2026-11-01 20:00-06', r::text;
 SELECT * INTO r FROM smarter_private.promo_campaign_window(c,'2026-11-01 22:00-06');
 ASSERT r.opens_at='2026-11-08 20:00-06', r::text;
 c.ends_at := '2026-11-05'; 
 SELECT count(*) AS n INTO r FROM smarter_private.promo_campaign_window(c,'2026-11-01 22:00-06');
 ASSERT r.n=0;
END $$;
DO $$ BEGIN
 ASSERT NOT has_function_privilege('authenticated','smarter_private.promo_campaign_pay(uuid)','execute');
 ASSERT NOT has_table_privilege('authenticated','smarter_private.promo_campaign_claims','insert');
 ASSERT NOT has_function_privilege('anon','public.fn_club_promo_claim(uuid,uuid,text)','execute');
END $$;

-- ── 20261224201802: requests, reloads, audience, held-out group and results ──
CREATE FUNCTION t_as(u uuid) RETURNS void LANGUAGE sql AS $$ SELECT set_config('request.jwt.claim.sub',u::text,false) $$;
CREATE FUNCTION t_player(c uuid, a uuid DEFAULT NULL, verified boolean DEFAULT true, horse boolean DEFAULT false, r text DEFAULT 'player') RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE x uuid := gen_random_uuid();
BEGIN
 INSERT INTO auth.users VALUES(x); INSERT INTO profiles VALUES(x,verified,true,horse,'77'||left(x::text,4));
 IF verified THEN INSERT INTO ca_signup_promo_verified_phones VALUES(x,x::text); END IF;
 INSERT INTO club_members(club_id,user_id,agent_id,role) VALUES(c,x,a,r);
 RETURN x;
END $$;
CREATE FUNCTION t_deposit(c uuid, x uuid, n numeric, ago interval) RETURNS uuid LANGUAGE sql AS $$
 INSERT INTO chip_transactions(club_id,from_user_id,to_user_id,amount,transaction_type,metadata,created_at)
 VALUES(c,gen_random_uuid(),x,n,'agent_wallet_send','{"destination":"player_wallet"}',now()-ago) RETURNING id $$;
CREATE FUNCTION t_out(c uuid, x uuid, n numeric, ago interval) RETURNS void LANGUAGE sql AS $$
 INSERT INTO chip_ledger(from_type,from_entity_id,to_type,amount,category,club_id,created_at) VALUES('player_wallet',x,'agent_wallet',n,'club_bank_claim',c,now()-ago) $$;
CREATE FUNCTION t_card(c uuid, camp uuid) RETURNS jsonb LANGUAGE sql AS $$
 SELECT x FROM jsonb_array_elements(fn_club_promo_ready(c)->'campaigns') x WHERE x->>'id'=camp::text $$;
CREATE FUNCTION t_told(u uuid, src text) RETURNS integer LANGUAGE sql AS $$ SELECT count(*)::int FROM notifications WHERE user_id=u AND data->>'source'=src $$;

-- 7. ONE NOTICE PER CLAIM, naming the campaign, for a person and for a horse alike.
DO $$
DECLARE c uuid := (SELECT club_id FROM union_clubs LIMIT 1); dep uuid := (SELECT id FROM smarter_private.promo_campaigns WHERE kind='deposit_match');
 o uuid := current_setting('t.o')::uuid; a uuid; h uuid; n notifications; r jsonb;
BEGIN
 UPDATE union_wallets SET promo_wallet=100000;
 PERFORM t_as(o); PERFORM fn_club_promo_deposit_host(c,'{"enabled":true,"phone":"7085550100"}');
 a := t_player(c); h := t_player(c,NULL,true,true);
 PERFORM t_deposit(c,a,20,interval '1 hour'), t_deposit(c,h,20,interval '1 hour');
 PERFORM t_as(a); r := fn_club_promo_claim(c,dep);
 ASSERT r->>'paid'='true' AND (r->>'amount')::numeric=5, r::text;
 ASSERT (SELECT count(*) FROM notifications WHERE user_id=a)=1, 'a claim did not send exactly one notice';
 SELECT * INTO n FROM notifications WHERE user_id=a;
 ASSERT n.type='promo_play_through' AND n.message='You Got 5 Free Chips From First Deposit Bonus. Pay 20 In Fees To Cash Them Out, Then 2x In Fees On What You Win With Them.', n.message;
 -- Another grant right after is not named after the campaign.
 INSERT INTO chip_ledger(from_type,to_type,to_entity_id,amount,category,club_id) VALUES('union_wallet','player_wallet',a,1,'promo',c);
 ASSERT (SELECT count(*) FROM notifications WHERE user_id=a AND message NOT LIKE '%First Deposit Bonus%')=1;
 PERFORM t_as(h); r := fn_club_promo_claim(c,dep);
 ASSERT r->>'paid'='true' AND (r->>'amount')::numeric=5, 'a horse is paid the same';
 ASSERT (SELECT count(*) FROM notifications WHERE user_id=h)=1;
END $$;

-- 7b. A PLINKO GAME says the same rule once for all of its balls, and counts no ball of its own as another promo.
DO $$
DECLARE c uuid := (SELECT club_id FROM union_clubs LIMIT 1); a uuid := t_player(c); w uuid := gen_random_uuid(); m text;
BEGIN
 INSERT INTO wheel_plinko_sessions VALUES(w,a,c,true);
 INSERT INTO ca_promo_play_through_grants(club_id,user_id,amount,fee_target,award) VALUES(c,a,1.5,6,w),(c,a,2,8,w);
 ASSERT fn_ca_promo_plinko_notice(w,'received') AND NOT fn_ca_promo_plinko_notice(w,'received');
 SELECT message INTO STRICT m FROM notifications WHERE user_id=a;
 ASSERT m='You Got 3.5 Free Chips From Plinko. Pay 14 In Fees To Cash Them Out, Then 2x In Fees On What You Win With Them.', m;
 UPDATE ca_promo_play_through_grants SET closed_at=now(),close_reason='met' WHERE award=w;
 INSERT INTO ca_promo_notice_milestones(grant_id,milestone,principal_amount,fee_progress,fee_target) SELECT id,'unlocked',amount,fee_target,fee_target FROM ca_promo_play_through_grants WHERE award=w;
 INSERT INTO ca_promo_profit_gates SELECT id FROM ca_promo_play_through_grants WHERE award=w;
 INSERT INTO ca_promo_profit_custody SELECT id,c,a,'player_wallet',3 FROM ca_promo_play_through_grants WHERE award=w AND amount=2;
 ASSERT fn_ca_promo_plinko_notice(w,'unlocked');
 SELECT message INTO STRICT m FROM notifications WHERE user_id=a AND data->>'milestone'='unlocked';
 ASSERT m LIKE '3.5 Free Chips From Plinko Are Now Unlocked. The 3 You Won With Your Promo Chips Unlocks After 2x That In Fees, 6 In All.%', m;
END $$;

-- 7c. A REFERRAL REWARD sends one notice too (2026-12-24). The real payer runs over the same real transfer,
-- grant and notice, first as it was installed (a person is told twice), then as its migration leaves it.
CREATE TABLE smarter_private.midway_referral_campaign(singleton boolean, amount numeric);
INSERT INTO smarter_private.midway_referral_campaign VALUES(true,10);
CREATE TABLE smarter_private.midway_referral_receipts(referee_id uuid,attribution_id uuid UNIQUE,inviter_id uuid,club_id uuid,phone_hash text,op_id uuid,transaction_id uuid,amount numeric);
CREATE TABLE smarter_private.midway_referral_devices(device_hash text,referee_id uuid);
CREATE TABLE test_referral(attribution_id uuid,referee_id uuid,inviter_id uuid,club_id uuid);
CREATE TABLE test_name(name text, broken boolean);
INSERT INTO test_name VALUES('Sam',false);
CREATE OR REPLACE FUNCTION fn_player_display_name(uuid) RETURNS text LANGUAGE sql AS $$ SELECT CASE WHEN broken THEN (1/(length(name)-length(name)))::text ELSE name END FROM public.test_name $$;
CREATE FUNCTION smarter_private.midway_referral_closed(uuid) RETURNS text LANGUAGE sql AS $$ SELECT NULL::text $$;
CREATE FUNCTION smarter_private.midway_referral_verdict(p uuid) RETURNS TABLE(state text,reason text,referee_id uuid,inviter_id uuid,club_id uuid,phone_hash text,devices text[]) LANGUAGE sql AS $$
 SELECT CASE WHEN EXISTS(SELECT 1 FROM smarter_private.midway_referral_receipts r WHERE r.attribution_id=p) THEN 'paid' ELSE 'earned' END,
  NULL::text,t.referee_id,t.inviter_id,t.club_id,t.referee_id::text,ARRAY[t.referee_id::text] FROM public.test_referral t WHERE t.attribution_id=p $$;
SELECT substring(pg_read_file(:'ready_file') from '(?s)CREATE FUNCTION smarter_private.midway_referral_pay\(.*?\$fn\$;') \gexec
-- Pays one referral for x and answers how many notices x now has.
CREATE FUNCTION t_refer(c uuid, x uuid) RETURNS text LANGUAGE plpgsql AS $$ DECLARE a uuid := gen_random_uuid(); before numeric; BEGIN
 SELECT chip_balance INTO before FROM club_members WHERE user_id=x;
 INSERT INTO test_referral VALUES(a,gen_random_uuid(),x,c);
 PERFORM set_config('request.jwt.claim.sub','the friend',true);
 IF smarter_private.midway_referral_pay(a)<>'paid' OR smarter_private.midway_referral_pay(a)<>'already_paid' THEN RAISE EXCEPTION 'not paid once'; END IF;
 IF (SELECT chip_balance FROM club_members WHERE user_id=x)<>before+10 THEN RAISE EXCEPTION 'wrong chips'; END IF;
 IF current_setting('request.jwt.claim.sub')<>'the friend' OR COALESCE(current_setting('app.promo_campaign_title',true),'')<>'' OR COALESCE(current_setting('app.promo_campaign_told',true),'')<>''
 THEN RAISE EXCEPTION 'the payment left its settings behind'; END IF;
 RETURN a::text; END $$;
DO $$
DECLARE c uuid := (SELECT club_id FROM union_clubs LIMIT 1); a uuid := t_player(c); h uuid := t_player(c,NULL,true,true);
BEGIN
 PERFORM t_refer(c,a), t_refer(c,h);
 ASSERT (SELECT count(*) FROM notifications WHERE user_id=a)=2, 'the double notice is not real on the installed payer';
 ASSERT (SELECT count(*) FROM notifications WHERE user_id=a AND type='promo_play_through' AND title='Promo Chips Received' AND message LIKE 'You Got 10 Free Chips. Pay 40 In Fees %')=1;
 ASSERT (SELECT count(*) FROM notifications WHERE user_id=a AND type='bonus' AND title='10 Chips Added For Your Referral')=1;
 ASSERT (SELECT count(*) FROM notifications WHERE user_id=h)=1;
 PERFORM set_config('t.horse_was',(SELECT row(type,title,message,action_url,data-'op_id'-'referee_id')::text FROM notifications WHERE user_id=h),false);
END $$;
SELECT pg_read_file(:'referral_file') AS referral_mig \gset
:referral_mig
DO $$
DECLARE c uuid := (SELECT club_id FROM union_clubs LIMIT 1); a uuid := t_player(c); h uuid := t_player(c,NULL,true,true); b uuid := t_player(c); d uuid := t_player(c); m text;
BEGIN
 -- A person: one notice, naming the friend, with the fees the cash out asks for.
 PERFORM t_refer(c,a);
 SELECT message INTO STRICT m FROM notifications WHERE user_id=a;
 ASSERT m='You Got 10 Free Chips From Your Referral Of Sam. Pay 40 In Fees To Cash Them Out, Then 2x In Fees On What You Win With Them.', m;
 -- The next promo chips are not called a referral, and a second referral says it is on the same bill.
 INSERT INTO chip_ledger(from_type,to_type,to_entity_id,amount,category,club_id) VALUES('union_wallet','player_wallet',a,1,'promo',c);
 ASSERT (SELECT count(*) FROM notifications WHERE user_id=a AND message NOT LIKE '%Referral%')=1;
 PERFORM t_refer(c,a);
 ASSERT (SELECT count(*) FROM notifications WHERE user_id=a)=3 AND (SELECT count(*) FROM notifications WHERE user_id=a AND message LIKE '%From Your Referral Of Sam. Pay 40 In Fees, On Top Of What You Still Owe %')=1;
 -- A horse: paid the same, told exactly what it was told before.
 PERFORM t_refer(c,h);
 ASSERT (SELECT row(type,title,message,action_url,data-'op_id'-'referee_id')::text FROM notifications WHERE user_id=h)=current_setting('t.horse_was');
 -- No name to read: paid, and told once without one.
 UPDATE test_name SET broken=true; PERFORM t_refer(c,b); UPDATE test_name SET broken=false;
 SELECT message INTO STRICT m FROM notifications WHERE user_id=b;
 ASSERT m LIKE 'You Got 10 Free Chips From Your Referral. Pay 40 In Fees %', m;
 -- No grant notice was written: the payer's own notice is still sent.
 ALTER TABLE chip_ledger DISABLE TRIGGER test_grant; PERFORM t_refer(c,d); ALTER TABLE chip_ledger ENABLE TRIGGER test_grant;
 SELECT title INTO STRICT m FROM notifications WHERE user_id=d;
 ASSERT m='10 Chips Added For Your Referral', m;
 -- And when that one cannot be written, the chips still move (t_refer checks them).
 DELETE FROM notifications WHERE user_id=d;
 ALTER TABLE notifications ADD CONSTRAINT no_referral CHECK (data->>'source' IS DISTINCT FROM 'midway_referral') NOT VALID;
 ALTER TABLE chip_ledger DISABLE TRIGGER test_grant; PERFORM t_refer(c,d); ALTER TABLE chip_ledger ENABLE TRIGGER test_grant;
 ALTER TABLE notifications DROP CONSTRAINT no_referral;
 ASSERT NOT EXISTS(SELECT 1 FROM notifications WHERE user_id=d);
END $$;
CREATE OR REPLACE FUNCTION fn_player_display_name(uuid) RETURNS text LANGUAGE sql AS $$ SELECT 'Player'::text $$;

-- 8. THE BUDGET: gone with its return time, told at 80% and when it is used up, once each.
DO $$
DECLARE c uuid := (SELECT club_id FROM union_clubs LIMIT 1); dep uuid := (SELECT id FROM smarter_private.promo_campaigns WHERE kind='deposit_match');
 o uuid := current_setting('t.o')::uuid; a uuid; b uuid; f uuid; r jsonb;
BEGIN
 DELETE FROM notifications; DELETE FROM smarter_private.promo_budget_notices;
 UPDATE smarter_private.promo_campaign_claims SET paid_at=now()-interval '20 days' WHERE state='paid';
 UPDATE smarter_private.promo_campaigns SET max_bonus=20, weekly_budget=100 WHERE id=dep;
 f := t_player(c); PERFORM t_as(f); ASSERT t_card(c,dep)->>'state'='deposit';
 -- 20 of 100 at a time: 60 tells nobody, 80 tells once.
 FOR i IN 1..4 LOOP
  a := t_player(c); PERFORM t_deposit(c,a,80,interval '1 hour'); PERFORM t_as(a);
  ASSERT (fn_club_promo_claim(c,dep)->>'amount')::numeric=20;
  ASSERT t_told(o,'promo_budget')=(i=4)::int, format('told %s times after %s of 100', t_told(o,'promo_budget'), i*20);
 END LOOP;
 PERFORM t_as(f); ASSERT t_card(c,dep)->>'state'='deposit', 'gone while a full bonus still fits';
 -- 90 of 100 cannot pay one more full bonus: that is used up.
 b := t_player(c); PERFORM t_deposit(c,b,40,interval '1 hour'); PERFORM t_as(b);
 ASSERT fn_club_promo_claim(c,dep)->>'paid'='true';
 ASSERT t_told(o,'promo_budget')=2 AND EXISTS(SELECT 1 FROM notifications WHERE user_id=o AND title='First Deposit Bonus Is Used Up For This Week'
  AND message='90 Of 100 Promo Chips Were Paid This Week. Players Can Get It Again On Monday.');
 PERFORM t_as(f); r := t_card(c,dep);
 ASSERT r->>'state'='gone' AND r->>'reason'='budget' AND r->>'contact_phone' IS NULL, r::text;
 ASSERT (r->>'resets_at')::timestamptz > now() AND (r->>'resets_at')::timestamptz <= now()+interval '7 days 1 hour'
  AND to_char((r->>'resets_at')::timestamptz AT TIME ZONE 'America/Chicago','ID HH24:MI')='1 00:00', r::text;
 PERFORM t_as(o); r := fn_club_promo_engine(c);
 ASSERT (SELECT x #>> '{budget,used_up}' FROM jsonb_array_elements(r->'campaigns') x WHERE x->>'id'=dep::text)='true', 'the owner cannot see it';
 -- A payment that fits what is left still goes through without telling again; one that does not says when.
 DELETE FROM notifications;
 a := t_player(c); PERFORM t_deposit(c,a,20,interval '1 hour'); PERFORM t_as(a);
 ASSERT fn_club_promo_claim(c,dep)->>'paid'='true';
 ASSERT t_told(o,'promo_budget')=0;
 b := t_player(c); PERFORM t_deposit(c,b,200,interval '1 hour'); PERFORM t_as(b);
 r := fn_club_promo_claim(c,dep);
 ASSERT r->>'reason'='budget' AND r ? 'resets_at' AND NOT EXISTS(SELECT 1 FROM smarter_private.promo_campaign_claims WHERE user_id=b), r::text;
 -- An empty fund is not a used-up week, and promises no date.
 UPDATE smarter_private.promo_campaigns SET max_bonus=250, weekly_budget=50000 WHERE id=dep;
 UPDATE union_wallets SET promo_wallet=1;
 r := fn_club_promo_claim(c,dep);
 ASSERT r->>'state'='gone' AND r->>'reason'='fund' AND NOT r ? 'resets_at', r::text;
 UPDATE union_wallets SET promo_wallet=100000;
 ASSERT fn_club_promo_claim(c,dep)->>'paid'='true';
 -- A notice that cannot be written never stops the payment.
 a := t_player(c); PERFORM t_deposit(c,a,1000,interval '1 hour'); PERFORM t_as(a);
 UPDATE smarter_private.promo_campaigns SET weekly_budget=smarter_private.promo_week_spent(dep)+260 WHERE id=dep;
 DELETE FROM smarter_private.promo_budget_notices;
 ALTER TABLE notifications ADD CONSTRAINT no_budget CHECK (data->>'source' IS DISTINCT FROM 'promo_budget') NOT VALID;
 ASSERT fn_club_promo_claim(c,dep)->>'paid'='true';
 ASSERT (SELECT chip_balance FROM club_members WHERE user_id=a)=250;
 ALTER TABLE notifications DROP CONSTRAINT no_budget;
 UPDATE smarter_private.promo_campaigns SET weekly_budget=50000 WHERE id=dep;
END $$;

-- Delivery and owner tools run against a real authenticated fixture in
-- this disposable cluster. Roll back the fixture so the financial proofs
-- below retain the precise balances and requests they established.
BEGIN;
DO $proof$
DECLARE
 c uuid := (SELECT club_id FROM union_clubs LIMIT 1);
 dep uuid := (SELECT id FROM smarter_private.promo_campaigns WHERE kind='deposit_match' AND status='live' LIMIT 1);
 o uuid := current_setting('t.o')::uuid;
 a uuid; b uuid; staff uuid; stranger uuid; msg uuid; conv uuid; app uuid:=gen_random_uuid();
 v jsonb; q jsonb; old jsonb; key uuid; n int; v_messages int;
BEGIN
 a:=t_player(c); b:=t_player(c); staff:=t_player(c,NULL,true,false,'co_owner'); stranger:=t_player(c);
 UPDATE profiles SET player_number='771122',username='test-player' WHERE id=a;
 INSERT INTO push_subscriptions VALUES(o,true);
 PERFORM t_as(a);
 ASSERT public.fn_manage_deposit_requests(c,'read','{}')->>'allowed'='false';
 ASSERT public.fn_my_first_deposit_request(c,dep)->>'can_request'='true';
 INSERT INTO responsible_gaming_limits VALUES(a,now()+interval '1 day',NULL);
 ASSERT public.fn_my_first_deposit_request(c,dep)->>'can_request'='false';
 BEGIN PERFORM public.fn_club_promo_deposit_request(c,dep); RAISE EXCEPTION 'Self excluded player requested'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 DELETE FROM responsible_gaming_limits WHERE user_id=a;
 -- Simulated storage failure after authorization cannot erase the lead.
 ALTER TABLE social_messages ADD CONSTRAINT fixture_refuse CHECK (media_metadata->>'source' IS DISTINCT FROM 'promo_deposit_request') NOT VALID;
 v:=public.fn_club_promo_deposit_request(c,dep);
 ASSERT v @> '{"recorded":true,"messaged":false,"delivery":"failed","notified":true}',v::text;
 key:=(v->>'request_id')::uuid;
 ASSERT (v#>>'{terms,match_percent}')::numeric>0 AND (v#>>'{terms,max_bonus}')::numeric>0;
 ASSERT NOT EXISTS(SELECT FROM social_messages WHERE sender_id=a);
 ASSERT EXISTS(SELECT FROM push_outbox x JOIN notifications n0 ON n0.id=x.related_entity_id
   WHERE n0.data->>'request_id'=key::text AND x.recipient_user_id=o AND n0.message NOT LIKE '%771122%');
 ALTER TABLE social_messages DROP CONSTRAINT fixture_refuse;
 PERFORM t_as(stranger);
 ASSERT public.fn_retry_first_deposit_message(key)->>'recorded'='false';
 PERFORM t_as(a);
 ASSERT public.fn_retry_first_deposit_message(key)->>'messaged'='false';
 UPDATE smarter_private.promo_deposit_requests SET attempted_at=now()-interval '2 minutes' WHERE id=key;
 v:=public.fn_retry_first_deposit_message(key);
 ASSERT v @> '{"recorded":true,"messaged":true,"delivery":"delivered"}',v::text;
 msg:=(v->>'message_id')::uuid; conv:=(v->>'conversation_id')::uuid;
 ASSERT public.fn_retry_first_deposit_message(key)->>'message_id'=msg::text;
 ASSERT (SELECT count(*) FROM social_messages WHERE sender_id=a)=1;
 ASSERT NOT EXISTS(SELECT FROM smarter_private.promo_campaign_claims WHERE user_id=a);
 -- A receipt written before terms snapshots existed must survive a replay.
 UPDATE smarter_private.promo_deposit_requests SET terms=NULL WHERE id=key;
 ASSERT public.fn_club_promo_deposit_request(c,dep)->>'message_id'=msg::text;
 UPDATE smarter_private.promo_deposit_requests SET terms=v->'terms' WHERE id=key;
 ASSERT public.fn_my_first_deposit_threads()='[]'::jsonb;
 PERFORM t_as(o);
 ASSERT public.fn_my_first_deposit_threads() @> jsonb_build_array(jsonb_build_object('message_id',msg,'recipient_id',o,'player_id',a));
 v:=public.fn_manage_deposit_requests(c,'read','{"search":"771122"}');
 ASSERT v->>'allowed'='true' AND v->>'total'='1' AND (v#>>'{health,push}')::boolean,v::text;
 q:=v#>'{requests,0}';
 ASSERT q->>'conversation_id'=conv::text AND (q->>'unread')::boolean AND q->>'assigned_id'=o::text,q::text;
 old:=jsonb_build_object('request_id',key,'updated_at',q->>'updated_at','search','771122');
 v:=public.fn_manage_deposit_requests(c,'seen',old);
 ASSERT v#>>'{requests,0,unread}'='false';
 v:=public.fn_manage_deposit_requests(c,'note',old||'{"note":"Check Details"}');
 ASSERT v#>>'{requests,0,note}'='Check Details';
 BEGIN PERFORM public.fn_manage_deposit_requests(c,'dismiss',old); RAISE EXCEPTION 'Stale write succeeded'; EXCEPTION WHEN raise_exception THEN IF SQLERRM NOT LIKE 'Request Changed%' THEN RAISE; END IF; END;
 old:=old||jsonb_build_object('updated_at',v#>>'{requests,0,updated_at}');
 BEGIN PERFORM public.fn_manage_deposit_requests(c,'assign',old||jsonb_build_object('assignee_id',stranger)); RAISE EXCEPTION 'Assigned to player'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 v:=public.fn_manage_deposit_requests(c,'assign',old||jsonb_build_object('assignee_id',staff));
 ASSERT v#>>'{requests,0,assigned_id}'=staff::text;
 PERFORM t_as(staff);
 v:=public.fn_manage_deposit_requests(c,'read','{"search":"771122"}');
 ASSERT v#>>'{requests,0,conversation_id}' IS NULL AND v#>>'{requests,0,can_contact}'='true';
 BEGIN PERFORM public.fn_manage_deposit_requests(c,'availability','{"available":false}'); RAISE EXCEPTION 'Staff changed owner'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 INSERT INTO notification_preferences(user_id,marketing_enabled) VALUES(a,false);
 ASSERT public.fn_manage_deposit_requests(c,'read','{"search":"771122"}')#>>'{requests,0,can_contact}'='false';
 DELETE FROM notification_preferences WHERE user_id=a;
 old:=old||jsonb_build_object('updated_at',v#>>'{requests,0,updated_at}');
 v:=public.fn_manage_deposit_requests(c,'dismiss',old||'{"filter":"archived"}');
 ASSERT v->>'total'='1' AND v#>>'{requests,0,dismissed_at}' IS NOT NULL;
 old:=old||jsonb_build_object('updated_at',v#>>'{requests,0,updated_at}');
 v:=public.fn_manage_deposit_requests(c,'restore',old);
 ASSERT v->>'total'='1' AND v#>>'{requests,0,dismissed_at}' IS NULL;
 PERFORM t_as(a);
 ASSERT NOT public.fn_my_first_deposit_request(c,dep) ? 'note';
 UPDATE social_conversation_participants SET last_read_at=clock_timestamp(),read_receipts_enabled=false WHERE conversation_id=conv AND user_id=o;
 ASSERT public.fn_my_first_deposit_request(c,dep)->>'delivery'='delivered';
 UPDATE social_conversation_participants SET read_receipts_enabled=true WHERE conversation_id=conv AND user_id=o;
 ASSERT public.fn_my_first_deposit_request(c,dep)->>'delivery'='read';
 INSERT INTO social_messages(conversation_id,sender_id,content) VALUES(conv,o,'How Can I Help?');
 ASSERT public.fn_my_first_deposit_request(c,dep)->>'status'='answered';
 PERFORM t_as(o);
 PERFORM public.fn_manage_deposit_requests(c,'backup',jsonb_build_object('backup_id',staff));
 PERFORM public.fn_manage_deposit_requests(c,'availability','{"available":false}');
 PERFORM t_as(b);
 ASSERT public.fn_my_first_deposit_request(c,dep)->>'available'='false';
 v:=public.fn_club_promo_deposit_request(c,dep);
 ASSERT EXISTS(SELECT FROM smarter_private.promo_deposit_requests WHERE id=(v->>'request_id')::uuid AND assigned_id=staff AND dm_recipient=o);
 PERFORM t_as(o);
 INSERT INTO social_conversations(is_group,is_request) VALUES(false,false) RETURNING id INTO conv;
 INSERT INTO social_conversation_participants(conversation_id,user_id) VALUES(conv,app),(conv,o);
 INSERT INTO bug_report_routing VALUES(true,app,o,conv);
 v:=public.fn_manage_deposit_requests(c,'test','{}');
 ASSERT v->>'feedback' LIKE 'Test DM Sent%',v::text;
 DELETE FROM push_outbox WHERE related_entity_id=(SELECT test_notice FROM smarter_private.promo_deposit_hosts WHERE club_id=c AND host_id=c);
 ASSERT public.fn_manage_deposit_requests(c,'read','{}')#>>'{health,push}'='false','missing push incorrectly reported healthy';
 PERFORM public.fn_manage_deposit_requests(c,'test','{}');
 ASSERT (SELECT count(*) FROM social_messages WHERE sender_id=app)=1;
 UPDATE smarter_private.promo_deposit_requests SET terms=NULL,dm_message_id=NULL,dm_recipient=NULL,last_asked_at='2026-12-25' WHERE user_id=b;
 v:=public.fn_manage_deposit_requests(c,'summary','{}');
 ASSERT v->>'feedback' LIKE 'Summary Sent%',v::text;
 PERFORM public.fn_manage_deposit_requests(c,'summary','{}');
 ASSERT (SELECT count(*) FROM social_messages WHERE sender_id=app)=2;
 ASSERT (SELECT count(*) FROM social_messages WHERE sender_id=b)=1;
 -- Recording prior contact never sends a message. Old SMS rows have no handler.
 UPDATE smarter_private.promo_deposit_requests SET assigned_id=NULL WHERE user_id=b;
 INSERT INTO notification_preferences(user_id,marketing_enabled) VALUES(b,false);
 SELECT jsonb_build_object('request_id',id,'updated_at',updated_at) INTO STRICT old
 FROM smarter_private.promo_deposit_requests WHERE user_id=b;
 SELECT count(*) INTO n FROM notifications;
 SELECT count(*) INTO v_messages FROM social_messages;
 v:=public.fn_manage_deposit_requests(c,'contacted',old);
 ASSERT EXISTS(SELECT FROM smarter_private.promo_deposit_requests r
   CROSS JOIN LATERAL smarter_private.deposit_progress(r) d
   WHERE r.user_id=b AND r.assigned_id=o AND d.status='answered'
    AND r.dm_message_id IS NULL AND r.request_history->-1->>'event'='contacted');
 ASSERT NOT smarter_private.deposit_contact(b,o,true);
 PERFORM t_as(staff);
 BEGIN PERFORM public.fn_manage_deposit_requests(c,'contacted',old);
 RAISE EXCEPTION 'Stale contact won'; EXCEPTION WHEN raise_exception THEN IF SQLERRM NOT LIKE 'Request Changed%' THEN RAISE; END IF; END;
 ASSERT (SELECT count(*) FROM notifications)=n AND (SELECT count(*) FROM social_messages)=v_messages;
 ASSERT NOT EXISTS(SELECT FROM smarter_private.promo_campaign_claims WHERE user_id=b);
END
$proof$;
ROLLBACK;


-- 9. PHONE FIRST, and DEPOSIT REQUESTS to two hosts.
DO $$
DECLARE c uuid := (SELECT club_id FROM union_clubs LIMIT 1); dep uuid := (SELECT id FROM smarter_private.promo_campaigns WHERE kind='deposit_match');
 o uuid := current_setting('t.o')::uuid; ag uuid; a uuid; b uuid; r jsonb; e jsonb; q uuid;
BEGIN
 DELETE FROM notifications;
 ag := t_player(c,NULL,true,false,'agent'); a := t_player(c,NULL,false); b := t_player(c,ag);
 PERFORM t_as(ag); PERFORM fn_club_promo_deposit_host(c,'{"enabled":true,"phone":"3125550111"}');
 PERFORM t_as(a); r := t_card(c,dep);
 ASSERT r->>'state'='deposit' AND r->>'needs_phone'='true', r::text;
 PERFORM t_as(b); r := t_card(c,dep);
 ASSERT r->>'needs_phone'='false' AND r->>'contact_phone'='+13125550111' AND (r->>'winnings_play_through')::numeric=2 AND (r->>'play_through')::numeric=4, r::text;
 -- The club's player asks the club, the agent's asks the agent. A double press is one ask.
 PERFORM t_as(a);
 INSERT INTO messenger_blocked VALUES(o,a);
 BEGIN PERFORM fn_club_promo_deposit_request(c,dep); RAISE EXCEPTION 'blocked DM succeeded';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 ASSERT NOT EXISTS(SELECT FROM smarter_private.promo_deposit_requests WHERE user_id=a);
 DELETE FROM messenger_blocked;
 ASSERT fn_club_promo_deposit_request(c,dep) @> '{"recorded":true,"messaged":true,"notified":true}';
 ASSERT fn_club_promo_deposit_request(c,dep) @> '{"recorded":true,"messaged":true,"notified":false}';
 PERFORM t_as(b); ASSERT fn_club_promo_deposit_request(c,dep)->>'notified'='true';
 ASSERT (SELECT count(*) FROM social_messages WHERE sender_id IN (a,b))=2;
 ASSERT (SELECT count(*) FROM social_messages m JOIN social_conversation_participants p USING(conversation_id)
   WHERE (m.sender_id=a AND p.user_id=o OR m.sender_id=b AND p.user_id=ag)
     AND m.content LIKE '%First Deposit Bonus%Demo%')=2;
 ASSERT t_told(o,'promo_deposit_request')=1 AND t_told(ag,'promo_deposit_request')=1;
 ASSERT (SELECT title FROM notifications WHERE user_id=ag)='New Club Request', 'the lock screen must not identify the player or the bonus';
 ASSERT fn_club_promo_deposit_requests(c)->>'allowed'='false', 'a player read who asked';
 PERFORM t_as(o); e := fn_club_promo_deposit_requests(c);
 ASSERT e->>'scope'='club' AND jsonb_array_length(e->'requests')=1 AND (e->>'waiting')::int=1 AND e #>> '{requests,0,status}'='waiting'
  AND e #>> '{requests,0,player_number}' LIKE '77%' AND (e #>> '{requests,0,times}')::int=1, e::text;
 ASSERT NOT e::text ~* 'phone|\+1', 'a phone number left the server';
 PERFORM t_as(ag); e := fn_club_promo_deposit_requests(c);
 ASSERT e->>'scope'='agent' AND jsonb_array_length(e->'requests')=1, e::text;
 q := (e #>> '{requests,0,id}')::uuid;
 -- The owner cannot put away the agent's request; the agent can, and asking again brings it back.
 PERFORM t_as(o); PERFORM fn_club_promo_deposit_requests(c,q);
 PERFORM t_as(ag); ASSERT jsonb_array_length(fn_club_promo_deposit_requests(c)->'requests')=1;
 ASSERT fn_club_promo_deposit_requests(c,q)->'requests'='[]'::jsonb;
 UPDATE smarter_private.promo_deposit_requests SET last_asked_at=now()-interval '2 hours', notified_at=now()-interval '2 hours' WHERE id=q;
 PERFORM t_as(b); ASSERT fn_club_promo_deposit_request(c,dep)->>'notified'='false', 'told twice in a day';
 PERFORM t_as(ag); e := fn_club_promo_deposit_requests(c);
 ASSERT (e #>> '{requests,0,times}')::int=2, e::text;
 UPDATE smarter_private.promo_deposit_requests SET notified_at=now()-interval '25 hours' WHERE id=q;
 PERFORM t_as(b); ASSERT fn_club_promo_deposit_request(c,dep)->>'notified'='true';
 -- The status is the deposit's own, then the claim's.
 UPDATE smarter_private.promo_deposit_requests SET asked_at=now()-interval '2 hours' WHERE id=q;
 PERFORM t_deposit(c,b,40,interval '1 hour');
 PERFORM t_as(ag); ASSERT fn_club_promo_deposit_requests(c) #>> '{requests,0,status}'='deposited';
 UPDATE chip_transactions SET is_reversed=true WHERE to_user_id=b;
 ASSERT fn_club_promo_deposit_requests(c) #>> '{requests,0,status}'='waiting', 'a returned deposit still reads as one';
 UPDATE chip_transactions SET is_reversed=false WHERE to_user_id=b;
 PERFORM t_as(b); r := fn_club_promo_deposit_request(c,dep);
 ASSERT r = '{"recorded":false,"state":"open"}', r::text;
 ASSERT fn_club_promo_claim(c,dep)->>'paid'='true';
 PERFORM t_as(ag); ASSERT fn_club_promo_deposit_requests(c) #>> '{requests,0,status}'='claimed';
 -- Not a member, not a campaign, not signed in.
 PERFORM t_as(gen_random_uuid()); ASSERT fn_club_promo_deposit_request(c,dep)->>'recorded'='false';
 PERFORM t_as(a); ASSERT fn_club_promo_deposit_request(c,gen_random_uuid())->>'state'='hidden';
 PERFORM set_config('request.jwt.claim.sub','',false);
 BEGIN PERFORM fn_club_promo_deposit_request(c,dep); RAISE EXCEPTION 'Signed Out'; EXCEPTION WHEN invalid_authorization_specification THEN NULL; END;
 -- A notice that cannot be written keeps the request.
 b := t_player(c); PERFORM t_as(b);
 ALTER TABLE notifications ADD CONSTRAINT no_req CHECK (data->>'source' IS DISTINCT FROM 'promo_deposit_request') NOT VALID;
 ASSERT fn_club_promo_deposit_request(c,dep) @> '{"recorded":true,"messaged":true,"notified":false}';
 ALTER TABLE notifications DROP CONSTRAINT no_req;
 ASSERT fn_club_promo_deposit_request(c,dep)->>'notified'='true', 'a lost notice was never sent again';
END $$;

-- 10. A HOST WHO IS OFF is reminded by the players who could not see it.
DO $$
DECLARE c uuid := (SELECT club_id FROM union_clubs LIMIT 1); un uuid := 'fade0000-0000-0000-0000-000000000001'; c2 uuid := gen_random_uuid(); o2 uuid := gen_random_uuid();
 ag uuid; p1 uuid; p2 uuid; old uuid; m text;
BEGIN
 DELETE FROM notifications;
 INSERT INTO clubs VALUES(c2,o2,un,false,0); INSERT INTO union_clubs VALUES(un,c2);
 ag := t_player(c2,NULL,true,false,'agent'); p1 := t_player(c2,ag); p2 := t_player(c2,ag); old := t_player(c2,ag);
 -- Already deposited long ago: nothing is being missed, so nobody is told.
 PERFORM t_deposit(c2,old,50,interval '40 days');
 PERFORM t_as(old); PERFORM fn_club_promo_offer_tap(c2,'page');
 PERFORM t_as(p1); PERFORM fn_club_promo_offer_tap(c2,'claim');
 ASSERT NOT EXISTS(SELECT 1 FROM notifications);
 -- Club and agent are both off: the club owner comes first.
 PERFORM fn_club_promo_offer_tap(c2,'page');
 ASSERT t_told(o2,'promo_host_reminder')=1 AND t_told(ag,'promo_host_reminder')=0;
 ASSERT (SELECT message FROM notifications WHERE user_id=o2) LIKE '1 Of Your Players Has %';
 PERFORM t_as(p2); PERFORM fn_club_promo_offer_tap(c2,'page'), fn_club_promo_offer_tap(c2,'page');
 ASSERT t_told(o2,'promo_host_reminder')=1, 'reminded twice in a week';
 UPDATE smarter_private.promo_host_reminders SET last_sent_at=now()-interval '8 days';
 PERFORM fn_club_promo_offer_tap(c2,'page');
 ASSERT (SELECT count(*) FROM notifications WHERE user_id=o2 AND message LIKE '2 Of Your Players Have %')=1;
 UPDATE smarter_private.promo_host_reminders SET last_sent_at=now()-interval '8 days';
 PERFORM fn_club_promo_offer_tap(c2,'page');
 UPDATE smarter_private.promo_host_reminders SET last_sent_at=now()-interval '80 days';
 PERFORM fn_club_promo_offer_tap(c2,'page');
 ASSERT t_told(o2,'promo_host_reminder')=3, 'more than three reminders';
 -- The owner turns it on: now it is the agent who is stopping it.
 PERFORM t_as(o2); PERFORM fn_club_promo_deposit_host(c2,'{"enabled":true,"phone":"7085550102"}');
 PERFORM t_as(p1); PERFORM fn_club_promo_offer_tap(c2,'page');
 ASSERT t_told(ag,'promo_host_reminder')=1 AND t_told(o2,'promo_host_reminder')=3;
 -- On, then off again by choice: never reminded again.
 PERFORM t_as(ag); PERFORM fn_club_promo_deposit_host(c2,'{"enabled":true,"phone":"7085550103"}'); PERFORM fn_club_promo_deposit_host(c2,'{"enabled":false}');
 UPDATE smarter_private.promo_host_reminders SET last_sent_at=now()-interval '80 days';
 PERFORM t_as(p1); PERFORM fn_club_promo_offer_tap(c2,'page');
 ASSERT t_told(ag,'promo_host_reminder')=1;
 -- A failure in the count never fails the tap.
 PERFORM t_as(p2); ALTER TABLE smarter_private.promo_deposit_hosts RENAME TO gone_away;
 PERFORM fn_club_promo_offer_tap(c2,'page');
 ALTER TABLE smarter_private.gone_away RENAME TO promo_deposit_hosts;
 ASSERT (SELECT taps FROM smarter_private.club_promo_offer_taps WHERE user_id=p2 AND offer='page')=6;
END $$;

-- 11. THE RELOAD BONUS: weekly, never the first deposit, on new money only.
DO $$
DECLARE c uuid := (SELECT club_id FROM union_clubs LIMIT 1); dep uuid := (SELECT id FROM smarter_private.promo_campaigns WHERE kind='deposit_match');
 o uuid := current_setting('t.o')::uuid; rl uuid; a uuid; b uuid; r jsonb; e jsonb; d1 uuid; k uuid;
 other uuid := (SELECT id FROM clubs WHERE union_id IS NULL);
BEGIN
 PERFORM t_as(o);
 BEGIN
  PERFORM fn_club_promo_engine(c,'save','[{"fund":"union","kind":"deposit_reload","title":"Reload","banner":"fallback","icon":"claim-reward","match_percent":10,"min_deposit":20,"max_bonus":100,"weekly_budget":1000,"cadence":"daily"}]');
  RAISE EXCEPTION 'A Daily Reload Saved';
 EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
 e := fn_club_promo_engine(c,'save','[{"fund":"union","kind":"deposit_reload","title":"Weekly Reload Bonus","banner":"fallback","icon":"claim-reward","match_percent":10,"min_deposit":20,"max_bonus":100,"weekly_budget":1000,"cadence":"weekly"},{"fund":"union","kind":"deposit_reload","title":"Second Reload","banner":"fallback","icon":"claim-reward","match_percent":10,"min_deposit":20,"max_bonus":100,"weekly_budget":1000,"cadence":"weekly"}]');
 rl := (e #>> '{saved,0}')::uuid;
 PERFORM fn_club_promo_engine(c,'status',jsonb_build_object('id',rl,'status','live'));
 BEGIN
  PERFORM fn_club_promo_engine(c,'status',jsonb_build_object('id',e #>> '{saved,1}','status','live'));
  RAISE EXCEPTION 'Two Reloads Running';
 EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
 UPDATE smarter_private.promo_campaigns SET starts_at=now()-interval '30 days' WHERE id IN (rl,dep);
 e := fn_club_promo_deposit_host(c);
 ASSERT e->>'title'='First Deposit Bonus' AND (e->>'ceiling')::numeric=250 AND jsonb_array_length(e->'offers')=2 AND e->>'enabled'='true', e::text;
 -- A new player is offered the first deposit bonus and not the reload; their first deposit is matched once.
 a := t_player(c); PERFORM t_as(a);
 ASSERT t_card(c,rl) IS NULL AND t_card(c,dep)->>'state'='deposit';
 d1 := t_deposit(c,a,100,interval '3 hours');
 ASSERT fn_club_promo_claim(c,rl)->>'state'='deposit', 'a first deposit was matched as a reload';
 ASSERT (fn_club_promo_claim(c,dep)->>'amount')::numeric=25;
 r := t_card(c,rl);
 ASSERT r->>'state'='deposit' AND r->>'contact_phone'='+17085550100' AND (r->>'min_deposit')::numeric=20, r::text;
 ASSERT fn_club_promo_deposit_request(c,rl)->>'recorded'='true';
 ASSERT EXISTS(SELECT 1 FROM notifications WHERE user_id=o AND title='Player Wants To Make A Deposit');
 -- Under the smallest deposit, still inside the take-back window, then paid.
 PERFORM t_deposit(c,a,19,interval '100 minutes');
 ASSERT fn_club_promo_claim(c,rl)->>'state'='deposit';
 k := t_deposit(c,a,200,interval '90 minutes');
 UPDATE chip_transactions SET reversible_until=now()+interval '5 minutes' WHERE id=k;
 r := fn_club_promo_claim(c,rl); ASSERT r->>'state'='waiting' AND (r->>'amount')::numeric=20, r::text;
 UPDATE chip_transactions SET reversible_until=now()-interval '5 minutes' WHERE id=k;
 r := fn_club_promo_claim(c,rl); ASSERT r->>'paid'='true' AND (r->>'amount')::numeric=20, r::text;
 -- One a week: another deposit this week waits for next week's.
 PERFORM t_deposit(c,a,500,interval '80 minutes');
 -- 'claimed' is this week's answer. On a Monday before 1:20 AM both deposits are last week's and the new week is open.
 IF date_trunc('week',now()-interval '90 minutes','America/Chicago')=date_trunc('week',now()-interval '80 minutes','America/Chicago')
  AND date_trunc('week',now()-interval '80 minutes','America/Chicago')=date_trunc('week',now(),'America/Chicago') THEN
  ASSERT fn_club_promo_claim(c,rl)->>'state'='claimed';
 END IF;
 UPDATE smarter_private.promo_campaign_claims SET period='2000-W01', paid_at=now()-interval '20 days' WHERE campaign_id=rl;
 r := fn_club_promo_claim(c,rl); ASSERT r->>'paid'='true' AND (r->>'amount')::numeric=50, r::text;
 -- The same chips out and back in are not new money.
 b := t_player(c); PERFORM t_as(b);
 PERFORM t_deposit(c,b,1000,interval '40 days'); PERFORM t_out(c,b,1000,interval '2 days'), t_deposit(c,b,1000,interval '1 day');
 ASSERT fn_club_promo_claim(c,rl)->>'reason'='returned', 'cashed out and sent back in earned a bonus';
 -- Deposit 100, cash it out, deposit it again: an earlier deposit never pays for its own cash out.
 b := t_player(c); PERFORM t_as(b);
 PERFORM t_deposit(c,b,100,interval '4 days'); ASSERT (fn_club_promo_claim(c,dep)->>'amount')::numeric=25;
 PERFORM t_out(c,b,100,interval '3 days'), t_deposit(c,b,100,interval '2 days');
 r := fn_club_promo_claim(c,rl); ASSERT r->>'reason'='returned' AND NOT r ? 'paid', 'the same chips earned a second bonus '||r::text;
 -- The same chips cashed out in another club are not new here either.
 b := t_player(c); PERFORM t_as(b); INSERT INTO club_members(club_id,user_id) VALUES(other,b);
 PERFORM t_deposit(other,b,100,interval '4 days'), t_out(other,b,100,interval '3 days'), t_deposit(c,b,100,interval '2 days');
 r := fn_club_promo_claim(c,rl); ASSERT r->>'reason'='returned' AND NOT r ? 'paid', 'chips from another club read as new '||r::text;
 -- Played and lost, then a clean reload: paid in full, with an old cash out and a cash out request that was sent back.
 b := t_player(c); PERFORM t_as(b);
 PERFORM t_deposit(c,b,100,interval '20 days'), t_out(c,b,60,interval '12 days'), t_deposit(c,b,100,interval '4 days'), t_deposit(c,b,90,interval '2 days');
 INSERT INTO chip_ledger(from_type,from_entity_id,to_type,to_entity_id,amount,category,club_id,created_at) VALUES
  ('player_wallet',b,'escrow',b,40,'escrow_hold',c,now()-interval '3 days'),('escrow',b,'player_wallet',b,40,'escrow_release',c,now()-interval '70 hours');
 r := fn_club_promo_claim(c,rl); ASSERT r->>'paid'='true' AND (r->>'amount')::numeric=10, r::text;
 -- Part cashed out before it: only the rest is new. Part cashed out after it: only what was kept.
 b := t_player(c); PERFORM t_as(b);
 PERFORM t_deposit(c,b,50,interval '40 days'), t_out(c,b,30,interval '3 days'), t_deposit(c,b,100,interval '2 days');
 r := fn_club_promo_claim(c,rl); ASSERT (r->>'amount')::numeric=7, r::text;
 b := t_player(c); PERFORM t_as(b);
 PERFORM t_deposit(c,b,50,interval '40 days'), t_deposit(c,b,100,interval '2 days'), t_out(c,b,60,interval '1 day');
 r := fn_club_promo_claim(c,rl); ASSERT (r->>'amount')::numeric=4, r::text;
 -- A deposit keeps its own week and can be claimed for seven days.
 b := t_player(c); PERFORM t_as(b);
 PERFORM t_deposit(c,b,50,interval '40 days'), t_deposit(c,b,100,interval '6 days 20 hours');
 r := fn_club_promo_claim(c,rl); ASSERT r->>'paid'='true', r::text;
 ASSERT (SELECT period FROM smarter_private.promo_campaign_claims WHERE user_id=b)=to_char((now()-interval '6 days 20 hours') AT TIME ZONE 'America/Chicago','IYYY-"W"IW');
 b := t_player(c); PERFORM t_as(b);
 PERFORM t_deposit(c,b,50,interval '40 days'), t_deposit(c,b,100,interval '7 days 1 hour');
 ASSERT fn_club_promo_claim(c,rl)->>'state'='deposit';
 -- The same phone rule as the first deposit bonus, and the same host switch.
 PERFORM t_deposit(c,b,100,interval '1 hour');
 UPDATE ca_signup_promo_verified_phones SET phone_hash=(SELECT phone_hash FROM smarter_private.promo_campaign_claims WHERE campaign_id=rl AND user_id=a AND period<>'2000-W01') WHERE user_id=b;
 IF date_trunc('week',now()-interval '1 hour','America/Chicago')=date_trunc('week',now()-interval '80 minutes','America/Chicago') THEN
  ASSERT fn_club_promo_claim(c,rl)->>'reason'='phone_used';
 END IF;
 PERFORM t_as(o); PERFORM fn_club_promo_deposit_host(c,'{"enabled":false}');
 PERFORM t_as(b); ASSERT fn_club_promo_claim(c,rl) = '{"state":"hidden"}' AND t_card(c,rl) IS NULL, 'a hidden answer said why';
 PERFORM t_as(o); PERFORM fn_club_promo_deposit_host(c,'{"enabled":true,"phone":"7085550100"}');
END $$;

-- 12. AUDIENCE: quiet is about hands dealt. New is not quiet, today does not count, and an offer shown stays.
DO $$
DECLARE c uuid := (SELECT club_id FROM union_clubs LIMIT 1); o uuid := current_setting('t.o')::uuid; dr uuid; e jsonb; d date := (now() AT TIME ZONE 'UTC')::date;
 fresh uuid; busy uuid; seven uuid; back uuid; h uuid;
BEGIN
 PERFORM t_as(o);
 BEGIN PERFORM fn_club_promo_engine(c,'save','[{"fund":"union","kind":"chip_drop","title":"Bad","banner":"fallback","icon":"claim-reward","reward":1,"weekly_budget":9,"audience":"quiet_3"}]');
  RAISE EXCEPTION 'Unknown Audience Saved'; EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
 e := fn_club_promo_engine(c,'save','[{"fund":"union","kind":"chip_drop","title":"We Miss You","banner":"fallback","icon":"claim-reward","reward":3,"weekly_budget":300,"audience":"quiet_7"}]');
 dr := (e #>> '{saved,0}')::uuid;
 PERFORM fn_club_promo_engine(c,'status',jsonb_build_object('id',dr,'status','live'));
 -- A page from before audiences existed edits the title and does not open it to everyone.
 PERFORM fn_club_promo_engine(c,'save',jsonb_build_array(jsonb_build_object('id',dr,'title','We Miss You','banner','fallback','icon','claim-reward','reward',3,'weekly_budget',300)));
 ASSERT (SELECT audience FROM smarter_private.promo_campaigns WHERE id=dr)='quiet_7';
 fresh := t_player(c); busy := t_player(c); seven := t_player(c); back := t_player(c); h := t_player(c,NULL,true,true);
 INSERT INTO club_member_daily_stats(user_id,club_id,stat_date) VALUES
  (busy,c,d-20),(busy,gen_random_uuid(),d-6),(seven,c,d-7),(back,c,d-9),(back,c,d),(h,c,d-7);
 PERFORM t_as(fresh); ASSERT t_card(c,dr) IS NULL, 'a new account is not quiet';
 PERFORM t_as(busy); ASSERT fn_club_promo_claim(c,dr)->>'state'='hidden', 'playing in another club is playing';
 PERFORM t_as(h); ASSERT fn_club_promo_claim(c,dr)->>'paid'='true', 'a horse is treated the same';
 PERFORM t_as(back); ASSERT t_card(c,dr)->>'state'='open';
 PERFORM t_as(seven); ASSERT t_card(c,dr)->>'state'='open';
 PERFORM fn_club_promo_offer_tap(c,'page');
 UPDATE smarter_private.promo_campaign_reach SET offered_at=now()-interval '3 days' WHERE campaign_id=dr AND user_id=seven;
 INSERT INTO club_member_daily_stats(user_id,club_id,stat_date) VALUES(seven,c,d-1);
 ASSERT t_card(c,dr)->>'state'='open', 'playing took away an offer already shown';
 UPDATE smarter_private.promo_campaign_reach SET offered_at=now()-interval '8 days' WHERE campaign_id=dr AND user_id=seven;
 ASSERT t_card(c,dr) IS NULL;
 UPDATE smarter_private.promo_campaigns SET audience='quiet_14' WHERE id=dr;
 PERFORM t_as(back); ASSERT t_card(c,dr) IS NULL;
 UPDATE smarter_private.promo_campaigns SET status='ended' WHERE id=dr;
END $$;

-- 13. THE HELD-OUT GROUP and RESULTS.
DO $$
DECLARE c uuid := (SELECT club_id FROM union_clubs LIMIT 1); o uuid := current_setting('t.o')::uuid; dep uuid; e jsonb; x uuid; ps uuid[] := '{}';
 held int := 0; seen int := 0; heldp uuid; seenp uuid; r jsonb; s1 text; s2 text;
BEGIN
 UPDATE smarter_private.promo_campaigns SET status='ended' WHERE kind IN ('deposit_match','deposit_reload');
 PERFORM t_as(o);
 BEGIN PERFORM fn_club_promo_engine(c,'save','[{"fund":"union","kind":"chip_drop","title":"Bad","banner":"fallback","icon":"claim-reward","reward":1,"weekly_budget":9,"holdout_percent":51}]');
  RAISE EXCEPTION 'Held Out Too Many'; EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
 e := fn_club_promo_engine(c,'save','[{"fund":"union","kind":"deposit_match","title":"First Deposit Bonus","banner":"first-deposit","icon":"first-deposit","match_percent":25,"min_deposit":1,"max_bonus":100,"weekly_budget":5000,"holdout_percent":50}]');
 dep := (e #>> '{saved,0}')::uuid;
 PERFORM fn_club_promo_engine(c,'status',jsonb_build_object('id',dep,'status','live'));
 -- The switch carries over to the new campaign: it is the host's, not the offer's.
 FOR i IN 1..60 LOOP
  x := t_player(c); ps := ps || x; PERFORM t_as(x);
  s1 := t_card(c,dep)->>'state'; PERFORM fn_club_promo_offer_tap(c,'page'); s2 := t_card(c,dep)->>'state';
  ASSERT s1 IS NOT DISTINCT FROM s2, 'the group moved';
  IF s1 IS NULL THEN held := held+1; heldp := x; ASSERT fn_club_promo_claim(c,dep) = '{"state":"hidden"}';
  ELSE seen := seen+1; seenp := x; ASSERT s1='deposit'; END IF;
 END LOOP;
 ASSERT held BETWEEN 12 AND 48, format('held out %s of 60', held);
 ASSERT (SELECT count(*) FILTER (WHERE held_out)=held AND count(*) FILTER (WHERE NOT held_out)=seen FROM smarter_private.promo_campaign_reach WHERE campaign_id=dep);
 PERFORM fn_club_promo_offer_tap(c,'page');
 PERFORM t_as(heldp); ASSERT fn_club_promo_deposit_request(c,dep)->>'recorded'='false'; PERFORM fn_club_promo_opened(c,dep);
 PERFORM t_as(seenp); PERFORM fn_club_promo_opened(c,dep), fn_club_promo_deposit_request(c,dep);
 UPDATE smarter_private.promo_campaign_reach SET first_at=now()-interval '3 hours' WHERE campaign_id=dep;
 UPDATE smarter_private.promo_campaigns SET starts_at=now()-interval '5 hours' WHERE id=dep;
 PERFORM t_deposit(c,seenp,80,interval '2 hours'), t_deposit(c,heldp,30,interval '2 hours');
 ASSERT (fn_club_promo_claim(c,dep)->>'amount')::numeric=20;
 PERFORM t_as(heldp); ASSERT fn_club_promo_claim(c,dep)->>'state'='hidden';
 ASSERT fn_club_promo_results(c) = '{"allowed":false}', 'a player read the results';
 PERFORM t_as(o); r := fn_club_promo_results(c);
 SELECT v INTO r FROM jsonb_array_elements(r->'campaigns') v WHERE v->>'id'=dep::text;
 ASSERT (r->>'shown')::int=seen AND (r->>'opened')::int=1 AND (r->>'started')::int=1 AND (r->>'claimed')::int=1 AND (r->>'chips_paid')::numeric=20
  AND (r->>'first_deposits')::int=1 AND (r->>'depositors')::int=1 AND (r->>'chips_deposited')::numeric=80
  AND (r #>> '{held_out,players}')::int=held AND (r #>> '{held_out,first_deposits}')::int=1 AND (r #>> '{held_out,chips_deposited}')::numeric=30, r::text;
 -- A player already shown it is never held out later, and nobody is at 0.
 UPDATE smarter_private.promo_campaigns SET holdout_percent=0 WHERE id=dep;
 PERFORM t_as(heldp); ASSERT t_card(c,dep)->>'state'='open';
 PERFORM fn_club_promo_offer_tap(c,'page');
 ASSERT (SELECT NOT held_out AND first_at > now()-interval '1 minute' FROM smarter_private.promo_campaign_reach WHERE campaign_id=dep AND user_id=heldp);
 UPDATE smarter_private.promo_campaigns SET holdout_percent=50 WHERE id=dep;
 ASSERT fn_club_promo_claim(c,dep)->>'paid'='true';
 PERFORM set_config('t.dep',dep::text,false);
END $$;

-- 14. RECENT PAYOUTS: no names, members only, nothing under three players.
DO $$
DECLARE c uuid := (SELECT club_id FROM union_clubs LIMIT 1); lone uuid := (SELECT id FROM clubs WHERE union_id IS NULL); r jsonb; x uuid := (SELECT user_id FROM club_members WHERE club_id=(SELECT id FROM clubs WHERE union_id IS NULL) LIMIT 1);
BEGIN
 PERFORM t_as(t_player(c)); r := fn_club_promo_recent_payouts(c);
 ASSERT jsonb_array_length(r->'payouts')=5, r::text;
 ASSERT (SELECT bool_and((SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(p) k) = ARRAY['amount','paid_at','title']) FROM jsonb_array_elements(r->'payouts') p), r::text;
 ASSERT fn_club_promo_recent_payouts(lone)->'payouts'='[]'::jsonb;
 PERFORM t_as(x); ASSERT fn_club_promo_recent_payouts(lone)->'payouts'='[]'::jsonb, 'one payout names its player';
END $$;

-- 15. NO BROWSER ROLE reaches a table or function behind the doors.
DO $$
DECLARE f record;
BEGIN
 FOR f IN SELECT p.oid, p.proname FROM pg_proc p WHERE p.pronamespace='smarter_private'::regnamespace AND p.proname LIKE 'promo\_%' LOOP
  ASSERT NOT has_function_privilege('anon',f.oid,'execute') AND NOT has_function_privilege('authenticated',f.oid,'execute')
   AND NOT has_function_privilege('service_role',f.oid,'execute'), f.proname;
 END LOOP;
 FOR f IN SELECT c.oid, c.relname FROM pg_class c WHERE c.relnamespace='smarter_private'::regnamespace AND c.relkind='r' AND c.relname LIKE 'promo\_%' LOOP
  ASSERT NOT has_table_privilege('authenticated',f.oid,'select,insert,update,delete') AND (SELECT relrowsecurity FROM pg_class WHERE oid=f.oid), f.relname;
 END LOOP;
 FOR f IN SELECT p.oid, p.proname FROM pg_proc p WHERE p.pronamespace='public'::regnamespace AND p.proname LIKE 'fn\_club\_promo\_%' LOOP
  ASSERT NOT has_function_privilege('anon',f.oid,'execute') AND has_function_privilege('authenticated',f.oid,'execute'), f.proname;
 END LOOP;
END $$;
SELECT 'PROMO ENGINE PROOF PASSED' AS verdict;

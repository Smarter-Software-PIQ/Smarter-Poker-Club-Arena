-- The promo engine end to end on the real fn_promo_disburse. Run by scripts/ci/test-promo-engine.py
-- on a disposable PostgreSQL cluster, which passes transfer_file, ready_file and engine_file.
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
CREATE TABLE profiles(id uuid, phone_verified boolean, email_verified boolean);
CREATE TABLE ca_signup_promo_verified_phones(user_id uuid, phone_hash text);
CREATE TABLE anti_cheat_device_sightings(user_id uuid, device_id text);
CREATE TABLE ca_money_rpc_registry(proname text, status text, notes text);
CREATE TABLE ca_bankroll_challenge_entries(user_id uuid, status text, started_at timestamptz);
CREATE TABLE ca_promo_play_through_settings(id boolean, multiplier numeric, enforced_from timestamptz);
INSERT INTO ca_promo_play_through_settings VALUES(true,4,now()-interval '1 day');
CREATE TABLE notifications(user_id uuid,type text,title text,message text,data jsonb,action_url text);
CREATE TABLE unions(id uuid, owner_id uuid);
CREATE TABLE union_clubs(union_id uuid, club_id uuid);
CREATE TABLE clubs(id uuid, owner_id uuid, union_id uuid, is_union boolean, promo_balance numeric, updated_at timestamptz);
CREATE TABLE club_members(club_id uuid,user_id uuid,agent_id uuid,role text DEFAULT 'player',status text DEFAULT 'active',is_active boolean DEFAULT true,membership_lifecycle_status text DEFAULT 'active',chip_balance numeric DEFAULT 0,updated_at timestamptz);
CREATE TABLE union_wallets(union_id uuid,promo_wallet numeric,updated_at timestamptz);
CREATE TABLE chip_ledger(performed_by uuid,from_type text,from_entity_id uuid,from_label text,to_type text,to_entity_id uuid,to_label text,amount numeric,category text,club_id uuid,union_id uuid,description text,pre_from_balance numeric,post_from_balance numeric,pre_to_balance numeric,post_to_balance numeric,status text,created_at timestamptz DEFAULT clock_timestamp());
CREATE TABLE chip_transactions(id uuid DEFAULT gen_random_uuid(),club_id uuid,from_user_id uuid,to_user_id uuid,amount numeric,transaction_type text,notes text,metadata jsonb,balance_after numeric,created_at timestamptz DEFAULT clock_timestamp(),reversible_until timestamptz,is_reversed boolean,clawed_back boolean);
CREATE TABLE union_wallet_transactions(union_id uuid,club_id uuid,wallet text,direction text,amount numeric,balance_after numeric,tx_type text,notes text,created_by uuid);
SELECT set_config('t.o', gen_random_uuid()::text, false);
INSERT INTO unions VALUES('fade0000-0000-0000-0000-000000000001', current_setting('t.o')::uuid);
SELECT substring(pg_read_file(:'transfer_file') from '(?s)CREATE OR REPLACE FUNCTION public.fn_promo_disburse\(.*?\$function\$;') \gexec
-- The migration edits the function the referral migration installed.
SELECT substring(pg_read_file(:'ready_file') from '(?s)CREATE FUNCTION public.fn_club_promo_ready\(.*?\$fn\$;') \gexec
SELECT regexp_replace(pg_read_file(:'engine_file'), '(?s)DO \$precheck\$.*?\$precheck\$;', '') AS mig \gset
:mig
-- The host's switch (20261223045702) over the engine it edits.
SELECT regexp_replace(pg_read_file(:'host_file'), '(?s)DO \$precheck\$.*?\$precheck\$;', '') AS host_mig \gset
:host_mig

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
SELECT 'PROMO ENGINE PROOF PASSED' AS verdict;

-- Run only on a fresh disposable PostgreSQL cluster, from the repository root:
-- psql -v ON_ERROR_STOP=1 -v transfer_file="$PWD/$(echo supabase/migrations/20261213024000*)" -f tests/sql/midway-referral.sql
CREATE ROLE anon;
CREATE ROLE authenticated;
CREATE ROLE service_role;
CREATE SCHEMA smarter_private;
CREATE SCHEMA extensions;
CREATE EXTENSION pgcrypto SCHEMA extensions;
CREATE SCHEMA auth;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
CREATE FUNCTION fn_caller_session_is_live() RETURNS boolean LANGUAGE sql AS $$ SELECT true $$;
CREATE FUNCTION fn_caller_is_engine() RETURNS boolean LANGUAGE sql AS $$ SELECT current_setting('request.jwt.claim.role',true)='service_role' $$;
CREATE FUNCTION fn_platform_frozen() RETURNS boolean LANGUAGE sql AS $$ SELECT false $$;
CREATE FUNCTION fn_entry_purchases_frozen() RETURNS boolean LANGUAGE sql AS $$ SELECT false $$;
CREATE FUNCTION fn_ca_declare_ledger(text,text,uuid,uuid,text,text[]) RETURNS void LANGUAGE plpgsql AS $$ BEGIN RETURN; END $$;
CREATE TABLE auth.users(id uuid, created_at timestamptz, email_confirmed_at timestamptz, raw_app_meta_data jsonb);
CREATE TABLE profiles(id uuid, phone_verified boolean,email_verified boolean);
CREATE TABLE referrals(referrer_id uuid,referee_id uuid);
CREATE TABLE ca_signup_promo_verified_phones(user_id uuid,phone_hash text);
CREATE TABLE anti_cheat_device_sightings(user_id uuid,device_id text);
CREATE TABLE ca_money_rpc_registry(proname text,status text,notes text);
CREATE TABLE club_invite_attributions(id uuid,club_id uuid,user_id uuid,inviter_id uuid,fresh_signup boolean, status text,block_reason text,claimed_at timestamptz);
CREATE TABLE union_clubs(union_id uuid,club_id uuid);
CREATE TABLE clubs(id uuid,union_id uuid,is_union boolean);
CREATE TABLE unions(id uuid,owner_id uuid);
CREATE TABLE club_members(club_id uuid,user_id uuid,status text,chip_balance numeric,updated_at timestamptz);
CREATE TABLE union_wallets(union_id uuid,promo_wallet numeric,updated_at timestamptz);
CREATE TABLE chip_ledger(performed_by uuid,from_type text,from_entity_id uuid,from_label text,to_type text,to_entity_id uuid,to_label text,amount numeric,category text,club_id uuid,union_id uuid,description text,pre_from_balance numeric,post_from_balance numeric,pre_to_balance numeric,post_to_balance numeric);
CREATE TABLE chip_transactions(id uuid DEFAULT gen_random_uuid(),club_id uuid,from_user_id uuid,to_user_id uuid,amount numeric,transaction_type text,notes text,metadata jsonb,balance_after numeric);
CREATE TABLE union_wallet_transactions(union_id uuid,club_id uuid,wallet text,direction text,amount numeric,balance_after numeric,tx_type text,notes text,created_by uuid);
-- Load the maintained transfer body, leaving the unrelated preimage checks alone.
SELECT substring(pg_read_file(:'transfer_file') from '(?s)CREATE OR REPLACE FUNCTION public.fn_promo_disburse\(.*?\$function\$;') \gexec
\ir ../../supabase/migrations/20261221135926_midway_verified_club_referral_bonus.sql
DO $$
DECLARE
 u uuid:='fade0000-0000-0000-0000-000000000001';
 c uuid:=gen_random_uuid(); i uuid:=gen_random_uuid(); f uuid:=gen_random_uuid(); a uuid:=gen_random_uuid();
 d text:=gen_random_uuid()::text;
BEGIN
 INSERT INTO union_clubs VALUES(u,c);
 INSERT INTO union_wallets VALUES(u,0);
 INSERT INTO club_members VALUES(c,i,'active',7);
 INSERT INTO auth.users VALUES(f,now());
 INSERT INTO profiles VALUES(f,true,false);
 INSERT INTO referrals VALUES(i,f);
 INSERT INTO ca_signup_promo_verified_phones VALUES(f,'phone');
 INSERT INTO anti_cheat_device_sightings VALUES(f,d);
 INSERT INTO club_invite_attributions VALUES(a,c,f,i,true,'verified',NULL,now());
 PERFORM set_config('request.jwt.claim.sub',i::text,true);
 ASSERT NOT (fn_ca_promo_referral(c) ? 'claim');
 UPDATE profiles SET email_verified=true,phone_verified=false WHERE id=f;
 ASSERT NOT (fn_ca_promo_referral(c) ? 'claim');
 UPDATE profiles SET phone_verified=true WHERE id=f;
 ASSERT fn_ca_promo_referral(c)->>'claim'=a::text;
 ASSERT fn_ca_promo_referral(gen_random_uuid())->>'offered'='false';
 BEGIN
  PERFORM fn_ca_promo_referral(c,a);
  RAISE EXCEPTION 'Unfunded Reward Paid';
 EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'Referral Credit Unavailable' THEN RAISE; END IF;
 END;
 ASSERT NOT EXISTS(SELECT 1 FROM smarter_private.midway_referral_receipts);
 UPDATE union_wallets SET promo_wallet=50 WHERE union_id=u;
 ASSERT fn_ca_promo_referral(c,a)->>'replayed'='false';
 ASSERT auth.uid()=i;
 ASSERT fn_ca_promo_referral(c,a)->>'replayed'='true';
 ASSERT NOT (fn_ca_promo_referral(c) ? 'claim');
 f:=gen_random_uuid();
 INSERT INTO auth.users VALUES(f,now());
 INSERT INTO profiles VALUES(f,true,true);
 INSERT INTO referrals VALUES(i,f);
 INSERT INTO ca_signup_promo_verified_phones VALUES(f,'phone');
 INSERT INTO anti_cheat_device_sightings VALUES(f,gen_random_uuid()::text);
 INSERT INTO club_invite_attributions VALUES(gen_random_uuid(),c,f,i,true,'joined',NULL,now());
 ASSERT NOT (fn_ca_promo_referral(c) ? 'claim');
 UPDATE ca_signup_promo_verified_phones SET phone_hash='other' WHERE user_id=f;
 UPDATE anti_cheat_device_sightings SET device_id=d WHERE user_id=f;
 ASSERT NOT (fn_ca_promo_referral(c) ? 'claim');
 ASSERT (SELECT promo_wallet FROM union_wallets)=40;
 ASSERT (SELECT chip_balance FROM club_members)=17;
 ASSERT (SELECT count(*) FROM chip_ledger WHERE amount=10 AND to_entity_id=i)=1;
 ASSERT (SELECT count(*) FROM union_wallet_transactions WHERE wallet='promo_wallet' AND direction='debit' AND amount=10)=1;
END $$;

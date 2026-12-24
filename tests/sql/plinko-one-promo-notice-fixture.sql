-- Isolated PostgreSQL only: the smallest estate the Plinko notice functions run on.
-- Money movement is a stub: one ledger row and one promo grant per paid release.
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
CREATE SCHEMA auth;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT NULLIF(current_setting('test.user',true),'')::uuid $$;
CREATE TABLE profiles(id uuid PRIMARY KEY,is_horse boolean);
CREATE TABLE notifications(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),user_id uuid,type text,title text,message text,link text,action_url text,data jsonb,created_at timestamptz DEFAULT now());
CREATE TABLE chip_ledger(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),category text,idempotency_key text UNIQUE,amount numeric);
CREATE TABLE ca_promo_play_through_grants(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),club_id uuid,user_id uuid,amount numeric,remaining numeric,fee_target numeric,source_kind text,source_ref text UNIQUE,source_ledger_id uuid,granted_at timestamptz DEFAULT clock_timestamp(),expires_at timestamptz DEFAULT now()+interval '30 days',closed_at timestamptz,close_reason text);
CREATE TABLE ca_promo_notice_milestones(grant_id uuid,milestone text,notification_id uuid UNIQUE,principal_amount numeric NOT NULL,fee_progress numeric NOT NULL,fee_target numeric NOT NULL CHECK(fee_target>0),created_at timestamptz DEFAULT now(),PRIMARY KEY(grant_id,milestone));
CREATE TABLE ca_promo_expiry_reminders(grant_id uuid,window_kind text,notification_id uuid UNIQUE,sent_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(grant_id,window_kind));
CREATE TABLE ca_promo_profit_gates(grant_id uuid PRIMARY KEY,unlocked_at timestamptz);
CREATE TABLE wheel_bonus_awards(id uuid PRIMARY KEY,host_id uuid,host_kind text);
CREATE TABLE wheel_plinko_sessions(award_id uuid PRIMARY KEY,user_id uuid NOT NULL,club_id uuid NOT NULL,commit_id uuid NOT NULL,sealed_result jsonb,released_count integer NOT NULL DEFAULT 0,released_chips numeric NOT NULL DEFAULT 0,complete boolean NOT NULL DEFAULT false);
CREATE TABLE wheel_plinko_releases(award_id uuid,request_id uuid,drop_all boolean,receipt jsonb,PRIMARY KEY(award_id,request_id));
CREATE TABLE wheel_midway_prize_claims(prize_key text,paid_at timestamptz,decision jsonb,amount numeric);
CREATE TABLE diamond_game_pools(host_id uuid,game text,chips_paid numeric,reserved_chips numeric,updated_at timestamptz);
CREATE FUNCTION fn_platform_frozen() RETURNS boolean LANGUAGE sql AS 'SELECT false';
CREATE FUNCTION fn_midway_prize_wait(text,jsonb) RETURNS jsonb LANGUAGE sql AS 'SELECT NULL::jsonb';
CREATE FUNCTION fn_wheel_plinko_progress(p_award uuid,p_club uuid) RETURNS jsonb LANGUAGE sql AS 'SELECT to_jsonb(s) FROM wheel_plinko_sessions s WHERE award_id=p_award';
CREATE FUNCTION fn_ca_promo_notice_support_override(uuid) RETURNS boolean LANGUAGE sql AS 'SELECT true';
CREATE FUNCTION fn_ca_promo_notice_profit_unlocked(uuid,timestamptz) RETURNS boolean LANGUAGE sql AS 'SELECT true';
CREATE FUNCTION fn_ca_promo_emit_notice(p_grant uuid,p_milestone text,p_principal numeric,p_progress numeric,p_target numeric) RETURNS boolean LANGUAGE plpgsql AS $$
BEGIN INSERT INTO notifications(user_id,type,title,message,data) SELECT user_id,'promo_play_through','per grant',p_milestone,jsonb_build_object('milestone',p_milestone,'grant_id',p_grant) FROM ca_promo_play_through_grants WHERE id=p_grant; RETURN true; END $$;
CREATE FUNCTION fn_diamond_game_pay_chips(p_category text,p_host uuid,p_kind text,p_club uuid,p_user uuid,p_amount numeric,p_key text,p_text text,p_meta jsonb) RETURNS void LANGUAGE plpgsql AS $$
DECLARE l uuid; BEGIN
 INSERT INTO chip_ledger(category,idempotency_key,amount) VALUES(p_category,p_key,p_amount) RETURNING id INTO l;
 INSERT INTO ca_promo_play_through_grants(club_id,user_id,amount,remaining,fee_target,source_kind,source_ref,source_ledger_id) VALUES(p_club,p_user,p_amount,p_amount,p_amount*4,'other_promo','chip_ledger:'||l,l);
END $$;

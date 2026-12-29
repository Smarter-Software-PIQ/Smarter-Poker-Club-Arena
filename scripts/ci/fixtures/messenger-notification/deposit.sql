-- Only the promotion dependencies of the notification successor. The full
-- campaign, delivery and financial scenarios run in test-promo-engine.py.
ALTER TABLE profiles ADD COLUMN player_number text, ADD COLUMN created_at timestamptz;
ALTER TABLE social_conversation_participants ADD COLUMN is_muted boolean DEFAULT false,
 ADD COLUMN read_receipts_enabled boolean, ADD COLUMN last_read_at timestamptz;
ALTER TABLE notification_preferences ADD COLUMN IF NOT EXISTS push_enabled boolean,
 ADD COLUMN IF NOT EXISTS mute_all boolean, ADD COLUMN IF NOT EXISTS browser_push boolean,
 ADD COLUMN IF NOT EXISTS marketing_enabled boolean;
CREATE TABLE push_subscriptions(user_id uuid,is_active boolean);
CREATE TABLE responsible_gaming_limits(user_id uuid,self_excluded_until timestamptz,cooling_off_until timestamptz);
CREATE TABLE ca_player_restrictions(user_id uuid,status text,expires_at timestamptz,scope text);
CREATE TABLE clubs(id uuid,owner_id uuid,name text);
CREATE TABLE bug_report_routing(id boolean,recipient_user_id uuid,sender_user_id uuid,conversation_id uuid);
CREATE TABLE smarter_private.promo_deposit_requests(
 id uuid,campaign_id uuid,club_id uuid,user_id uuid,period text,scope text,host_id uuid,
 asked_at timestamptz,last_asked_at timestamptz,times int,notified_at timestamptz,
 dismissed_at timestamptz,dismissed_by uuid,dm_recipient uuid,dm_message_id uuid,dm_sent_at timestamptz);
CREATE TABLE smarter_private.promo_deposit_hosts(club_id uuid,scope text,host_id uuid);
CREATE TABLE smarter_private.promo_campaigns(id uuid,kind text,title text,min_deposit numeric);
CREATE TABLE smarter_private.promo_campaign_claims(id uuid,campaign_id uuid,club_id uuid,user_id uuid,
 period text,created_at timestamptz,paid_at timestamptz,state text,amount numeric);
CREATE FUNCTION fn_caller_session_is_live() RETURNS boolean LANGUAGE sql AS $$ SELECT auth.uid() IS NOT NULL $$;
CREATE FUNCTION fn_player_display_name(uuid) RETURNS text LANGUAGE sql AS $$ SELECT username FROM profiles WHERE id=$1 $$;
CREATE FUNCTION smarter_private.promo_host_scope(uuid,uuid) RETURNS text LANGUAGE sql AS
 $$ SELECT 'club' FROM clubs WHERE id=$1 AND owner_id=$2 $$;
CREATE FUNCTION smarter_private.promo_deposits(uuid)
 RETURNS TABLE(id uuid,club_id uuid,created_at timestamptz,amount numeric,returned numeric)
 LANGUAGE sql AS $$ SELECT NULL::uuid,NULL::uuid,NULL::timestamptz,NULL::numeric,NULL::numeric WHERE false $$;
CREATE FUNCTION smarter_private.promo_campaign_verdict(smarter_private.promo_campaigns,uuid,uuid)
 RETURNS jsonb LANGUAGE sql AS $$ SELECT '{}'::jsonb $$;

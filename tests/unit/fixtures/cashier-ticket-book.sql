-- Minimal stand-ins for the tables and doors the ticket book migrations read.
-- fn_cancel_tournament_ticket here keeps the real contract shape (issuer only,
-- replay on cancelled) without the escrow ledger, which those migrations never touch.
DO $r$ BEGIN CREATE ROLE anon; EXCEPTION WHEN duplicate_object THEN NULL; END $r$; DO $r$ BEGIN CREATE ROLE authenticated; EXCEPTION WHEN duplicate_object THEN NULL; END $r$; DO $r$ BEGIN CREATE ROLE service_role; EXCEPTION WHEN duplicate_object THEN NULL; END $r$;
CREATE SCHEMA auth;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claim.sub', true),'')::uuid $$;
CREATE TABLE clubs (id uuid primary key, name text, owner_id uuid);
CREATE TABLE club_members (club_id uuid, user_id uuid, role text, status text default 'active', chip_balance numeric default 0);
CREATE TABLE profiles (id uuid primary key, username text, is_horse boolean default false);
CREATE TABLE tournament_tickets (id uuid primary key default gen_random_uuid(), club_id uuid, issued_by uuid, holder_id uuid, value numeric, note text, status text default 'issued', redeemed_at timestamptz, cancelled_at timestamptz, created_at timestamptz default now(), redemption_mode text default 'wallet_chips', source_tournament_id uuid, source_satellite_id uuid, source_refund_entitlement_id uuid, source_satellite_award_place int, entry_prize numeric, entry_bounty numeric, entry_fee numeric);
CREATE TABLE notifications (id uuid primary key default gen_random_uuid(), user_id uuid not null, type text not null, title text not null, message text, data jsonb default '{}', read boolean default false, created_at timestamptz default now(), action_url text, link text, actor_id uuid);
CREATE FUNCTION fn_player_display_name(p uuid) RETURNS text LANGUAGE sql STABLE AS $$ SELECT username FROM profiles WHERE id=p $$;
-- stand-in for the real escrow refund door: same contract shape
CREATE FUNCTION fn_cancel_tournament_ticket(p_ticket_id uuid) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE v_t tournament_tickets%ROWTYPE; BEGIN
  SELECT * INTO v_t FROM tournament_tickets WHERE id=p_ticket_id FOR UPDATE;
  IF v_t.issued_by IS DISTINCT FROM auth.uid() THEN RETURN jsonb_build_object('success',false,'error','Only The Issuer May Cancel A Ticket'); END IF;
  IF v_t.status='cancelled' THEN RETURN jsonb_build_object('success',true,'replayed',true,'refunded',v_t.value); END IF;
  IF v_t.status<>'issued' THEN RETURN jsonb_build_object('success',false,'error','Ticket Already '||initcap(v_t.status)); END IF;
  UPDATE tournament_tickets SET status='cancelled', cancelled_at=now() WHERE id=p_ticket_id;
  RETURN jsonb_build_object('success',true,'replayed',false,'refunded',v_t.value);
END $$;
INSERT INTO clubs VALUES ('11111111-1111-1111-1111-111111111111','Kings Club','aaaaaaaa-0000-0000-0000-000000000001');
INSERT INTO profiles VALUES ('aaaaaaaa-0000-0000-0000-000000000001','KingFish'),('bbbbbbbb-0000-0000-0000-000000000002','AgentAl'),('cccccccc-0000-0000-0000-000000000003','TheRake'),('dddddddd-0000-0000-0000-000000000004','Outsider'),('eeeeeeee-0000-0000-0000-000000000005','AdminAnn');
INSERT INTO club_members(club_id,user_id,role) VALUES ('11111111-1111-1111-1111-111111111111','aaaaaaaa-0000-0000-0000-000000000001','owner'),('11111111-1111-1111-1111-111111111111','bbbbbbbb-0000-0000-0000-000000000002','agent'),('11111111-1111-1111-1111-111111111111','cccccccc-0000-0000-0000-000000000003','player'),('11111111-1111-1111-1111-111111111111','eeeeeeee-0000-0000-0000-000000000005','admin');

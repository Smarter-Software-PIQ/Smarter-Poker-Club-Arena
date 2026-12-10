-- Scratch database: production's objects for 20261210154224 and 20261210154229,
-- as read from the catalog on 2026-12-10 (definitions, policies, grants; no rows
-- from production). Column lists are cut to what the migrations and cases touch.
CREATE ROLE authenticator LOGIN NOINHERIT;
CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN BYPASSRLS;
CREATE SCHEMA auth;
GRANT anon, authenticated, service_role TO authenticator;
GRANT USAGE ON SCHEMA public, auth TO anon, authenticated, service_role;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $f$
  SELECT (NULLIF(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')::uuid $f$;
GRANT EXECUTE ON FUNCTION auth.uid() TO PUBLIC;

CREATE TABLE public.clubs (id uuid PRIMARY KEY, union_id uuid);
ALTER TABLE public.clubs ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Anyone can view clubs" ON public.clubs FOR SELECT USING (true);
GRANT SELECT ON public.clubs TO anon, authenticated, service_role;

CREATE TABLE public.spin_bonus_pools (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), club_id uuid,
  balance numeric(12,2), highest_stake numeric, seed_source_wallet text);
ALTER TABLE public.spin_bonus_pools ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Anon read access" ON public.spin_bonus_pools FOR SELECT USING (true);
CREATE POLICY spin_bonus_pools_service ON public.spin_bonus_pools TO service_role USING (true) WITH CHECK (true);
GRANT SELECT ON public.spin_bonus_pools TO anon, authenticated;
GRANT ALL ON public.spin_bonus_pools TO service_role;

CREATE TABLE public.union_announcements (id uuid DEFAULT gen_random_uuid(), union_id uuid, club_id uuid, message text, created_by uuid, created_at timestamptz DEFAULT now());
CREATE TABLE public.daily_spins (id uuid DEFAULT gen_random_uuid(), user_id uuid, reward_type text, reward_amount numeric, created_at timestamptz DEFAULT now());
CREATE TABLE public.table_activity (id uuid DEFAULT gen_random_uuid(), table_id uuid, user_id uuid, action text, chips_cashed_out numeric, metadata jsonb, created_at timestamptz DEFAULT now());
CREATE TABLE public.flash_pool_players (pool_id uuid, user_id uuid, buy_in numeric, status text, joined_at timestamptz, left_at timestamptz);
ALTER TABLE public.union_announcements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.daily_spins ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.table_activity ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.flash_pool_players ENABLE ROW LEVEL SECURITY;
CREATE POLICY union_announcements_select ON public.union_announcements FOR SELECT USING (true);
CREATE POLICY daily_spins_public_select ON public.daily_spins FOR SELECT TO anon, authenticated USING (true);
CREATE POLICY allow_read_table_activity ON public.table_activity FOR SELECT TO authenticated USING (true);
CREATE POLICY flash_pool_players_read ON public.flash_pool_players FOR SELECT TO authenticated USING (true);
GRANT SELECT ON public.union_announcements, public.daily_spins, public.table_activity, public.flash_pool_players TO anon, authenticated;
GRANT ALL ON public.union_announcements, public.daily_spins, public.table_activity, public.flash_pool_players TO service_role;

-- Production's text, byte for byte (md5 6c28a9dbb936d147b30ca543c573d5eb).
CREATE OR REPLACE FUNCTION public.fn_spin_reserve_owner(p_club_id uuid)
 RETURNS uuid
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT COALESCE(
    (SELECT c.union_id FROM public.clubs c WHERE c.id = p_club_id),
    p_club_id
  );
$function$
;
REVOKE ALL ON FUNCTION public.fn_spin_reserve_owner(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.fn_spin_reserve_owner(uuid) TO authenticated, service_role;

CREATE VIEW public.v_spin_tier_availability WITH (security_invoker = true) AS
 SELECT c.id AS club_id,
    p.balance >= (p.highest_stake * 100::numeric * 1.5) AS can_draw_100x
   FROM clubs c
     JOIN spin_bonus_pools p ON p.club_id = fn_spin_reserve_owner(c.id);
GRANT SELECT ON public.v_spin_tier_availability TO anon, authenticated, service_role;

-- The three definer functions: production's signatures and grants
-- ({postgres=X, authenticated=X, service_role=X}); bodies cut to what they reveal.
CREATE FUNCTION public.fn_check_anti_farming_gift_cap(p_sender_id uuid, p_recipient_id uuid, p_amount integer)
 RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path TO 'public' AS
 $f$ SELECT jsonb_build_object('allowed', true, 'amount_sent_24h', 0) $f$;
CREATE FUNCTION public.fn_player_rakeback_rate(p_user_id uuid, p_club_id uuid, p_volume numeric)
 RETURNS numeric LANGUAGE sql SECURITY DEFINER SET search_path TO 'public' AS $f$ SELECT 0.25::numeric $f$;
CREATE FUNCTION public.get_unique_players_24h(p_club_id uuid)
 RETURNS bigint LANGUAGE sql SECURITY DEFINER SET search_path TO 'public' AS $f$ SELECT 7::bigint $f$;
REVOKE ALL ON FUNCTION public.fn_check_anti_farming_gift_cap(uuid,uuid,integer), public.fn_player_rakeback_rate(uuid,uuid,numeric), public.get_unique_players_24h(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.fn_check_anti_farming_gift_cap(uuid,uuid,integer), public.fn_player_rakeback_rate(uuid,uuid,numeric), public.get_unique_players_24h(uuid) TO authenticated, service_role;
-- A definer caller, as fn_member_rakeback_terms and ca_club_members_page are.
CREATE FUNCTION public.t_definer_caller_of_rate(p_user uuid, p_club uuid) RETURNS numeric
 LANGUAGE sql SECURITY DEFINER SET search_path TO 'public' AS $f$ SELECT public.fn_player_rakeback_rate(p_user, p_club, 0) $f$;
GRANT EXECUTE ON FUNCTION public.t_definer_caller_of_rate(uuid, uuid) TO authenticated;

-- Rows: one club in a union (pool owned by the union), one standalone club.
INSERT INTO public.clubs VALUES ('aaaaaaaa-0000-0000-0000-000000000001', 'eeeeeeee-0000-0000-0000-000000000001'),
                                ('aaaaaaaa-0000-0000-0000-000000000002', NULL);
INSERT INTO public.spin_bonus_pools (club_id, balance, highest_stake, seed_source_wallet) VALUES
  ('eeeeeeee-0000-0000-0000-000000000001', 25000, 100, 'promo_wallet'),
  ('aaaaaaaa-0000-0000-0000-000000000002', 10, 100, 'owner');
INSERT INTO public.union_announcements (message, created_by) VALUES ('staff only', 'a0000000-0000-0000-0000-000000000001');
INSERT INTO public.daily_spins (user_id, reward_type, reward_amount) VALUES ('a0000000-0000-0000-0000-000000000001', 'chips', 5);
INSERT INTO public.table_activity (user_id, action, chips_cashed_out) VALUES ('a0000000-0000-0000-0000-000000000001', 'cashout', 900);
INSERT INTO public.flash_pool_players (user_id, buy_in) VALUES ('a0000000-0000-0000-0000-000000000001', 200);

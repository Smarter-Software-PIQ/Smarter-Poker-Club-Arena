-- Objects migrations 20261210053025, 20261210053032 and 20261210053038 touch,
-- as read from production's catalog on 2026-12-09. Loaded after the 2026-12-08
-- fixtures and their migrations, so the roster, chat, club card and Commander
-- rules those installed are already in place, as they are on production.

-- Helper predicates named by 20261210053025 that the schema capture defines
-- over relations this scratch database does not carry are installed with
-- check_function_bodies off (run.sh). The three the cases call read these:
ALTER TABLE public.club_members ADD COLUMN IF NOT EXISTS is_active boolean DEFAULT true;
GRANT SELECT ON public.clubs, public.club_members TO authenticated;

-- A SECURITY DEFINER reader that calls a helper for someone else, as the
-- installed definer callers do: it must keep working after the revoke.
CREATE FUNCTION public.t_definer_reader_of_roles(p_user uuid, p_club uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $f$
  SELECT CASE WHEN auth.uid() IS NULL THEN NULL ELSE public.fn_club_role(p_user, p_club) END $f$;
GRANT EXECUTE ON FUNCTION public.t_definer_reader_of_roles(uuid, uuid) TO authenticated;

CREATE TABLE public.tournament_schedule_spawns (id bigserial PRIMARY KEY, schedule_id uuid, spawn_key text, tournament_id uuid, created_at timestamptz DEFAULT now());
ALTER TABLE public.tournament_schedule_spawns ENABLE ROW LEVEL SECURITY;
GRANT SELECT ON public.tournament_schedule_spawns TO anon, authenticated;
CREATE POLICY tspawn_read ON public.tournament_schedule_spawns FOR SELECT TO authenticated USING (true);
CREATE POLICY tspawn_service_all ON public.tournament_schedule_spawns FOR ALL TO service_role USING (true) WITH CHECK (true);
INSERT INTO public.tournament_schedule_spawns (schedule_id, spawn_key, tournament_id) VALUES
 (gen_random_uuid(), 'club-a-private-nightly', '10000000-0000-0000-0000-000000000004');

-- Room check-ins: member_id is a room member, not an account.
CREATE TABLE public.commander_checkins (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), member_id uuid, venue_id bigint, checked_in_at timestamptz DEFAULT now());
ALTER TABLE public.commander_checkins ENABLE ROW LEVEL SECURITY;
GRANT SELECT ON public.commander_checkins TO anon, authenticated;
CREATE POLICY "authenticated read for realtime" ON public.commander_checkins FOR SELECT TO authenticated USING (true);
INSERT INTO public.commander_checkins (member_id, venue_id) VALUES
 (gen_random_uuid(), 1), (gen_random_uuid(), 1), (gen_random_uuid(), 2), (gen_random_uuid(), 9999999999);

-- Club art: a card planted for Club D (333) by an account with no authority
-- over it, before today. Club B (222) has no card yet.
INSERT INTO storage.objects (bucket_id, name, owner) VALUES
 ('club-assets', 'club-cards/333-card-v2.webp', 'c0000000-0000-0000-0000-000000000001');
INSERT INTO public.club_members (club_id, user_id, role, status) VALUES
 ('bbbbbbbb-0000-0000-0000-000000000000', 'b0000000-0000-0000-0000-000000000002', 'admin', 'active');

-- Tournament children (pre-fix policies and grants).
CREATE TABLE public.tournament_bounties (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tournament_id uuid, eliminated_player_id uuid, collector_player_id uuid,
  bounty_amount numeric(20,2), added_to_collector_bounty numeric(20,2), is_mystery_revealed boolean, created_at timestamptz DEFAULT now(), bounty_obligation_id uuid);
CREATE TABLE public.tournament_deal_votes (tournament_id uuid, user_id uuid, created_at timestamptz DEFAULT now(), PRIMARY KEY (tournament_id, user_id));
CREATE TABLE public.tournament_final_table_events (tournament_id uuid PRIMARY KEY, reached_at timestamptz DEFAULT now());
ALTER TABLE public.tournament_bounties ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tournament_deal_votes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tournament_final_table_events ENABLE ROW LEVEL SECURITY;
GRANT SELECT ON public.tournament_bounties, public.tournament_final_table_events TO anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.tournament_deal_votes TO anon, authenticated;
CREATE POLICY tournament_bounties_public_read ON public.tournament_bounties FOR SELECT TO public USING (true);
CREATE POLICY tdv_read ON public.tournament_deal_votes FOR SELECT TO authenticated USING (true);
CREATE POLICY tdv_insert_own ON public.tournament_deal_votes FOR INSERT TO authenticated WITH CHECK (user_id = (SELECT auth.uid()));
CREATE POLICY tdv_service_all ON public.tournament_deal_votes FOR ALL TO service_role USING (true) WITH CHECK (true);
CREATE POLICY tournament_final_table_events_read ON public.tournament_final_table_events FOR SELECT TO anon, authenticated USING (true);
-- T1 club A, T2 platform, T4 club A private (tests/sql/access-rules-2026-12-08/m3_fixture.sql).
INSERT INTO public.tournament_bounties (tournament_id, eliminated_player_id, collector_player_id, bounty_amount) VALUES
 ('10000000-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000002', 'b0000000-0000-0000-0000-000000000001', 25),
 ('10000000-0000-0000-0000-000000000002', 'c0000000-0000-0000-0000-000000000001', 'c0000000-0000-0000-0000-000000000001', 5),
 ('10000000-0000-0000-0000-000000000004', 'a0000000-0000-0000-0000-000000000002', 'a0000000-0000-0000-0000-000000000001', 50);
INSERT INTO public.tournament_deal_votes (tournament_id, user_id) VALUES
 ('10000000-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000002'),
 ('10000000-0000-0000-0000-000000000001', 'b0000000-0000-0000-0000-000000000001'),
 ('10000000-0000-0000-0000-000000000004', 'a0000000-0000-0000-0000-000000000002');
INSERT INTO public.tournament_final_table_events (tournament_id) VALUES
 ('10000000-0000-0000-0000-000000000001'), ('10000000-0000-0000-0000-000000000002'), ('10000000-0000-0000-0000-000000000004');
-- A private table of club A, and a tournament table of T1.
INSERT INTO public.tables (id, club_id, union_id, is_private, tournament_id) VALUES
 ('20000000-0000-0000-0000-000000000003', 'aaaaaaaa-0000-0000-0000-000000000000', NULL, true, NULL);

-- Realtime: the parts of realtime.messages the topic policies read, and the
-- two questions Realtime asks before it lets a client join a PRIVATE channel.
CREATE SCHEMA realtime;
GRANT USAGE ON SCHEMA realtime TO anon, authenticated, service_role;
CREATE TABLE realtime.messages (id bigserial PRIMARY KEY, topic text, extension text, payload jsonb, private boolean DEFAULT true);
CREATE FUNCTION realtime.topic() RETURNS text LANGUAGE sql STABLE AS $f$ SELECT NULLIF(current_setting('realtime.topic', true), '') $f$;
GRANT EXECUTE ON FUNCTION realtime.topic() TO PUBLIC;
ALTER TABLE realtime.messages ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT ON realtime.messages TO authenticated;
GRANT USAGE ON SEQUENCE realtime.messages_id_seq TO authenticated;
-- The club presence policy installed on 2026-12-08, so a join on somebody
-- else's kind of topic is evaluated beside the new policies, as on production.
CREATE FUNCTION public.fn_ca_realtime_club_member(p_topic text) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $f$
  SELECT auth.uid() IS NOT NULL
     AND p_topic ~ '^club:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
     AND EXISTS (SELECT 1 FROM public.club_members m WHERE m.club_id = split_part(p_topic, ':', 2)::uuid AND m.user_id = auth.uid()) $f$;
GRANT EXECUTE ON FUNCTION public.fn_ca_realtime_club_member(text) TO authenticated;
CREATE POLICY "club members see club presence" ON realtime.messages FOR SELECT TO authenticated
  USING (extension = 'presence' AND topic = realtime.topic() AND public.fn_ca_realtime_club_member(realtime.topic()));
INSERT INTO realtime.messages (topic, extension) VALUES
 ('table:20000000-0000-0000-0000-000000000001', 'broadcast'),
 ('table:20000000-0000-0000-0000-000000000003', 'broadcast'),
 ('table-observers-20000000-0000-0000-0000-000000000001', 'presence'),
 ('mystery-chest-20000000-0000-0000-0000-000000000001', 'broadcast'),
 ('t-break-10000000-0000-0000-0000-000000000001', 'broadcast'),
 ('t-break-10000000-0000-0000-0000-000000000004', 'broadcast'),
 ('club:aaaaaaaa-0000-0000-0000-000000000000', 'presence');
CREATE FUNCTION t.rt(p_topic text, p_op text, p_ext text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v bigint;
BEGIN
  PERFORM set_config('realtime.topic', p_topic, true);
  IF p_op = 'read' THEN
    SELECT count(*) INTO v FROM realtime.messages WHERE topic = p_topic AND extension = p_ext;
    RETURN v::text;
  END IF;
  INSERT INTO realtime.messages (topic, extension) VALUES (p_topic, p_ext);
  RETURN 'sent';
END $f$;
GRANT EXECUTE ON FUNCTION t.rt(text, text, text) TO PUBLIC;
GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role;
-- Platform staff who is also a member of club A: reads the roster, and the closed person in it.
INSERT INTO public.profiles (id, role, username) VALUES ('99000000-0000-0000-0000-000000000001', 'admin', 'platform_admin');
INSERT INTO public.club_members (club_id, user_id, role, status) VALUES ('aaaaaaaa-0000-0000-0000-000000000000', '99000000-0000-0000-0000-000000000001', 'member', 'active');

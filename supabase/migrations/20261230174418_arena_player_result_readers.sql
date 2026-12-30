-- Apply current player visibility to service searches and result pages across Arena, Home Games, Messenger and Trivia.
-- Preserve settled placements, awards, membership authorization and raw records.
-- @live-proof: (SELECT count(*) FROM pg_proc WHERE pronamespace='public'::regnamespace AND proname IN ('ca_club_roster_rows','ca_club_members_summary','ca_club_live_seats','ca_club_members','ca_club_member_detail','fn_list_pending_members','fn_diamond_arena_roster','fn_union_admin_directory','fn_agent_roster_report','fn_ca_promo_status_directory','fn_messenger_search_messages','trivia_monthly_championship_standings_v1','trivia_club_tournament_list_v1','trivia_friend_challenge_list_v1','get_friends_home_activity','get_home_group_roster','fn_home_game_unseated_confirmed','hg_roster','hg_host_roster_export','fn_tournament_hud_summary') AND position('public.fn_ca_listed_player(' in prosrc)>0) = 20
-- @live-proof: NOT has_table_privilege('anon','public.hub_listed_training_pvp_ratings','SELECT') AND NOT has_table_privilege('authenticated','public.hub_listed_training_pvp_ratings','SELECT') AND has_table_privilege('service_role','public.hub_listed_training_pvp_ratings','SELECT') AND NOT has_table_privilege('service_role','public.hub_listed_training_pvp_ratings','UPDATE') AND (SELECT 'security_invoker=true'=ANY(reloptions) FROM pg_class WHERE oid='public.hub_listed_training_pvp_ratings'::regclass)
-- @live-proof: NOT has_table_privilege('anon','public.hub_listed_training_tournament_entries','SELECT') AND NOT has_table_privilege('authenticated','public.hub_listed_training_tournament_entries','SELECT') AND has_table_privilege('service_role','public.hub_listed_training_tournament_entries','SELECT') AND NOT has_table_privilege('service_role','public.hub_listed_training_tournament_entries','UPDATE') AND (SELECT 'security_invoker=true'=ANY(reloptions) FROM pg_class WHERE oid='public.hub_listed_training_tournament_entries'::regclass)
-- @live-proof: NOT has_table_privilege('anon','public.hub_listed_trivia_coach_deck_attempts','SELECT') AND NOT has_table_privilege('authenticated','public.hub_listed_trivia_coach_deck_attempts','SELECT') AND has_table_privilege('service_role','public.hub_listed_trivia_coach_deck_attempts','SELECT') AND NOT has_table_privilege('service_role','public.hub_listed_trivia_coach_deck_attempts','UPDATE') AND (SELECT 'security_invoker=true'=ANY(reloptions) FROM pg_class WHERE oid='public.hub_listed_trivia_coach_deck_attempts'::regclass)
-- @live-proof: NOT has_table_privilege('anon','public.hub_listed_trivia_scores','SELECT') AND NOT has_table_privilege('authenticated','public.hub_listed_trivia_scores','SELECT') AND has_table_privilege('service_role','public.hub_listed_trivia_scores','SELECT') AND NOT has_table_privilege('service_role','public.hub_listed_trivia_scores','UPDATE') AND (SELECT 'security_invoker=true'=ANY(reloptions) FROM pg_class WHERE oid='public.hub_listed_trivia_scores'::regclass)
-- @live-proof: NOT has_table_privilege('anon','public.hub_listed_trivia_streaks','SELECT') AND NOT has_table_privilege('authenticated','public.hub_listed_trivia_streaks','SELECT') AND has_table_privilege('service_role','public.hub_listed_trivia_streaks','SELECT') AND NOT has_table_privilege('service_role','public.hub_listed_trivia_streaks','UPDATE') AND (SELECT 'security_invoker=true'=ANY(reloptions) FROM pg_class WHERE oid='public.hub_listed_trivia_streaks'::regclass)
BEGIN;
SET LOCAL lock_timeout='2s';
SET LOCAL statement_timeout='8s';

CREATE VIEW public.hub_listed_training_pvp_ratings WITH (security_invoker=true) AS
 SELECT p.* FROM public.training_pvp_ratings p WHERE public.fn_ca_listed_player(p.user_id);
REVOKE ALL ON public.hub_listed_training_pvp_ratings FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.hub_listed_training_pvp_ratings TO service_role;

CREATE VIEW public.hub_listed_training_tournament_entries WITH (security_invoker=true) AS
 SELECT p.* FROM public.training_tournament_entries p WHERE public.fn_ca_listed_player(p.user_id);
REVOKE ALL ON public.hub_listed_training_tournament_entries FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.hub_listed_training_tournament_entries TO service_role;


CREATE VIEW public.hub_listed_trivia_coach_deck_attempts WITH (security_invoker=true) AS
 SELECT p.* FROM public.trivia_coach_deck_attempts p WHERE p.user_id IS NULL OR public.fn_ca_listed_player(p.user_id);
REVOKE ALL ON public.hub_listed_trivia_coach_deck_attempts FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.hub_listed_trivia_coach_deck_attempts TO service_role;

CREATE VIEW public.hub_listed_trivia_scores WITH (security_invoker=true) AS
 SELECT p.* FROM public.trivia_scores p WHERE public.fn_ca_listed_player(p.user_id);
REVOKE ALL ON public.hub_listed_trivia_scores FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.hub_listed_trivia_scores TO service_role;

CREATE VIEW public.hub_listed_trivia_streaks WITH (security_invoker=true) AS
 SELECT p.* FROM public.trivia_streaks p WHERE public.fn_ca_listed_player(p.user_id);
REVOKE ALL ON public.hub_listed_trivia_streaks FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.hub_listed_trivia_streaks TO service_role;

-- Change only the predicate. Refuse to overwrite any intervening authorization,
-- scoring or search change. Preserve function identity, grants and signatures.
DO $migration$
DECLARE
 item record;
 original text;
 revised text;
BEGIN
 FOR item IN SELECT name,preimage,array_agg(needle ORDER BY needle) needles,array_agg(replacement ORDER BY needle) replacements FROM (VALUES
  ('ca_club_roster_rows', '79113057fa249717a51eff72de58fd19', 'AND (v_sees_certification OR NOT public.ca_is_reserved_certification_identity(cm.user_id))', 'AND (v_sees_certification OR NOT public.ca_is_reserved_certification_identity(cm.user_id)) AND public.fn_ca_listed_player(cm.user_id)'),
  ('ca_club_members_summary', '10f3dd49ea9510d09890cf23e822756d', 'AND (v_sees_certification OR NOT public.ca_is_reserved_certification_identity(cm.user_id))', 'AND (v_sees_certification OR NOT public.ca_is_reserved_certification_identity(cm.user_id)) AND public.fn_ca_listed_player(cm.user_id)'),
  ('ca_club_live_seats', '75be5d88f377c3e66653df88d0c46f7c', 'AND (v_sees_certification OR NOT public.ca_is_reserved_certification_identity(l.uid))', 'AND (v_sees_certification OR NOT public.ca_is_reserved_certification_identity(l.uid)) AND public.fn_ca_listed_player(l.uid)'),
  ('ca_club_members', 'fb9d13b16f5d155c47e812c65cdfe763', 'AND pr.status IS DISTINCT FROM ''deleted''', 'AND pr.status IS DISTINCT FROM ''deleted'' AND public.fn_ca_listed_player(cm.user_id)'),
  ('ca_club_roster_rows', '79113057fa249717a51eff72de58fd19', 'WHERE downline_profile.status IS DISTINCT FROM ''deleted''', 'WHERE downline_profile.status IS DISTINCT FROM ''deleted'' AND public.fn_ca_listed_player(c.descendant)'),
  ('ca_club_roster_rows', '79113057fa249717a51eff72de58fd19', 'AND u.status IS DISTINCT FROM ''deleted''', 'AND u.status IS DISTINCT FROM ''deleted'' AND public.fn_ca_listed_player(u.id)'),
  ('ca_club_roster_rows', '79113057fa249717a51eff72de58fd19', 'CASE WHEN ac.sensitive THEN b.m_agent_id END', 'CASE WHEN ac.sensitive AND public.fn_ca_listed_player(b.m_agent_id) THEN b.m_agent_id END'),
  ('ca_club_member_detail', 'b65a866db47623de84e8428def487d22', 'WHERE downline_profile.status IS DISTINCT FROM ''deleted''', 'WHERE downline_profile.status IS DISTINCT FROM ''deleted'' AND public.fn_ca_listed_player(tree.child)'),
  ('ca_club_member_detail', 'b65a866db47623de84e8428def487d22', 'AND u.status IS DISTINCT FROM ''deleted''', 'AND u.status IS DISTINCT FROM ''deleted'' AND public.fn_ca_listed_player(u.id)'),
  ('ca_club_member_detail', 'b65a866db47623de84e8428def487d22', 'CASE WHEN v_sensitive THEN m.agent_id END', 'CASE WHEN v_sensitive AND public.fn_ca_listed_player(m.agent_id) THEN m.agent_id END'),
  ('ca_club_member_detail', 'b65a866db47623de84e8428def487d22', 'AND profile.status IS DISTINCT FROM ''deleted''', 'AND profile.status IS DISTINCT FROM ''deleted'' AND public.fn_ca_listed_player(cm.user_id)'),
  ('ca_club_member_detail', 'b65a866db47623de84e8428def487d22', 'WHERE h.uid<>p_user_id AND pr.status IS DISTINCT FROM ''deleted''', 'WHERE h.uid<>p_user_id AND pr.status IS DISTINCT FROM ''deleted'' AND public.fn_ca_listed_player(h.uid)'),
  ('fn_list_pending_members', '0b46d7c8ba13caec9dbc96691ca6ae78', 'WHERE cm.club_id = p_club_id AND cm.status = ''pending''', 'WHERE cm.club_id = p_club_id AND cm.status = ''pending'' AND public.fn_ca_listed_player(cm.user_id)'),
  ('fn_diamond_arena_roster', '8f3bbd6c7d24a79bd27195447b5c1a53', 'WHERE public.fn_diamond_arena_is_player(pr.id)', 'WHERE public.fn_diamond_arena_is_player(pr.id) AND public.fn_ca_listed_player(pr.id)'),
  ('fn_union_admin_directory', '1fa5505e38f60bf952c014d0257c6a7e', 'WHERE a.union_id = p_union_id', 'WHERE a.union_id = p_union_id AND public.fn_ca_listed_player(a.user_id)'),
  ('fn_agent_roster_report', '6b78db4b858ea6e9fa2286c782f4e32c', 'FROM roster r LEFT JOIN public.profiles p ON p.id=r.user_id', 'FROM roster r JOIN public.profiles p ON p.id=r.user_id AND public.fn_ca_listed_player(r.user_id)'),
  ('fn_ca_promo_status_directory', '587005157baa25b45f3590566d6bd86a', 'JOIN public.profiles p ON p.id=m.user_id', 'JOIN public.profiles p ON p.id=m.user_id AND public.fn_ca_listed_player(m.user_id)'),
  ('fn_messenger_search_messages', '18a3e870828691932112ebb24539994d', 'WHERE m.conversation_id=ANY(p_conversation_ids)', 'WHERE m.conversation_id=ANY(p_conversation_ids) AND public.fn_ca_listed_player(m.sender_id)'),
  ('trivia_monthly_championship_standings_v1', '6008e0b67132566a9677c5e0b265f2c0', 'ON e.id = r.entrant_id', 'ON e.id = r.entrant_id AND public.fn_ca_listed_player(e.participant_id)'),
  ('trivia_club_tournament_list_v1', '40be6af1a00e387ef2bd1d4c39107f04', 'WHERE e.club_tournament_id = t.id', 'WHERE e.club_tournament_id = t.id AND public.fn_ca_listed_player(e.user_id)'),
  ('trivia_club_tournament_list_v1', '40be6af1a00e387ef2bd1d4c39107f04', 'WHERE s.club_tournament_id = t.id', 'WHERE s.club_tournament_id = t.id AND public.fn_ca_listed_player(s.user_id)'),
  ('trivia_club_tournament_list_v1', '40be6af1a00e387ef2bd1d4c39107f04', 'WHERE cs.club_tournament_id = t.id', 'WHERE cs.club_tournament_id = t.id AND public.fn_ca_listed_player(cs.user_id)'),
  ('trivia_club_tournament_list_v1', '40be6af1a00e387ef2bd1d4c39107f04', 'LEFT JOIN public.profiles p ON p.id = t.host_user_id', 'LEFT JOIN public.profiles p ON p.id = t.host_user_id AND public.fn_ca_listed_player(t.host_user_id)'),
  ('trivia_club_tournament_list_v1', '40be6af1a00e387ef2bd1d4c39107f04', '''hostUserId'', rt.host_user_id', '''hostUserId'', CASE WHEN public.fn_ca_listed_player(rt.host_user_id) THEN rt.host_user_id END'),
  ('trivia_friend_challenge_list_v1', 'b7b6e3f59c582f5cd7bdb3b9003d7065', 'WHERE p_user_id IS NOT NULL', 'WHERE p_user_id IS NOT NULL AND public.fn_ca_listed_player(c.challenger_id) AND (c.challenged_user_id IS NULL OR public.fn_ca_listed_player(c.challenged_user_id))'),
  ('get_friends_home_activity', 'e730626be9eb057bb336d917e1a32ca8', 'WHERE m.status = ''approved''', 'WHERE m.status = ''approved'' AND public.fn_ca_listed_player(m.user_id)'),
  ('get_home_group_roster', 'e69441855fd2afe2cb582ca772f29ba1', 'JOIN profiles p ON p.id = c.user_id', 'JOIN profiles p ON p.id = c.user_id AND public.fn_ca_listed_player(c.user_id)'),
  ('fn_home_game_unseated_confirmed', 'fc4565dfb8a4950c6ce19d2669a54f1c', 'AND r.user_id IS NOT NULL', 'AND r.user_id IS NOT NULL AND public.fn_ca_listed_player(r.user_id)'),
  ('hg_roster', 'cf7c4d9b4ef79aa6646584a8fc7cd645', 'AND a.linked_to IS NULL', 'AND a.linked_to IS NULL AND (m.user_id IS NULL OR public.fn_ca_listed_player(m.user_id))'),
  ('hg_host_roster_export', '5eaeac12b39483550f57204df635bfb0', 'WHERE m.group_id = p_group AND m.status IN (''approved'',''pending'')', 'WHERE m.group_id = p_group AND m.status IN (''approved'',''pending'') AND (m.user_id IS NULL OR public.fn_ca_listed_player(m.user_id))'),
  ('hg_roster', 'cf7c4d9b4ef79aa6646584a8fc7cd645', 'AND m.user_id IS NOT NULL AND m.user_id<>actor', 'AND m.user_id IS NOT NULL AND m.user_id<>actor AND public.fn_ca_listed_player(m.user_id)'),
  ('fn_tournament_hud_summary', '32a1fb3a17b22f54090ce6129bd2b47e', 'WHERE v_top_n > 0', 'WHERE v_top_n > 0 AND public.fn_ca_listed_player(a.user_id)')
 ) AS edits(name,preimage,needle,replacement) GROUP BY name,preimage
 LOOP
   SELECT pg_get_functiondef(oid) INTO STRICT original FROM pg_proc
    WHERE pronamespace='public'::regnamespace AND proname=item.name
      AND (item.name<>'fn_agent_roster_report' OR pronargs=4);
   IF md5(original)<>item.preimage THEN
     RAISE EXCEPTION 'Reader definition changed: %',item.name;
   END IF;
   revised:=original;
   FOR i IN 1..cardinality(item.needles) LOOP
     IF cardinality(string_to_array(revised,item.needles[i]))<>2 THEN
       RAISE EXCEPTION 'Missing or ambiguous predicate: %',item.name;
     END IF;
     revised:=replace(revised,item.needles[i],item.replacements[i]);
   END LOOP;
   EXECUTE revised;
 END LOOP;
END;
$migration$;
COMMIT;

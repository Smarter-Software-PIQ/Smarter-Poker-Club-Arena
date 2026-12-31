-- Search, player directories and secondary boards must exclude retired and
-- certification identities before ordering, counting or taking a page.
-- @live-proof: (SELECT count(DISTINCT proname) FROM pg_proc WHERE pronamespace='public'::regnamespace AND proname IN ('ca_club_data_player_search','ca_club_member_search','fn_ca_player_search','fn_training_leaderboard_board_v1','trivia_daily_leaderboard_v1','trivia_mode_leaderboard_v1','trivia_pvp_ratings_leaderboard_v1','fn_training_verified_leaderboard_rank_v2','fn_training_verified_leaderboard_rank_v3','fn_player_hud_staff_find_player','fn_owner_claim_wallet_search','fn_community_search','fn_union_player_directory','get_mutual_friends') AND position('public.fn_ca_listed_player(' in prosrc)>0) = 14
-- @live-proof: NOT has_table_privilege('anon','public.ca_listed_profiles','SELECT') AND has_table_privilege('authenticated','public.ca_listed_profiles','SELECT') AND NOT has_table_privilege('authenticated','public.ca_listed_profiles','UPDATE') AND (SELECT 'security_invoker=true'=ANY(reloptions) FROM pg_class WHERE oid='public.ca_listed_profiles'::regclass)
BEGIN;
SET LOCAL lock_timeout='2s';
SET LOCAL statement_timeout='8s';

-- Retain the caller's profile permissions and RLS. No private identity fields.
CREATE VIEW public.ca_listed_profiles WITH (security_invoker=true) AS
 SELECT id, username, display_name, alias, display_name_preference, use_real_name, arena_avatar_url,
        status, created_at, avatar_url, level, is_vip, vip_tier, vip_expires_at
 FROM public.profiles WHERE public.fn_ca_listed_player(id);
REVOKE ALL ON public.ca_listed_profiles FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.ca_listed_profiles TO authenticated, service_role;

-- Change only the predicate. Refuse to overwrite any intervening authorization,
-- scoring or search change. Preserve function identity, grants and signatures.
DO $migration$
DECLARE
 item record;
 original text;
 revised text;
BEGIN
 FOR item IN SELECT name,preimage,array_agg(needle ORDER BY needle) needles,array_agg(replacement ORDER BY needle) replacements FROM (VALUES
  ('ca_club_data_player_search', 'c4f40e11045bd1f18435199232fa7bad', 'WHERE r.can_view_financials', 'WHERE r.can_view_financials AND public.fn_ca_listed_player(r.user_id)'),
  ('ca_club_member_search', 'a663c4a19586c14f340e4dea31b47966', 'WHERE cm.club_id = p_club_id', 'WHERE cm.club_id = p_club_id AND public.fn_ca_listed_player(cm.user_id)'),
  ('fn_ca_player_search', '5334b0bb2993e431ece6b18902b78274', '(coalesce(p_include_horses, true) or not coalesce(p.is_horse, false))', '(coalesce(p_include_horses, true) or not coalesce(p.is_horse, false)) AND public.fn_ca_listed_player(p.id)'),
  ('fn_training_leaderboard_board_v1', '9f0d0dd6388c98ab2fe28cea3a72b71e', 'WHERE l.period_type = p_period_type', 'WHERE l.period_type = p_period_type AND public.fn_ca_listed_player(l.user_id)'),
  ('trivia_daily_leaderboard_v1', '15327ecd91ea1b59f853bb69def25ce5', 'JOIN public.profiles p ON p.id = s.user_id', 'JOIN public.profiles p ON p.id = s.user_id AND public.fn_ca_listed_player(s.user_id)'),
  ('trivia_mode_leaderboard_v1', '8a5f80c553c318ecdbdecbdf053c050e', 'JOIN public.profiles p ON p.id = s.user_id', 'JOIN public.profiles p ON p.id = s.user_id AND public.fn_ca_listed_player(s.user_id)'),
  ('trivia_pvp_ratings_leaderboard_v1', 'f105d4c7b59ecb1c53e17d66f66bf819', 'JOIN public.profiles p ON p.id = r.user_id', 'JOIN public.profiles p ON p.id = r.user_id AND public.fn_ca_listed_player(r.user_id)'),
  ('fn_training_verified_leaderboard_rank_v2', '006e9f9e40c52ba5d13acbed038d3f40', 'WHERE user_id = p_user_id', 'WHERE user_id = p_user_id AND public.fn_ca_listed_player(user_id)'),
  ('fn_training_verified_leaderboard_rank_v2', '006e9f9e40c52ba5d13acbed038d3f40', 'WHERE better.period_type = mine.period_type', 'WHERE better.period_type = mine.period_type AND public.fn_ca_listed_player(better.user_id)'),
  ('fn_training_verified_leaderboard_rank_v3', 'b9f660a4c5a938b42cfe2f5c8e2d0226', 'WHERE user_id = p_user_id', 'WHERE user_id = p_user_id AND public.fn_ca_listed_player(user_id)'),
  ('fn_training_verified_leaderboard_rank_v3', 'b9f660a4c5a938b42cfe2f5c8e2d0226', 'WHERE period_type = p_period_type', 'WHERE period_type = p_period_type AND public.fn_ca_listed_player(user_id)'),
  ('fn_player_hud_staff_find_player', 'a664603a8c7828937d5ad3ff9c495307', 'FROM public.profiles p', 'FROM (SELECT * FROM public.profiles WHERE public.fn_ca_listed_player(id)) p'),
  ('fn_owner_claim_wallet_search', '2669dd4c6195b4bc20f9aaf2fd95935d', 'WHERE m.club_id=p_club_id', 'WHERE m.club_id=p_club_id AND public.fn_ca_listed_player(m.user_id)'),
  ('fn_community_search', '43733303ec00de630c740bae68257a58', 'WHERE coalesce(sp.discoverable, true)', 'WHERE coalesce(sp.discoverable, true) AND public.fn_ca_listed_player(p.id)'),
  ('fn_union_player_directory', 'fc06a6bf8f02822da43f6f4b4fe76385', 'WHERE pr.status IS DISTINCT FROM ''deleted''', 'WHERE pr.status IS DISTINCT FROM ''deleted'' AND public.fn_ca_listed_player(cm.user_id)'),
  ('get_mutual_friends', '7b378379d0f0a3c52db7ebee6f3cb1ae', 'JOIN public.profiles p ON p.id = mutual.friend_id', 'JOIN public.profiles p ON p.id = mutual.friend_id AND public.fn_ca_listed_player(p.id)')
 ) AS edits(name,preimage,needle,replacement) GROUP BY name,preimage
 LOOP
   SELECT pg_get_functiondef(oid) INTO STRICT original FROM pg_proc
    WHERE pronamespace='public'::regnamespace AND proname=item.name;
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

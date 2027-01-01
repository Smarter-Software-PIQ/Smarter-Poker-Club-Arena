-- The last player lists and rankings a person can open name listed players only.
-- WHY. Measured 2026-12-30 on the KINGS CLUB: the Club Dashboard's Top Players
-- ranked 62 retired or test accounts among 572, the Cashier list offered 8, 16 of
-- 245 jackpot results named one, and any profile could be looked up by name.
-- WHAT. Twelve readers ask public.fn_ca_listed_player, like every other directory.
-- A jackpot result keeps its hand and amounts and prints Player for a hidden name.
-- The Cashier list keeps the caller's own row, and a certification caller keeps
-- seeing the certification club. No ledger, balance, payout or grant changes.
-- @live-proof: (SELECT count(*) FROM pg_proc WHERE pronamespace='public'::regnamespace AND proname IN ('ca_club_member_downline','ca_club_member_downline_in_range','ca_club_member_upline_chain','ca_club_my_downline','ca_club_top_players','ca_player_nemesis','ca_player_nemesis_by_club','fn_bbj_recent_hits','fn_club_cashier_members','get_club_agents','get_public_profile_by_username','get_top_mission_completers') AND position('public.fn_ca_listed_player(' in prosrc)>0) = 12
BEGIN;
SET LOCAL lock_timeout='2s';
SET LOCAL statement_timeout='8s';

-- Change only the predicate. Refuse to overwrite any intervening change.
-- Preserve function identity, grants and signatures.
DO $migration$
DECLARE
 item record;
 original text;
 revised text;
BEGIN
 FOR item IN SELECT name,preimage,array_agg(needle ORDER BY needle) needles,array_agg(replacement ORDER BY needle) replacements FROM (VALUES
  ('ca_club_top_players', 'a0d77518f950a98b91f47b623df62088', 'HAVING sum(s.hands_played) > 0', 'HAVING sum(s.hands_played) > 0 AND public.fn_ca_listed_player(s.user_id)'),
  ('get_top_mission_completers', 'eba964fbe1242acd1e79f17c58ed8c65', 'WHERE cm.club_id = p_club_id', 'WHERE cm.club_id = p_club_id AND public.fn_ca_listed_player(cm.user_id)'),
  ('fn_club_cashier_members', 'b98c7036c4c17a2d7d79b103eeddc7bf', 'AND public.fn_cashier_member_is_active(cm.club_id, cm.user_id)', 'AND public.fn_cashier_member_is_active(cm.club_id, cm.user_id) AND (cm.user_id = v_actor OR public.fn_ca_listed_player(cm.user_id) OR NOT public.fn_ca_listed_player(v_actor))'),
  ('ca_club_member_downline', '9493d109ae60fd7eba20aabb3f315167', 'WHERE pr.status IS DISTINCT FROM ''deleted''', 'WHERE pr.status IS DISTINCT FROM ''deleted'' AND public.fn_ca_listed_player(f.uid)'),
  ('ca_club_member_downline_in_range', '7a2b82e7c93ec104d70987df0f0d4f35', 'WHERE pr.status IS DISTINCT FROM ''deleted''', 'WHERE pr.status IS DISTINCT FROM ''deleted'' AND public.fn_ca_listed_player(f.uid)'),
  ('ca_club_my_downline', 'f0abdb9494401e92a0ad1ee7e8bdf3c7', 'WHERE ur.role IN (''owner'', ''co_owner'', ''admin'', ''agent'', ''super_agent'')', 'WHERE ur.role IN (''owner'', ''co_owner'', ''admin'', ''agent'', ''super_agent'') AND public.fn_ca_listed_player(t.user_id)'),
  ('ca_club_member_upline_chain', 'a4f5a9300a997fda7f61605a648659e0', 'AND u.status IS DISTINCT FROM ''deleted''', 'AND u.status IS DISTINCT FROM ''deleted'' AND public.fn_ca_listed_player(u.id)'),
  ('ca_player_nemesis', 'a19efba652ce6eb36bf3aa4a27862064', 'WHERE coalesce(s.hands_together, 0) >= p_min_hands', 'WHERE coalesce(s.hands_together, 0) >= p_min_hands AND public.fn_ca_listed_player(n.opponent_id)'),
  ('ca_player_nemesis_by_club', 'f08330e225ff784cd49c6256b1bcac60', 'WHERE s.hands_together>=p_min_hands', 'WHERE s.hands_together>=p_min_hands AND public.fn_ca_listed_player(n.opponent_id)'),
  ('get_public_profile_by_username', '53a0578a7fb45f5eb0d4216827a35ec2', 'WHERE lower(p.username) = lower(trim(BOTH '' @'' FROM coalesce(p_username, '''')))', 'WHERE lower(p.username) = lower(trim(BOTH '' @'' FROM coalesce(p_username, ''''))) AND public.fn_ca_listed_player(p.id)'),
  ('get_club_agents', 'e4570e4683b929aaaa6f3325835536ac', 'WHERE a.club_id = p_club_id', 'WHERE a.club_id = p_club_id AND public.fn_ca_listed_player(a.user_id)'),
  ('fn_bbj_recent_hits', '84cd1e7615912965307ae78a37950e4d', 'LEFT JOIN public.profiles bb ON bb.id = x.winner_user_id', 'LEFT JOIN public.profiles bb ON bb.id = x.winner_user_id AND public.fn_ca_listed_player(x.winner_user_id)'),
  ('fn_bbj_recent_hits', '84cd1e7615912965307ae78a37950e4d', 'LEFT JOIN public.profiles hw ON hw.id = x.loser_user_id', 'LEFT JOIN public.profiles hw ON hw.id = x.loser_user_id AND public.fn_ca_listed_player(x.loser_user_id)'),
  ('fn_bbj_recent_hits', '84cd1e7615912965307ae78a37950e4d', 'LEFT JOIN public.profiles pr ON pr.id = r.user_id', 'LEFT JOIN public.profiles pr ON pr.id = r.user_id AND public.fn_ca_listed_player(r.user_id)'),
  ('fn_bbj_recent_hits', '84cd1e7615912965307ae78a37950e4d', 'x.winner_display_name, ''Player'')', 'CASE WHEN bb.id IS NOT NULL THEN x.winner_display_name END, ''Player'')'),
  ('fn_bbj_recent_hits', '84cd1e7615912965307ae78a37950e4d', 'x.loser_display_name, ''Player'')', 'CASE WHEN hw.id IS NOT NULL THEN x.loser_display_name END, ''Player'')')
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

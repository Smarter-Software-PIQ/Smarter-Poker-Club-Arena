-- Apply current player visibility to service searches and trivia result pages.
-- Preserve settled placements, awards, membership authorization and raw records.
-- @live-proof: (SELECT count(*) FROM pg_proc WHERE pronamespace='public'::regnamespace AND proname IN ('trivia_tournament_results_v1','trivia_legacy_tournament_results_v1','trivia_club_tournament_results_v1') AND position('public.fn_ca_listed_player(' in prosrc)>0) = 3
-- @live-proof: NOT has_table_privilege('anon','public.hub_listed_profiles','SELECT') AND NOT has_table_privilege('authenticated','public.hub_listed_profiles','SELECT') AND has_table_privilege('service_role','public.hub_listed_profiles','SELECT') AND NOT has_table_privilege('service_role','public.hub_listed_profiles','UPDATE') AND (SELECT 'security_invoker=true'=ANY(reloptions) FROM pg_class WHERE oid='public.hub_listed_profiles'::regclass)
-- @live-proof: NOT has_table_privilege('anon','public.hub_listed_training_verified_leaderboard','SELECT') AND NOT has_table_privilege('authenticated','public.hub_listed_training_verified_leaderboard','SELECT') AND has_table_privilege('service_role','public.hub_listed_training_verified_leaderboard','SELECT') AND NOT has_table_privilege('service_role','public.hub_listed_training_verified_leaderboard','UPDATE') AND (SELECT 'security_invoker=true'=ANY(reloptions) FROM pg_class WHERE oid='public.hub_listed_training_verified_leaderboard'::regclass)
BEGIN;
SET LOCAL lock_timeout='2s';
SET LOCAL statement_timeout='8s';

CREATE VIEW public.hub_listed_profiles WITH (security_invoker=true) AS
 SELECT p.* FROM public.profiles p WHERE public.fn_ca_listed_player(p.id);
REVOKE ALL ON public.hub_listed_profiles FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.hub_listed_profiles TO service_role;

CREATE VIEW public.hub_listed_training_verified_leaderboard WITH (security_invoker=true) AS
 SELECT p.* FROM public.training_verified_leaderboard p WHERE public.fn_ca_listed_player(p.user_id);
REVOKE ALL ON public.hub_listed_training_verified_leaderboard FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.hub_listed_training_verified_leaderboard TO service_role;

-- Change only the predicate. Refuse to overwrite any intervening authorization,
-- scoring or search change. Preserve function identity, grants and signatures.
DO $migration$
DECLARE
 item record;
 original text;
 revised text;
BEGIN
 FOR item IN SELECT name,preimage,array_agg(needle ORDER BY needle) needles,array_agg(replacement ORDER BY needle) replacements FROM (VALUES
  ('trivia_tournament_results_v1', '08aae8f720407ec070f013580b4afb3d', 'WHERE r.tournament_id = p_tournament_id', 'WHERE r.tournament_id = p_tournament_id AND EXISTS (
       SELECT 1 FROM public.trivia_tournament_entrants AS e
       WHERE e.id = r.entrant_id AND e.tournament_id = r.tournament_id
         AND public.fn_ca_listed_player(e.participant_id))'),
  ('trivia_legacy_tournament_results_v1', 'e0f2d787d27c2db243ba69cbc15315e4', 'WHERE result.tournament_id = p_tournament_id', 'WHERE result.tournament_id = p_tournament_id AND public.fn_ca_listed_player(result.participant_id)'),
  ('trivia_club_tournament_results_v1', 'b7dffa17ab1573c956bd26f55c2a1b3d', 'LEFT JOIN public.profiles p ON p.id = s.user_id', 'JOIN public.profiles p ON p.id = s.user_id AND public.fn_ca_listed_player(s.user_id)'),
  ('trivia_club_tournament_results_v1', 'b7dffa17ab1573c956bd26f55c2a1b3d', 'AND e.status = ''registered''', 'AND e.status = ''registered'' AND public.fn_ca_listed_player(e.user_id)')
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

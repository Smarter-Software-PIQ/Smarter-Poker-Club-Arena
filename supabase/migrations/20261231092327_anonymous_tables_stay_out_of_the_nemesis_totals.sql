-- 20261231092327_anonymous_tables_stay_out_of_the_nemesis_totals.sql
--
-- A TOTAL OVER ONE OPPONENT NAMES THAT OPPONENT (2026-12-31, from #12607).
--
-- At an anonymous table every seat is "Player N", live and in review. My Stats
-- still added those hands into "Your Nemesis" and "Best Against", which name the
-- opponent and show the portrait. Twenty-five hands with one Player 4 were enough
-- to learn who Player 4 is. The first anonymous table since those lists were
-- built opened on December 30 and has dealt 77 hands.
--
-- Both reads now leave out hands dealt at an anonymous table, from the money and
-- from the hands-together count. The tables are looked up from the caller's own
-- hands, through the covering index: 62 ms cold for a player with 2,196 hands.
-- Reads only. Every other hand, figure and field is unchanged.
--
-- @replaces-md5: public.ca_player_nemesis(uuid,integer,integer,integer,text)=12480d77cc3c00a0498a4264b3724e45
-- @replaces-md5: public.ca_player_nemesis_by_club(uuid,integer,integer,integer,text,uuid)=cb60d6344cb5ff44d9f5fcdbf0c422f9
-- @live-proof: position('anon_tables' IN pg_get_functiondef('public.ca_player_nemesis(uuid,integer,integer,integer,text)'::regprocedure))>0 AND position('anon_tables' IN pg_get_functiondef('public.ca_player_nemesis_by_club(uuid,integer,integer,integer,text,uuid)'::regprocedure))>0 AND NOT has_function_privilege('anon','public.ca_player_nemesis(uuid,integer,integer,integer,text)','EXECUTE') AND NOT has_function_privilege('anon','public.ca_player_nemesis_by_club(uuid,integer,integer,integer,text,uuid)','EXECUTE')

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $preimage$
BEGIN
  IF md5(pg_get_functiondef('public.ca_player_nemesis(uuid,integer,integer,integer,text)'::regprocedure))
     <> '12480d77cc3c00a0498a4264b3724e45' THEN
    RAISE EXCEPTION 'PREIMAGE: ca_player_nemesis changed since it was read';
  END IF;
  IF md5(pg_get_functiondef('public.ca_player_nemesis_by_club(uuid,integer,integer,integer,text,uuid)'::regprocedure))
     <> 'cb60d6344cb5ff44d9f5fcdbf0c422f9' THEN
    RAISE EXCEPTION 'PREIMAGE: ca_player_nemesis_by_club changed since it was read';
  END IF;
END
$preimage$;

CREATE OR REPLACE FUNCTION public.ca_player_nemesis(p_user uuid, p_days integer DEFAULT NULL::integer, p_min_hands integer DEFAULT 25, p_limit integer DEFAULT 10, p_asset text DEFAULT 'chips'::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_result jsonb;
BEGIN
  PERFORM public.ca_assert_self(p_user);
  IF p_asset IS NULL OR p_asset NOT IN ('chips', 'diamonds') THEN
    RAISE EXCEPTION 'unknown stats asset: %', p_asset USING ERRCODE = '22023';
  END IF;

  -- AN ANONYMOUS TABLE STAYS ANONYMOUS IN THE TOTALS (20261231092327). A sum over
  -- hands with one opponent names that opponent, so hands dealt at a table that is
  -- anonymous are left out. Only tables this player has hands at are looked up.
  WITH anon_tables AS MATERIALIZED (
    SELECT t.id
      FROM (SELECT DISTINCT f.table_id FROM public.ca_hand_facts f
             WHERE f.user_id = p_user AND f.tournament_id IS NULL
               AND (p_days IS NULL OR f.played_at >= now() - make_interval(days => p_days))) mine
      JOIN public.tables t ON t.id = mine.table_id
     WHERE t.is_anonymous
  ),
  flows AS MATERIALIZED (
    SELECT t.loser_id  AS opponent_id,  t.amount AS delta
    FROM public.ca_hand_transfers t
    WHERE EXISTS (SELECT 1 FROM public.ca_hand_facts cf WHERE cf.hand_id=t.hand_id AND cf.user_id=p_user AND cf.tournament_id IS NULL AND NOT EXISTS (SELECT 1 FROM anon_tables x WHERE x.id = cf.table_id)) AND t.winner_id = p_user
      AND coalesce(t.club_id IN (SELECT c.id FROM public.clubs c WHERE c.asset = 'diamonds'), false) = (p_asset = 'diamonds')
      AND (p_days IS NULL OR t.played_at >= now() - make_interval(days => p_days))
    UNION ALL
    SELECT t.winner_id AS opponent_id, -t.amount AS delta
    FROM public.ca_hand_transfers t
    WHERE EXISTS (SELECT 1 FROM public.ca_hand_facts cf WHERE cf.hand_id=t.hand_id AND cf.user_id=p_user AND cf.tournament_id IS NULL AND NOT EXISTS (SELECT 1 FROM anon_tables x WHERE x.id = cf.table_id)) AND t.loser_id = p_user
      AND coalesce(t.club_id IN (SELECT c.id FROM public.clubs c WHERE c.asset = 'diamonds'), false) = (p_asset = 'diamonds')
      AND (p_days IS NULL OR t.played_at >= now() - make_interval(days => p_days))
  ),
  netted AS MATERIALIZED (
    SELECT opponent_id, sum(delta) AS net_chips
    FROM flows
    GROUP BY opponent_id
  ),
  shared AS MATERIALIZED (
    SELECT o.opponent_id, count(*) AS hands_together, max(f.played_at) AS last_played_at
    FROM public.ca_hand_facts f
    CROSS JOIN LATERAL unnest(coalesce(f.opponent_ids, '{}'::uuid[])) AS o(opponent_id)
    WHERE f.user_id = p_user AND f.tournament_id IS NULL
      AND NOT EXISTS (SELECT 1 FROM anon_tables x WHERE x.id = f.table_id)
      AND coalesce(f.club_id IN (SELECT c.id FROM public.clubs c WHERE c.asset = 'diamonds'), false) = (p_asset = 'diamonds')
      AND (p_days IS NULL OR f.played_at >= now() - make_interval(days => p_days))
    GROUP BY o.opponent_id
  ),
  joined AS MATERIALIZED (
    SELECT
      n.opponent_id,
      n.net_chips,
      coalesce(s.hands_together, 0) AS hands_together,
      s.last_played_at,
      pr.username,
      pr.avatar_url
    FROM netted n
    LEFT JOIN shared s   ON s.opponent_id = n.opponent_id
    LEFT JOIN public.profiles pr ON pr.id = n.opponent_id
    WHERE coalesce(s.hands_together, 0) >= p_min_hands AND public.fn_ca_listed_player(n.opponent_id)
  )
  SELECT jsonb_build_object(
    'nemesis', (
      SELECT jsonb_build_object(
        'opponent_id', opponent_id, 'username', username, 'avatar_url', avatar_url,
        'net_chips', round(net_chips, 2), 'hands_together', hands_together,
        'last_played_at', last_played_at)
      FROM joined WHERE net_chips < 0 ORDER BY net_chips ASC LIMIT 1
    ),
    'target', (
      SELECT jsonb_build_object(
        'opponent_id', opponent_id, 'username', username, 'avatar_url', avatar_url,
        'net_chips', round(net_chips, 2), 'hands_together', hands_together,
        'last_played_at', last_played_at)
      FROM joined WHERE net_chips > 0 ORDER BY net_chips DESC LIMIT 1
    ),
    'worst', coalesce((
      SELECT jsonb_agg(x) FROM (
        SELECT opponent_id, username, avatar_url, round(net_chips, 2) AS net_chips,
               hands_together, last_played_at
        FROM joined WHERE net_chips < 0 ORDER BY net_chips ASC LIMIT p_limit
      ) x), '[]'::jsonb),
    'best', coalesce((
      SELECT jsonb_agg(x) FROM (
        SELECT opponent_id, username, avatar_url, round(net_chips, 2) AS net_chips,
               hands_together, last_played_at
        FROM joined WHERE net_chips > 0 ORDER BY net_chips DESC LIMIT p_limit
      ) x), '[]'::jsonb),
    'min_hands', p_min_hands,
    'opponents_qualified', (SELECT count(*) FROM joined),
    'generated_at', now()
  ) INTO v_result;

  RETURN v_result;
END $function$;

CREATE OR REPLACE FUNCTION public.ca_player_nemesis_by_club(p_user uuid, p_days integer DEFAULT NULL::integer, p_min_hands integer DEFAULT 25, p_limit integer DEFAULT 10, p_asset text DEFAULT 'chips'::text, p_club_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET statement_timeout TO '20s'
 SET work_mem TO '64MB'
 SET enable_indexscan TO 'off'
 SET search_path TO 'public'
AS $function$
BEGIN
  -- funded_stats_scope: historical funding, original caller gates.
  PERFORM public.ca_assert_player_stats_club(p_user,p_club_id,p_asset);
  -- AN ANONYMOUS TABLE STAYS ANONYMOUS IN THE TOTALS (20261231092327). A sum over
  -- hands with one opponent names that opponent, so hands dealt at a table that is
  -- anonymous are left out. Only tables this player has hands at are looked up.
  RETURN (WITH anon_tables AS MATERIALIZED (
    SELECT t.id
      FROM (SELECT DISTINCT f.table_id FROM public.ca_hand_facts f
             WHERE f.user_id=p_user AND f.tournament_id IS NULL) mine
      JOIN public.tables t ON t.id=mine.table_id
     WHERE t.is_anonymous
  ), funded_stats_scope AS MATERIALIZED (SELECT hand_id,user_id,played_at,opponent_ids,funded_club,table_id FROM (
 WITH receipts AS MATERIALIZED (
  SELECT DISTINCT ON(a.table_id,a.account_entity_id,a.seat_joined_at)
   a.table_id,a.account_entity_id,a.seat_joined_at,a.funding_club_id
  FROM (
   SELECT table_id,account_entity_id,seat_joined_at,funding_club_id,recorded_at AS seq_at,id AS seq_id
   FROM public.cash_participant_funding_receipts
   WHERE account_entity_id=p_user AND operation_kind='buyin'
   UNION ALL
   SELECT to_table_id AS table_id,player_id AS account_entity_id,created_at AS seat_joined_at,club_id AS funding_club_id,created_at AS seq_at,move_id AS seq_id
   FROM public.cash_seat_move_receipts
   WHERE player_id=p_user
  ) a
  ORDER BY a.table_id,a.account_entity_id,a.seat_joined_at,a.seq_at DESC,a.seq_id DESC
 ), funding AS MATERIALIZED (
  SELECT *,lead(seat_joined_at) OVER(PARTITION BY table_id,account_entity_id ORDER BY seat_joined_at) until_at
  FROM receipts
 )
 SELECT fact.*,coalesce(x.funding_club_id,tp.club_id,ra.club_id,fact.club_id) funded_club
 FROM public.ca_hand_facts fact
 LEFT JOIN funding x ON fact.tournament_id IS NULL AND x.table_id=fact.table_id
  AND fact.played_at>=x.seat_joined_at AND (x.until_at IS NULL OR fact.played_at<x.until_at)
 LEFT JOIN public.tournament_players tp ON tp.tournament_id=fact.tournament_id AND tp.user_id=fact.user_id
 LEFT JOIN public.rake_attributions ra ON x.funding_club_id IS NULL AND tp.club_id IS NULL
  AND ra.hand_id=fact.hand_id AND ra.player_id=fact.user_id
 WHERE fact.user_id=p_user AND fact.tournament_id IS NULL
 ) resolved), flows AS (
    SELECT loser_id opponent_id,amount delta FROM public.ca_hand_transfers ht LEFT JOIN funded_stats_scope hf ON hf.hand_id=ht.hand_id
      WHERE EXISTS (SELECT 1 FROM public.ca_hand_facts cf WHERE cf.hand_id=ht.hand_id AND cf.user_id=p_user AND cf.tournament_id IS NULL AND NOT EXISTS (SELECT 1 FROM anon_tables x WHERE x.id=cf.table_id)) AND winner_id=p_user AND coalesce(hf.funded_club,ht.club_id)=p_club_id AND (p_days IS NULL OR ht.played_at>=now()-make_interval(days=>least(greatest(p_days,1),3650)))
    UNION ALL SELECT winner_id,-amount FROM public.ca_hand_transfers ht LEFT JOIN funded_stats_scope hf ON hf.hand_id=ht.hand_id
      WHERE EXISTS (SELECT 1 FROM public.ca_hand_facts cf WHERE cf.hand_id=ht.hand_id AND cf.user_id=p_user AND cf.tournament_id IS NULL AND NOT EXISTS (SELECT 1 FROM anon_tables x WHERE x.id=cf.table_id)) AND loser_id=p_user AND coalesce(hf.funded_club,ht.club_id)=p_club_id AND (p_days IS NULL OR ht.played_at>=now()-make_interval(days=>least(greatest(p_days,1),3650)))
  ), netted AS (SELECT opponent_id,sum(delta) net_chips FROM flows GROUP BY opponent_id),
  shared AS (SELECT o.opponent_id,count(*) hands_together,max(f.played_at) last_played_at
    FROM funded_stats_scope f CROSS JOIN LATERAL unnest(coalesce(f.opponent_ids,'{}'::uuid[])) o(opponent_id)
    WHERE f.user_id=p_user AND f.funded_club=p_club_id
      AND NOT EXISTS (SELECT 1 FROM anon_tables x WHERE x.id=f.table_id)
      AND (p_days IS NULL OR f.played_at>=now()-make_interval(days=>least(greatest(p_days,1),3650))) GROUP BY o.opponent_id),
  j AS (SELECT n.opponent_id,n.net_chips,s.hands_together,s.last_played_at,p.username,p.avatar_url
    FROM netted n JOIN shared s USING(opponent_id) LEFT JOIN public.profiles p ON p.id=n.opponent_id
    WHERE s.hands_together>=p_min_hands AND public.fn_ca_listed_player(n.opponent_id))
  SELECT jsonb_build_object('contract_version',2,
    'scope',jsonb_build_object('target_user_id',p_user,'club_id',p_club_id,'asset',p_asset,
      'range_days',CASE WHEN p_days IS NULL THEN NULL ELSE least(greatest(p_days,1),3650) END,'visibility','owner'),
    'nemesis',(SELECT to_jsonb(x) FROM (SELECT * FROM j WHERE net_chips<0 ORDER BY net_chips LIMIT 1)x),
    'target',(SELECT to_jsonb(x) FROM (SELECT * FROM j WHERE net_chips>0 ORDER BY net_chips DESC LIMIT 1)x),
    'worst',coalesce((SELECT jsonb_agg(x) FROM (SELECT * FROM j WHERE net_chips<0 ORDER BY net_chips LIMIT p_limit)x),'[]'::jsonb),
    'best',coalesce((SELECT jsonb_agg(x) FROM (SELECT * FROM j WHERE net_chips>0 ORDER BY net_chips DESC LIMIT p_limit)x),'[]'::jsonb),
    'min_hands',p_min_hands,'opponents_qualified',(SELECT count(*) FROM j),'generated_at',now()));
END;$function$;

REVOKE ALL ON FUNCTION public.ca_player_nemesis(uuid,integer,integer,integer,text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.ca_player_nemesis_by_club(uuid,integer,integer,integer,text,uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ca_player_nemesis(uuid,integer,integer,integer,text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.ca_player_nemesis_by_club(uuid,integer,integer,integer,text,uuid) TO authenticated, service_role;

DO $postimage$
BEGIN
  IF md5(pg_get_functiondef('public.ca_player_nemesis(uuid,integer,integer,integer,text)'::regprocedure))
     <> '9b696e3468fc4cd60d40c64ef0a8a6ed' THEN
    RAISE EXCEPTION 'POSTIMAGE: ca_player_nemesis is not the qualified body';
  END IF;
  IF md5(pg_get_functiondef('public.ca_player_nemesis_by_club(uuid,integer,integer,integer,text,uuid)'::regprocedure))
     <> 'd32e619d908a03c99cf43c08d7fac565' THEN
    RAISE EXCEPTION 'POSTIMAGE: ca_player_nemesis_by_club is not the qualified body';
  END IF;
END
$postimage$;

-- @probe-for: public.ca_player_nemesis
DO $probe$
BEGIN
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  IF public.ca_player_nemesis(gen_random_uuid(), 1) -> 'nemesis' IS DISTINCT FROM 'null'::jsonb THEN
    RAISE EXCEPTION 'PROBE: a player with no hands has a nemesis';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END
$probe$;

-- @probe-for: public.ca_player_nemesis_by_club
DO $probe$
DECLARE
  v_user uuid;
  v_club uuid;
BEGIN
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  SELECT cm.user_id, cm.club_id INTO v_user, v_club
    FROM public.club_members cm JOIN public.clubs c ON c.id = cm.club_id
   WHERE cm.status = 'active' AND coalesce(c.lifecycle_status, 'active') <> 'retired'
     AND coalesce(c.asset, 'chips') = 'chips'
   LIMIT 1;
  BEGIN
    PERFORM public.ca_player_nemesis_by_club(coalesce(v_user, gen_random_uuid()), 1, 25, 10,
      'chips', coalesce(v_club, gen_random_uuid()));
  EXCEPTION WHEN insufficient_privilege THEN
    -- Only a database with no active member may refuse here.
    IF v_user IS NOT NULL THEN RAISE; END IF;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END
$probe$;

COMMIT;

-- Club Data downline scope: mask non-downline cash-table creator_name (2026-12-25).
--
-- WHY. In downline scope (super_agent, agent, sub_agent; v_users IS NOT NULL),
-- the Club Data screen and player-totals readers joined public.profiles on
-- tables.created_by without checking whether t.created_by belongs to v_users.
-- A cash table created by an upline admin/owner or an unrelated agent could
-- therefore expose that non-downline username in rows[].creator_name and allow
-- p_search to match cash tables by a non-downline creator's username.
--
-- WHAT. Only when v_users IS NOT NULL (downline scope), mask creator_name to
-- NULL unless t.created_by = ANY(v_users), and only allow p_search to match
-- creator username when v_users IS NULL OR t.created_by = ANY(v_users).
-- Whole-club scope (v_users IS NULL) is unchanged; no figures change.
--
-- @live-proof: pg_get_functiondef('public.ca_club_data_screen_pacific_basis_core(uuid,date,date,text,text,text,integer)'::regprocedure) LIKE '%t.created_by = ANY (v_users)%'
-- @live-proof: pg_get_functiondef('public.ca_club_data_screen_union_basis(uuid,date,date,text,text,text,integer)'::regprocedure) LIKE '%t.created_by = ANY (v_users)%'
-- @live-proof: pg_get_functiondef('public.ca_club_data_player_totals_pacific_basis_core(uuid,date,date,text,text,text)'::regprocedure) LIKE '%t.created_by=ANY(v_users)%'
-- @live-proof: pg_get_functiondef('public.ca_club_data_player_totals_union_basis(uuid,date,date,text,text,text)'::regprocedure) LIKE '%t.created_by=ANY(v_users)%'

BEGIN;
SET LOCAL lock_timeout = '4s';
SET LOCAL statement_timeout = '10s';

CREATE OR REPLACE FUNCTION public.ca_club_data_player_totals_chicago_basis(p_club_id uuid, p_start date, p_end date, p_game text DEFAULT 'ALL'::text, p_stakes text DEFAULT 'ALL'::text, p_search text DEFAULT NULL::text) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    SET work_mem TO '64MB'
    AS $$
DECLARE
  v_scope text := public.fn_ca_club_data_scope(p_club_id);
  v_users uuid[];
  v_clubs uuid[];
  v_game text := upper(coalesce(nullif(p_game,''),'ALL'));
  v_stakes text := upper(coalesce(nullif(p_stakes,''),'ALL'));
  v_search text := nullif(btrim(coalesce(p_search,'')),'');
  v_result jsonb;
BEGIN
  IF v_scope IS NULL THEN RAISE EXCEPTION 'not authorized for this club' USING ERRCODE='42501'; END IF;
  IF p_start IS NULL OR p_end IS NULL OR p_start > p_end OR p_end > (now() AT TIME ZONE 'America/Chicago')::date OR p_end-p_start > 92 THEN
    RAISE EXCEPTION 'invalid Chicago date range' USING ERRCODE='22023';
  END IF;
  IF v_game NOT IN ('ALL','HOLDEM','OMAHA','MIXED','MTT','SNG') OR v_stakes NOT IN ('ALL','MICRO','SMALL','MID','HIGH') THEN
    RAISE EXCEPTION 'invalid game filters' USING ERRCODE='22023';
  END IF;
  v_clubs := public.fn_ca_club_data_clubs(p_club_id);
  IF v_scope='downline' THEN v_users := public.fn_ca_club_data_downline(p_club_id,auth.uid()); END IF;
  WITH facts AS MATERIALIZED (
    SELECT d.kind,d.game_id,d.user_id,sum(d.winnings) winnings,sum(d.fee) fee
    FROM public.ca_stats_club_data_fact_ct d
    WHERE d.club_id=ANY(v_clubs) AND d.stat_date BETWEEN p_start AND p_end
      AND (v_users IS NULL OR d.user_id=ANY(v_users))
    GROUP BY d.kind,d.game_id,d.user_id
  ), felt AS (
    SELECT 'CASH'::text kind,s.table_id game_id,s.user_id,sum(s.stack) winnings,0::numeric fee
    FROM public.table_seats s JOIN public.tables t ON t.id=s.table_id AND t.tournament_id IS NULL
    WHERE s.left_at IS NULL AND s.user_id IS NOT NULL AND coalesce(s.status,'active')<>'left' AND coalesce(s.stack,0)>0
      AND (s.joined_at AT TIME ZONE 'America/Chicago')::date BETWEEN p_start AND p_end
      AND coalesce(s.club_id,public.fn_ca_cash_reporting_club(t.union_id,t.club_id,s.user_id))=ANY(v_clubs)
      AND (v_users IS NULL OR s.user_id=ANY(v_users))
    GROUP BY s.table_id,s.user_id
  ), movements AS (
    SELECT * FROM facts UNION ALL SELECT * FROM felt
  ), described AS (
    SELECT d.*,
      CASE WHEN d.kind='CASH' THEN
        CASE WHEN coalesce(t.game_variant,'') ILIKE '%plo%' OR coalesce(t.game_variant,'') ILIKE '%omaha%' THEN 'OMAHA'
          WHEN coalesce(t.game_variant,'') ILIKE '%mixed%' OR coalesce(t.game_mode,'') ILIKE '%mixed%' THEN 'MIXED' ELSE 'HOLDEM' END
        ELSE tr.tournament_type END game_class,
      CASE WHEN coalesce(t.big_blind,0)<1 THEN 'MICRO' WHEN t.big_blind<5 THEN 'SMALL' WHEN t.big_blind<25 THEN 'MID' ELSE 'HIGH' END stakes_tier,
      CASE WHEN d.kind='CASH' THEN coalesce(t.name,'Unnamed') ELSE coalesce(tr.name,'Tournament') END game_name,
      CASE WHEN d.kind='CASH' AND (v_users IS NULL OR t.created_by=ANY(v_users)) THEN pr.username ELSE NULL END creator,
      (d.kind='TOURNAMENT' AND tr.tournament_type='MTT' AND coalesce(tr.status IN ('COMPLETED','CANCELLED'),false)) finished_mtt
    FROM movements d
    LEFT JOIN public.tables t ON d.kind='CASH' AND t.id=d.game_id
    LEFT JOIN public.profiles pr ON pr.id=t.created_by
    LEFT JOIN public.tournaments tr ON d.kind='TOURNAMENT' AND tr.id=d.game_id
  ), filtered AS (
    SELECT * FROM described d
    WHERE (v_game='ALL' OR d.game_class=v_game)
      AND (v_stakes='ALL' OR (d.kind='CASH' AND d.stakes_tier=v_stakes))
      AND (v_search IS NULL OR d.game_name ILIKE '%'||v_search||'%' OR d.game_id::text ILIKE '%'||v_search||'%'
        OR (d.kind='CASH' AND d.creator ILIKE '%'||v_search||'%'))
  ), players AS (
    SELECT user_id,sum(winnings) total_winnings,
      coalesce(sum(winnings) FILTER (WHERE finished_mtt),0) mtt_winnings,
      sum(fee) fee
    FROM filtered GROUP BY user_id
  )
  SELECT jsonb_build_object('contract','ca_club_data_player_totals.v1','club_id',p_club_id,
    'range',jsonb_build_object('start',p_start,'end',p_end),
    'filters',jsonb_build_object('game',v_game,'stakes',v_stakes,'search',v_search),
    'scope',v_scope,'day_basis','America/Chicago','generated_at',now(),
    'players',coalesce(jsonb_agg(jsonb_build_object('user_id',p.user_id,
      'name',CASE WHEN p.user_id='00000000-0000-0000-0000-000000000000'::uuid THEN 'Unattributed Fees'
        ELSE coalesce(public.fn_arena_name(pr.alias,pr.username,pr.display_name,pr.first_name,pr.last_name,pr.full_name),'Player') END,
      'total_winnings',p.total_winnings,'mtt_winnings',p.mtt_winnings,'fee',p.fee) ORDER BY p.total_winnings DESC,p.user_id),'[]'::jsonb))
    INTO v_result FROM players p LEFT JOIN public.profiles pr ON pr.id=p.user_id;
  RETURN v_result;
END;
$$;
REVOKE ALL ON FUNCTION public.ca_club_data_player_totals_chicago_basis(uuid, date, date, text, text, text) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.ca_club_data_player_totals_pacific_basis_core(p_club_id uuid, p_start date, p_end date, p_game text DEFAULT 'ALL'::text, p_stakes text DEFAULT 'ALL'::text, p_search text DEFAULT NULL::text) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    SET work_mem TO '64MB'
    AS $$
DECLARE
  v_scope text := public.fn_ca_club_data_scope(p_club_id);
  v_users uuid[];
  v_clubs uuid[];
  v_game text := upper(coalesce(nullif(p_game,''),'ALL'));
  v_stakes text := upper(coalesce(nullif(p_stakes,''),'ALL'));
  v_search text := nullif(btrim(coalesce(p_search,'')),'');
  v_result jsonb;
BEGIN
  IF v_scope IS NULL THEN RAISE EXCEPTION 'not authorized for this club' USING ERRCODE='42501'; END IF;
  IF p_start IS NULL OR p_end IS NULL OR p_start > p_end OR p_end > public.fn_ca_club_data_pacific_day(now()) OR p_end-p_start > 92 THEN
    RAISE EXCEPTION 'invalid Chicago date range' USING ERRCODE='22023';
  END IF;
  IF v_game NOT IN ('ALL','HOLDEM','OMAHA','MIXED','MTT','SNG') OR v_stakes NOT IN ('ALL','MICRO','SMALL','MID','HIGH') THEN
    RAISE EXCEPTION 'invalid game filters' USING ERRCODE='22023';
  END IF;
  v_clubs := public.fn_ca_club_data_clubs(p_club_id);
  IF v_scope='downline' THEN v_users := public.fn_ca_club_data_downline(p_club_id,auth.uid()); END IF;
  WITH facts AS MATERIALIZED (
    SELECT d.kind,d.game_id,d.user_id,sum(d.winnings) winnings,sum(d.fee) fee
    FROM public.ca_club_data_pacific_fact_ct d
    WHERE d.club_id=ANY(v_clubs) AND d.stat_date BETWEEN p_start AND p_end
      AND (v_users IS NULL OR d.user_id=ANY(v_users))
    GROUP BY d.kind,d.game_id,d.user_id
  ), felt AS (
    SELECT 'CASH'::text kind,s.table_id game_id,s.user_id,sum(s.stack) winnings,0::numeric fee
    FROM public.table_seats s JOIN public.tables t ON t.id=s.table_id AND t.tournament_id IS NULL
    WHERE s.left_at IS NULL AND s.user_id IS NOT NULL AND coalesce(s.status,'active')<>'left' AND coalesce(s.stack,0)>0
      AND (s.joined_at AT TIME ZONE 'America/Los_Angeles')::date BETWEEN p_start AND p_end
      AND coalesce(s.club_id,public.fn_ca_cash_reporting_club(t.union_id,t.club_id,s.user_id))=ANY(v_clubs)
      AND (v_users IS NULL OR s.user_id=ANY(v_users))
    GROUP BY s.table_id,s.user_id
  ), movements AS (
    SELECT * FROM facts UNION ALL SELECT * FROM felt
  ), described AS (
    SELECT d.*,
      CASE WHEN d.kind='CASH' THEN
        CASE WHEN coalesce(t.game_variant,'') ILIKE '%plo%' OR coalesce(t.game_variant,'') ILIKE '%omaha%' THEN 'OMAHA'
          WHEN coalesce(t.game_variant,'') ILIKE '%mixed%' OR coalesce(t.game_mode,'') ILIKE '%mixed%' THEN 'MIXED' ELSE 'HOLDEM' END
        ELSE tr.tournament_type END game_class,
      CASE WHEN coalesce(t.big_blind,0)<1 THEN 'MICRO' WHEN t.big_blind<5 THEN 'SMALL' WHEN t.big_blind<25 THEN 'MID' ELSE 'HIGH' END stakes_tier,
      CASE WHEN d.kind='CASH' THEN coalesce(t.name,'Unnamed') ELSE coalesce(tr.name,'Tournament') END game_name,
      CASE WHEN d.kind='CASH' AND (v_users IS NULL OR t.created_by=ANY(v_users)) THEN pr.username ELSE NULL END creator,
      (d.kind='TOURNAMENT' AND tr.tournament_type='MTT' AND coalesce(tr.status IN ('COMPLETED','CANCELLED'),false)) finished_mtt
    FROM movements d
    LEFT JOIN public.tables t ON d.kind='CASH' AND t.id=d.game_id
    LEFT JOIN public.profiles pr ON pr.id=t.created_by
    LEFT JOIN public.tournaments tr ON d.kind='TOURNAMENT' AND tr.id=d.game_id
  ), filtered AS (
    SELECT * FROM described d
    WHERE (v_game='ALL' OR d.game_class=v_game)
      AND (v_stakes='ALL' OR (d.kind='CASH' AND d.stakes_tier=v_stakes))
      AND (v_search IS NULL OR d.game_name ILIKE '%'||v_search||'%' OR d.game_id::text ILIKE '%'||v_search||'%'
        OR (d.kind='CASH' AND d.creator ILIKE '%'||v_search||'%'))
  ), players AS (
    SELECT user_id,sum(winnings) total_winnings,
      coalesce(sum(winnings) FILTER (WHERE finished_mtt),0) mtt_winnings,
      sum(fee) fee
    FROM filtered GROUP BY user_id
  )
  SELECT jsonb_build_object('contract','ca_club_data_player_totals.v1','club_id',p_club_id,
    'range',jsonb_build_object('start',p_start,'end',p_end),
    'filters',jsonb_build_object('game',v_game,'stakes',v_stakes,'search',v_search),
    'scope',v_scope,'day_basis','America/Los_Angeles 00:00','generated_at',now(),
    'players',coalesce(jsonb_agg(jsonb_build_object('user_id',p.user_id,
      'name',CASE WHEN p.user_id='00000000-0000-0000-0000-000000000000'::uuid THEN 'Unattributed Fees'
        ELSE coalesce(public.fn_arena_name(pr.alias,pr.username,pr.display_name,pr.first_name,pr.last_name,pr.full_name),'Player') END,
      'total_winnings',p.total_winnings,'mtt_winnings',p.mtt_winnings,'fee',p.fee) ORDER BY p.total_winnings DESC,p.user_id),'[]'::jsonb))
    INTO v_result FROM players p LEFT JOIN public.profiles pr ON pr.id=p.user_id;
  RETURN v_result;
END;
$$;
REVOKE ALL ON FUNCTION public.ca_club_data_player_totals_pacific_basis_core(uuid, date, date, text, text, text) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.ca_club_data_player_totals_union_basis(p_club_id uuid, p_start date, p_end date, p_game text DEFAULT 'ALL'::text, p_stakes text DEFAULT 'ALL'::text, p_search text DEFAULT NULL::text) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    SET work_mem TO '64MB'
    AS $$
DECLARE
  v_scope text := public.fn_ca_club_data_scope(p_club_id);
  v_users uuid[];
  v_clubs uuid[];
  v_game text := upper(coalesce(nullif(p_game,''),'ALL'));
  v_stakes text := upper(coalesce(nullif(p_stakes,''),'ALL'));
  v_search text := nullif(btrim(coalesce(p_search,'')),'');
  v_result jsonb;
BEGIN
  IF v_scope IS NULL THEN RAISE EXCEPTION 'not authorized for this club' USING ERRCODE='42501'; END IF;
  IF p_end > public.fn_ca_accounting_day(now()) THEN p_end := public.fn_ca_accounting_day(now()); END IF;
  IF p_start > p_end THEN p_start := p_end; END IF;
  IF p_start IS NULL OR p_end IS NULL OR p_start > p_end OR p_end-p_start > 92 THEN
    RAISE EXCEPTION 'invalid Chicago date range' USING ERRCODE='22023';
  END IF;
  IF v_game NOT IN ('ALL','HOLDEM','OMAHA','MIXED','MTT','SNG') OR v_stakes NOT IN ('ALL','MICRO','SMALL','MID','HIGH') THEN
    RAISE EXCEPTION 'invalid game filters' USING ERRCODE='22023';
  END IF;
  v_clubs := public.fn_ca_club_data_clubs(p_club_id);
  IF v_scope='downline' THEN v_users := public.fn_ca_club_data_downline(p_club_id,auth.uid()); END IF;
  WITH facts AS MATERIALIZED (
    SELECT d.kind,d.game_id,d.user_id,sum(d.winnings) winnings,sum(d.fee) fee
    FROM public.ca_club_acct_fact_ct d
    WHERE d.club_id=ANY(v_clubs) AND d.stat_date BETWEEN p_start AND p_end
      AND (v_users IS NULL OR d.user_id=ANY(v_users))
    GROUP BY d.kind,d.game_id,d.user_id
  ), felt AS (
    SELECT 'CASH'::text kind,s.table_id game_id,s.user_id,0::numeric winnings,0::numeric fee
    FROM public.table_seats s JOIN public.tables t ON t.id=s.table_id AND t.tournament_id IS NULL
    WHERE s.left_at IS NULL AND s.user_id IS NOT NULL AND coalesce(s.status,'active')<>'left' AND coalesce(s.stack,0)>0
      AND public.fn_ca_accounting_day(s.joined_at) BETWEEN p_start AND p_end
      AND coalesce(s.club_id,public.fn_ca_cash_reporting_club(t.union_id,t.club_id,s.user_id))=ANY(v_clubs)
      AND (v_users IS NULL OR s.user_id=ANY(v_users))
    GROUP BY s.table_id,s.user_id
  ), movements AS (
    SELECT * FROM facts UNION ALL SELECT * FROM felt
  ), described AS (
    SELECT d.*,
      CASE WHEN d.kind='CASH' THEN
        CASE WHEN coalesce(t.game_variant,'') ILIKE '%plo%' OR coalesce(t.game_variant,'') ILIKE '%omaha%' THEN 'OMAHA'
          WHEN coalesce(t.game_variant,'') ILIKE '%mixed%' OR coalesce(t.game_mode,'') ILIKE '%mixed%' THEN 'MIXED' ELSE 'HOLDEM' END
        ELSE tr.tournament_type END game_class,
      CASE WHEN coalesce(t.big_blind,0)<1 THEN 'MICRO' WHEN t.big_blind<5 THEN 'SMALL' WHEN t.big_blind<25 THEN 'MID' ELSE 'HIGH' END stakes_tier,
      CASE WHEN d.kind='CASH' THEN coalesce(t.name,'Unnamed') ELSE coalesce(tr.name,'Tournament') END game_name,
      CASE WHEN d.kind='CASH' AND (v_users IS NULL OR t.created_by=ANY(v_users)) THEN pr.username ELSE NULL END creator,
      (d.kind='TOURNAMENT' AND tr.tournament_type='MTT' AND coalesce(tr.status IN ('COMPLETED','CANCELLED'),false)) finished_mtt
    FROM movements d
    LEFT JOIN public.tables t ON d.kind='CASH' AND t.id=d.game_id
    LEFT JOIN public.profiles pr ON pr.id=t.created_by
    LEFT JOIN public.tournaments tr ON d.kind='TOURNAMENT' AND tr.id=d.game_id
  ), filtered AS (
    SELECT * FROM described d
    WHERE (v_game='ALL' OR d.game_class=v_game)
      AND (v_stakes='ALL' OR (d.kind='CASH' AND d.stakes_tier=v_stakes))
      AND (v_search IS NULL OR d.game_name ILIKE '%'||v_search||'%' OR d.game_id::text ILIKE '%'||v_search||'%'
        OR (d.kind='CASH' AND d.creator ILIKE '%'||v_search||'%'))
  ), players AS (
    SELECT user_id,sum(winnings) total_winnings,
      coalesce(sum(winnings) FILTER (WHERE finished_mtt),0) mtt_winnings,
      sum(fee) fee
    FROM filtered GROUP BY user_id
  )
  SELECT jsonb_build_object('contract','ca_club_data_player_totals.v1','club_id',p_club_id,
    'range',jsonb_build_object('start',p_start,'end',p_end),
    'filters',jsonb_build_object('game',v_game,'stakes',v_stakes,'search',v_search),
    'scope',v_scope,'day_basis','America/Los_Angeles 00:00','accounting_basis','union_invoice_accounting','accounting_coverage',public.fn_ca_club_acct_coverage(p_club_id,p_start,p_end),'generated_at',now(),
    'players',coalesce(jsonb_agg(jsonb_build_object('user_id',p.user_id,
      'name',CASE WHEN p.user_id='00000000-0000-0000-0000-000000000000'::uuid THEN 'Unattributed Fees'
        ELSE coalesce(public.fn_arena_name(pr.alias,pr.username,pr.display_name,pr.first_name,pr.last_name,pr.full_name),'Player') END,
      'total_winnings',p.total_winnings,'mtt_winnings',p.mtt_winnings,'fee',p.fee) ORDER BY p.total_winnings DESC,p.user_id),'[]'::jsonb))
    INTO v_result FROM players p LEFT JOIN public.profiles pr ON pr.id=p.user_id;
  RETURN v_result;
END;
$$;
REVOKE ALL ON FUNCTION public.ca_club_data_player_totals_union_basis(uuid, date, date, text, text, text) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.ca_club_data_screen_chicago_basis(p_club_id uuid, p_start date DEFAULT NULL::date, p_end date DEFAULT NULL::date, p_game text DEFAULT 'ALL'::text, p_stakes text DEFAULT 'ALL'::text, p_search text DEFAULT NULL::text, p_limit integer DEFAULT 200) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    SET work_mem TO '64MB'
    AS $$
DECLARE
  v_today date := (now() AT TIME ZONE 'America/Chicago')::date;
  v_end date := LEAST(COALESCE(p_end, v_today), v_today);
  v_start date := COALESCE(p_start, v_end);
  v_game text := UPPER(COALESCE(NULLIF(p_game, ''), 'ALL'));
  v_stakes text := UPPER(COALESCE(NULLIF(p_stakes, ''), 'ALL'));
  v_q text := NULLIF(btrim(COALESCE(p_search, '')), '');
  v_lim int := GREATEST(LEAST(COALESCE(p_limit, 200), 500), 1);
  v_scope text := public.fn_ca_club_data_scope(p_club_id);
  v_attrs boolean;
  v_mtt_win numeric; v_mtt_fee numeric; v_run_win numeric; v_run_fee numeric;
  v_users uuid[];
  v_role text;
  v_club_name text;
  v_union uuid;
  v_facts_from date;
  v_member_fees jsonb;
  v_sum jsonb;
  v_rows jsonb;
  v_days date[];
  v_zero constant uuid := '00000000-0000-0000-0000-000000000000';
  v_games bigint; v_cash_fee numeric; v_tour_fee numeric; v_cash_win numeric; v_tour_win numeric;
  v_felt_ids uuid[]; v_felt_amt numeric[]; v_felt_seated int[]; v_felt_sum numeric;
  v_live_t uuid[]; v_cands uuid[]; v_need int; v_day date;
BEGIN
  IF v_scope IS NULL THEN
    RAISE EXCEPTION 'not authorized for this club' USING ERRCODE = '42501';
  END IF;
  IF v_start < v_end - 92 THEN v_start := v_end - 92; END IF;
  IF v_start > v_end THEN v_start := v_end; END IF;
  IF v_scope = 'downline' THEN
    v_users := public.fn_ca_club_data_downline(p_club_id, auth.uid());
  END IF;
  -- Tournament attributes for every game only when a filter reads them.
  v_attrs := v_game IN ('MTT', 'SNG') OR v_q IS NOT NULL;
  SELECT c.name INTO v_club_name FROM public.clubs c WHERE c.id = p_club_id;
  SELECT cm.role INTO v_role FROM public.club_members cm
   WHERE cm.club_id = p_club_id AND cm.user_id = auth.uid()
   ORDER BY public.fn_club_role_rank(cm.role) DESC LIMIT 1;
  SELECT uc.union_id INTO v_union FROM public.union_clubs uc WHERE uc.club_id = p_club_id LIMIT 1;
  IF EXISTS(SELECT 1 FROM public.unions u WHERE u.id=p_club_id) THEN v_union:=p_club_id; END IF;
  v_facts_from := public.fn_ca_club_data_facts_from();
  v_days := ARRAY(SELECT gs::date FROM generate_series(v_start, v_end, interval '1 day') gs);

  IF v_scope = 'downline' THEN
    SELECT jsonb_build_object('cash_fees', coalesce(sum(f.cash_fees),0),
      'tournament_fees', coalesce(sum(f.tournament_fees),0),
      'total_fees', coalesce(sum(f.total_fees),0), 'day_basis', 'UTC')
      INTO v_member_fees
      FROM public.ca_club_member_fee_totals(p_club_id, v_start, v_end, auth.uid()) f;
  END IF;
  IF v_game = 'ALL' AND v_stakes = 'ALL' AND v_q IS NULL THEN
    -- THE PLAIN SCREEN (20261017221938). Measured on production at 22:20 UTC,
    -- Club JAQK, 14 days: 3.79 s through the one-query form below, because
    -- the totals grouped 450,000 fact rows into 248,000 games to pick 200 of
    -- them, and the per-game player count was planned as a range scan per
    -- game. Here:
    --   * the totals are one aggregate over the window, never grouped by game;
    --   * the page's rows are chosen from the most recent days first - every
    --     fact's last_at falls on its own stat_date, so a game seen on a later
    --     day outranks every game seen only earlier, and the order is exact;
    --   * only those rows are totalled, counted and described, by exact
    --     (club, day, game) lookups.
    SELECT array_agg(x.table_id), array_agg(x.felt), array_agg(x.seated), COALESCE(SUM(x.felt), 0)
      INTO v_felt_ids, v_felt_amt, v_felt_seated, v_felt_sum
      FROM (
        -- Chips still in front of this club's seated players: part of the
        -- result, not a loss. The seat's own club, as the money was.
        SELECT s.table_id, SUM(s.stack) AS felt, count(*)::int AS seated
          FROM public.table_seats s
          JOIN public.tables t ON t.id = s.table_id AND t.tournament_id IS NULL
         WHERE s.left_at IS NULL AND s.user_id IS NOT NULL
           AND COALESCE(s.status, 'active') <> 'left' AND COALESCE(s.stack, 0) > 0
           AND (s.joined_at AT TIME ZONE 'America/Chicago')::date BETWEEN v_start AND v_end
           AND COALESCE(s.club_id, public.fn_ca_cash_reporting_club(t.union_id, t.club_id, s.user_id)) = ANY (public.fn_ca_club_data_clubs(p_club_id))
           AND (v_users IS NULL OR s.user_id = ANY (v_users))
         GROUP BY s.table_id) x;
    v_felt_ids := COALESCE(v_felt_ids, ARRAY[]::uuid[]);

    -- 20261022165130: without a downline filter the totals are the per-game
    -- rows' (ca_club_data_game_ct is ca_club_data_fact_ct summed over players,
    -- written by the same statement): a third of the rows, the same sums and
    -- the same games.
    IF v_users IS NULL AND NOT (
    p_club_id='a41434bb-8d0c-400a-8f0d-e8b3d65afed4'::uuid OR
    EXISTS (SELECT 1 FROM public.ca_horse_club_assignments a WHERE a.club_id=ANY(public.fn_ca_club_data_clubs(p_club_id)))
  ) THEN
    SELECT count(DISTINCT d.game_id),
           COALESCE(SUM(d.fee) FILTER (WHERE d.kind = 'CASH'), 0),
           COALESCE(SUM(d.fee) FILTER (WHERE d.kind <> 'CASH'), 0),
           COALESCE(SUM(d.winnings) FILTER (WHERE d.kind = 'CASH'), 0),
           COALESCE(SUM(d.winnings) FILTER (WHERE d.kind <> 'CASH'), 0)
      INTO v_games, v_cash_fee, v_tour_fee, v_cash_win, v_tour_win
      FROM public.ca_club_data_game_ct d
     WHERE d.club_id = ANY (public.fn_ca_club_data_clubs(p_club_id)) AND d.stat_date BETWEEN v_start AND v_end;
    ELSE
    SELECT count(DISTINCT d.game_id),
           COALESCE(SUM(d.fee) FILTER (WHERE d.kind = 'CASH'), 0),
           COALESCE(SUM(d.fee) FILTER (WHERE d.kind <> 'CASH'), 0),
           COALESCE(SUM(d.winnings) FILTER (WHERE d.kind = 'CASH'), 0),
           COALESCE(SUM(d.winnings) FILTER (WHERE d.kind <> 'CASH'), 0)
      INTO v_games, v_cash_fee, v_tour_fee, v_cash_win, v_tour_win
      FROM (
   SELECT * FROM public.fn_ca_club_data_fact_window(public.fn_ca_club_data_clubs(p_club_id),v_start,v_end)
    WHERE p_club_id IS NOT DISTINCT FROM 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4'::uuid
   UNION ALL
   SELECT * FROM public.ca_stats_club_data_fact_ct
    WHERE p_club_id IS DISTINCT FROM 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4'::uuid
 ) d
     WHERE d.club_id = ANY (public.fn_ca_club_data_clubs(p_club_id)) AND d.stat_date BETWEEN v_start AND v_end
       AND (v_users IS NULL OR d.user_id = ANY (v_users));
    END IF;
    -- 20261022120121: MTT Winnings are FINISHED MTTs only (tournaments.status
    -- COMPLETED or CANCELLED); every other MTT's entries and payouts so far are
    -- Running MTT Entries. Both stay inside tournament_winnings, so
    -- total = cash + tournament still holds.
    -- 20261022165130: without a downline filter, from the MTTs (6,000 in all)
    -- to their per-game rows by key, instead of every tournament row of the
    -- window to tournaments (200,000 probes a fortnight for a large club).
    IF v_users IS NULL AND NOT (
    p_club_id='a41434bb-8d0c-400a-8f0d-e8b3d65afed4'::uuid OR
    EXISTS (SELECT 1 FROM public.ca_horse_club_assignments a WHERE a.club_id=ANY(public.fn_ca_club_data_clubs(p_club_id)))
  ) THEN
    SELECT coalesce(sum(d.winnings) FILTER (WHERE COALESCE(tr.status IN ('COMPLETED','CANCELLED'),false)),0),
           coalesce(sum(d.fee) FILTER (WHERE COALESCE(tr.status IN ('COMPLETED','CANCELLED'),false)),0),
           coalesce(sum(d.winnings) FILTER (WHERE NOT COALESCE(tr.status IN ('COMPLETED','CANCELLED'),false)),0),
           coalesce(sum(d.fee) FILTER (WHERE NOT COALESCE(tr.status IN ('COMPLETED','CANCELLED'),false)),0)
      INTO v_mtt_win,v_mtt_fee,v_run_win,v_run_fee
      FROM public.tournaments tr JOIN public.ca_club_data_game_ct d ON d.game_id=tr.id AND d.kind='TOURNAMENT'
           AND d.club_id=ANY(public.fn_ca_club_data_clubs(p_club_id)) AND d.stat_date BETWEEN v_start AND v_end
     WHERE tr.tournament_type='MTT';
    ELSE
    SELECT coalesce(sum(d.winnings) FILTER (WHERE COALESCE(tr.status IN ('COMPLETED','CANCELLED'),false)),0),
           coalesce(sum(d.fee) FILTER (WHERE COALESCE(tr.status IN ('COMPLETED','CANCELLED'),false)),0),
           coalesce(sum(d.winnings) FILTER (WHERE NOT COALESCE(tr.status IN ('COMPLETED','CANCELLED'),false)),0),
           coalesce(sum(d.fee) FILTER (WHERE NOT COALESCE(tr.status IN ('COMPLETED','CANCELLED'),false)),0)
      INTO v_mtt_win,v_mtt_fee,v_run_win,v_run_fee
      FROM (
   SELECT * FROM public.fn_ca_club_data_fact_window(public.fn_ca_club_data_clubs(p_club_id),v_start,v_end)
    WHERE p_club_id IS NOT DISTINCT FROM 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4'::uuid
   UNION ALL
   SELECT * FROM public.ca_stats_club_data_fact_ct
    WHERE p_club_id IS DISTINCT FROM 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4'::uuid
 ) d JOIN public.tournaments tr ON tr.id=d.game_id AND tr.tournament_type='MTT'
     WHERE d.club_id=ANY(public.fn_ca_club_data_clubs(p_club_id)) AND d.stat_date BETWEEN v_start AND v_end
       AND d.kind='TOURNAMENT' AND (v_users IS NULL OR d.user_id=ANY(v_users));
    END IF;
    -- A seated table with no fact in the window is still a game on the screen.
    v_games := v_games + (SELECT count(*) FROM unnest(v_felt_ids) ft(id)
      WHERE NOT EXISTS (SELECT 1 FROM (
   SELECT * FROM public.fn_ca_club_data_fact_window(public.fn_ca_club_data_clubs(p_club_id),v_start,v_end)
    WHERE p_club_id IS NOT DISTINCT FROM 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4'::uuid
   UNION ALL
   SELECT * FROM public.ca_stats_club_data_fact_ct
    WHERE p_club_id IS DISTINCT FROM 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4'::uuid
 ) f
                         WHERE f.club_id = ANY (public.fn_ca_club_data_clubs(p_club_id)) AND f.stat_date BETWEEN v_start AND v_end AND f.game_id = ft.id
                           AND (v_users IS NULL OR f.user_id = ANY (v_users))));

    -- Running tournaments this club (or this agent's downline) played in.
    v_live_t := ARRAY(
      SELECT tr.id FROM public.tournaments tr
       WHERE tr.status = 'RUNNING'
         AND EXISTS (SELECT 1 FROM (
   SELECT * FROM public.fn_ca_club_data_fact_window(public.fn_ca_club_data_clubs(p_club_id),v_start,v_end)
    WHERE p_club_id IS NOT DISTINCT FROM 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4'::uuid
   UNION ALL
   SELECT * FROM public.ca_stats_club_data_fact_ct
    WHERE p_club_id IS DISTINCT FROM 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4'::uuid
 ) f
                      WHERE f.club_id = ANY (public.fn_ca_club_data_clubs(p_club_id)) AND f.stat_date BETWEEN v_start AND v_end AND f.game_id = tr.id
                        AND (v_users IS NULL OR f.user_id = ANY (v_users))));

    -- The page: every live game, then the most recently active, newest day first.
    v_cands := v_felt_ids || v_live_t;
    v_need := v_lim;
    FOR v_day IN SELECT u.d FROM unnest(v_days) u(d) ORDER BY u.d DESC LOOP
      v_cands := v_cands || ARRAY(
        SELECT f.game_id FROM (
   SELECT * FROM public.fn_ca_club_data_fact_window(public.fn_ca_club_data_clubs(p_club_id),v_start,v_end)
    WHERE p_club_id IS NOT DISTINCT FROM 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4'::uuid
   UNION ALL
   SELECT * FROM public.ca_stats_club_data_fact_ct
    WHERE p_club_id IS DISTINCT FROM 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4'::uuid
 ) f
         WHERE f.club_id = ANY (public.fn_ca_club_data_clubs(p_club_id)) AND f.stat_date = v_day
           AND (v_users IS NULL OR f.user_id = ANY (v_users))
           AND NOT (f.game_id = ANY (v_cands))
         GROUP BY f.game_id ORDER BY max(f.last_at) DESC LIMIT v_need);
      v_need := v_lim - (cardinality(v_cands) - cardinality(v_felt_ids) - cardinality(v_live_t));
      EXIT WHEN v_need <= 0;
    END LOOP;

    WITH c AS (
      SELECT f.kind, f.game_id, SUM(f.fee) AS fee, SUM(f.winnings) AS winnings, max(f.last_at) AS activity_at,
             count(DISTINCT f.user_id) FILTER (WHERE f.user_id <> v_zero) AS players
        FROM (
   SELECT * FROM public.fn_ca_club_data_fact_window(public.fn_ca_club_data_clubs(p_club_id),v_start,v_end)
    WHERE p_club_id IS NOT DISTINCT FROM 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4'::uuid
   UNION ALL
   SELECT * FROM public.ca_stats_club_data_fact_ct
    WHERE p_club_id IS DISTINCT FROM 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4'::uuid
 ) f
       WHERE f.club_id = ANY (public.fn_ca_club_data_clubs(p_club_id)) AND f.stat_date BETWEEN v_start AND v_end AND f.game_id = ANY (v_cands)
         AND (v_users IS NULL OR f.user_id = ANY (v_users))
       GROUP BY f.kind, f.game_id
    ), fe AS (
      SELECT x.table_id, x.felt, x.seated
        FROM unnest(v_felt_ids, COALESCE(v_felt_amt, ARRAY[]::numeric[]), COALESCE(v_felt_seated, ARRAY[]::int[])) AS x(table_id, felt, seated)
    ), rows_ AS (
      SELECT COALESCE(c.kind, 'CASH') AS k, COALESCE(c.game_id, fe.table_id) AS game_id,
             COALESCE(c.fee, 0) AS fee, COALESCE(c.winnings, 0) + COALESCE(fe.felt, 0) AS winnings,
             COALESCE(c.activity_at, now()) AS activity_at,
             (fe.table_id IS NOT NULL OR (c.kind = 'TOURNAMENT' AND c.game_id = ANY (v_live_t))) AS live,
             fe.seated, fe.felt AS on_felt, COALESCE(c.players, 0) AS players
        FROM c FULL JOIN fe ON fe.table_id = c.game_id
    ), top AS (
      SELECT * FROM rows_ ORDER BY live DESC, activity_at DESC NULLS LAST, k, game_id LIMIT v_lim
    ), described AS (
      SELECT CASE WHEN tp.k = 'CASH' THEN 'CASH'
                  WHEN tr.tournament_type = 'SPIN' THEN 'SPIN'
                  WHEN tr.tournament_type = 'SNG' THEN 'SNG' WHEN tr.tournament_type='MTT' THEN 'MTT' ELSE coalesce(tr.tournament_type,'TOURNAMENT') END AS kind,
             tp.game_id::text AS id,
             CASE WHEN tp.k = 'CASH' THEN COALESCE(t.name, 'Unnamed') ELSE COALESCE(tr.name, 'Tournament') END AS name,
             CASE WHEN tp.k = 'CASH' THEN UPPER(COALESCE(t.game_variant, 'nlh'))
                  ELSE UPPER(COALESCE(tr.variant, tr.game_type, 'nlh')) END AS variant,
             CASE WHEN tp.k = 'CASH' THEN
                    CASE WHEN COALESCE(t.game_variant,'') ILIKE '%plo%' OR COALESCE(t.game_variant,'') ILIKE '%omaha%' THEN 'OMAHA'
                         WHEN COALESCE(t.game_variant,'') ILIKE '%mixed%' OR COALESCE(t.game_mode,'') ILIKE '%mixed%' THEN 'MIXED'
                         ELSE 'HOLDEM' END
                  WHEN tr.tournament_type = 'SPIN' THEN 'SPIN' WHEN tr.tournament_type = 'SNG' THEN 'SNG' WHEN tr.tournament_type='MTT' THEN 'MTT' ELSE coalesce(tr.tournament_type,'TOURNAMENT') END AS game_class,
             CASE WHEN tp.k <> 'CASH' THEN 'NA'
                  WHEN COALESCE(t.big_blind,0) < 1 THEN 'MICRO'
                  WHEN COALESCE(t.big_blind,0) < 5 THEN 'SMALL'
                  WHEN COALESCE(t.big_blind,0) < 25 THEN 'MID' ELSE 'HIGH' END AS stakes_tier,
             CASE WHEN tp.k = 'CASH' AND COALESCE(t.big_blind,0) > 0 THEN
               trim(trailing '.' from trim(trailing '0' from COALESCE(t.small_blind,0)::text)) || '/' ||
               trim(trailing '.' from trim(trailing '0' from t.big_blind::text)) END AS blinds,
             CASE WHEN tp.k = 'CASH' THEN t.created_at ELSE tr.start_time END AS started_at,
             CASE WHEN tp.k = 'CASH' THEN t.status ELSE tr.status END AS status,
             CASE WHEN tp.k = 'CASH' AND (v_users IS NULL OR t.created_by = ANY (v_users)) THEN COALESCE(pr.username, '') ELSE '' END AS creator_name,
             round(tp.fee, 2) AS fee, round(tp.winnings, 2) AS winnings,
             GREATEST(tp.players, COALESCE(tp.seated, 0))::int AS players,
             tp.activity_at, tp.live, tp.seated, round(tp.on_felt, 2) AS on_felt, tp.k
        FROM top tp
        LEFT JOIN public.tables t ON tp.k = 'CASH' AND t.id = tp.game_id
        LEFT JOIN public.profiles pr ON pr.id = t.created_by
        LEFT JOIN public.tournaments tr ON tp.k = 'TOURNAMENT' AND tr.id = tp.game_id
    )
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
             'kind', kind, 'id', id, 'name', name, 'variant', variant,
             'game_class', game_class, 'stakes_tier', stakes_tier, 'blinds', blinds,
             'started_at', started_at, 'activity_at', activity_at, 'status', status,
             'creator_name', NULLIF(creator_name, ''), 'fee', COALESCE(fee, 0),
             'winnings', COALESCE(winnings, 0), 'players', COALESCE(players, 0),
             'live', live, 'seated', seated, 'on_felt', on_felt)
             ORDER BY live DESC, activity_at DESC NULLS LAST, k, id), '[]'::jsonb)
      INTO v_rows FROM described;

    v_sum := jsonb_build_object(
      'games', v_games,
      'total_winnings', round(v_cash_win + v_tour_win + v_felt_sum, 2),
      'mtt_winnings', round(v_mtt_win, 2), 'tournament_winnings', round(v_tour_win,2),
      'running_mtt_entries', round(v_run_win, 2), 'running_mtt_fee', round(v_run_fee, 2),
      'cash_winnings', round(v_cash_win + v_felt_sum, 2),
      'fee', round(v_cash_fee + v_tour_fee, 2),
      'cash_fee', round(v_cash_fee, 2),
      'mtt_fee', round(v_mtt_fee, 2), 'tournament_fee', round(v_tour_fee,2),
      'on_felt', round(v_felt_sum, 2),
      'live_games', cardinality(v_felt_ids) + cardinality(v_live_t));

    RETURN jsonb_build_object(
      'range', jsonb_build_object('start', v_start, 'end', v_end, 'days', (v_end - v_start) + 1),
      'filters', jsonb_build_object('game', v_game, 'stakes', v_stakes, 'search', v_q),
      'scope', v_scope, 'reporting_scope', CASE WHEN v_union=p_club_id THEN 'union' ELSE 'club' END, 'reporting_club_count', cardinality(public.fn_ca_club_data_clubs(p_club_id)), 'accounting_basis', 'chicago_net_money_flow', 'day_basis', 'America/Chicago', 'viewer_role', v_role, 'club_name', v_club_name, 'facts_from', v_facts_from,
      'member_fees', v_member_fees, 'summary', v_sum, 'rows', v_rows, 'row_count', (v_sum->>'games')::int,
      'union_id', v_union, 'generated_at', now());
  END IF;

  -- A FILTERED SCREEN (a game class, stakes, or a search): every game's
  -- attributes are read, as before; the players are counted for the page's
  -- rows by exact (club, day, game) lookups.

  WITH g AS MATERIALIZED (
    SELECT d.kind, d.game_id, SUM(d.fee) AS fee, SUM(d.winnings) AS winnings, max(d.last_at) AS activity_at
      FROM (
   SELECT * FROM public.fn_ca_club_data_fact_window(public.fn_ca_club_data_clubs(p_club_id),v_start,v_end)
    WHERE p_club_id IS NOT DISTINCT FROM 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4'::uuid
   UNION ALL
   SELECT * FROM public.ca_stats_club_data_fact_ct
    WHERE p_club_id IS DISTINCT FROM 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4'::uuid
 ) d
     WHERE d.club_id = ANY (public.fn_ca_club_data_clubs(p_club_id)) AND d.stat_date BETWEEN v_start AND v_end
       AND (v_users IS NULL OR d.user_id = ANY (v_users))
       AND (v_game = 'ALL'
            OR (v_game IN ('HOLDEM', 'OMAHA', 'MIXED') AND d.kind = 'CASH')
            OR (v_game IN ('MTT', 'SNG') AND d.kind = 'TOURNAMENT'))
       AND (v_stakes = 'ALL' OR d.kind = 'CASH')
     GROUP BY d.kind, d.game_id
  ), felt AS MATERIALIZED (
    -- Chips still in front of this club's seated players: part of the result,
    -- not a loss. The seat's own club, as the money was.
    SELECT s.table_id, SUM(s.stack) AS felt, count(*)::int AS seated
      FROM public.table_seats s
      JOIN public.tables t ON t.id = s.table_id AND t.tournament_id IS NULL
     WHERE s.left_at IS NULL AND s.user_id IS NOT NULL
       AND COALESCE(s.status, 'active') <> 'left' AND COALESCE(s.stack, 0) > 0
       AND (s.joined_at AT TIME ZONE 'America/Chicago')::date BETWEEN v_start AND v_end
       AND COALESCE(s.club_id, public.fn_ca_cash_reporting_club(t.union_id, t.club_id, s.user_id)) = ANY (public.fn_ca_club_data_clubs(p_club_id))
       AND (v_users IS NULL OR s.user_id = ANY (v_users))
       AND v_game IN ('ALL', 'HOLDEM', 'OMAHA', 'MIXED')
     GROUP BY s.table_id
  ), running AS MATERIALIZED (
    SELECT tr.id FROM public.tournaments tr WHERE tr.status = 'RUNNING'
  ), cash AS (
    -- Cash games are few; every one is described.
    SELECT t.id AS game_id, COALESCE(t.name, 'Unnamed') AS name,
           CASE WHEN COALESCE(t.game_variant,'') ILIKE '%plo%' OR COALESCE(t.game_variant,'') ILIKE '%omaha%' THEN 'OMAHA'
                WHEN COALESCE(t.game_variant,'') ILIKE '%mixed%' OR COALESCE(t.game_mode,'') ILIKE '%mixed%' THEN 'MIXED'
                ELSE 'HOLDEM' END AS game_class,
           CASE WHEN COALESCE(t.big_blind,0) < 1 THEN 'MICRO'
                WHEN COALESCE(t.big_blind,0) < 5 THEN 'SMALL'
                WHEN COALESCE(t.big_blind,0) < 25 THEN 'MID' ELSE 'HIGH' END AS stakes_tier,
           CASE WHEN v_users IS NULL OR t.created_by = ANY (v_users) THEN pr.username ELSE NULL END AS creator_name,
           COALESCE(gg.fee, 0) AS fee,
           COALESCE(gg.winnings, 0) + COALESCE(fe.felt, 0) AS winnings,
           COALESCE(gg.activity_at, now()) AS activity_at,
           (fe.felt IS NOT NULL) AS live, fe.seated, fe.felt AS on_felt
      FROM (SELECT * FROM g WHERE g.kind = 'CASH') gg
      FULL JOIN felt fe ON fe.table_id = gg.game_id
      JOIN public.tables t ON t.id = COALESCE(gg.game_id, fe.table_id)
      LEFT JOIN public.profiles pr ON pr.id = t.created_by
  ), tour AS (
    SELECT g.game_id, g.fee, g.winnings, g.activity_at,
           (g.game_id IN (SELECT r.id FROM running r)) AS live
      FROM g WHERE g.kind = 'TOURNAMENT'
  ), tour_described AS (
    -- Read only when a filter needs it: v_attrs is a one-time filter, so the
    -- tournaments join is never executed for the plain screen.
    SELECT tu.*, COALESCE(tr.name, 'Tournament') AS name,
           CASE WHEN tr.tournament_type = 'SPIN' THEN 'SPIN' WHEN tr.tournament_type = 'SNG' THEN 'SNG' WHEN tr.tournament_type='MTT' THEN 'MTT' ELSE coalesce(tr.tournament_type,'TOURNAMENT') END AS game_class
      FROM tour tu JOIN public.tournaments tr ON tr.id = tu.game_id
     WHERE v_attrs
  ), filtered AS (
    SELECT 'CASH'::text AS k, c.game_id, c.fee, c.winnings, c.activity_at, c.live, c.seated, c.on_felt
      FROM cash c
     WHERE (v_game = 'ALL' OR c.game_class = v_game)
       AND (v_stakes = 'ALL' OR c.stakes_tier = v_stakes)
       AND (v_q IS NULL OR c.name ILIKE '%' || v_q || '%' OR c.game_id::text ILIKE '%' || v_q || '%'
            OR c.creator_name ILIKE '%' || v_q || '%')
    UNION ALL
    SELECT 'TOURNAMENT', tu.game_id, tu.fee, tu.winnings, tu.activity_at, tu.live, NULL::int, NULL::numeric
      FROM tour tu WHERE NOT v_attrs
    UNION ALL
    SELECT 'TOURNAMENT', td.game_id, td.fee, td.winnings, td.activity_at, td.live, NULL::int, NULL::numeric
      FROM tour_described td
     WHERE v_attrs
       AND (v_game = 'ALL' OR td.game_class = v_game)
       AND (v_q IS NULL OR td.name ILIKE '%' || v_q || '%' OR td.game_id::text ILIKE '%' || v_q || '%')
  ), summary AS (
    SELECT jsonb_build_object(
      'games', count(*),
      'total_winnings', round(COALESCE(SUM(winnings), 0), 2),
      'mtt_winnings', round(COALESCE(SUM(winnings) FILTER (WHERE k = 'TOURNAMENT' AND EXISTS(SELECT 1 FROM public.tournaments mt WHERE mt.id=filtered.game_id AND mt.tournament_type='MTT' AND COALESCE(mt.status IN ('COMPLETED','CANCELLED'),false))), 0), 2),
      'running_mtt_entries', round(COALESCE(SUM(winnings) FILTER (WHERE k = 'TOURNAMENT' AND EXISTS(SELECT 1 FROM public.tournaments mt WHERE mt.id=filtered.game_id AND mt.tournament_type='MTT' AND NOT COALESCE(mt.status IN ('COMPLETED','CANCELLED'),false))), 0), 2),
      'running_mtt_fee', round(COALESCE(SUM(fee) FILTER (WHERE k = 'TOURNAMENT' AND EXISTS(SELECT 1 FROM public.tournaments mt WHERE mt.id=filtered.game_id AND mt.tournament_type='MTT' AND NOT COALESCE(mt.status IN ('COMPLETED','CANCELLED'),false))), 0), 2),
      'cash_winnings', round(COALESCE(SUM(winnings) FILTER (WHERE k = 'CASH'), 0), 2),
      'fee', round(COALESCE(SUM(fee), 0), 2),
      'cash_fee', round(COALESCE(SUM(fee) FILTER (WHERE k = 'CASH'), 0), 2),
      'mtt_fee', round(COALESCE(SUM(fee) FILTER (WHERE k = 'TOURNAMENT' AND EXISTS(SELECT 1 FROM public.tournaments mt WHERE mt.id=filtered.game_id AND mt.tournament_type='MTT' AND COALESCE(mt.status IN ('COMPLETED','CANCELLED'),false))),0),2), 'tournament_fee',round(COALESCE(SUM(fee) FILTER(WHERE k <> 'CASH'),0),2), 'tournament_winnings',round(COALESCE(SUM(winnings) FILTER(WHERE k <> 'CASH'),0),2),
      'on_felt', round(COALESCE(SUM(on_felt), 0), 2),
      'live_games', count(*) FILTER (WHERE live)) AS s
      FROM filtered
  ), top AS MATERIALIZED (
    SELECT * FROM filtered ORDER BY live DESC, activity_at DESC NULLS LAST, k, game_id LIMIT v_lim
  ), pl AS (
    SELECT f.game_id, count(DISTINCT f.user_id) AS n
      FROM (
   SELECT * FROM public.fn_ca_club_data_fact_window(public.fn_ca_club_data_clubs(p_club_id),v_start,v_end)
    WHERE p_club_id IS NOT DISTINCT FROM 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4'::uuid
   UNION ALL
   SELECT * FROM public.ca_stats_club_data_fact_ct
    WHERE p_club_id IS DISTINCT FROM 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4'::uuid
 ) f
     WHERE f.club_id = ANY (public.fn_ca_club_data_clubs(p_club_id)) AND f.stat_date BETWEEN v_start AND v_end
       AND f.user_id <> '00000000-0000-0000-0000-000000000000'::uuid
       AND (v_users IS NULL OR f.user_id = ANY (v_users))
       AND f.game_id IN (SELECT tp.game_id FROM top tp)
     GROUP BY f.game_id
  ), described AS (
    SELECT CASE WHEN tp.k = 'CASH' THEN 'CASH'
                WHEN tr.tournament_type = 'SPIN' THEN 'SPIN'
                WHEN tr.tournament_type = 'SNG' THEN 'SNG' WHEN tr.tournament_type='MTT' THEN 'MTT' ELSE coalesce(tr.tournament_type,'TOURNAMENT') END AS kind,
           tp.game_id::text AS id,
           CASE WHEN tp.k = 'CASH' THEN COALESCE(t.name, 'Unnamed') ELSE COALESCE(tr.name, 'Tournament') END AS name,
           CASE WHEN tp.k = 'CASH' THEN UPPER(COALESCE(t.game_variant, 'nlh'))
                ELSE UPPER(COALESCE(tr.variant, tr.game_type, 'nlh')) END AS variant,
           CASE WHEN tp.k = 'CASH' THEN
                  CASE WHEN COALESCE(t.game_variant,'') ILIKE '%plo%' OR COALESCE(t.game_variant,'') ILIKE '%omaha%' THEN 'OMAHA'
                       WHEN COALESCE(t.game_variant,'') ILIKE '%mixed%' OR COALESCE(t.game_mode,'') ILIKE '%mixed%' THEN 'MIXED'
                       ELSE 'HOLDEM' END
                WHEN tr.tournament_type = 'SPIN' THEN 'SPIN' WHEN tr.tournament_type = 'SNG' THEN 'SNG' WHEN tr.tournament_type='MTT' THEN 'MTT' ELSE coalesce(tr.tournament_type,'TOURNAMENT') END AS game_class,
           CASE WHEN tp.k <> 'CASH' THEN 'NA'
                WHEN COALESCE(t.big_blind,0) < 1 THEN 'MICRO'
                WHEN COALESCE(t.big_blind,0) < 5 THEN 'SMALL'
                WHEN COALESCE(t.big_blind,0) < 25 THEN 'MID' ELSE 'HIGH' END AS stakes_tier,
           CASE WHEN tp.k = 'CASH' AND COALESCE(t.big_blind,0) > 0 THEN
             trim(trailing '.' from trim(trailing '0' from COALESCE(t.small_blind,0)::text)) || '/' ||
             trim(trailing '.' from trim(trailing '0' from t.big_blind::text)) END AS blinds,
           CASE WHEN tp.k = 'CASH' THEN t.created_at ELSE tr.start_time END AS started_at,
           CASE WHEN tp.k = 'CASH' THEN t.status ELSE tr.status END AS status,
           CASE WHEN tp.k = 'CASH' AND (v_users IS NULL OR t.created_by = ANY (v_users)) THEN COALESCE(pr.username, '') ELSE '' END AS creator_name,
           round(tp.fee, 2) AS fee, round(tp.winnings, 2) AS winnings,
           GREATEST(COALESCE(pl.n, 0), COALESCE(tp.seated, 0))::int AS players,
           tp.activity_at, tp.live, tp.seated, round(tp.on_felt, 2) AS on_felt, tp.k
      FROM top tp
      LEFT JOIN public.tables t ON tp.k = 'CASH' AND t.id = tp.game_id
      LEFT JOIN public.profiles pr ON pr.id = t.created_by
      LEFT JOIN public.tournaments tr ON tp.k = 'TOURNAMENT' AND tr.id = tp.game_id
      LEFT JOIN pl ON pl.game_id = tp.game_id
  )
  SELECT (SELECT s FROM summary),
         COALESCE((SELECT jsonb_agg(jsonb_build_object(
           'kind', kind, 'id', id, 'name', name, 'variant', variant,
           'game_class', game_class, 'stakes_tier', stakes_tier, 'blinds', blinds,
           'started_at', started_at, 'activity_at', activity_at, 'status', status,
           'creator_name', NULLIF(creator_name, ''), 'fee', COALESCE(fee, 0),
           'winnings', COALESCE(winnings, 0), 'players', COALESCE(players, 0),
           'live', live, 'seated', seated, 'on_felt', on_felt)
           ORDER BY live DESC, activity_at DESC NULLS LAST, k, id) FROM described), '[]'::jsonb)
    INTO v_sum, v_rows;

  RETURN jsonb_build_object(
    'range', jsonb_build_object('start', v_start, 'end', v_end, 'days', (v_end - v_start) + 1),
    'filters', jsonb_build_object('game', v_game, 'stakes', v_stakes, 'search', v_q),
    'scope', v_scope, 'reporting_scope', CASE WHEN v_union=p_club_id THEN 'union' ELSE 'club' END, 'reporting_club_count', cardinality(public.fn_ca_club_data_clubs(p_club_id)), 'accounting_basis', 'chicago_net_money_flow', 'day_basis', 'America/Chicago',
    'viewer_role', v_role,
    'club_name', v_club_name,
    'facts_from', v_facts_from,
    'member_fees', v_member_fees, 'summary', v_sum,
    'rows', v_rows,
    'row_count', (v_sum->>'games')::int,
    'union_id', v_union,
    'generated_at', now());
END;
$$;
REVOKE ALL ON FUNCTION public.ca_club_data_screen_chicago_basis(uuid, date, date, text, text, text, integer) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.ca_club_data_screen_pacific_basis_core(p_club_id uuid, p_start date DEFAULT NULL::date, p_end date DEFAULT NULL::date, p_game text DEFAULT 'ALL'::text, p_stakes text DEFAULT 'ALL'::text, p_search text DEFAULT NULL::text, p_limit integer DEFAULT 200) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    SET work_mem TO '64MB'
    AS $$
DECLARE
  v_today date := public.fn_ca_club_data_pacific_day(now());
  v_end date := LEAST(COALESCE(p_end, v_today), v_today);
  v_start date := COALESCE(p_start, v_end);
  v_game text := UPPER(COALESCE(NULLIF(p_game, ''), 'ALL'));
  v_stakes text := UPPER(COALESCE(NULLIF(p_stakes, ''), 'ALL'));
  v_q text := NULLIF(btrim(COALESCE(p_search, '')), '');
  v_lim int := GREATEST(LEAST(COALESCE(p_limit, 200), 500), 1);
  v_scope text := public.fn_ca_club_data_scope(p_club_id);
  v_attrs boolean;
  v_mtt_win numeric; v_mtt_fee numeric; v_run_win numeric; v_run_fee numeric;
  v_users uuid[];
  v_role text;
  v_club_name text;
  v_union uuid;
  v_facts_from date;
  v_member_fees jsonb;
  v_sum jsonb;
  v_rows jsonb;
  v_days date[];
  v_zero constant uuid := '00000000-0000-0000-0000-000000000000';
  v_games bigint; v_cash_fee numeric; v_tour_fee numeric; v_cash_win numeric; v_tour_win numeric;
  v_felt_ids uuid[]; v_felt_amt numeric[]; v_felt_seated int[]; v_felt_sum numeric;
  v_live_t uuid[]; v_cands uuid[]; v_need int; v_day date;
BEGIN
  IF v_scope IS NULL THEN
    RAISE EXCEPTION 'not authorized for this club' USING ERRCODE = '42501';
  END IF;
  IF v_start < v_end - 92 THEN v_start := v_end - 92; END IF;
  IF v_start > v_end THEN v_start := v_end; END IF;
  IF v_scope = 'downline' THEN
    v_users := public.fn_ca_club_data_downline(p_club_id, auth.uid());
  END IF;
  -- Tournament attributes for every game only when a filter reads them.
  v_attrs := v_game IN ('MTT', 'SNG') OR v_q IS NOT NULL;
  SELECT c.name INTO v_club_name FROM public.clubs c WHERE c.id = p_club_id;
  SELECT cm.role INTO v_role FROM public.club_members cm
   WHERE cm.club_id = p_club_id AND cm.user_id = auth.uid()
   ORDER BY public.fn_club_role_rank(cm.role) DESC LIMIT 1;
  SELECT uc.union_id INTO v_union FROM public.union_clubs uc WHERE uc.club_id = p_club_id LIMIT 1;
  IF EXISTS(SELECT 1 FROM public.unions u WHERE u.id=p_club_id) THEN v_union:=p_club_id; END IF;
  v_facts_from := public.fn_ca_club_data_facts_from();
  v_days := ARRAY(SELECT gs::date FROM generate_series(v_start, v_end, interval '1 day') gs);

  IF v_scope = 'downline' THEN
    SELECT jsonb_build_object('cash_fees', coalesce(sum(f.cash_fees),0),
      'tournament_fees', coalesce(sum(f.tournament_fees),0),
      'total_fees', coalesce(sum(f.total_fees),0), 'day_basis', 'America/Los_Angeles 00:00', 'definition', 'pacific_earned_fees', 'source', 'original_earning_receipts')
      INTO v_member_fees
      FROM public.fn_ca_club_pacific_member_fee_totals(p_club_id, v_start, v_end, auth.uid()) f;
  END IF;
  IF v_game = 'ALL' AND v_stakes = 'ALL' AND v_q IS NULL THEN
    -- THE PLAIN SCREEN (20261017221938). Measured on production at 22:20 UTC,
    -- Club JAQK, 14 days: 3.79 s through the one-query form below, because
    -- the totals grouped 450,000 fact rows into 248,000 games to pick 200 of
    -- them, and the per-game player count was planned as a range scan per
    -- game. Here:
    --   * the totals are one aggregate over the window, never grouped by game;
    --   * the page's rows are chosen from the most recent days first - every
    --     fact's last_at falls on its own stat_date, so a game seen on a later
    --     day outranks every game seen only earlier, and the order is exact;
    --   * only those rows are totalled, counted and described, by exact
    --     (club, day, game) lookups.
    SELECT array_agg(x.table_id), array_agg(x.felt), array_agg(x.seated), COALESCE(SUM(x.felt), 0)
      INTO v_felt_ids, v_felt_amt, v_felt_seated, v_felt_sum
      FROM (
        -- Chips still in front of this club's seated players: part of the
        -- result, not a loss. The seat's own club, as the money was.
        SELECT s.table_id, SUM(s.stack) AS felt, count(*)::int AS seated
          FROM public.table_seats s
          JOIN public.tables t ON t.id = s.table_id AND t.tournament_id IS NULL
         WHERE s.left_at IS NULL AND s.user_id IS NOT NULL
           AND COALESCE(s.status, 'active') <> 'left' AND COALESCE(s.stack, 0) > 0
           AND (s.joined_at AT TIME ZONE 'America/Los_Angeles')::date BETWEEN v_start AND v_end
           AND COALESCE(s.club_id, public.fn_ca_cash_reporting_club(t.union_id, t.club_id, s.user_id)) = ANY (public.fn_ca_club_data_clubs(p_club_id))
           AND (v_users IS NULL OR s.user_id = ANY (v_users))
         GROUP BY s.table_id) x;
    v_felt_ids := COALESCE(v_felt_ids, ARRAY[]::uuid[]);

    -- 20261022165130: without a downline filter the totals are the per-game
    -- rows' (ca_club_data_game_ct is ca_club_data_fact_ct summed over players,
    -- written by the same statement): a third of the rows, the same sums and
    -- the same games.
    IF v_users IS NULL AND NOT (
    p_club_id='a41434bb-8d0c-400a-8f0d-e8b3d65afed4'::uuid OR
    EXISTS (SELECT 1 FROM public.ca_horse_club_assignments a WHERE a.club_id=ANY(public.fn_ca_club_data_clubs(p_club_id)))
  ) THEN
    SELECT count(DISTINCT d.game_id),
           COALESCE(SUM(d.fee) FILTER (WHERE d.kind = 'CASH'), 0),
           COALESCE(SUM(d.fee) FILTER (WHERE d.kind <> 'CASH'), 0),
           COALESCE(SUM(d.winnings) FILTER (WHERE d.kind = 'CASH'), 0),
           COALESCE(SUM(d.winnings) FILTER (WHERE d.kind <> 'CASH'), 0)
      INTO v_games, v_cash_fee, v_tour_fee, v_cash_win, v_tour_win
      FROM public.ca_club_data_pacific_game_ct d
     WHERE d.club_id = ANY (public.fn_ca_club_data_clubs(p_club_id)) AND d.stat_date BETWEEN v_start AND v_end;
    ELSE
    SELECT count(DISTINCT d.game_id),
           COALESCE(SUM(d.fee) FILTER (WHERE d.kind = 'CASH'), 0),
           COALESCE(SUM(d.fee) FILTER (WHERE d.kind <> 'CASH'), 0),
           COALESCE(SUM(d.winnings) FILTER (WHERE d.kind = 'CASH'), 0),
           COALESCE(SUM(d.winnings) FILTER (WHERE d.kind <> 'CASH'), 0)
      INTO v_games, v_cash_fee, v_tour_fee, v_cash_win, v_tour_win
      FROM (
   SELECT * FROM public.fn_ca_club_data_pacific_fact_window(public.fn_ca_club_data_clubs(p_club_id),v_start,v_end)
    WHERE p_club_id IS NOT DISTINCT FROM 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4'::uuid
   UNION ALL
   SELECT * FROM public.ca_club_data_pacific_fact_ct
    WHERE p_club_id IS DISTINCT FROM 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4'::uuid
 ) d
     WHERE d.club_id = ANY (public.fn_ca_club_data_clubs(p_club_id)) AND d.stat_date BETWEEN v_start AND v_end
       AND (v_users IS NULL OR d.user_id = ANY (v_users));
    END IF;
    -- 20261022120121: MTT Winnings are FINISHED MTTs only (tournaments.status
    -- COMPLETED or CANCELLED); every other MTT's entries and payouts so far are
    -- Running MTT Entries. Both stay inside tournament_winnings, so
    -- total = cash + tournament still holds.
    -- 20261022165130: without a downline filter, from the MTTs (6,000 in all)
    -- to their per-game rows by key, instead of every tournament row of the
    -- window to tournaments (200,000 probes a fortnight for a large club).
    IF v_users IS NULL AND NOT (
    p_club_id='a41434bb-8d0c-400a-8f0d-e8b3d65afed4'::uuid OR
    EXISTS (SELECT 1 FROM public.ca_horse_club_assignments a WHERE a.club_id=ANY(public.fn_ca_club_data_clubs(p_club_id)))
  ) THEN
    SELECT coalesce(sum(d.winnings) FILTER (WHERE COALESCE(tr.status IN ('COMPLETED','CANCELLED'),false)),0),
           coalesce(sum(d.fee) FILTER (WHERE COALESCE(tr.status IN ('COMPLETED','CANCELLED'),false)),0),
           coalesce(sum(d.winnings) FILTER (WHERE NOT COALESCE(tr.status IN ('COMPLETED','CANCELLED'),false)),0),
           coalesce(sum(d.fee) FILTER (WHERE NOT COALESCE(tr.status IN ('COMPLETED','CANCELLED'),false)),0)
      INTO v_mtt_win,v_mtt_fee,v_run_win,v_run_fee
      FROM public.tournaments tr JOIN public.ca_club_data_pacific_game_ct d ON d.game_id=tr.id AND d.kind='TOURNAMENT'
           AND d.club_id=ANY(public.fn_ca_club_data_clubs(p_club_id)) AND d.stat_date BETWEEN v_start AND v_end
     WHERE tr.tournament_type='MTT';
    ELSE
    SELECT coalesce(sum(d.winnings) FILTER (WHERE COALESCE(tr.status IN ('COMPLETED','CANCELLED'),false)),0),
           coalesce(sum(d.fee) FILTER (WHERE COALESCE(tr.status IN ('COMPLETED','CANCELLED'),false)),0),
           coalesce(sum(d.winnings) FILTER (WHERE NOT COALESCE(tr.status IN ('COMPLETED','CANCELLED'),false)),0),
           coalesce(sum(d.fee) FILTER (WHERE NOT COALESCE(tr.status IN ('COMPLETED','CANCELLED'),false)),0)
      INTO v_mtt_win,v_mtt_fee,v_run_win,v_run_fee
      FROM (
   SELECT * FROM public.fn_ca_club_data_pacific_fact_window(public.fn_ca_club_data_clubs(p_club_id),v_start,v_end)
    WHERE p_club_id IS NOT DISTINCT FROM 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4'::uuid
   UNION ALL
   SELECT * FROM public.ca_club_data_pacific_fact_ct
    WHERE p_club_id IS DISTINCT FROM 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4'::uuid
 ) d JOIN public.tournaments tr ON tr.id=d.game_id AND tr.tournament_type='MTT'
     WHERE d.club_id=ANY(public.fn_ca_club_data_clubs(p_club_id)) AND d.stat_date BETWEEN v_start AND v_end
       AND d.kind='TOURNAMENT' AND (v_users IS NULL OR d.user_id=ANY(v_users));
    END IF;
    -- A seated table with no fact in the window is still a game on the screen.
    v_games := v_games + (SELECT count(*) FROM unnest(v_felt_ids) ft(id)
      WHERE NOT EXISTS (SELECT 1 FROM (
   SELECT * FROM public.fn_ca_club_data_pacific_fact_window(public.fn_ca_club_data_clubs(p_club_id),v_start,v_end)
    WHERE p_club_id IS NOT DISTINCT FROM 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4'::uuid
   UNION ALL
   SELECT * FROM public.ca_club_data_pacific_fact_ct
    WHERE p_club_id IS DISTINCT FROM 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4'::uuid
 ) f
                         WHERE f.club_id = ANY (public.fn_ca_club_data_clubs(p_club_id)) AND f.stat_date BETWEEN v_start AND v_end AND f.game_id = ft.id
                           AND (v_users IS NULL OR f.user_id = ANY (v_users))));

    -- Running tournaments this club (or this agent's downline) played in.
    v_live_t := ARRAY(
      SELECT tr.id FROM public.tournaments tr
       WHERE tr.status = 'RUNNING'
         AND EXISTS (SELECT 1 FROM (
   SELECT * FROM public.fn_ca_club_data_pacific_fact_window(public.fn_ca_club_data_clubs(p_club_id),v_start,v_end)
    WHERE p_club_id IS NOT DISTINCT FROM 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4'::uuid
   UNION ALL
   SELECT * FROM public.ca_club_data_pacific_fact_ct
    WHERE p_club_id IS DISTINCT FROM 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4'::uuid
 ) f
                      WHERE f.club_id = ANY (public.fn_ca_club_data_clubs(p_club_id)) AND f.stat_date BETWEEN v_start AND v_end AND f.game_id = tr.id
                        AND (v_users IS NULL OR f.user_id = ANY (v_users))));

    -- The page: every live game, then the most recently active, newest day first.
    v_cands := v_felt_ids || v_live_t;
    v_need := v_lim;
    FOR v_day IN SELECT u.d FROM unnest(v_days) u(d) ORDER BY u.d DESC LOOP
      v_cands := v_cands || ARRAY(
        SELECT f.game_id FROM (
   SELECT * FROM public.fn_ca_club_data_pacific_fact_window(public.fn_ca_club_data_clubs(p_club_id),v_start,v_end)
    WHERE p_club_id IS NOT DISTINCT FROM 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4'::uuid
   UNION ALL
   SELECT * FROM public.ca_club_data_pacific_fact_ct
    WHERE p_club_id IS DISTINCT FROM 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4'::uuid
 ) f
         WHERE f.club_id = ANY (public.fn_ca_club_data_clubs(p_club_id)) AND f.stat_date = v_day
           AND (v_users IS NULL OR f.user_id = ANY (v_users))
           AND NOT (f.game_id = ANY (v_cands))
         GROUP BY f.game_id ORDER BY max(f.last_at) DESC LIMIT v_need);
      v_need := v_lim - (cardinality(v_cands) - cardinality(v_felt_ids) - cardinality(v_live_t));
      EXIT WHEN v_need <= 0;
    END LOOP;

    WITH c AS (
      SELECT f.kind, f.game_id, SUM(f.fee) AS fee, SUM(f.winnings) AS winnings, max(f.last_at) AS activity_at,
             count(DISTINCT f.user_id) FILTER (WHERE f.user_id <> v_zero) AS players
        FROM (
   SELECT * FROM public.fn_ca_club_data_pacific_fact_window(public.fn_ca_club_data_clubs(p_club_id),v_start,v_end)
    WHERE p_club_id IS NOT DISTINCT FROM 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4'::uuid
   UNION ALL
   SELECT * FROM public.ca_club_data_pacific_fact_ct
    WHERE p_club_id IS DISTINCT FROM 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4'::uuid
 ) f
       WHERE f.club_id = ANY (public.fn_ca_club_data_clubs(p_club_id)) AND f.stat_date BETWEEN v_start AND v_end AND f.game_id = ANY (v_cands)
         AND (v_users IS NULL OR f.user_id = ANY (v_users))
       GROUP BY f.kind, f.game_id
    ), fe AS (
      SELECT x.table_id, x.felt, x.seated
        FROM unnest(v_felt_ids, COALESCE(v_felt_amt, ARRAY[]::numeric[]), COALESCE(v_felt_seated, ARRAY[]::int[])) AS x(table_id, felt, seated)
    ), rows_ AS (
      SELECT COALESCE(c.kind, 'CASH') AS k, COALESCE(c.game_id, fe.table_id) AS game_id,
             COALESCE(c.fee, 0) AS fee, COALESCE(c.winnings, 0) + COALESCE(fe.felt, 0) AS winnings,
             COALESCE(c.activity_at, now()) AS activity_at,
             (fe.table_id IS NOT NULL OR (c.kind = 'TOURNAMENT' AND c.game_id = ANY (v_live_t))) AS live,
             fe.seated, fe.felt AS on_felt, COALESCE(c.players, 0) AS players
        FROM c FULL JOIN fe ON fe.table_id = c.game_id
    ), top AS (
      SELECT * FROM rows_ ORDER BY live DESC, activity_at DESC NULLS LAST, k, game_id LIMIT v_lim
    ), described AS (
      SELECT CASE WHEN tp.k = 'CASH' THEN 'CASH'
                  WHEN tr.tournament_type = 'SPIN' THEN 'SPIN'
                  WHEN tr.tournament_type = 'SNG' THEN 'SNG' WHEN tr.tournament_type='MTT' THEN 'MTT' ELSE coalesce(tr.tournament_type,'TOURNAMENT') END AS kind,
             tp.game_id::text AS id,
             CASE WHEN tp.k = 'CASH' THEN COALESCE(t.name, 'Unnamed') ELSE COALESCE(tr.name, 'Tournament') END AS name,
             CASE WHEN tp.k = 'CASH' THEN UPPER(COALESCE(t.game_variant, 'nlh'))
                  ELSE UPPER(COALESCE(tr.variant, tr.game_type, 'nlh')) END AS variant,
             CASE WHEN tp.k = 'CASH' THEN
                    CASE WHEN COALESCE(t.game_variant,'') ILIKE '%plo%' OR COALESCE(t.game_variant,'') ILIKE '%omaha%' THEN 'OMAHA'
                         WHEN COALESCE(t.game_variant,'') ILIKE '%mixed%' OR COALESCE(t.game_mode,'') ILIKE '%mixed%' THEN 'MIXED'
                         ELSE 'HOLDEM' END
                  WHEN tr.tournament_type = 'SPIN' THEN 'SPIN' WHEN tr.tournament_type = 'SNG' THEN 'SNG' WHEN tr.tournament_type='MTT' THEN 'MTT' ELSE coalesce(tr.tournament_type,'TOURNAMENT') END AS game_class,
             CASE WHEN tp.k <> 'CASH' THEN 'NA'
                  WHEN COALESCE(t.big_blind,0) < 1 THEN 'MICRO'
                  WHEN COALESCE(t.big_blind,0) < 5 THEN 'SMALL'
                  WHEN COALESCE(t.big_blind,0) < 25 THEN 'MID' ELSE 'HIGH' END AS stakes_tier,
             CASE WHEN tp.k = 'CASH' AND COALESCE(t.big_blind,0) > 0 THEN
               trim(trailing '.' from trim(trailing '0' from COALESCE(t.small_blind,0)::text)) || '/' ||
               trim(trailing '.' from trim(trailing '0' from t.big_blind::text)) END AS blinds,
             CASE WHEN tp.k = 'CASH' THEN t.created_at ELSE tr.start_time END AS started_at,
             CASE WHEN tp.k = 'CASH' THEN t.status ELSE tr.status END AS status,
             CASE WHEN tp.k = 'CASH' AND (v_users IS NULL OR t.created_by = ANY (v_users)) THEN COALESCE(pr.username, '') ELSE '' END AS creator_name,
             round(tp.fee, 2) AS fee, round(tp.winnings, 2) AS winnings,
             GREATEST(tp.players, COALESCE(tp.seated, 0))::int AS players,
             tp.activity_at, tp.live, tp.seated, round(tp.on_felt, 2) AS on_felt, tp.k
        FROM top tp
        LEFT JOIN public.tables t ON tp.k = 'CASH' AND t.id = tp.game_id
        LEFT JOIN public.profiles pr ON pr.id = t.created_by
        LEFT JOIN public.tournaments tr ON tp.k = 'TOURNAMENT' AND tr.id = tp.game_id
    )
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
             'kind', kind, 'id', id, 'name', name, 'variant', variant,
             'game_class', game_class, 'stakes_tier', stakes_tier, 'blinds', blinds,
             'started_at', started_at, 'activity_at', activity_at, 'status', status,
             'creator_name', NULLIF(creator_name, ''), 'fee', COALESCE(fee, 0),
             'winnings', COALESCE(winnings, 0), 'players', COALESCE(players, 0),
             'live', live, 'seated', seated, 'on_felt', on_felt)
             ORDER BY live DESC, activity_at DESC NULLS LAST, k, id), '[]'::jsonb)
      INTO v_rows FROM described;

    v_sum := jsonb_build_object(
      'games', v_games,
      'total_winnings', round(v_cash_win + v_tour_win + v_felt_sum, 2),
      'mtt_winnings', round(v_mtt_win, 2), 'tournament_winnings', round(v_tour_win,2),
      'running_mtt_entries', round(v_run_win, 2), 'running_mtt_fee', round(v_run_fee, 2),
      'cash_winnings', round(v_cash_win + v_felt_sum, 2),
      'fee', round(v_cash_fee + v_tour_fee, 2),
      'cash_fee', round(v_cash_fee, 2),
      'mtt_fee', round(v_mtt_fee, 2), 'tournament_fee', round(v_tour_fee,2),
      'on_felt', round(v_felt_sum, 2),
      'live_games', cardinality(v_felt_ids) + cardinality(v_live_t));

    RETURN jsonb_build_object(
      'range', jsonb_build_object('start', v_start, 'end', v_end, 'days', (v_end - v_start) + 1),
      'filters', jsonb_build_object('game', v_game, 'stakes', v_stakes, 'search', v_q),
      'scope', v_scope, 'reporting_scope', CASE WHEN v_union=p_club_id THEN 'union' ELSE 'club' END, 'reporting_club_count', cardinality(public.fn_ca_club_data_clubs(p_club_id)), 'accounting_basis', 'pacific_net_money_flow', 'day_basis', 'America/Los_Angeles 00:00', 'viewer_role', v_role, 'club_name', v_club_name, 'facts_from', v_facts_from,
      'member_fees', v_member_fees, 'summary', v_sum, 'rows', v_rows, 'row_count', (v_sum->>'games')::int,
      'union_id', v_union, 'generated_at', now());
  END IF;

  -- A FILTERED SCREEN (a game class, stakes, or a search): every game's
  -- attributes are read, as before; the players are counted for the page's
  -- rows by exact (club, day, game) lookups.

  WITH g AS MATERIALIZED (
    SELECT d.kind, d.game_id, SUM(d.fee) AS fee, SUM(d.winnings) AS winnings, max(d.last_at) AS activity_at
      FROM (
   SELECT * FROM public.fn_ca_club_data_pacific_fact_window(public.fn_ca_club_data_clubs(p_club_id),v_start,v_end)
    WHERE p_club_id IS NOT DISTINCT FROM 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4'::uuid
   UNION ALL
   SELECT * FROM public.ca_club_data_pacific_fact_ct
    WHERE p_club_id IS DISTINCT FROM 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4'::uuid
 ) d
     WHERE d.club_id = ANY (public.fn_ca_club_data_clubs(p_club_id)) AND d.stat_date BETWEEN v_start AND v_end
       AND (v_users IS NULL OR d.user_id = ANY (v_users))
       AND (v_game = 'ALL'
            OR (v_game IN ('HOLDEM', 'OMAHA', 'MIXED') AND d.kind = 'CASH')
            OR (v_game IN ('MTT', 'SNG') AND d.kind = 'TOURNAMENT'))
       AND (v_stakes = 'ALL' OR d.kind = 'CASH')
     GROUP BY d.kind, d.game_id
  ), felt AS MATERIALIZED (
    -- Chips still in front of this club's seated players: part of the result,
    -- not a loss. The seat's own club, as the money was.
    SELECT s.table_id, SUM(s.stack) AS felt, count(*)::int AS seated
      FROM public.table_seats s
      JOIN public.tables t ON t.id = s.table_id AND t.tournament_id IS NULL
     WHERE s.left_at IS NULL AND s.user_id IS NOT NULL
       AND COALESCE(s.status, 'active') <> 'left' AND COALESCE(s.stack, 0) > 0
       AND (s.joined_at AT TIME ZONE 'America/Los_Angeles')::date BETWEEN v_start AND v_end
       AND COALESCE(s.club_id, public.fn_ca_cash_reporting_club(t.union_id, t.club_id, s.user_id)) = ANY (public.fn_ca_club_data_clubs(p_club_id))
       AND (v_users IS NULL OR s.user_id = ANY (v_users))
       AND v_game IN ('ALL', 'HOLDEM', 'OMAHA', 'MIXED')
     GROUP BY s.table_id
  ), running AS MATERIALIZED (
    SELECT tr.id FROM public.tournaments tr WHERE tr.status = 'RUNNING'
  ), cash AS (
    -- Cash games are few; every one is described.
    SELECT t.id AS game_id, COALESCE(t.name, 'Unnamed') AS name,
           CASE WHEN COALESCE(t.game_variant,'') ILIKE '%plo%' OR COALESCE(t.game_variant,'') ILIKE '%omaha%' THEN 'OMAHA'
                WHEN COALESCE(t.game_variant,'') ILIKE '%mixed%' OR COALESCE(t.game_mode,'') ILIKE '%mixed%' THEN 'MIXED'
                ELSE 'HOLDEM' END AS game_class,
           CASE WHEN COALESCE(t.big_blind,0) < 1 THEN 'MICRO'
                WHEN COALESCE(t.big_blind,0) < 5 THEN 'SMALL'
                WHEN COALESCE(t.big_blind,0) < 25 THEN 'MID' ELSE 'HIGH' END AS stakes_tier,
           CASE WHEN v_users IS NULL OR t.created_by = ANY (v_users) THEN pr.username ELSE NULL END AS creator_name,
           COALESCE(gg.fee, 0) AS fee,
           COALESCE(gg.winnings, 0) + COALESCE(fe.felt, 0) AS winnings,
           COALESCE(gg.activity_at, now()) AS activity_at,
           (fe.felt IS NOT NULL) AS live, fe.seated, fe.felt AS on_felt
      FROM (SELECT * FROM g WHERE g.kind = 'CASH') gg
      FULL JOIN felt fe ON fe.table_id = gg.game_id
      JOIN public.tables t ON t.id = COALESCE(gg.game_id, fe.table_id)
      LEFT JOIN public.profiles pr ON pr.id = t.created_by
  ), tour AS (
    SELECT g.game_id, g.fee, g.winnings, g.activity_at,
           (g.game_id IN (SELECT r.id FROM running r)) AS live
      FROM g WHERE g.kind = 'TOURNAMENT'
  ), tour_described AS (
    -- Read only when a filter needs it: v_attrs is a one-time filter, so the
    -- tournaments join is never executed for the plain screen.
    SELECT tu.*, COALESCE(tr.name, 'Tournament') AS name,
           CASE WHEN tr.tournament_type = 'SPIN' THEN 'SPIN' WHEN tr.tournament_type = 'SNG' THEN 'SNG' WHEN tr.tournament_type='MTT' THEN 'MTT' ELSE coalesce(tr.tournament_type,'TOURNAMENT') END AS game_class
      FROM tour tu JOIN public.tournaments tr ON tr.id = tu.game_id
     WHERE v_attrs
  ), filtered AS (
    SELECT 'CASH'::text AS k, c.game_id, c.fee, c.winnings, c.activity_at, c.live, c.seated, c.on_felt
      FROM cash c
     WHERE (v_game = 'ALL' OR c.game_class = v_game)
       AND (v_stakes = 'ALL' OR c.stakes_tier = v_stakes)
       AND (v_q IS NULL OR c.name ILIKE '%' || v_q || '%' OR c.game_id::text ILIKE '%' || v_q || '%'
            OR c.creator_name ILIKE '%' || v_q || '%')
    UNION ALL
    SELECT 'TOURNAMENT', tu.game_id, tu.fee, tu.winnings, tu.activity_at, tu.live, NULL::int, NULL::numeric
      FROM tour tu WHERE NOT v_attrs
    UNION ALL
    SELECT 'TOURNAMENT', td.game_id, td.fee, td.winnings, td.activity_at, td.live, NULL::int, NULL::numeric
      FROM tour_described td
     WHERE v_attrs
       AND (v_game = 'ALL' OR td.game_class = v_game)
       AND (v_q IS NULL OR td.name ILIKE '%' || v_q || '%' OR td.game_id::text ILIKE '%' || v_q || '%')
  ), summary AS (
    SELECT jsonb_build_object(
      'games', count(*),
      'total_winnings', round(COALESCE(SUM(winnings), 0), 2),
      'mtt_winnings', round(COALESCE(SUM(winnings) FILTER (WHERE k = 'TOURNAMENT' AND EXISTS(SELECT 1 FROM public.tournaments mt WHERE mt.id=filtered.game_id AND mt.tournament_type='MTT' AND COALESCE(mt.status IN ('COMPLETED','CANCELLED'),false))), 0), 2),
      'running_mtt_entries', round(COALESCE(SUM(winnings) FILTER (WHERE k = 'TOURNAMENT' AND EXISTS(SELECT 1 FROM public.tournaments mt WHERE mt.id=filtered.game_id AND mt.tournament_type='MTT' AND NOT COALESCE(mt.status IN ('COMPLETED','CANCELLED'),false))), 0), 2),
      'running_mtt_fee', round(COALESCE(SUM(fee) FILTER (WHERE k = 'TOURNAMENT' AND EXISTS(SELECT 1 FROM public.tournaments mt WHERE mt.id=filtered.game_id AND mt.tournament_type='MTT' AND NOT COALESCE(mt.status IN ('COMPLETED','CANCELLED'),false))), 0), 2),
      'cash_winnings', round(COALESCE(SUM(winnings) FILTER (WHERE k = 'CASH'), 0), 2),
      'fee', round(COALESCE(SUM(fee), 0), 2),
      'cash_fee', round(COALESCE(SUM(fee) FILTER (WHERE k = 'CASH'), 0), 2),
      'mtt_fee', round(COALESCE(SUM(fee) FILTER (WHERE k = 'TOURNAMENT' AND EXISTS(SELECT 1 FROM public.tournaments mt WHERE mt.id=filtered.game_id AND mt.tournament_type='MTT' AND COALESCE(mt.status IN ('COMPLETED','CANCELLED'),false))),0),2), 'tournament_fee',round(COALESCE(SUM(fee) FILTER(WHERE k <> 'CASH'),0),2), 'tournament_winnings',round(COALESCE(SUM(winnings) FILTER(WHERE k <> 'CASH'),0),2),
      'on_felt', round(COALESCE(SUM(on_felt), 0), 2),
      'live_games', count(*) FILTER (WHERE live)) AS s
      FROM filtered
  ), top AS MATERIALIZED (
    SELECT * FROM filtered ORDER BY live DESC, activity_at DESC NULLS LAST, k, game_id LIMIT v_lim
  ), pl AS (
    SELECT f.game_id, count(DISTINCT f.user_id) AS n
      FROM (
   SELECT * FROM public.fn_ca_club_data_pacific_fact_window(public.fn_ca_club_data_clubs(p_club_id),v_start,v_end)
    WHERE p_club_id IS NOT DISTINCT FROM 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4'::uuid
   UNION ALL
   SELECT * FROM public.ca_club_data_pacific_fact_ct
    WHERE p_club_id IS DISTINCT FROM 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4'::uuid
 ) f
     WHERE f.club_id = ANY (public.fn_ca_club_data_clubs(p_club_id)) AND f.stat_date BETWEEN v_start AND v_end
       AND f.user_id <> '00000000-0000-0000-0000-000000000000'::uuid
       AND (v_users IS NULL OR f.user_id = ANY (v_users))
       AND f.game_id IN (SELECT tp.game_id FROM top tp)
     GROUP BY f.game_id
  ), described AS (
    SELECT CASE WHEN tp.k = 'CASH' THEN 'CASH'
                WHEN tr.tournament_type = 'SPIN' THEN 'SPIN'
                WHEN tr.tournament_type = 'SNG' THEN 'SNG' WHEN tr.tournament_type='MTT' THEN 'MTT' ELSE coalesce(tr.tournament_type,'TOURNAMENT') END AS kind,
           tp.game_id::text AS id,
           CASE WHEN tp.k = 'CASH' THEN COALESCE(t.name, 'Unnamed') ELSE COALESCE(tr.name, 'Tournament') END AS name,
           CASE WHEN tp.k = 'CASH' THEN UPPER(COALESCE(t.game_variant, 'nlh'))
                ELSE UPPER(COALESCE(tr.variant, tr.game_type, 'nlh')) END AS variant,
           CASE WHEN tp.k = 'CASH' THEN
                  CASE WHEN COALESCE(t.game_variant,'') ILIKE '%plo%' OR COALESCE(t.game_variant,'') ILIKE '%omaha%' THEN 'OMAHA'
                       WHEN COALESCE(t.game_variant,'') ILIKE '%mixed%' OR COALESCE(t.game_mode,'') ILIKE '%mixed%' THEN 'MIXED'
                       ELSE 'HOLDEM' END
                WHEN tr.tournament_type = 'SPIN' THEN 'SPIN' WHEN tr.tournament_type = 'SNG' THEN 'SNG' WHEN tr.tournament_type='MTT' THEN 'MTT' ELSE coalesce(tr.tournament_type,'TOURNAMENT') END AS game_class,
           CASE WHEN tp.k <> 'CASH' THEN 'NA'
                WHEN COALESCE(t.big_blind,0) < 1 THEN 'MICRO'
                WHEN COALESCE(t.big_blind,0) < 5 THEN 'SMALL'
                WHEN COALESCE(t.big_blind,0) < 25 THEN 'MID' ELSE 'HIGH' END AS stakes_tier,
           CASE WHEN tp.k = 'CASH' AND COALESCE(t.big_blind,0) > 0 THEN
             trim(trailing '.' from trim(trailing '0' from COALESCE(t.small_blind,0)::text)) || '/' ||
             trim(trailing '.' from trim(trailing '0' from t.big_blind::text)) END AS blinds,
           CASE WHEN tp.k = 'CASH' THEN t.created_at ELSE tr.start_time END AS started_at,
           CASE WHEN tp.k = 'CASH' THEN t.status ELSE tr.status END AS status,
           CASE WHEN tp.k = 'CASH' AND (v_users IS NULL OR t.created_by = ANY (v_users)) THEN COALESCE(pr.username, '') ELSE '' END AS creator_name,
           round(tp.fee, 2) AS fee, round(tp.winnings, 2) AS winnings,
           GREATEST(COALESCE(pl.n, 0), COALESCE(tp.seated, 0))::int AS players,
           tp.activity_at, tp.live, tp.seated, round(tp.on_felt, 2) AS on_felt, tp.k
      FROM top tp
      LEFT JOIN public.tables t ON tp.k = 'CASH' AND t.id = tp.game_id
      LEFT JOIN public.profiles pr ON pr.id = t.created_by
      LEFT JOIN public.tournaments tr ON tp.k = 'TOURNAMENT' AND tr.id = tp.game_id
      LEFT JOIN pl ON pl.game_id = tp.game_id
  )
  SELECT (SELECT s FROM summary),
         COALESCE((SELECT jsonb_agg(jsonb_build_object(
           'kind', kind, 'id', id, 'name', name, 'variant', variant,
           'game_class', game_class, 'stakes_tier', stakes_tier, 'blinds', blinds,
           'started_at', started_at, 'activity_at', activity_at, 'status', status,
           'creator_name', NULLIF(creator_name, ''), 'fee', COALESCE(fee, 0),
           'winnings', COALESCE(winnings, 0), 'players', COALESCE(players, 0),
           'live', live, 'seated', seated, 'on_felt', on_felt)
           ORDER BY live DESC, activity_at DESC NULLS LAST, k, id) FROM described), '[]'::jsonb)
    INTO v_sum, v_rows;

  RETURN jsonb_build_object(
    'range', jsonb_build_object('start', v_start, 'end', v_end, 'days', (v_end - v_start) + 1),
    'filters', jsonb_build_object('game', v_game, 'stakes', v_stakes, 'search', v_q),
    'scope', v_scope, 'reporting_scope', CASE WHEN v_union=p_club_id THEN 'union' ELSE 'club' END, 'reporting_club_count', cardinality(public.fn_ca_club_data_clubs(p_club_id)), 'accounting_basis', 'pacific_net_money_flow', 'day_basis', 'America/Los_Angeles 00:00',
    'viewer_role', v_role,
    'club_name', v_club_name,
    'facts_from', v_facts_from,
    'member_fees', v_member_fees, 'summary', v_sum,
    'rows', v_rows,
    'row_count', (v_sum->>'games')::int,
    'union_id', v_union,
    'generated_at', now());
END;
$$;
REVOKE ALL ON FUNCTION public.ca_club_data_screen_pacific_basis_core(uuid, date, date, text, text, text, integer) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.ca_club_data_screen_union_basis(p_club_id uuid, p_start date DEFAULT NULL::date, p_end date DEFAULT NULL::date, p_game text DEFAULT 'ALL'::text, p_stakes text DEFAULT 'ALL'::text, p_search text DEFAULT NULL::text, p_limit integer DEFAULT 200) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    SET work_mem TO '64MB'
    SET plan_cache_mode TO 'force_custom_plan'
    AS $$
DECLARE
  v_today date := public.fn_ca_accounting_day(now());
  v_end date := LEAST(COALESCE(p_end, v_today), v_today);
  v_start date := COALESCE(p_start, v_end);
  v_game text := UPPER(COALESCE(NULLIF(p_game, ''), 'ALL'));
  v_stakes text := UPPER(COALESCE(NULLIF(p_stakes, ''), 'ALL'));
  v_q text := NULLIF(btrim(COALESCE(p_search, '')), '');
  v_lim int := GREATEST(LEAST(COALESCE(p_limit, 200), 500), 1);
  v_scope text := public.fn_ca_club_data_scope(p_club_id);
  v_attrs boolean;
  v_mtt_win numeric; v_mtt_fee numeric; v_run_win numeric; v_run_fee numeric;
  v_users uuid[];
  v_role text;
  v_club_name text;
  v_union uuid;
  v_facts_from date;
  v_member_fees jsonb;
  v_sum jsonb;
  v_rows jsonb;
  v_days date[];
  v_clubs uuid[];
  v_zero constant uuid := '00000000-0000-0000-0000-000000000000';
  v_games bigint; v_cash_fee numeric; v_tour_fee numeric; v_cash_win numeric; v_tour_win numeric;
  v_felt_ids uuid[]; v_felt_amt numeric[]; v_felt_seated int[]; v_felt_sum numeric;
  v_live_t uuid[]; v_cands uuid[]; v_need int; v_day date;
  v_is_union boolean;
  v_club_rows jsonb; v_recon_ids uuid[];
BEGIN
  IF v_scope IS NULL THEN
    RAISE EXCEPTION 'not authorized for this club' USING ERRCODE = '42501';
  END IF;
  IF v_start < v_end - 92 THEN v_start := v_end - 92; END IF;
  IF v_start > v_end THEN v_start := v_end; END IF;
  IF v_scope = 'downline' THEN
    v_users := public.fn_ca_club_data_downline(p_club_id, auth.uid());
  END IF;
  -- Tournament attributes for every game only when a filter reads them.
  v_attrs := v_game IN ('MTT', 'SNG') OR v_q IS NOT NULL;
  SELECT c.name INTO v_club_name FROM public.clubs c WHERE c.id = p_club_id;
  SELECT cm.role INTO v_role FROM public.club_members cm
   WHERE cm.club_id = p_club_id AND cm.user_id = auth.uid()
   ORDER BY public.fn_club_role_rank(cm.role) DESC LIMIT 1;
  SELECT uc.union_id INTO v_union FROM public.union_clubs uc WHERE uc.club_id = p_club_id LIMIT 1;
  IF EXISTS(SELECT 1 FROM public.unions u WHERE u.id=p_club_id) THEN v_union:=p_club_id; END IF;
  -- 20261115205153: the union's own answer (reporting_scope 'union') also
  -- carries its figures club by club; no other answer gains a key.
  v_is_union := COALESCE(v_union = p_club_id, false);
  v_facts_from := public.fn_ca_club_acct_facts_from();
  v_days := ARRAY(SELECT gs::date FROM generate_series(v_start, v_end, interval '1 day') gs);
  -- 20261115164547: the reporting clubs once, as a value the planner sees.
  -- Every read below is of the accounting records (ca_club_acct_fact_ct) by
  -- these clubs and this window; KINGS CLUB and the horse clubs read the same
  -- rows the same way (the KINGS CLUB window-function arm was that very query).
  v_clubs := public.fn_ca_club_data_clubs(p_club_id);

  IF v_scope = 'downline' THEN
    SELECT jsonb_build_object('cash_fees', coalesce(sum(f.cash_fees),0),
      'tournament_fees', coalesce(sum(f.tournament_fees),0),
      'total_fees', coalesce(sum(f.total_fees),0), 'day_basis', 'America/Los_Angeles 00:00', 'definition', 'downline_accounting_fees', 'source', 'ca_club_acct_fact')
      INTO v_member_fees
      FROM public.fn_ca_club_acct_member_fee_totals(p_club_id, v_start, v_end, auth.uid()) f;
  END IF;
  IF v_game = 'ALL' AND v_stakes = 'ALL' AND v_q IS NULL THEN
    -- THE PLAIN SCREEN (20261017221938; 20261115164547). The union's 93-day
    -- window is 2.3 million accounting rows. Measured on production
    -- 2026-11-15 (read-only): the screen read them six times over - the
    -- totals (a 2.3M-row external sort for count(DISTINCT game_id), 7 s),
    -- the MTT split (a second pass, joined to tournaments), and the page's
    -- rows, the seated tables and the running tournaments each by a scan of
    -- the window - 61 s in all for the union, 15 s for KINGS CLUB over 30
    -- days. Here the window is read twice, both passes hash-based and
    -- sort-free:
    --   * pass 1: every total and the MTT split in one aggregate over the
    --     rows (the MTTs joined by key, 8,205 in all);
    --   * pass 2: the number of distinct games (a hash over the game ids);
    --   * the page's rows are chosen from the most recent days first - every
    --     fact's last_at falls on its own stat_date, so a game seen on a later
    --     day outranks every game seen only earlier, and the order is exact;
    --   * only those rows are totalled, counted and described, and a seated
    --     table or a running tournament is looked up, by exact
    --     (club, day, game) keys of ca_club_acct_fact's primary key.
    SELECT array_agg(x.table_id), array_agg(x.felt), array_agg(x.seated), COALESCE(SUM(x.felt), 0)
      INTO v_felt_ids, v_felt_amt, v_felt_seated, v_felt_sum
      FROM (
        -- Chips still in front of this club's seated players: part of the
        -- result, not a loss. The seat's own club, as the money was.
        SELECT s.table_id, SUM(s.stack) AS felt, count(*)::int AS seated
          FROM public.table_seats s
          JOIN public.tables t ON t.id = s.table_id AND t.tournament_id IS NULL
         WHERE s.left_at IS NULL AND s.user_id IS NOT NULL
           AND COALESCE(s.status, 'active') <> 'left' AND COALESCE(s.stack, 0) > 0
           AND public.fn_ca_accounting_day(s.joined_at) BETWEEN v_start AND v_end
           AND COALESCE(s.club_id, public.fn_ca_cash_reporting_club(t.union_id, t.club_id, s.user_id)) = ANY (v_clubs)
           AND (v_users IS NULL OR s.user_id = ANY (v_users))
         GROUP BY s.table_id) x;
    v_felt_ids := COALESCE(v_felt_ids, ARRAY[]::uuid[]);

    -- Pass 1: the totals by kind, and (20261022120121) MTT Winnings as
    -- FINISHED MTTs only (tournaments.status COMPLETED or CANCELLED); every
    -- other MTT's entries and payouts so far are Running MTT Entries. Both
    -- stay inside tournament_winnings, so total = cash + tournament still
    -- holds. A row joins its MTT by key (tournaments.id is the primary key,
    -- so no row is counted twice); a row of no MTT is in neither split.
    -- 20261115205153: the same single pass, grouped by the row's club (at
    -- most one group per reporting club), so the union's answer can give each
    -- member club's and the union account's Fee and Total Winnings; the page
    -- totals are the sums of those groups, the same rows added once each.
    WITH p AS (
      SELECT d.club_id,
             COALESCE(SUM(d.fee) FILTER (WHERE d.kind = 'CASH'), 0) AS cash_fee,
             COALESCE(SUM(d.fee) FILTER (WHERE d.kind <> 'CASH'), 0) AS tour_fee,
             COALESCE(SUM(d.winnings) FILTER (WHERE d.kind = 'CASH'), 0) AS cash_win,
             COALESCE(SUM(d.winnings) FILTER (WHERE d.kind <> 'CASH'), 0) AS tour_win,
             COALESCE(SUM(d.winnings) FILTER (WHERE mt.finished), 0) AS mtt_win,
             COALESCE(SUM(d.fee) FILTER (WHERE mt.finished), 0) AS mtt_fee,
             COALESCE(SUM(d.winnings) FILTER (WHERE NOT mt.finished), 0) AS run_win,
             COALESCE(SUM(d.fee) FILTER (WHERE NOT mt.finished), 0) AS run_fee
        FROM public.ca_club_acct_fact_ct d
        LEFT JOIN (SELECT tr.id, COALESCE(tr.status IN ('COMPLETED','CANCELLED'), false) AS finished
                     FROM public.tournaments tr WHERE tr.tournament_type = 'MTT') mt
          ON d.kind = 'TOURNAMENT' AND mt.id = d.game_id
       WHERE d.club_id = ANY (v_clubs) AND d.stat_date BETWEEN v_start AND v_end
         AND (v_users IS NULL OR d.user_id = ANY (v_users))
       GROUP BY d.club_id
    )
    SELECT COALESCE(SUM(p.cash_fee), 0), COALESCE(SUM(p.tour_fee), 0),
           COALESCE(SUM(p.cash_win), 0), COALESCE(SUM(p.tour_win), 0),
           COALESCE(SUM(p.mtt_win), 0), COALESCE(SUM(p.mtt_fee), 0),
           COALESCE(SUM(p.run_win), 0), COALESCE(SUM(p.run_fee), 0),
           CASE WHEN v_is_union THEN (
             SELECT jsonb_agg(jsonb_build_object(
                      'club_id', u.id, 'name', COALESCE(cl.name, 'Club'), 'slug', cl.slug,
                      'union_account', u.id = p_club_id,
                      'fee', round(COALESCE(pc.cash_fee + pc.tour_fee, 0), 2),
                      'total_winnings', round(COALESCE(pc.cash_win + pc.tour_win, 0), 2))
                    ORDER BY (u.id = p_club_id), upper(COALESCE(cl.name, '')), u.id)
               FROM unnest(v_clubs) u(id)
               LEFT JOIN p pc ON pc.club_id = u.id
               LEFT JOIN public.clubs cl ON cl.id = u.id) END
      INTO v_cash_fee, v_tour_fee, v_cash_win, v_tour_win, v_mtt_win, v_mtt_fee, v_run_win, v_run_fee, v_club_rows
      FROM p;

    -- Pass 2: the games of the window, each once, however many clubs, days
    -- and players saw it (a hash over the game ids; never a sort).
    SELECT count(*) INTO v_games
      FROM (SELECT d.game_id FROM public.ca_club_acct_fact_ct d
             WHERE d.club_id = ANY (v_clubs) AND d.stat_date BETWEEN v_start AND v_end
               AND (v_users IS NULL OR d.user_id = ANY (v_users))
             GROUP BY d.game_id) g;

    -- A seated table with no fact in the window is still a game on the screen.
    v_games := v_games + (SELECT count(*) FROM unnest(v_felt_ids) ft(id)
      WHERE NOT EXISTS (SELECT 1 FROM public.ca_club_acct_fact_ct f
                         WHERE f.club_id = ANY (v_clubs) AND f.stat_date = ANY (v_days) AND f.game_id = ft.id
                           AND (v_users IS NULL OR f.user_id = ANY (v_users))));

    -- Running tournaments this club (or this agent's downline) played in.
    v_live_t := ARRAY(
      SELECT tr.id FROM public.tournaments tr
       WHERE tr.status = 'RUNNING'
         AND EXISTS (SELECT 1 FROM public.ca_club_acct_fact_ct f
                      WHERE f.club_id = ANY (v_clubs) AND f.stat_date = ANY (v_days) AND f.game_id = tr.id
                        AND (v_users IS NULL OR f.user_id = ANY (v_users))));

    -- The page: every live game, then the most recently active, newest day first.
    v_cands := v_felt_ids || v_live_t;
    v_need := v_lim;
    FOR v_day IN SELECT u.d FROM unnest(v_days) u(d) ORDER BY u.d DESC LOOP
      v_cands := v_cands || ARRAY(
        SELECT f.game_id FROM public.ca_club_acct_fact_ct f
         WHERE f.club_id = ANY (v_clubs) AND f.stat_date = v_day
           AND (v_users IS NULL OR f.user_id = ANY (v_users))
           AND NOT (f.game_id = ANY (v_cands))
         GROUP BY f.game_id ORDER BY max(f.last_at) DESC LIMIT v_need);
      v_need := v_lim - (cardinality(v_cands) - cardinality(v_felt_ids) - cardinality(v_live_t));
      EXIT WHEN v_need <= 0;
    END LOOP;

    WITH c AS (
      SELECT f.kind, f.game_id, SUM(f.fee) AS fee, SUM(f.winnings) AS winnings, max(f.last_at) AS activity_at,
             count(DISTINCT f.user_id) FILTER (WHERE f.user_id <> v_zero) AS players
        FROM public.ca_club_acct_fact_ct f
       WHERE f.club_id = ANY (v_clubs) AND f.stat_date = ANY (v_days) AND f.game_id = ANY (v_cands)
         AND (v_users IS NULL OR f.user_id = ANY (v_users))
       GROUP BY f.kind, f.game_id
    ), fe AS (
      SELECT x.table_id, x.felt, x.seated
        FROM unnest(v_felt_ids, COALESCE(v_felt_amt, ARRAY[]::numeric[]), COALESCE(v_felt_seated, ARRAY[]::int[])) AS x(table_id, felt, seated)
    ), rows_ AS (
      SELECT COALESCE(c.kind, 'CASH') AS k, COALESCE(c.game_id, fe.table_id) AS game_id,
             COALESCE(c.fee, 0) AS fee, COALESCE(c.winnings, 0) AS winnings,
             COALESCE(c.activity_at, now()) AS activity_at,
             (fe.table_id IS NOT NULL OR (c.kind = 'TOURNAMENT' AND c.game_id = ANY (v_live_t))) AS live,
             fe.seated, fe.felt AS on_felt, COALESCE(c.players, 0) AS players
        FROM c FULL JOIN fe ON fe.table_id = c.game_id
    ), top AS (
      SELECT * FROM rows_ ORDER BY live DESC, activity_at DESC NULLS LAST, k, game_id LIMIT v_lim
    ), described AS (
      SELECT CASE WHEN tp.k = 'CASH' THEN 'CASH'
                  WHEN tr.tournament_type = 'SPIN' THEN 'SPIN'
                  WHEN tr.tournament_type = 'SNG' THEN 'SNG' WHEN tr.tournament_type='MTT' THEN 'MTT' ELSE coalesce(tr.tournament_type,'TOURNAMENT') END AS kind,
             tp.game_id::text AS id,
             CASE WHEN tp.k = 'CASH' THEN COALESCE(t.name, 'Unnamed') ELSE COALESCE(tr.name, 'Tournament') END AS name,
             CASE WHEN tp.k = 'CASH' THEN UPPER(COALESCE(t.game_variant, 'nlh'))
                  ELSE UPPER(COALESCE(tr.variant, tr.game_type, 'nlh')) END AS variant,
             CASE WHEN tp.k = 'CASH' THEN
                    CASE WHEN COALESCE(t.game_variant,'') ILIKE '%plo%' OR COALESCE(t.game_variant,'') ILIKE '%omaha%' THEN 'OMAHA'
                         WHEN COALESCE(t.game_variant,'') ILIKE '%mixed%' OR COALESCE(t.game_mode,'') ILIKE '%mixed%' THEN 'MIXED'
                         ELSE 'HOLDEM' END
                  WHEN tr.tournament_type = 'SPIN' THEN 'SPIN' WHEN tr.tournament_type = 'SNG' THEN 'SNG' WHEN tr.tournament_type='MTT' THEN 'MTT' ELSE coalesce(tr.tournament_type,'TOURNAMENT') END AS game_class,
             CASE WHEN tp.k <> 'CASH' THEN 'NA'
                  WHEN COALESCE(t.big_blind,0) < 1 THEN 'MICRO'
                  WHEN COALESCE(t.big_blind,0) < 5 THEN 'SMALL'
                  WHEN COALESCE(t.big_blind,0) < 25 THEN 'MID' ELSE 'HIGH' END AS stakes_tier,
             CASE WHEN tp.k = 'CASH' AND COALESCE(t.big_blind,0) > 0 THEN
               trim(trailing '.' from trim(trailing '0' from COALESCE(t.small_blind,0)::text)) || '/' ||
               trim(trailing '.' from trim(trailing '0' from t.big_blind::text)) END AS blinds,
             CASE WHEN tp.k = 'CASH' THEN t.created_at ELSE tr.start_time END AS started_at,
             CASE WHEN tp.k = 'CASH' THEN t.status ELSE tr.status END AS status,
             CASE WHEN tp.k = 'CASH' AND (v_users IS NULL OR t.created_by = ANY (v_users)) THEN COALESCE(pr.username, '') ELSE '' END AS creator_name,
             round(tp.fee, 2) AS fee, round(tp.winnings, 2) AS winnings,
             GREATEST(tp.players, COALESCE(tp.seated, 0))::int AS players,
             tp.activity_at, tp.live, tp.seated, round(tp.on_felt, 2) AS on_felt, tp.k
        FROM top tp
        LEFT JOIN public.tables t ON tp.k = 'CASH' AND t.id = tp.game_id
        LEFT JOIN public.profiles pr ON pr.id = t.created_by
        LEFT JOIN public.tournaments tr ON tp.k = 'TOURNAMENT' AND tr.id = tp.game_id
    )
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
             'kind', kind, 'id', id, 'name', name, 'variant', variant,
             'game_class', game_class, 'stakes_tier', stakes_tier, 'blinds', blinds,
             'started_at', started_at, 'activity_at', activity_at, 'status', status,
             'creator_name', NULLIF(creator_name, ''), 'fee', COALESCE(fee, 0),
             'winnings', COALESCE(winnings, 0), 'players', COALESCE(players, 0),
             'live', live, 'seated', seated, 'on_felt', on_felt)
             ORDER BY live DESC, activity_at DESC NULLS LAST, k, id), '[]'::jsonb)
      INTO v_rows FROM described;

    v_sum := jsonb_build_object(
      'games', v_games,
      'total_winnings', round(v_cash_win + v_tour_win, 2),
      'mtt_winnings', round(v_mtt_win, 2), 'tournament_winnings', round(v_tour_win,2),
      'running_mtt_entries', round(v_run_win, 2), 'running_mtt_fee', round(v_run_fee, 2),
      'cash_winnings', round(v_cash_win, 2),
      'fee', round(v_cash_fee + v_tour_fee, 2),
      'cash_fee', round(v_cash_fee, 2),
      'mtt_fee', round(v_mtt_fee, 2), 'tournament_fee', round(v_tour_fee,2),
      'on_felt', round(v_felt_sum, 2),
      'live_games', cardinality(v_felt_ids) + cardinality(v_live_t));

    v_sum:=v_sum||jsonb_build_object('reconciliation',public.fn_ca_club_acct_reconciliation(p_club_id,v_start,v_end,v_sum,v_users,NULL));
    RETURN jsonb_build_object(
      'range', jsonb_build_object('start', v_start, 'end', v_end, 'days', (v_end - v_start) + 1),
      'filters', jsonb_build_object('game', v_game, 'stakes', v_stakes, 'search', v_q),
      'scope', v_scope, 'reporting_scope', CASE WHEN v_union=p_club_id THEN 'union' ELSE 'club' END, 'reporting_club_count', cardinality(v_clubs), 'accounting_basis', 'union_invoice_accounting', 'day_basis', 'America/Los_Angeles 00:00', 'accounting_coverage', public.fn_ca_club_acct_coverage(p_club_id, v_start, v_end), 'viewer_role', v_role, 'club_name', v_club_name, 'facts_from', v_facts_from,
      'member_fees', v_member_fees, 'summary', v_sum, 'rows', v_rows, 'row_count', (v_sum->>'games')::int,
      'union_id', v_union, 'generated_at', now())
      || CASE WHEN v_is_union THEN jsonb_build_object('clubs', COALESCE(v_club_rows, '[]'::jsonb)) ELSE '{}'::jsonb END;
  END IF;

  -- A FILTERED SCREEN (a game class, stakes, or a search): every game's
  -- attributes are read, as before; the players are counted for the page's
  -- rows by exact (club, day, game) lookups.

  WITH g0 AS MATERIALIZED (
    -- 20261115205153: for the union's own screen each game's figures are kept
    -- per reporting club as well (club_key; NULL for every other screen, so
    -- a club's screen groups exactly as before); g is their sum per game.
    SELECT CASE WHEN v_is_union THEN d.club_id END AS club_key,
           d.kind, d.game_id, SUM(d.fee) AS fee, SUM(d.winnings) AS winnings, max(d.last_at) AS activity_at
      FROM public.ca_club_acct_fact_ct d
     WHERE d.club_id = ANY (v_clubs) AND d.stat_date BETWEEN v_start AND v_end
       AND (v_users IS NULL OR d.user_id = ANY (v_users))
       AND (v_game = 'ALL'
            OR (v_game IN ('HOLDEM', 'OMAHA', 'MIXED') AND d.kind = 'CASH')
            OR (v_game IN ('MTT', 'SNG') AND d.kind = 'TOURNAMENT'))
       AND (v_stakes = 'ALL' OR d.kind = 'CASH')
     GROUP BY 1, d.kind, d.game_id
  ), g AS MATERIALIZED (
    SELECT g0.kind, g0.game_id, SUM(g0.fee) AS fee, SUM(g0.winnings) AS winnings, max(g0.activity_at) AS activity_at
      FROM g0
     GROUP BY g0.kind, g0.game_id
  ), felt AS MATERIALIZED (
    -- Chips still in front of this club's seated players: part of the result,
    -- not a loss. The seat's own club, as the money was.
    SELECT s.table_id, SUM(s.stack) AS felt, count(*)::int AS seated
      FROM public.table_seats s
      JOIN public.tables t ON t.id = s.table_id AND t.tournament_id IS NULL
     WHERE s.left_at IS NULL AND s.user_id IS NOT NULL
       AND COALESCE(s.status, 'active') <> 'left' AND COALESCE(s.stack, 0) > 0
       AND public.fn_ca_accounting_day(s.joined_at) BETWEEN v_start AND v_end
       AND COALESCE(s.club_id, public.fn_ca_cash_reporting_club(t.union_id, t.club_id, s.user_id)) = ANY (v_clubs)
       AND (v_users IS NULL OR s.user_id = ANY (v_users))
       AND v_game IN ('ALL', 'HOLDEM', 'OMAHA', 'MIXED')
     GROUP BY s.table_id
  ), running AS MATERIALIZED (
    SELECT tr.id FROM public.tournaments tr WHERE tr.status = 'RUNNING'
  ), cash AS (
    -- Cash games are few; every one is described.
    SELECT t.id AS game_id, COALESCE(t.name, 'Unnamed') AS name,
           CASE WHEN COALESCE(t.game_variant,'') ILIKE '%plo%' OR COALESCE(t.game_variant,'') ILIKE '%omaha%' THEN 'OMAHA'
                WHEN COALESCE(t.game_variant,'') ILIKE '%mixed%' OR COALESCE(t.game_mode,'') ILIKE '%mixed%' THEN 'MIXED'
                ELSE 'HOLDEM' END AS game_class,
           CASE WHEN COALESCE(t.big_blind,0) < 1 THEN 'MICRO'
                WHEN COALESCE(t.big_blind,0) < 5 THEN 'SMALL'
                WHEN COALESCE(t.big_blind,0) < 25 THEN 'MID' ELSE 'HIGH' END AS stakes_tier,
           CASE WHEN v_users IS NULL OR t.created_by = ANY (v_users) THEN pr.username ELSE NULL END AS creator_name,
           COALESCE(gg.fee, 0) AS fee,
           COALESCE(gg.winnings, 0) AS winnings,
           COALESCE(gg.activity_at, now()) AS activity_at,
           (fe.felt IS NOT NULL) AS live, fe.seated, fe.felt AS on_felt
      FROM (SELECT * FROM g WHERE g.kind = 'CASH') gg
      FULL JOIN felt fe ON fe.table_id = gg.game_id
      JOIN public.tables t ON t.id = COALESCE(gg.game_id, fe.table_id)
      LEFT JOIN public.profiles pr ON pr.id = t.created_by
  ), tour AS (
    SELECT g.game_id, g.fee, g.winnings, g.activity_at,
           (g.game_id IN (SELECT r.id FROM running r)) AS live
      FROM g WHERE g.kind = 'TOURNAMENT'
  ), tour_described AS (
    -- Read only when a filter needs it: v_attrs is a one-time filter, so the
    -- tournaments join is never executed for the plain screen.
    SELECT tu.*, COALESCE(tr.name, 'Tournament') AS name,
           CASE WHEN tr.tournament_type = 'SPIN' THEN 'SPIN' WHEN tr.tournament_type = 'SNG' THEN 'SNG' WHEN tr.tournament_type='MTT' THEN 'MTT' ELSE coalesce(tr.tournament_type,'TOURNAMENT') END AS game_class
      FROM tour tu JOIN public.tournaments tr ON tr.id = tu.game_id
     WHERE v_attrs
  ), filtered AS (
    SELECT 'CASH'::text AS k, c.game_id, c.fee, c.winnings, c.activity_at, c.live, c.seated, c.on_felt
      FROM cash c
     WHERE (v_game = 'ALL' OR c.game_class = v_game)
       AND (v_stakes = 'ALL' OR c.stakes_tier = v_stakes)
       AND (v_q IS NULL OR c.name ILIKE '%' || v_q || '%' OR c.game_id::text ILIKE '%' || v_q || '%'
            OR c.creator_name ILIKE '%' || v_q || '%')
    UNION ALL
    SELECT 'TOURNAMENT', tu.game_id, tu.fee, tu.winnings, tu.activity_at, tu.live, NULL::int, NULL::numeric
      FROM tour tu WHERE NOT v_attrs
    UNION ALL
    SELECT 'TOURNAMENT', td.game_id, td.fee, td.winnings, td.activity_at, td.live, NULL::int, NULL::numeric
      FROM tour_described td
     WHERE v_attrs
       AND (v_game = 'ALL' OR td.game_class = v_game)
       AND (v_q IS NULL OR td.name ILIKE '%' || v_q || '%' OR td.game_id::text ILIKE '%' || v_q || '%')
  ), summary AS (
    SELECT jsonb_build_object(
      'games', count(*),
      'total_winnings', round(COALESCE(SUM(winnings), 0), 2),
      'mtt_winnings', round(COALESCE(SUM(winnings) FILTER (WHERE k = 'TOURNAMENT' AND EXISTS(SELECT 1 FROM public.tournaments mt WHERE mt.id=filtered.game_id AND mt.tournament_type='MTT' AND COALESCE(mt.status IN ('COMPLETED','CANCELLED'),false))), 0), 2),
      'running_mtt_entries', round(COALESCE(SUM(winnings) FILTER (WHERE k = 'TOURNAMENT' AND EXISTS(SELECT 1 FROM public.tournaments mt WHERE mt.id=filtered.game_id AND mt.tournament_type='MTT' AND NOT COALESCE(mt.status IN ('COMPLETED','CANCELLED'),false))), 0), 2),
      'running_mtt_fee', round(COALESCE(SUM(fee) FILTER (WHERE k = 'TOURNAMENT' AND EXISTS(SELECT 1 FROM public.tournaments mt WHERE mt.id=filtered.game_id AND mt.tournament_type='MTT' AND NOT COALESCE(mt.status IN ('COMPLETED','CANCELLED'),false))), 0), 2),
      'cash_winnings', round(COALESCE(SUM(winnings) FILTER (WHERE k = 'CASH'), 0), 2),
      'fee', round(COALESCE(SUM(fee), 0), 2),
      'cash_fee', round(COALESCE(SUM(fee) FILTER (WHERE k = 'CASH'), 0), 2),
      'mtt_fee', round(COALESCE(SUM(fee) FILTER (WHERE k = 'TOURNAMENT' AND EXISTS(SELECT 1 FROM public.tournaments mt WHERE mt.id=filtered.game_id AND mt.tournament_type='MTT' AND COALESCE(mt.status IN ('COMPLETED','CANCELLED'),false))),0),2), 'tournament_fee',round(COALESCE(SUM(fee) FILTER(WHERE k <> 'CASH'),0),2), 'tournament_winnings',round(COALESCE(SUM(winnings) FILTER(WHERE k <> 'CASH'),0),2),
      'on_felt', round(COALESCE(SUM(on_felt), 0), 2),
      'live_games', count(*) FILTER (WHERE live)) AS s
      FROM filtered
  ), by_club AS (
    -- The union's screen: each reporting club's share of exactly the games
    -- the filters kept (a seated table with no fact adds no money).
    SELECT g0.club_key AS club_id, SUM(g0.fee) AS fee, SUM(g0.winnings) AS winnings
      FROM g0 JOIN filtered fl ON fl.k = g0.kind AND fl.game_id = g0.game_id
     WHERE v_is_union
     GROUP BY g0.club_key
  ), top AS MATERIALIZED (
    SELECT * FROM filtered ORDER BY live DESC, activity_at DESC NULLS LAST, k, game_id LIMIT v_lim
  ), pl AS (
    SELECT f.game_id, count(DISTINCT f.user_id) AS n
      FROM public.ca_club_acct_fact_ct f
     WHERE f.club_id = ANY (v_clubs) AND f.stat_date BETWEEN v_start AND v_end
       AND f.user_id <> '00000000-0000-0000-0000-000000000000'::uuid
       AND (v_users IS NULL OR f.user_id = ANY (v_users))
       AND f.game_id IN (SELECT tp.game_id FROM top tp)
     GROUP BY f.game_id
  ), described AS (
    SELECT CASE WHEN tp.k = 'CASH' THEN 'CASH'
                WHEN tr.tournament_type = 'SPIN' THEN 'SPIN'
                WHEN tr.tournament_type = 'SNG' THEN 'SNG' WHEN tr.tournament_type='MTT' THEN 'MTT' ELSE coalesce(tr.tournament_type,'TOURNAMENT') END AS kind,
           tp.game_id::text AS id,
           CASE WHEN tp.k = 'CASH' THEN COALESCE(t.name, 'Unnamed') ELSE COALESCE(tr.name, 'Tournament') END AS name,
           CASE WHEN tp.k = 'CASH' THEN UPPER(COALESCE(t.game_variant, 'nlh'))
                ELSE UPPER(COALESCE(tr.variant, tr.game_type, 'nlh')) END AS variant,
           CASE WHEN tp.k = 'CASH' THEN
                  CASE WHEN COALESCE(t.game_variant,'') ILIKE '%plo%' OR COALESCE(t.game_variant,'') ILIKE '%omaha%' THEN 'OMAHA'
                       WHEN COALESCE(t.game_variant,'') ILIKE '%mixed%' OR COALESCE(t.game_mode,'') ILIKE '%mixed%' THEN 'MIXED'
                       ELSE 'HOLDEM' END
                WHEN tr.tournament_type = 'SPIN' THEN 'SPIN' WHEN tr.tournament_type = 'SNG' THEN 'SNG' WHEN tr.tournament_type='MTT' THEN 'MTT' ELSE coalesce(tr.tournament_type,'TOURNAMENT') END AS game_class,
           CASE WHEN tp.k <> 'CASH' THEN 'NA'
                WHEN COALESCE(t.big_blind,0) < 1 THEN 'MICRO'
                WHEN COALESCE(t.big_blind,0) < 5 THEN 'SMALL'
                WHEN COALESCE(t.big_blind,0) < 25 THEN 'MID' ELSE 'HIGH' END AS stakes_tier,
           CASE WHEN tp.k = 'CASH' AND COALESCE(t.big_blind,0) > 0 THEN
             trim(trailing '.' from trim(trailing '0' from COALESCE(t.small_blind,0)::text)) || '/' ||
             trim(trailing '.' from trim(trailing '0' from t.big_blind::text)) END AS blinds,
           CASE WHEN tp.k = 'CASH' THEN t.created_at ELSE tr.start_time END AS started_at,
           CASE WHEN tp.k = 'CASH' THEN t.status ELSE tr.status END AS status,
           CASE WHEN tp.k = 'CASH' AND (v_users IS NULL OR t.created_by = ANY (v_users)) THEN COALESCE(pr.username, '') ELSE '' END AS creator_name,
           round(tp.fee, 2) AS fee, round(tp.winnings, 2) AS winnings,
           GREATEST(COALESCE(pl.n, 0), COALESCE(tp.seated, 0))::int AS players,
           tp.activity_at, tp.live, tp.seated, round(tp.on_felt, 2) AS on_felt, tp.k
      FROM top tp
      LEFT JOIN public.tables t ON tp.k = 'CASH' AND t.id = tp.game_id
      LEFT JOIN public.profiles pr ON pr.id = t.created_by
      LEFT JOIN public.tournaments tr ON tp.k = 'TOURNAMENT' AND tr.id = tp.game_id
      LEFT JOIN pl ON pl.game_id = tp.game_id
  )
  SELECT (SELECT s FROM summary),
         COALESCE((SELECT jsonb_agg(jsonb_build_object(
           'kind', kind, 'id', id, 'name', name, 'variant', variant,
           'game_class', game_class, 'stakes_tier', stakes_tier, 'blinds', blinds,
           'started_at', started_at, 'activity_at', activity_at, 'status', status,
           'creator_name', NULLIF(creator_name, ''), 'fee', COALESCE(fee, 0),
           'winnings', COALESCE(winnings, 0), 'players', COALESCE(players, 0),
           'live', live, 'seated', seated, 'on_felt', on_felt)
           ORDER BY live DESC, activity_at DESC NULLS LAST, k, id) FROM described), '[]'::jsonb),
         CASE WHEN v_is_union THEN (
           SELECT jsonb_agg(jsonb_build_object(
                    'club_id', u.id, 'name', COALESCE(cl.name, 'Club'), 'slug', cl.slug,
                    'union_account', u.id = p_club_id,
                    'fee', round(COALESCE(bc.fee, 0), 2),
                    'total_winnings', round(COALESCE(bc.winnings, 0), 2))
                  ORDER BY (u.id = p_club_id), upper(COALESCE(cl.name, '')), u.id)
             FROM unnest(v_clubs) u(id)
             LEFT JOIN by_club bc ON bc.club_id = u.id
             LEFT JOIN public.clubs cl ON cl.id = u.id) END, ARRAY(SELECT fl.game_id FROM filtered fl WHERE fl.k='CASH')
    INTO v_sum, v_rows, v_club_rows, v_recon_ids;

  v_sum:=v_sum||jsonb_build_object('reconciliation',public.fn_ca_club_acct_reconciliation(p_club_id,v_start,v_end,v_sum,v_users,v_recon_ids));
  RETURN jsonb_build_object(
    'range', jsonb_build_object('start', v_start, 'end', v_end, 'days', (v_end - v_start) + 1),
    'filters', jsonb_build_object('game', v_game, 'stakes', v_stakes, 'search', v_q),
    'scope', v_scope, 'reporting_scope', CASE WHEN v_union=p_club_id THEN 'union' ELSE 'club' END, 'reporting_club_count', cardinality(v_clubs), 'accounting_basis', 'union_invoice_accounting', 'day_basis', 'America/Los_Angeles 00:00', 'accounting_coverage', public.fn_ca_club_acct_coverage(p_club_id, v_start, v_end),
    'viewer_role', v_role,
    'club_name', v_club_name,
    'facts_from', v_facts_from,
    'member_fees', v_member_fees, 'summary', v_sum,
    'rows', v_rows,
    'row_count', (v_sum->>'games')::int,
    'union_id', v_union,
    'generated_at', now())
    || CASE WHEN v_is_union THEN jsonb_build_object('clubs', COALESCE(v_club_rows, '[]'::jsonb)) ELSE '{}'::jsonb END;
END;
$$;
REVOKE ALL ON FUNCTION public.ca_club_data_screen_union_basis(uuid, date, date, text, text, text, integer) FROM PUBLIC, anon, authenticated;


-- @probe-for: public.ca_club_data_player_totals_chicago_basis
DO $probe$
DECLARE v_day date := (now() AT TIME ZONE 'America/Chicago')::date;
BEGIN
  PERFORM public.ca_club_data_player_totals_chicago_basis(gen_random_uuid(), v_day, v_day, 'ALL', 'ALL', 'probe');
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.ca_club_data_player_totals_pacific_basis_core
DO $probe$
DECLARE v_day date := public.fn_ca_club_data_pacific_day(now());
BEGIN
  PERFORM public.ca_club_data_player_totals_pacific_basis_core(gen_random_uuid(), v_day, v_day, 'ALL', 'ALL', 'probe');
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.ca_club_data_player_totals_union_basis
DO $probe$
DECLARE v_day date := public.fn_ca_accounting_day(now());
BEGIN
  PERFORM public.ca_club_data_player_totals_union_basis(gen_random_uuid(), v_day, v_day, 'ALL', 'ALL', 'probe');
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.ca_club_data_screen_chicago_basis
DO $probe$
DECLARE v_day date := (now() AT TIME ZONE 'America/Chicago')::date;
BEGIN
  PERFORM public.ca_club_data_screen_chicago_basis(gen_random_uuid(), v_day, v_day, 'ALL', 'ALL', NULL, 5);
  PERFORM public.ca_club_data_screen_chicago_basis(gen_random_uuid(), v_day, v_day, 'ALL', 'ALL', 'probe', 5);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.ca_club_data_screen_pacific_basis_core
DO $probe$
DECLARE v_day date := public.fn_ca_club_data_pacific_day(now());
BEGIN
  PERFORM public.ca_club_data_screen_pacific_basis_core(gen_random_uuid(), v_day, v_day, 'ALL', 'ALL', NULL, 5);
  PERFORM public.ca_club_data_screen_pacific_basis_core(gen_random_uuid(), v_day, v_day, 'ALL', 'ALL', 'probe', 5);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.ca_club_data_screen_union_basis
DO $probe$
DECLARE v_day date := public.fn_ca_accounting_day(now());
BEGIN
  PERFORM public.ca_club_data_screen_union_basis(gen_random_uuid(), v_day, v_day, 'ALL', 'ALL', NULL, 5);
  PERFORM public.ca_club_data_screen_union_basis(gen_random_uuid(), v_day, v_day, 'ALL', 'ALL', 'probe', 5);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;

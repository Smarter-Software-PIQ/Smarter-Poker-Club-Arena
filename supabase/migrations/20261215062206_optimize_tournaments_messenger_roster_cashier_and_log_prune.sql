-- 20261215062206_optimize_tournaments_messenger_roster_cashier_and_log_prune.sql
--
-- Reserved by scripts/reserve-migration-version.sh on 2026-12-15 06:22:06 UTC.
--
-- WAVE 1 & WAVE 2 ROOT-CAUSE PERFORMANCE & 2XL HEADROOM FIXES:
--   1. public.fn_mtt_lobby_entry_counts(uuid[]):
--      Previously SECURITY INVOKER, forcing per-row RLS on tournament_players
--      (fn_ca_can_read_tournament_roster + fn_ca_player_account_is_closed per
--      player row -> 1,292 ms mean, 3.0 s max). Now SECURITY DEFINER checking
--      tournament visibility ONCE per tournament_id and fn_is_platform_admin()
--      ONCE per call, reading directly off idx_tournament_players_basis.
--   2. public.ca_club_members_page(uuid, text, text, text, jsonb, integer):
--      Previously invoked fn_player_rakeback_rate(user_id, management_club_id)
--      up to 200 times per page load (600+ per-row lookups). Now computes
--      effective_rakeback_rate in one set-based LEFT JOIN over visible rows.
--   3. public.ca_club_members_period_summary(uuid, uuid[], text):
--      Eliminates redundant per-descendant ca_club_roster_access() calls;
--      every root is already authorized by ca_club_members_win_loss and edges
--      only traverse active/approved members in p_club_id.
--   4. public.fn_cashier_roster_sort_keys(uuid):
--      Replaces 2x per-member LATERAL probes on 3.4M-row chip_transactions
--      (up to 1,792 probes per club -> 290 ms mean, 3.9 s max) with one
--      set-based GROUP BY pass over cashier transaction types for p_club_id.
--   5. Guarded drop of 1.7 GB unscanned non-unique index
--      smarter_private.hand_submission_disposals_receipt_idx (idx_scan = 0,
--      zero active test/guard references).
--   6. Trim dead unsubscribed table public.club_notice_board_reads from
--      supabase_realtime publication (0 src/server subscribers).
--   7. Bounded public.fn_prune_cron_execution_log(interval, integer) wired
--      into existing cron-history-retention-daily (664,913 rows >14d old,
--      3.57B seq_tup_read; zero new cron jobs).
--
-- @live-proof: (position('visible_tournaments AS MATERIALIZED' IN pg_get_functiondef('public.fn_mtt_lobby_entry_counts(uuid[])'::regprocedure)) > 0 AND position('visible_rakeback AS MATERIALIZED' IN pg_get_functiondef('public.ca_club_members_page(uuid,text,text,text,jsonb,integer)'::regprocedure)) > 0 AND position('ca_club_roster_access' IN pg_get_functiondef('public.ca_club_members_period_summary(uuid,uuid[],text)'::regprocedure)) = 0 AND position('last_tx AS MATERIALIZED' IN pg_get_functiondef('public.fn_cashier_roster_sort_keys(uuid)'::regprocedure)) > 0 AND to_regprocedure('public.fn_prune_cron_execution_log(interval,integer)') IS NOT NULL)

BEGIN;

SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '8s';

-- 1. Tournament Lobby Entry Counts: evaluate tournament visibility once per tournament_id
CREATE OR REPLACE FUNCTION public.fn_mtt_lobby_entry_counts(p_tournament_ids uuid[])
 RETURNS TABLE(tournament_id uuid, entries bigint)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
 SET statement_timeout TO '3s'
AS $function$
DECLARE
  v_is_admin boolean := coalesce(public.fn_is_platform_admin(), false);
BEGIN
  IF p_tournament_ids IS NULL THEN
    RAISE EXCEPTION 'entry_count_ids_required' USING ERRCODE = '22023';
  END IF;
  IF cardinality(p_tournament_ids) > 200 THEN
    RAISE EXCEPTION 'entry_count_ids_limit' USING ERRCODE = '22023';
  END IF;

  RETURN QUERY
  WITH visible_tournaments AS MATERIALIZED (
    SELECT t.id
      FROM public.tournaments t
     WHERE t.id = ANY(p_tournament_ids)
       AND public.fn_ca_can_read_tournament_roster(t.id)
  )
  SELECT vt.id,
         (
           count(tp.tournament_id) FILTER (WHERE v_is_admin OR closed.id IS NULL)
           + coalesce(
               sum(greatest(coalesce(tp.rebuys, 0), 0)) FILTER (WHERE v_is_admin OR closed.id IS NULL),
               0
             )::bigint
         ) AS entries
    FROM visible_tournaments vt
    LEFT JOIN public.tournament_players tp ON tp.tournament_id = vt.id
    LEFT JOIN public.ca_closed_player_labels closed
      ON NOT v_is_admin AND closed.id = tp.user_id
   GROUP BY vt.id;
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_mtt_lobby_entry_counts(uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_mtt_lobby_entry_counts(uuid[]) TO authenticated, service_role;

-- 2. Players Management Page: set-based rakeback join over visible rows (eliminates 200x per-row calls)
CREATE OR REPLACE FUNCTION public.ca_club_members_page(
  p_club_id uuid,
  p_search text DEFAULT ''::text,
  p_filter text DEFAULT 'all'::text,
  p_sort text DEFAULT 'hierarchy'::text,
  p_cursor jsonb DEFAULT NULL::jsonb,
  p_limit integer DEFAULT 80
)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_search text := lower(left(btrim(coalesce(p_search, '')), 120));
  v_filter text := lower(coalesce(nullif(btrim(p_filter), ''), 'all'));
  v_sort text := lower(coalesce(nullif(btrim(p_sort), ''), 'hierarchy'));
  v_limit int := greatest(20, least(coalesce(p_limit, 80), 200));
  v_cursor jsonb := p_cursor;
  v_out jsonb;
BEGIN
  IF v_filter NOT IN (
    'all', 'mine', 'seated', 'online', 'agents', 'admins',
    'inactive_30', 'inactive_60', 'inactive_90', 'high_fees'
  ) THEN
    v_filter := 'all';
  END IF;
  IF v_sort NOT IN ('newest', 'oldest', 'hierarchy', 'activity', 'name', 'downlines', 'wallet', 'fees') THEN
    v_sort := 'hierarchy';
  END IF;
  -- Rank authorized search matches before pagination.
  IF v_search <> '' THEN v_sort := 'search'; END IF;

  -- A cursor belongs to one viewer, club and normalized query. A token from
  -- another tab or saved view restarts safely instead of skipping rows.
  IF v_cursor IS NOT NULL AND (
    coalesce(v_cursor->>'v', '') <> CASE WHEN v_sort = 'search' THEN '3' ELSE '2' END
    OR coalesce(v_cursor->>'club', '') <> p_club_id::text
    OR coalesce(v_cursor->>'actor', '') <> coalesce(v_actor::text, 'service')
    OR coalesce(v_cursor->>'search', '') <> md5(v_search)
    OR coalesce(v_cursor->>'filter', '') <> v_filter
    OR coalesce(v_cursor->>'sort', '') <> v_sort
  ) THEN
    v_cursor := NULL;
  END IF;

  -- A cursor is an opaque server token, but it still crosses a hostile client
  -- boundary. Treat malformed numeric components as an expired cursor instead
  -- of letting a text-to-number cast turn the whole roster into a 500.
  IF v_cursor IS NOT NULL AND (
    (v_cursor ? 'rank' AND coalesce(v_cursor->>'rank', '') !~ '^-?[0-9]+$')
    OR (v_cursor ? 'downlines' AND coalesce(v_cursor->>'downlines', '') !~ '^-?[0-9]+$')
    OR (v_cursor ? 'presence' AND coalesce(v_cursor->>'presence', '') !~ '^-?[0-9]+$')
    OR (v_cursor ? 'activity' AND coalesce(v_cursor->>'activity', '') !~ '^-?[0-9]+([.][0-9]+)?$')
    OR (v_cursor ? 'metric' AND coalesce(v_cursor->>'metric', '') !~ '^-?[0-9]+([.][0-9]+)?$')
  ) THEN
    v_cursor := NULL;
  END IF;

  WITH rows AS MATERIALIZED (
    SELECT r.*,
           CASE WHEN r.joined_at IS NULL THEN 1e30::numeric
                WHEN v_sort = 'newest' THEN -extract(epoch FROM r.joined_at)
                ELSE extract(epoch FROM r.joined_at) END AS joined_sort,
           CASE
             WHEN lower(r.alias) = v_search OR lower(r.username) = v_search THEN 0
             WHEN position(v_search in lower(r.alias)) = 1 OR position(v_search in lower(r.username)) = 1 THEN 1
             WHEN position(v_search in lower(r.alias)) > 0 OR position(v_search in lower(r.username)) > 0 THEN 2
             ELSE 3
           END AS search_rank,
           lower(r.alias) AS sort_name,
           CASE WHEN r.is_seated THEN 2 WHEN r.is_online THEN 1 ELSE 0 END AS presence_rank,
           coalesce(extract(epoch FROM r.last_login), 0)::numeric AS activity_epoch,
           coalesce(r.player_wallet, 0) + coalesce(r.agent_wallet, 0) AS wallet_total
      FROM public.ca_club_roster_rows(p_club_id) r
     WHERE (
       v_search = ''
       OR position(v_search in lower(r.alias)) > 0
       OR position(v_search in lower(r.username)) > 0
       OR position(v_search in lower(coalesce(r.player_number, ''))) > 0
       OR position(v_search in lower(coalesce(r.home_club_name, ''))) > 0
       OR position(v_search in lower(coalesce(r.upline_name, ''))) > 0
     )
       AND CASE v_filter
         WHEN 'mine' THEN r.in_viewer_downline
         WHEN 'seated' THEN r.is_seated
         WHEN 'online' THEN r.is_online
         WHEN 'agents' THEN r.role IN ('super_agent', 'agent', 'sub_agent')
         WHEN 'admins' THEN r.role IN ('owner', 'co_owner', 'admin')
         WHEN 'inactive_30' THEN r.last_login IS NOT NULL AND r.last_login < now() - interval '30 days'
         WHEN 'inactive_60' THEN r.last_login IS NOT NULL AND r.last_login < now() - interval '60 days'
         WHEN 'inactive_90' THEN r.last_login IS NOT NULL AND r.last_login < now() - interval '90 days'
         WHEN 'high_fees' THEN coalesce(r.total_fees, 0) >= 100
         ELSE true
       END
  ), eligible AS MATERIALIZED (
    SELECT r.*
      FROM rows r
     WHERE v_cursor IS NULL OR CASE v_sort
       WHEN 'search' THEN
         (r.search_rank, r.sort_name, r.user_id::text) >
         (coalesce((v_cursor->>'rank')::int, 0), coalesce(v_cursor->>'name', ''), coalesce(v_cursor->>'id', ''))
       WHEN 'newest' THEN
         (r.joined_sort, r.user_id::text) >
         (coalesce((v_cursor->>'metric')::numeric, 0), coalesce(v_cursor->>'id', ''))
       WHEN 'oldest' THEN
         (r.joined_sort, r.user_id::text) >
         (coalesce((v_cursor->>'metric')::numeric, 0), coalesce(v_cursor->>'id', ''))
       WHEN 'name' THEN
         (r.sort_name, r.user_id::text) >
         (coalesce(v_cursor->>'name', ''), coalesce(v_cursor->>'id', ''))
       WHEN 'activity' THEN
         r.presence_rank < coalesce((v_cursor->>'presence')::int, 0)
         OR (r.presence_rank = coalesce((v_cursor->>'presence')::int, 0)
             AND r.activity_epoch < coalesce((v_cursor->>'activity')::numeric, 0))
         OR (r.presence_rank = coalesce((v_cursor->>'presence')::int, 0)
             AND r.activity_epoch = coalesce((v_cursor->>'activity')::numeric, 0)
             AND r.user_id::text > coalesce(v_cursor->>'id', ''))
       WHEN 'downlines' THEN
         coalesce(r.downline_total, 0) < coalesce((v_cursor->>'metric')::numeric, 0)
         OR (coalesce(r.downline_total, 0) = coalesce((v_cursor->>'metric')::numeric, 0)
             AND r.user_id::text > coalesce(v_cursor->>'id', ''))
       WHEN 'wallet' THEN
         r.wallet_total < coalesce((v_cursor->>'metric')::numeric, 0)
         OR (r.wallet_total = coalesce((v_cursor->>'metric')::numeric, 0)
             AND r.user_id::text > coalesce(v_cursor->>'id', ''))
       WHEN 'fees' THEN
         coalesce(r.total_fees, 0) < coalesce((v_cursor->>'metric')::numeric, 0)
         OR (coalesce(r.total_fees, 0) = coalesce((v_cursor->>'metric')::numeric, 0)
             AND r.user_id::text > coalesce(v_cursor->>'id', ''))
       ELSE
         r.role_rank < coalesce((v_cursor->>'rank')::int, 0)
         OR (r.role_rank = coalesce((v_cursor->>'rank')::int, 0)
             AND coalesce(r.downline_total, 0) < coalesce((v_cursor->>'downlines')::int, 0))
         OR (r.role_rank = coalesce((v_cursor->>'rank')::int, 0)
             AND coalesce(r.downline_total, 0) = coalesce((v_cursor->>'downlines')::int, 0)
             AND r.sort_name > coalesce(v_cursor->>'name', ''))
         OR (r.role_rank = coalesce((v_cursor->>'rank')::int, 0)
             AND coalesce(r.downline_total, 0) = coalesce((v_cursor->>'downlines')::int, 0)
             AND r.sort_name = coalesce(v_cursor->>'name', '')
             AND r.user_id::text > coalesce(v_cursor->>'id', ''))
       END
  ), ordered AS MATERIALIZED (
    SELECT e.*,
           row_number() OVER (
             ORDER BY
               CASE WHEN v_sort = 'search' THEN e.search_rank END ASC,
               CASE WHEN v_sort = 'search' THEN e.sort_name END ASC,
               CASE WHEN v_sort IN ('newest', 'oldest') THEN e.joined_sort END ASC,
               CASE WHEN v_sort = 'hierarchy' THEN e.role_rank END DESC,
               CASE WHEN v_sort = 'hierarchy' THEN coalesce(e.downline_total, 0) END DESC,
               CASE WHEN v_sort = 'hierarchy' THEN e.sort_name END ASC,
               CASE WHEN v_sort = 'activity' THEN e.presence_rank END DESC,
               CASE WHEN v_sort = 'activity' THEN e.activity_epoch END DESC,
               CASE WHEN v_sort = 'name' THEN e.sort_name END ASC,
               CASE WHEN v_sort = 'downlines' THEN coalesce(e.downline_total, 0) END DESC,
               CASE WHEN v_sort = 'wallet' THEN e.wallet_total END DESC,
               CASE WHEN v_sort = 'fees' THEN coalesce(e.total_fees, 0) END DESC,
               e.user_id ASC
           ) AS rn
      FROM eligible e
     ORDER BY
       CASE WHEN v_sort = 'search' THEN e.search_rank END ASC,
       CASE WHEN v_sort = 'search' THEN e.sort_name END ASC,
       CASE WHEN v_sort IN ('newest', 'oldest') THEN e.joined_sort END ASC,
       CASE WHEN v_sort = 'hierarchy' THEN e.role_rank END DESC,
       CASE WHEN v_sort = 'hierarchy' THEN coalesce(e.downline_total, 0) END DESC,
       CASE WHEN v_sort = 'hierarchy' THEN e.sort_name END ASC,
       CASE WHEN v_sort = 'activity' THEN e.presence_rank END DESC,
       CASE WHEN v_sort = 'activity' THEN e.activity_epoch END DESC,
       CASE WHEN v_sort = 'name' THEN e.sort_name END ASC,
       CASE WHEN v_sort = 'downlines' THEN coalesce(e.downline_total, 0) END DESC,
       CASE WHEN v_sort = 'wallet' THEN e.wallet_total END DESC,
       CASE WHEN v_sort = 'fees' THEN coalesce(e.total_fees, 0) END DESC,
       e.user_id ASC
     LIMIT v_limit + 1
  ), visible AS MATERIALIZED (
    SELECT * FROM ordered WHERE rn <= v_limit
  ), visible_rakeback_base AS (
    SELECT v.user_id,
           v.management_club_id,
           coalesce(cm.player_rakeback_pct, 0) AS deal,
           coalesce(up_agent.player_rakeback_rate, 0) AS agent_default,
           coalesce(up_agent.commission_rate, 0) AS upline_rate,
           (up_agent.id IS NOT NULL) AS has_agent,
           coalesce(cm.player_rakeback_explicit, false) AS is_explicit,
           (self_agent.id IS NOT NULL OR cm.role IN ('owner', 'co_owner')) AS is_agent_or_owner
      FROM visible v
      LEFT JOIN public.club_members cm
        ON cm.club_id = v.management_club_id
       AND cm.user_id = v.user_id
      LEFT JOIN public.clubs owner_club
        ON owner_club.id = cm.club_id
      LEFT JOIN public.agents up_agent
        ON up_agent.club_id = cm.club_id
       AND up_agent.user_id = cm.agent_id
       AND up_agent.status = 'active'
       AND NOT (cm.player_rakeback_pct = 0.70 AND owner_club.owner_id = cm.agent_id)
      LEFT JOIN public.agents self_agent
        ON self_agent.club_id = v.management_club_id
       AND self_agent.user_id = v.user_id
       AND self_agent.status = 'active'
     WHERE v.can_view_financials
  ), visible_rakeback AS MATERIALIZED (
    SELECT rb.user_id,
           rb.management_club_id,
           CASE
             WHEN rb.is_agent_or_owner THEN 0::numeric
             ELSE greatest(
               round(
                 CASE
                   WHEN coalesce(rb.upline_rate, 0) > 0 THEN
                     least(
                       CASE
                         WHEN rb.has_agent AND coalesce(
                           CASE
                             WHEN rb.is_explicit OR coalesce(rb.deal, 0) > 0 THEN rb.deal
                             WHEN rb.has_agent THEN rb.agent_default
                             ELSE 0.05
                           END, 0
                         ) = 0 THEN 0.10
                         WHEN rb.is_explicit OR coalesce(rb.deal, 0) > 0 THEN rb.deal
                         WHEN rb.has_agent THEN rb.agent_default
                         ELSE 0.05
                       END,
                       greatest(rb.upline_rate - 0.10, 0)
                     )
                   ELSE
                     CASE
                       WHEN rb.has_agent AND coalesce(
                         CASE
                           WHEN rb.is_explicit OR coalesce(rb.deal, 0) > 0 THEN rb.deal
                           WHEN rb.has_agent THEN rb.agent_default
                           ELSE 0.05
                         END, 0
                       ) = 0 THEN 0.10
                       WHEN rb.is_explicit OR coalesce(rb.deal, 0) > 0 THEN rb.deal
                       WHEN rb.has_agent THEN rb.agent_default
                       ELSE 0.05
                     END
                 END,
                 4
               ),
               0
             )
           END AS effective_rakeback_rate
      FROM visible_rakeback_base rb
  ), last_row AS (
    SELECT * FROM visible ORDER BY rn DESC LIMIT 1
  )
  SELECT jsonb_build_object(
    'items', coalesce((
      SELECT jsonb_agg(
        public.ca_jsonb_figure_text(
          (to_jsonb(v) - ARRAY['search_rank', 'joined_sort', 'sort_name', 'presence_rank', 'activity_epoch', 'wallet_total', 'rn']::text[])
          || jsonb_build_object('effective_rakeback_rate',
               CASE WHEN v.can_view_financials THEN vr.effective_rakeback_rate ELSE NULL END),
          ARRAY['chip_balance', 'player_wallet', 'agent_wallet', 'promo_wallet', 'total_fees', 'downline_fees']
        )
        ORDER BY v.rn
      )
      FROM visible v
      LEFT JOIN visible_rakeback vr
        ON vr.user_id = v.user_id
       AND vr.management_club_id IS NOT DISTINCT FROM v.management_club_id
    ), '[]'::jsonb),
    'next_cursor', CASE WHEN (SELECT count(*) FROM ordered) > v_limit THEN (
      SELECT jsonb_build_object(
        'v', CASE WHEN v_sort = 'search' THEN 3 ELSE 2 END,
        'club', p_club_id,
        'actor', coalesce(v_actor::text, 'service'),
        'search', md5(v_search),
        'filter', v_filter,
        'sort', v_sort,
        'id', l.user_id,
        'name', l.sort_name,
        'rank', CASE WHEN v_sort = 'search' THEN l.search_rank ELSE l.role_rank END,
        'downlines', coalesce(l.downline_total, 0),
        'presence', l.presence_rank,
        'activity', l.activity_epoch,
        'metric', CASE WHEN v_sort IN ('newest', 'oldest') THEN to_jsonb(l.joined_sort::text) ELSE to_jsonb(CASE v_sort
          WHEN 'wallet' THEN l.wallet_total
          WHEN 'fees' THEN coalesce(l.total_fees, 0)
          WHEN 'downlines' THEN coalesce(l.downline_total, 0)
          ELSE 0 END) END
      ) FROM last_row l
    ) ELSE NULL END,
    'has_more', (SELECT count(*) FROM ordered) > v_limit,
    'filtered_total', (SELECT count(*) FROM rows),
    'query', jsonb_build_object('filter', v_filter, 'sort', v_sort)
  ) INTO v_out;

  RETURN coalesce(v_out, jsonb_build_object(
    'items', '[]'::jsonb,
    'next_cursor', NULL,
    'has_more', false,
    'filtered_total', 0,
    'query', jsonb_build_object('filter', v_filter, 'sort', v_sort)
  ));
END;
$function$;

REVOKE ALL ON FUNCTION public.ca_club_members_page(uuid, text, text, text, jsonb, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ca_club_members_page(uuid, text, text, text, jsonb, integer) TO authenticated, service_role;

-- 3. Players Management Period Summary: eliminate per-descendant ca_club_roster_access N+1 calls
CREATE OR REPLACE FUNCTION public.ca_club_members_period_summary(
  p_club_id uuid,
  p_user_ids uuid[],
  p_period text DEFAULT 'overall'::text
)
 RETURNS TABLE(user_id uuid, cash numeric, mtt numeric, net numeric, fees numeric, downline_fees numeric)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_period text := lower(btrim(coalesce(p_period, 'overall')));
  v_today date := (now() AT TIME ZONE 'America/Chicago')::date;
  v_from date;
  v_service boolean := coalesce(auth.role(), 'service_role') = 'service_role';
  v_downline_scope boolean := false;
BEGIN
  IF v_period NOT IN ('today', 'week', 'month', 'overall') THEN
    RAISE EXCEPTION 'Invalid win loss period' USING ERRCODE = '22023';
  END IF;
  IF coalesce(cardinality(p_user_ids), 0) > 100 THEN
    RAISE EXCEPTION 'At most 100 members per call' USING ERRCODE = '22023';
  END IF;

  v_from := CASE v_period
    WHEN 'today' THEN v_today
    WHEN 'week' THEN date_trunc('week', v_today::timestamp)::date
    WHEN 'month' THEN date_trunc('month', v_today::timestamp)::date
    ELSE NULL END;

  IF NOT v_service AND auth.uid() IS NOT NULL THEN
    v_downline_scope := coalesce(public.fn_club_cashier_scope(p_club_id), 'none') = 'downline';
  END IF;

  RETURN QUERY
  WITH RECURSIVE allowed AS MATERIALIZED (
    -- ca_club_members_win_loss deduplicates requested IDs and enforces the exact
    -- staff/downline/service access contract once per batch.
    SELECT w.* FROM public.ca_club_members_win_loss(p_club_id, p_user_ids, v_period) w
  ), edges AS MATERIALIZED (
    SELECT DISTINCT cm.agent_id AS parent, cm.user_id AS child
      FROM public.club_members cm
     WHERE cm.club_id = p_club_id
       AND cm.agent_id IS NOT NULL
       AND cm.agent_id <> cm.user_id
       AND coalesce(cm.status, 'approved') IN ('active', 'approved')
  ), tree AS (
    SELECT a.user_id AS root, e.child AS descendant, ARRAY[a.user_id, e.child] AS path, 1 AS depth
      FROM allowed a
      JOIN edges e ON e.parent = a.user_id
    UNION ALL
    SELECT t.root, e.child, t.path || e.child, t.depth + 1
      FROM tree t
      JOIN edges e ON e.parent = t.descendant
     WHERE t.depth < 20
       AND NOT e.child = ANY(t.path)
  ), descendants AS MATERIALIZED (
    -- Every root is already in allowed and every edge stays within active members
    -- of p_club_id; only downline-scoped viewers re-check the cashier boundary.
    SELECT DISTINCT t.root, t.descendant
      FROM tree t
     WHERE NOT v_downline_scope
        OR public.fn_can_read_club_member_data(p_club_id, t.descendant)
  ), fee_members AS MATERIALIZED (
    SELECT a.user_id AS uid FROM allowed a
    UNION
    SELECT d.descendant AS uid FROM descendants d
  ), fee_rows AS MATERIALIZED (
    SELECT f.*
      FROM public.ca_club_member_period_fee_totals(
        p_club_id,
        ARRAY(SELECT fm.uid FROM fee_members fm),
        v_from,
        now()
      ) f
  ), downline AS (
    SELECT d.root, sum(f.total_fees) AS total
      FROM descendants d
      JOIN fee_rows f ON f.user_id = d.descendant
     GROUP BY d.root
  )
  SELECT a.user_id, a.cash, a.mtt, a.net, coalesce(f.total_fees, 0), coalesce(d.total, 0)
    FROM allowed a
    LEFT JOIN fee_rows f ON f.user_id = a.user_id
    LEFT JOIN downline d ON d.root = a.user_id;
END;
$function$;

REVOKE ALL ON FUNCTION public.ca_club_members_period_summary(uuid, uuid[], text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ca_club_members_period_summary(uuid, uuid[], text) TO authenticated, service_role;

-- 4. Cashier Roster Sort Keys: single set-based GROUP BY over chip_transactions instead of 2x per-member LATERAL probes
CREATE OR REPLACE FUNCTION public.fn_cashier_roster_sort_keys(p_club_id uuid)
 RETURNS TABLE(user_id uuid, player_wallet numeric, agent_wallet numeric, last_transaction_at timestamp with time zone)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  WITH scope AS MATERIALIZED (
    SELECT m.user_id, m.role, m.chip_balance
      FROM public.fn_club_cashier_members_v2(p_club_id) m
     WHERE auth.uid() IS NOT NULL
  ), tx_club AS MATERIALIZED (
    SELECT ct.from_user_id, ct.to_user_id, ct.created_at
      FROM public.chip_transactions ct
     WHERE ct.club_id = p_club_id
       AND ct.transaction_type = ANY ('{agent_wallet_send,agent_wallet_claim_back,agent_wallet_self_stake,club_bank_send,horse_treasury_funding,club_bank_claim,club_bank_reversal,admin_removal,mint,treasury_mint,treasury_burn,treasury_debit,treasury_credit,peer_transfer,promo_wallet_send,club_promo_send,promo_disbursement,club_opening_grant,rakeback,commission_claim,overlay_funding,overlay_rebank,union_transfer,union_transfer_reversal,union_promo_send,union_promo_to_club,union_promo_clawback,union_clawback,leave_club_chip_return,default_mint_correction,promo_closed_on_union_join,tournament_ticket_issue,tournament_ticket_cancel,transfer,cashout_request_escrow,cashout_approved,cashout_denied,cashout_cancelled,cashout_expired_refund}'::text[])
  ), tx_legs AS (
    SELECT t.from_user_id AS uid, t.created_at FROM tx_club t WHERE t.from_user_id IS NOT NULL
    UNION ALL
    SELECT t.to_user_id AS uid, t.created_at FROM tx_club t WHERE t.to_user_id IS NOT NULL
  ), last_tx AS MATERIALIZED (
    SELECT tl.uid, max(tl.created_at) AS last_at
      FROM tx_legs tl
     GROUP BY tl.uid
  )
  SELECT s.user_id,
         CASE WHEN s.role <> 'admin' THEN coalesce(s.chip_balance, 0) END,
         CASE WHEN s.role IN ('owner','co_owner','admin','super_agent','agent','sub_agent')
              THEN coalesce(a.agent_wallet_balance, 0) END,
         lt.last_at
    FROM scope s
    LEFT JOIN public.agents a ON a.club_id = p_club_id AND a.user_id = s.user_id
    LEFT JOIN last_tx lt ON lt.uid = s.user_id;
$function$;

REVOKE ALL ON FUNCTION public.fn_cashier_roster_sort_keys(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_cashier_roster_sort_keys(uuid) TO authenticated, service_role;

-- 5. Guarded drop of 1.7 GB unscanned non-unique index smarter_private.hand_submission_disposals_receipt_idx
DO $guard_drop_idx$
DECLARE
  v_target oid := to_regclass('smarter_private.hand_submission_disposals_receipt_idx');
BEGIN
  IF v_target IS NULL THEN
    RETURN;
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_stat_all_indexes s
     WHERE s.indexrelid = v_target AND s.idx_scan > 0
  ) THEN
    RAISE EXCEPTION 'hand_submission_disposals_receipt_idx now has scans; re-judge before dropping';
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_index i
     WHERE i.indexrelid = v_target
       AND (i.indisunique OR i.indisprimary OR i.indisexclusion OR i.indisreplident)
  ) OR EXISTS (
    SELECT 1 FROM pg_constraint c WHERE c.conindid = v_target
  ) THEN
    RAISE EXCEPTION 'hand_submission_disposals_receipt_idx backs a constraint; refusing to drop';
  END IF;
END $guard_drop_idx$;

DROP INDEX IF EXISTS smarter_private.hand_submission_disposals_receipt_idx;

-- 6. Trim dead unsubscribed table public.club_notice_board_reads from supabase_realtime
DO $trim_realtime$
BEGIN
  IF EXISTS (
    SELECT 1
      FROM pg_publication_tables
     WHERE pubname = 'supabase_realtime'
       AND schemaname = 'public'
       AND tablename = 'club_notice_board_reads'
  ) THEN
    EXECUTE 'ALTER PUBLICATION supabase_realtime DROP TABLE public.club_notice_board_reads';
  END IF;
END $trim_realtime$;

-- 7. Bounded retention pruner for public.cron_execution_log (wired into existing cron-history-retention-daily)
CREATE OR REPLACE FUNCTION public.fn_prune_cron_execution_log(
  p_keep interval DEFAULT interval '14 days',
  p_batch integer DEFAULT 20000
)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_keep interval := greatest(coalesce(p_keep, interval '14 days'), interval '7 days');
  v_batch integer := greatest(1, least(coalesce(p_batch, 20000), 50000));
  v_deleted integer := 0;
BEGIN
  IF NOT public.fn_caller_is_engine() THEN
    RAISE EXCEPTION 'service_role_required' USING ERRCODE = '42501';
  END IF;

  WITH doomed AS (
    SELECT ctid
      FROM public.cron_execution_log
     WHERE started_at < now() - v_keep
     ORDER BY started_at ASC
     LIMIT v_batch
  )
  DELETE FROM public.cron_execution_log c
   USING doomed d
   WHERE c.ctid = d.ctid;

  GET DIAGNOSTICS v_deleted = ROW_COUNT;
  RETURN v_deleted;
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_prune_cron_execution_log(interval, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_prune_cron_execution_log(interval, integer) TO service_role;

DO $wire_cron_prune$
DECLARE
  v_job_id bigint;
  v_cmd text;
BEGIN
  IF to_regclass('cron.job') IS NOT NULL
     AND EXISTS (
       SELECT 1
         FROM pg_proc p
         JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'cron'
          AND p.proname = 'alter_job'
     ) THEN
    SELECT j.jobid, j.command
      INTO v_job_id, v_cmd
      FROM cron.job j
     WHERE j.jobname = 'cron-history-retention-daily'
       AND j.active IS TRUE
     LIMIT 1;
    IF v_job_id IS NOT NULL AND position('fn_prune_cron_execution_log' IN coalesce(v_cmd, '')) = 0 THEN
      PERFORM cron.alter_job(
        v_job_id,
        command := 'delete from cron.job_run_details where end_time < now() - interval ''14 days''; select public.fn_prune_cron_execution_log(interval ''14 days'', 20000);'
      );
    END IF;
  END IF;
END $wire_cron_prune$;

-- Exercise every redefined PL/pgSQL SECURITY DEFINER function before commit.
-- @probe-for: public.fn_mtt_lobby_entry_counts
-- @probe-for: public.ca_club_members_page
-- @probe-for: public.ca_club_members_period_summary
-- @probe-for: public.fn_prune_cron_execution_log
DO $probe$
BEGIN
  PERFORM public.fn_mtt_lobby_entry_counts(ARRAY[]::uuid[]);
  PERFORM public.ca_club_members_page('a41434bb-8d0c-400a-8f0d-e8b3d65afed4'::uuid, '', 'all', 'hierarchy', NULL, 20);
  BEGIN
    PERFORM public.ca_club_members_period_summary('a41434bb-8d0c-400a-8f0d-e8b3d65afed4'::uuid, ARRAY[]::uuid[], 'overall');
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'Member daily facts are not initialized' THEN RAISE; END IF;
  END;
  BEGIN
    PERFORM public.fn_prune_cron_execution_log(interval '14 days', 1);
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;

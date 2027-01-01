CREATE OR REPLACE FUNCTION public.ca_club_roster_rows(p_club_id uuid)
 RETURNS TABLE(user_id uuid, management_club_id uuid, home_club_id uuid, home_club_name text, player_number text, alias text, username text, display_name text, avatar_url text, role text, role_rank integer, is_online boolean, is_seated boolean, chip_balance numeric, player_wallet numeric, agent_wallet numeric, promo_wallet numeric, total_fees numeric, downline_fees numeric, total_hands bigint, downline_direct integer, downline_total integer, upline_user_id uuid, upline_name text, joined_at timestamp with time zone, last_login timestamp with time zone, nickname text, remark text, can_view_financials boolean, can_view_notes boolean, in_viewer_downline boolean)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_sees_certification boolean := public.ca_viewer_sees_certification_identities();
  v_scope uuid[];
  v_service boolean := coalesce(auth.role(), 'service_role') = 'service_role';
  v_platform_admin boolean := false;
  v_union_staff boolean := false;
  v_needs_hierarchy boolean := false;
  v_downline_scope boolean := false;
  v_downline_members uuid[];
BEGIN
  v_scope := public.fn_club_scope_ids(p_club_id);
  IF v_scope IS NULL OR array_length(v_scope, 1) IS NULL THEN
    RETURN;
  END IF;

  IF NOT v_service AND v_actor IS NOT NULL THEN
    SELECT coalesce(p.is_admin, false)
      INTO v_platform_admin
      FROM public.profiles p
     WHERE p.id = v_actor;
    v_platform_admin := coalesce(v_platform_admin, false);
    v_union_staff := coalesce(public.fn_is_union_overseer(p_club_id, v_actor), false);
  END IF;

  v_needs_hierarchy := v_service OR v_platform_admin OR v_union_staff OR EXISTS (
    SELECT 1 FROM public.club_members viewer
     WHERE viewer.user_id = v_actor
       AND viewer.club_id = p_club_id
       AND viewer.role IN ('owner', 'co_owner', 'admin', 'super_agent', 'agent', 'sub_agent')
       AND coalesce(viewer.status, 'approved') IN ('active', 'approved')
  );

  IF NOT v_service
     AND NOT v_platform_admin
     AND NOT v_union_staff
     AND (
       v_actor IS NULL OR NOT EXISTS (
         SELECT 1
           FROM public.club_members actor
          WHERE actor.user_id = v_actor
            AND actor.club_id = p_club_id
            AND coalesce(actor.status, 'approved') IN ('active', 'approved')
       )
     ) THEN
    RETURN;
  END IF;

  v_downline_scope := coalesce(public.fn_club_cashier_scope(p_club_id), 'none') = 'downline';
  IF v_downline_scope THEN
    v_downline_members := public.fn_club_viewer_downline_member_ids(p_club_id);
  END IF;

  RETURN QUERY
  WITH RECURSIVE base AS MATERIALIZED (
    SELECT DISTINCT ON (cm.user_id)
           cm.user_id AS m_user_id,
           cm.club_id AS m_club_id,
           cm.role AS m_role,
           cm.agent_id AS m_agent_id,
           cm.chip_balance AS m_chip_balance,
           cm.promo_balance AS m_promo_balance,
           cm.joined_at AS m_joined_at,
           cm.last_active_at AS m_last_active_at,
           cm.nickname AS m_nickname,
           cm.notes AS m_notes,
           cm.display_name AS m_display_name,
           public.fn_club_role_rank(cm.role) AS m_rank
      FROM public.club_members cm
     WHERE cm.club_id = p_club_id
       AND (cm.status IN ('active', 'approved') OR cm.status IS NULL)
       AND (v_sees_certification OR NOT public.ca_is_reserved_certification_identity(cm.user_id)) AND public.fn_ca_listed_player(cm.user_id)
       AND (NOT v_downline_scope
            OR cm.user_id = ANY(v_downline_members))
     ORDER BY cm.user_id,
              public.fn_club_role_rank(cm.role) DESC,
              cm.joined_at ASC,
              cm.club_id
  ),
  edges AS MATERIALIZED (
    SELECT DISTINCT cm.agent_id AS parent, cm.user_id AS child
      FROM public.club_members cm
     WHERE cm.club_id = p_club_id
       AND cm.agent_id IS NOT NULL
       AND cm.agent_id <> cm.user_id
       AND (cm.status IN ('active', 'approved') OR cm.status IS NULL)
  ),
  closure AS MATERIALIZED (
    SELECT e.parent AS root, e.child AS descendant, 1 AS depth FROM edges e WHERE v_needs_hierarchy
    UNION ALL
    SELECT c.root, e.child, c.depth + 1
      FROM closure c
      JOIN edges e ON e.parent = c.descendant
     WHERE c.depth < 20
  ),
  viewer_tree AS MATERIALIZED (
    SELECT DISTINCT c.descendant AS uid
      FROM closure c
     WHERE c.root = v_actor
  ),
  downlines AS MATERIALIZED (
    SELECT c.root AS uid,
           count(DISTINCT c.descendant) FILTER (WHERE c.depth = 1)::int AS direct_count,
           count(DISTINCT c.descendant)::int AS total_count
      FROM closure c
      LEFT JOIN public.profiles downline_profile ON downline_profile.id = c.descendant
     WHERE downline_profile.status IS DISTINCT FROM 'deleted' AND public.fn_ca_listed_player(c.descendant)
     GROUP BY c.root
  ),
  staff_clubs AS MATERIALIZED (
    SELECT DISTINCT cm.club_id
      FROM public.club_members cm
     WHERE cm.user_id = v_actor
       AND cm.club_id = p_club_id
       AND cm.role IN ('owner', 'co_owner', 'admin')
       AND (cm.status IN ('active', 'approved') OR cm.status IS NULL)
  ),
  staff_targets AS MATERIALIZED (
    SELECT DISTINCT cm.user_id AS uid
      FROM public.club_members cm
     WHERE cm.club_id IN (SELECT sc.club_id FROM staff_clubs sc)
       AND (cm.status IN ('active', 'approved') OR cm.status IS NULL)
  ),
  viewer_agent AS MATERIALIZED (
    SELECT EXISTS (
      SELECT 1
        FROM public.club_members cm
       WHERE cm.user_id = v_actor
         AND cm.club_id = p_club_id
         AND cm.role IN ('super_agent', 'agent', 'sub_agent')
         AND (cm.status IN ('active', 'approved') OR cm.status IS NULL)
    ) AS yes
  ),
  access AS MATERIALIZED (
    SELECT b.m_user_id AS uid,
           (
             v_service OR v_platform_admin OR v_union_staff
             OR st.uid IS NOT NULL
             OR vt.uid IS NOT NULL
             OR (b.m_user_id = v_actor AND va.yes)
           ) AS sensitive,
           (vt.uid IS NOT NULL) AS is_downline
      FROM base b
      CROSS JOIN viewer_agent va
      LEFT JOIN staff_targets st ON st.uid = b.m_user_id
      LEFT JOIN viewer_tree vt ON vt.uid = b.m_user_id
  ),
  seated AS MATERIALIZED (
    SELECT DISTINCT live.uid
      FROM (
        SELECT ts.user_id AS uid
          FROM public.table_seats ts
          JOIN public.tables t ON t.id = ts.table_id
         WHERE ts.left_at IS NULL AND ts.user_id IS NOT NULL
           AND ts.club_id = p_club_id
           AND t.status IN ('waiting', 'running')
        UNION
        SELECT ts.user_id AS uid
          FROM public.tables t
          JOIN public.table_seats ts ON ts.table_id = t.id
         WHERE ts.left_at IS NULL AND ts.user_id IS NOT NULL
           AND t.club_id = p_club_id
           AND t.status IN ('waiting', 'running')
      ) live
  ),
  member_wallets AS MATERIALIZED (
    SELECT cm.user_id AS uid,
           sum(coalesce(cm.chip_balance, 0)) AS player_total,
           sum(coalesce(cm.promo_balance, 0)) AS member_promo_total
      FROM public.club_members cm
      JOIN base b ON b.m_user_id = cm.user_id
      JOIN access ac ON ac.uid = cm.user_id AND ac.sensitive
     WHERE cm.club_id = p_club_id
       AND (cm.status IN ('active', 'approved') OR cm.status IS NULL)
     GROUP BY cm.user_id
  ),
  agent_wallets AS MATERIALIZED (
    SELECT a.user_id AS uid,
           sum(coalesce(a.agent_wallet_balance, 0)) AS agent_total,
           sum(coalesce(a.promo_wallet_balance, 0)) AS agent_promo_total
      FROM public.agents a
      JOIN base b ON b.m_user_id = a.user_id
      JOIN access ac ON ac.uid = a.user_id AND ac.sensitive
     WHERE a.club_id = p_club_id
       AND coalesce(a.status, 'active') = 'active'
     GROUP BY a.user_id
  ),
  fees AS MATERIALIZED (
    SELECT coalesce(lf.user_id, h.user_id) AS uid,
           coalesce(lf.total_fees, 0) AS fee_total,
           coalesce(h.hands, 0) AS hand_total
      FROM public.ca_club_member_fee_totals(p_club_id) lf
      FULL JOIN (
        SELECT r.user_id, sum(r.hands)::bigint AS hands
          FROM public.ca_stats_member_record_daily_facts r
         WHERE r.club_id = p_club_id
           AND r.accounting_cutoff IS NOT DISTINCT FROM (SELECT public.fn_ca_launch_accounting_cutoff('club',p_club_id))
         GROUP BY r.user_id
      ) h ON h.user_id = lf.user_id
      JOIN access ac ON ac.uid = coalesce(lf.user_id, h.user_id) AND ac.sensitive
  ),
  downline_fee_totals AS MATERIALIZED (
    SELECT c.root AS uid, sum(f.fee_total) AS fee_total
      FROM closure c
      JOIN fees f ON f.uid = c.descendant
     GROUP BY c.root
  )
  SELECT
    b.m_user_id,
    b.m_club_id,
    b.m_club_id,
    cl.name::text,
    pr.player_number::text,
    coalesce(nullif(btrim(pr.alias), ''), nullif(btrim(b.m_display_name), ''),
             nullif(btrim(public.fn_arena_name(pr.alias, pr.username, pr.display_name, pr.first_name, pr.last_name, pr.full_name)), ''), pr.username)::text,
    coalesce(pr.username, '')::text,
    coalesce(nullif(btrim(public.fn_arena_name(pr.alias, pr.username, pr.display_name, pr.first_name, pr.last_name, pr.full_name)), ''), pr.username)::text,
    coalesce(nullif(pr.arena_avatar_url, ''), pr.avatar_url)::text,
    b.m_role::text,
    b.m_rank,
    (s.uid IS NOT NULL)
      OR (coalesce(pr.is_online, false) AND pr.last_seen > now() - interval '5 minutes'),
    (s.uid IS NOT NULL),
    CASE WHEN ac.sensitive THEN coalesce(b.m_chip_balance, 0) END,
    CASE WHEN ac.sensitive THEN coalesce(mw.player_total, 0) END,
    CASE WHEN ac.sensitive THEN coalesce(aw.agent_total, 0) END,
    CASE WHEN ac.sensitive
         THEN coalesce(mw.member_promo_total, 0) + coalesce(aw.agent_promo_total, 0) END,
    CASE WHEN ac.sensitive THEN round(coalesce(f.fee_total, 0), 2) END,
    CASE WHEN ac.sensitive THEN round(coalesce(df.fee_total, 0), 2) END,
    CASE WHEN ac.sensitive THEN coalesce(f.hand_total, 0)::bigint END,
    CASE WHEN ac.sensitive THEN coalesce(d.direct_count, 0) END,
    CASE WHEN ac.sensitive THEN coalesce(d.total_count, 0) END,
    CASE WHEN ac.sensitive AND public.fn_ca_listed_player(b.m_agent_id) THEN b.m_agent_id END,
    CASE WHEN ac.sensitive THEN up.upline_name END,
    b.m_joined_at,
    CASE WHEN ac.sensitive
         THEN greatest(pr.last_login, pr.last_seen, b.m_last_active_at) END,
    CASE WHEN ac.sensitive THEN b.m_nickname::text END,
    CASE WHEN ac.sensitive THEN b.m_notes::text END,
    ac.sensitive,
    ac.sensitive,
    ac.is_downline
  FROM base b
  JOIN access ac ON ac.uid = b.m_user_id
  LEFT JOIN public.profiles pr ON pr.id = b.m_user_id
  LEFT JOIN public.clubs cl ON cl.id = b.m_club_id
  LEFT JOIN seated s ON s.uid = b.m_user_id
  LEFT JOIN member_wallets mw ON mw.uid = b.m_user_id
  LEFT JOIN agent_wallets aw ON aw.uid = b.m_user_id
  LEFT JOIN fees f ON f.uid = b.m_user_id
  LEFT JOIN downlines d ON d.uid = b.m_user_id
  LEFT JOIN downline_fee_totals df ON df.uid = b.m_user_id
  LEFT JOIN LATERAL (
    SELECT coalesce(nullif(btrim(u.alias), ''), nullif(btrim(public.fn_arena_name(u.alias, u.username, u.display_name, u.first_name, u.last_name, u.full_name)), ''), u.username)::text AS upline_name
      FROM public.profiles u
     WHERE u.id = b.m_agent_id
       AND u.status IS DISTINCT FROM 'deleted' AND public.fn_ca_listed_player(u.id)
  ) up ON true
  WHERE pr.status IS DISTINCT FROM 'deleted';
END;
$function$;
CREATE OR REPLACE FUNCTION public.ca_club_members_summary(p_club_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_sees_certification boolean := public.ca_viewer_sees_certification_identities();
  v_scope uuid[];
  v_service boolean := coalesce(auth.role(), 'service_role') = 'service_role';
  v_platform_admin boolean := false;
  v_union_staff boolean := false;
  v_viewer_role text := 'player';
  v_has_agent_scope boolean := false;
  v_has_staff_scope boolean := false;
  v_can_export boolean := false;
  v_out jsonb;
  v_downline_scope boolean := false;
  v_downline_members uuid[];
BEGIN
  v_scope := public.fn_club_scope_ids(p_club_id);
  IF v_scope IS NULL OR array_length(v_scope, 1) IS NULL THEN
    RETURN NULL;
  END IF;

  IF NOT v_service AND v_actor IS NOT NULL THEN
    SELECT coalesce(p.is_admin, false)
      INTO v_platform_admin FROM public.profiles p WHERE p.id = v_actor;
    v_platform_admin := coalesce(v_platform_admin, false);
    v_union_staff := coalesce(public.fn_is_union_overseer(p_club_id, v_actor), false);
  END IF;

  IF NOT v_service AND NOT v_platform_admin AND NOT v_union_staff THEN
    SELECT cm.role
      INTO v_viewer_role
      FROM public.club_members cm
     WHERE cm.user_id = v_actor
       AND cm.club_id = p_club_id
       AND (cm.status IN ('active', 'approved') OR cm.status IS NULL)
     ORDER BY public.fn_club_role_rank(cm.role) DESC
     LIMIT 1;
    IF v_viewer_role IS NULL THEN
      RETURN NULL;
    END IF;
  ELSIF v_platform_admin OR v_union_staff OR v_service THEN
    v_viewer_role := 'owner';
  END IF;

  SELECT EXISTS (
           SELECT 1 FROM public.club_members cm
            WHERE cm.user_id = v_actor AND cm.club_id = p_club_id
              AND cm.role IN ('super_agent', 'agent', 'sub_agent')
              AND (cm.status IN ('active', 'approved') OR cm.status IS NULL)
         ),
         EXISTS (
           SELECT 1 FROM public.club_members cm
            WHERE cm.user_id = v_actor AND cm.club_id = p_club_id
              AND cm.role IN ('owner', 'co_owner', 'admin')
              AND (cm.status IN ('active', 'approved') OR cm.status IS NULL)
         )
    INTO v_has_agent_scope, v_has_staff_scope;

  v_can_export := v_service OR v_platform_admin OR v_union_staff OR EXISTS (
    SELECT 1 FROM public.club_members cm
     WHERE cm.user_id = v_actor AND cm.club_id = p_club_id
       AND cm.role IN ('owner', 'co_owner', 'admin')
       AND (cm.status IN ('active', 'approved') OR cm.status IS NULL)
  );

  v_downline_scope := coalesce(public.fn_club_cashier_scope(p_club_id), 'none') = 'downline';
  IF v_downline_scope THEN
    v_downline_members := public.fn_club_viewer_downline_member_ids(p_club_id);
  END IF;

  WITH base AS MATERIALIZED (
    -- THIS club, as ca_club_roster_rows counts it since 2026-09-01. The
    -- scope above still decides who the VIEWER is; it no longer decides
    -- what is counted.
    SELECT DISTINCT ON (cm.user_id)
           cm.user_id, cm.role, public.fn_club_role_rank(cm.role) AS role_rank,
           cm.updated_at
      FROM public.club_members cm
     WHERE cm.club_id = p_club_id
       AND (cm.status IN ('active', 'approved') OR cm.status IS NULL)
       AND (v_sees_certification OR NOT public.ca_is_reserved_certification_identity(cm.user_id)) AND public.fn_ca_listed_player(cm.user_id)
       AND (NOT v_downline_scope
            OR cm.user_id = ANY(v_downline_members))
     ORDER BY cm.user_id, public.fn_club_role_rank(cm.role) DESC, cm.joined_at ASC
  ), seated AS MATERIALIZED (
    SELECT DISTINCT live.user_id
      FROM (
        SELECT ts.user_id
          FROM public.table_seats ts
          JOIN public.tables t ON t.id = ts.table_id
         WHERE ts.left_at IS NULL AND ts.user_id IS NOT NULL
           AND ts.club_id = p_club_id
           AND t.status IN ('waiting', 'running')
        UNION
        SELECT ts.user_id
          FROM public.tables t
          JOIN public.table_seats ts ON ts.table_id = t.id
         WHERE ts.left_at IS NULL AND ts.user_id IS NOT NULL
           AND t.club_id = p_club_id
           AND t.status IN ('waiting', 'running')
      ) live
  )
  SELECT jsonb_build_object(
    'viewer_role', coalesce(v_viewer_role, 'player'),
    'capabilities', jsonb_build_object(
      'can_view_financials', v_service OR v_platform_admin OR v_union_staff
                              OR v_has_staff_scope OR v_has_agent_scope,
      'can_export', v_can_export,
      'can_manage_members', v_service OR v_platform_admin OR v_union_staff OR v_has_staff_scope,
      'can_view_notes', v_service OR v_platform_admin OR v_union_staff
                        OR v_has_staff_scope OR v_has_agent_scope
    ),
    'counts', jsonb_build_object(
      'total', count(*),
      'online', count(*) FILTER (
        WHERE s.user_id IS NOT NULL
           OR (coalesce(pr.is_online, false) AND pr.last_seen > now() - interval '5 minutes')
      ),
      'seated', count(*) FILTER (WHERE s.user_id IS NOT NULL),
      'agents', count(*) FILTER (WHERE b.role IN ('super_agent', 'agent', 'sub_agent')),
      'admins', count(*) FILTER (WHERE b.role IN ('owner', 'co_owner', 'admin'))
    ),
    'data_version', max(b.updated_at),
    'page_size', 80
  ) INTO v_out
  FROM base b
  LEFT JOIN seated s ON s.user_id = b.user_id
  LEFT JOIN public.profiles pr ON pr.id = b.user_id
  WHERE pr.status IS DISTINCT FROM 'deleted';

  RETURN v_out;
END;
$function$;

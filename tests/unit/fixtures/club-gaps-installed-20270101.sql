-- The installed functions, read from production on January 1, 2027.
CREATE OR REPLACE FUNCTION public.ca_promo_vault_grant(p_club_id uuid, p_item_key text, p_recipient_user_id uuid, p_quantity integer, p_note text DEFAULT NULL::text, p_op_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_scope     uuid[];
  v_held      int;
  v_qty       int;
  v_remaining int;
  v_del       record;
  v_prior     record;
  v_purchase  uuid;
  v_expires   timestamptz;
BEGIN
  -- A dead session moves no money and changes no role (20261211015845).
  IF NOT public.fn_caller_session_is_live() THEN
    RAISE EXCEPTION 'SESSION_REVOKED: this session is signed out - sign in again' USING ERRCODE = '28000';
  END IF;
  IF auth.uid() IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'You Must Be Signed In To Send Items.');
  END IF;

  IF NOT public.fn_promo_vault_can_manage(p_club_id) THEN
    RETURN jsonb_build_object(
      'success', false,
      'error', 'Only An Owner, Co-Owner Or Admin Can Send From This Vault.'
    );
  END IF;

  -- A REPEAT UNDER THE SAME KEY REPLAYS. Checked before anything is read for
  -- update, so a retry costs nothing and cannot send twice.
  IF p_op_id IS NOT NULL THEN
    SELECT r.id, r.item_key, r.quantity, r.recipient_user_id, r.delivered_ref
      INTO v_prior
      FROM public.promo_vault_records r
     WHERE r.club_id = p_club_id AND r.op_id = p_op_id;
    IF FOUND THEN
      RETURN jsonb_build_object(
        'success', true, 'error', NULL, 'replayed', true,
        'record_id', v_prior.id, 'item_key', v_prior.item_key,
        'quantity', v_prior.quantity, 'delivered_ref', v_prior.delivered_ref,
        'remaining', (SELECT quantity FROM public.promo_vault_inventory
                       WHERE club_id = p_club_id AND item_key = v_prior.item_key));
    END IF;
  END IF;

  v_qty := coalesce(p_quantity, 0);
  IF v_qty <= 0 THEN
    RETURN jsonb_build_object('success', false, 'error', 'Choose At Least One Item To Send.');
  END IF;
  IF v_qty > 999 THEN
    RETURN jsonb_build_object('success', false, 'error', 'You Can Send At Most 999 At A Time.');
  END IF;

  IF p_recipient_user_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Choose A Player To Send This To.');
  END IF;

  -- CAN THIS ITEM REACH A PLAYER AT ALL? Asked BEFORE the stock is touched, so
  -- a refusal leaves the shelf exactly as it was.
  SELECT * INTO v_del FROM public.fn_promo_vault_delivery_for(p_item_key);
  IF v_del.why_not IS NOT NULL THEN
    RETURN jsonb_build_object('success', false, 'error', v_del.why_not, 'undeliverable', true);
  END IF;

  v_scope := public.fn_club_scope_ids(p_club_id);
  IF NOT EXISTS (
    SELECT 1 FROM public.club_members cm
    WHERE cm.user_id = p_recipient_user_id
      AND cm.club_id = ANY(v_scope)
      AND coalesce(cm.status, 'approved') NOT IN ('banned', 'rejected', 'left')
  ) THEN
    RETURN jsonb_build_object(
      'success', false,
      'error', 'That Player Is Not A Member Of This Club Or Union.'
    );
  END IF;

  SELECT quantity INTO v_held
  FROM public.promo_vault_inventory
  WHERE club_id = p_club_id AND item_key = p_item_key
  FOR UPDATE;

  IF NOT FOUND OR coalesce(v_held, 0) < v_qty THEN
    RETURN jsonb_build_object(
      'success', false,
      'error', format(
        'Not Enough In The Vault. You Hold %s Of This Item.',
        coalesce(v_held, 0)::text
      ),
      'remaining', coalesce(v_held, 0)
    );
  END IF;

  UPDATE public.promo_vault_inventory
  SET quantity = quantity - v_qty,
      updated_at = now()
  WHERE club_id = p_club_id AND item_key = p_item_key
  RETURNING quantity INTO v_remaining;

  -- THE DELIVERY. One row per grant, carrying the whole pack, in the same
  -- transaction as the decrement - so the stock and the entitlement move
  -- together or neither moves.
  IF v_del.duration_days IS NOT NULL THEN
    v_expires := now() + make_interval(days => v_del.duration_days);
  END IF;

  INSERT INTO public.feature_purchases
    (user_id, feature, cost, usage_type, uses_remaining, expires_at)
  VALUES
    (p_recipient_user_id, v_del.feature, 0, 'per_use',
     v_del.uses_per_unit * v_qty, v_expires)
  RETURNING id INTO v_purchase;

  INSERT INTO public.promo_vault_records
    (club_id, item_key, action, quantity, diamonds_spent, actor_user_id,
     recipient_user_id, note, op_id, delivered_ref)
  VALUES
    (p_club_id, p_item_key, 'grant', v_qty, 0, auth.uid(),
     p_recipient_user_id, nullif(btrim(p_note), ''), p_op_id, v_purchase);

  RETURN jsonb_build_object(
    'success', true, 'error', NULL, 'replayed', false,
    'remaining', v_remaining,
    'delivered_ref', v_purchase,
    'delivered_feature', v_del.feature,
    'delivered_uses', v_del.uses_per_unit * v_qty,
    'expires_at', v_expires);
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_cash_effective_buyin(p_table_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_min numeric; v_max numeric; v_bb numeric; v_floor numeric; v_eff numeric;
  v_barred_secs integer;
  v_scope text;
  v_floor_expires_at timestamptz;
  v_floor_remaining_secs integer;
BEGIN
  SELECT t.min_buy_in, t.max_buy_in, t.big_blind INTO v_min, v_max, v_bb
    FROM public.tables t WHERE t.id = p_table_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'table_not_found');
  END IF;
  IF COALESCE(v_min, 0) <= 0 THEN v_min := COALESCE(v_bb, 0) * 40; END IF;
  IF COALESCE(v_max, 0) <= 0 THEN v_max := COALESCE(v_bb, 0) * 200; END IF;
  v_eff := v_min;
  IF v_uid IS NOT NULL THEN
    BEGIN
      v_floor := public.fn_cash_rejoin_floor(v_uid, p_table_id);
    EXCEPTION WHEN check_violation THEN
      IF SQLERRM LIKE 'VPIP_BARRED:%' THEN
        v_barred_secs := nullif(regexp_replace(SQLERRM, '^VPIP_BARRED:', ''), '')::integer;
      ELSE
        RAISE;
      END IF;
    END;
    IF v_floor IS NOT NULL THEN
      v_eff := GREATEST(v_min, v_floor);
      v_max := GREATEST(v_max, v_eff);
      IF v_eff > v_min THEN
        v_scope := public.fn_cash_game_scope_of_table(p_table_id);
        IF v_scope IS NOT NULL THEN
          SELECT max(c.expires_at) INTO v_floor_expires_at
            FROM public.cash_rejoin_constraints c
           WHERE c.player_id = v_uid
             AND c.game_scope = v_scope
             AND c.expires_at > now()
             AND c.required_stack > v_min;
          IF v_floor_expires_at IS NOT NULL THEN
            v_floor_remaining_secs := GREATEST(0, ceil(extract(epoch FROM (v_floor_expires_at - now())))::integer);
          END IF;
        END IF;
      END IF;
    END IF;
  END IF;
  RETURN jsonb_build_object(
    'ok', true,
    'min', v_eff,
    'max', v_max,
    'table_min', v_min,
    'floor_applied', v_floor IS NOT NULL AND v_eff > v_min,
    'barred_seconds', v_barred_secs,
    'floor_expires_at', v_floor_expires_at,
    'floor_remaining_seconds', v_floor_remaining_secs
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_cash_vpip_status(p_table_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid     uuid := auth.uid();
  v_pol     record;
  v_joined  timestamptz;
  v_since   timestamptz;
  v_hands   integer;
  v_vpip    numeric;
  v_warn_at timestamptz;
  v_warn_gr integer;
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_signed_in');
  END IF;

  SELECT * INTO v_pol FROM public.fn_nit_policy(p_table_id);
  IF v_pol.nit_on IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'table_not_found');
  END IF;

  SELECT ts.joined_at INTO v_joined
    FROM public.table_seats ts
   WHERE ts.table_id = p_table_id AND ts.user_id = v_uid AND ts.left_at IS NULL
   ORDER BY ts.joined_at DESC NULLS LAST
   LIMIT 1;
  IF v_joined IS NULL THEN
    RETURN jsonb_build_object(
      'ok', true, 'seated', false,
      'nit_game', v_pol.nit_on,
      'required', CASE WHEN v_pol.nit_on THEN v_pol.floor_pct ELSE 0 END,
      'window', v_pol.window_hands, 'rolling', v_pol.rolling);
  END IF;

  v_since := v_joined;
  IF v_pol.game_id IS NOT NULL THEN
    v_since := public.fn_nit_sitting_since(v_pol.game_id, v_uid, v_joined);
  END IF;

  SELECT s.hands, s.vpip INTO v_hands, v_vpip
    FROM public.fn_nit_sample(p_table_id, v_pol.game_id, v_uid, v_since,
                              v_pol.rolling, v_pol.window_hands) s;

  SELECT w.warned_at, w.grace_hands INTO v_warn_at, v_warn_gr
    FROM public.ca_nit_warnings w
   WHERE coalesce(w.game_id, w.table_id) = coalesce(v_pol.game_id, p_table_id)
     AND w.user_id = v_uid
     AND w.cleared_at IS NULL
   LIMIT 1;

  RETURN jsonb_build_object(
    'ok', true, 'seated', true,
    'nit_game', v_pol.nit_on,
    'required', CASE WHEN v_pol.nit_on THEN v_pol.floor_pct ELSE 0 END,
    'window', v_pol.window_hands,
    'rolling', v_pol.rolling,
    'hands', v_hands,
    'vpip', v_vpip,
    'since', v_since,
    'warned', v_warn_at IS NOT NULL,
    'grace_hands', v_pol.grace_hands,
    'grace_remaining', CASE
      WHEN v_warn_at IS NULL THEN NULL
      ELSE GREATEST(v_warn_gr
             - public.fn_nit_hands_since(p_table_id, v_pol.game_id, v_uid, v_warn_at), 0)
      END);
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_get_club_entry_message(p_club_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_uid       uuid := auth.uid();
  v_message   text;
  v_revision  bigint;
  v_updated   timestamptz;
  v_dismissed bigint;
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_authenticated');
  END IF;

  SELECT c.lobby_message, c.message_revision, c.lobby_message_updated_at
    INTO v_message, v_revision, v_updated
    FROM public.clubs c WHERE c.id = p_club_id;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'club_not_found');
  END IF;

  SELECT d.dismissed_revision INTO v_dismissed
    FROM public.club_message_dismissals d
   WHERE d.user_id = v_uid AND d.club_id = p_club_id;

  RETURN jsonb_build_object(
    'ok', true,
    'message', v_message,
    'revision', COALESCE(v_revision, 0),
    'updated_at', v_updated,
    'dismissed_revision', v_dismissed,
    -- One rule: there is a message, and this person has not retired THIS
    -- revision of it. Which door the text came through is not the player's
    -- concern, and 20260904012413 proved that making it their concern
    -- silences clubs by accident.
    'should_show', v_message IS NOT NULL
                   AND btrim(v_message) <> ''
                   AND (v_dismissed IS NULL OR v_dismissed < COALESCE(v_revision, 0)),
    -- The server knows about union ownership; the lobby page does not. Say so
    -- here rather than making the client guess and hide the editor.
    'can_manage', public.fn_can_manage_club_message(p_club_id, v_uid)
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_global_leaderboard_period(p_metric text DEFAULT 'profit'::text, p_period text DEFAULT 'weekly'::text, p_limit integer DEFAULT 50, p_offset integer DEFAULT 0)
 RETURNS TABLE(user_id uuid, hands_played numeric, total_winnings numeric, total_losses numeric, tournaments_won numeric, total_rake numeric, sum_big_blind numeric, rank_change integer, qualified boolean, rank integer, total_ranked integer, baseline_date date)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_period_start date;
  v_baseline date;
  v_prev_end date;
  v_min_hands integer := 20;
  v_is_all_time boolean := p_period = 'all_time';
BEGIN
  SELECT bounds.start_date INTO v_period_start
    FROM public.fn_leaderboard_period_window(p_period, 0) bounds;

  IF NOT v_is_all_time THEN
    SELECT max(snapshot_date) INTO v_baseline
      FROM public.player_stats_snapshots WHERE snapshot_date <= v_period_start;
    IF v_baseline IS NULL THEN
      SELECT min(snapshot_date) INTO v_baseline FROM public.player_stats_snapshots;
    END IF;
  END IF;
  SELECT max(snapshot_date) INTO v_prev_end
    FROM public.player_stats_snapshots
   WHERE snapshot_date <= (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date - 1;
  RETURN QUERY
  WITH cur_ps AS (
    SELECT ps.user_id AS uid, SUM(ps.hands_dealt)::numeric AS s_hands,
           SUM(ps.total_winnings) AS s_win, SUM(ps.total_losses) AS s_loss,
           SUM(ps.tournaments_won)::numeric AS s_twon, SUM(ps.total_rake) AS s_rake,
           SUM(ps.sum_big_blind) AS s_bb
      FROM public.player_stats ps GROUP BY ps.user_id
  ),
  snap AS (
    SELECT s.user_id AS uid, s.snapshot_date AS d, SUM(s.hands_dealt)::numeric AS s_hands,
           SUM(s.total_winnings) AS s_win, SUM(s.total_losses) AS s_loss,
           SUM(s.tournaments_won)::numeric AS s_twon, SUM(s.total_rake) AS s_rake,
           SUM(s.sum_big_blind) AS s_bb
      FROM public.player_stats_snapshots s
     WHERE s.snapshot_date IN (v_baseline, v_prev_end)
     GROUP BY s.user_id, s.snapshot_date
  ),
  cur AS (
    SELECT c.uid,
           (CASE WHEN v_is_all_time THEN c.s_hands ELSE GREATEST(c.s_hands-COALESCE(b.s_hands,0),0) END) AS d_hands,
           (CASE WHEN v_is_all_time THEN c.s_win ELSE c.s_win-COALESCE(b.s_win,0) END) AS d_win,
           (CASE WHEN v_is_all_time THEN c.s_loss ELSE c.s_loss-COALESCE(b.s_loss,0) END) AS d_loss,
           (CASE WHEN v_is_all_time THEN c.s_twon ELSE GREATEST(c.s_twon-COALESCE(b.s_twon,0),0) END) AS d_twon,
           (CASE WHEN v_is_all_time THEN c.s_rake ELSE GREATEST(c.s_rake-COALESCE(b.s_rake,0),0) END) AS d_rake,
           (CASE WHEN v_is_all_time THEN c.s_bb ELSE GREATEST(c.s_bb-COALESCE(b.s_bb,0),0) END) AS d_bb,
           (CASE WHEN pe.uid IS NULL OR (NOT v_is_all_time AND v_prev_end<=v_baseline) THEN NULL ELSE GREATEST(pe.s_hands-COALESCE(b.s_hands,0),0) END) AS p_hands,
           (CASE WHEN pe.uid IS NULL OR (NOT v_is_all_time AND v_prev_end<=v_baseline) THEN NULL ELSE pe.s_win-COALESCE(b.s_win,0) END) AS p_win,
           (CASE WHEN pe.uid IS NULL OR (NOT v_is_all_time AND v_prev_end<=v_baseline) THEN NULL ELSE pe.s_loss-COALESCE(b.s_loss,0) END) AS p_loss,
           (CASE WHEN pe.uid IS NULL OR (NOT v_is_all_time AND v_prev_end<=v_baseline) THEN NULL ELSE GREATEST(pe.s_twon-COALESCE(b.s_twon,0),0) END) AS p_twon,
           (CASE WHEN pe.uid IS NULL OR (NOT v_is_all_time AND v_prev_end<=v_baseline) THEN NULL ELSE GREATEST(pe.s_bb-COALESCE(b.s_bb,0),0) END) AS p_bb
      FROM cur_ps c
      LEFT JOIN snap b ON NOT v_is_all_time AND b.uid=c.uid AND b.d=v_baseline
      LEFT JOIN snap pe ON pe.uid=c.uid AND pe.d=v_prev_end
    UNION ALL
    -- Tournament hands count in Hands Played, and in no other metric.
    SELECT th.user_id,th.hands,0::numeric,0::numeric,0::numeric,0::numeric,0::numeric,
           CASE WHEN v_is_all_time OR v_prev_end>v_baseline THEN pt.hands END,NULL::numeric,NULL::numeric,NULL::numeric,NULL::numeric
      FROM smarter_private.fn_leaderboard_tournament_hands(NULL::uuid,CASE WHEN NOT v_is_all_time THEN v_period_start END,NULL::date) th
      LEFT JOIN smarter_private.fn_leaderboard_tournament_hands(NULL::uuid,CASE WHEN NOT v_is_all_time THEN v_period_start END,v_prev_end) pt ON pt.user_id=th.user_id
     WHERE p_metric='hands_played'
  ),
  scored AS MATERIALIZED (
    SELECT c.*,
           (CASE p_metric
              WHEN 'hands_played' THEN c.d_hands
              WHEN 'tournaments_won' THEN c.d_twon
              WHEN 'roi' THEN CASE WHEN c.d_loss>0 AND c.d_hands>=v_min_hands THEN (c.d_win-c.d_loss)/c.d_loss END
              WHEN 'bb100' THEN CASE WHEN c.d_bb>0 AND c.d_hands>=v_min_hands THEN 100*(c.d_win-c.d_loss)/c.d_bb END
              ELSE c.d_win-c.d_loss END) AS score,
           (CASE p_metric
              WHEN 'hands_played' THEN c.p_hands
              WHEN 'tournaments_won' THEN c.p_twon
              WHEN 'roi' THEN CASE WHEN c.p_loss>0 AND c.p_hands>=v_min_hands THEN (c.p_win-c.p_loss)/c.p_loss END
              WHEN 'bb100' THEN CASE WHEN c.p_bb>0 AND c.p_hands>=v_min_hands THEN 100*(c.p_win-c.p_loss)/c.p_bb END
              ELSE c.p_win-c.p_loss END) AS prev_score
      FROM (SELECT g.uid,sum(g.d_hands) AS d_hands,sum(g.d_win) AS d_win,sum(g.d_loss) AS d_loss,
                   sum(g.d_twon) AS d_twon,sum(g.d_rake) AS d_rake,sum(g.d_bb) AS d_bb,
                   sum(g.p_hands) AS p_hands,sum(g.p_win) AS p_win,sum(g.p_loss) AS p_loss,
                   sum(g.p_twon) AS p_twon,sum(g.p_bb) AS p_bb
              FROM cur g GROUP BY g.uid) c
  ),
  ranked AS (
    SELECT s.*,
           row_number() OVER (ORDER BY s.score DESC NULLS LAST, s.uid) AS rn_now,
           rank() OVER (ORDER BY s.score DESC NULLS LAST) AS rk_now,
           count(*) OVER () AS total_active,
           CASE WHEN s.prev_score IS NULL THEN NULL
                ELSE rank() OVER (ORDER BY s.prev_score DESC NULLS LAST) END AS rk_old
      FROM scored s
     WHERE s.score IS NOT NULL AND smarter_private.fn_ca_listed_player(s.uid)
       AND (s.d_hands > 0 OR s.d_twon > 0 OR s.d_win <> 0 OR s.d_loss <> 0)
  )
  SELECT r.uid, r.d_hands, r.d_win, r.d_loss, r.d_twon, r.d_rake, r.d_bb,
         COALESCE((r.rk_old-r.rk_now)::integer,0),
         (p_metric NOT IN ('roi','bb100') OR
          (r.d_hands>=v_min_hands AND (CASE WHEN p_metric='roi' THEN r.d_loss ELSE r.d_bb END)>0)),
         r.rk_now::integer, r.total_active::integer, v_baseline
    FROM ranked r
   ORDER BY r.rn_now
   LIMIT p_limit OFFSET GREATEST(COALESCE(p_offset,0),0);
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_global_leaderboard_by_dates(p_metric text DEFAULT 'profit'::text, p_start_date date DEFAULT NULL::date, p_end_date date DEFAULT NULL::date, p_limit integer DEFAULT 50, p_offset integer DEFAULT 0)
 RETURNS TABLE(user_id uuid, hands_played numeric, total_winnings numeric, total_losses numeric, tournaments_won numeric, total_rake numeric, sum_big_blind numeric, rank_change integer, qualified boolean, rank integer, total_ranked integer, baseline_date date)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_today date := (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date;
  v_start date := COALESCE(p_start_date, v_today - 7);
  v_end date := COALESCE(p_end_date, v_today);
  v_span integer;
  v_baseline date;
  v_end_snap date;
  v_prev_start date;
  v_use_live boolean;
  v_min_hands integer := 20;
BEGIN
  IF v_end < v_start THEN
    RAISE EXCEPTION 'end date % precedes start date %', v_end, v_start
      USING ERRCODE = '22023';
  END IF;
  v_span := GREATEST(v_end - v_start, 1);

  SELECT max(snapshot_date) INTO v_baseline
    FROM public.player_stats_snapshots
   WHERE snapshot_date <= v_start;

  v_use_live := (v_end > v_today);
  IF NOT v_use_live THEN
    SELECT max(snapshot_date) INTO v_end_snap
      FROM public.player_stats_snapshots
     WHERE snapshot_date <= v_end;
    IF v_end_snap IS NULL OR (v_baseline IS NOT NULL AND v_end_snap <= v_baseline) THEN
      RETURN;
    END IF;
  END IF;

  SELECT max(snapshot_date) INTO v_prev_start
    FROM public.player_stats_snapshots
   WHERE snapshot_date <= v_start - v_span;

  RETURN QUERY
  WITH end_s AS (
    SELECT ps.user_id AS uid, SUM(ps.hands_dealt)::numeric AS h,
           SUM(ps.total_winnings) AS w, SUM(ps.total_losses) AS l,
           SUM(ps.tournaments_won)::numeric AS t, SUM(ps.total_rake) AS rk,
           SUM(ps.sum_big_blind) AS bb
      FROM public.player_stats ps
     WHERE v_use_live
     GROUP BY ps.user_id
    UNION ALL
    SELECT s.user_id, SUM(s.hands_dealt)::numeric, SUM(s.total_winnings),
           SUM(s.total_losses), SUM(s.tournaments_won)::numeric,
           SUM(s.total_rake), SUM(s.sum_big_blind)
      FROM public.player_stats_snapshots s
     WHERE NOT v_use_live AND s.snapshot_date = v_end_snap
     GROUP BY s.user_id
  ),
  base_s AS (
    SELECT s.user_id AS uid, SUM(s.hands_dealt)::numeric AS h,
           SUM(s.total_winnings) AS w, SUM(s.total_losses) AS l,
           SUM(s.tournaments_won)::numeric AS t, SUM(s.total_rake) AS rk,
           SUM(s.sum_big_blind) AS bb
      FROM public.player_stats_snapshots s
     WHERE v_baseline IS NOT NULL AND s.snapshot_date = v_baseline
     GROUP BY s.user_id
  ),
  prev_s AS (
    SELECT s.user_id AS uid, SUM(s.hands_dealt)::numeric AS h,
           SUM(s.total_winnings) AS w, SUM(s.total_losses) AS l,
           SUM(s.tournaments_won)::numeric AS t, SUM(s.sum_big_blind) AS bb
      FROM public.player_stats_snapshots s
     WHERE v_prev_start IS NOT NULL AND s.snapshot_date = v_prev_start
     GROUP BY s.user_id
  ),
  cur AS (
    SELECT e.uid,
           GREATEST(e.h - COALESCE(b.h, 0), 0) AS d_hands,
           e.w - COALESCE(b.w, 0) AS d_win,
           e.l - COALESCE(b.l, 0) AS d_loss,
           GREATEST(e.t - COALESCE(b.t, 0), 0) AS d_twon,
           GREATEST(e.rk - COALESCE(b.rk, 0), 0) AS d_rake,
           GREATEST(e.bb - COALESCE(b.bb, 0), 0) AS d_bb,
           CASE WHEN b.uid IS NULL THEN NULL ELSE GREATEST(b.h - COALESCE(p.h, 0), 0) END AS p_hands,
           CASE WHEN b.uid IS NULL THEN NULL ELSE b.w - COALESCE(p.w, 0) END AS p_win,
           CASE WHEN b.uid IS NULL THEN NULL ELSE b.l - COALESCE(p.l, 0) END AS p_loss,
           CASE WHEN b.uid IS NULL THEN NULL ELSE GREATEST(b.t - COALESCE(p.t, 0), 0) END AS p_twon,
           CASE WHEN b.uid IS NULL THEN NULL ELSE GREATEST(b.bb - COALESCE(p.bb, 0), 0) END AS p_bb
      FROM end_s e
      LEFT JOIN base_s b ON b.uid = e.uid
      LEFT JOIN prev_s p ON p.uid = e.uid
    UNION ALL
    -- Tournament hands count in Hands Played, and in no other metric.
    SELECT th.user_id,th.hands,0::numeric,0::numeric,0::numeric,0::numeric,0::numeric,
           CASE WHEN true THEN pt.hands END,NULL::numeric,NULL::numeric,NULL::numeric,NULL::numeric
      FROM smarter_private.fn_leaderboard_tournament_hands(NULL::uuid,v_start,v_end) th
      LEFT JOIN smarter_private.fn_leaderboard_tournament_hands(NULL::uuid,v_start - v_span,v_start) pt ON pt.user_id=th.user_id
     WHERE p_metric='hands_played'
  ),
  scored AS MATERIALIZED (
    SELECT c.*,
           CASE p_metric
             WHEN 'hands_played' THEN c.d_hands
             WHEN 'tournaments_won' THEN c.d_twon
             WHEN 'roi' THEN CASE WHEN c.d_loss > 0 AND c.d_hands >= v_min_hands
                                  THEN (c.d_win-c.d_loss)/c.d_loss END
             WHEN 'bb100' THEN CASE WHEN c.d_bb > 0 AND c.d_hands >= v_min_hands
                                    THEN 100*(c.d_win-c.d_loss)/c.d_bb END
             ELSE c.d_win-c.d_loss
           END AS score,
           CASE p_metric
             WHEN 'hands_played' THEN c.p_hands
             WHEN 'tournaments_won' THEN c.p_twon
             WHEN 'roi' THEN CASE WHEN c.p_loss > 0 AND c.p_hands >= v_min_hands
                                  THEN (c.p_win-c.p_loss)/c.p_loss END
             WHEN 'bb100' THEN CASE WHEN c.p_bb > 0 AND c.p_hands >= v_min_hands
                                    THEN 100*(c.p_win-c.p_loss)/c.p_bb END
             ELSE c.p_win-c.p_loss
           END AS prev_score
      FROM (SELECT g.uid,sum(g.d_hands) AS d_hands,sum(g.d_win) AS d_win,sum(g.d_loss) AS d_loss,
                   sum(g.d_twon) AS d_twon,sum(g.d_rake) AS d_rake,sum(g.d_bb) AS d_bb,
                   sum(g.p_hands) AS p_hands,sum(g.p_win) AS p_win,sum(g.p_loss) AS p_loss,
                   sum(g.p_twon) AS p_twon,sum(g.p_bb) AS p_bb
              FROM cur g GROUP BY g.uid) c
  ),
  ranked AS (
    SELECT s.*,
           row_number() OVER (ORDER BY s.score DESC NULLS LAST, s.uid) AS rn_now,
           rank() OVER (ORDER BY s.score DESC NULLS LAST) AS rk_now,
           count(*) OVER () AS total_active,
           CASE WHEN s.prev_score IS NULL THEN NULL
                ELSE rank() OVER (ORDER BY s.prev_score DESC NULLS LAST) END AS rk_old
      FROM scored s
     WHERE s.score IS NOT NULL AND smarter_private.fn_ca_listed_player(s.uid)
       AND (s.d_hands > 0 OR s.d_twon > 0 OR s.d_win <> 0 OR s.d_loss <> 0)
  )
  SELECT r.uid, r.d_hands, r.d_win, r.d_loss, r.d_twon, r.d_rake, r.d_bb,
         COALESCE((r.rk_old - r.rk_now)::integer, 0),
         (p_metric NOT IN ('roi','bb100') OR
          (r.d_hands >= v_min_hands AND
           (CASE WHEN p_metric='roi' THEN r.d_loss ELSE r.d_bb END) > 0)),
         r.rk_now::integer, r.total_active::integer, v_baseline
    FROM ranked r
   ORDER BY r.rn_now
   LIMIT p_limit OFFSET GREATEST(COALESCE(p_offset,0),0);
END;
$function$;

CREATE OR REPLACE FUNCTION public.ca_promo_vault_grant(p_club_id uuid, p_item_key text, p_recipient_user_id uuid, p_quantity integer, p_note text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT public.ca_promo_vault_grant(p_club_id, p_item_key, p_recipient_user_id,
                                     p_quantity, p_note, NULL::uuid);
$function$;

CREATE OR REPLACE FUNCTION public.fn_user_rank_global_period(p_user_id uuid, p_metric text DEFAULT 'profit'::text, p_period text DEFAULT 'weekly'::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE r record;
BEGIN
  SELECT b.rank, b.total_ranked, b.qualified,
         b.total_winnings, b.total_losses, b.hands_played,
         b.tournaments_won, b.sum_big_blind
    INTO r
    FROM fn_global_leaderboard_period(p_metric, p_period, 1000000, 0) b
   WHERE b.user_id = p_user_id;

  IF r IS NULL THEN RETURN jsonb_build_object('found', false); END IF;

  RETURN jsonb_build_object(
    'found', true,
    'rank',  r.rank,
    'total', r.total_ranked,
    'qualified', r.qualified,
    'value', CASE p_metric
      WHEN 'hands_played'    THEN r.hands_played
      WHEN 'tournaments_won' THEN r.tournaments_won
      WHEN 'roi'   THEN CASE WHEN r.total_losses  > 0
                             THEN round(((r.total_winnings - r.total_losses) / r.total_losses) * 100, 2)
                             ELSE 0 END
      WHEN 'bb100' THEN CASE WHEN r.sum_big_blind > 0
                             THEN round((100 * (r.total_winnings - r.total_losses)) / r.sum_big_blind, 2)
                             ELSE 0 END
      ELSE round(r.total_winnings - r.total_losses, 2)
    END
  );
END; $function$;

CREATE OR REPLACE FUNCTION public.fn_user_rank_global_by_dates(p_user_id uuid, p_metric text DEFAULT 'profit'::text, p_start_date date DEFAULT NULL::date, p_end_date date DEFAULT NULL::date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  r record;
BEGIN
  SELECT b.rank, b.total_ranked, b.qualified, b.total_winnings, b.total_losses,
         b.hands_played, b.tournaments_won, b.sum_big_blind
    INTO r
    FROM public.fn_global_leaderboard_by_dates(
      p_metric, p_start_date, p_end_date, 1000000, 0
    ) b
   WHERE b.user_id = p_user_id;

  IF r IS NULL THEN
    RETURN jsonb_build_object('found', false);
  END IF;

  RETURN jsonb_build_object(
    'found', true, 'rank', r.rank, 'total', r.total_ranked, 'qualified', r.qualified,
    'value', CASE p_metric
      WHEN 'hands_played'    THEN r.hands_played
      WHEN 'tournaments_won' THEN r.tournaments_won
      WHEN 'roi' THEN CASE WHEN r.total_losses > 0
                           THEN round(((r.total_winnings-r.total_losses)/r.total_losses)*100, 2)
                           ELSE 0 END
      WHEN 'bb100' THEN CASE WHEN r.sum_big_blind > 0
                             THEN round((100*(r.total_winnings-r.total_losses))/r.sum_big_blind, 2)
                             ELSE 0 END
      ELSE round(r.total_winnings-r.total_losses, 2)
    END
  );
END;
$function$;


-- 20261221124932_cpu_wave2_hot_indexes_triggers_rpcs_and_work_mem.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch.
--
-- @replaces-md5: public.fn_publish_club_roster(uuid)=51efd705ee0cbcf733a4d92d154de2ee
-- @replaces-md5: public.fn_publish_member_record_user(uuid)=0b13c06b5afded0aa4f64f7a32978a35
-- @replaces-md5: public.fn_plo_lightning_post_human_demand()=31cacfcfee59642e06db252773c997e2
-- @replaces-md5: public.fn_get_user_conversations(uuid,uuid)=30f13b0dd7777dd94fb9f363aa8c846f
-- @replaces-md5: public.get_club_home(text)=f196c0d2f9beef3ba98133643822747e
-- @replaces-md5: public.fn_cash_game_lobby(uuid)=84e691e70d43e333b11053473b032aa8
-- @replaces-md5: public.fn_sync_club_staff_notice_group(uuid)=0810395019240e3923360cc46cb6cbc0
-- @replaces-md5: public.sp_prune_hand_history(integer)=40c52238439222276791d28055c610a2
-- @live-proof: COALESCE((SELECT (SELECT count(*) FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND i.indisvalid AND i.indisready AND i.indislive AND c.relname IN ('idx_tables_cluster_id_fk','idx_ca_promo_profit_head_components_gen_fk','idx_ca_promo_profit_tourn_hand_sources_gen_fk','idx_ca_promo_profit_earning_sources_gen_fk','idx_ca_promo_profit_obligation_earnings_gen_fk','idx_ca_promo_profit_event_gens_prior_gen_fk','idx_club_wallet_transactions_actor_id_fk','idx_game_management_events_recipient_id_fk','idx_trivia_tourn_horse_actions_tourn_round','idx_engine_maint_break_log_ended_at','idx_tournaments_bounty_only_pko_watch')) = 11 AND position('ca.member_record_signaled_users' IN pg_get_functiondef(to_regprocedure('public.fn_publish_member_record_user(uuid)'))) > 0 AND position('IF sent ? p_club::text THEN RETURN;' IN pg_get_functiondef(to_regprocedure('public.fn_publish_club_roster(uuid)'))) > 0 AND position('WHERE EXISTS (SELECT 1 FROM active a WHERE a.occupied AND NOT a.human_present)' IN pg_get_functiondef(to_regprocedure('public.fn_plo_lightning_post_human_demand()'))) > 0 AND position('v_caller_is_cert' IN pg_get_functiondef(to_regprocedure('public.fn_get_user_conversations(uuid,uuid)'))) > 0 AND position('cluster_rollup' IN pg_get_functiondef(to_regprocedure('public.get_club_home(text)'))) > 0 AND position('v_front_table_id' IN pg_get_functiondef(to_regprocedure('public.fn_cash_game_lobby(uuid)'))) > 0 AND position('v_owner_id' IN pg_get_functiondef(to_regprocedure('public.fn_sync_club_staff_notice_group(uuid)'))) > 0 AND position('EXISTS (SELECT 1 FROM scanned)' IN pg_get_functiondef(to_regprocedure('public.sp_prune_hand_history(integer)'))) > 0 AND COALESCE((SELECT COALESCE(c.reloptions, ARRAY[]::text[]) @> ARRAY['fillfactor=90'] FROM pg_class c WHERE c.oid = to_regclass('public.ca_hand_facts')), false) AND (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE ((n.nspname = 'public' AND p.proname IN ('fn_ca_burnin_gate_tick','fn_ca_horse_exposure_watch','fn_refresh_player_stats','fn_spin_unpaid_check')) AND 'work_mem=128MB' = ANY(COALESCE(p.proconfig, ARRAY[]::text[]))) OR ((n.nspname IN ('public','smarter_private') AND p.proname IN ('fn_ca_ratchet_watch','weekly_union_books_due')) AND 'work_mem=256MB' = ANY(COALESCE(p.proconfig, ARRAY[]::text[])))) = 6), false)
--
-- SUPABASE CPU REDUCTION - WAVE 2 ORDINARY ZERO-DOWNTIME (2026-12-21)
--
-- 1. Eleven bounded-runtime concurrent indexes (all target tables <= 200,694
--    pages, well below the 1,500,000-page ordinary concurrent limit):
--      * idx_tables_cluster_id_fk on public.tables (88,751 pages): eliminates
--        685M buffer hits in fn_cash_game_lobby, fn_plo_lightning_post_human_demand,
--        and get_club_home cluster rollups while covering tables_cluster_id_fkey.
--      * Five promo-profit generation FK indexes + club_wallet_transactions(actor_id)
--        + game_management_events(recipient_id) (push_outbox + social_messages
--        indexes live in companion 20261221125043).
--      * idx_trivia_tourn_horse_actions_tourn_round (5,073 pages, eliminates
--        8,708 seq scans / 805M tuples) and idx_engine_maint_break_log_ended_at
--        (18 pages, eliminates 569,628 seq scans / 290M tuples).
--      * idx_tournaments_bounty_only_pko_watch partial index on public.tournaments
--        (200,694 pages): matches fn_ca_bounty_only_final_two_watch's exact 6-column
--        bounty-only PKO predicate, eliminating 96.5M sequential blocks (757 GB I/O).
--
-- 2. Intra-transaction deduplication in fn_publish_club_roster(uuid) and
--    fn_publish_member_record_user(uuid) (leaving fn_publish_member_record_row()
--    byte-identical for cancel-chain identity): skips the 3-way club/union SQL
--    join when p_club was already signaled in the current transaction, skips NULL
--    p_user (players with NULL agent_id), and runs WITH RECURSIVE owners at most
--    once per distinct user per transaction via ca.member_record_signaled_users.
--
-- 3. Short-circuit seat_cashout_receipts scan in fn_plo_lightning_post_human_demand()
--    unless active.occupied AND NOT active.human_present.
--
-- 4. Optimize fn_get_user_conversations(uuid, uuid): hoist fn_ca_is_cert_account(p_user_id),
--    replace group-multiplying LEFT JOIN social_conversation_participants with a
--    non-group LATERAL LIMIT 1 lookup, and fast-path non-accounting threads past
--    the 6-table invoice delivery visibility subquery.
--
-- 5. Preserve smarter_private.fn_smarter_data_api_pre_request() untouched at its
--    sealed Stage-B F06 digest (b799597b6f91d7e59688bff5d1fa9c5a), reducing
--    PostgREST pre-request CPU instead via application-tier single-flight
--    coalescing across World Hub (#4456), Club Arena Client (#13868), and Engine (#13867).
--
-- 6. Sargable club/union scope bounding + single-pass cluster_rollup in
--    public.get_club_home(text), local hoisting of front-table/waitlist/must-move
--    helpers in public.fn_cash_game_lobby(uuid), staff-candidate pre-filtering in
--    public.fn_sync_club_staff_notice_group(uuid), and empty-page citation skip in
--    public.sp_prune_hand_history(integer).
--
-- 7. Scoped work_mem upgrades on 6 single-flight analytical/audit functions that
--    spilled 89 GB to temp files, metadata-only fillfactor=90 on ca_hand_facts
--    for HOT updates, and top-of-hour (:00) pg_cron schedule de-collision.

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_tables_cluster_id_fk
  ON public.tables (cluster_id);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_ca_promo_profit_head_components_gen_fk
  ON public.ca_promo_profit_head_components (generation_id);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_ca_promo_profit_tourn_hand_sources_gen_fk
  ON public.ca_promo_profit_tournament_hand_sources (generation_id);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_ca_promo_profit_earning_sources_gen_fk
  ON public.ca_promo_profit_earning_sources (generation_id);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_ca_promo_profit_obligation_earnings_gen_fk
  ON public.ca_promo_profit_obligation_earnings (generation_id);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_ca_promo_profit_event_gens_prior_gen_fk
  ON public.ca_promo_profit_event_generations (prior_generation_id);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_club_wallet_transactions_actor_id_fk
  ON public.club_wallet_transactions (actor_id);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_game_management_events_recipient_id_fk
  ON public.game_management_events (recipient_id);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_trivia_tourn_horse_actions_tourn_round
  ON public.trivia_tournament_horse_actions (tournament_id, round_number);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_engine_maint_break_log_ended_at
  ON public.engine_maintenance_break_log (break_ended_at DESC);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_tournaments_bounty_only_pko_watch
  ON public.tournaments ((COALESCE(ended_at, updated_at)) DESC)
  WHERE COALESCE(is_pko, false)
    AND NOT COALESCE(is_mystery_bounty, false)
    AND COALESCE(buy_in_amount, 0) <= 0
    AND COALESCE(guaranteed_prize, 0) <= 0
    AND COALESCE(prize_pool, 0) <= 0
    AND COALESCE(bounty_pool, 0) > 0;

BEGIN;

SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

-- ---------------------------------------------------------------------------
-- PART 1: Verify all 11 concurrent indexes in this file are valid, ready, live
-- ---------------------------------------------------------------------------
DO $verify_wave2_cpu_indexes$
DECLARE
  v_expected text[] := ARRAY[
    'idx_tables_cluster_id_fk',
    'idx_ca_promo_profit_head_components_gen_fk',
    'idx_ca_promo_profit_tourn_hand_sources_gen_fk',
    'idx_ca_promo_profit_earning_sources_gen_fk',
    'idx_ca_promo_profit_obligation_earnings_gen_fk',
    'idx_ca_promo_profit_event_gens_prior_gen_fk',
    'idx_club_wallet_transactions_actor_id_fk',
    'idx_game_management_events_recipient_id_fk',
    'idx_trivia_tourn_horse_actions_tourn_round',
    'idx_engine_maint_break_log_ended_at',
    'idx_tournaments_bounty_only_pko_watch'
  ];
  v_name text;
  v_ok boolean;
BEGIN
  FOREACH v_name IN ARRAY v_expected LOOP
    SELECT (i.indisvalid AND i.indisready AND i.indislive)
      INTO v_ok
      FROM pg_index i
      JOIN pg_class c ON c.oid = i.indexrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public'
       AND c.relname = v_name;

    IF v_ok IS DISTINCT FROM true THEN
      RAISE EXCEPTION 'wave2_cpu_index_invalid_or_missing: public.% (valid=%)', v_name, v_ok
        USING ERRCODE = '55000';
    END IF;
  END LOOP;

  -- Preserve #12640 Lightning human-demand gating dependency alongside fn_cash_game_lobby.
  IF to_regprocedure('public.fn_cash_cluster_human_demand(uuid, timestamp with time zone)') IS NULL
     AND to_regprocedure('public.fn_cash_cluster_lightning_state(uuid)') IS NOT NULL THEN
    RAISE EXCEPTION 'wave2_cpu_missing_human_demand_gate: public.fn_cash_cluster_human_demand(uuid, timestamptz)'
      USING ERRCODE = '55000';
  END IF;
END $verify_wave2_cpu_indexes$;

-- ---------------------------------------------------------------------------
-- PART 2: Intra-transaction deduplication for member-record & club-roster signals
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_publish_club_roster(p_club uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  target uuid;
  sent jsonb := coalesce(nullif(current_setting('ca.roster_signaled_clubs', true), ''), '[]')::jsonb;
BEGIN
  IF p_club IS NULL THEN RETURN; END IF;
  IF sent ? p_club::text THEN RETURN; END IF;
  FOR target IN
    SELECT p_club
    UNION SELECT c.union_id FROM public.clubs c JOIN public.clubs u ON u.id = c.union_id AND u.is_union WHERE c.id = p_club
    UNION SELECT uc.union_id FROM public.union_clubs uc JOIN public.clubs u ON u.id = uc.union_id AND u.is_union WHERE uc.club_id = p_club
  LOOP
    IF NOT sent ? target::text THEN
      PERFORM public.fn_dispatch_private_record_signal('club-roster:' || target::text, '{}'::jsonb);
      sent := sent || to_jsonb(target::text);
      -- Local to the source transaction, including savepoint/rollback behavior.
      PERFORM set_config('ca.roster_signaled_clubs', sent::text, true);
    END IF;
  END LOOP;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'Club roster signal failed: %', SQLERRM;
END $function$;

REVOKE ALL ON FUNCTION public.fn_publish_club_roster(uuid) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.fn_publish_member_record_user(p_user uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  target record;
  sent_users jsonb;
BEGIN
  IF p_user IS NULL THEN RETURN; END IF;
  sent_users := coalesce(nullif(current_setting('ca.member_record_signaled_users', true), ''), '[]')::jsonb;
  IF sent_users ? p_user::text THEN RETURN; END IF;
  PERFORM set_config('ca.member_record_signaled_users', (sent_users || to_jsonb(p_user::text))::text, true);

  FOR target IN
    WITH RECURSIVE owners AS (
      SELECT club_id, user_id, agent_id, ARRAY[user_id] AS path
        FROM public.club_members
       WHERE user_id = p_user
      UNION ALL
      SELECT m.club_id, m.user_id, m.agent_id, o.path || m.user_id
        FROM owners o
        JOIN public.club_members m ON m.club_id = o.club_id AND m.user_id = o.agent_id
       WHERE cardinality(o.path) < 20 AND NOT m.user_id = ANY(o.path)
    )
    SELECT DISTINCT club_id, user_id FROM owners
  LOOP
    PERFORM public.fn_publish_club_roster(target.club_id);
    BEGIN
      PERFORM public.fn_publish_member_record_topic(
        'member-record:' || target.club_id::text || ':' || target.user_id::text,
        jsonb_build_object('user_id', p_user)
      );
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'Member record signal failed: %', SQLERRM;
    END;
  END LOOP;
END $function$;

REVOKE ALL ON FUNCTION public.fn_publish_member_record_user(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- PART 3: Short-circuit seat_cashout_receipts scan in fn_plo_lightning_post_human_demand
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_plo_lightning_post_human_demand()
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
  WITH game AS (
    SELECT id FROM public.cash_games
    WHERE id = 'c79d8ec2-2281-411d-b4e1-42b5610849e2'::uuid
      AND enabled AND lightning_enabled AND variant = 'plo4' AND sb = 1 AND bb = 2 AND handedness = 6
      AND ruleset_snapshot#>>'{lightning,on_threshold}' = '10'
      AND ruleset_snapshot#>>'{lightning,always_on}' = 'false'
  ), occupied AS (
    SELECT s.user_id, s.stack, p.is_horse
    FROM game g
    JOIN public.tables t ON t.cluster_id = g.id
    JOIN public.table_seats s ON s.table_id = t.id
    LEFT JOIN public.profiles p ON p.id = s.user_id
    WHERE NOT coalesce(t.is_deleted, false)
      AND coalesce(t.lifecycle, '') <> 'closed'
      AND s.left_at IS NULL
  ), active AS (
    -- Paid all-in/rebuy chairs remain occupied while their chips are committed.
    -- A sit-out, all-in or departing human has not actually cashed out yet.
    -- An unknown profile is never treated as an absent human.
    SELECT EXISTS(SELECT 1 FROM occupied WHERE is_horse IS NOT TRUE) AS human_present,
           EXISTS(SELECT 1 FROM occupied) AS occupied
  ), last_exit AS (
    SELECT r.occupancy_id
    FROM game g
    JOIN public.tables t ON t.cluster_id = g.id
    JOIN public.seat_cashout_receipts r ON r.table_id = t.id
    JOIN public.profiles p ON p.id = r.user_id AND p.is_horse IS FALSE
    WHERE EXISTS (SELECT 1 FROM active a WHERE a.occupied AND NOT a.human_present)
      AND r.receipt @> jsonb_build_object(
        'ok', true, 'tournament_table', false,
        'user_id', r.user_id, 'table_id', r.table_id, 'seat_number', r.seat_number,
        'occupancy_id', r.occupancy_id, 'idempotency_key', 'cashout:occupancy:' || r.occupancy_id::text
      )
      AND (r.receipt @> '{"credited":true}'::jsonb OR r.receipt @> '{"credited":false,"stack":0}'::jsonb)
    ORDER BY r.created_at DESC, r.occupancy_id DESC
    LIMIT 1
  ), choice AS (
    SELECT occupancy_id,
           (('x' || substr(md5(occupancy_id::text), 1, 8))::bit(32)::bigint % 5) = 0 AS keep_playing
    FROM last_exit
  )
  SELECT jsonb_build_object(
    'game_id', 'c79d8ec2-2281-411d-b4e1-42b5610849e2',
    'event_id', (SELECT occupancy_id FROM choice),
    'continues', a.occupied AND NOT a.human_present AND coalesce((SELECT keep_playing FROM choice), false),
    'wind_down', a.occupied AND NOT a.human_present AND coalesce((SELECT NOT keep_playing FROM choice), false)
  )
  FROM active a;
$function$;

REVOKE ALL ON FUNCTION public.fn_plo_lightning_post_human_demand() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_plo_lightning_post_human_demand() TO service_role;

-- ---------------------------------------------------------------------------
-- PART 4: Optimize fn_get_user_conversations (hoist cert check, LATERAL 1:1 counterpart,
--         fast-path non-accounting threads)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_get_user_conversations(p_user_id uuid, p_context_entity_id uuid DEFAULT NULL::uuid)
 RETURNS TABLE(conversation_id uuid, title text, is_group boolean, last_message_at timestamp with time zone, unread_count bigint, other_user_id uuid, other_user_username text, other_user_avatar text, context_entity_id uuid, context_entity_type text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
    v_caller_is_cert boolean;
BEGIN
    IF NOT public.fn_caller_is_engine() AND (auth.uid() IS NULL OR (auth.uid() IS DISTINCT FROM p_user_id)) THEN
        RAISE EXCEPTION 'fn_get_user_conversations: not authorized to read another user''s inbox';
    END IF;

    v_caller_is_cert := public.fn_ca_is_cert_account(p_user_id);

    RETURN QUERY
    SELECT inbox.* FROM (
    SELECT
        c.id AS conversation_id,
        COALESCE(c.group_name, NULL) AS title,
        c.is_group,
        c.last_message_at,
        (
            SELECT COUNT(*)
              FROM social_messages m
             WHERE m.conversation_id = c.id
               AND m.sender_id != p_user_id
               AND COALESCE(m.is_deleted, false) = false
               AND NOT EXISTS(SELECT 1 FROM public.messenger_hidden_messages hidden WHERE hidden.user_id = p_user_id AND hidden.message_id = m.id)
               AND (p.last_read_at IS NULL OR m.created_at > p.last_read_at)
        ) AS unread_count,
        ou.id AS other_user_id,
        -- Never nameless: every profile carries a player number.
        COALESCE(
            NULLIF(btrim(ou.display_name), ''),
            NULLIF(btrim(ou.username), ''),
            NULLIF(btrim(ou.alias), ''),
            CASE WHEN ou.id IS NOT NULL THEN 'Player #' || COALESCE(NULLIF(btrim(ou.player_number), ''), left(ou.id::text, 8)) END
        ) AS other_user_username,
        ou.avatar_url AS other_user_avatar,
        p.context_entity_id,
        p.context_entity_type
    FROM social_conversations c
    JOIN social_conversation_participants p
      ON p.conversation_id = c.id AND p.user_id = p_user_id
    LEFT JOIN LATERAL (
      SELECT op1.user_id
        FROM social_conversation_participants op1
       WHERE NOT COALESCE(c.is_group, false)
         AND op1.conversation_id = c.id
         AND op1.user_id <> p_user_id
       ORDER BY op1.user_id
       LIMIT 1
    ) op ON true
    LEFT JOIN profiles ou ON ou.id = op.user_id
    WHERE p.context_entity_id IS NOT DISTINCT FROM p_context_entity_id
      -- A one-to-one thread whose other person no longer exists (deleted
      -- account) is never listed or counted: it would render as "Unknown".
      AND (COALESCE(c.is_group, false) OR ou.id IS NOT NULL)
      AND (COALESCE(c.is_group, false) OR NOT EXISTS (
           SELECT 1 FROM auth.users counterpart_account
           WHERE counterpart_account.id = ou.id
             AND counterpart_account.deleted_at IS NOT NULL))
      AND (COALESCE(c.is_group, false)
           OR v_caller_is_cert
           OR NOT public.fn_ca_is_cert_account(ou.id))
      AND (
        (
          NOT EXISTS (
            SELECT 1 FROM public.accounting_conversations ac
            WHERE ac.conversation_id = c.id
          )
          AND EXISTS (
            SELECT 1 FROM public.social_messages m0
            WHERE m0.conversation_id = c.id
              AND NOT EXISTS (
                SELECT 1 FROM public.accounting_invoice_deliveries d0
                WHERE d0.message_id = m0.id
              )
          )
        )
        OR EXISTS (
          SELECT 1 FROM public.social_messages m
          WHERE m.conversation_id = c.id
            AND NOT EXISTS (
              SELECT 1 FROM public.accounting_invoice_deliveries d
              JOIN public.settlement_invoices si ON si.id = d.invoice_id
              WHERE d.message_id = m.id
                AND COALESCE(si.invoice_type, '') NOT IN ('cashier_cashout', 'union_weekly_squareup', 'union_weekly_credit_note')
                AND NOT EXISTS(SELECT FROM smarter_private.weekly_club_rakeback_documents wd
                  WHERE wd.invoice_id = si.id AND d.recipient_id = p_user_id AND p_user_id = ANY(wd.audience))
                AND NOT EXISTS(SELECT FROM public.credit_invoices ci JOIN public.agents a ON a.id = ci.agent_id
                  JOIN public.agent_credit_weekly_basis b ON b.agent_id = ci.agent_id AND b.club_id = a.club_id
                    AND b.period_start = ci.period_start AND b.period_end = ci.period_end AND b.credit_line > 0
                  WHERE ci.id = si.source_credit_invoice_id AND si.club_id = a.club_id
                    AND si.from_entity_type = 'club' AND si.from_entity_id = a.club_id::text AND si.to_entity_type = 'agent'
                    AND si.to_entity_id = a.user_id::text AND si.breakdown->>'kind' = 'credit_invoice'
                    AND d.recipient_id = p_user_id AND p_user_id = a.user_id)
            )
        )
      )
    ) inbox
    ORDER BY (inbox.unread_count > 0) DESC, inbox.last_message_at DESC NULLS LAST;
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_get_user_conversations(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_get_user_conversations(uuid, uuid) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- PART 5: smarter_private.fn_smarter_data_api_pre_request() is intentionally
--         preserved at its sealed Stage-B F06 digest (20261003185214).
-- ---------------------------------------------------------------------------

-- ---------------------------------------------------------------------------
-- PART 6: Sargable scope + single-pass cluster rollup in public.get_club_home,
--         local helper hoisting in public.fn_cash_game_lobby, staff candidate
--         pre-filtering in public.fn_sync_club_staff_notice_group, and empty
--         page citation short-circuit in public.sp_prune_hand_history
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_club_home(p_club_key text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public'
AS $function$
DECLARE
  v_club           record;
  v_uid            uuid := auth.uid();
  v_union_id       uuid;
  v_union_club_ids uuid[];
  v_member_count   integer;
  v_playing        integer;
  v_membership     jsonb;
  v_tables         jsonb;
  v_tournaments    jsonb;
  v_bbj            jsonb;
  v_club_names     jsonb;
BEGIN
  DECLARE v_access jsonb;
  BEGIN
    IF auth.uid() IS NULL THEN RETURN jsonb_build_object('found', false, 'reason', 'authentication_required'); END IF;
    v_access := public.fn_poker_arena_context(p_club_key);
    IF v_access IS NULL THEN RETURN jsonb_build_object('found', false); END IF;
    IF v_access->'arena'->>'asset' = 'diamonds' THEN
      RETURN jsonb_build_object('found', true, 'access_only', true, 'arena_context', v_access);
    END IF;
    IF NOT coalesce((v_access->>'member')::boolean, false) THEN
      RETURN jsonb_build_object('found', false, 'reason', 'membership_required');
    END IF;
  END;

  IF p_club_key ~ '^[0-9a-fA-F]{8}-' THEN
    SELECT id, union_id, club_id, name, description, avatar_url, logo_url, owner_id, level, hierarchy_units_rounded_up, player_threshold_current, player_threshold_next, hierarchy_threshold_current, hierarchy_threshold_next, created_at
      INTO v_club FROM public.clubs WHERE id = p_club_key::uuid LIMIT 1;
  ELSIF pg_catalog.regexp_like(p_club_key, '^[0-9]+$') THEN
    SELECT id, union_id, club_id, name, description, avatar_url, logo_url, owner_id, level, hierarchy_units_rounded_up, player_threshold_current, player_threshold_next, hierarchy_threshold_current, hierarchy_threshold_next, created_at
      INTO v_club FROM public.clubs WHERE club_id = p_club_key::integer LIMIT 1;
  ELSE
    SELECT id, union_id, club_id, name, description, avatar_url, logo_url, owner_id, level, hierarchy_units_rounded_up, player_threshold_current, player_threshold_next, hierarchy_threshold_current, hierarchy_threshold_next, created_at
      INTO v_club FROM public.clubs WHERE slug = p_club_key LIMIT 1;
  END IF;

  IF v_club.id IS NULL THEN
    RETURN jsonb_build_object('found', false);
  END IF;

  SELECT uc.union_id INTO v_union_id
  FROM public.union_clubs uc WHERE uc.club_id = v_club.id LIMIT 1;
  IF v_union_id IS NULL THEN
    v_union_id := v_club.union_id;
  END IF;

  IF v_union_id IS NOT NULL THEN
    SELECT array_agg(uc.club_id) INTO v_union_club_ids
    FROM public.union_clubs uc WHERE uc.union_id = v_union_id;
  END IF;
  v_union_club_ids := COALESCE(v_union_club_ids, ARRAY[]::uuid[]) || v_club.id;

  -- THIS CLUB'S MEMBERS. Not the union's.
  v_member_count := public.fn_club_member_count(v_club.id);

  -- Everyone in a seat at a live table in this club/union scope right now.
  -- Sargable club_id/union_id pre-filter enables B-tree index access because
  -- fn_club_home_in_scope carries SET search_path and cannot be inlined.
  SELECT count(DISTINCT ts.user_id)::int INTO v_playing
  FROM public.table_seats ts
  JOIN public.tables tb ON tb.id = ts.table_id
  WHERE ts.left_at IS NULL
    AND tb.status IN ('waiting', 'running')
    AND (tb.club_id = ANY (v_union_club_ids) OR (v_union_id IS NOT NULL AND tb.union_id = v_union_id))
    AND public.fn_club_home_in_scope(
          tb.club_id, tb.is_private, tb.union_id,
          v_union_id, v_club.id, v_union_club_ids);

  IF v_uid IS NOT NULL THEN
    SELECT jsonb_build_object('chip_balance', cm.chip_balance, 'role', cm.role)
      INTO v_membership
    FROM public.club_members cm
    WHERE cm.club_id = v_club.id AND cm.user_id = v_uid LIMIT 1;
  END IF;

  -- id -> name for every club whose games can appear on this board.
  SELECT COALESCE(jsonb_object_agg(c.id::text, c.name), '{}'::jsonb) INTO v_club_names
  FROM public.clubs c WHERE c.id = ANY (v_union_club_ids);

  -- A LIVE GAME MUST NEVER BE TRUNCATED AWAY (2026-09-02): occupancy first,
  -- pre-computing cluster census counts once per distinct cluster_id via
  -- idx_tables_cluster_id_fk instead of 1,000 per-row correlated subqueries.
  WITH base_tables AS MATERIALIZED (
    SELECT id, name, game_variant, stakes, current_players, max_players, status,
           small_blind, big_blind, min_buy_in, max_buy_in, created_at, club_id,
           run_it_twice, run_it_twice_enabled, allow_run_it_twice, run_it_mode,
           insurance_enabled, straddle_enabled, straddle_type, auto_utg_straddle,
           bomb_pot_enabled, bomb_pot_frequency, bomb_pot_double_board, bomb_pot_board_count, bomb_pot_trigger_mode, bomb_pot_interval_seconds, bomb_pot_variant, bomb_pot_ante_multiplier, bomb_pot_ante_fixed,
           ante_enabled, ante, seven_deuce_enabled, seven_deuce_amount,
           time_bank_enabled, all_in_or_fold,
           cap_enabled, cap_bb, no_rathole, pineapple_holdem,
           is_anonymous, ban_chat, restrict_observers, auto_start_players,
           is_vip_only, label_as_new, is_featured, hide_club_name,
           nit_game, career_percent_min, maintain_percent_min, maintain_hands,
           cluster_id, role, main_index, lifecycle
      FROM public.tables tb
     WHERE is_deleted = false
       AND status NOT IN ('closed', 'deleted')
       AND COALESCE(lifecycle, 'live') <> 'closed'
       AND tournament_id IS NULL
       AND COALESCE(is_template, false) = false
       AND (club_id = ANY (v_union_club_ids) OR (v_union_id IS NOT NULL AND union_id = v_union_id))
       AND public.fn_club_home_in_scope(club_id, is_private, union_id,
                                        v_union_id, v_club.id, v_union_club_ids)
     ORDER BY current_players DESC, created_at DESC
     LIMIT 200
  ), distinct_clusters AS (
    SELECT DISTINCT cluster_id
      FROM base_tables
     WHERE cluster_id IS NOT NULL
  ), cluster_rollup AS (
    SELECT dc.cluster_id,
           g.must_move AS cluster_must_move,
           g.template_name AS cluster_template,
           g.state AS cluster_state,
           (SELECT count(*) FROM public.table_seats ts JOIN public.tables t2 ON t2.id = ts.table_id
             WHERE t2.cluster_id = dc.cluster_id AND ts.left_at IS NULL
               AND COALESCE(t2.is_deleted, false) = false
               AND t2.status IN ('waiting', 'running', 'active')
               AND t2.lifecycle <> 'closed')::int AS cluster_players,
           (SELECT count(*) FROM public.tables t2
             WHERE t2.cluster_id = dc.cluster_id
               AND COALESCE(t2.is_deleted, false) = false
               AND t2.status IN ('waiting', 'running', 'active')
               AND t2.lifecycle <> 'closed')::int AS cluster_tables
      FROM distinct_clusters dc
      LEFT JOIN public.cash_games g ON g.id = dc.cluster_id
  )
  SELECT COALESCE(jsonb_agg(t ORDER BY t.current_players DESC, t.created_at DESC), '[]'::jsonb)
    INTO v_tables
    FROM (
      SELECT bt.*,
             cr.cluster_must_move,
             cr.cluster_template,
             cr.cluster_state,
             COALESCE(cr.cluster_players, 0) AS cluster_players,
             COALESCE(cr.cluster_tables, 0) AS cluster_tables
        FROM base_tables bt
        LEFT JOIN cluster_rollup cr ON cr.cluster_id = bt.cluster_id
    ) t;

  SELECT COALESCE(jsonb_agg(x ORDER BY x.start_time ASC), '[]'::jsonb) INTO v_tournaments
  FROM (
    SELECT id, name, game_type, variant, table_size, buy_in_amount, buy_in_fee,
           guaranteed_prize, start_time, status, current_players, max_players, format_contract,
           starting_chips, club_id, union_id, is_xmtt, late_reg_mins,
           late_reg_levels, started_at, current_level, rebuy_levels, prize_pool_finalized, add_on_available, addon_from_start, addon_period_started_at, addon_period_ends_at,
           is_vip_only, label_as_new, hide_club_name, is_pinned
    FROM public.tournaments
    WHERE status IN ('REGISTERING', 'RUNNING', 'LATE_REG', 'STARTING_SOON')
      AND start_time <= now() + interval '72 hours'
             + CASE
                 WHEN COALESCE(buy_in_amount, 0) + COALESCE(buy_in_fee, 0) >= 200
                   THEN interval '3 days'
                 ELSE interval '0'
               END
      AND (club_id = ANY (v_union_club_ids) OR (v_union_id IS NOT NULL AND union_id = v_union_id))
      AND public.fn_club_home_in_scope(club_id, is_private, union_id,
                                       v_union_id, v_club.id, v_union_club_ids)
    ORDER BY start_time ASC LIMIT 500
  ) x;

  SELECT jsonb_build_object('id', bp.id, 'main_balance', bp.main_balance) INTO v_bbj
  FROM public.bbj_pools bp
  WHERE CASE WHEN v_union_id IS NOT NULL
             THEN (bp.union_id = v_union_id OR bp.club_id = ANY (v_union_club_ids))
             ELSE bp.club_id = v_club.id END
  ORDER BY (bp.union_id IS NOT NULL) DESC LIMIT 1;

  RETURN jsonb_build_object(
    'found', true,
    'club', jsonb_build_object(
      'id', v_club.id,
      'club_id', v_club.club_id,
      'name', v_club.name,
      'description', v_club.description,
      'avatar_url', v_club.avatar_url,
      'logo_url', v_club.logo_url,
      'member_count', v_member_count,
      'online_count', v_playing,
      'owner_id', v_club.owner_id,
      'level', v_club.level,
      'hierarchy_units_rounded_up', v_club.hierarchy_units_rounded_up,
      'player_threshold_current', v_club.player_threshold_current,
      'player_threshold_next', v_club.player_threshold_next,
      'hierarchy_threshold_current', v_club.hierarchy_threshold_current,
      'hierarchy_threshold_next', v_club.hierarchy_threshold_next,
      'created_at', v_club.created_at
    ),
    'membership', v_membership,
    'union_id', v_union_id,
    'union_club_ids', to_jsonb(v_union_club_ids),
    'club_names', v_club_names,
    'member_count', v_member_count,
    'players_playing', v_playing,
    'tables', v_tables,
    'tournaments', v_tournaments,
    'bbj', v_bbj
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.get_club_home(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_club_home(text) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.fn_cash_game_lobby(p_game_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  g record;
  me record;
  v_tables jsonb;
  v_list jsonb;
  v_me jsonb := 'null'::jsonb;
  v_req record;
  v_move record;
  v_roster record;
  v_position integer;
  v_front_table_id uuid;
  v_waitlist_pos jsonb;
BEGIN
  SELECT * INTO g FROM public.cash_games WHERE id = p_game_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'GAME_NOT_FOUND: %', p_game_id; END IF;

  v_front_table_id := public.fn_cash_cluster_front_table(g.id);
  v_waitlist_pos := public.fn_cash_game_waitlist_position(g.id);

  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'id', t.id, 'name', t.name, 'role', t.role, 'main_index', t.main_index,
           'lifecycle', t.lifecycle, 'status', t.status, 'max_players', coalesce(t.max_players, 9),
           'seated', (SELECT count(*) FROM public.table_seats ts WHERE ts.table_id = t.id AND ts.left_at IS NULL),
           'open_seats', public.fn_cash_game_open_seats(t.id),
           'seat_change_queue', (SELECT count(*) FROM public.cash_seat_change_requests q
                                  WHERE q.game_id = g.id AND q.status = 'requested' AND q.to_table_id = t.id),
           'seats', (SELECT coalesce(jsonb_agg(jsonb_build_object(
                        'seat_number', ts.seat_number, 'user_id', ts.user_id,
                        'occupancy_id', ts.occupancy_id,
                        'alias', public.fn_player_display_name(ts.user_id),
                        'stack', ts.stack, 'is_sitting_out', ts.is_sitting_out,
                        'leave_pending', coalesce(ts.leave_pending, false),
                        'hr_blind_off', (coalesce(cps.hr_blind_off, false) AND coalesce(cps.hands_remaining, 0) > 0),
                        'hr_hands_remaining', coalesce(cps.hands_remaining, 0),
                        'joined_game_at', (SELECT r.joined_at FROM public.cash_game_roster r
                                            WHERE r.game_id = g.id AND r.user_id = ts.user_id AND r.left_at IS NULL))
                        ORDER BY ts.seat_number), '[]'::jsonb)
                       FROM public.table_seats ts
                       LEFT JOIN LATERAL (
                         SELECT s.hr_blind_off,
                                greatest(
                                  CASE WHEN coalesce(ts.leave_pending, false)
                                            AND s.hr_started_at IS NOT NULL
                                            AND EXISTS (
                                              SELECT 1 FROM public.seat_departure_requests d
                                               WHERE d.occupancy_id = ts.occupancy_id
                                                 AND d.user_id = ts.user_id
                                                 AND d.table_id = ts.table_id
                                                 AND d.seat_number = ts.seat_number
                                                 AND d.leave_mode = 'voluntary'
                                                 AND d.created_at <= s.hr_started_at)
                                       THEN 0
                                       ELSE coalesce(public.fn_cash_hit_run_hands_remaining(
                                              s.hr_hands_required, s.hr_hands_played, s.hr_completed,
                                              s.hr_engine_ack, ts.stack, s.baseline), 0)
                                  END,
                                  CASE WHEN coalesce(ts.leave_pending, false)
                                            AND s.hr_big_win_at IS NOT NULL
                                            AND EXISTS (
                                              SELECT 1 FROM public.seat_departure_requests d
                                               WHERE d.occupancy_id = ts.occupancy_id
                                                 AND d.user_id = ts.user_id
                                                 AND d.table_id = ts.table_id
                                                 AND d.seat_number = ts.seat_number
                                                 AND d.leave_mode = 'voluntary'
                                                 AND d.created_at <= s.hr_big_win_at)
                                       THEN 0
                                       ELSE coalesce(public.fn_cash_big_win_hands_remaining(
                                              s.hr_big_win_required, s.hr_big_win_played,
                                              s.hr_engine_ack, ts.stack), 0)
                                  END) AS hands_remaining
                           FROM public.cash_player_session s
                          WHERE s.player_id = ts.user_id
                            AND s.scope_type = 'table'
                            AND s.scope_id = ts.table_id
                            AND s.closed_at IS NULL
                          ORDER BY s.opened_at DESC, s.id DESC
                          LIMIT 1
                       ) cps ON true
                      WHERE ts.table_id = t.id AND ts.left_at IS NULL)
         ) ORDER BY (t.role = 'feeder'), t.main_index NULLS LAST, t.created_at), '[]'::jsonb)
    INTO v_tables
    FROM public.tables t
   WHERE t.cluster_id = g.id AND coalesce(t.is_deleted, false) = false
     -- ONE DEFINITION (20260906163151): the same predicate as
     -- fn_cash_cluster_census and get_club_home.
     AND coalesce(t.lifecycle, '') <> 'closed';

  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'position', l.pos, 'user_id', l.user_id, 'alias', l.alias,
           'table_id', l.table_id, 'table_name', l.table_name, 'role', l.role,
           'main_index', l.main_index, 'joined_at', l.joined_at) ORDER BY l.pos), '[]'::jsonb)
    INTO v_list
    FROM public.fn_cash_game_must_move_list(g.id) l;

  IF v_uid IS NOT NULL THEN
    SELECT ts.table_id, ts.seat_number, ts.stack, t.role, t.main_index, t.lifecycle
      INTO me
      FROM public.table_seats ts JOIN public.tables t ON t.id = ts.table_id
     WHERE ts.user_id = v_uid AND ts.left_at IS NULL AND t.cluster_id = g.id AND t.lifecycle <> 'closed'
     LIMIT 1;
    SELECT * INTO v_roster FROM public.cash_game_roster r
     WHERE r.game_id = g.id AND r.user_id = v_uid AND r.left_at IS NULL;
    SELECT (e.elem->>'position')::integer INTO v_position
      FROM jsonb_array_elements(v_list) AS e(elem)
     WHERE (e.elem->>'user_id')::uuid = v_uid
     LIMIT 1;
    SELECT * INTO v_req FROM public.cash_seat_change_requests q
     WHERE q.game_id = g.id AND q.user_id = v_uid AND q.status = 'requested';
    SELECT m.id, m.to_table_id, m.reason, m.announced_at, m.ready_at, m.swap_move_id, t.name AS to_table_name,
           t.role AS to_role, t.main_index AS to_main_index
      INTO v_move
      FROM public.cash_seat_moves m JOIN public.tables t ON t.id = m.to_table_id
     WHERE m.game_id = g.id AND m.player_id = v_uid AND m.state = 'pending' AND m.expires_at > clock_timestamp()
     ORDER BY m.created_at DESC LIMIT 1;

    v_me := jsonb_build_object(
      'user_id', v_uid,
      'seated', me.table_id IS NOT NULL,
      'table_id', me.table_id, 'seat_number', me.seat_number, 'stack', me.stack,
      'role', me.role, 'main_index', me.main_index, 'lifecycle', me.lifecycle,
      'on_main_one', (me.table_id = v_front_table_id),
      'joined_game_at', v_roster.joined_at,
      'must_move_position', v_position,
      'seat_change', jsonb_build_object(
         'available', (me.table_id IS NOT NULL AND me.table_id IS DISTINCT FROM v_front_table_id
                       AND v_roster.seat_change_used_at IS NULL AND v_req.id IS NULL AND v_move.id IS NULL
                       AND me.lifecycle NOT IN ('breaking', 'closed')),
         'used_at', v_roster.seat_change_used_at,
         'request', CASE WHEN v_req.id IS NULL THEN NULL ELSE jsonb_build_object(
            'id', v_req.id, 'to_table_id', v_req.to_table_id, 'created_at', v_req.created_at,
            'position', (SELECT count(*) + 1 FROM public.cash_seat_change_requests q
                          WHERE q.game_id = g.id AND q.status = 'requested' AND q.created_at < v_req.created_at
                            AND (v_req.to_table_id IS NULL OR q.to_table_id IS NULL OR q.to_table_id = v_req.to_table_id))) END),
      'waitlist', CASE WHEN me.table_id IS NULL THEN v_waitlist_pos ELSE NULL END,
      'pending_move', CASE WHEN v_move.id IS NULL THEN NULL ELSE jsonb_build_object(
         'id', v_move.id, 'to_table_id', v_move.to_table_id, 'to_table_name', v_move.to_table_name,
         'to_role', v_move.to_role, 'to_main_index', v_move.to_main_index, 'reason', v_move.reason,
         'announced', v_move.announced_at IS NOT NULL, 'swap', v_move.swap_move_id IS NOT NULL,
         'held', v_move.ready_at IS NOT NULL) END);
  END IF;

  RETURN jsonb_build_object(
    'game', jsonb_build_object('id', g.id, 'club_id', g.club_id, 'union_id', g.union_id,
                               'name', g.name, 'template_name', g.template_name,
                               'variant', g.variant, 'sb', g.sb, 'bb', g.bb, 'handedness', g.handedness,
                               'state', g.state, 'must_move', g.must_move, 'enabled', g.enabled,
                               'last_tick_at', g.last_tick_at,
                               'never_moves_players', public.fn_cash_game_never_moves_players(g.template_name, g.ruleset_snapshot)),
    'lightning', public.fn_cash_cluster_lightning_state(g.id),
    'front_table_id', v_front_table_id,
    'tables', v_tables,
    'must_move_list', v_list,
    'waitlist', jsonb_build_object(
      'waiting', (v_waitlist_pos->>'waiting')::integer,
      'players', coalesce((
        SELECT jsonb_agg(jsonb_build_object('position', w.pos, 'user_id', w.user_id,
                                            'alias', public.fn_player_display_name(w.user_id))
                         ORDER BY w.pos)
          FROM (SELECT q.user_id, row_number() OVER (ORDER BY q.created_at, q.id) AS pos
                  FROM public.cash_game_waitlist q
                 WHERE q.game_id = g.id
                   AND ((q.status = 'waiting' AND q.created_at > now() - interval '24 hours')
                     OR (q.status = 'notified' AND q.updated_at > now() - interval '3 minutes'))
                 ORDER BY q.created_at, q.id
                 LIMIT 30) w), '[]'::jsonb)),
    'seat_changes_requested', (SELECT count(*) FROM public.cash_seat_change_requests q
                                WHERE q.game_id = g.id AND q.status = 'requested'),
    'me', v_me,
    'as_of', clock_timestamp());
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_cash_game_lobby(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_cash_game_lobby(uuid) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.fn_sync_club_staff_notice_group(p_club uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_conversation uuid;
  v_name text;
  v_owner_id uuid;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('club-staff-notice-group:' || p_club::text, 0));
  SELECT name, owner_id INTO v_name, v_owner_id FROM public.clubs WHERE id = p_club;
  IF NOT FOUND THEN
    DELETE FROM public.social_conversation_participants
     WHERE conversation_id IN (
       SELECT conversation_id FROM public.club_messenger_staff_notice_groups WHERE club_id = p_club
     );
    RETURN;
  END IF;

  SELECT conversation_id INTO v_conversation
    FROM public.club_messenger_staff_notice_groups
   WHERE club_id = p_club;

  IF v_conversation IS NULL AND EXISTS (
    SELECT 1
      FROM public.club_members m
     WHERE m.club_id = p_club
       AND m.is_active
       AND m.status IN ('active', 'approved')
       AND m.membership_lifecycle_status = 'active'
       AND (m.user_id = v_owner_id OR m.role IN ('owner', 'co_owner', 'admin', 'super_agent', 'agent', 'sub_agent'))
       AND public.fn_club_messenger_staff_role(p_club, m.user_id) IS NOT NULL
  ) THEN
    INSERT INTO public.social_conversations(is_group, is_request, group_name)
    VALUES (true, false, v_name || ' - Notice Board')
    RETURNING id INTO v_conversation;
    INSERT INTO public.club_messenger_staff_notice_groups(club_id, conversation_id)
    VALUES (p_club, v_conversation);
  END IF;

  IF v_conversation IS NULL THEN RETURN; END IF;

  UPDATE public.social_conversations
     SET group_name = v_name || ' - Notice Board'
   WHERE id = v_conversation
     AND group_name IS DISTINCT FROM (v_name || ' - Notice Board');

  DELETE FROM public.social_conversation_participants p
   WHERE p.conversation_id = v_conversation
     AND public.fn_club_messenger_staff_role(p_club, p.user_id) IS NULL;

  INSERT INTO public.social_conversation_participants(conversation_id, user_id)
  SELECT v_conversation, m.user_id
    FROM public.club_members m
   WHERE m.club_id = p_club
     AND m.is_active
     AND m.status IN ('active', 'approved')
     AND m.membership_lifecycle_status = 'active'
     AND (m.user_id = v_owner_id OR m.role IN ('owner', 'co_owner', 'admin', 'super_agent', 'agent', 'sub_agent'))
     AND public.fn_club_messenger_staff_role(p_club, m.user_id) IS NOT NULL
     AND NOT EXISTS (
       SELECT 1 FROM public.social_conversation_participants p
        WHERE p.conversation_id = v_conversation AND p.user_id = m.user_id
     );
END $function$;

REVOKE ALL ON FUNCTION public.fn_sync_club_staff_notice_group(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- @probe-exempt: public.sp_prune_hand_history background hand-history retention pruner with 20s statement_timeout; proved offline in test-database-cpu-wave2-hygiene.py without mutating live cursor during 12s install
CREATE OR REPLACE FUNCTION public.sp_prune_hand_history(p_batch integer DEFAULT 2500)
 RETURNS integer
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
 SET statement_timeout TO '20s'
AS $function$
DECLARE
  v_days integer;
  v_window interval;
  v_doomed uuid[];
  v_keepers uuid[];
  v_deleted integer := 0;
  v_round integer;
  -- THE SCAN RESUMES WHERE IT LEFT OFF (2026-10-26, migration 20261026133101).
  v_pass_length constant interval := interval '60 minutes';
  v_resume_after timestamptz;
  v_pass_started timestamptz;
  v_reached timestamptz;
  v_resume_id uuid;
  v_reached_id uuid;
BEGIN
  -- Retention never holds the maintenance lane while the platform is frozen.
  IF public.fn_platform_frozen() IS DISTINCT FROM false THEN RETURN 0; END IF;
  -- A waiting fixture reserves its turn on a lane used only by retention.
  IF pg_catalog.pg_try_advisory_xact_lock_shared(530090,2) IS NOT TRUE THEN RETURN 0; END IF;
  -- Preserve the original maintenance/settlement owner before any ledger read.
  IF pg_catalog.pg_try_advisory_xact_lock_shared(530090,1) IS NOT TRUE THEN RETURN 0; END IF;
  -- Recheck after admission before the policy and accounting reads.
  IF public.fn_platform_frozen() IS DISTINCT FROM false THEN RETURN 0; END IF;
  SELECT greatest(coalesce(horse_retention_days,8),1)
    INTO v_days FROM public.hand_history_retention_policy LIMIT 1;
  IF v_days IS NULL THEN v_days := 8; END IF;
  v_window := make_interval(days=>v_days);
  INSERT INTO smarter_private.hand_history_prune_cursor(singleton) VALUES(true) ON CONFLICT DO NOTHING;
  SELECT c.resume_after,c.pass_started_at,c.resume_id INTO v_resume_after,v_pass_started,v_resume_id
    FROM smarter_private.hand_history_prune_cursor c WHERE c.singleton FOR UPDATE;
  IF v_pass_started IS NULL OR (v_resume_after IS NOT NULL AND v_resume_id IS NULL
     AND v_pass_started<clock_timestamp()-v_pass_length) THEN
    v_resume_after := NULL;
    v_resume_id := NULL;
    v_pass_started := clock_timestamp();
  END IF;

  -- One raw page per original cron transaction; COMMIT releases both shared lanes.
  v_doomed := NULL;
  v_keepers := NULL;
  -- Bound the scan BEFORE accounting/F06 guards: LIMIT on eligible rows
  -- cannot bound the retained prefix. MATERIALIZED prevents guard pushdown.
  WITH scanned AS MATERIALIZED (
    SELECT hh.id,hh.created_at FROM public.hand_history hh
     WHERE hh.has_human IS FALSE
       AND hh.created_at<now()-v_window
       AND hh.created_at>=COALESCE(v_resume_after,'-infinity'::timestamptz)
       AND (v_resume_id IS NULL OR (hh.created_at,hh.id)>(v_resume_after,v_resume_id))
     ORDER BY hh.created_at,hh.id
     LIMIT LEAST(GREATEST(p_batch,1),75)
  ), cited AS MATERIALIZED (
    -- Skip unpacking all restoration-case JSONB arrays when scanned is empty.
    SELECT DISTINCT sr->>'id' AS id
      FROM smarter_private.original_inventory_restoration_cases rc,
           jsonb_array_elements(rc.source_refs) sr
     WHERE EXISTS (SELECT 1 FROM scanned)
       AND sr->>'kind' IN ('atomic_economics','signed_economics')
  ), candidates AS (
    SELECT hh.id,hh.players,hh.created_at,
           (hh.table_id IS NULL AND hh.tournament_id IS NULL
            AND hh.players = '[]'::jsonb) AS unattached
      FROM scanned scan CROSS JOIN LATERAL (
        SELECT locked.* FROM public.hand_history locked
         WHERE locked.id=scan.id FOR UPDATE SKIP LOCKED -- @lifecycle-exclusive-lock: locks only public.hand_history row for prune disposal; public.tournaments below is a read-only NOT EXISTS filter
      ) hh
     WHERE hh.has_human IS FALSE
       AND NOT EXISTS (SELECT 1 FROM smarter_private.hand_submissions original
         WHERE original.table_id=hh.table_id AND original.hand_number=hh.hand_number
           AND (original.request#>'{p_hand_row,has_human}') IS DISTINCT FROM 'false'::jsonb)
       AND NOT EXISTS (SELECT 1 FROM public.poker_diamond_jackpot_hits dj
         WHERE dj.table_id=hh.table_id AND dj.hand_number=hh.hand_number AND dj.paid)
       AND hh.reported IS NOT true
       AND NOT EXISTS (SELECT 1 FROM smarter_private.tournament_abort_hand_dispositions ad
                        WHERE ad.table_id=hh.table_id)
       AND smarter_private.horse_cash_retention_accounting_ready(hh.table_id,hh.hand_number)
       AND (hh.table_id IS NULL OR EXISTS (SELECT 1 FROM public.hand_atomic_commits a WHERE a.hand_id=hh.id AND a.table_id=hh.table_id AND a.hand_number=hh.hand_number AND isfinite(a.post_commit_completed_at) AND a.post_commit_completed_at<now()-v_window AND a.post_commit_result->>'ok'='true'))
       AND hh.created_at<now()-v_window
       AND NOT EXISTS (SELECT 1 FROM cited WHERE cited.id=hh.id::text)
       AND NOT EXISTS (
         SELECT 1 FROM public.bbj_payouts bp
          WHERE bp.table_id=hh.table_id AND bp.hand_number=hh.hand_number)
       AND NOT EXISTS (
         SELECT 1 FROM public.hand_projection_outbox o WHERE o.hand_id=hh.id)
       AND NOT EXISTS (
         SELECT 1 FROM public.tournament_knockout_candidates c
          WHERE c.hand_id=hh.id AND c.state='pending')
       AND (hh.tournament_id IS NULL OR NOT EXISTS (
         SELECT 1 FROM public.tournaments ut
          WHERE ut.id=hh.tournament_id
            AND (upper(COALESCE(ut.status::text,'')) NOT IN ('COMPLETED','CANCELLED','CANCELED')
                 OR COALESCE(ut.bounty_pool,0)>COALESCE(ut.bounty_pool_paid,0)
                 OR EXISTS (SELECT 1 FROM public.tournament_escrow ue
                             WHERE ue.tournament_id=ut.id AND ue.closed_at IS NULL))))
       AND NOT smarter_private.f06_hand_cards_unresolved(hh.table_id,hh.hand_number::bigint)
       AND NOT smarter_private.f06_movement_boundary_retained(hh.table_id,hh.hand_number::bigint)
       AND ((hh.table_id IS NULL AND hh.tournament_id IS NULL
             AND hh.players = '[]'::jsonb) OR EXISTS (
         SELECT 1 FROM public.tables tb
         LEFT JOIN public.tournaments t ON t.id=tb.tournament_id
          WHERE tb.id=hh.table_id
            AND (hh.tournament_id IS NULL
                 OR hh.tournament_id=tb.tournament_id)
            AND (
              (hh.tournament_id IS NULL AND tb.tournament_id IS NULL)
              OR (
                t.id IS NOT NULL
                AND NULLIF(btrim(t.variant::text),'') IS NOT NULL
                AND NULLIF(btrim(t.tournament_type::text),'') IS NOT NULL
                AND (
                  (lower(t.variant::text)<>'spin'
                   AND upper(t.tournament_type::text)<>'SPIN')
                  OR (upper(COALESCE(t.status::text,''))='COMPLETED'
                      AND EXISTS (
                        SELECT 1 FROM public.tournament_terminal_settlements terminal
                         WHERE terminal.tournament_id=t.id))
                  OR (upper(COALESCE(t.status::text,'')) IN ('CANCELLED','CANCELED')
                      AND EXISTS (
                        SELECT 1 FROM public.tournament_cancellation_receipts cancellation
                         WHERE cancellation.tournament_id=t.id))
                )
              )
            )
       ))
     ORDER BY hh.created_at
     LIMIT LEAST(GREATEST(p_batch,1),75)
  ), classified AS (
    SELECT c.id,c.created_at,
      CASE
        WHEN c.unattached THEN false
        WHEN jsonb_typeof(c.players) IS DISTINCT FROM 'array' THEN true
        WHEN jsonb_array_length(c.players)=0 THEN true
        ELSE EXISTS (
          SELECT 1
            FROM jsonb_array_elements(c.players) e
            LEFT JOIN public.profiles p ON p.id=(CASE
              WHEN length(e.value->>'userId')=36
               AND pg_catalog.regexp_like(
                 e.value->>'userId',
                 '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
               )
              THEN (e.value->>'userId')::uuid END)
           WHERE p.id IS NULL OR p.is_horse IS NOT true)
      END AS is_human
      FROM candidates c
  )
  SELECT array_agg(id) FILTER (WHERE is_human IS false),
         array_agg(id) FILTER (WHERE is_human IS DISTINCT FROM false),
         (SELECT created_at FROM scanned ORDER BY created_at DESC,id DESC LIMIT 1),
         (SELECT id FROM scanned ORDER BY created_at DESC,id DESC LIMIT 1)
    INTO v_doomed,v_keepers,v_reached,v_reached_id FROM classified;

  IF v_reached IS NULL THEN
    v_resume_after := now()-v_window;
    v_resume_id := NULL;
  ELSE
    v_resume_after := v_reached;
    v_resume_id := v_reached_id;
    IF v_keepers IS NOT NULL AND cardinality(v_keepers)>0 THEN
      UPDATE public.hand_history SET has_human=true WHERE id=ANY(v_keepers);
    END IF;
    IF v_doomed IS NOT NULL AND cardinality(v_doomed)>0 THEN
      PERFORM smarter_private.hand_submission_retention_disposal(v_doomed,
        'Retention pruned this settled hand under the horse hand-history policy; its durable record (atomic commit and history) has aged out, so the retained settlement request is closed here and must never be applied again. Zero credit: the hand settled when it was played.');
      PERFORM smarter_private.compact_horse_settlement_keys(v_doomed);
      PERFORM smarter_private.compact_horse_cash_play_contents(v_doomed);
      PERFORM smarter_private.archive_pruned_hand_index(v_doomed);
      DELETE FROM public.hand_atomic_commits WHERE hand_id=ANY(v_doomed);
      DELETE FROM public.hand_history WHERE id=ANY(v_doomed);
      GET DIAGNOSTICS v_round=ROW_COUNT;
      v_deleted := v_deleted+v_round;
    END IF;
  END IF;
  UPDATE smarter_private.hand_history_prune_cursor
     SET resume_after=v_resume_after,resume_id=v_resume_id,pass_started_at=v_pass_started,updated_at=clock_timestamp()
   WHERE singleton;
  RETURN v_deleted;
END;
$function$;

REVOKE ALL ON FUNCTION public.sp_prune_hand_history(integer) FROM PUBLIC, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- PART 7: Scoped work_mem upgrades for temp-disk spillers, ca_hand_facts HOT
--         fillfactor=90, and top-of-hour (:00) pg_cron de-collision
-- ---------------------------------------------------------------------------
ALTER FUNCTION public.fn_ca_burnin_gate_tick() SET work_mem = '128MB';
SELECT public.fn_ca_declare_guard_redefinition(
  'fn_ca_burnin_gate_tick',
  '20261221124932_cpu_wave2_hot_indexes_triggers_rpcs_and_work_mem'
);

ALTER FUNCTION public.fn_ca_horse_exposure_watch(timestamp with time zone, boolean) SET work_mem = '128MB';
ALTER FUNCTION public.fn_refresh_player_stats(timestamp with time zone) SET work_mem = '128MB';
ALTER FUNCTION public.fn_spin_unpaid_check(integer) SET work_mem = '128MB';
ALTER FUNCTION smarter_private.weekly_union_books_due() SET work_mem = '256MB';
ALTER FUNCTION public.fn_ca_ratchet_watch() SET work_mem = '256MB';

ALTER TABLE public.ca_hand_facts SET (
  fillfactor = 90,
  autovacuum_freeze_max_age = 126000000,
  autovacuum_vacuum_threshold = 50000,
  autovacuum_vacuum_insert_threshold = 50000,
  autovacuum_vacuum_insert_scale_factor = 0.0,
  autovacuum_vacuum_scale_factor = 0.01,
  autovacuum_analyze_scale_factor = 0.02
);

DO $stagger_top_of_hour_crons$
DECLARE
  v_rec record;
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM pg_catalog.pg_proc p
      JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'cron'
       AND p.proname = 'alter_job'
  ) THEN
    RETURN;
  END IF;

  FOR v_rec IN
    SELECT j.jobid, s.new_schedule
      FROM cron.job j
      JOIN (
        VALUES
          ('cleanup-hole-cards', '0 */6 * * *', '43 */6 * * *'),
          ('home-group-stale-sweep', '0 2 * * *', '22 2 * * *'),
          ('home-view-log-prune', '0 3 * * *', '27 3 * * *'),
          ('home-groups-quality-refresh', '0 4 * * *', '49 4 * * *'),
          ('home-games-recurring-generate', '0 5 * * *', '11 5 * * *'),
          ('home-host-pending-nudge', '0 9 * * *', '19 9 * * *'),
          ('home-game-recap-prompt', '0 10 * * *', '21 10 * * *'),
          ('ca-revenue-digest-weekly', '0 13 * * 1', '33 13 * * 1')
      ) AS s(jobname, old_schedule, new_schedule)
        ON j.jobname = s.jobname
       AND j.schedule = s.old_schedule
  LOOP
    PERFORM cron.alter_job(v_rec.jobid, schedule := v_rec.new_schedule);
  END LOOP;
END $stagger_top_of_hour_crons$;

-- ---------------------------------------------------------------------------
-- PART 8: Mandatory runtime function probes (unwound via probe-unwind)
-- ---------------------------------------------------------------------------
-- @probe-for: public.fn_publish_club_roster
DO $probe_publish_club_roster$
BEGIN
  PERFORM public.fn_publish_club_roster(NULL::uuid);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe_publish_club_roster$;

-- @probe-for: public.fn_publish_member_record_user
DO $probe_publish_member_record_user$
BEGIN
  PERFORM public.fn_publish_member_record_user(NULL::uuid);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe_publish_member_record_user$;

-- @probe-for: public.fn_plo_lightning_post_human_demand
DO $probe_plo_lightning_post_human_demand$
BEGIN
  PERFORM public.fn_plo_lightning_post_human_demand();
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe_plo_lightning_post_human_demand$;

-- @probe-for: public.fn_get_user_conversations
DO $probe_get_user_conversations$
BEGIN
  PERFORM set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000000', true);
  PERFORM set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-000000000000","role":"authenticated"}', true);
  PERFORM * FROM public.fn_get_user_conversations('00000000-0000-0000-0000-000000000000'::uuid, NULL::uuid);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe_get_user_conversations$;

-- @probe-for: public.get_club_home
DO $probe_get_club_home$
BEGIN
  PERFORM public.get_club_home('00000000-0000-0000-0000-000000000000');
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe_get_club_home$;

-- @probe-for: public.fn_cash_game_lobby
DO $probe_cash_game_lobby$
BEGIN
  BEGIN
    PERFORM public.fn_cash_game_lobby('00000000-0000-0000-0000-000000000000'::uuid);
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE 'GAME_NOT_FOUND:%' THEN RAISE; END IF;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe_cash_game_lobby$;

-- @probe-for: public.fn_sync_club_staff_notice_group
DO $probe_sync_club_staff_notice_group$
BEGIN
  PERFORM public.fn_sync_club_staff_notice_group('00000000-0000-0000-0000-000000000000'::uuid);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe_sync_club_staff_notice_group$;

COMMIT;

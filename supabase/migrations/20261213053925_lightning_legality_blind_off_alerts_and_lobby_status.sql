-- 20261213053925_lightning_legality_blind_off_alerts_and_lobby_status.sql
--
-- Reserved on 2026-12-13 UTC (verified unique across tree, origin/main, and
-- every sibling worktree on this machine).
--
-- WHAT THIS CHANGES, AND WHY (2026-12-13, Wave 1 SQL Core Fixes, Observation
-- Alerts, Lobby Status Enrichment, and Classic Cash RG/Restricted Parity):
--
--   1. fn_lightning_player_legality, fn_lightning_form_hand &
--      fn_lightning_instance_begin_dealing:
--      Exempt confirmed blind-offs (fn_lightning_hands_owed(ps.id, true) > 0)
--      across the remaining non-compliance refusal arms in
--      fn_lightning_player_legality so a blinded-off seat can always finish its
--      Hit-and-Run / Big Win hand obligation:
--        - SITTING_OUT (when NOT leave_pending; defense in depth against
--          transient sit-out races, plus matching ANCHOR_LEFT /
--          POOL_SESSION_NOT_ACTIVE arms)
--        - CASH_HOURLY_CAP_DRAIN (blind-off finishes so the draining table can
--          empty)
--        - LIGHTNING_JOINS_DISABLED (already-seated anchor re-entering to blind
--          off must still deal)
--        - MULTI_TABLE_LIMIT (disconnected player playing 2 other clusters must
--          still complete blind-off on cluster #3)
--      TOP_UP_PENDING remains strictly enforced in matcher and formation to
--      protect unresolved table_pending_addons across hand boundaries (incident
--      b1d02d32); instead, uncharged lightning_top_up_intents are cancelled via
--      smarter_private.lightning_top_up_finish(..., 'blind_off') when blind-off
--      starts. Both fn_lightning_form_hand and fn_lightning_instance_begin_dealing
--      receive anchored parity patches (preserving ACL/owner/prosecdef) so the
--      formation and deal barriers admit the exact confirmed blind-off
--      candidates the matcher plans (DISCONNECTED, SITTING_OUT,
--      MULTI_TABLE_LIMIT). RG_EXCLUDED and RESTRICTED remain strictly refused
--      by the matcher as compliance gates and are handled by waiver below.
--
--   2. fn_lightning_pool_enter:
--      - Checks restrictions_enforced AND fn_ca_player_restricted(s.user_id,
--        'cash') beside the fn_rg_require_not_excluded door check (matcher
--        parity).
--      - When NOT fn_lightning_joins_enabled(g.id), checks whether the anchor's
--        open cash_player_session already has hr_blind_off = true; admits
--        re-entry for confirmed blind-offs while continuing to return NULL for
--        newcomers.
--
--   3. fn_lightning_blind_off_waive:
--      - Extends waiver to p_reason = 'restricted' with a self-enforcing guard
--        (ca_operator_policy.restrictions_enforced AND
--        fn_ca_player_restricted(p_player_id, 'cash')) covering both confirmed
--        and unconfirmed owed hands, identical in safety to 'rg_limit'.
--      - Resolves cluster_id cleanly (coalesce(p_cluster_id, tables.cluster_id))
--        and skips cash_cluster_events when NULL so standalone Classic Cash
--        tables without a cluster row never hit game_id NOT NULL.
--
--   4. fn_lightning_reap_expired_disconnects:
--      - Adds RESTRICTED parity beside RG_EXCLUDED: waives owed hands via
--        fn_lightning_blind_off_waive(..., 'restricted') and closes the pool
--        session with exit_reason = 'restricted' (excluded from player_expired),
--        preserving exact canonical lock order (FOR UPDATE OF ps SKIP LOCKED ->
--        ORDER BY batch.player_id, batch.id).
--
--   5. fn_cash_session_set_blind_off:
--      - On Lightning anchors when fn_lightning_pool_enter returns NULL: waives
--        on RESTRICTED ('restricted') alongside RG_EXCLUDED ('rg_limit'),
--        preserving tables -> table_seats -> lightning_pool_session ->
--        cash_player_session canonical lock order.
--      - On non-Lightning (Classic Cash / Must Move) tables when turning
--        blind-off ON: waives owed Hit-and-Run / Big Win hands via
--        fn_lightning_blind_off_waive when RG_EXCLUDED or RESTRICTED.
--
--   6. fn_cash_session_evaluate (Classic Cash & Must Move Parity):
--      - On non-Lightning cash tables, when a seated player owes hands
--        (v_left > 0) and is RG_EXCLUDED or RESTRICTED (with
--        restrictions_enforced), waives hr_completed = true and
--        hr_big_win_played = greatest(v_bw_played, v_bw_req) inside the
--        existing player_id-ordered FOR UPDATE lock, returns leave_locked = false
--        / hands_remaining = 0, and records a blind_off_waived audit event when
--        the table belongs to a cluster.
--
--   7. fn_lightning_alert_sweep (Observation-Only Alerts):
--      - Adds 3 observation-only checks to c_checks and Section C state-page
--        auto-resolution (zero mutations to seats, sessions, or clusters):
--          a) stranded_anchor_seat (> 5 min active Lightning seat with no open
--             pool session and no live hand)
--          b) stalled_blind_off (> 15 min without hand progress on hr_blind_off
--             with owed hands while cluster or physical table actively settles)
--          c) stuck_leave_pending (> 5 min leave_pending seat with no live
--             Lightning or physical hand)
--
--   8. fn_cash_game_lobby (Read-Only Seat Status Enrichment):
--      - Enriches each seat entry in v_tables -> seats with leave_pending,
--        hr_blind_off, and hr_hands_remaining via a single-row LATERAL join to
--        open cash_player_session, preserving exact authenticated/service_role
--        ACLs (never anon).
--
-- Single bounded atomic transaction (1s lock_timeout, 5s statement_timeout).
-- Zero existing seat or money rows modified. Zero horse branches (Law 10.5).
-- @live-proof: (md5(pg_get_functiondef('public.fn_lightning_player_legality(uuid,timestamp with time zone,uuid[],jsonb)'::regprocedure)) = '840a4181ddadc3e12be82c5768f79780' AND md5(pg_get_functiondef('public.fn_lightning_form_hand(uuid,uuid[],smallint,smallint,uuid,interval,interval,timestamp with time zone,text,uuid,jsonb)'::regprocedure)) = '1c9ad5a5905372a8807f7ce8d7ae8885' AND md5(pg_get_functiondef('public.fn_lightning_instance_begin_dealing(uuid,interval,timestamp with time zone)'::regprocedure)) = 'c8f783c6f1a0fd2cf63cdd87880dc0ff' AND md5(pg_get_functiondef('public.fn_lightning_pool_enter(uuid,timestamp with time zone)'::regprocedure)) = 'ce08ecdc5514e572819999d98823fc1d' AND md5(pg_get_functiondef('public.fn_lightning_blind_off_waive(uuid,uuid,uuid,text)'::regprocedure)) = '36ca8468c5ee55c623861f6e54f02365' AND md5(pg_get_functiondef('public.fn_lightning_reap_expired_disconnects(uuid,timestamp with time zone,integer)'::regprocedure)) = '9076ac41b24afb562ce4f17074f32331' AND md5(pg_get_functiondef('public.fn_cash_session_set_blind_off(uuid,uuid,boolean)'::regprocedure)) = '40e87bbe416879987558db61ae9bc22f' AND md5(pg_get_functiondef('public.fn_cash_session_evaluate(uuid,jsonb)'::regprocedure)) = 'c7739019f40ed86358ff4b4c60b7231e' AND md5(pg_get_functiondef('public.fn_lightning_alert_sweep(timestamp with time zone)'::regprocedure)) = 'cc9429ddf1ce4d9c79f5fca5ce3df039' AND md5(pg_get_functiondef('public.fn_cash_game_lobby(uuid)'::regprocedure)) = 'a75d5fa328a88ca04c906075919962cb')

BEGIN;

SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '5s';

DO $pre_images$
BEGIN
  IF md5(pg_get_functiondef('public.fn_lightning_player_legality(uuid,timestamp with time zone,uuid[],jsonb)'::regprocedure))
       IS DISTINCT FROM '198c1735d891e5cc4afb018a35552f5c' THEN
    RAISE EXCEPTION 'LIGHTNING_WAVE1_PREIMAGE_DRIFTED: fn_lightning_player_legality';
  END IF;
  IF md5(pg_get_functiondef('public.fn_lightning_form_hand(uuid,uuid[],smallint,smallint,uuid,interval,interval,timestamp with time zone,text,uuid,jsonb)'::regprocedure))
       IS DISTINCT FROM 'a43e5ca5a39f8dd452eee32b0c4b9c57' THEN
    RAISE EXCEPTION 'LIGHTNING_WAVE1_PREIMAGE_DRIFTED: fn_lightning_form_hand';
  END IF;
  IF md5(pg_get_functiondef('public.fn_lightning_instance_begin_dealing(uuid,interval,timestamp with time zone)'::regprocedure))
       IS DISTINCT FROM '8a45171bf7d64797cef0f063535b52d7' THEN
    RAISE EXCEPTION 'LIGHTNING_WAVE1_PREIMAGE_DRIFTED: fn_lightning_instance_begin_dealing';
  END IF;
  IF md5(pg_get_functiondef('public.fn_lightning_pool_enter(uuid,timestamp with time zone)'::regprocedure))
       IS DISTINCT FROM '96e362dbbb5438ce3052af94a2e18fb5' THEN
    RAISE EXCEPTION 'LIGHTNING_WAVE1_PREIMAGE_DRIFTED: fn_lightning_pool_enter';
  END IF;
  IF md5(pg_get_functiondef('public.fn_lightning_blind_off_waive(uuid,uuid,uuid,text)'::regprocedure))
       IS DISTINCT FROM 'f2093cab9c8d670f0235db6795b3d43c' THEN
    RAISE EXCEPTION 'LIGHTNING_WAVE1_PREIMAGE_DRIFTED: fn_lightning_blind_off_waive';
  END IF;
  IF md5(pg_get_functiondef('public.fn_lightning_reap_expired_disconnects(uuid,timestamp with time zone,integer)'::regprocedure))
       IS DISTINCT FROM '9a4f520e526e798228b67e504071107b' THEN
    RAISE EXCEPTION 'LIGHTNING_WAVE1_PREIMAGE_DRIFTED: fn_lightning_reap_expired_disconnects';
  END IF;
  IF md5(pg_get_functiondef('public.fn_cash_session_set_blind_off(uuid,uuid,boolean)'::regprocedure))
       IS DISTINCT FROM '4b3dca348ecb107fedb9f135b1930d23' THEN
    RAISE EXCEPTION 'LIGHTNING_WAVE1_PREIMAGE_DRIFTED: fn_cash_session_set_blind_off';
  END IF;
  IF md5(pg_get_functiondef('public.fn_cash_session_evaluate(uuid,jsonb)'::regprocedure))
       IS DISTINCT FROM 'a97048c61ac5b3ee356b48d5466be554' THEN
    RAISE EXCEPTION 'LIGHTNING_WAVE1_PREIMAGE_DRIFTED: fn_cash_session_evaluate';
  END IF;
  IF md5(pg_get_functiondef('public.fn_lightning_alert_sweep(timestamp with time zone)'::regprocedure))
       IS DISTINCT FROM 'bc1d6fdf30e82e7fce70748c1a42144d' THEN
    RAISE EXCEPTION 'LIGHTNING_WAVE1_PREIMAGE_DRIFTED: fn_lightning_alert_sweep';
  END IF;
  IF md5(pg_get_functiondef('public.fn_cash_game_lobby(uuid)'::regprocedure))
       IS DISTINCT FROM '5b8e95d8dbf24968f89e4e82136d31ec' THEN
    RAISE EXCEPTION 'LIGHTNING_WAVE1_PREIMAGE_DRIFTED: fn_cash_game_lobby';
  END IF;
END $pre_images$;

-- 1. fn_lightning_player_legality: exempt confirmed blind-offs on the 4
--    remaining non-compliance refusal arms (SITTING_OUT, CASH_HOURLY_CAP_DRAIN,
--    LIGHTNING_JOINS_DISABLED, MULTI_TABLE_LIMIT) and prevent ANCHOR_LEFT /
--    POOL_SESSION_NOT_ACTIVE from overriding a transient sit-out race while
--    hr_blind_off is confirmed with hands owed. TOP_UP_PENDING remains
--    strictly enforced so unresolved table_pending_addons are never bypassed.
DROP FUNCTION IF EXISTS public.fn_lightning_player_legality(uuid, timestamp with time zone, uuid[]);

CREATE OR REPLACE FUNCTION public.fn_lightning_player_legality(
  p_cluster_id uuid,
  p_now timestamp with time zone,
  p_disconnected uuid[],
  p_player_platforms jsonb DEFAULT NULL::jsonb
)
RETURNS TABLE(
  player_id uuid,
  pool_session_id uuid,
  pool_slot_id uuid,
  legal boolean,
  reason_code text,
  detail jsonb
)
LANGUAGE sql
STABLE
SET search_path TO 'public', 'pg_temp'
AS $function$
  -- MATERIALIZED, twice: an inlined CTE substitutes its expressions into
  -- every reference, which would ask the configuration once per player and
  -- run the whole reason chain once per use of its answer.
  WITH g AS MATERIALIZED (
    SELECT cg.id AS cluster_id, cg.cluster_mode, coalesce(cg.lightning_enabled, false) AS enabled,
           cg.cluster_epoch,
           EXISTS (SELECT 1 FROM public.cash_cluster_epoch e
                    WHERE e.cluster_id = cg.id AND e.epoch = cg.cluster_epoch AND e.ended_at IS NULL) AS epoch_open,
           public.fn_platform_frozen() AS platform_frozen, public.fn_cash_hourly_table_drain_candidate() AS hourly_drain_table_id,
           -- THE SEAT DOOR'S GATE: fn_ca_refuse_restricted_entry refuses only
           -- when the operator policy enforces restrictions, and otherwise
           -- only observes. The matcher follows the door.
           coalesce((SELECT op.restrictions_enforced FROM public.ca_operator_policy op LIMIT 1), false) AS restrictions_enforced,
           public.fn_lightning_config(cg.id) AS lcfg
      FROM public.cash_games cg
     WHERE cg.id = p_cluster_id
  ), f AS (
    SELECT g.cluster_id, g.cluster_mode, g.enabled, g.cluster_epoch, g.epoch_open, g.platform_frozen,
           g.restrictions_enforced, g.hourly_drain_table_id,
           -- LIGHTNING PHASE 8 (20261007212735), TIGHTENED BY 20261008043021:
           -- the caller names each player's platform; missing or anything
           -- else is the NARROWEST limit (mobile), so an unreported platform
           -- can never buy a wider limit than the client would enforce.
           CASE WHEN (p_player_platforms ->> ps.player_id::text) IN ('desktop', 'tablet', 'mobile')
                THEN p_player_platforms ->> ps.player_id::text ELSE 'mobile' END AS platform,
           coalesce(((g.lcfg -> 'multi_table_limit') ->> CASE WHEN (p_player_platforms ->> ps.player_id::text) IN ('desktop', 'tablet', 'mobile')
                                                    THEN p_player_platforms ->> ps.player_id::text ELSE 'mobile' END)::integer,
                    2) AS multi_table_limit,
           ps.player_id, ps.id AS pool_session_id, ps.state AS pool_state, ps.cluster_epoch AS pool_epoch,
           ps.anchor_seat_id,
           ps.stop_requested_at,
           -- LIGHTNING PHASE 13 (20261009235505): when the pool closed to
           -- newcomers, and when this session entered it.
           ps.entered_at AS pool_entered_at,
           CASE WHEN (g.lcfg ->> 'lightning_joins_enabled')::boolean IS FALSE
                THEN (g.lcfg ->> 'lightning_joins_disabled_at')::timestamptz END AS joins_closed_at,
           sl.id AS slot_id, sl.cluster_epoch AS slot_epoch, sl.pool_session_id AS slot_session_id,
           cps.id AS cash_session_id, cps.closed_at AS cash_session_closed_at,
           ts.id AS seat_id, tb.id AS anchor_table_id, ts.left_at AS seat_left_at, ts.user_id AS seat_user_id,
           coalesce(ts.is_sitting_out, false) AS seat_sitting_out,
           coalesce(ts.leave_pending, false) AS seat_leave_pending,
           tb.cluster_id AS seat_cluster_id, coalesce(tb.is_deleted, false) AS table_deleted,
           coalesce(tb.lifecycle, '') AS table_lifecycle
      FROM g
      JOIN public.lightning_pool_session ps
        ON ps.cluster_id = g.cluster_id AND ps.exited_at IS NULL
      LEFT JOIN public.lightning_pool_slot sl
        ON sl.cluster_id = ps.cluster_id AND sl.player_id = ps.player_id AND sl.closed_at IS NULL
      LEFT JOIN public.cash_player_session cps ON cps.id = ps.cash_player_session_id
      LEFT JOIN public.table_seats ts ON ts.id = ps.anchor_seat_id
      LEFT JOIN public.tables tb ON tb.id = ts.table_id
  ), c AS MATERIALIZED (
    SELECT f.*, CASE
        WHEN coalesce(f.cluster_mode, '') NOT IN ('lightning', 'frozen', 'paused') THEN 'CLUSTER_NOT_LIGHTNING'
        WHEN f.cluster_mode IN ('frozen', 'paused') THEN 'CLUSTER_FROZEN'
        WHEN NOT f.enabled THEN 'LIGHTNING_DISABLED'
        WHEN f.platform_frozen THEN 'PLATFORM_FROZEN'
        WHEN f.pool_epoch IS DISTINCT FROM f.cluster_epoch OR NOT f.epoch_open THEN 'WRONG_EPOCH'
        WHEN f.cash_session_id IS NULL OR f.cash_session_closed_at IS NOT NULL
             OR f.pool_state = 'closed' THEN 'SESSION_CLOSED'
        WHEN f.pool_state IN ('joining', 'eligibility_check') THEN 'POOL_SESSION_NOT_ACTIVE'
        WHEN f.pool_state = 'leaving' OR f.seat_leave_pending THEN 'CASHOUT_PENDING'
        WHEN f.seat_id IS NULL OR f.seat_left_at IS NOT NULL
             OR f.seat_user_id IS DISTINCT FROM f.player_id
             OR f.seat_cluster_id IS DISTINCT FROM f.cluster_id
             OR f.table_deleted OR f.table_lifecycle = 'closed' THEN 'ANCHOR_LEFT'
        -- BLIND-OFF EXEMPTIONS (20261213053925): a confirmed blind-off owing
        -- hands (fn_lightning_hands_owed(..., true) > 0) stays dealable across
        -- transient sit-out races (when not leave_pending). TOP_UP_PENDING is
        -- NOT bypassed here so unresolved table_pending_addons remain protected
        -- across the hand boundary (uncharged lightning_top_up_intents are
        -- cancelled on blind-off start via lightning_top_up_finish).
        WHEN (f.pool_state = 'sit_out' OR f.seat_sitting_out)
             AND (f.seat_leave_pending OR public.fn_lightning_hands_owed(f.pool_session_id, true) = 0) THEN 'SITTING_OUT'
        WHEN smarter_private.lightning_top_up_pending(f.anchor_seat_id) THEN 'TOP_UP_PENDING'
        WHEN coalesce(public.fn_lightning_pool_stack(f.pool_session_id), 0) <= 0 THEN 'NO_STACK'
        -- THE POPULATION'S PREDICATE HAS THE LAST WORD ON THE ANCHOR: anything
        -- it refuses that the arms above did not name is still refused, except
        -- a transient sit-out on a confirmed blind-off (all other anchor checks
        -- already ran above).
        WHEN NOT public.fn_lightning_anchor_is_live_eligible(f.anchor_seat_id, f.cluster_id, f.player_id)
             AND NOT (f.seat_sitting_out AND NOT f.seat_leave_pending
                      AND public.fn_lightning_hands_owed(f.pool_session_id, true) > 0) THEN 'ANCHOR_LEFT'
        WHEN f.restrictions_enforced AND public.fn_ca_player_restricted(f.player_id, 'cash') THEN 'RESTRICTED'
        WHEN (public.fn_rg_require_not_excluded(f.player_id) ->> 'ok')::boolean IS DISTINCT FROM true THEN 'RG_EXCLUDED'
        -- A LIGHTNING BLIND OFF ALWAYS COMPLETES (20261109224717): a confirmed
        -- blind off that still owes hands is dealt with nobody at the client;
        -- its hand host checks or folds the seat (fn_lightning_blind_off_players).
        WHEN (f.pool_state = 'disconnected'
              OR f.player_id = ANY (coalesce(p_disconnected, ARRAY[]::uuid[])))
             AND public.fn_lightning_hands_owed(f.pool_session_id, true) = 0 THEN 'DISCONNECTED'
        WHEN f.pool_state IS NULL
             OR (f.pool_state NOT IN ('active', 'disconnected')
                 AND NOT (f.pool_state = 'sit_out' AND NOT f.seat_leave_pending
                          AND public.fn_lightning_hands_owed(f.pool_session_id, true) > 0)) THEN 'POOL_SESSION_NOT_ACTIVE'
        WHEN EXISTS (SELECT 1 FROM public.lightning_reservation r
                      WHERE r.cluster_id = f.cluster_id AND r.player_id = f.player_id
                        AND r.state IN ('pending', 'committed'))
             AND NOT public.fn_lightning_player_in_hand(f.player_id, f.cluster_id) THEN 'ALREADY_RESERVED'
        WHEN public.fn_lightning_player_in_hand(f.player_id, f.cluster_id) THEN 'IN_HAND'
        -- LIGHTNING PHASE 10 (20261008111425): a player who pressed Stop
        -- Playing is never matched into another hand. After the hand arms,
        -- so a stopper still playing reads IN_HAND until the hand lets go.
        -- LIGHTNING PHASE 13 (20261009235505): a session that entered after
        -- an operator closed joins is held; everyone already in plays on.
        -- Confirmed blind-offs remain exempt on hourly-cap drain, disabled
        -- joins, standing stop, and cross-cluster multi-table cap so owed
        -- hands always drain to zero instead of stranding the seat.
        WHEN f.anchor_table_id = f.hourly_drain_table_id
             AND public.fn_lightning_hands_owed(f.pool_session_id, true) = 0 THEN 'CASH_HOURLY_CAP_DRAIN'
        WHEN f.joins_closed_at IS NOT NULL AND f.pool_entered_at >= f.joins_closed_at
             AND public.fn_lightning_hands_owed(f.pool_session_id, true) = 0 THEN 'LIGHTNING_JOINS_DISABLED'
        WHEN f.stop_requested_at IS NOT NULL
             AND public.fn_lightning_hands_owed(f.pool_session_id, true) = 0 THEN 'STOP_REQUESTED'
        WHEN f.slot_id IS NULL OR f.slot_epoch IS DISTINCT FROM f.cluster_epoch
             OR f.slot_session_id IS DISTINCT FROM f.pool_session_id THEN 'SLOT_NOT_OPEN'
        WHEN (SELECT count(DISTINCT r.cluster_id)
                FROM public.lightning_reservation r
                JOIN public.lightning_instance i ON i.id = r.lightning_instance_id
               WHERE r.player_id = f.player_id AND r.cluster_id <> f.cluster_id
                 AND r.state = 'committed'
                 AND i.state IN ('forming', 'reserved', 'dealing', 'settling')) >= f.multi_table_limit
             AND public.fn_lightning_hands_owed(f.pool_session_id, true) = 0 THEN 'MULTI_TABLE_LIMIT'
      END AS code
      FROM f
  )
  SELECT c.player_id, c.pool_session_id, c.slot_id,
         c.code IS NULL,
         c.code,
         jsonb_strip_nulls(jsonb_build_object(
           'cluster_mode', c.cluster_mode, 'cluster_epoch', c.cluster_epoch,
           'pool_epoch', c.pool_epoch, 'slot_epoch', c.slot_epoch, 'pool_state', c.pool_state,
           'anchor_seat_id', c.anchor_seat_id))
         || CASE c.code
              WHEN 'RG_EXCLUDED' THEN jsonb_build_object('responsible_gaming', public.fn_rg_require_not_excluded(c.player_id))
              WHEN 'RESTRICTED' THEN jsonb_build_object('restriction_scope', 'cash',
                'restriction_reason', (public.fn_ca_player_restriction_for(c.player_id, 'cash')).reason_code)
              WHEN 'MULTI_TABLE_LIMIT' THEN jsonb_build_object('multi_table_limit', c.multi_table_limit, 'platform', c.platform,
                'live_hands_elsewhere', (SELECT count(DISTINCT r.cluster_id)
                                           FROM public.lightning_reservation r
                                           JOIN public.lightning_instance i ON i.id = r.lightning_instance_id
                                          WHERE r.player_id = c.player_id AND r.cluster_id <> c.cluster_id
                                            AND r.state = 'committed'
                                            AND i.state IN ('forming', 'reserved', 'dealing', 'settling')))
              WHEN 'LIGHTNING_JOINS_DISABLED' THEN jsonb_build_object('joins_disabled_at', c.joins_closed_at)
              WHEN 'STOP_REQUESTED' THEN jsonb_build_object('stop_requested_at', c.stop_requested_at)
              WHEN 'DISCONNECTED' THEN jsonb_build_object('reported_disconnected',
                c.player_id = ANY (coalesce(p_disconnected, ARRAY[]::uuid[])))
              ELSE '{}'::jsonb
            END
    FROM c
   ORDER BY c.player_id;
$function$;
REVOKE ALL ON FUNCTION public.fn_lightning_player_legality(uuid, timestamp with time zone, uuid[], jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_lightning_player_legality(uuid, timestamp with time zone, uuid[], jsonb) TO service_role;

-- 1b. fn_lightning_form_hand: anchored parity patch so the formation barrier
--     admits the exact confirmed blind-off candidates fn_lightning_player_legality
--     declared legal (disconnected, sit_out, multi-table limit) while keeping
--     the top_up_pending barrier strictly intact.
DO $patch_form_hand$
DECLARE
  v_sig           constant regprocedure := 'public.fn_lightning_form_hand(uuid,uuid[],smallint,smallint,uuid,interval,interval,timestamp with time zone,text,uuid,jsonb)'::regprocedure;
  v_def           text := pg_get_functiondef(v_sig);
  v_acl_before    aclitem[];
  v_sec_before    boolean;
  v_owner_before  oid;
  v_acl_after     aclitem[];
  v_sec_after     boolean;
  v_owner_after   oid;
  v_o2            constant text := $o2$       AND ps.exited_at IS NULL AND ps.state = 'active'
       AND public.fn_lightning_pool_stack(ps.id) > 0
       -- THE SAME QUESTION THE POPULATION ASKS (2026-09-26): the anchor seat is
       -- live eligible - not left, not sitting out, not leaving, chips on it,
       -- at a live table of this Cluster, held by this player - and the cash
       -- session the pool session is subordinate to is still open.
       AND public.fn_lightning_anchor_is_live_eligible(ps.anchor_seat_id, g.id, ps.player_id)
       AND NOT smarter_private.lightning_top_up_pending(ps.anchor_seat_id)$o2$;
  v_n2            constant text := $n2$       AND ps.exited_at IS NULL
       AND (ps.state = 'active'
            OR (ps.state IN ('disconnected', 'sit_out')
                AND public.fn_lightning_hands_owed(ps.id, true) > 0))
       AND public.fn_lightning_pool_stack(ps.id) > 0
       -- THE SAME QUESTION THE POPULATION ASKS (2026-09-26): the anchor seat is
       -- live eligible - not left, not sitting out, not leaving, chips on it,
       -- at a live table of this Cluster, held by this player - and the cash
       -- session the pool session is subordinate to is still open.
       -- Confirmed blind-offs owing hands stay eligible across transient
       -- sit-out races, matching fn_lightning_player_legality.
       AND (public.fn_lightning_anchor_is_live_eligible(ps.anchor_seat_id, g.id, ps.player_id)
            OR (public.fn_lightning_hands_owed(ps.id, true) > 0
                AND EXISTS (SELECT 1 FROM public.table_seats ts_bo
                              JOIN public.tables tb_bo ON tb_bo.id = ts_bo.table_id
                             WHERE ts_bo.id = ps.anchor_seat_id
                               AND tb_bo.cluster_id = g.id
                               AND coalesce(tb_bo.is_deleted, false) = false
                               AND coalesce(tb_bo.lifecycle, '') <> 'closed'
                               AND ts_bo.left_at IS NULL
                               AND ts_bo.user_id = ps.player_id
                               AND coalesce(ts_bo.leave_pending, false) = false
                               AND coalesce(ts_bo.stack, 0) > 0)))
       AND NOT smarter_private.lightning_top_up_pending(ps.anchor_seat_id)$n2$;
  v_o3            constant text := $o3$             coalesce((v_mtl ->> p.platform)::integer, 2) AS limit_n
        FROM (SELECT DISTINCT (x ->> 'player_id')::uuid AS pid,
                     CASE WHEN (p_player_platforms ->> (x ->> 'player_id')) IN ('desktop', 'tablet', 'mobile')
                          THEN p_player_platforms ->> (x ->> 'player_id') ELSE 'mobile' END AS platform
                FROM jsonb_array_elements(v_seats) x) p) q
     WHERE q.live > q.limit_n$o3$;
  v_n3            constant text := $n3$             coalesce((v_mtl ->> p.platform)::integer, 2) AS limit_n,
             public.fn_lightning_hands_owed(p.ps_id, true) AS blind_off_owed
        FROM (SELECT DISTINCT (x ->> 'player_id')::uuid AS pid,
                     (x ->> 'pool_session_id')::uuid AS ps_id,
                     CASE WHEN (p_player_platforms ->> (x ->> 'player_id')) IN ('desktop', 'tablet', 'mobile')
                          THEN p_player_platforms ->> (x ->> 'player_id') ELSE 'mobile' END AS platform
                FROM jsonb_array_elements(v_seats) x) p) q
     WHERE q.live > q.limit_n AND q.blind_off_owed = 0$n3$;
BEGIN
  SELECT proacl, prosecdef, proowner
    INTO v_acl_before, v_sec_before, v_owner_before
    FROM pg_proc WHERE oid = v_sig;

  IF (length(v_def) - length(replace(v_def, v_o2, ''))) / length(v_o2) <> 1 THEN
    RAISE EXCEPTION 'LIGHTNING_FORM_HAND_ANCHOR_CHANGED 2';
  END IF;
  IF (length(v_def) - length(replace(v_def, v_o3, ''))) / length(v_o3) <> 1 THEN
    RAISE EXCEPTION 'LIGHTNING_FORM_HAND_ANCHOR_CHANGED 3';
  END IF;

  v_def := replace(v_def, v_o2, v_n2);
  v_def := replace(v_def, v_o3, v_n3);
  EXECUTE v_def;

  SELECT proacl, prosecdef, proowner
    INTO v_acl_after, v_sec_after, v_owner_after
    FROM pg_proc WHERE oid = v_sig;
  IF v_acl_after IS DISTINCT FROM v_acl_before
     OR v_sec_after IS DISTINCT FROM v_sec_before
     OR v_owner_after IS DISTINCT FROM v_owner_before THEN
    RAISE EXCEPTION 'LIGHTNING_FORM_HAND_SECURITY_METADATA_CHANGED';
  END IF;
END $patch_form_hand$;

-- 1c. fn_lightning_instance_begin_dealing: anchored parity patch matching
--     fn_lightning_form_hand so a sitting-out confirmed blind-off anchor is
--     dealt rather than abandoned with participant_left_the_pool.
DO $patch_begin_dealing$
DECLARE
  v_sig           constant regprocedure := 'public.fn_lightning_instance_begin_dealing(uuid,interval,timestamp with time zone)'::regprocedure;
  v_def           text := pg_get_functiondef(v_sig);
  v_acl_before    aclitem[];
  v_sec_before    boolean;
  v_owner_before  oid;
  v_acl_after     aclitem[];
  v_sec_after     boolean;
  v_owner_after   oid;
  v_old           constant text := $o_bd$            OR NOT public.fn_lightning_anchor_is_live_eligible(ps.anchor_seat_id, i.cluster_id, ps.player_id)$o_bd$;
  v_new           constant text := $n_bd$            OR (NOT public.fn_lightning_anchor_is_live_eligible(ps.anchor_seat_id, i.cluster_id, ps.player_id)
                AND NOT (public.fn_lightning_hands_owed(ps.id, true) > 0
                         AND EXISTS (SELECT 1 FROM public.table_seats ts_bo
                                       JOIN public.tables tb_bo ON tb_bo.id = ts_bo.table_id
                                      WHERE ts_bo.id = ps.anchor_seat_id
                                        AND tb_bo.cluster_id = i.cluster_id
                                        AND coalesce(tb_bo.is_deleted, false) = false
                                        AND coalesce(tb_bo.lifecycle, '') <> 'closed'
                                        AND ts_bo.left_at IS NULL
                                        AND ts_bo.user_id = ps.player_id
                                        AND coalesce(ts_bo.leave_pending, false) = false
                                        AND coalesce(ts_bo.stack, 0) > 0)))$n_bd$;
BEGIN
  SELECT proacl, prosecdef, proowner
    INTO v_acl_before, v_sec_before, v_owner_before
    FROM pg_proc WHERE oid = v_sig;

  IF (length(v_def) - length(replace(v_def, v_old, ''))) / length(v_old) <> 1 THEN
    RAISE EXCEPTION 'LIGHTNING_BEGIN_DEALING_ANCHOR_CHANGED';
  END IF;

  v_def := replace(v_def, v_old, v_new);
  EXECUTE v_def;

  SELECT proacl, prosecdef, proowner
    INTO v_acl_after, v_sec_after, v_owner_after
    FROM pg_proc WHERE oid = v_sig;
  IF v_acl_after IS DISTINCT FROM v_acl_before
     OR v_sec_after IS DISTINCT FROM v_sec_before
     OR v_owner_after IS DISTINCT FROM v_owner_before THEN
    RAISE EXCEPTION 'LIGHTNING_BEGIN_DEALING_SECURITY_METADATA_CHANGED';
  END IF;
END $patch_begin_dealing$;

-- 2. fn_lightning_pool_enter: add RESTRICTED door parity and allow confirmed
--    hr_blind_off anchors to re-enter even when lightning_joins_enabled = false.
CREATE OR REPLACE FUNCTION public.fn_lightning_pool_enter(
  p_seat_id uuid,
  p_now timestamp with time zone DEFAULT clock_timestamp()
)
RETURNS uuid
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  s           record;
  g           record;
  v_ps        uuid;
  v_cps       uuid;
  v_blind_off boolean := false;
  v_now       timestamptz := LEAST(coalesce(p_now, clock_timestamp()), clock_timestamp());
BEGIN
  SELECT ts.id, ts.user_id, ts.table_id, ts.stack, tb.cluster_id
    INTO s
    FROM public.table_seats ts
    JOIN public.tables tb ON tb.id = ts.table_id
   WHERE ts.id = p_seat_id FOR UPDATE OF ts;
  IF NOT FOUND OR s.cluster_id IS NULL OR s.user_id IS NULL THEN
    RETURN NULL;
  END IF;

  SELECT cg.id, cg.cluster_mode, cg.lightning_enabled, cg.cluster_epoch
    INTO g FROM public.cash_games cg WHERE cg.id = s.cluster_id;
  IF NOT FOUND OR g.cluster_mode IS DISTINCT FROM 'lightning'
     OR coalesce(g.lightning_enabled, false) = false THEN
    RETURN NULL;
  END IF;

  IF NOT public.fn_lightning_anchor_is_live_eligible(s.id, g.id, s.user_id) THEN
    RETURN NULL;
  END IF;

  -- LIGHTNING PHASE 10 (20261008111425): THE POOL DOOR HONORS RESPONSIBLE
  -- GAMING AND CASH RESTRICTIONS. The same gates the matcher consults
  -- (fn_rg_require_not_excluded and restrictions_enforced +
  -- fn_ca_player_restricted) refuse entry outright, so an excluded or
  -- restricted player never sits in the pool at all.
  IF (public.fn_rg_require_not_excluded(s.user_id) ->> 'ok')::boolean IS DISTINCT FROM true THEN
    RETURN NULL;
  END IF;

  IF coalesce((SELECT op.restrictions_enforced FROM public.ca_operator_policy op LIMIT 1), false)
     AND public.fn_ca_player_restricted(s.user_id, 'cash') THEN
    RETURN NULL;
  END IF;

  SELECT ps.id INTO v_ps
    FROM public.lightning_pool_session ps
   WHERE ps.cluster_id = g.id AND ps.player_id = s.user_id AND ps.exited_at IS NULL;
  IF v_ps IS NOT NULL THEN
    PERFORM public.fn_lightning_pool_slot_open(v_ps, v_now);
    RETURN v_ps;
  END IF;

  SELECT cps.id, coalesce(cps.hr_blind_off, false) INTO v_cps, v_blind_off
    FROM public.cash_player_session cps
   WHERE cps.player_id = s.user_id AND cps.closed_at IS NULL
     AND (cps.cluster_id = g.id
          OR cps.scope_id IN (SELECT t.id FROM public.tables t WHERE t.cluster_id = g.id)
          OR cps.table_id IN (SELECT t.id FROM public.tables t WHERE t.cluster_id = g.id))
   ORDER BY coalesce(cps.cluster_id = g.id, false) DESC, cps.opened_at DESC, cps.id
   LIMIT 1;
  IF v_cps IS NULL THEN
    RETURN NULL;
  END IF;

  -- LIGHTNING PHASE 13 (20261009235505): JOINS CAN BE CLOSED. An operator's
  -- disable_joins closes the pool to newcomers; the door's refusal is its
  -- NULL, as for every other ineligible seat, and the player's seat and
  -- cash session are untouched. An already-seated anchor whose open cash
  -- session is in confirmed blind-off (hr_blind_off = true) AND still owes
  -- hands is admitted so its Hit-and-Run / Big Win obligation can finish
  -- instead of stranding, while a 0-owed blind-off never opens an un-dealable
  -- pool session.
  IF NOT public.fn_lightning_joins_enabled(g.id)
     AND NOT (v_blind_off
              AND coalesce((public.fn_cash_leave_check(s.user_id, s.table_id) ->> 'hands_remaining')::integer, 0) > 0) THEN
    RETURN NULL;
  END IF;

  BEGIN
    INSERT INTO public.lightning_pool_session
      (cluster_id, cluster_epoch, player_id, cash_player_session_id, state, entered_at,
       starting_stack, anchor_seat_id)
    VALUES (g.id, g.cluster_epoch, s.user_id, v_cps, 'active', v_now, s.stack, s.id)
    RETURNING id INTO v_ps;
  EXCEPTION WHEN unique_violation THEN
    SELECT ps.id INTO v_ps
      FROM public.lightning_pool_session ps
     WHERE ps.cluster_id = g.id AND ps.player_id = s.user_id AND ps.exited_at IS NULL;
    RETURN v_ps;
  END;

  INSERT INTO public.cash_cluster_events (game_id, table_id, kind, payload, cluster_epoch)
  VALUES (g.id, s.table_id, 'pool_player_joined', jsonb_build_object(
    'cluster_id', g.id, 'cluster_epoch', g.cluster_epoch, 'player_id', s.user_id,
    'pool_session_id', v_ps, 'anchor_seat_id', s.id, 'starting_stack', s.stack,
    'cash_player_session_id', v_cps, 'via', 'fn_lightning_pool_enter', 'at', v_now), g.cluster_epoch);

  -- THE PLAYER IS TOLD THE ROOM IS OPEN (20261025025154), exactly as the
  -- conversion tells every player it enters: one owner-only signal, delivered
  -- only if this entry commits, answered by a re-read of fn_lightning_my_session.
  PERFORM realtime.send(
    jsonb_build_object('user_id', s.user_id, 'cluster_id', g.id,
      'reason', 'lightning_room_opened', 'domains', '[]'::jsonb),
    'account_changed', 'profile-account:' || s.user_id::text, true);

  PERFORM public.fn_lightning_pool_slot_open(v_ps, v_now);
  RETURN v_ps;
END
$function$;
REVOKE ALL ON FUNCTION public.fn_lightning_pool_enter(uuid, timestamp with time zone) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_lightning_pool_enter(uuid, timestamp with time zone) TO service_role;

-- 3. fn_lightning_blind_off_waive: add self-enforcing 'restricted' waiver
--    parity and handle standalone Classic tables (p_cluster_id IS NULL).
CREATE OR REPLACE FUNCTION public.fn_lightning_blind_off_waive(
  p_player_id uuid,
  p_table_id uuid,
  p_cluster_id uuid,
  p_reason text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  w            record;
  v_cluster_id uuid;
  v_epoch      integer;
BEGIN
  IF (public.fn_cash_leave_check(p_player_id, p_table_id) ->> 'hands_remaining')::integer
       IS NOT DISTINCT FROM 0 THEN
    RETURN false;
  END IF;

  -- Strictly self-enforced compliance gate: only an actively RG-excluded or
  -- actively cash-restricted (under enforced policy) player may be waived.
  -- Any non-matching or unknown reason returns false without touching rows.
  IF p_reason = 'rg_limit' THEN
    IF (public.fn_rg_require_not_excluded(p_player_id) ->> 'ok')::boolean IS NOT DISTINCT FROM true THEN
      RETURN false;
    END IF;
  ELSIF p_reason = 'restricted' THEN
    IF NOT (coalesce((SELECT op.restrictions_enforced FROM public.ca_operator_policy op LIMIT 1), false)
            AND public.fn_ca_player_restricted(p_player_id, 'cash')) THEN
      RETURN false;
    END IF;
  ELSE
    RETURN false;
  END IF;

  UPDATE public.cash_player_session cs
     SET hr_completed = true,
         hr_big_win_played = greatest(cs.hr_big_win_played, cs.hr_big_win_required)
   WHERE cs.player_id = p_player_id AND cs.scope_type = 'table' AND cs.scope_id = p_table_id
     AND cs.closed_at IS NULL
     AND (NOT cs.hr_completed OR cs.hr_big_win_required > cs.hr_big_win_played)
  RETURNING cs.id, cs.hr_hands_required, cs.hr_hands_played, cs.hr_big_win_required INTO w;
  IF NOT FOUND THEN
    RETURN false;
  END IF;

  v_cluster_id := coalesce(p_cluster_id, (SELECT tb.cluster_id FROM public.tables tb WHERE tb.id = p_table_id));
  IF v_cluster_id IS NOT NULL THEN
    SELECT cg.cluster_epoch INTO v_epoch FROM public.cash_games cg WHERE cg.id = v_cluster_id;
    INSERT INTO public.cash_cluster_events (game_id, table_id, kind, payload, cluster_epoch)
    VALUES (v_cluster_id, p_table_id, 'blind_off_waived', jsonb_build_object(
      'cluster_id', v_cluster_id, 'player_id', p_player_id, 'cash_player_session_id', w.id,
      'hands_required', w.hr_hands_required, 'hands_played', w.hr_hands_played,
      'big_win_hands_required', w.hr_big_win_required,
      'reason', p_reason, 'at', clock_timestamp()), coalesce(v_epoch, 0));
  END IF;
  RETURN true;
END
$function$;
REVOKE ALL ON FUNCTION public.fn_lightning_blind_off_waive(uuid, uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_lightning_blind_off_waive(uuid, uuid, uuid, text) TO service_role;

-- 4. fn_lightning_reap_expired_disconnects: add RESTRICTED parity alongside
--    RG_EXCLUDED while preserving canonical lock order.
CREATE OR REPLACE FUNCTION public.fn_lightning_reap_expired_disconnects(
  p_cluster_id uuid DEFAULT NULL::uuid,
  p_now timestamp with time zone DEFAULT clock_timestamp(),
  p_limit integer DEFAULT 200
)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  s                       record;
  v_exited                integer := 0;
  v_rows                  jsonb := '[]'::jsonb;
  v_skipped               jsonb := '[]'::jsonb;
  v_errors                jsonb := '[]'::jsonb;
  v_expired               jsonb;
  v_seat                  record;
  v_stack                 numeric;
  v_owed                  integer;
  v_disconnect_expired    boolean;
  v_restrictions_enforced boolean := false;
  v_sqlstate              text;
  v_message               text;
  c                       record;
BEGIN
  -- NEVER REAP BY A CLOCK THAT HAS NOT ARRIVED (the formation reaper's rule):
  -- a future p_now would expire a disconnect that has not yet stood its time.
  p_now := LEAST(coalesce(p_now, clock_timestamp()), clock_timestamp());
  v_restrictions_enforced := coalesce(
    (SELECT op.restrictions_enforced FROM public.ca_operator_policy op LIMIT 1),
    false
  );

  -- CANONICAL MULTI-ROW LOCK ORDER (20261123024428, 20261212214541):
  -- The inner subquery locks up to p_limit rows in disconnect-time fairness
  -- order (FOR UPDATE OF ps SKIP LOCKED) so ALL lightning_pool_session locks
  -- are held before ANY cash_player_session update; the outer ORDER BY
  -- batch.player_id, batch.id then delivers the already-locked batch in
  -- ascending player_id order so multi-row cash_player_session updates match
  -- fn_cash_session_evaluate's lock order and cannot deadlock (40P01).
  FOR s IN
    SELECT *
      FROM (
        SELECT ps.id, ps.cluster_id, ps.cluster_epoch, ps.player_id, ps.anchor_seat_id,
               ps.cash_player_session_id,
               ps.disconnected_at, ps.stop_requested_at, cfg.timeout_ms,
               rg.refused AS rg_refused,
               restr.refused AS restr_refused
          FROM public.lightning_pool_session ps
          JOIN LATERAL (SELECT (public.fn_lightning_config(ps.cluster_id) ->> 'disconnect_timeout_ms')::integer
                          AS timeout_ms) cfg ON true
          -- LIGHTNING PHASE 12 (20261009143757): RESPONSIBLE GAMING ENDS THE
          -- SESSION, NOT ONLY THE NEXT DEAL. The SAME helper every Lightning door
          -- consults (fn_rg_require_not_excluded: self-exclusion, cooling-off);
          -- the EXISTS on its own primary key only spares the call for a player
          -- with no limits row, whom the helper answers ok by construction.
          JOIN LATERAL (SELECT EXISTS (SELECT 1 FROM public.responsible_gaming_limits rgl
                                        WHERE rgl.user_id = ps.player_id)
                               AND (public.fn_rg_require_not_excluded(ps.player_id) ->> 'ok')::boolean IS DISTINCT FROM true
                          AS refused) rg ON true
          -- RESTRICTED PARITY (20261213053925): active cash restriction under
          -- enforced operator policy ends the session and waives owed hands
          -- with the same safety as responsible gaming.
          JOIN LATERAL (SELECT v_restrictions_enforced
                               AND public.fn_ca_player_restricted(ps.player_id, 'cash')
                          AS refused) restr ON true
         WHERE ps.exited_at IS NULL
           AND (p_cluster_id IS NULL OR ps.cluster_id = p_cluster_id)
           -- LIGHTNING PHASE 9 REMEDIATION (20261008142857), FINDING 6: A FROZEN
           -- CLUSTER IS EVIDENCE. cluster_mode 'frozen'
           -- (fn_lightning_settlement_freeze) marks a Cluster under forensic
           -- investigation, and its pool-session rows are not mutated here: not
           -- a timed-out disconnect, and not a standing Stop Playing request
           -- either - an idle stopper waits out the freeze (consistency beats
           -- speed). fn_cash_cluster_unfreeze owns the frozen Cluster's recovery
           -- and exits its sessions itself ('cluster_unfrozen'); a Cluster
           -- thawed any other way is reaped on the next pass. The formation
           -- reaper's "recovery during the break" doctrine covers buried
           -- instances, never session exits.
           AND NOT EXISTS (SELECT 1 FROM public.cash_games fz
                            WHERE fz.id = ps.cluster_id AND fz.cluster_mode = 'frozen')
           -- LIGHTNING PHASE 10 (20261008111425): the worklist is a disconnect
           -- past its timeout OR a standing Stop Playing request, which owes
           -- nobody a timeout - it exits the moment the hand lets go.
           AND ((ps.disconnected_at IS NOT NULL
                 AND ps.disconnected_at + make_interval(secs => cfg.timeout_ms / 1000.0) <= p_now)
                OR ps.stop_requested_at IS NOT NULL
                -- LIGHTNING PHASE 12: a player responsible gaming refuses is
                -- finished like a stopper, the moment the hand lets go.
                OR rg.refused
                OR restr.refused)
         ORDER BY coalesce(LEAST(coalesce(ps.disconnected_at, ps.stop_requested_at),
                                 coalesce(ps.stop_requested_at, ps.disconnected_at)), ps.entered_at), ps.id
         -- FINDING 3 (20261008142857): an upper clamp too - one pass can never
         -- lock more than 2000 sessions however large p_limit comes in.
         LIMIT LEAST(GREATEST(1, coalesce(p_limit, 200)), 2000)
           FOR UPDATE OF ps SKIP LOCKED
      ) batch
     ORDER BY batch.player_id, batch.id
  LOOP
    BEGIN
      -- RELEASE NOTHING IN-HAND. A player in a live hand - or holding any
      -- live reservation on the way into one - is never expired here: the
      -- hand's own clock, fold rules and settlement own them, and the
      -- formation reaper owns a reservation nothing vouches for. The next
      -- pass expires them once the hand lets go.
      IF public.fn_lightning_player_live_hand(s.player_id, s.cluster_id) IS NOT NULL
         OR EXISTS (SELECT 1 FROM public.lightning_reservation r
                     WHERE r.cluster_id = s.cluster_id AND r.player_id = s.player_id
                       AND r.state IN ('pending', 'committed')) THEN
        v_skipped := v_skipped || jsonb_build_object(
          'pool_session_id', s.id, 'cluster_id', s.cluster_id, 'player_id', s.player_id,
          'reason', 'in_hand_or_reserved');
        CONTINUE;
      END IF;

      -- A LIGHTNING BLIND OFF ALWAYS COMPLETES (20261109224717, hardened
      -- 20261212214541, restricted parity 20261213053925). Check ALL owed
      -- hands (confirmed or unconfirmed).
      --   - An expired disconnect owing hands transitions directly to
      --     hr_blind_off = true and keeps the pool session and slot open so
      --     the pool immediately deals and completes the obligation.
      --   - A non-expired stop_requested_at only withdraws the stop mark so
      --     the live player retains their Stay/Leave confirmation choice.
      --   - Responsible gaming and enforced cash restrictions ALWAYS waive owed
      --     hands on the record (even if unconfirmed) and end the session so
      --     the anchor seat can cash out.
      v_owed := public.fn_lightning_hands_owed(s.id, false);
      v_disconnect_expired := s.disconnected_at IS NOT NULL
        AND s.disconnected_at + make_interval(secs => s.timeout_ms / 1000.0) <= p_now;
      IF v_owed > 0 AND NOT coalesce(s.rg_refused, false) AND NOT coalesce(s.restr_refused, false) THEN
        IF s.stop_requested_at IS NOT NULL THEN
          UPDATE public.lightning_pool_session ps
             SET stop_requested_at = NULL, updated_at = p_now
           WHERE ps.id = s.id AND ps.exited_at IS NULL;
        END IF;
        IF v_disconnect_expired AND NOT public.fn_platform_frozen() THEN
          -- Cancel any uncharged pending top-up intent BEFORE locking
          -- cash_player_session so every multi-table path obeys the strict
          -- canonical lock order:
          --   lightning_pool_session -> lightning_top_up_intents -> cash_player_session
          -- preventing AB/BA deadlock (40P01) against lightning_top_up_finish
          -- -> atomic_table_addon -> fn_cash_session_add_baseline.
          SELECT ts.table_id INTO v_seat FROM public.table_seats ts WHERE ts.id = s.anchor_seat_id;
          IF v_seat.table_id IS NOT NULL THEN
            PERFORM smarter_private.lightning_top_up_finish(v_seat.table_id, s.player_id, 'blind_off');
          END IF;
          UPDATE public.cash_player_session cs
             SET hr_blind_off = true,
                 stay_last_tick_at = p_now
           WHERE cs.id = s.cash_player_session_id
             AND cs.player_id = s.player_id
             AND cs.closed_at IS NULL
             AND NOT coalesce(cs.hr_blind_off, false);
          PERFORM public.fn_lightning_pool_slot_open(s.id, p_now);
        END IF;
        v_skipped := v_skipped || jsonb_build_object(
          'pool_session_id', s.id, 'cluster_id', s.cluster_id, 'player_id', s.player_id,
          'reason', 'blind_off_hands_owed', 'hands_owed', v_owed);
        CONTINUE;
      END IF;
      IF v_owed > 0 THEN
        PERFORM public.fn_lightning_blind_off_waive(
          s.player_id,
          (SELECT ts.table_id FROM public.table_seats ts WHERE ts.id = s.anchor_seat_id),
          s.cluster_id,
          CASE WHEN coalesce(s.rg_refused, false) THEN 'rg_limit' ELSE 'restricted' END);
      END IF;

      UPDATE public.lightning_pool_session ps
         SET exited_at = GREATEST(p_now, ps.entered_at),
             exit_reason = CASE WHEN s.stop_requested_at IS NOT NULL THEN 'stop_playing'
                                WHEN s.rg_refused THEN 'rg_limit'
                                WHEN s.restr_refused THEN 'restricted'
                                ELSE 'disconnect_expired' END,
             state = 'closed',
             ending_stack = public.fn_lightning_pool_stack(ps.id),
             updated_at = p_now
       WHERE ps.id = s.id AND ps.exited_at IS NULL
      RETURNING ps.ending_stack INTO v_stack;
      IF NOT FOUND THEN
        CONTINUE;
      END IF;

      UPDATE public.lightning_pool_slot sl
         SET closed_at = GREATEST(p_now, sl.opened_at),
             close_reason = 'pool_session_exited',
             updated_at = p_now
       WHERE sl.pool_session_id = s.id AND sl.closed_at IS NULL;

      SELECT ts.table_id INTO v_seat FROM public.table_seats ts WHERE ts.id = s.anchor_seat_id;

      -- EVERY EXIT PATH SAYS pool_player_left, this one included, in the
      -- anchor-seat trigger's own payload shape.
      INSERT INTO public.cash_cluster_events (game_id, table_id, kind, payload, cluster_epoch)
      VALUES (s.cluster_id, v_seat.table_id, 'pool_player_left', jsonb_build_object(
        'cluster_id', s.cluster_id, 'cluster_epoch', s.cluster_epoch, 'player_id', s.player_id,
        'pool_session_id', s.id, 'anchor_seat_id', s.anchor_seat_id,
        'reason', CASE WHEN s.stop_requested_at IS NOT NULL THEN 'stop_playing'
                       WHEN s.rg_refused THEN 'rg_limit'
                       WHEN s.restr_refused THEN 'restricted'
                       ELSE 'disconnect_expired' END,
        'ending_stack', v_stack, 'at', p_now), s.cluster_epoch);

      v_exited := v_exited + 1;
      v_rows := v_rows || jsonb_build_object(
        'pool_session_id', s.id, 'cluster_id', s.cluster_id, 'cluster_epoch', s.cluster_epoch,
        'player_id', s.player_id, 'disconnected_at', s.disconnected_at,
        'stopped', s.stop_requested_at IS NOT NULL,
        'rg_limit', s.stop_requested_at IS NULL AND coalesce(s.rg_refused, false),
        'restricted', s.stop_requested_at IS NULL AND NOT coalesce(s.rg_refused, false)
                      AND coalesce(s.restr_refused, false),
        'timeout_ms', s.timeout_ms);
    EXCEPTION WHEN OTHERS THEN
      -- PER-ITEM ISOLATION: one session's failure is a row, not the reap's.
      GET STACKED DIAGNOSTICS v_sqlstate = RETURNED_SQLSTATE, v_message = MESSAGE_TEXT;
      v_errors := v_errors || jsonb_build_object(
        'pool_session_id', s.id, 'cluster_id', s.cluster_id, 'player_id', s.player_id,
        'sqlstate', v_sqlstate, 'message', v_message);
    END;
  END LOOP;

  -- ONE player_expired EVENT PER CLUSTER PER CALL, carrying that Cluster's
  -- expired players, after the loop so an isolated failure cannot double it.
  FOR c IN
    SELECT (x ->> 'cluster_id')::uuid AS cluster_id,
           max((x ->> 'cluster_epoch')::integer) AS cluster_epoch,
           jsonb_agg(x - 'cluster_id' - 'cluster_epoch' - 'stopped' - 'rg_limit' - 'restricted'
                     ORDER BY x ->> 'player_id') AS players
      FROM jsonb_array_elements(v_rows) x
     -- A stopped session left of its own will is not an expired disconnect.
     WHERE (x ->> 'stopped')::boolean IS NOT TRUE
     -- Nor is a session responsible gaming or restriction ended.
       AND (x ->> 'rg_limit')::boolean IS NOT TRUE
       AND (x ->> 'restricted')::boolean IS NOT TRUE
     GROUP BY 1
  LOOP
    v_expired := c.players;
    INSERT INTO public.cash_cluster_events (game_id, kind, payload, cluster_epoch)
    VALUES (c.cluster_id, 'player_expired', jsonb_build_object(
      'cluster_id', c.cluster_id, 'cluster_epoch', c.cluster_epoch,
      'players', v_expired, 'at', p_now), c.cluster_epoch);
  END LOOP;

  RETURN jsonb_build_object('ok', true, 'expired', v_exited,
    'rows', v_rows, 'skipped', v_skipped, 'errors', v_errors);
END
$function$;
REVOKE ALL ON FUNCTION public.fn_lightning_reap_expired_disconnects(uuid, timestamp with time zone, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_lightning_reap_expired_disconnects(uuid, timestamp with time zone, integer) TO service_role;

-- 5. fn_cash_session_set_blind_off: anchored substitution adding RESTRICTED
--    waiver on Lightning anchors, uncharged top-up intent cancel before the
--    cash_player_session lock, stay_last_tick_at stamp on blind-off start, and
--    RG_EXCLUDED / RESTRICTED waiver parity on Classic / Must Move while
--    preserving exact ACL/owner/prosecdef.
DO $patch_set_blind_off$
DECLARE
  v_sig           constant regprocedure := 'public.fn_cash_session_set_blind_off(uuid,uuid,boolean)'::regprocedure;
  v_def           text := pg_get_functiondef(v_sig);
  v_acl_before    aclitem[];
  v_sec_before    boolean;
  v_owner_before  oid;
  v_acl_after     aclitem[];
  v_sec_after     boolean;
  v_owner_after   oid;
  v_o1            constant text := $o_bo1$DECLARE
  v_n                 integer;
  v_seat              record;
  v_is_lightning_seat boolean := false;
  v_ps                uuid;
  v_now               timestamptz := clock_timestamp();$o_bo1$;
  v_n1            constant text := $n_bo1$DECLARE
  v_n                  integer;
  v_seat               record;
  v_is_lightning_table boolean := false;
  v_is_lightning_seat  boolean := false;
  v_ps                 uuid;
  v_classic_cluster_id uuid;
  v_waive_reason       text;
  v_now                timestamptz := clock_timestamp();$n_bo1$;
  v_o2            constant text := $o_bo2$  -- CANONICAL LOCK ORDER (20261123024034, 20261212214541): when turning
  -- blind-off ON at a Lightning anchor, take tables FOR NO KEY UPDATE before
  -- table_seats FOR UPDATE and cash_player_session so clearing is_sitting_out
  -- (which fires zz_note_human_seat_seen -> UPDATE tables) never cycles with
  -- hand lanes, fn_cash_seat_sitout or fn_lightning_request_room_departure.
  IF coalesce(p_on, false) AND NOT public.fn_platform_frozen()
     AND EXISTS (
       SELECT 1
         FROM public.tables tb
         JOIN public.cash_games g ON g.id = tb.cluster_id AND g.cluster_mode = 'lightning'
        WHERE tb.id = p_table_id
     ) THEN
    PERFORM 1 FROM public.tables WHERE id = p_table_id FOR NO KEY UPDATE;
    SELECT ts.id, tb.cluster_id,
           coalesce(ts.is_sitting_out, false) AS is_sitting_out,
           coalesce(ts.leave_pending, false) AS leave_pending
      INTO v_seat
      FROM public.table_seats ts
      JOIN public.tables tb ON tb.id = ts.table_id
      JOIN public.cash_games g ON g.id = tb.cluster_id AND g.cluster_mode = 'lightning'
     WHERE ts.table_id = p_table_id AND ts.user_id = p_user_id AND ts.left_at IS NULL
     FOR UPDATE OF ts
     LIMIT 1;
    v_is_lightning_seat := FOUND;
    -- Acquire open lightning_pool_session lock BEFORE cash_player_session so
    -- every multi-table path obeys one strict total lock order:
    --   tables -> table_seats -> lightning_pool_session -> cash_player_session
    -- preventing AB/BA deadlock (40P01) against fn_lightning_reap_expired_disconnects.
    IF v_is_lightning_seat THEN
      PERFORM 1
        FROM public.lightning_pool_session ps
       WHERE ps.cluster_id = v_seat.cluster_id
         AND ps.player_id = p_user_id
         AND ps.exited_at IS NULL
       ORDER BY ps.id
       FOR UPDATE;
    END IF;
  END IF;

  UPDATE public.cash_player_session
     SET hr_blind_off = coalesce(p_on, false)
   WHERE player_id = p_user_id AND scope_type = 'table' AND scope_id = p_table_id
     AND closed_at IS NULL AND hr_blind_off IS DISTINCT FROM coalesce(p_on, false);
  GET DIAGNOSTICS v_n = ROW_COUNT;

  -- A LIGHTNING BLIND OFF ALWAYS COMPLETES (20261109224717, hardened
  -- 20261212214541). A blind off at a Lightning anchor is played in the pool,
  -- so the confirmation makes sure the anchor seat is not sitting out (the
  -- matcher refuses SITTING_OUT before checking hr_blind_off) and the pool
  -- session is open to be dealt: a standing stop mark is withdrawn and a
  -- session an earlier stop or disconnect closed is re-entered through the
  -- pool's own door. Only when an open cash session is actually blinded off
  -- (newly set or already hr_blind_off = true). Where responsible gaming
  -- refuses that door the owed hands are waived. Never during the platform freeze.
  IF v_is_lightning_seat
     AND (v_n > 0 OR EXISTS (
       SELECT 1
         FROM public.cash_player_session cs
        WHERE cs.player_id = p_user_id
          AND cs.scope_type = 'table'
          AND cs.scope_id = p_table_id
          AND cs.closed_at IS NULL
          AND cs.hr_blind_off
     )) THEN
    IF v_seat.is_sitting_out AND NOT v_seat.leave_pending THEN
      UPDATE public.table_seats
         SET is_sitting_out = false, status = 'active'
       WHERE id = v_seat.id AND left_at IS NULL AND coalesce(is_sitting_out, false) = true;
    END IF;
    UPDATE public.lightning_pool_session ps
       SET stop_requested_at = NULL, updated_at = v_now
     WHERE ps.cluster_id = v_seat.cluster_id AND ps.player_id = p_user_id
       AND ps.exited_at IS NULL AND ps.stop_requested_at IS NOT NULL;
    v_ps := public.fn_lightning_pool_enter(v_seat.id, v_now);
    IF v_ps IS NULL
       AND (public.fn_rg_require_not_excluded(p_user_id) ->> 'ok')::boolean IS DISTINCT FROM true THEN
      PERFORM public.fn_lightning_blind_off_waive(p_user_id, p_table_id, v_seat.cluster_id, 'rg_limit');
    END IF;
  END IF;
  RETURN v_n > 0;$o_bo2$;
  v_n2            constant text := $n_bo2$  -- CANONICAL LOCK ORDER (20261123024034, 20261212214541): when turning
  -- blind-off ON at a Lightning anchor, take tables FOR NO KEY UPDATE before
  -- table_seats FOR UPDATE and cash_player_session so clearing is_sitting_out
  -- (which fires zz_note_human_seat_seen -> UPDATE tables) never cycles with
  -- hand lanes, fn_cash_seat_sitout or fn_lightning_request_room_departure.
  IF coalesce(p_on, false) AND NOT public.fn_platform_frozen() THEN
    v_is_lightning_table := EXISTS (
      SELECT 1
        FROM public.tables tb
        JOIN public.cash_games g ON g.id = tb.cluster_id AND g.cluster_mode = 'lightning'
       WHERE tb.id = p_table_id
    );
    IF v_is_lightning_table THEN
      PERFORM 1 FROM public.tables WHERE id = p_table_id FOR NO KEY UPDATE;
      SELECT ts.id, tb.cluster_id,
             coalesce(ts.is_sitting_out, false) AS is_sitting_out,
             coalesce(ts.leave_pending, false) AS leave_pending
        INTO v_seat
        FROM public.table_seats ts
        JOIN public.tables tb ON tb.id = ts.table_id
        JOIN public.cash_games g ON g.id = tb.cluster_id AND g.cluster_mode = 'lightning'
       WHERE ts.table_id = p_table_id AND ts.user_id = p_user_id AND ts.left_at IS NULL
       FOR UPDATE OF ts
       LIMIT 1;
      v_is_lightning_seat := FOUND;
      -- Acquire open lightning_pool_session and lightning_top_up_intents locks
      -- BEFORE cash_player_session so every multi-table path obeys one strict
      -- total lock order:
      --   tables -> table_seats -> lightning_pool_session -> lightning_top_up_intents -> cash_player_session
      -- preventing AB/BA deadlock (40P01) against fn_lightning_reap_expired_disconnects
      -- and lightning_top_up_finish -> atomic_table_addon -> fn_cash_session_add_baseline.
      IF v_is_lightning_seat THEN
        PERFORM 1
          FROM public.lightning_pool_session ps
         WHERE ps.cluster_id = v_seat.cluster_id
           AND ps.player_id = p_user_id
           AND ps.exited_at IS NULL
         ORDER BY ps.id
         FOR UPDATE;
        IF EXISTS (
          SELECT 1
            FROM public.cash_player_session cs
           WHERE cs.player_id = p_user_id
             AND cs.scope_type = 'table'
             AND cs.scope_id = p_table_id
             AND cs.closed_at IS NULL
        ) THEN
          PERFORM smarter_private.lightning_top_up_finish(p_table_id, p_user_id, 'blind_off');
        END IF;
      END IF;
    END IF;
  END IF;

  UPDATE public.cash_player_session
     SET hr_blind_off = coalesce(p_on, false),
         stay_last_tick_at = CASE WHEN coalesce(p_on, false) THEN v_now ELSE stay_last_tick_at END
   WHERE player_id = p_user_id AND scope_type = 'table' AND scope_id = p_table_id
     AND closed_at IS NULL AND hr_blind_off IS DISTINCT FROM coalesce(p_on, false);
  GET DIAGNOSTICS v_n = ROW_COUNT;

  -- A LIGHTNING BLIND OFF ALWAYS COMPLETES (20261109224717, hardened
  -- 20261212214541, restricted + classic parity 20261213053925).
  IF v_is_lightning_seat
     AND (v_n > 0 OR EXISTS (
       SELECT 1
         FROM public.cash_player_session cs
        WHERE cs.player_id = p_user_id
          AND cs.scope_type = 'table'
          AND cs.scope_id = p_table_id
          AND cs.closed_at IS NULL
          AND cs.hr_blind_off
     )) THEN
    IF v_seat.is_sitting_out AND NOT v_seat.leave_pending THEN
      UPDATE public.table_seats
         SET is_sitting_out = false, status = 'active'
       WHERE id = v_seat.id AND left_at IS NULL AND coalesce(is_sitting_out, false) = true;
    END IF;
    UPDATE public.lightning_pool_session ps
       SET stop_requested_at = NULL, updated_at = v_now
     WHERE ps.cluster_id = v_seat.cluster_id AND ps.player_id = p_user_id
       AND ps.exited_at IS NULL AND ps.stop_requested_at IS NOT NULL;
    v_ps := public.fn_lightning_pool_enter(v_seat.id, v_now);
    IF v_ps IS NULL THEN
      IF (public.fn_rg_require_not_excluded(p_user_id) ->> 'ok')::boolean IS DISTINCT FROM true THEN
        PERFORM public.fn_lightning_blind_off_waive(p_user_id, p_table_id, v_seat.cluster_id, 'rg_limit');
      ELSIF coalesce((SELECT op.restrictions_enforced FROM public.ca_operator_policy op LIMIT 1), false)
            AND public.fn_ca_player_restricted(p_user_id, 'cash') THEN
        PERFORM public.fn_lightning_blind_off_waive(p_user_id, p_table_id, v_seat.cluster_id, 'restricted');
      END IF;
    END IF;
  ELSIF coalesce(p_on, false)
        AND NOT public.fn_platform_frozen()
        AND NOT v_is_lightning_table
        AND (v_n > 0 OR EXISTS (
          SELECT 1
            FROM public.cash_player_session cs
           WHERE cs.player_id = p_user_id
             AND cs.scope_type = 'table'
             AND cs.scope_id = p_table_id
             AND cs.closed_at IS NULL
             AND cs.hr_blind_off
        )) THEN
    v_waive_reason := NULL;
    IF (public.fn_rg_require_not_excluded(p_user_id) ->> 'ok')::boolean IS DISTINCT FROM true THEN
      v_waive_reason := 'rg_limit';
    ELSIF coalesce((SELECT op.restrictions_enforced FROM public.ca_operator_policy op LIMIT 1), false)
          AND public.fn_ca_player_restricted(p_user_id, 'cash') THEN
      v_waive_reason := 'restricted';
    END IF;
    IF v_waive_reason IS NOT NULL THEN
      SELECT tb.cluster_id INTO v_classic_cluster_id FROM public.tables tb WHERE tb.id = p_table_id;
      PERFORM public.fn_lightning_blind_off_waive(p_user_id, p_table_id, v_classic_cluster_id, v_waive_reason);
    END IF;
  END IF;
  RETURN v_n > 0;$n_bo2$;
BEGIN
  SELECT proacl, prosecdef, proowner
    INTO v_acl_before, v_sec_before, v_owner_before
    FROM pg_proc WHERE oid = v_sig;

  IF (length(v_def) - length(replace(v_def, v_o1, ''))) / length(v_o1) <> 1 THEN
    RAISE EXCEPTION 'CASH_SESSION_SET_BLIND_OFF_ANCHOR_CHANGED 1';
  END IF;
  IF (length(v_def) - length(replace(v_def, v_o2, ''))) / length(v_o2) <> 1 THEN
    RAISE EXCEPTION 'CASH_SESSION_SET_BLIND_OFF_ANCHOR_CHANGED 2';
  END IF;

  v_def := replace(v_def, v_o1, v_n1);
  v_def := replace(v_def, v_o2, v_n2);
  EXECUTE v_def;

  SELECT proacl, prosecdef, proowner
    INTO v_acl_after, v_sec_after, v_owner_after
    FROM pg_proc WHERE oid = v_sig;
  IF v_acl_after IS DISTINCT FROM v_acl_before
     OR v_sec_after IS DISTINCT FROM v_sec_before
     OR v_owner_after IS DISTINCT FROM v_owner_before THEN
    RAISE EXCEPTION 'CASH_SESSION_SET_BLIND_OFF_SECURITY_METADATA_CHANGED';
  END IF;
END $patch_set_blind_off$;

-- 6. fn_cash_session_evaluate: anchored substitution adding Classic Cash &
--    Must Move RG/Restricted waiver parity inside the existing player_id-ordered
--    FOR UPDATE lock and preserving stay_last_tick_at during no-op blind-off
--    continuity polls while preserving exact ACL/owner/prosecdef.
DO $patch_evaluate$
DECLARE
  v_sig           constant regprocedure := 'public.fn_cash_session_evaluate(uuid,jsonb)'::regprocedure;
  v_def           text := pg_get_functiondef(v_sig);
  v_acl_before    aclitem[];
  v_sec_before    boolean;
  v_owner_before  oid;
  v_acl_after     aclitem[];
  v_sec_after     boolean;
  v_owner_after   oid;
  v_o1            constant text := $o_ev1$  v_hr_left integer; v_bw_left integer;
BEGIN$o_ev1$;
  v_n1            constant text := $n_ev1$  v_hr_left integer; v_bw_left integer;
  v_restrictions_enforced boolean := false;
  v_waive_reason text;
  v_tick_at timestamptz;
BEGIN$n_ev1$;
  v_o2            constant text := $o_ev2$  SELECT t.id, t.tournament_id, t.max_buy_in INTO v_t FROM public.tables t WHERE t.id = p_table_id;
  IF NOT FOUND OR v_t.tournament_id IS NOT NULL THEN RETURN v_out; END IF;
  -- The hosting club's choice (20261107 club setting): on and 10 by default.
  SELECT c.hit_run_enabled, c.hit_run_hands INTO v_hr_on, v_hr_hands
    FROM public.tables t JOIN public.clubs c ON c.id = t.club_id WHERE t.id = p_table_id;
  v_hr_on := coalesce(v_hr_on, true);
  v_hr_hands := coalesce(v_hr_hands, 10);$o_ev2$;
  v_n2            constant text := $n_ev2$  SELECT t.id, t.tournament_id, t.max_buy_in, t.cluster_id, g.cluster_mode, g.cluster_epoch
    INTO v_t
    FROM public.tables t
    LEFT JOIN public.cash_games g ON g.id = t.cluster_id
   WHERE t.id = p_table_id;
  IF NOT FOUND OR v_t.tournament_id IS NOT NULL THEN RETURN v_out; END IF;
  -- The hosting club's choice (20261107 club setting): on and 10 by default.
  SELECT c.hit_run_enabled, c.hit_run_hands INTO v_hr_on, v_hr_hands
    FROM public.tables t JOIN public.clubs c ON c.id = t.club_id WHERE t.id = p_table_id;
  v_hr_on := coalesce(v_hr_on, true);
  v_hr_hands := coalesce(v_hr_hands, 10);
  v_restrictions_enforced := coalesce(
    (SELECT op.restrictions_enforced FROM public.ca_operator_policy op LIMIT 1),
    false
  );$n_ev2$;
  v_o3            constant text := $o_ev3$    UPDATE public.cash_player_session
       SET stay_remaining_ms = v_rem,
           stay_last_tick_at = v_now,
           stay_running      = v_running,
           hr_hands_required = v_req,
           hr_hands_played   = v_played,
           hr_reference_stack = v_ref,
           hr_doubles        = v_dbl,
           hr_completed      = v_done,
           hr_last_hand_ref  = v_last,
           hr_started_at     = v_started,
           hr_engine_ack     = v_ack,
           hr_big_win_hand_ref = v_bw_ref,
           hr_big_win_at     = v_bw_at,
           hr_big_win_required = v_bw_req,
           hr_big_win_played = v_bw_played,
           hr_big_win_net    = v_bw_net,
           hr_big_win_bb     = v_bw_bb,
           big_pot_hand_ref  = v_bp_ref,
           hands_since_big_pot = v_bp_since,
           start_basis       = coalesce(start_basis, v_basis)
     WHERE id = v_s.id;

    v_hr_left := public.fn_cash_hit_run_hands_remaining(v_req, v_played, v_done, v_ack, v_stack, v_s.baseline);
    v_bw_left := public.fn_cash_big_win_hands_remaining(v_bw_req, v_bw_played, v_ack, v_stack);
    v_left := greatest(v_hr_left, v_bw_left);
    v_out := v_out || jsonb_build_object(
      'user_id', v_uid, 'baseline', v_s.baseline, 'stack', v_stack,
      'stay_remaining_ms', v_rem, 'stay_running', v_running,
      'stay_last_tick_at', v_now, 'stay_clock_ms', v_s.stay_clock_ms,
      'leave_locked', v_left > 0,
      'hands_required', v_req, 'hands_played', v_played, 'hands_remaining', v_left,
      'hit_run_hands_remaining', v_hr_left,
      'hit_run_doubles', v_dbl, 'hit_run_completed', v_done,
      'hit_run_countdown', (NOT v_done AND v_req > 0 AND v_stack > v_s.baseline),
      'big_win_required', v_bw_req, 'big_win_played', v_bw_played,
      'big_win_hands_remaining', v_bw_left, 'big_win_hand_id', v_bw_ref,
      'big_win_net', v_bw_net, 'big_win_bb', v_bw_bb,
      'hands_reason', CASE WHEN v_hr_left > 0 AND v_bw_left > 0 THEN 'both'
                           WHEN v_bw_left > 0 THEN 'big_win'
                           WHEN v_hr_left > 0 THEN 'hit_run' END,
      'start_basis', v_basis, 'hands_since_big_pot', v_bp_since,
      'blind_off', v_s.hr_blind_off);$o_ev3$;
  v_n3            constant text := $n_ev3$    v_hr_left := public.fn_cash_hit_run_hands_remaining(v_req, v_played, v_done, v_ack, v_stack, v_s.baseline);
    v_bw_left := public.fn_cash_big_win_hands_remaining(v_bw_req, v_bw_played, v_ack, v_stack);
    v_left := greatest(v_hr_left, v_bw_left);

    -- CLASSIC CASH & MUST MOVE COMPLIANCE PARITY (20261213053925): on any
    -- non-Lightning cash table, a seated player who owes Hit-and-Run or Big Win
    -- hands and is currently RG-excluded or cash-restricted (when enforced)
    -- cannot be dealt further hands, so their owed hands are waived inside the
    -- already-held FOR UPDATE row lock and recorded on the cluster audit trail.
    v_waive_reason := NULL;
    IF v_left > 0
       AND coalesce(v_t.cluster_mode, '') NOT IN ('lightning', 'frozen', 'paused', 'pending_off', 'draining') THEN
      IF EXISTS (SELECT 1 FROM public.responsible_gaming_limits rgl WHERE rgl.user_id = v_uid)
         AND (public.fn_rg_require_not_excluded(v_uid) ->> 'ok')::boolean IS DISTINCT FROM true THEN
        v_waive_reason := 'rg_limit';
      ELSIF v_restrictions_enforced AND public.fn_ca_player_restricted(v_uid, 'cash') THEN
        v_waive_reason := 'restricted';
      END IF;
      IF v_waive_reason IS NOT NULL THEN
        v_done := true;
        v_bw_played := greatest(v_bw_played, v_bw_req);
        v_hr_left := 0;
        v_bw_left := 0;
        v_left := 0;
      END IF;
    END IF;

    -- Preserve stay_last_tick_at during blind-off when no new matching hand
    -- settled so continuity polls (refreshAnchorContinuity) and non-dealt
    -- Classic table hands cannot mask a stalled blind-off in alert sweeps.
    v_tick_at := CASE
      WHEN coalesce(v_s.hr_blind_off, false)
           AND (v_hand IS NULL OR v_hand = v_s.hr_last_hand_ref
                OR v_last IS NOT DISTINCT FROM v_s.hr_last_hand_ref)
      THEN v_s.stay_last_tick_at
      ELSE v_now
    END;

    UPDATE public.cash_player_session
       SET stay_remaining_ms = v_rem,
           stay_last_tick_at = v_tick_at,
           stay_running      = v_running,
           hr_hands_required = v_req,
           hr_hands_played   = v_played,
           hr_reference_stack = v_ref,
           hr_doubles        = v_dbl,
           hr_completed      = v_done,
           hr_last_hand_ref  = v_last,
           hr_started_at     = v_started,
           hr_engine_ack     = v_ack,
           hr_big_win_hand_ref = v_bw_ref,
           hr_big_win_at     = v_bw_at,
           hr_big_win_required = v_bw_req,
           hr_big_win_played = v_bw_played,
           hr_big_win_net    = v_bw_net,
           hr_big_win_bb     = v_bw_bb,
           big_pot_hand_ref  = v_bp_ref,
           hands_since_big_pot = v_bp_since,
           start_basis       = coalesce(start_basis, v_basis)
     WHERE id = v_s.id;

    IF v_waive_reason IS NOT NULL AND v_t.cluster_id IS NOT NULL THEN
      INSERT INTO public.cash_cluster_events (game_id, table_id, kind, payload, cluster_epoch)
      VALUES (v_t.cluster_id, p_table_id, 'blind_off_waived', jsonb_build_object(
        'cluster_id', v_t.cluster_id, 'player_id', v_uid, 'cash_player_session_id', v_s.id,
        'hands_required', v_req, 'hands_played', v_played,
        'big_win_hands_required', v_bw_req,
        'reason', v_waive_reason, 'via', 'fn_cash_session_evaluate', 'at', v_now),
        coalesce(v_t.cluster_epoch, 0));
    END IF;

    v_out := v_out || jsonb_build_object(
      'user_id', v_uid, 'baseline', v_s.baseline, 'stack', v_stack,
      'stay_remaining_ms', v_rem, 'stay_running', v_running,
      'stay_last_tick_at', v_tick_at, 'stay_clock_ms', v_s.stay_clock_ms,
      'leave_locked', v_left > 0,
      'hands_required', v_req, 'hands_played', v_played, 'hands_remaining', v_left,
      'hit_run_hands_remaining', v_hr_left,
      'hit_run_doubles', v_dbl, 'hit_run_completed', v_done,
      'hit_run_countdown', (NOT v_done AND v_req > 0 AND v_stack > v_s.baseline),
      'big_win_required', v_bw_req, 'big_win_played', v_bw_played,
      'big_win_hands_remaining', v_bw_left, 'big_win_hand_id', v_bw_ref,
      'big_win_net', v_bw_net, 'big_win_bb', v_bw_bb,
      'hands_reason', CASE WHEN v_hr_left > 0 AND v_bw_left > 0 THEN 'both'
                           WHEN v_bw_left > 0 THEN 'big_win'
                           WHEN v_hr_left > 0 THEN 'hit_run' END,
      'start_basis', v_basis, 'hands_since_big_pot', v_bp_since,
      'blind_off', v_s.hr_blind_off);$n_ev3$;
BEGIN
  SELECT proacl, prosecdef, proowner
    INTO v_acl_before, v_sec_before, v_owner_before
    FROM pg_proc WHERE oid = v_sig;

  IF (length(v_def) - length(replace(v_def, v_o1, ''))) / length(v_o1) <> 1 THEN
    RAISE EXCEPTION 'CASH_SESSION_EVALUATE_ANCHOR_CHANGED 1';
  END IF;
  IF (length(v_def) - length(replace(v_def, v_o2, ''))) / length(v_o2) <> 1 THEN
    RAISE EXCEPTION 'CASH_SESSION_EVALUATE_ANCHOR_CHANGED 2';
  END IF;
  IF (length(v_def) - length(replace(v_def, v_o3, ''))) / length(v_o3) <> 1 THEN
    RAISE EXCEPTION 'CASH_SESSION_EVALUATE_ANCHOR_CHANGED 3';
  END IF;

  v_def := replace(v_def, v_o1, v_n1);
  v_def := replace(v_def, v_o2, v_n2);
  v_def := replace(v_def, v_o3, v_n3);
  EXECUTE v_def;

  SELECT proacl, prosecdef, proowner
    INTO v_acl_after, v_sec_after, v_owner_after
    FROM pg_proc WHERE oid = v_sig;
  IF v_acl_after IS DISTINCT FROM v_acl_before
     OR v_sec_after IS DISTINCT FROM v_sec_before
     OR v_owner_after IS DISTINCT FROM v_owner_before THEN
    RAISE EXCEPTION 'CASH_SESSION_EVALUATE_SECURITY_METADATA_CHANGED';
  END IF;
END $patch_evaluate$;

-- 7. fn_lightning_alert_sweep: add 3 observation-only checks
--    (stranded_anchor_seat, stalled_blind_off, stuck_leave_pending) and
--    Section C state-page auto-resolution. Zero mutations to game/seat state.
CREATE OR REPLACE FUNCTION public.fn_lightning_alert_sweep(
  p_now timestamp with time zone DEFAULT now()
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  c_legs     constant text[] := ARRAY['fold_ack', 'ack_to_idle', 'idle_to_match', 'match_to_hand',
                                      'hand_to_first_render', 'fast_fold_to_next_hand',
                                      'normal_fold_to_next_hand', 'fold_watch_to_next_hand'];
  c_checks   constant text[] := ARRAY['frozen', 'stuck_conversion', 'drive_error', 'reaper_failure',
                                      'integrity_spike', 'latency_regression',
                                      'stranded_anchor_seat', 'stalled_blind_off', 'stuck_leave_pending'];
  c_modes    constant text[] := ARRAY['pending_on', 'lightning', 'pending_off', 'frozen', 'paused', 'draining'];
  v_now      timestamptz := LEAST(coalesce(p_now, now()), clock_timestamp());
  c          record;
  a          record;
  v_conv     record;
  v_stalled  record;
  v_stuck    record;
  v_cfg      jsonb;
  v_outcomes jsonb := '[]'::jsonb;
  v_errors   jsonb := '[]'::jsonb;
  v_scans    jsonb := '[]'::jsonb;
  v_checked  integer := 0;
  v_pruned   integer := 0;
  v_sqlstate text;
  v_msg      text;
  v_out      text;
  v_key      text;
  v_since    timestamptz;
  v_oldest   timestamptz;
  v_win      interval;
  v_n        integer;
  v_n2       integer;
  v_detail   jsonb;
  v_leg      text;
  v_ms       integer;
  v_scan     jsonb;
  v_resolve  boolean;
  v_fz_at    timestamptz;
  v_fz_p     jsonb;
  v_result   jsonb;
BEGIN
  -- ONE PASS AT A TIME: a pass that overruns its minute is not joined by the
  -- next one; the next one answers busy and the one after it runs.
  IF NOT pg_try_advisory_xact_lock(hashtext('lightning-alert-sweep')) THEN
    RETURN jsonb_build_object('ok', true, 'skipped', 'busy', 'as_of', v_now);
  END IF;

  -- A. THE INTEGRITY SCAN'S CALLER. A Cluster whose config turns
  --    integrity_telemetry on and that is not frozen is scanned once a UTC
  --    day over THE PREVIOUS FULL UTC DAY (a tumbling window, 2026-10-09
  --    Phase 11 remediation; it was the scan's rolling default every hour),
  --    at most five a pass, oldest first. A finding seen again on the next
  --    day extends its row. It runs before the checks so its findings count
  --    in this pass.
  FOR c IN
    SELECT cg.id
      FROM public.cash_games cg
      LEFT JOIN public.lightning_alert_sweep_state st ON st.key = 'integrity_scan:' || cg.id::text
     WHERE (cg.lightning_enabled IS TRUE OR cg.cluster_mode = ANY (c_modes))
       AND cg.cluster_mode IS DISTINCT FROM 'frozen'
       AND (st.last_at IS NULL OR st.last_at < date_trunc('day', v_now, 'UTC'))
     ORDER BY (st.last_at IS NOT NULL), st.last_at, cg.id
     LIMIT 500
  LOOP
    EXIT WHEN jsonb_array_length(v_scans) >= 5;
    BEGIN
      IF coalesce((public.fn_lightning_config(c.id) ->> 'integrity_telemetry')::boolean, false) THEN
        v_scan := public.fn_lightning_integrity_scan(c.id, date_trunc('day', v_now, 'UTC') - interval '1 day', date_trunc('day', v_now, 'UTC'));
        INSERT INTO public.lightning_alert_sweep_state (key, last_at, detail)
        VALUES ('integrity_scan:' || c.id::text, v_now, jsonb_build_object(
                  'ok', v_scan -> 'ok', 'window_from', v_scan -> 'window_from', 'window_to', v_scan -> 'window_to',
                  'hands_scanned', v_scan -> 'hands_scanned', 'written', v_scan -> 'written'))
        ON CONFLICT (key) DO UPDATE SET last_at = EXCLUDED.last_at, detail = EXCLUDED.detail;
        v_scans := v_scans || jsonb_build_object('cluster_id', c.id, 'ok', v_scan -> 'ok', 'written', v_scan -> 'written');
      END IF;
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS v_sqlstate = RETURNED_SQLSTATE, v_msg = MESSAGE_TEXT;
      v_errors := v_errors || jsonb_build_object('check', 'integrity_scan', 'cluster_id', c.id,
                                                 'sqlstate', v_sqlstate, 'message', left(v_msg, 300));
      -- A failing scan still counts as this hour's attempt, so it is not
      -- retried every minute.
      INSERT INTO public.lightning_alert_sweep_state (key, last_at, detail)
      VALUES ('integrity_scan:' || c.id::text, v_now, jsonb_build_object('ok', false, 'sqlstate', v_sqlstate))
      ON CONFLICT (key) DO UPDATE SET last_at = EXCLUDED.last_at, detail = EXCLUDED.detail;
      v_scans := v_scans || jsonb_build_object('cluster_id', c.id, 'ok', false, 'sqlstate', v_sqlstate);
    END;
  END LOOP;

  -- B. EVERY CHECK OF EVERY CLUSTER OF THE LIGHTNING ESTATE, each in its own
  --    sub-block.
  FOR c IN
    SELECT cg.id, cg.name, cg.club_id, cg.cluster_mode, cg.cluster_epoch, cg.lightning_enabled
      FROM public.cash_games cg
     WHERE cg.lightning_enabled IS TRUE OR cg.cluster_mode = ANY (c_modes)
     ORDER BY cg.id
     LIMIT 500
  LOOP
    v_checked := v_checked + 1;
    v_cfg := NULL;
    BEGIN
      v_cfg := public.fn_lightning_config(c.id);
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS v_sqlstate = RETURNED_SQLSTATE, v_msg = MESSAGE_TEXT;
      v_errors := v_errors || jsonb_build_object('check', 'config', 'cluster_id', c.id,
                                                 'sqlstate', v_sqlstate, 'message', left(v_msg, 300));
    END;
    v_cfg := coalesce(v_cfg, '{}'::jsonb);
    v_win := make_interval(secs => coalesce((v_cfg ->> 'alert_window_ms')::numeric, 600000) / 1000.0);

    -- B1. FROZEN, with no open page from any freeze source.
    BEGIN
      IF c.cluster_mode = 'frozen' THEN
        v_key := 'lightning_cluster_frozen:' || c.id::text;
        IF EXISTS (SELECT 1 FROM public.financial_alerts fa
                    WHERE NOT fa.resolved
                      AND fa.source IN ('lightning_formation', 'lightning_settlement', 'lightning_alerts')
                      AND fa.context ->> 'dedupe_key' = v_key) THEN
          v_out := 'open';
        ELSE
          v_fz_at := NULL; v_fz_p := NULL;
          SELECT e.at, e.payload INTO v_fz_at, v_fz_p
            FROM public.cash_cluster_events e
           WHERE e.game_id = c.id AND e.kind = 'cluster_frozen'
             AND e.at >= coalesce((SELECT ce.started_at FROM public.cash_cluster_epoch ce
                                    WHERE ce.cluster_id = c.id AND ce.ended_at IS NULL), '-infinity'::timestamptz)
           ORDER BY e.at DESC LIMIT 1;
          v_out := public.fn_lightning_alert_raise('frozen', c.id, v_key, 'critical',
            format('LIGHTNING_CLUSTER_FROZEN: Lightning Cluster %s (%s) is frozen at epoch %s%s and no alert is open for it. '
                   || 'A frozen Cluster is evidence: nothing mutates it. Read fn_lightning_operator_cluster and '
                   || 'fn_lightning_operator_forensics, then recover only through fn_cash_cluster_unfreeze(cluster, operator, reason).',
                   c.name, c.id, c.cluster_epoch, CASE WHEN v_fz_at IS NOT NULL THEN ' since ' || v_fz_at::text ELSE '' END),
            jsonb_build_object('cluster_name', c.name, 'club_id', c.club_id, 'cluster_epoch', c.cluster_epoch,
                               'frozen_at', v_fz_at, 'reason', v_fz_p ->> 'reason', 'invariant', v_fz_p ->> 'invariant',
                               'recovery', 'fn_cash_cluster_unfreeze(cluster_id, operator, reason)'));
        END IF;
        v_outcomes := v_outcomes || jsonb_build_object('check', 'frozen', 'outcome', v_out);
      END IF;
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS v_sqlstate = RETURNED_SQLSTATE, v_msg = MESSAGE_TEXT;
      v_errors := v_errors || jsonb_build_object('check', 'frozen', 'cluster_id', c.id,
                                                 'sqlstate', v_sqlstate, 'message', left(v_msg, 300));
    END;

    -- B2. A CONVERSION STUCK PAST THE REAPER.
    BEGIN
      v_ms := coalesce((v_cfg ->> 'alert_stuck_conversion_ms')::integer, 1200000);
      SELECT cc.id, cc.from_mode, cc.to_mode, cc.opened_at INTO v_conv
        FROM public.cash_cluster_conversion cc WHERE cc.cluster_id = c.id AND cc.status = 'pending';
      IF v_conv.id IS NOT NULL AND v_conv.opened_at < v_now - make_interval(secs => v_ms / 1000.0) THEN
        v_out := public.fn_lightning_alert_raise('stuck_conversion', c.id,
          'lightning_stuck_conversion:' || v_conv.id::text, 'critical',
          format('LIGHTNING_CONVERSION_STUCK: Lightning Cluster %s (%s) has held its %s -> %s conversion %s open since %s, '
                 || 'longer than %s ms and past the stuck-conversion reaper. Its member tables stay halted while it is open. '
                 || 'Read fn_lightning_operator_cluster (transitions) and the drive and reaper events.',
                 c.name, c.id, v_conv.from_mode, v_conv.to_mode, v_conv.id, v_conv.opened_at, v_ms),
          jsonb_build_object('cluster_name', c.name, 'club_id', c.club_id, 'cluster_mode', c.cluster_mode,
                             'conversion_id', v_conv.id, 'from_mode', v_conv.from_mode, 'to_mode', v_conv.to_mode,
                             'opened_at', v_conv.opened_at, 'threshold_ms', v_ms,
                             'age_ms', floor(extract(epoch FROM (v_now - v_conv.opened_at)) * 1000)::bigint));
        v_outcomes := v_outcomes || jsonb_build_object('check', 'stuck_conversion', 'outcome', v_out);
      END IF;
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS v_sqlstate = RETURNED_SQLSTATE, v_msg = MESSAGE_TEXT;
      v_errors := v_errors || jsonb_build_object('check', 'stuck_conversion', 'cluster_id', c.id,
                                                 'sqlstate', v_sqlstate, 'message', left(v_msg, 300));
    END;

    -- B3. DRIVE ERRORS in the window (since the key's last resolution).
    BEGIN
      v_key := 'lightning_drive_error:' || c.id::text;
      v_since := GREATEST(v_now - v_win, coalesce(
        (SELECT max(fa.resolved_at) FROM public.financial_alerts fa
          WHERE fa.source = 'lightning_alerts' AND fa.resolved AND fa.context ->> 'dedupe_key' = v_key
            AND fa.created_at > v_now - interval '30 days'), '-infinity'::timestamptz));
      SELECT count(*)::integer,
             jsonb_agg(jsonb_build_object('at', x.at, 'action', x.payload ->> 'action', 'mode', x.payload ->> 'mode',
                                          'sqlstate', x.payload ->> 'sqlstate', 'message', left(x.payload ->> 'message', 300))
                       ORDER BY x.at DESC) FILTER (WHERE x.rn <= 5)
        INTO v_n, v_detail
        FROM (SELECT e.at, e.payload, row_number() OVER (ORDER BY e.at DESC, e.id DESC) AS rn
                FROM public.cash_cluster_events e
               WHERE e.game_id = c.id AND e.at > v_since AND e.kind = 'lightning_drive_error') x;
      IF v_n >= coalesce((v_cfg ->> 'alert_drive_errors')::integer, 3) THEN
        v_out := public.fn_lightning_alert_raise('drive_error', c.id, v_key, 'warning',
          format('LIGHTNING_DRIVE_ERROR: the drive of Lightning Cluster %s (%s) failed %s time(s) since %s (threshold %s). '
                 || 'Each failure rolled back only that step; the latest is in this alert''s context.',
                 c.name, c.id, v_n, v_since, coalesce((v_cfg ->> 'alert_drive_errors')::integer, 3)),
          jsonb_build_object('cluster_name', c.name, 'club_id', c.club_id, 'errors', v_n, 'since', v_since,
                             'latest', v_detail));
        v_outcomes := v_outcomes || jsonb_build_object('check', 'drive_error', 'outcome', v_out);
      END IF;
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS v_sqlstate = RETURNED_SQLSTATE, v_msg = MESSAGE_TEXT;
      v_errors := v_errors || jsonb_build_object('check', 'drive_error', 'cluster_id', c.id,
                                                 'sqlstate', v_sqlstate, 'message', left(v_msg, 300));
    END;

    -- B4. REAPER FAILURES: a reap that recorded its own failure, or a live
    --     instance the formation reaper has left past its deadline for
    --     longer than the window (not judged on a frozen Cluster, whose
    --     instances are evidence and which has its own page).
    BEGIN
      v_key := 'lightning_reaper_failure:' || c.id::text;
      v_since := GREATEST(v_now - v_win, coalesce(
        (SELECT max(fa.resolved_at) FROM public.financial_alerts fa
          WHERE fa.source = 'lightning_alerts' AND fa.resolved AND fa.context ->> 'dedupe_key' = v_key
            AND fa.created_at > v_now - interval '30 days'), '-infinity'::timestamptz));
      SELECT count(*)::integer,
             jsonb_agg(jsonb_build_object('at', x.at, 'kind', x.kind, 'sqlstate', x.payload ->> 'sqlstate',
                                          'message', left(x.payload ->> 'message', 300))
                       ORDER BY x.at DESC) FILTER (WHERE x.rn <= 5)
        INTO v_n, v_detail
        FROM (SELECT e.at, e.kind, e.payload, row_number() OVER (ORDER BY e.at DESC, e.id DESC) AS rn
                FROM public.cash_cluster_events e
               WHERE e.game_id = c.id AND e.at > v_since
                 AND e.kind IN ('lightning_pending_on_reap_failed', 'lightning_pending_off_reap_failed')) x;
      v_n2 := 0;
      IF c.cluster_mode IS DISTINCT FROM 'frozen' THEN
        SELECT count(*)::integer INTO v_n2 FROM public.lightning_instance i
         WHERE i.cluster_id = c.id AND i.state IN ('forming', 'reserved', 'dealing', 'settling')
           AND i.deadline_at < v_now - v_win;
      END IF;
      IF v_n >= coalesce((v_cfg ->> 'alert_reaper_failures')::integer, 1) OR v_n2 > 0 THEN
        v_out := public.fn_lightning_alert_raise('reaper_failure', c.id, v_key, 'critical',
          format('LIGHTNING_REAPER_FAILURE: Lightning Cluster %s (%s) has %s failed reap(s) since %s and %s live instance(s) '
                 || 'past their deadline by more than the alert window. A stuck conversion or a buried instance holds players.',
                 c.name, c.id, v_n, v_since, v_n2),
          jsonb_build_object('cluster_name', c.name, 'club_id', c.club_id, 'failed_reaps', v_n,
                             'instances_past_deadline', v_n2, 'since', v_since, 'latest', v_detail));
        v_outcomes := v_outcomes || jsonb_build_object('check', 'reaper_failure', 'outcome', v_out);
      END IF;
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS v_sqlstate = RETURNED_SQLSTATE, v_msg = MESSAGE_TEXT;
      v_errors := v_errors || jsonb_build_object('check', 'reaper_failure', 'cluster_id', c.id,
                                                 'sqlstate', v_sqlstate, 'message', left(v_msg, 300));
    END;

    -- B5. AN INTEGRITY SPIKE: new high-severity signals in the window.
    BEGIN
      v_key := 'lightning_integrity_spike:' || c.id::text;
      v_since := GREATEST(v_now - v_win, coalesce(
        (SELECT max(fa.resolved_at) FROM public.financial_alerts fa
          WHERE fa.source = 'lightning_alerts' AND fa.resolved AND fa.context ->> 'dedupe_key' = v_key
            AND fa.created_at > v_now - interval '30 days'), '-infinity'::timestamptz));
      SELECT count(*)::integer, jsonb_object_agg(q.pattern_type, q.n)
        INTO v_n, v_detail
        FROM (SELECT s.pattern_type, count(*) AS n FROM public.lightning_integrity_signal s
               WHERE s.cluster_id = c.id AND s.severity = 'high' AND s.detected_at > v_since
               GROUP BY s.pattern_type) q;
      SELECT coalesce(sum((e.value #>> '{}')::integer), 0)::integer INTO v_n FROM jsonb_each(coalesce(v_detail, '{}'::jsonb)) e;
      IF v_n >= coalesce((v_cfg ->> 'alert_integrity_high_signals')::integer, 5) THEN
        v_out := public.fn_lightning_alert_raise('integrity_spike', c.id, v_key, 'warning',
          format('LIGHTNING_INTEGRITY_SPIKE: Lightning Cluster %s (%s) has %s new high-severity integrity signal(s) since %s '
                 || '(threshold %s). Review them in fn_lightning_operator_cluster; telemetry never changes seating.',
                 c.name, c.id, v_n, v_since, coalesce((v_cfg ->> 'alert_integrity_high_signals')::integer, 5)),
          jsonb_build_object('cluster_name', c.name, 'club_id', c.club_id, 'high_signals', v_n, 'since', v_since,
                             'by_pattern', v_detail));
        v_outcomes := v_outcomes || jsonb_build_object('check', 'integrity_spike', 'outcome', v_out);
      END IF;
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS v_sqlstate = RETURNED_SQLSTATE, v_msg = MESSAGE_TEXT;
      v_errors := v_errors || jsonb_build_object('check', 'integrity_spike', 'cluster_id', c.id,
                                                 'sqlstate', v_sqlstate, 'message', left(v_msg, 300));
    END;

    -- B6. A LATENCY REGRESSION, per leg.
    BEGIN
      FOREACH v_leg IN ARRAY c_legs LOOP
        v_detail := public.fn_lightning_latency_regression(c.id, v_leg, v_cfg, v_now);
        IF v_detail IS NOT NULL THEN
          v_out := public.fn_lightning_alert_raise('latency_regression', c.id,
            'lightning_latency_regression:' || c.id::text || ':' || v_leg, 'warning',
            format('LIGHTNING_LATENCY_REGRESSION: Lightning Cluster %s (%s) leg %s has had a p95 above %s ms in each of '
                   || 'its last %s windows. Measure before optimizing; the windows are in this alert''s context.',
                   c.name, c.id, v_leg, v_cfg -> 'alert_latency_p95_ms' ->> v_leg, jsonb_array_length(v_detail)),
            jsonb_build_object('cluster_name', c.name, 'club_id', c.club_id, 'leg', v_leg,
                               'ceiling_ms', (v_cfg -> 'alert_latency_p95_ms' ->> v_leg)::integer,
                               'min_samples', (v_cfg ->> 'alert_latency_min_samples')::integer,
                               'windows', v_detail));
          v_outcomes := v_outcomes || jsonb_build_object('check', 'latency_regression', 'outcome', v_out);
        END IF;
      END LOOP;
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS v_sqlstate = RETURNED_SQLSTATE, v_msg = MESSAGE_TEXT;
      v_errors := v_errors || jsonb_build_object('check', 'latency_regression', 'cluster_id', c.id,
                                                 'sqlstate', v_sqlstate, 'message', left(v_msg, 300));
    END;

    -- B7. STRANDED ANCHOR SEAT (observation-only, 20261213053925): active,
    --     funded, non-leaving seat on a live enabled lightning cluster table
    --     with no open pool session for > 5 minutes (scoped to the current
    --     occupant's stay) and not currently in a live Lightning hand.
    BEGIN
      IF c.cluster_mode = 'lightning' AND coalesce(c.lightning_enabled, false) = true THEN
        SELECT count(*)::integer,
               min(x.since_at),
               jsonb_agg(jsonb_build_object(
                 'seat_id', x.seat_id, 'table_id', x.table_id, 'user_id', x.user_id,
                 'is_sitting_out', x.is_sitting_out, 'leave_pending', x.leave_pending,
                 'since', x.since_at) ORDER BY x.since_at, x.seat_id) FILTER (WHERE x.rn <= 10)
          INTO v_n, v_oldest, v_detail
          FROM (
            SELECT ts.id AS seat_id, ts.table_id, ts.user_id,
                   coalesce(ts.is_sitting_out, false) AS is_sitting_out,
                   coalesce(ts.leave_pending, false) AS leave_pending,
                   st.since_at,
                   row_number() OVER (ORDER BY st.since_at, ts.id) AS rn
              FROM public.tables tb
              JOIN public.table_seats ts
                ON ts.table_id = tb.id
               AND ts.left_at IS NULL
               AND ts.user_id IS NOT NULL
               AND coalesce(ts.stack, 0) > 0
               AND coalesce(ts.leave_pending, false) = false
              JOIN LATERAL (
                SELECT GREATEST(
                         ts.joined_at,
                         coalesce(
                           (SELECT max(ps.exited_at)
                              FROM public.lightning_pool_session ps
                             WHERE ps.anchor_seat_id = ts.id
                               AND ps.player_id = ts.user_id
                               AND ps.entered_at >= ts.joined_at
                               AND ps.exited_at IS NOT NULL),
                           ts.joined_at)) AS since_at
              ) st ON true
             WHERE tb.cluster_id = c.id
               AND coalesce(tb.is_deleted, false) = false
               AND coalesce(tb.lifecycle, '') <> 'closed'
               AND NOT EXISTS (SELECT 1 FROM public.lightning_pool_session ps
                                WHERE ps.cluster_id = c.id
                                  AND ps.player_id = ts.user_id
                                  AND ps.exited_at IS NULL)
               AND st.since_at <= v_now - interval '5 minutes'
               AND public.fn_lightning_player_live_hand(ts.user_id, c.id) IS NULL
          ) x;
        IF v_n > 0 THEN
          v_key := 'lightning_stranded_anchor_seat:' || c.id::text;
          v_out := public.fn_lightning_alert_raise('stranded_anchor_seat', c.id, v_key,
            CASE WHEN v_oldest <= v_now - interval '30 minutes' THEN 'critical' ELSE 'warning' END,
            format('LIGHTNING_STRANDED_ANCHOR_SEAT: Lightning Cluster %s (%s) has %s active anchor seat(s) with no open '
                   || 'pool session for more than 5 minutes (oldest since %s) and no live Lightning hand. Observation only.',
                   c.name, c.id, v_n, v_oldest),
            jsonb_build_object('cluster_name', c.name, 'club_id', c.club_id,
                               'stranded_count', v_n, 'oldest_since', v_oldest, 'seats', v_detail));
          v_outcomes := v_outcomes || jsonb_build_object('check', 'stranded_anchor_seat', 'outcome', v_out);
        END IF;
      END IF;
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS v_sqlstate = RETURNED_SQLSTATE, v_msg = MESSAGE_TEXT;
      v_errors := v_errors || jsonb_build_object('check', 'stranded_anchor_seat', 'cluster_id', c.id,
                                                 'sqlstate', v_sqlstate, 'message', left(v_msg, 300));
    END;
  END LOOP;

  -- B8. STALLED BLIND-OFF (observation-only, 20261213053925): open
  --     cash_player_session with hr_blind_off = true and hands owed > 0 whose
  --     last progress timestamp (opened_at, hr_started_at, hr_big_win_at,
  --     stay_last_tick_at blind-off entry/hand stamp, and last dealt hand) is
  --     > 15 minutes old while its Lightning cluster (current epoch) or
  --     Classic / Must Move physical table actively settled hands in the last
  --     15 minutes.
  BEGIN
    FOR v_stalled IN
      SELECT cs.id AS session_id, cs.player_id, cs.table_id, tb.cluster_id,
             cg.name AS cluster_name, cg.cluster_mode, tb.club_id,
             prog.hands_owed, prog.last_progress_at
        FROM public.cash_player_session cs
        JOIN public.table_seats ts
          ON ts.table_id = cs.table_id AND ts.user_id = cs.player_id AND ts.left_at IS NULL
        JOIN public.tables tb
          ON tb.id = cs.table_id AND coalesce(tb.is_deleted, false) = false
         AND coalesce(tb.lifecycle, '') <> 'closed'
        LEFT JOIN public.cash_games cg ON cg.id = tb.cluster_id
        JOIN LATERAL (
          SELECT greatest(
                   public.fn_cash_hit_run_hands_remaining(
                     cs.hr_hands_required, cs.hr_hands_played, cs.hr_completed,
                     cs.hr_engine_ack, ts.stack, cs.baseline),
                   public.fn_cash_big_win_hands_remaining(
                     cs.hr_big_win_required, cs.hr_big_win_played,
                     cs.hr_engine_ack, ts.stack)) AS hands_owed,
                 GREATEST(
                   cs.opened_at,
                   coalesce(cs.hr_started_at, '-infinity'::timestamptz),
                   coalesce(cs.hr_big_win_at, '-infinity'::timestamptz),
                   coalesce(cs.stay_last_tick_at, '-infinity'::timestamptz),
                   coalesce(
                     CASE WHEN pg_input_is_valid(cs.hr_last_hand_ref, 'uuid') THEN
                       coalesce(
                         (SELECT lh.settled_at FROM public.lightning_hand lh WHERE lh.hand_id = cs.hr_last_hand_ref::uuid),
                         (SELECT hh.created_at FROM public.hand_history hh WHERE hh.id = cs.hr_last_hand_ref::uuid))
                     END, '-infinity'::timestamptz)) AS last_progress_at
        ) prog ON true
       WHERE cs.closed_at IS NULL
         AND cs.hr_blind_off IS TRUE
         AND prog.hands_owed > 0
         AND prog.last_progress_at <= v_now - interval '15 minutes'
         AND CASE WHEN cg.cluster_mode = 'lightning' THEN
               EXISTS (SELECT 1 FROM public.lightning_hand lh
                        WHERE lh.cluster_id = cg.id
                          AND lh.cluster_epoch = cg.cluster_epoch
                          AND lh.formed_at >= v_now - interval '15 minutes'
                          AND lh.settled_at IS NOT NULL)
             ELSE
               EXISTS (SELECT 1 FROM public.hand_history hh
                        WHERE hh.table_id = cs.table_id
                          AND hh.created_at >= v_now - interval '15 minutes')
             END
       ORDER BY prog.last_progress_at, cs.id
       LIMIT 100
    LOOP
      v_key := 'lightning_stalled_blind_off:' || v_stalled.session_id::text;
      v_out := public.fn_lightning_alert_raise('stalled_blind_off', v_stalled.cluster_id, v_key, 'warning',
        format('STALLED_BLIND_OFF: Cash session %s (player %s on table %s) has hr_blind_off = true with %s hand(s) owed '
               || 'and no progress since %s while the %s is actively settling hands. Observation only.',
               v_stalled.session_id, v_stalled.player_id, v_stalled.table_id, v_stalled.hands_owed,
               v_stalled.last_progress_at,
               CASE WHEN v_stalled.cluster_mode = 'lightning' THEN 'Lightning cluster' ELSE 'table' END),
        jsonb_build_object('cash_player_session_id', v_stalled.session_id,
                           'player_id', v_stalled.player_id, 'table_id', v_stalled.table_id,
                           'club_id', v_stalled.club_id, 'cluster_name', v_stalled.cluster_name,
                           'cluster_mode', v_stalled.cluster_mode, 'hands_owed', v_stalled.hands_owed,
                           'last_progress_at', v_stalled.last_progress_at));
      v_outcomes := v_outcomes || jsonb_build_object('check', 'stalled_blind_off', 'outcome', v_out);
    END LOOP;
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_sqlstate = RETURNED_SQLSTATE, v_msg = MESSAGE_TEXT;
    v_errors := v_errors || jsonb_build_object('check', 'stalled_blind_off', 'cluster_id', NULL,
                                               'sqlstate', v_sqlstate, 'message', left(v_msg, 300));
  END;

  -- B9. STUCK LEAVE PENDING (observation-only, 20261213053925): open seat with
  --     leave_pending = true older than 5 minutes and no active Lightning or
  --     physical hand.
  BEGIN
    FOR v_stuck IN
      SELECT ts.id AS seat_id, ts.occupancy_id, ts.table_id, ts.user_id,
             tb.cluster_id, tb.club_id, cg.name AS cluster_name,
             coalesce(sdr.created_at, ts.joined_at) AS pending_since
        FROM public.table_seats ts
        JOIN public.tables tb
          ON tb.id = ts.table_id AND tb.tournament_id IS NULL
         AND coalesce(tb.is_deleted, false) = false
         AND coalesce(tb.lifecycle, '') <> 'closed'
        LEFT JOIN public.cash_games cg ON cg.id = tb.cluster_id
        LEFT JOIN public.seat_departure_requests sdr ON sdr.occupancy_id = ts.occupancy_id
       WHERE ts.left_at IS NULL
         AND coalesce(ts.leave_pending, false) = true
         AND coalesce(sdr.created_at, ts.joined_at) <= v_now - interval '5 minutes'
         AND (cg.id IS NULL OR public.fn_lightning_player_live_hand(ts.user_id, cg.id) IS NULL)
         AND NOT EXISTS (SELECT 1 FROM public.hand_state_snapshots hss
                          WHERE hss.table_id = ts.table_id AND hss.is_complete = false)
       ORDER BY coalesce(sdr.created_at, ts.joined_at), ts.id
       LIMIT 100
    LOOP
      v_key := 'lightning_stuck_leave_pending:' || v_stuck.occupancy_id::text;
      v_out := public.fn_lightning_alert_raise('stuck_leave_pending', v_stuck.cluster_id, v_key, 'warning',
        format('STUCK_LEAVE_PENDING: Seat %s (occupancy %s, player %s on table %s) has been leave_pending since %s '
               || 'with no active Lightning or physical hand. Observation only.',
               v_stuck.seat_id, v_stuck.occupancy_id, v_stuck.user_id, v_stuck.table_id, v_stuck.pending_since),
        jsonb_build_object('seat_id', v_stuck.seat_id, 'occupancy_id', v_stuck.occupancy_id,
                           'table_id', v_stuck.table_id, 'user_id', v_stuck.user_id,
                           'club_id', v_stuck.club_id, 'cluster_name', v_stuck.cluster_name,
                           'pending_since', v_stuck.pending_since));
      v_outcomes := v_outcomes || jsonb_build_object('check', 'stuck_leave_pending', 'outcome', v_out);
    END LOOP;
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_sqlstate = RETURNED_SQLSTATE, v_msg = MESSAGE_TEXT;
    v_errors := v_errors || jsonb_build_object('check', 'stuck_leave_pending', 'cluster_id', NULL,
                                               'sqlstate', v_sqlstate, 'message', left(v_msg, 300));
  END;

  -- C. THE STATE PAGES ARE RE-MEASURED: a frozen Cluster that is no longer
  --    frozen, a conversion that is no longer pending, a leg that is no
  --    longer regressing, or a stranded/stalled/stuck seat that has cleared.
  --    Event pages stay for a person to close.
  FOR a IN
    SELECT fa.id, fa.context, fa.created_at
      FROM public.financial_alerts fa
     WHERE NOT fa.resolved AND fa.source = 'lightning_alerts'
       AND fa.context ->> 'check' IN (
         'frozen', 'stuck_conversion', 'latency_regression',
         'stranded_anchor_seat', 'stalled_blind_off', 'stuck_leave_pending')
     ORDER BY fa.created_at, fa.id
     LIMIT 500
  LOOP
    BEGIN
      v_resolve := false;
      IF a.context ->> 'check' = 'frozen' THEN
        v_resolve := NOT EXISTS (SELECT 1 FROM public.cash_games cg
                                  WHERE cg.id::text = a.context ->> 'cluster_id' AND cg.cluster_mode = 'frozen');
      ELSIF a.context ->> 'check' = 'stuck_conversion' THEN
        v_resolve := NOT EXISTS (SELECT 1 FROM public.cash_cluster_conversion cc
                                  WHERE cc.id::text = a.context ->> 'conversion_id' AND cc.status = 'pending');
      ELSIF a.context ->> 'check' = 'stranded_anchor_seat' THEN
        v_resolve := NOT (
          pg_input_is_valid(a.context ->> 'cluster_id', 'uuid')
          AND EXISTS (
            SELECT 1
              FROM public.cash_games cg
              JOIN public.tables tb ON tb.cluster_id = cg.id
               AND coalesce(tb.is_deleted, false) = false AND coalesce(tb.lifecycle, '') <> 'closed'
              JOIN public.table_seats ts ON ts.table_id = tb.id
               AND ts.left_at IS NULL AND ts.user_id IS NOT NULL
               AND coalesce(ts.stack, 0) > 0
               AND coalesce(ts.leave_pending, false) = false
              JOIN LATERAL (
                SELECT GREATEST(
                         ts.joined_at,
                         coalesce(
                           (SELECT max(ps.exited_at)
                              FROM public.lightning_pool_session ps
                             WHERE ps.anchor_seat_id = ts.id
                               AND ps.player_id = ts.user_id
                               AND ps.entered_at >= ts.joined_at
                               AND ps.exited_at IS NOT NULL),
                           ts.joined_at)) AS since_at
              ) st ON true
             WHERE cg.id = (a.context ->> 'cluster_id')::uuid
               AND cg.cluster_mode = 'lightning'
               AND coalesce(cg.lightning_enabled, false) = true
               AND NOT EXISTS (SELECT 1 FROM public.lightning_pool_session ps
                                WHERE ps.cluster_id = cg.id AND ps.player_id = ts.user_id AND ps.exited_at IS NULL)
               AND st.since_at <= v_now - interval '5 minutes'
               AND public.fn_lightning_player_live_hand(ts.user_id, cg.id) IS NULL));
      ELSIF a.context ->> 'check' = 'stalled_blind_off' THEN
        v_resolve := NOT (
          pg_input_is_valid(a.context ->> 'cash_player_session_id', 'uuid')
          AND EXISTS (
            SELECT 1
              FROM public.cash_player_session cs
              JOIN public.table_seats ts
                ON ts.table_id = cs.table_id AND ts.user_id = cs.player_id AND ts.left_at IS NULL
              JOIN LATERAL (
                SELECT greatest(
                         public.fn_cash_hit_run_hands_remaining(
                           cs.hr_hands_required, cs.hr_hands_played, cs.hr_completed,
                           cs.hr_engine_ack, ts.stack, cs.baseline),
                         public.fn_cash_big_win_hands_remaining(
                           cs.hr_big_win_required, cs.hr_big_win_played,
                           cs.hr_engine_ack, ts.stack)) AS hands_owed,
                       GREATEST(
                         cs.opened_at,
                         coalesce(cs.hr_started_at, '-infinity'::timestamptz),
                         coalesce(cs.hr_big_win_at, '-infinity'::timestamptz),
                         coalesce(cs.stay_last_tick_at, '-infinity'::timestamptz),
                         coalesce(
                           CASE WHEN pg_input_is_valid(cs.hr_last_hand_ref, 'uuid') THEN
                             coalesce(
                               (SELECT lh.settled_at FROM public.lightning_hand lh WHERE lh.hand_id = cs.hr_last_hand_ref::uuid),
                               (SELECT hh.created_at FROM public.hand_history hh WHERE hh.id = cs.hr_last_hand_ref::uuid))
                           END, '-infinity'::timestamptz)) AS last_progress_at
              ) prog ON true
             WHERE cs.id = (a.context ->> 'cash_player_session_id')::uuid
               AND cs.closed_at IS NULL
               AND cs.hr_blind_off IS TRUE
               AND prog.hands_owed > 0
               AND prog.last_progress_at <= v_now - interval '15 minutes'));
      ELSIF a.context ->> 'check' = 'stuck_leave_pending' THEN
        v_resolve := NOT (
          pg_input_is_valid(a.context ->> 'occupancy_id', 'uuid')
          AND EXISTS (
            SELECT 1
              FROM public.table_seats ts
             WHERE ts.occupancy_id = (a.context ->> 'occupancy_id')::uuid
               AND ts.left_at IS NULL
               AND coalesce(ts.leave_pending, false) = true));
      ELSE
        -- HYSTERESIS (2026-10-31): a latency page resolves only when it is at
        -- least 15 minutes old and the leg is clear now, 5 and 10 minutes ago.
        v_resolve := NOT EXISTS (SELECT 1 FROM public.cash_games cg WHERE cg.id::text = a.context ->> 'cluster_id')
                     OR (a.created_at <= v_now - interval '15 minutes'
                         AND public.fn_lightning_latency_regression((a.context ->> 'cluster_id')::uuid, a.context ->> 'leg',
                               public.fn_lightning_config((a.context ->> 'cluster_id')::uuid), v_now) IS NULL
                         AND public.fn_lightning_latency_regression((a.context ->> 'cluster_id')::uuid, a.context ->> 'leg',
                               public.fn_lightning_config((a.context ->> 'cluster_id')::uuid), v_now - interval '5 minutes') IS NULL
                         AND public.fn_lightning_latency_regression((a.context ->> 'cluster_id')::uuid, a.context ->> 'leg',
                               public.fn_lightning_config((a.context ->> 'cluster_id')::uuid), v_now - interval '10 minutes') IS NULL);
      END IF;
      IF v_resolve THEN
        UPDATE public.financial_alerts fa
           SET resolved = true, resolved_at = clock_timestamp(),
               resolution = format('Re-measured by fn_lightning_alert_sweep at %s: the %s condition raised at %s no longer holds.',
                                   v_now, a.context ->> 'check', a.created_at)
         WHERE fa.id = a.id AND NOT fa.resolved;
        IF FOUND THEN
          v_outcomes := v_outcomes || jsonb_build_object('check', a.context ->> 'check', 'outcome', 'resolved');
        END IF;
      END IF;
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS v_sqlstate = RETURNED_SQLSTATE, v_msg = MESSAGE_TEXT;
      v_errors := v_errors || jsonb_build_object('check', 'resolve:' || coalesce(a.context ->> 'check', '?'),
                                                 'cluster_id', a.context ->> 'cluster_id',
                                                 'sqlstate', v_sqlstate, 'message', left(v_msg, 300));
    END;
  END LOOP;

  -- D. RETENTION of the latency ledger: 30 days, at most 5000 rows a pass.
  BEGIN
    DELETE FROM public.lightning_latency_window w
     WHERE w.id IN (SELECT x.id FROM public.lightning_latency_window x
                     WHERE x.window_to < v_now - interval '30 days'
                     ORDER BY x.window_to LIMIT 5000);
    GET DIAGNOSTICS v_pruned = ROW_COUNT;
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_sqlstate = RETURNED_SQLSTATE, v_msg = MESSAGE_TEXT;
    v_errors := v_errors || jsonb_build_object('check', 'prune', 'cluster_id', NULL,
                                               'sqlstate', v_sqlstate, 'message', left(v_msg, 300));
  END;

  SELECT jsonb_build_object(
           'ok', true,
           'as_of', v_now,
           'clusters_checked', v_checked,
           'raised', (SELECT jsonb_object_agg(k, (SELECT count(*) FROM jsonb_array_elements(v_outcomes) o
                                                   WHERE o ->> 'check' = k AND o ->> 'outcome' = 'raised'))
                        FROM unnest(c_checks) k),
           'open', (SELECT jsonb_object_agg(k, (SELECT count(*) FROM jsonb_array_elements(v_outcomes) o
                                                 WHERE o ->> 'check' = k AND o ->> 'outcome' = 'open'))
                      FROM unnest(c_checks) k),
           'rate_limited', (SELECT count(*) FROM jsonb_array_elements(v_outcomes) o WHERE o ->> 'outcome' = 'rate_limited'),
           'resolved', (SELECT jsonb_object_agg(k, (SELECT count(*) FROM jsonb_array_elements(v_outcomes) o
                                                     WHERE o ->> 'check' = k AND o ->> 'outcome' = 'resolved'))
                          FROM unnest(c_checks) k),
           'integrity_scans', v_scans,
           'pruned', v_pruned,
           'errors', (SELECT coalesce(jsonb_agg(e.value ORDER BY e.ord), '[]'::jsonb)
                        FROM jsonb_array_elements(v_errors) WITH ORDINALITY e(value, ord) WHERE e.ord <= 50),
           'errors_total', jsonb_array_length(v_errors))
    INTO v_result;
  RETURN v_result;
END
$function$;
REVOKE ALL ON FUNCTION public.fn_lightning_alert_sweep(timestamp with time zone) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_lightning_alert_sweep(timestamp with time zone) TO service_role;

-- 8. fn_cash_game_lobby: anchored substitution enriching seat objects with
--    read-only leave_pending, hr_blind_off, and hr_hands_remaining via a
--    single-row LATERAL join while preserving exact ACL/owner/prosecdef.
DO $patch_lobby$
DECLARE
  v_sig           constant regprocedure := 'public.fn_cash_game_lobby(uuid)'::regprocedure;
  v_def           text := pg_get_functiondef(v_sig);
  v_acl_before    aclitem[];
  v_sec_before    boolean;
  v_owner_before  oid;
  v_acl_after     aclitem[];
  v_sec_after     boolean;
  v_owner_after   oid;
  v_old           constant text := $o_lobby$           'seats', (SELECT coalesce(jsonb_agg(jsonb_build_object(
                        'seat_number', ts.seat_number, 'user_id', ts.user_id,
                        'alias', public.fn_player_display_name(ts.user_id),
                        'stack', ts.stack, 'is_sitting_out', ts.is_sitting_out,
                        'joined_game_at', (SELECT r.joined_at FROM public.cash_game_roster r
                                            WHERE r.game_id = g.id AND r.user_id = ts.user_id AND r.left_at IS NULL))
                        ORDER BY ts.seat_number), '[]'::jsonb)
                       FROM public.table_seats ts WHERE ts.table_id = t.id AND ts.left_at IS NULL)$o_lobby$;
  v_new           constant text := $n_lobby$           'seats', (SELECT coalesce(jsonb_agg(jsonb_build_object(
                        'seat_number', ts.seat_number, 'user_id', ts.user_id,
                        'alias', public.fn_player_display_name(ts.user_id),
                        'stack', ts.stack, 'is_sitting_out', ts.is_sitting_out,
                        'leave_pending', coalesce(ts.leave_pending, false),
                        'hr_blind_off', coalesce(cps.hr_blind_off, false),
                        'hr_hands_remaining', coalesce(greatest(
                          public.fn_cash_hit_run_hands_remaining(
                            cps.hr_hands_required, cps.hr_hands_played, cps.hr_completed,
                            cps.hr_engine_ack, ts.stack, cps.baseline),
                          public.fn_cash_big_win_hands_remaining(
                            cps.hr_big_win_required, cps.hr_big_win_played,
                            cps.hr_engine_ack, ts.stack)), 0),
                        'joined_game_at', (SELECT r.joined_at FROM public.cash_game_roster r
                                            WHERE r.game_id = g.id AND r.user_id = ts.user_id AND r.left_at IS NULL))
                        ORDER BY ts.seat_number), '[]'::jsonb)
                       FROM public.table_seats ts
                       LEFT JOIN LATERAL (
                         SELECT s.hr_blind_off, s.hr_hands_required, s.hr_hands_played,
                                s.hr_completed, s.hr_engine_ack, s.baseline,
                                s.hr_big_win_required, s.hr_big_win_played
                           FROM public.cash_player_session s
                          WHERE s.player_id = ts.user_id
                            AND s.scope_type = 'table'
                            AND s.scope_id = ts.table_id
                            AND s.closed_at IS NULL
                          ORDER BY s.opened_at DESC, s.id DESC
                          LIMIT 1
                       ) cps ON true
                      WHERE ts.table_id = t.id AND ts.left_at IS NULL)$n_lobby$;
BEGIN
  SELECT proacl, prosecdef, proowner
    INTO v_acl_before, v_sec_before, v_owner_before
    FROM pg_proc WHERE oid = v_sig;

  IF (length(v_def) - length(replace(v_def, v_old, ''))) / length(v_old) <> 1 THEN
    RAISE EXCEPTION 'CASH_GAME_LOBBY_ANCHOR_CHANGED';
  END IF;

  v_def := replace(v_def, v_old, v_new);
  EXECUTE v_def;

  SELECT proacl, prosecdef, proowner
    INTO v_acl_after, v_sec_after, v_owner_after
    FROM pg_proc WHERE oid = v_sig;
  IF v_acl_after IS DISTINCT FROM v_acl_before
     OR v_sec_after IS DISTINCT FROM v_sec_before
     OR v_owner_after IS DISTINCT FROM v_owner_before THEN
    RAISE EXCEPTION 'CASH_GAME_LOBBY_SECURITY_METADATA_CHANGED';
  END IF;
END $patch_lobby$;

DO $post_images$
BEGIN
  IF md5(pg_get_functiondef('public.fn_lightning_player_legality(uuid,timestamp with time zone,uuid[],jsonb)'::regprocedure))
       IS DISTINCT FROM '840a4181ddadc3e12be82c5768f79780' THEN
    RAISE EXCEPTION 'Post-image differs for public.fn_lightning_player_legality(uuid,timestamp with time zone,uuid[],jsonb)';
  END IF;
  IF md5(pg_get_functiondef('public.fn_lightning_form_hand(uuid,uuid[],smallint,smallint,uuid,interval,interval,timestamp with time zone,text,uuid,jsonb)'::regprocedure))
       IS DISTINCT FROM '1c9ad5a5905372a8807f7ce8d7ae8885' THEN
    RAISE EXCEPTION 'Post-image differs for public.fn_lightning_form_hand(uuid,uuid[],smallint,smallint,uuid,interval,interval,timestamp with time zone,text,uuid,jsonb)';
  END IF;
  IF md5(pg_get_functiondef('public.fn_lightning_instance_begin_dealing(uuid,interval,timestamp with time zone)'::regprocedure))
       IS DISTINCT FROM 'c8f783c6f1a0fd2cf63cdd87880dc0ff' THEN
    RAISE EXCEPTION 'Post-image differs for public.fn_lightning_instance_begin_dealing(uuid,interval,timestamp with time zone)';
  END IF;
  IF md5(pg_get_functiondef('public.fn_lightning_pool_enter(uuid,timestamp with time zone)'::regprocedure))
       IS DISTINCT FROM 'ce08ecdc5514e572819999d98823fc1d' THEN
    RAISE EXCEPTION 'Post-image differs for public.fn_lightning_pool_enter(uuid,timestamp with time zone)';
  END IF;
  IF md5(pg_get_functiondef('public.fn_lightning_blind_off_waive(uuid,uuid,uuid,text)'::regprocedure))
       IS DISTINCT FROM '36ca8468c5ee55c623861f6e54f02365' THEN
    RAISE EXCEPTION 'Post-image differs for public.fn_lightning_blind_off_waive(uuid,uuid,uuid,text)';
  END IF;
  IF md5(pg_get_functiondef('public.fn_lightning_reap_expired_disconnects(uuid,timestamp with time zone,integer)'::regprocedure))
       IS DISTINCT FROM '9076ac41b24afb562ce4f17074f32331' THEN
    RAISE EXCEPTION 'Post-image differs for public.fn_lightning_reap_expired_disconnects(uuid,timestamp with time zone,integer)';
  END IF;
  IF md5(pg_get_functiondef('public.fn_cash_session_set_blind_off(uuid,uuid,boolean)'::regprocedure))
       IS DISTINCT FROM '40e87bbe416879987558db61ae9bc22f' THEN
    RAISE EXCEPTION 'Post-image differs for public.fn_cash_session_set_blind_off(uuid,uuid,boolean)';
  END IF;
  IF md5(pg_get_functiondef('public.fn_cash_session_evaluate(uuid,jsonb)'::regprocedure))
       IS DISTINCT FROM 'c7739019f40ed86358ff4b4c60b7231e' THEN
    RAISE EXCEPTION 'Post-image differs for public.fn_cash_session_evaluate(uuid,jsonb)';
  END IF;
  IF md5(pg_get_functiondef('public.fn_lightning_alert_sweep(timestamp with time zone)'::regprocedure))
       IS DISTINCT FROM 'cc9429ddf1ce4d9c79f5fca5ce3df039' THEN
    RAISE EXCEPTION 'Post-image differs for public.fn_lightning_alert_sweep(timestamp with time zone)';
  END IF;
  IF md5(pg_get_functiondef('public.fn_cash_game_lobby(uuid)'::regprocedure))
       IS DISTINCT FROM 'a75d5fa328a88ca04c906075919962cb' THEN
    RAISE EXCEPTION 'Post-image differs for public.fn_cash_game_lobby(uuid)';
  END IF;
END $post_images$;

-- @probe-for: public.fn_lightning_player_legality
DO $probe$
BEGIN
  PERFORM * FROM public.fn_lightning_player_legality(gen_random_uuid(), clock_timestamp(), ARRAY[]::uuid[], NULL);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_lightning_form_hand
DO $probe$
BEGIN
  PERFORM public.fn_lightning_form_hand(
    NULL, NULL, NULL, NULL, NULL, NULL, NULL, clock_timestamp(), NULL, NULL, NULL
  );
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_lightning_instance_begin_dealing
DO $probe$
BEGIN
  PERFORM public.fn_lightning_instance_begin_dealing(gen_random_uuid());
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_lightning_pool_enter
DO $probe$
BEGIN
  PERFORM public.fn_lightning_pool_enter(gen_random_uuid(), clock_timestamp());
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_lightning_blind_off_waive
DO $probe$
BEGIN
  PERFORM public.fn_lightning_blind_off_waive(gen_random_uuid(), gen_random_uuid(), NULL, 'restricted');
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_lightning_reap_expired_disconnects
DO $probe$
BEGIN
  PERFORM public.fn_lightning_reap_expired_disconnects(gen_random_uuid(), clock_timestamp(), 1);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_cash_session_set_blind_off
DO $probe$
BEGIN
  PERFORM public.fn_cash_session_set_blind_off(gen_random_uuid(), gen_random_uuid(), true);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_cash_session_evaluate
DO $probe$
BEGIN
  PERFORM public.fn_cash_session_evaluate(gen_random_uuid(), '[]'::jsonb);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-exempt: public.fn_lightning_alert_sweep cron sweep scans >12.8M cash_cluster_events rows when given 1970-01-01 and runs 24h integrity scans plus 5000-row latency deletes under live clock (exceeds 5s install budget); proved end-to-end on real PG 17 in scripts/qualify-lightning-blind-off.mjs (W8) and verified by post-image md5.

-- @probe-for: public.fn_cash_game_lobby
DO $probe$
DECLARE v_gid uuid;
BEGIN
  SELECT id INTO v_gid FROM public.cash_games LIMIT 1;
  IF v_gid IS NOT NULL THEN
    PERFORM public.fn_cash_game_lobby(v_gid);
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;

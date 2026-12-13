-- Exact production pre-images read from kuklfnapbkmacvwxktbh on 2026-12-13
-- before migration 20261213053925_lightning_legality_blind_off_alerts_and_lobby_status.sql.

-- public.fn_lightning_player_legality(uuid, timestamptz, uuid[], jsonb)
CREATE OR REPLACE FUNCTION public.fn_lightning_player_legality(p_cluster_id uuid, p_now timestamp with time zone, p_disconnected uuid[], p_player_platforms jsonb DEFAULT NULL::jsonb)
 RETURNS TABLE(player_id uuid, pool_session_id uuid, pool_slot_id uuid, legal boolean, reason_code text, detail jsonb)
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
        WHEN f.pool_state = 'sit_out' OR f.seat_sitting_out THEN 'SITTING_OUT'
        WHEN smarter_private.lightning_top_up_pending(f.anchor_seat_id) THEN 'TOP_UP_PENDING'
        WHEN coalesce(public.fn_lightning_pool_stack(f.pool_session_id), 0) <= 0 THEN 'NO_STACK'
        -- THE POPULATION'S PREDICATE HAS THE LAST WORD ON THE ANCHOR: anything
        -- it refuses that the four arms above did not name is still refused.
        WHEN NOT public.fn_lightning_anchor_is_live_eligible(f.anchor_seat_id, f.cluster_id, f.player_id) THEN 'ANCHOR_LEFT'
        WHEN f.restrictions_enforced AND public.fn_ca_player_restricted(f.player_id, 'cash') THEN 'RESTRICTED'
        WHEN (public.fn_rg_require_not_excluded(f.player_id) ->> 'ok')::boolean IS DISTINCT FROM true THEN 'RG_EXCLUDED'
        -- A LIGHTNING BLIND OFF ALWAYS COMPLETES (20261109224717): a confirmed
        -- blind off that still owes hands is dealt with nobody at the client;
        -- its hand host checks or folds the seat (fn_lightning_blind_off_players).
        WHEN (f.pool_state = 'disconnected'
              OR f.player_id = ANY (coalesce(p_disconnected, ARRAY[]::uuid[])))
             AND public.fn_lightning_hands_owed(f.pool_session_id, true) = 0 THEN 'DISCONNECTED'
        WHEN f.pool_state IS NULL OR f.pool_state NOT IN ('active', 'disconnected') THEN 'POOL_SESSION_NOT_ACTIVE'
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
        WHEN f.anchor_table_id = f.hourly_drain_table_id THEN 'CASH_HOURLY_CAP_DRAIN'
        WHEN f.joins_closed_at IS NOT NULL AND f.pool_entered_at >= f.joins_closed_at THEN 'LIGHTNING_JOINS_DISABLED'
        WHEN f.stop_requested_at IS NOT NULL
             AND public.fn_lightning_hands_owed(f.pool_session_id, true) = 0 THEN 'STOP_REQUESTED'
        WHEN f.slot_id IS NULL OR f.slot_epoch IS DISTINCT FROM f.cluster_epoch
             OR f.slot_session_id IS DISTINCT FROM f.pool_session_id THEN 'SLOT_NOT_OPEN'
        WHEN (SELECT count(DISTINCT r.cluster_id)
                FROM public.lightning_reservation r
                JOIN public.lightning_instance i ON i.id = r.lightning_instance_id
               WHERE r.player_id = f.player_id AND r.cluster_id <> f.cluster_id
                 AND r.state = 'committed'
                 AND i.state IN ('forming', 'reserved', 'dealing', 'settling')) >= f.multi_table_limit THEN 'MULTI_TABLE_LIMIT'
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

-- public.fn_lightning_form_hand(uuid, uuid[], smallint, smallint, uuid, interval, interval, timestamp with time zone, text, uuid, jsonb)
CREATE OR REPLACE FUNCTION public.fn_lightning_form_hand(p_cluster_id uuid, p_players uuid[], p_target_size smallint DEFAULT NULL::smallint, p_max_size smallint DEFAULT NULL::smallint, p_bb_player uuid DEFAULT NULL::uuid, p_reservation_ttl interval DEFAULT '00:00:20'::interval, p_form_window interval DEFAULT '00:00:45'::interval, p_now timestamp with time zone DEFAULT clock_timestamp(), p_matcher_version text DEFAULT NULL::text, p_request_id uuid DEFAULT NULL::uuid, p_player_platforms jsonb DEFAULT NULL::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  g           record;
  v_epoch     integer;
  v_cand      uuid[];
  v_legal     uuid[];
  v_pool      jsonb;
  v_seats     jsonb;
  v_n         integer;
  v_target    smallint;
  v_max       smallint;
  v_bb        uuid;
  v_sb        uuid;
  v_btn       uuid;
  -- 20261025050528: the candidates who post a live entry big blind.
  v_entry     uuid[] := ARRAY[]::uuid[];
  v_entry_on  boolean := false;
  v_ok        boolean;
  v_instance  uuid;
  v_hand      uuid;
  v_before    numeric;
  v_after     numeric;
  v_sqlstate  text;
  v_msg       text;
  -- 2026-09-26: the participants' money under the FOR SHARE lock, and the
  -- versions the hand is stamped with at step 7.
  v_money_before      text;
  v_money_after       text;
  v_rules_version     text;
  v_rake_version      text;
  v_blind_version     text;
  v_lightning_version text;
  -- 2026-09-26: the replayed hand, the constraint a refusal names, and
  -- nothing else.
  v_replay    record;
  v_constraint text;
  v_alert_id  uuid;
  v_alert_error text;
  -- 20261008043021: the cross-Cluster multi-table recount.
  v_mtl       jsonb;
  v_mtl_pid   uuid;
  v_mtl_row   record;
  v_ttl       interval := GREATEST(coalesce(p_reservation_ttl, interval '20 seconds'), interval '5 seconds');
  v_window    interval := GREATEST(coalesce(p_form_window, interval '45 seconds'), interval '5 seconds');
BEGIN
  IF p_cluster_id IS NULL OR p_players IS NULL OR coalesce(array_length(p_players, 1), 0) < 2 THEN
    RETURN jsonb_build_object('ok', false, 'formed', false, 'retry', false,
                              'reason', 'no_candidate_set');
  END IF;

  -- SPECIFICATION 2139 (2026-09-26). Every hand records its matcher_version,
  -- and the matcher is the one component the database cannot see, so only the
  -- caller can say which one it is. Refused before anything is locked, read or
  -- written.
  IF p_matcher_version IS NULL OR length(btrim(p_matcher_version)) = 0 THEN
    RETURN jsonb_build_object('ok', false, 'formed', false, 'retry', false,
                              'reason', 'matcher_version_required');
  END IF;

  -- A RETRY IS ANSWERED WITH THE HAND IT ALREADY FORMED (2026-09-26). A
  -- matcher that lost the answer to a formation - a timeout, a dropped
  -- connection - retries with the same p_request_id and is told what happened
  -- instead of forming a second hand out of the same players. Answered before
  -- the freeze, because reading what already happened is not forming a hand;
  -- two racing calls with one request id are decided by
  -- lightning_hand_one_per_request, whose violation is a retry, and the retry
  -- lands here.
  IF p_request_id IS NOT NULL THEN
    SELECT lh.hand_id, lh.cluster_id, lh.cluster_epoch, lh.lightning_instance_id, lh.player_count
      INTO v_replay FROM public.lightning_hand lh WHERE lh.request_id = p_request_id;
    IF FOUND THEN
      IF v_replay.cluster_id IS DISTINCT FROM p_cluster_id THEN
        RETURN jsonb_build_object('ok', false, 'formed', false, 'retry', false,
                                  'reason', 'request_id_belongs_to_another_cluster',
                                  'request_id', p_request_id);
      END IF;
      RETURN jsonb_build_object('ok', true, 'formed', true, 'retry', false, 'replayed', true,
        'hand_id', v_replay.hand_id, 'instance_id', v_replay.lightning_instance_id,
        'cluster_id', v_replay.cluster_id, 'cluster_epoch', v_replay.cluster_epoch,
        'players', v_replay.player_count,
        'bb', (SELECT hp.player_id FROM public.lightning_hand_player hp
                WHERE hp.hand_id = v_replay.hand_id AND hp.blind_role = 'bb'),
        'sb', (SELECT hp.player_id FROM public.lightning_hand_player hp
                WHERE hp.hand_id = v_replay.hand_id
                  AND (hp.blind_role = 'sb' OR (hp.seat = 1 AND hp.blind_role = 'entry_bb'))),
        'btn', (SELECT hp.player_id FROM public.lightning_hand_player hp
                 WHERE hp.hand_id = v_replay.hand_id AND hp."position" = 'btn'),
        'seats', (SELECT jsonb_agg(jsonb_build_object(
                           'player_id', hp.player_id, 'pool_slot_id', hp.pool_slot_id,
                           'pool_session_id', sl.pool_session_id, 'stack_before', hp.stack_before,
                           'seat', hp.seat, 'position', hp."position", 'blind_role', hp.blind_role)
                         ORDER BY hp.seat)
                    FROM public.lightning_hand_player hp
                    JOIN public.lightning_pool_slot sl ON sl.id = hp.pool_slot_id
                   WHERE hp.hand_id = v_replay.hand_id),
        'state', (SELECT li.state FROM public.lightning_instance li
                   WHERE li.id = v_replay.lightning_instance_id),
        'request_id', p_request_id);
    END IF;
  END IF;

  -- theFreezeIsTotal. Forming a hand during the maintenance break is exactly
  -- what the freeze forbids; releasing one is not, which is why
  -- fn_lightning_reap_formations and fn_lightning_instance_abandon are not
  -- gated and this is.
  IF public.fn_platform_frozen() THEN
    RETURN jsonb_build_object('ok', false, 'formed', false, 'retry', true,
                              'reason', 'platform_frozen');
  END IF;

  -- CONTENTION IS A RETRY, NOT A CRASH (2026-09-26). From here to the end of
  -- the function the barrier waits on locks - the Cluster row, the slots, the
  -- participants' pool sessions, the reap - and the estate sets lock_timeout.
  -- This sub-block catches lock_not_available, deadlock_detected and
  -- serialization_failure, and only those, rolls the whole formation back and
  -- answers formation_contended with a matcher_retry. It does NOT catch
  -- query_canceled: a cancel belongs to whoever asked for it, and the header of
  -- 20260926023047 says why.
  BEGIN

  -- THE CLUSTER ROW IS TAKEN FOR UPDATE BEFORE THE EPOCH IS READ, which
  -- serialises formation against fn_cash_cluster_commit_lightning's own
  -- FOR UPDATE on the same row. Without it "the epoch I bound is the epoch the
  -- Cluster is in" is likely rather than true, and a conversion landing
  -- between the read and the INSERT would bind a hand to an epoch that no
  -- longer exists.
  SELECT id, cluster_mode, lightning_enabled, cluster_epoch, handedness
    INTO g FROM public.cash_games WHERE id = p_cluster_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'formed', false, 'retry', false, 'reason', 'not_found');
  END IF;
  IF g.cluster_mode IS DISTINCT FROM 'lightning'
     OR coalesce(g.lightning_enabled, false) = false THEN
    RETURN jsonb_build_object('ok', false, 'formed', false, 'retry', false,
                              'reason', 'cluster_is_not_lightning',
                              'cluster_mode', g.cluster_mode,
                              'lightning_enabled', coalesce(g.lightning_enabled, false));
  END IF;
  IF NOT public.fn_lightning_template_allowed((SELECT cg.template_name FROM public.cash_games cg WHERE cg.id=g.id),(SELECT cg.ruleset_snapshot FROM public.cash_games cg WHERE cg.id=g.id)) THEN
    RETURN jsonb_build_object('ok',false,'formed',false,'retry',false,'reason','lightning_template_not_allowed');
  END IF;
  IF NOT public.fn_lightning_table_size_allowed((SELECT cg.handedness FROM public.cash_games cg WHERE cg.id=g.id)) THEN
    RETURN jsonb_build_object('ok',false,'formed',false,'retry',false,'reason','lightning_table_size_not_allowed');
  END IF;
  IF NOT public.fn_lightning_variant_allowed((SELECT cg.variant FROM public.cash_games cg WHERE cg.id=g.id)) THEN
    RETURN jsonb_build_object('ok',false,'formed',false,'retry',false,'reason','lightning_variant_not_allowed');
  END IF;
  v_epoch := g.cluster_epoch;
  IF NOT EXISTS (SELECT 1 FROM public.cash_cluster_epoch e
                  WHERE e.cluster_id = g.id AND e.epoch = v_epoch AND e.ended_at IS NULL) THEN
    RETURN jsonb_build_object('ok', false, 'formed', false, 'retry', false,
                              'reason', 'epoch_is_not_open', 'cluster_epoch', v_epoch);
  END IF;

  -- THE NEXT FORMATION BURIES THE LAST ONE'S CORPSE (2026-09-26). DECISION 2 of
  -- 20260925215731 said this and put it in fn_lightning_instance_open, which no
  -- formation path calls. It is here now, under the Cluster row lock and before
  -- the INSERT below, so a player it hands back is a legal candidate in this
  -- same call. The reaper clamps its clock to clock_timestamp().
  PERFORM public.fn_lightning_reap_formations(p_now, 200, g.id);

  -- SPECIFICATION 2137-2143: THE VERSIONS THIS HAND IS FORMED UNDER, read now,
  -- under the same Cluster row lock that binds its epoch. The header of
  -- 20260926023047 says why each comes from where it does.
  SELECT 'ruleset:' || md5(coalesce(cg.ruleset_snapshot, '{}'::jsonb)::text),
         'rake:' || md5(coalesce(cg.ruleset_snapshot -> 'rake', 'null'::jsonb)::text)
    INTO v_rules_version, v_rake_version
    FROM public.cash_games cg WHERE cg.id = g.id;
  SELECT 'fn_lightning_blind_order:' || md5(p.prosrc) INTO v_blind_version
    FROM pg_catalog.pg_proc p
   WHERE p.oid = 'public.fn_lightning_blind_order(uuid,integer,uuid[])'::regprocedure;
  SELECT 'fn_lightning_form_hand:' || md5(p.prosrc) INTO v_lightning_version
    FROM pg_catalog.pg_proc p
   WHERE p.oid = 'public.fn_lightning_form_hand(uuid,uuid[],smallint,smallint,uuid,interval,interval,timestamp with time zone,text,uuid,jsonb)'::regprocedure;

  -- THE MONEY GUARD NO LONGER MEASURES THE WHOLE POOL (2026-09-26). It read
  -- every pool session of the Cluster in two READ COMMITTED statements under no
  -- lock, so any commit anywhere in the Cluster between them looked like this
  -- formation moving money. It measures the participants now, under the
  -- FOR SHARE lock step 1 takes; see v_money_before below.

  -- The caller's order is the matcher's order and is preserved exactly;
  -- duplicates are collapsed to their first mention rather than silently
  -- seating somebody twice.
  v_cand := ARRAY(SELECT x.pid FROM (
              SELECT u.pid, min(u.ord) AS ord
                FROM unnest(p_players) WITH ORDINALITY AS u(pid, ord)
               WHERE u.pid IS NOT NULL
               GROUP BY u.pid) x ORDER BY x.ord);

  -- THE ANCHOR SEATS, FOR SHARE, FIRST (2026-09-26). The seat is the economic
  -- anchor and fn_lightning_pool_stack reads it, so from here to commit
  -- nothing may change a candidate's seat stack, departure or occupant - and
  -- they are taken BEFORE the slots and the pool sessions, because the
  -- deferred table_seats trigger that exits a departing anchor holds that seat
  -- and then writes its session and slot: a formation that already held those
  -- and waited on the seat would close the cycle. In seat id order, so two
  -- matchers queue rather than deadlock.
  PERFORM 1 FROM public.table_seats ts
   WHERE ts.id IN (SELECT ps.anchor_seat_id
                     FROM public.lightning_pool_slot sl
                     JOIN public.lightning_pool_session ps ON ps.id = sl.pool_session_id
                    WHERE sl.cluster_id = g.id AND sl.cluster_epoch = v_epoch
                      AND sl.closed_at IS NULL AND sl.player_id = ANY (v_cand))
   ORDER BY ts.id
   FOR SHARE;

  -- A stale plan is checked under the same anchor locks as its stack.
  -- A funded request is not needed here: this is an uncharged original intent.
  IF EXISTS (SELECT 1 FROM public.lightning_pool_session ps
      WHERE ps.cluster_id=g.id AND ps.player_id=ANY(v_cand)
        AND ps.exited_at IS NULL AND smarter_private.lightning_top_up_pending(ps.anchor_seat_id)) THEN
    RETURN jsonb_build_object('ok',true,'formed',false,'retry',true,'reason','top_up_pending');
  END IF;

  -- BARRIER STEP 1, AND THE LOCK THAT MAKES IT MEAN SOMETHING. The slots are
  -- taken FOR UPDATE in player_id order - a fixed order, so two matchers
  -- racing for an overlapping candidate set queue rather than deadlock.
  PERFORM 1 FROM public.lightning_pool_slot sl
   WHERE sl.cluster_id = g.id AND sl.cluster_epoch = v_epoch
     AND sl.closed_at IS NULL AND sl.player_id = ANY (v_cand)
   ORDER BY sl.player_id
   FOR UPDATE;

  -- AND THEIR POOL SESSIONS, FOR SHARE (2026-09-26), in pool session id order
  -- and BEFORE a single stack is read. From here to commit no other
  -- transaction can change a candidate's starting_stack, net_result,
  -- ending_stack or exited_at, so the stack_before snapshotted below is the
  -- stack that is still there when the hand commits, and the money guard at the
  -- end measures what THIS transaction did and nothing else. A settlement
  -- writing to one of these players waits for the formation, which is
  -- milliseconds.
  PERFORM 1 FROM public.lightning_pool_session ps
   WHERE ps.id IN (SELECT sl.pool_session_id FROM public.lightning_pool_slot sl
                    WHERE sl.cluster_id = g.id AND sl.cluster_epoch = v_epoch
                      AND sl.closed_at IS NULL AND sl.player_id = ANY (v_cand))
   ORDER BY ps.id
   FOR SHARE;

  -- P0 LEGALITY, and there is no is_horse in it. Law 10.5: a horse is a
  -- player. A candidate is legal when they hold an open pool slot at THIS
  -- Cluster and THIS epoch, an open and active pool session, a strictly
  -- positive stack - a player who cannot post is not a legal candidate - and
  -- no reservation anybody else is already holding.
  SELECT coalesce(array_agg(q.pid), ARRAY[]::uuid[]) INTO v_legal FROM (
    SELECT sl.player_id AS pid
      FROM public.lightning_pool_slot sl
      JOIN public.lightning_pool_session ps ON ps.id = sl.pool_session_id
     WHERE sl.cluster_id = g.id AND sl.cluster_epoch = v_epoch AND sl.closed_at IS NULL
       AND sl.player_id = ANY (v_cand)
       AND ps.cluster_id = g.id AND ps.cluster_epoch = v_epoch
       AND ps.exited_at IS NULL AND ps.state = 'active'
       AND public.fn_lightning_pool_stack(ps.id) > 0
       -- THE SAME QUESTION THE POPULATION ASKS (2026-09-26): the anchor seat is
       -- live eligible - not left, not sitting out, not leaving, chips on it,
       -- at a live table of this Cluster, held by this player - and the cash
       -- session the pool session is subordinate to is still open.
       AND public.fn_lightning_anchor_is_live_eligible(ps.anchor_seat_id, g.id, ps.player_id)
       AND NOT smarter_private.lightning_top_up_pending(ps.anchor_seat_id)
       AND EXISTS (SELECT 1 FROM public.cash_player_session cps
                    WHERE cps.id = ps.cash_player_session_id AND cps.closed_at IS NULL)
       AND NOT EXISTS (SELECT 1 FROM public.lightning_reservation r
                        WHERE r.cluster_id = sl.cluster_id AND r.player_id = sl.player_id
                          AND r.state IN ('pending', 'committed'))
  ) q;

  -- AND THE P2 ORDER COMES FROM THE ONE FUNCTION THAT OWNS THE KEY. An earlier
  -- cut of this file wrote the ordering out a second time here, and the two
  -- copies were then two places for the key to drift - which a mutation run
  -- caught by changing one of them and watching nothing go red, because the
  -- other was the one that mattered. fn_lightning_blind_order is now the only
  -- expression of specification 601-608 in the database, and this is its
  -- caller.
  SELECT jsonb_agg(jsonb_build_object(
           'player_id',       bo.player_id,
           'pool_slot_id',    bo.pool_slot_id,
           'pool_session_id', sl.pool_session_id,
           'stack',           public.fn_lightning_pool_stack(sl.pool_session_id),
           'bb_unresolved',   bo.bb_unresolved,
           'last_bb_at',      bo.last_bb_at,
           'hands_since_sb',  sl.hands_since_sb,
           'newcomer',        (sl.last_bb_at IS NULL AND NOT coalesce((
             -- LIGHTNING_CONVERSION_SEAT (20261024213844): the epoch's conversion
             -- entered this seat for a player already at the tables.
             SELECT cs_cps.opened_at < cs_ep.started_at
                    AND cs_ps.entered_at < cs_ep.started_at + interval '5 seconds'
                    AND sl.opened_at < cs_ep.started_at + interval '5 seconds'
               FROM public.lightning_pool_session cs_ps
               JOIN public.cash_player_session cs_cps ON cs_cps.id = cs_ps.cash_player_session_id
               JOIN public.cash_cluster_epoch cs_ep ON cs_ep.cluster_id = sl.cluster_id AND cs_ep.epoch = sl.cluster_epoch
              WHERE cs_ps.id = sl.pool_session_id), false)),
           'debt_age',        bo.debt_age,
           'entered_pool',    bo.entered_pool,
           'caller_rank',     o.ord)
         ORDER BY bo.p2_rank)
    INTO v_pool
    FROM public.fn_lightning_blind_order(g.id, v_epoch, v_legal) bo
    JOIN public.lightning_pool_slot sl ON sl.id = bo.pool_slot_id
    JOIN unnest(v_cand) WITH ORDINALITY AS o(pid, ord) ON o.pid = bo.player_id;

  v_n      := coalesce(jsonb_array_length(v_pool), 0);
  v_target := GREATEST(4, LEAST(6, coalesce(p_target_size, 6)))::smallint;
  v_max := 6;
  IF v_max < v_target THEN v_max := v_target; END IF;
  IF v_target < 2 THEN v_target := 2; END IF;
  IF v_max > 9 THEN v_max := 9; END IF;


  -- Direct formation callers obey the same wait as the matcher. The latest
  -- eligible arrival starts the one second; an old first arrival cannot
  -- prematurely release a newly ready fifth player.
  IF v_n = 5 AND v_target = 5 AND coalesce((
    SELECT max(sl.idle_since) FROM public.lightning_pool_slot sl
     WHERE sl.cluster_id=g.id AND sl.id IN (SELECT (x->>'pool_slot_id')::uuid FROM jsonb_array_elements(v_pool) x) AND sl.closed_at IS NULL
  ), coalesce(p_now,clock_timestamp())) > coalesce(p_now,clock_timestamp()) - interval '1 second' THEN
    RETURN jsonb_build_object('ok',false,'formed',false,'reason','WAITING_FOR_SIXTH_PLAYER');
  END IF;
  -- THIN POOL (20261110): a direct caller asking for four obeys the matcher's
  -- 1.5 seconds from the latest arrival.
  IF v_n = 4 AND v_target = 4 AND coalesce((
    SELECT max(sl.idle_since) FROM public.lightning_pool_slot sl
     WHERE sl.cluster_id=g.id AND sl.id IN (SELECT (x->>'pool_slot_id')::uuid FROM jsonb_array_elements(v_pool) x) AND sl.closed_at IS NULL
  ), coalesce(p_now,clock_timestamp())) > coalesce(p_now,clock_timestamp()) - interval '1.5 seconds' THEN
    RETURN jsonb_build_object('ok',false,'formed',false,'reason','WAITING_FOR_FIFTH_PLAYER');
  END IF;
  IF v_n < v_target THEN
    -- SPECIFICATION 733. Nothing was taken, so there is nothing to release -
    -- but the retry still has to be VISIBLE, or a matcher spinning on a pool
    -- that can never fill leaves no trace anywhere.
    INSERT INTO public.cash_cluster_events (game_id, kind, payload, cluster_epoch, request_id)
    VALUES (g.id, 'lightning_matcher_retry', jsonb_build_object(
      'reason', 'insufficient_legal_candidates', 'offered', array_length(v_cand, 1),
      'legal', v_n, 'target_size', v_target, 'at', p_now), v_epoch, p_request_id);
    RETURN jsonb_build_object('ok', true, 'formed', false, 'retry', true,
                              'reason', 'insufficient_legal_candidates',
                              'offered', array_length(v_cand, 1), 'legal', v_n,
                              'target_size', v_target);
  END IF;

  -- OVER-SUPPLY IS TRIMMED ALONG THE P2 KEY, not along the caller's order, so
  -- the player most owed a big blind is never the one dropped.
  IF v_n > v_max THEN
    SELECT jsonb_agg(z.e ORDER BY z.ord) INTO v_pool
      FROM (SELECT e, ord FROM jsonb_array_elements(v_pool) WITH ORDINALITY t(e, ord)) z
     WHERE z.ord <= v_max;
    v_n := v_max;
  END IF;

  -- BARRIER STEP 5, FIRST HALF, AND THE ONE P2 RULE THAT HAS TO LIVE DOWN
  -- HERE. The barrier's own choice is the P2-maximal candidate. A matcher may
  -- override it, and may not override it with somebody P2 could never have
  -- chosen: p_bb_player is accepted only if it ties on the WHOLE key -
  -- unresolved obligation, last_bb_at, blind-debt age - with the candidate the
  -- barrier would have taken.
  v_bb := (v_pool -> 0 ->> 'player_id')::uuid;
  IF p_bb_player IS NOT NULL AND p_bb_player IS DISTINCT FROM v_bb THEN
    -- AND POOL ENTRY (2026-09-26), P2 tie-break 3. Without it a matcher could
    -- name a player who loses on pool entry. The only freedom left is among
    -- players P2 cannot tell apart except by id, and the id is a tie-break for
    -- determinism, not a fairness rule.
    SELECT ((e -> 'bb_unresolved'), (e -> 'last_bb_at'), (e -> 'debt_age'), (e -> 'entered_pool'))
           IS NOT DISTINCT FROM
           ((v_pool -> 0 -> 'bb_unresolved'), (v_pool -> 0 -> 'last_bb_at'), (v_pool -> 0 -> 'debt_age'),
            (v_pool -> 0 -> 'entered_pool'))
      INTO v_ok
      FROM jsonb_array_elements(v_pool) e
     WHERE (e ->> 'player_id')::uuid = p_bb_player;
    IF NOT coalesce(v_ok, false) THEN
      RETURN jsonb_build_object('ok', false, 'formed', false, 'retry', false,
                                'reason', 'bb_choice_is_not_p2_legal',
                                'asked_for', p_bb_player, 'p2_would_choose', v_bb);
    END IF;
    v_bb := p_bb_player;
  END IF;

  -- ENTRY BIG BLIND (20261025050528). A candidate who has never been the
  -- big blind (last_bb_at NULL on the barrier's own locked P2 row), is not a
  -- conversion seat and is not this hand's big blind posts a live entry big
  -- blind from their seat. Only
  -- when the calling engine posts it and the row can record it (the gate);
  -- otherwise the set is empty and the barrier is the barrier before this
  -- change. The small blind is taken from the others first; a hand with
  -- nobody else gives seat 1 to an entry poster, whose small blind is then
  -- dead.
  -- THE ENTRY BIG BLIND GATE (20261025050528). Open only when the calling
  -- engine posts the entry big blind (PostgREST request.headers carries
  -- x-smarter-lightning-entry-bb: 1, which LightningSupervisor sends) AND
  -- lightning_hand_player can record it (20261025050534 admits 'entry_bb').
  -- Either missing, nothing here emits 'entry_bb' and this is the function
  -- it was before.
  BEGIN
    v_entry_on := coalesce(nullif(current_setting('request.headers', true), '')::jsonb
                             ->> 'x-smarter-lightning-entry-bb', '') = '1'
                  AND EXISTS (SELECT 1 FROM pg_catalog.pg_constraint c
                               WHERE c.conrelid = 'public.lightning_hand_player'::regclass
                                 AND c.conname = 'lightning_hand_player_blind_role_check'
                                 AND position('''entry_bb''' IN pg_catalog.pg_get_constraintdef(c.oid)) > 0);
  EXCEPTION WHEN invalid_text_representation THEN
    v_entry_on := false;
  END;
  IF v_entry_on THEN
    v_entry := ARRAY(SELECT (t.e ->> 'player_id')::uuid
                       FROM jsonb_array_elements(v_pool) WITH ORDINALITY t(e, ord)
                      WHERE (t.e ->> 'player_id')::uuid IS DISTINCT FROM v_bb
                        AND coalesce((t.e ->> 'newcomer')::boolean, false)
                      ORDER BY t.ord);
  END IF;
  SELECT (t.e ->> 'player_id')::uuid INTO v_sb
    FROM jsonb_array_elements(v_pool) WITH ORDINALITY t(e, ord)
   WHERE (t.e ->> 'player_id')::uuid IS DISTINCT FROM v_bb
   ORDER BY ((t.e ->> 'player_id')::uuid = ANY (v_entry)),
             -- SMALL BLIND BY RECENCY (20261110): the most hands since a small blind.
             (t.e ->> 'hands_since_sb')::integer DESC,
             t.ord LIMIT 1;

  -- BARRIER STEPS 3, 4, 5 AND 6 AS ONE MAP. Seat 1 is the small blind, seat 2
  -- the big blind, and seats 3..n are filled IN THE ORDER THE CALLER GAVE
  -- THEM: P3 position fairness is advisory and the matcher's, and a barrier
  -- that re-sorted those seats would be quietly overruling it. Heads-up, seat
  -- 1 is the button and posts the small blind, which is why blind_role and
  -- position are separate columns.
  SELECT jsonb_agg(jsonb_build_object(
           'player_id',       s.pid,
           'pool_slot_id',    (s.e ->> 'pool_slot_id')::uuid,
           'pool_session_id', (s.e ->> 'pool_session_id')::uuid,
           'stack_before',    (s.e ->> 'stack')::numeric,
           'seat',            s.seat,
           'position', CASE WHEN v_n = 2 AND s.seat = 1 THEN 'btn'
                            WHEN v_n = 2                THEN 'bb'
                            WHEN s.seat = 1             THEN 'sb'
                            WHEN s.seat = 2             THEN 'bb'
                            WHEN s.seat = v_n           THEN 'btn'
                            WHEN s.seat = v_n - 1       THEN 'co'
                            WHEN s.seat = v_n - 2       THEN 'hj'
                            -- SEVEN, EIGHT AND NINE HANDED (2026-09-26). Every
                            -- seat below the hijack used to be utg, so an
                            -- eight-handed hand had three players under the
                            -- gun and three utg_counts moved. Exactly one now.
                            WHEN s.seat = 3             THEN 'utg'
                            WHEN s.seat = v_n - 3       THEN 'lj'
                            WHEN s.seat = 4             THEN 'utg1'
                            ELSE 'utg2' END,
           'blind_role', CASE WHEN s.pid = ANY (v_entry) THEN 'entry_bb'
                              WHEN s.seat = 1 THEN 'sb'
                              WHEN s.seat = 2 THEN 'bb'
                              ELSE 'none' END)
         ORDER BY s.seat)
    INTO v_seats
    FROM (
      SELECT r.e, r.pid,
             (CASE WHEN r.pid = v_bb THEN 2
                   WHEN r.pid = v_sb THEN 1
                   ELSE 2 + row_number() OVER (PARTITION BY (r.pid IN (v_bb, v_sb))
                                               ORDER BY r.crank) END)::smallint AS seat
        FROM (SELECT t.e, (t.e ->> 'player_id')::uuid AS pid, (t.e ->> 'caller_rank')::integer AS crank
                FROM jsonb_array_elements(v_pool) t(e)) r
    ) s;

  SELECT (x ->> 'player_id')::uuid INTO v_btn
    FROM jsonb_array_elements(v_seats) x WHERE x ->> 'position' = 'btn';

  -- F12'S SHAPE, MEASURED OVER THE PARTICIPANTS (2026-09-26). Every money
  -- column of every participant's pool session, ordered, as text - not a sum,
  -- so two stacks that swapped are a difference too. These rows are held
  -- FOR SHARE since step 1, so nothing but this transaction can change them
  -- before the comparison at the end.
  SELECT string_agg(ps.id || ':' || coalesce(ps.starting_stack::text, 'null')
                    || ':' || coalesce(ps.net_result::text, 'null')
                    || ':' || coalesce(ps.ending_stack::text, 'null')
                    || ':' || coalesce(ps.exited_at::text, 'open')
                    || ':' || coalesce((SELECT ts.stack::text || '@' || coalesce(ts.left_at::text, 'seated')
                                          || '@' || coalesce(ts.user_id::text, 'empty')
                                          FROM public.table_seats ts WHERE ts.id = ps.anchor_seat_id), 'no_anchor'),
                    '|' ORDER BY ps.id)
    INTO v_money_before
    FROM public.lightning_pool_session ps
   WHERE ps.id IN (SELECT (x ->> 'pool_session_id')::uuid FROM jsonb_array_elements(v_seats) x);

  v_hand := gen_random_uuid();

  -- =========================================================================
  -- THE ATOMIC BLOCK. Everything below either all happens or none of it does.
  -- An exception here rolls back to this block's implicit savepoint, and the
  -- instance, the reservations, the hand and the participants cease to have
  -- ever existed - which is a stronger form of specification 728-731 than
  -- releasing them would be, because there is nothing left to release, nothing
  -- to reap, and the players' pool state is restored by never having changed.
  -- The exception list is CLOSED: anything that is not one of these eight
  -- classes propagates and aborts the caller, because a barrier that swallows
  -- every error is a pool that silently stops dealing with no row saying why.
  -- =========================================================================
  BEGIN
    INSERT INTO public.lightning_instance
      (cluster_id, cluster_epoch, state, target_size, max_size, created_at, deadline_at)
    VALUES (g.id, v_epoch, 'forming', v_target, v_max, p_now, p_now + v_window)
    RETURNING id INTO v_instance;

    -- STEPS 2 AND 3: the player reservation and the seat reservation are one
    -- row, because they are one claim. lightning_reservation_one_active_per_-
    -- player is what refuses a second matcher holding the same person;
    -- lightning_reservation_one_seat_per_instance is what refuses two people
    -- holding the same seat. Both are indexes, so both are decided by the
    -- database at INSERT time rather than by a read anybody can lose a race to.
    INSERT INTO public.lightning_reservation
      (cluster_id, cluster_epoch, player_id, pool_slot_id, lightning_instance_id,
       seat_number, state, created_at, expires_at)
    SELECT g.id, v_epoch, (x ->> 'player_id')::uuid, (x ->> 'pool_slot_id')::uuid,
           v_instance, (x ->> 'seat')::smallint, 'pending', p_now, p_now + v_ttl
      FROM jsonb_array_elements(v_seats) x;

    -- STEP 7: the immutable hand id, and STEPS 8 AND 9: the instance and the
    -- epoch it is bound to. The hand is born UNLOCKED - the latch goes on
    -- after the participants are in, which is what makes step 10 a step.
    INSERT INTO public.lightning_hand
      (hand_id, cluster_id, cluster_epoch, lightning_instance_id, formed_at,
       rules_version, matcher_version, blind_algorithm_version, lightning_version, rake_version,
       request_id)
    VALUES (v_hand, g.id, v_epoch, v_instance, p_now,
            v_rules_version, btrim(p_matcher_version), v_blind_version, v_lightning_version, v_rake_version,
            p_request_id);

    -- STEPS 4, 5 AND 6: positions, blind roles and the stack snapshot.
    INSERT INTO public.lightning_hand_player
      (hand_id, player_id, pool_slot_id, seat, "position", blind_role, stack_before,
       fold_type, cluster_id, cluster_epoch)
    SELECT v_hand, (x ->> 'player_id')::uuid, (x ->> 'pool_slot_id')::uuid,
           (x ->> 'seat')::smallint, (x ->> 'position'), (x ->> 'blind_role'),
           (x ->> 'stack_before')::numeric, 'none', g.id, v_epoch
      FROM jsonb_array_elements(v_seats) x;

    -- STEP 10. The latch and its count move in one statement, and
    -- trg_lightning_hand_is_immutable refuses the statement unless the count
    -- matches the rows that are actually there.
    UPDATE public.lightning_hand h
       SET participants_locked_at = p_now, player_count = v_n::smallint
     WHERE h.hand_id = v_hand;

    UPDATE public.lightning_reservation r
       SET state = 'committed', resolved_at = p_now
     WHERE r.lightning_instance_id = v_instance AND r.state = 'pending';

    -- 20261008043021: THE MULTI-TABLE LIMIT HOLDS ACROSS CLUSTERS AT THE
    -- MOMENT IT MATTERS. P0 (fn_lightning_player_legality) counts a player's
    -- live committed reservations, but each Cluster's pass serialises only on
    -- its own Cluster, so k Clusters forming in the same instant could each
    -- admit the same player and a mobile limit of 2 could end with 4 live
    -- hands. The barrier therefore takes one transaction advisory lock per
    -- participant, in sorted player-id order, AFTER the committed
    -- reservations above are written, and recounts each participant's live
    -- committed reservations across every Cluster against that participant's
    -- platform limit (p_player_platforms as the matcher passes it; an
    -- unreported platform is the NARROWEST limit, mobile, exactly as P0 now
    -- defaults it). Two barriers racing for one player queue on the player's
    -- lock, and the one that waited counts the winner's committed rows in a
    -- fresh statement snapshot, so exactly one wins.
    --
    -- LOCK ORDER, AND WHY THIS CANNOT DEADLOCK AGAINST THE ANCHOR-SEAT
    -- LOCKING. These advisory locks are taken AFTER every row lock this
    -- function holds, always in sorted player-id order. Two formations in the
    -- SAME Cluster are serialised by the cash_games row taken FOR UPDATE
    -- before any seat, slot or session lock, so they never hold these locks
    -- concurrently. Two formations in DIFFERENT Clusters share no row lock at
    -- all - the Cluster row, the anchor seats, the slots, the pool sessions,
    -- the instance and the events they touch are rows of their own Cluster -
    -- so the only resource two of them can both want is this one advisory
    -- lock class, and a fixed sorted order within one lock class cannot
    -- cycle.
    FOR v_mtl_pid IN
      SELECT DISTINCT (x ->> 'player_id')::uuid FROM jsonb_array_elements(v_seats) x ORDER BY 1
    LOOP
      PERFORM pg_advisory_xact_lock(hashtextextended('lightning_player:' || v_mtl_pid::text, 0));
    END LOOP;
    v_mtl := public.fn_lightning_config(g.id) -> 'multi_table_limit';
    SELECT q.pid, q.live, q.platform, q.limit_n INTO v_mtl_row FROM (
      SELECT p.pid,
             (SELECT count(DISTINCT r.cluster_id)
                FROM public.lightning_reservation r
                JOIN public.lightning_instance i ON i.id = r.lightning_instance_id
               WHERE r.player_id = p.pid AND r.state = 'committed'
                 AND i.state IN ('forming', 'reserved', 'dealing', 'settling')) AS live,
             p.platform,
             coalesce((v_mtl ->> p.platform)::integer, 2) AS limit_n
        FROM (SELECT DISTINCT (x ->> 'player_id')::uuid AS pid,
                     CASE WHEN (p_player_platforms ->> (x ->> 'player_id')) IN ('desktop', 'tablet', 'mobile')
                          THEN p_player_platforms ->> (x ->> 'player_id') ELSE 'mobile' END AS platform
                FROM jsonb_array_elements(v_seats) x) p) q
     WHERE q.live > q.limit_n
     ORDER BY q.pid LIMIT 1;
    IF FOUND THEN
      -- A NORMAL RETRYABLE REFUSAL: 40001 is in this block's retry class, so
      -- the whole formation rolls back - the instance, the hand and every
      -- reservation it wrote cease to exist, which is how its reservations
      -- are released - and the matcher replans, where P0 now sees the winning
      -- Cluster's committed reservation and refuses the player as
      -- MULTI_TABLE_LIMIT.
      RAISE EXCEPTION 'LIGHTNING_MULTI_TABLE_LIMIT: player % would hold % live Lightning hands against a % limit of %',
        v_mtl_row.pid, v_mtl_row.live, v_mtl_row.platform, v_mtl_row.limit_n
        USING ERRCODE = '40001';
    END IF;

    UPDATE public.lightning_instance li
       SET hand_id = v_hand, state = 'reserved', deadline_at = p_now + v_window
     WHERE li.id = v_instance;

    -- P2 BOOKKEEPING, AND NOT ONE COLUMN OF IT IS MONEY. last_bb_at is what
    -- makes the next formation pick somebody else; without this stamp the same
    -- player is the big blind of every hand for ever. missed_bb_debt, bb_owed
    -- and sb_owed are obligations created when a blind is DUE and discharged
    -- when it is POSTED, and posting is barrier step 12, which is the engine's.
    UPDATE public.lightning_pool_slot sl
       SET last_bb_at     = CASE WHEN sl.player_id = v_bb OR sl.player_id = ANY (v_entry) THEN p_now ELSE sl.last_bb_at END,
           last_sb_at     = CASE WHEN sl.player_id = v_sb AND NOT (sl.player_id = ANY (v_entry)) THEN p_now ELSE sl.last_sb_at END,
           last_button_at = CASE WHEN sl.player_id = v_btn THEN p_now ELSE sl.last_button_at END,
           hands_since_bb = CASE WHEN sl.player_id = v_bb OR sl.player_id = ANY (v_entry) THEN 0 ELSE sl.hands_since_bb + 1 END,
           hands_since_sb = CASE WHEN sl.player_id = v_sb AND NOT (sl.player_id = ANY (v_entry)) THEN 0 ELSE sl.hands_since_sb + 1 END,
           hands_since_button = CASE WHEN sl.player_id = v_btn THEN 0 ELSE sl.hands_since_button + 1 END,
           updated_at     = p_now
     WHERE sl.id IN (SELECT hp.pool_slot_id FROM public.lightning_hand_player hp
                      WHERE hp.hand_id = v_hand);

    INSERT INTO public.lightning_blind_ledger
      (cluster_id, player_id, bb_count, sb_count, btn_count, utg_count, hj_count, co_count,
       first_seen_at, updated_at)
    SELECT g.id, hp.player_id,
           (coalesce(hp.blind_role, 'none') IN ('bb', 'entry_bb'))::integer,
           (coalesce(hp.blind_role, 'none') = 'sb')::integer,
           (coalesce(hp."position", '') = 'btn')::integer,
           (coalesce(hp."position", '') = 'utg')::integer,
           (coalesce(hp."position", '') = 'hj')::integer,
           (coalesce(hp."position", '') = 'co')::integer,
           p_now, p_now
      FROM public.lightning_hand_player hp WHERE hp.hand_id = v_hand
    ON CONFLICT (cluster_id, player_id) DO UPDATE SET
      bb_count   = public.lightning_blind_ledger.bb_count   + EXCLUDED.bb_count,
      sb_count   = public.lightning_blind_ledger.sb_count   + EXCLUDED.sb_count,
      btn_count  = public.lightning_blind_ledger.btn_count  + EXCLUDED.btn_count,
      utg_count  = public.lightning_blind_ledger.utg_count  + EXCLUDED.utg_count,
      hj_count   = public.lightning_blind_ledger.hj_count   + EXCLUDED.hj_count,
      co_count   = public.lightning_blind_ledger.co_count   + EXCLUDED.co_count,
      updated_at = EXCLUDED.updated_at;

    -- THE BARRIER'S OWN PRE-COMMIT RE-CHECKS. Each is a state the locks above
    -- make impossible, so each raises PLT02, LIGHTNING_FORMATION_INVARIANT
    -- (2026-09-26), which the handler below does NOT retry: it rolls the block
    -- back, freezes the Cluster and writes the evidence.
    IF (SELECT count(*) FROM public.lightning_hand_player hp WHERE hp.hand_id = v_hand) <> v_n THEN
      RAISE EXCEPTION 'LIGHTNING_FORMATION_SET_IS_WRONG: hand % was formed for % players and holds %',
        v_hand, v_n, (SELECT count(*) FROM public.lightning_hand_player hp WHERE hp.hand_id = v_hand)
        USING ERRCODE = 'PLT02';
    END IF;
    IF (SELECT count(*) FROM public.lightning_reservation r
         WHERE r.lightning_instance_id = v_instance AND r.state = 'committed') <> v_n THEN
      RAISE EXCEPTION 'LIGHTNING_FORMATION_SET_IS_WRONG: hand % has % committed reservations for % seats',
        v_hand, (SELECT count(*) FROM public.lightning_reservation r
                  WHERE r.lightning_instance_id = v_instance AND r.state = 'committed'), v_n
        USING ERRCODE = 'PLT02';
    END IF;
    IF (SELECT count(*) FROM public.lightning_hand_player hp
         WHERE hp.hand_id = v_hand AND hp.blind_role = 'bb') <> 1
       OR (SELECT count(*) FROM public.lightning_hand_player hp
            WHERE hp.hand_id = v_hand
              AND (hp.blind_role = 'sb' OR (hp.seat = 1 AND hp.blind_role = 'entry_bb'))) <> 1
       OR (SELECT count(*) FROM public.lightning_hand_player hp
            WHERE hp.hand_id = v_hand AND hp."position" = 'btn') <> 1 THEN
      RAISE EXCEPTION 'LIGHTNING_FORMATION_SET_IS_WRONG: hand % does not have exactly one big blind, one small blind and one button',
        v_hand USING ERRCODE = 'PLT02';
    END IF;
    IF EXISTS (SELECT 1 FROM public.lightning_hand_player hp
                WHERE hp.hand_id = v_hand
                  AND (hp.stack_before IS NULL OR hp.stack_before <= 0)) THEN
      RAISE EXCEPTION 'LIGHTNING_FORMATION_SET_IS_WRONG: hand % seated a player with no stack to post from',
        v_hand USING ERRCODE = 'PLT02';
    END IF;

    -- F12'S SHAPE, ONE PHASE ON (moved inside the block 2026-09-26). Every
    -- money column of every participant's pool session AND its anchor seat,
    -- which are held FOR SHARE, compared with the snapshot taken before the
    -- first write.
    SELECT string_agg(ps.id || ':' || coalesce(ps.starting_stack::text, 'null')
                      || ':' || coalesce(ps.net_result::text, 'null')
                      || ':' || coalesce(ps.ending_stack::text, 'null')
                      || ':' || coalesce(ps.exited_at::text, 'open')
                      || ':' || coalesce((SELECT ts.stack::text || '@' || coalesce(ts.left_at::text, 'seated')
                                            || '@' || coalesce(ts.user_id::text, 'empty')
                                            FROM public.table_seats ts WHERE ts.id = ps.anchor_seat_id), 'no_anchor'),
                      '|' ORDER BY ps.id)
      INTO v_money_after
      FROM public.lightning_pool_session ps
     WHERE ps.id IN (SELECT (x ->> 'pool_session_id')::uuid FROM jsonb_array_elements(v_seats) x);
    IF v_money_after IS DISTINCT FROM v_money_before THEN
      RAISE EXCEPTION 'LIGHTNING_FORMATION_MOVED_MONEY: the pool sessions or anchor seats of the % participants of hand % in Cluster % were rewritten while it was formed (% became %), and forming a hand is a seating transition, not an economic transaction',
        v_n, v_hand, g.id, v_money_before, v_money_after USING ERRCODE = 'PLT02';
    END IF;

  EXCEPTION
    WHEN unique_violation OR check_violation OR foreign_key_violation OR not_null_violation OR SQLSTATE 'PLT02'
      OR exclusion_violation
      -- THE RETRYABLE CLASSES (2026-09-26). A lock wait past lock_timeout, a
      -- deadlock victim and a serialization failure are exactly what
      -- specification 732-733 means by "retry where safe": this block is
      -- rolled back whole and the caller retries in a fresh transaction.
      OR lock_not_available OR deadlock_detected OR serialization_failure THEN
      GET STACKED DIAGNOSTICS v_sqlstate = RETURNED_SQLSTATE, v_msg = MESSAGE_TEXT,
                              v_constraint = CONSTRAINT_NAME;
      -- ONLY A RACE IS RETRIED (2026-09-26). A lock timeout, a deadlock victim,
      -- a serialization failure, and a unique violation on one of the indexes
      -- two matchers can genuinely race for, are what specification 732-733
      -- means by "retry where safe". Everything else that lands here - the
      -- barrier's own PLT02 re-checks, the immutability and discipline
      -- triggers, a CHECK, a foreign key, a unique index nobody races for - is
      -- a state the locks this function holds make impossible. Retrying it
      -- would form the same wrong hand again, so it is not retried: the block
      -- is already rolled back, the Cluster is frozen through its own
      -- cluster_mode (the row is held FOR UPDATE since the start, and every
      -- formation, opening and deal refuses a Cluster that is not lightning),
      -- and the evidence is written in the two events an operator will look
      -- for.
      IF NOT (v_sqlstate IN ('55P03', '40P01', '40001')
              OR (v_sqlstate = '23505' AND v_constraint IN (
                    'lightning_reservation_one_active_per_player',
                    'lightning_reservation_one_pending_per_slot',
                    'lightning_reservation_one_seat_per_instance',
                    'lightning_reservation_one_seat_per_player_instance',
                    'lightning_pool_slot_one_open',
                    'lightning_pool_slot_one_open_per_player',
                    'lightning_hand_one_per_request'))) THEN
        UPDATE public.cash_games cg
           SET cluster_mode = 'frozen', updated_at = now()
         WHERE cg.id = g.id AND cg.cluster_mode = 'lightning';
        -- THE PAGE. The estate's operator alert path: a critical
        -- financial_alerts row, which the incident trigger turns into an
        -- incident, deduplicated per Cluster. In its own sub-block, so that an
        -- alert that cannot be written costs the page and never the freeze;
        -- its failure is recorded in the freeze's own evidence instead.
        BEGIN
          v_alert_id := public.fn_raise_server_financial_alert(
            'critical', 'lightning_formation',
            format('LIGHTNING_CLUSTER_FROZEN: Cluster %s froze at epoch %s on %s: %s', g.id, v_epoch, v_sqlstate, v_msg),
            jsonb_build_object('cluster_id', g.id, 'cluster_epoch', v_epoch, 'hand_id', v_hand,
                               'sqlstate', v_sqlstate, 'constraint', v_constraint,
                               'recovery', 'fn_cash_cluster_unfreeze(cluster_id, operator, reason)'),
            'lightning_cluster_frozen:' || g.id, g.id::text);
        EXCEPTION WHEN OTHERS THEN
          GET STACKED DIAGNOSTICS v_alert_error = MESSAGE_TEXT;
        END;
        INSERT INTO public.cash_cluster_events (game_id, kind, payload, cluster_epoch, request_id)
        VALUES
          (g.id, 'stack_invariant_failed', jsonb_build_object(
             'cluster_id', g.id, 'cluster_epoch', v_epoch,
             'hand_id', v_hand, 'instance_id', v_instance,
             'sqlstate', v_sqlstate, 'message', v_msg, 'constraint', v_constraint,
             'players', (SELECT jsonb_agg(x -> 'player_id' ORDER BY (x ->> 'seat')::integer)
                           FROM jsonb_array_elements(v_seats) x),
             'seats', v_seats, 'money_before', v_money_before, 'money_after', v_money_after,
             'matcher_version', btrim(p_matcher_version), 'at', p_now), v_epoch, p_request_id),
          (g.id, 'cluster_frozen', jsonb_build_object(
             'cluster_id', g.id, 'cluster_epoch', v_epoch, 'from_mode', 'lightning', 'to_mode', 'frozen',
             'reason', 'stack_invariant_failed', 'sqlstate', v_sqlstate, 'message', v_msg,
             'hand_id', v_hand, 'instance_id', v_instance, 'alert_id', v_alert_id, 'alert_error', v_alert_error,
             'at', clock_timestamp()), v_epoch, p_request_id);
        RETURN jsonb_build_object('ok', false, 'formed', false, 'retry', false, 'frozen', true,
                                  'reason', 'formation_invariant_failed',
                                  'sqlstate', v_sqlstate, 'message', v_msg, 'constraint', v_constraint,
                                  'cluster_id', g.id, 'cluster_epoch', v_epoch,
                                  'alerted', v_alert_id IS NOT NULL);
      END IF;
      -- Everything above is now rolled back. This INSERT is in the OUTER
      -- block, after the rollback, and is the only thing that survives it:
      -- specification 733's matcher_retry, carrying what refused and why.
      INSERT INTO public.cash_cluster_events (game_id, kind, payload, cluster_epoch, request_id)
      VALUES (g.id, 'lightning_matcher_retry', jsonb_build_object(
        'reason', 'formation_refused', 'sqlstate', v_sqlstate, 'message', v_msg,
        'players', v_n, 'target_size', v_target, 'at', p_now), v_epoch, p_request_id);
      RETURN jsonb_build_object('ok', false, 'formed', false, 'retry', true,
                                'reason', 'formation_refused',
                                'sqlstate', v_sqlstate, 'message', v_msg);
  END;

  -- F12'S SHAPE, ONE PHASE ON, is measured INSIDE the atomic block since
  -- 2026-09-26, so that money moving during a formation is caught as the
  -- impossible state it is: rolled back, the Cluster frozen and the evidence
  -- written, rather than an uncaught error that leaves no row saying why.

  -- THE EVENTS OF A FORMED HAND (2026-09-26): the instance that was created,
  -- ONE reservation event carrying every player it holds, and the hand with
  -- every participant's seat, position and blind role. hand_created replaces
  -- the kind 20260925215731 wrote here, which nothing outside the Phase 9
  -- harness read.
  INSERT INTO public.cash_cluster_events (game_id, kind, payload, cluster_epoch, request_id)
  VALUES
    (g.id, 'instance_created', jsonb_build_object(
       'cluster_id', g.id, 'cluster_epoch', v_epoch, 'instance_id', v_instance, 'hand_id', v_hand,
       'target_size', v_target, 'max_size', v_max, 'via', 'fn_lightning_form_hand', 'at', p_now),
     v_epoch, p_request_id),
    (g.id, 'pool_player_reserved', jsonb_build_object(
       'cluster_id', g.id, 'cluster_epoch', v_epoch, 'instance_id', v_instance, 'hand_id', v_hand,
       'players', (SELECT jsonb_agg(x -> 'player_id' ORDER BY (x ->> 'seat')::integer)
                     FROM jsonb_array_elements(v_seats) x),
       'at', p_now), v_epoch, p_request_id),
    (g.id, 'hand_created', jsonb_build_object(
       'cluster_id', g.id, 'cluster_epoch', v_epoch, 'hand_id', v_hand, 'instance_id', v_instance,
       'players', v_n, 'target_size', v_target, 'max_size', v_max,
       'bb', v_bb, 'sb', v_sb, 'btn', v_btn,
       'participants', (SELECT jsonb_agg(jsonb_build_object(
                                 'player_id', x -> 'player_id', 'seat', x -> 'seat',
                                 'position', x -> 'position', 'blind_role', x -> 'blind_role',
                                 'stack_before', x -> 'stack_before')
                               ORDER BY (x ->> 'seat')::integer)
                          FROM jsonb_array_elements(v_seats) x),
       'matcher_version', btrim(p_matcher_version), 'at', p_now), v_epoch, p_request_id);

  RETURN jsonb_build_object('ok', true, 'formed', true, 'retry', false,
                            'hand_id', v_hand, 'instance_id', v_instance,
                            'cluster_id', g.id, 'cluster_epoch', v_epoch,
                            'players', v_n, 'bb', v_bb, 'sb', v_sb, 'btn', v_btn,
                            'seats', v_seats, 'entry_bb', to_jsonb(v_entry),
                            'state', 'reserved', 'request_id', p_request_id);

  EXCEPTION
    WHEN lock_not_available OR deadlock_detected OR serialization_failure THEN
      GET STACKED DIAGNOSTICS v_sqlstate = RETURNED_SQLSTATE, v_msg = MESSAGE_TEXT;
      -- Everything since the sub-block opened is rolled back: the reap, the
      -- formation, every lock taken after the Cluster row. The evidence is
      -- written here, after the rollback, and is the one thing that survives
      -- it. cluster_epoch 0 lets trg_cash_cluster_events_take_the_clusters_epoch
      -- fill in the Cluster's epoch when the lock that failed was the one
      -- taken before the epoch was read.
      INSERT INTO public.cash_cluster_events (game_id, kind, payload, cluster_epoch, request_id)
      VALUES (p_cluster_id, 'lightning_matcher_retry', jsonb_build_object(
        'reason', 'formation_contended', 'sqlstate', v_sqlstate, 'message', v_msg,
        'at', p_now), coalesce(v_epoch, 0), p_request_id);
      RETURN jsonb_build_object('ok', false, 'formed', false, 'retry', true,
                                'reason', 'formation_contended',
                                'sqlstate', v_sqlstate, 'message', v_msg);
  END;
END
$function$;

-- public.fn_cash_session_evaluate(uuid, jsonb)
CREATE OR REPLACE FUNCTION public.fn_cash_session_evaluate(p_table_id uuid, p_entries jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_t record; v_e jsonb; v_uid uuid; v_active boolean; v_stack numeric;
  v_s record; v_rem integer; v_running boolean; v_out jsonb := '[]'::jsonb; v_now timestamptz;
  v_hand text; v_in_pool boolean; v_req integer; v_played integer; v_ref numeric;
  v_dbl integer; v_done boolean; v_ack boolean; v_last text; v_left integer;
  v_started timestamptz;
  v_hr_on boolean; v_hr_hands integer;
  v_take numeric;
  v_source text; v_hand_uuid uuid; v_net numeric; v_bb numeric; v_basis numeric;
  v_bw_ref text; v_bw_at timestamptz; v_bw_req integer; v_bw_played integer;
  v_bw_net numeric; v_bw_bb numeric; v_bp_ref text; v_bp_since integer;
  v_hr_left integer; v_bw_left integer;
BEGIN
  IF NOT public.fn_caller_is_engine() THEN
    RAISE EXCEPTION 'fn_cash_session_evaluate is engine-only';
  END IF;
  SELECT t.id, t.tournament_id, t.max_buy_in INTO v_t FROM public.tables t WHERE t.id = p_table_id;
  IF NOT FOUND OR v_t.tournament_id IS NOT NULL THEN RETURN v_out; END IF;
  -- The hosting club's choice (20261107 club setting): on and 10 by default.
  SELECT c.hit_run_enabled, c.hit_run_hands INTO v_hr_on, v_hr_hands
    FROM public.tables t JOIN public.clubs c ON c.id = t.club_id WHERE t.id = p_table_id;
  v_hr_on := coalesce(v_hr_on, true);
  v_hr_hands := coalesce(v_hr_hands, 10);

  -- ONE PLAYER ORDER FOR EVERY CALLER (20261123024428). Each entry locks
  -- that player's open session row FOR UPDATE below. The rows are taken in
  -- player_id order whatever order the caller sent: the Lightning settlement
  -- trigger sends its players ORDER BY player_id, the engine sends seat order,
  -- and the two deadlocked on one table's session rows. A user_id that is not
  -- a uuid is still skipped below, last; one player's entries keep their order.
  FOR v_e IN SELECT e.value
               FROM jsonb_array_elements(COALESCE(p_entries, '[]'::jsonb)) WITH ORDINALITY AS e(value, ord)
              ORDER BY CASE WHEN pg_input_is_valid(e.value->>'user_id', 'uuid')
                            THEN (e.value->>'user_id')::uuid END NULLS LAST,
                       e.ord LOOP
    BEGIN
      v_uid := (v_e->>'user_id')::uuid;
    EXCEPTION WHEN others THEN CONTINUE;
    END;
    v_active := COALESCE((v_e->>'active')::boolean, false);
    v_stack := NULLIF(v_e->>'stack', '')::numeric;

    IF v_stack IS NULL THEN
      SELECT ts.stack INTO v_stack FROM public.table_seats ts
       WHERE ts.table_id = p_table_id AND ts.user_id = v_uid AND ts.left_at IS NULL LIMIT 1;
      IF v_stack IS NULL THEN CONTINUE; END IF;
    ELSIF NOT EXISTS (SELECT 1 FROM public.table_seats ts
                       WHERE ts.table_id = p_table_id AND ts.user_id = v_uid AND ts.left_at IS NULL) THEN
      CONTINUE;
    END IF;

    SELECT * INTO v_s FROM public.cash_player_session
     WHERE player_id = v_uid AND scope_type = 'table' AND scope_id = p_table_id AND closed_at IS NULL
     FOR UPDATE;
    IF NOT FOUND THEN
      -- Seated before the session table existed: baseline = what they hold now.
      PERFORM public.fn_cash_session_open(v_uid, p_table_id, v_stack);
      SELECT * INTO v_s FROM public.cash_player_session
       WHERE player_id = v_uid AND scope_type = 'table' AND scope_id = p_table_id AND closed_at IS NULL
       FOR UPDATE;
      IF NOT FOUND THEN CONTINUE; END IF;
    END IF;

    v_now := clock_timestamp();
    v_rem := public.fn_cash_stay_remaining_ms(v_s.stay_remaining_ms, v_s.stay_running, v_s.stay_last_tick_at);
    v_running := v_active AND v_stack > v_s.baseline AND v_rem > 0;

    -- HIT AND RUN: one dealt hand advances the countdown once.
    v_req := v_s.hr_hands_required; v_played := v_s.hr_hands_played;
    v_ref := v_s.hr_reference_stack; v_dbl := v_s.hr_doubles; v_done := v_s.hr_completed;
    v_last := v_s.hr_last_hand_ref; v_started := v_s.hr_started_at;
    v_bw_ref := v_s.hr_big_win_hand_ref; v_bw_at := v_s.hr_big_win_at;
    v_bw_req := v_s.hr_big_win_required; v_bw_played := v_s.hr_big_win_played;
    v_bw_net := v_s.hr_big_win_net; v_bw_bb := v_s.hr_big_win_bb;
    v_bp_ref := v_s.big_pot_hand_ref; v_bp_since := v_s.hands_since_big_pot;
    v_basis := coalesce(v_s.start_basis,
                        CASE WHEN coalesce(v_t.max_buy_in, 0) > 0
                             THEN least(v_s.baseline, v_t.max_buy_in) ELSE v_s.baseline END);
    v_ack := v_s.hr_engine_ack OR COALESCE((v_e->>'hit_run')::boolean, false);
    v_hand := NULLIF(v_e->>'hand_id', '');
    IF v_hand IS NOT NULL AND v_hand IS DISTINCT FROM v_s.hr_last_hand_ref THEN
      v_in_pool := EXISTS (SELECT 1 FROM public.lightning_pool_session ps
                            WHERE ps.cash_player_session_id = v_s.id AND ps.exited_at IS NULL);
      v_source := COALESCE(v_e->>'hand_source', 'table');
      IF (v_source = 'lightning') = v_in_pool THEN
        v_last := v_hand;
        IF NOT v_hr_on THEN
          v_req := 0; v_played := 0; v_ref := NULL; v_dbl := 0; v_started := NULL;
        ELSIF NOT v_done THEN
          IF v_req = 0 THEN
            IF v_stack > v_s.baseline THEN
              v_req := v_hr_hands; v_played := 0; v_ref := v_stack; v_dbl := 0; v_started := v_now;
            END IF;
          ELSIF v_stack <= v_s.baseline THEN
            -- PROFIT GONE: the countdown is PAUSED, never cleared (owner
            -- 2026-11-13). The whole Charles Rule state is kept: the hands
            -- played, the hands added by doubles, the doubles and the
            -- doubling reference stack. Only the start stamp is cleared, and
            -- that NULL is what marks the pause. Nothing is owed while out
            -- of profit (fn_cash_hit_run_hands_remaining).
            v_started := NULL;
          ELSIF v_started IS NULL THEN
            -- BACK IN PROFIT: the countdown picks up where it left off. The
            -- hand that got them back is not one of the hands (the same as
            -- the hand that first starts a countdown) and judges no double;
            -- only the start stamp is taken from this return to profit.
            v_started := v_now;
          ELSE
            v_played := v_played + 1;
            -- THE CHARLES RULE, judged before the house's take: the rake and
            -- drops left the pot after this player won it (20261110155259).
            v_take := 0;
            IF v_hand ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
              v_take := public.fn_cash_hit_run_house_take(v_hand::uuid, v_uid);
            END IF;
            IF v_ref IS NOT NULL AND v_ref > 0 AND v_stack + coalesce(v_take, 0) >= 2 * v_ref THEN
              v_req := v_req + v_hr_hands; v_ref := v_stack; v_dbl := v_dbl + 1;
            END IF;
            IF v_played >= v_req THEN v_done := true; END IF;
          END IF;
        END IF;

        -- THE AUTHORITATIVE NET OF THIS HAND (20261111174148).
        v_hand_uuid := NULL; v_net := NULL; v_bb := NULL;
        IF v_hand ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
          v_hand_uuid := v_hand::uuid;
          v_net := public.fn_cash_hand_net(v_hand_uuid, v_uid, v_source);
          SELECT hh.big_blind INTO v_bb FROM public.hand_history hh WHERE hh.id = v_hand_uuid;
        END IF;
        v_bb := coalesce(nullif(v_bb, 0), v_s.bb);

        -- THE CHARLES RULE AFTER A LARGE WIN: one eligible hand counts once
        -- toward an open obligation (never the hand that started it) ...
        IF v_bw_req > v_bw_played AND v_hand IS DISTINCT FROM v_bw_ref THEN
          v_bw_played := v_bw_played + 1;
        END IF;
        -- ... and a hand netting +250 BB or more (re)starts ten subsequent hands.
        IF v_hr_on AND v_net IS NOT NULL AND coalesce(v_bb, 0) > 0
           AND v_net >= 250 * v_bb AND v_hand IS DISTINCT FROM v_bw_ref THEN
          v_bw_ref := v_hand; v_bw_at := v_now; v_bw_req := 10; v_bw_played := 0;
          v_bw_net := v_net; v_bw_bb := v_bb;
        END IF;

        -- BANK THE WIN (Horse orbit): a big pot is half the start basis or more.
        IF v_net IS NOT NULL AND coalesce(v_basis, 0) > 0 AND v_net >= 0.5 * v_basis THEN
          v_bp_ref := v_hand; v_bp_since := 0;
        ELSIF v_bp_since IS NOT NULL THEN
          v_bp_since := v_bp_since + 1;
        END IF;
      END IF;
    END IF;

    UPDATE public.cash_player_session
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
      'blind_off', v_s.hr_blind_off);
  END LOOP;
  RETURN v_out;
END;
$function$;

-- public.fn_lightning_alert_sweep(timestamptz)
CREATE OR REPLACE FUNCTION public.fn_lightning_alert_sweep(p_now timestamp with time zone DEFAULT now())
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
                                      'integrity_spike', 'latency_regression'];
  c_modes    constant text[] := ARRAY['pending_on', 'lightning', 'pending_off', 'frozen', 'paused', 'draining'];
  v_now      timestamptz := LEAST(coalesce(p_now, now()), clock_timestamp());
  c          record;
  a          record;
  v_conv     record;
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
    SELECT cg.id, cg.name, cg.club_id, cg.cluster_mode, cg.cluster_epoch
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
  END LOOP;

  -- C. THE STATE PAGES ARE RE-MEASURED: a frozen Cluster that is no longer
  --    frozen, a conversion that is no longer pending, a leg that is no
  --    longer regressing. Event pages stay for a person to close.
  FOR a IN
    SELECT fa.id, fa.context, fa.created_at
      FROM public.financial_alerts fa
     WHERE NOT fa.resolved AND fa.source = 'lightning_alerts'
       AND fa.context ->> 'check' IN ('frozen', 'stuck_conversion', 'latency_regression')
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

-- public.fn_cash_game_lobby(uuid)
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
BEGIN
  SELECT * INTO g FROM public.cash_games WHERE id = p_game_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'GAME_NOT_FOUND: %', p_game_id; END IF;

  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'id', t.id, 'name', t.name, 'role', t.role, 'main_index', t.main_index,
           'lifecycle', t.lifecycle, 'status', t.status, 'max_players', coalesce(t.max_players, 9),
           'seated', (SELECT count(*) FROM public.table_seats ts WHERE ts.table_id = t.id AND ts.left_at IS NULL),
           'open_seats', public.fn_cash_game_open_seats(t.id),
           'seat_change_queue', (SELECT count(*) FROM public.cash_seat_change_requests q
                                  WHERE q.game_id = g.id AND q.status = 'requested' AND q.to_table_id = t.id),
           'seats', (SELECT coalesce(jsonb_agg(jsonb_build_object(
                        'seat_number', ts.seat_number, 'user_id', ts.user_id,
                        'alias', public.fn_player_display_name(ts.user_id),
                        'stack', ts.stack, 'is_sitting_out', ts.is_sitting_out,
                        'joined_game_at', (SELECT r.joined_at FROM public.cash_game_roster r
                                            WHERE r.game_id = g.id AND r.user_id = ts.user_id AND r.left_at IS NULL))
                        ORDER BY ts.seat_number), '[]'::jsonb)
                       FROM public.table_seats ts WHERE ts.table_id = t.id AND ts.left_at IS NULL)
         ) ORDER BY (t.role = 'feeder'), t.main_index NULLS LAST, t.created_at), '[]'::jsonb)
    INTO v_tables
    FROM public.tables t
   WHERE t.cluster_id = g.id AND coalesce(t.is_deleted, false) = false
     -- ONE DEFINITION (20260906163151): the same predicate as
     -- fn_cash_cluster_census and get_club_home. Without the status test this
     -- listed a table the controller does not consider part of the game.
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
    SELECT l.pos INTO v_position FROM public.fn_cash_game_must_move_list(g.id) l WHERE l.user_id = v_uid;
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
      'on_main_one', (me.table_id = public.fn_cash_cluster_front_table(g.id)),
      'joined_game_at', v_roster.joined_at,
      'must_move_position', v_position,
      'seat_change', jsonb_build_object(
         -- The button: seated somewhere other than Main 1, not used, nothing
         -- pending, and the table is not already closing under them.
         'available', (me.table_id IS NOT NULL AND me.table_id IS DISTINCT FROM public.fn_cash_cluster_front_table(g.id)
                       AND v_roster.seat_change_used_at IS NULL AND v_req.id IS NULL AND v_move.id IS NULL
                       AND me.lifecycle NOT IN ('breaking', 'closed')),
         'used_at', v_roster.seat_change_used_at,
         'request', CASE WHEN v_req.id IS NULL THEN NULL ELSE jsonb_build_object(
            'id', v_req.id, 'to_table_id', v_req.to_table_id, 'created_at', v_req.created_at,
            'position', (SELECT count(*) + 1 FROM public.cash_seat_change_requests q
                          WHERE q.game_id = g.id AND q.status = 'requested' AND q.created_at < v_req.created_at
                            AND (v_req.to_table_id IS NULL OR q.to_table_id IS NULL OR q.to_table_id = v_req.to_table_id))) END),
      -- Not seated: their place on the game's waitlist, if any (Gate 4).
      'waitlist', CASE WHEN me.table_id IS NULL THEN public.fn_cash_game_waitlist_position(g.id) ELSE NULL END,
      'pending_move', CASE WHEN v_move.id IS NULL THEN NULL ELSE jsonb_build_object(
         'id', v_move.id, 'to_table_id', v_move.to_table_id, 'to_table_name', v_move.to_table_name,
         'to_role', v_move.to_role, 'to_main_index', v_move.to_main_index, 'reason', v_move.reason,
         'announced', v_move.announced_at IS NOT NULL, 'swap', v_move.swap_move_id IS NOT NULL,
         'held', v_move.ready_at IS NOT NULL) END);
  END IF;

  RETURN jsonb_build_object(
    'game', jsonb_build_object('id', g.id, 'name', g.name, 'template_name', g.template_name,
                               'variant', g.variant, 'sb', g.sb, 'bb', g.bb, 'handedness', g.handedness,
                               'state', g.state, 'must_move', g.must_move, 'enabled', g.enabled,
                               'last_tick_at', g.last_tick_at,
                               'never_moves_players', public.fn_cash_game_never_moves_players(g.template_name, g.ruleset_snapshot)),
    -- ONE DEFINITION OF THE MODE (Lightning Phase 1 remediation).
    -- The lobby represents one Cluster, so it answers for the
    -- Cluster's mode too - through the single reader, never through
    -- its own copy of the rule.
    'lightning', public.fn_cash_cluster_lightning_state(g.id),
    'front_table_id', public.fn_cash_cluster_front_table(g.id),
    'tables', v_tables,
    'must_move_list', v_list,
    'waitlist', jsonb_build_object(
      'waiting', (public.fn_cash_game_waitlist_position(g.id)->>'waiting')::integer,
      -- Names behind the count (2026-11-07): join order, live rows only.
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

-- public.fn_lightning_instance_begin_dealing(uuid,interval,timestamp with time zone)
CREATE OR REPLACE FUNCTION public.fn_lightning_instance_begin_dealing(p_instance_id uuid, p_deal_window interval DEFAULT '00:10:00'::interval, p_now timestamp with time zone DEFAULT clock_timestamp())
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  i          record;
  g          record;
  v_cluster  uuid;
  v_why      text;
  v_gone     text;
  -- THE DEADLINE IS JUDGED BY THE DATABASE'S CLOCK (2026-09-26), never by the
  -- caller's: an old p_now would make an expired formation look alive.
  v_now      timestamptz := clock_timestamp();
  h          record;
  v_players  integer;
  v_committed integer;
  v_window   interval := GREATEST(coalesce(p_deal_window, interval '10 minutes'), interval '30 seconds');
BEGIN
  -- BARRIER STEP 13, AND ONLY ITS PRECONDITION. What is on the far side of
  -- this door is steps 11 and 12 - the shuffle, using the engine's
  -- authoritative RNG, and the deal - and neither of those is or should be in
  -- this database.
  IF public.fn_platform_frozen() THEN
    RETURN jsonb_build_object('ok', false, 'dealing', false, 'reason', 'platform_frozen');
  END IF;

  -- THE CLUSTER ROW FIRST, FOR SHARE (2026-09-26), in the order formation
  -- takes it, so that nothing can convert, freeze or disable the Cluster
  -- between the checks below and the release into gameplay.
  SELECT li.cluster_id INTO v_cluster FROM public.lightning_instance li WHERE li.id = p_instance_id;
  SELECT cg.id, cg.cluster_mode, cg.lightning_enabled, cg.cluster_epoch
    INTO g FROM public.cash_games cg WHERE cg.id = v_cluster FOR SHARE;

  SELECT li.id, li.state, li.hand_id, li.cluster_id, li.cluster_epoch, li.deadline_at, li.created_at
    INTO i FROM public.lightning_instance li WHERE li.id = p_instance_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'dealing', false, 'reason', 'not_found');
  END IF;
  IF i.state IS DISTINCT FROM 'reserved' THEN
    RETURN jsonb_build_object('ok', false, 'dealing', false, 'reason', 'wrong_state', 'state', i.state);
  END IF;
  IF i.deadline_at <= v_now THEN
    RETURN jsonb_build_object('ok', false, 'dealing', false, 'reason', 'past_deadline',
                              'deadline_at', i.deadline_at);
  END IF;

  SELECT lh.hand_id, lh.participants_locked_at, lh.player_count
    INTO h FROM public.lightning_hand lh WHERE lh.hand_id = i.hand_id;
  IF NOT FOUND OR h.participants_locked_at IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'dealing', false, 'reason', 'participant_set_is_not_locked');
  END IF;

  SELECT count(*)::integer INTO v_players
    FROM public.lightning_hand_player hp WHERE hp.hand_id = h.hand_id;
  SELECT count(*)::integer INTO v_committed
    FROM public.lightning_reservation r
   WHERE r.lightning_instance_id = i.id AND r.state = 'committed';


  IF h.player_count NOT BETWEEN 4 AND 6 OR v_players NOT BETWEEN 4 AND 6
     OR v_committed NOT BETWEEN 4 AND 6 THEN
    RETURN jsonb_build_object('ok',false,'dealing',false,'reason','FIVE_READY_PLAYERS_REQUIRED',
      'players',v_players,'committed_reservations',v_committed);
  END IF;
  IF v_players IS DISTINCT FROM h.player_count
     OR v_committed IS DISTINCT FROM h.player_count THEN
    RETURN jsonb_build_object('ok', false, 'dealing', false, 'reason', 'participant_set_does_not_agree',
                              'player_count', h.player_count, 'players', v_players,
                              'committed_reservations', v_committed);
  END IF;

  -- EVERY COMMITTED RESERVATION SITS IN THE SEAT THE HAND GAVE IT. Counting
  -- agreement is satisfied by two sets of the same size holding different
  -- people, which is the substitution the whole barrier exists to prevent.
  IF EXISTS (
    SELECT 1 FROM public.lightning_reservation r
     WHERE r.lightning_instance_id = i.id AND r.state = 'committed'
       AND NOT EXISTS (SELECT 1 FROM public.lightning_hand_player hp
                        WHERE hp.hand_id = h.hand_id AND hp.player_id = r.player_id
                          AND hp.seat = r.seat_number)) THEN
    RETURN jsonb_build_object('ok', false, 'dealing', false, 'reason', 'reservations_do_not_match_the_seats');
  END IF;

  -- THE WORLD OUTSIDE THE INSTANCE (2026-09-26). Everything above asks the
  -- instance about itself. A hand is released into gameplay only while its
  -- Cluster is still a Lightning pool at the epoch it was formed in, and while
  -- every participant is still in that pool: an open pool session, an open
  -- slot, an anchor seat that is live eligible, and an open cash session. If
  -- not, the formation is void and is abandoned HERE, so its players are
  -- handed back now rather than when the reaper finds it.
  v_why := CASE
    WHEN g.id IS NULL THEN 'cluster_not_found'
    WHEN g.cluster_mode IS DISTINCT FROM 'lightning' THEN 'cluster_is_not_lightning'
    WHEN coalesce(g.lightning_enabled, false) = false THEN 'lightning_disabled'
    WHEN g.cluster_epoch IS DISTINCT FROM i.cluster_epoch
      OR NOT EXISTS (SELECT 1 FROM public.cash_cluster_epoch e
                      WHERE e.cluster_id = i.cluster_id AND e.epoch = i.cluster_epoch
                        AND e.ended_at IS NULL) THEN 'epoch_is_not_current'
    ELSE NULL END;
  IF v_why IS NULL THEN
    SELECT string_agg(hp.player_id::text, ',' ORDER BY hp.seat) INTO v_gone
      FROM public.lightning_hand_player hp
      JOIN public.lightning_pool_slot sl ON sl.id = hp.pool_slot_id
      JOIN public.lightning_pool_session ps ON ps.id = sl.pool_session_id
     WHERE hp.hand_id = h.hand_id
       AND (sl.closed_at IS NOT NULL
            OR ps.exited_at IS NOT NULL
            OR NOT public.fn_lightning_anchor_is_live_eligible(ps.anchor_seat_id, i.cluster_id, ps.player_id)
            OR NOT EXISTS (SELECT 1 FROM public.cash_player_session cps
                            WHERE cps.id = ps.cash_player_session_id AND cps.closed_at IS NULL));
    IF v_gone IS NOT NULL THEN
      v_why := 'participant_left_the_pool';
    END IF;
  END IF;
  IF v_why IS NOT NULL THEN
    PERFORM public.fn_lightning_instance_abandon(
      i.id, 'begin_dealing refused: ' || v_why || coalesce(' [' || v_gone || ']', ''), v_now);
    RETURN jsonb_build_object('ok', false, 'dealing', false, 'abandoned', true, 'reason', v_why,
                              'instance_id', i.id, 'hand_id', h.hand_id, 'players', v_gone,
                              'cluster_mode', g.cluster_mode);
  END IF;

  UPDATE public.lightning_instance li
     SET state = 'dealing', started_at = GREATEST(v_now, i.created_at),
         deadline_at = GREATEST(v_now, i.created_at) + v_window
   WHERE li.id = i.id;

  INSERT INTO public.cash_cluster_events (game_id, kind, payload, cluster_epoch)
  VALUES (i.cluster_id, 'instance_started', jsonb_build_object(
    'cluster_id', i.cluster_id, 'cluster_epoch', i.cluster_epoch, 'instance_id', i.id,
    'hand_id', h.hand_id, 'players', v_players,
    'deadline_at', GREATEST(v_now, i.created_at) + v_window, 'at', v_now), i.cluster_epoch);

  RETURN jsonb_build_object('ok', true, 'dealing', true, 'instance_id', i.id,
                            'hand_id', h.hand_id, 'players', v_players,
                            'cluster_id', i.cluster_id, 'cluster_epoch', i.cluster_epoch,
                            'deadline_at', GREATEST(v_now, i.created_at) + v_window);
END
$function$;

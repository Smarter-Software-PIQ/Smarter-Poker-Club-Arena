-- 20261226165919_an_empty_lightning_game_costs_the_cash_pass_nothing.sql
--
-- The cash controller's pass (fn_cash_clusters_tick_all_uncapped, every five seconds) held the database 0.70 s a run and
-- read 62,000 pages: 198,599 runs and 38.6 hours of database time from December 13 to December 26, the largest of any call.
-- Measured on production at 10:50 AM Central on December 26:
--
-- 1. fn_cash_cluster_lightning_drive ran for each of 14 Lightning-capable games, about 20 ms each. Twelve were empty
--    must-move games with nothing to decide. Those are now answered from their seats, 3 ms each.
-- 2. fn_cash_clusters_to_tick took 45 ms to find 26 games, reading the closed tables of 240 disabled ones. 6 ms now.
--
-- Same arguments, answers, owner, search path, volatility and privileges. No table, row or index changes: public.tables
-- already carries 35 indexes, two of which answer the second question. The one row the two forms would read differently
-- is a closed table with no status at all; status defaults to 'waiting' and is null in none of the 20,472 cluster tables.
-- Proof: scripts/ci/test-an-empty-lightning-game-costs-the-pass-nothing.py runs both bodies over the same games.
-- @replaces-md5: public.fn_cash_cluster_lightning_drive(uuid)=e60ad3a84ef87acffe086b718e4f75f1
-- @replaces-md5: public.fn_cash_clusters_to_tick()=e37acf63134a3d3d8a35107ca054a3aa
-- @live-proof: (SELECT position('AN EMPTY GAME IS ANSWERED FROM ITS SEATS' in pg_get_functiondef('public.fn_cash_cluster_lightning_drive(uuid)'::regprocedure)) > 0 AND position('Asked as two questions (2026-12-26)' in pg_get_functiondef('public.fn_cash_clusters_to_tick()'::regprocedure)) > 0)
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

-- A horse-only game never holds Lightning up (#12640). The drive reads that answer and does not derive it, so this file
-- installs only over a state reader that still asks for it.
DO $asks_for_people$
BEGIN
  IF position('fn_cash_cluster_human_demand' IN
       (SELECT prosrc FROM pg_proc WHERE oid = 'public.fn_cash_cluster_lightning_state(uuid)'::regprocedure)) = 0 THEN
    RAISE EXCEPTION 'LIGHTNING_STATE_NO_LONGER_ASKS_FOR_PEOPLE';
  END IF;
END
$asks_for_people$;

CREATE OR REPLACE FUNCTION public.fn_cash_cluster_lightning_drive(p_game_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  g        record;
  v_state  jsonb;
  v_conv   record;
  v_n      integer;
  v_live   integer;
  v_off    integer;
  v_on_ok  boolean;
  v_off_ok boolean;
  v_live_ok boolean;
  v_action text;
  v_res    jsonb;
  v_mode   text;
  v_sqlstate text;
  v_message  text;
  v_drain    jsonb;
  -- 20261026110858: THE MODE-SWITCH DWELL.
  v_always   boolean;
  v_cfg      jsonb;
  v_on_dwell integer;
  v_min_mode integer;
  v_last     record;
  v_floor_until timestamptz;
  v_keep_on  boolean := false;
  v_dwell_info jsonb;
BEGIN
  SELECT cg.id, cg.cluster_mode, cg.cluster_epoch, cg.lightning_enabled, cg.enabled, cg.must_move,
         cg.ruleset_snapshot, cg.lightning_on_condition_since
    INTO g FROM public.cash_games cg WHERE cg.id = p_game_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_found');
  END IF;

  -- AN EMPTY GAME IS ANSWERED FROM ITS SEATS (2026-12-26). A must-move game with
  -- nobody eligible cannot turn Lightning on: that takes at least the "on"
  -- threshold of eligible players. So there is nothing to decide, and the whole
  -- reading below (17 ms, most of it "is a person here") is not asked. Not for a
  -- game that is always on, is draining or has an "on" condition to clear.
  IF g.cluster_mode = 'must_move' AND g.lightning_on_condition_since IS NULL
     AND (g.ruleset_snapshot #> '{lightning,always_on}') IS DISTINCT FROM 'true'::jsonb
     AND NOT EXISTS (SELECT 1 FROM public.lightning_cluster_drain d
                      WHERE d.cluster_id = g.id AND d.completed_at IS NULL)
     AND public.fn_cash_cluster_live_eligible(g.id) = 0 THEN
    v_state := public.fn_cash_cluster_lightning_thresholds(g.id);
    IF (v_state ->> 'on')::integer > 0 THEN
      RETURN jsonb_build_object('ok', true, 'cluster_id', g.id, 'action', 'hold',
        'mode_before', g.cluster_mode, 'cluster_mode', g.cluster_mode,
        'live_eligible', 0, 'thresholds', v_state,
        'lightning_enabled', g.lightning_enabled);
    END IF;
  END IF;

  -- ONE CLUSTER'S FAILURE IS ITS OWN. Everything below runs in this block's
  -- sub-transaction: a lock wait past the pass's lock_timeout, or any error,
  -- rolls back only this Cluster's step and is answered as a row and an
  -- event, and the tick pass goes on to the next Cluster.
  BEGIN

  -- ONE READER. The verdict is fn_cash_cluster_live_eligible against the
  -- configured thresholds; the hysteresis is the gap between ON and OFF, and
  -- nothing here re-derives either number.
  v_state  := public.fn_cash_cluster_lightning_state(g.id);
  v_on_ok := EXISTS(SELECT 1 FROM public.cash_games policy
 WHERE policy.id=g.id AND policy.enabled AND policy.closed_at IS NULL
 AND policy.must_move AND policy.lightning_enabled AND policy.handedness=6
 AND policy.template_name IN ('action','madness')
 AND policy.ruleset_snapshot#>'{lightning,always_on}'='true'::jsonb
 AND NOT EXISTS(SELECT 1 FROM public.lightning_cluster_drain d
   WHERE d.cluster_id=policy.id AND d.completed_at IS NULL)) OR coalesce((v_state -> 'verdict' ->> 'would_turn_on')::boolean, false);
  v_off_ok := NOT EXISTS(SELECT 1 FROM public.cash_games policy
 WHERE policy.id=g.id AND policy.enabled AND policy.closed_at IS NULL
 AND policy.must_move AND policy.lightning_enabled AND policy.handedness=6
 AND policy.template_name IN ('action','madness')
 AND policy.ruleset_snapshot#>'{lightning,always_on}'='true'::jsonb
 AND NOT EXISTS(SELECT 1 FROM public.lightning_cluster_drain d
   WHERE d.cluster_id=policy.id AND d.completed_at IS NULL)) AND coalesce((v_state -> 'verdict' ->> 'would_turn_off')::boolean, false);
  v_live   := coalesce((v_state -> 'verdict' ->> 'live_eligible')::integer, 0);
  v_off    := coalesce((v_state -> 'thresholds' ->> 'off')::integer, 0);
  v_live_ok := coalesce(g.lightning_enabled, false) AND g.enabled IS NOT DISTINCT FROM true;

  -- 20261026110858: A GAME STAYS IN ITS MODE LONG ENOUGH TO PLAY IT. Before
  -- always_on, pilot 681eb9e8 switched 19 times in 5 days, back into
  -- Lightning 48 s after leaving it. Two waits now gate the POPULATION
  -- trigger only; the always_on policy, a disabled game and Lightning switched
  -- off are never held by either:
  --   pending_on_dwell_ms (default 60000): the ON condition must stand
  --     continuously, recorded on lightning_on_condition_since and cleared by
  --     any pass that does not see it;
  --   min_mode_dwell_ms (default 900000): no automatic switch until this long
  --     after the last automatic mode change (the latest committed
  --     conversion), unless that change was an operator drain or an operator
  --     enable_lightning / resume / unfreeze / drain has answered ok since.
  -- The OFF side's own wait stays in fn_cash_cluster_begin_pending_off
  -- (pending_off_dwell_ms, default 120000 from this file).
  v_always := EXISTS(SELECT 1 FROM public.cash_games policy
 WHERE policy.id=g.id AND policy.enabled AND policy.closed_at IS NULL
 AND policy.must_move AND policy.lightning_enabled AND policy.handedness=6
 AND policy.template_name IN ('action','madness')
 AND policy.ruleset_snapshot#>'{lightning,always_on}'='true'::jsonb
 AND NOT EXISTS(SELECT 1 FROM public.lightning_cluster_drain d
   WHERE d.cluster_id=policy.id AND d.completed_at IS NULL));
  v_cfg := CASE WHEN jsonb_typeof(g.ruleset_snapshot -> 'lightning') = 'object'
                THEN g.ruleset_snapshot -> 'lightning' ELSE '{}'::jsonb END;
  v_on_dwell := (public.fn_lightning_config_number(v_cfg, 'pending_on_dwell_ms', 60000, 0, 3600000, true) ->> 'value')::integer;
  v_min_mode := (public.fn_lightning_config_number(v_cfg, 'min_mode_dwell_ms', 900000, 0, 86400000, true) ->> 'value')::integer;
  IF v_min_mode > 0
     AND ((g.cluster_mode = 'must_move' AND v_on_ok AND NOT v_always)
          OR (g.cluster_mode = 'lightning' AND v_off_ok AND v_live_ok)) THEN
    SELECT cc.id, cc.from_mode, cc.closed_at INTO v_last
      FROM public.cash_cluster_conversion cc
     WHERE cc.cluster_id = g.id AND cc.status = 'committed'
     ORDER BY cc.opened_at DESC
     LIMIT 1;
    IF v_last.id IS NOT NULL AND v_last.closed_at IS NOT NULL
       AND v_last.from_mode IS DISTINCT FROM 'draining'
       AND NOT EXISTS (SELECT 1 FROM public.lightning_cluster_drain d
                        WHERE d.conversion_id = v_last.id)
       AND NOT EXISTS (SELECT 1 FROM public.lightning_operator_request r
                        WHERE r.cluster_id = g.id AND r.created_at > v_last.closed_at
                          AND r.action IN ('enable_lightning', 'resume', 'unfreeze', 'drain')
                          AND (r.answer ->> 'ok') = 'true') THEN
      v_floor_until := v_last.closed_at + make_interval(secs => v_min_mode / 1000.0);
      IF clock_timestamp() >= v_floor_until THEN
        v_floor_until := NULL;
      END IF;
    END IF;
  END IF;

  SELECT * INTO v_conv FROM public.cash_cluster_conversion cc
   WHERE cc.cluster_id = g.id AND cc.status = 'pending';
  SELECT count(*)::integer INTO v_n FROM public.cash_cluster_conversion cc WHERE cc.cluster_id = g.id;

  IF g.cluster_mode = 'must_move' THEN
    IF v_on_ok AND coalesce(g.must_move, false) AND NOT v_always AND v_floor_until IS NOT NULL THEN
      -- 20261026110858: too soon after the last automatic switch.
      v_action := 'min_mode_dwell';
      v_dwell_info := jsonb_build_object('reason', 'min_mode_dwell', 'min_mode_dwell_ms', v_min_mode,
        'last_change_at', v_last.closed_at, 'until', v_floor_until);
    ELSIF v_on_ok AND coalesce(g.must_move, false) AND NOT v_always AND v_on_dwell > 0
          AND (g.lightning_on_condition_since IS NULL
               OR clock_timestamp() < g.lightning_on_condition_since + make_interval(secs => v_on_dwell / 1000.0)) THEN
      -- 20261026110858: the ON condition has not yet stood for pending_on_dwell_ms.
      v_action := 'on_condition_dwell';
      v_keep_on := true;
      IF g.lightning_on_condition_since IS NULL THEN
        UPDATE public.cash_games cg SET lightning_on_condition_since = clock_timestamp()
         WHERE cg.id = g.id AND cg.lightning_on_condition_since IS NULL;
      END IF;
      v_dwell_info := jsonb_build_object('reason', 'on_condition_dwell', 'pending_on_dwell_ms', v_on_dwell,
        'first_seen_at', coalesce(g.lightning_on_condition_since, clock_timestamp()));
    ELSIF v_on_ok AND coalesce(g.must_move, false) THEN
      v_action := 'begin_pending_on';
      -- THE REQUEST ID IS THE CLUSTER, ITS EPOCH, THE DIRECTION AND HOW MANY
      -- CONVERSIONS IT HAS HAD, so two passes racing here ask for the same
      -- conversion and the second is told already_known. An abort adds a row,
      -- so the next attempt gets a new id.
      v_res := public.fn_cash_cluster_begin_pending_on(g.id,
        md5(format('lightning-drive:%s:%s:lightning:%s', g.id, g.cluster_epoch, v_n))::uuid);
      -- 20261026110858: a refused begin (the game is still must_move) keeps
      -- the standing sighting, so the next pass asks again at once, as before.
      v_keep_on := NOT v_always AND v_on_dwell > 0
        AND EXISTS (SELECT 1 FROM public.cash_games cg WHERE cg.id = g.id AND cg.cluster_mode = 'must_move');
    ELSE
      v_action := 'hold';
    END IF;
  ELSIF g.cluster_mode = 'pending_on' THEN
    IF v_conv.id IS NULL THEN
      v_action := 'no_open_conversion';
    ELSIF NOT v_on_ok THEN
      v_action := 'abort_pending_on';
      v_res := public.fn_cash_cluster_abort_pending_on(g.id, v_conv.conversion_request_id,
        CASE WHEN coalesce(g.lightning_enabled, false) = false THEN 'lightning_disabled'
             WHEN g.enabled IS DISTINCT FROM true THEN 'game_disabled'
             ELSE 'population_fell_below_on_threshold' END);
    ELSE
      v_action := 'commit_lightning';
      v_res := public.fn_cash_cluster_commit_lightning(g.id, v_conv.conversion_request_id);
    END IF;
  ELSIF g.cluster_mode = 'lightning' THEN
    IF v_off_ok AND v_live_ok AND v_floor_until IS NOT NULL AND v_live >= 4 THEN
      -- 20261026110858: too soon after the last automatic switch. Lightning
      -- switched off or a disabled game (NOT v_live_ok) is never held here.
      v_action := 'min_mode_dwell';
      v_dwell_info := jsonb_build_object('reason', 'min_mode_dwell', 'min_mode_dwell_ms', v_min_mode,
        'last_change_at', v_last.closed_at, 'until', v_floor_until);
    ELSIF v_off_ok OR NOT v_live_ok THEN
      v_action := 'begin_pending_off';
      v_res := public.fn_cash_cluster_begin_pending_off(g.id,
        md5(format('lightning-drive:%s:%s:must_move:%s', g.id, g.cluster_epoch, v_n))::uuid,
        'fn_cash_cluster_lightning_drive');
    ELSE
      v_action := 'hold';
      -- 20261007222717: THE DWELL SIGHTING IS CONSECUTIVE-PASS STATE. A pass
      -- that does not see the OFF condition clears the first sighting, so an
      -- oscillating population never accumulates one.
      UPDATE public.cash_games cg SET lightning_off_condition_since = NULL
       WHERE cg.id = g.id AND cg.lightning_off_condition_since IS NOT NULL;
    END IF;
  ELSIF g.cluster_mode = 'pending_off' THEN
    IF v_conv.id IS NULL THEN
      v_action := 'no_open_conversion';
    ELSIF v_live_ok AND (EXISTS(SELECT 1 FROM public.cash_games policy
 WHERE policy.id=g.id AND policy.enabled AND policy.closed_at IS NULL
 AND policy.must_move AND policy.lightning_enabled AND policy.handedness=6
 AND policy.template_name IN ('action','madness')
 AND policy.ruleset_snapshot#>'{lightning,always_on}'='true'::jsonb
 AND NOT EXISTS(SELECT 1 FROM public.lightning_cluster_drain d
   WHERE d.cluster_id=policy.id AND d.completed_at IS NULL))
 OR (v_live > v_off AND coalesce((v_state -> 'verdict' ->> 'human_demand')::boolean, true))) THEN
      v_action := 'abort_pending_off';
      v_res := public.fn_cash_cluster_abort_pending_off(g.id, v_conv.conversion_request_id,
        'population_rose_above_off_threshold');
    ELSE
      v_action := 'commit_must_move';
      v_res := public.fn_cash_cluster_commit_must_move(g.id, v_conv.conversion_request_id);
    END IF;
  ELSIF g.cluster_mode = 'draining' THEN
    -- LIGHTNING PHASE 13 (20261009235505): the emergency drain's own mode;
    -- its step is the advance below.
    v_action := 'drain';
  ELSE
    v_action := 'mode_not_driven';
  END IF;

  -- 20261026110858: THE ON SIGHTING IS CONSECUTIVE-PASS STATE, as the OFF
  -- sighting is. Every pass that did not keep it clears it.
  IF NOT v_keep_on AND g.lightning_on_condition_since IS NOT NULL THEN
    UPDATE public.cash_games cg SET lightning_on_condition_since = NULL
     WHERE cg.id = g.id AND cg.lightning_on_condition_since IS NOT NULL;
  END IF;

  -- LIGHTNING PHASE 13 (20261009235505): THE EMERGENCY DRAIN ADVANCES HERE,
  -- after the Cluster's own step (a pending_off committed, a pending_on
  -- aborted), so a drain whose reversion just landed closes in the same
  -- pass.
  IF EXISTS (SELECT 1 FROM public.lightning_cluster_drain d
              WHERE d.cluster_id = g.id AND d.completed_at IS NULL) THEN
    v_drain := public.fn_lightning_drain_advance(g.id);
  END IF;

  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_sqlstate = RETURNED_SQLSTATE, v_message = MESSAGE_TEXT;
    INSERT INTO public.cash_cluster_events (game_id, kind, payload)
    VALUES (g.id, 'lightning_drive_error', jsonb_build_object(
      'cluster_id', g.id, 'mode', g.cluster_mode, 'action', v_action,
      'sqlstate', v_sqlstate, 'message', v_message, 'at', clock_timestamp()));
    RETURN jsonb_build_object('ok', false, 'cluster_id', g.id, 'action', v_action,
      'mode_before', g.cluster_mode,
      'error', jsonb_build_object('sqlstate', v_sqlstate, 'message', v_message));
  END;

  SELECT cg.cluster_mode INTO v_mode FROM public.cash_games cg WHERE cg.id = g.id;
  RETURN jsonb_build_object('ok', true, 'cluster_id', g.id, 'action', v_action,
    'mode_before', g.cluster_mode, 'cluster_mode', v_mode,
    'live_eligible', v_live, 'thresholds', v_state -> 'thresholds',
    'lightning_enabled', g.lightning_enabled)
    || CASE WHEN v_res IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('result', v_res) END
    || CASE WHEN v_drain IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('drain', v_drain) END
    || CASE WHEN v_dwell_info IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('dwell', v_dwell_info) END;
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_cash_clusters_to_tick()
 RETURNS TABLE(game_id uuid, club_id uuid, main1_table_id uuid, state text, enabled boolean)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT g.id, g.club_id,
         -- LIGHTNING 2.0 PHASE 3. This was a subselect for role = 'main' AND
         -- main_index = 1, which answers NULL for a Lightning-capable Cluster
         -- whose one table is a feeder. The ClusterController reads this column
         -- to count eligible horses and to decide whether an engine must exist,
         -- so a NULL here means the Cluster is created and then never ticks.
         -- The column keeps its name because eleven call sites in
         -- server/src/cluster/ClusterController.ts spell it.
         public.fn_cash_cluster_front_table(g.id),
         g.state, g.enabled
    FROM public.cash_games g
   WHERE g.must_move
     -- A DISABLED GAME IS ADMITTED ON EITHER LIVENESS FIELD (2026-09-09).
     -- This used to require status IN ('waiting','running','active') as well,
     -- and 20260906011113 removed the status half because a table stranded at
     -- lifecycle='live' / status='closed' was excluded from the repair written
     -- for it. The MIRROR of that stranding - lifecycle='closed' with
     -- status='waiting' - then fell into the same hole against the half that
     -- was left, and `status_followed_lifecycle` (which lives inside the tick)
     -- could never reach it. Two FLO8 0.50/1 games sat that way with
     -- last_tick_at NULL: never ticked once.
     -- So the question is asked of BOTH fields: any table that is non-terminal
     -- by either one is a table the tick has something to say about. One tick
     -- makes them agree and the game leaves this list again.
     -- Asked as two questions (2026-12-26), each answered by a small index of the
     -- few tables it is about: not closed by lifecycle, or closed by lifecycle
     -- while status still says otherwise. As one OR it read every closed table a
     -- disabled game ever had, 240 games a pass. Same rows.
     AND (g.enabled
          OR EXISTS (SELECT 1 FROM public.tables t
                      WHERE t.cluster_id = g.id
                        AND coalesce(t.lifecycle, '') <> 'closed'
                        AND coalesce(t.is_deleted, false) = false
                        AND NOT (t.lifecycle IS NULL
                                 AND lower(coalesce(t.status, '')) IN
                                     ('closed', 'completed', 'cancelled', 'finished')))
          OR EXISTS (SELECT 1 FROM public.tables t
                      WHERE t.cluster_id = g.id
                        AND t.lifecycle = 'closed' AND t.status <> 'closed'
                        AND coalesce(t.is_deleted, false) = false
                        AND lower(t.status) NOT IN ('completed', 'cancelled', 'finished')))
     AND NOT EXISTS (SELECT 1 FROM public.clubs c
                      WHERE c.id = g.club_id
                        AND c.lifecycle_status = 'retired')
   ORDER BY g.created_at;
$function$;

-- @probe-for: public.fn_cash_cluster_lightning_drive
-- An empty game, which the new block answers without a write; none on file is answered "not_found".
DO $probe$
BEGIN
  PERFORM public.fn_cash_cluster_lightning_drive(coalesce((
    SELECT g.id FROM public.cash_games g
     WHERE g.cluster_mode = 'must_move' AND g.lightning_on_condition_since IS NULL
       AND (g.ruleset_snapshot #> '{lightning,always_on}') IS DISTINCT FROM 'true'::jsonb
       AND NOT EXISTS (SELECT 1 FROM public.lightning_cluster_drain d WHERE d.cluster_id = g.id AND d.completed_at IS NULL)
       AND NOT EXISTS (SELECT 1 FROM public.tables t WHERE t.cluster_id = g.id AND coalesce(t.lifecycle, '') <> 'closed')
       AND (public.fn_cash_cluster_lightning_thresholds(g.id) ->> 'on')::integer > 0
     LIMIT 1), gen_random_uuid()));
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

REVOKE ALL ON FUNCTION public.fn_cash_cluster_lightning_drive(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_cash_clusters_to_tick() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_cash_cluster_lightning_drive(uuid), public.fn_cash_clusters_to_tick() TO service_role;
COMMIT;

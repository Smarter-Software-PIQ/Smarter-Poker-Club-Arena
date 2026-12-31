-- A fee an earlier promo spent never makes the next promo look paid (alert sweep, 2026-12-31).
--
-- WHY IT BROKE: 20261230075000 starts the fee pool at the oldest OPEN promo and leaves
-- promos granted before it out of the requirement. fn_ca_promo_unlock_paid still charges
-- every promo closed after the pool began. Where an older promo closed while a newer one
-- was open, the state said "paid" and ca_promo_unlock_is_paid_for refused the unlock,
-- which rolled back whatever asked for it: a table close, a cash-out, a tournament
-- entry, a player's Plinko start.
-- WHAT CHANGES: the requirement counts the same spent fees the unlock charges. No promo
-- unlocks that was not refused before, and none is taken back. A lost promo that spent
-- nothing still adds nothing (owner rule, 2026-12-30). No row is rewritten here.
-- WHO HEARS NEXT TIME: the sweep already recorded this refusal in
-- ca_promo_profit_sweep_state.last_error, which nothing read. It is now one alert.
-- @replaces-md5: public.fn_ca_promo_shared_fee_state_live(uuid,uuid)=f9761f07b7185f9ebd47b4345b2c9577
-- @live-proof: position('SPENT_FEES_ARE_OWED_ONCE_20261231' in pg_get_functiondef('public.fn_ca_promo_shared_fee_state_live(uuid,uuid)'::regprocedure)) > 0 AND EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'ca_promo_sweep_error_is_heard' AND tgrelid = 'public.ca_promo_profit_sweep_state'::regclass)
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $preimage$
BEGIN
  IF md5(pg_get_functiondef('public.fn_ca_promo_shared_fee_state_live(uuid,uuid)'::regprocedure)) IS DISTINCT FROM 'f9761f07b7185f9ebd47b4345b2c9577' THEN
    RAISE EXCEPTION 'pre-image drift on fn_ca_promo_shared_fee_state_live(uuid,uuid)';
  END IF;
END $preimage$;

CREATE OR REPLACE FUNCTION public.fn_ca_promo_shared_fee_state_live(p_club uuid, p_user uuid)
 RETURNS TABLE(grant_id uuid, fee_start numeric, fees numeric, principal_target numeric, profit_target numeric, principal_state text, profit_state text, consumed_prefix numeric, phase_id uuid, phase_kind text, profit_earned numeric)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
-- open_promo_v2_20261230 / FEES_COUNTED_ONCE_20261224
-- Only currently active grants (open principal or open restricted promo profit)
-- contribute to the active 4x threshold; lost/spent/returned/historical grants
-- stay permanently closed and never inflate a later promo cycle.
DECLARE
  r record;
  now_at timestamptz := clock_timestamp();
  from_at timestamptz;
  v_start timestamptz;
  v_fees numeric := 0;
  v_target numeric := 0;
  v_spent numeric := 0;
  v_own numeric := 0;
  v_winnings numeric := 0;
  v_winnings_target numeric := 0;
  v_excess numeric := 0;
  v_principal_state text;
  v_profit_state text;
  rows jsonb := '[]';
BEGIN
  SELECT min(p.activated_at) INTO from_at
    FROM public.ca_promo_profit_fee_phases p
    JOIN public.ca_promo_play_through_grants g ON g.id = p.grant_id
   WHERE g.club_id = p_club AND g.user_id = p_user;
  IF from_at IS NULL THEN RETURN; END IF;

  SELECT COALESCE(sum(c.amount), 0) INTO v_winnings
    FROM public.ca_promo_profit_custody c
    JOIN public.ca_promo_profit_gates w ON w.grant_id = c.grant_id
   WHERE c.club_id = p_club AND c.user_id = p_user AND c.amount > 0 AND w.unlocked_at IS NULL
     AND NOT EXISTS (SELECT 1 FROM public.ca_promo_profit_overrides o WHERE o.grant_id = c.grant_id);
  v_winnings_target := round(v_winnings * 2, 2);

  -- A state read with no principal or winnings to release needs no fee scan.
  IF v_winnings > 0 OR EXISTS (
    SELECT 1 FROM public.ca_promo_play_through_grants g
     WHERE g.club_id = p_club AND g.user_id = p_user AND g.closed_at IS NULL
  ) THEN
    v_start := public.fn_ca_promo_pool_start(p_club, p_user);
    IF v_start IS NOT NULL THEN
      SELECT GREATEST(COALESCE(sum(e.fee_credit), 0), 0) INTO v_fees
        FROM public.fn_ca_promo_fee_events(p_club, p_user, v_start, now_at) e;
      SELECT COALESCE(sum(g.amount), 0) * 4 INTO v_target
        FROM public.ca_promo_play_through_grants g
       WHERE g.club_id = p_club AND g.user_id = p_user
         AND g.granted_at >= v_start
         AND (
           g.closed_at IS NULL
           OR g.close_reason = 'met'
           OR EXISTS (
             SELECT 1
               FROM public.ca_promo_profit_custody c
               JOIN public.ca_promo_profit_gates w ON w.grant_id = c.grant_id
              WHERE c.grant_id = g.id AND c.amount > 0 AND w.unlocked_at IS NULL
                AND NOT EXISTS (SELECT 1 FROM public.ca_promo_profit_overrides o WHERE o.grant_id = c.grant_id)
           )
         );
      -- SPENT_FEES_ARE_OWED_ONCE_20261231: fees a closed promo outside this pool spent
      -- after the pool began are inside v_fees. fn_ca_promo_unlock_paid charges them
      -- again, so the requirement holds the same amount.
      SELECT v_target + COALESCE(sum(public.fn_ca_promo_fees_spent(g.id)), 0) INTO v_target
        FROM public.ca_promo_play_through_grants g
       WHERE g.club_id = p_club AND g.user_id = p_user
         AND g.closed_at > v_start
         AND NOT (g.granted_at >= v_start AND (
           g.close_reason = 'met'
           OR EXISTS (
             SELECT 1
               FROM public.ca_promo_profit_custody c
               JOIN public.ca_promo_profit_gates w ON w.grant_id = c.grant_id
              WHERE c.grant_id = g.id AND c.amount > 0 AND w.unlocked_at IS NULL
                AND NOT EXISTS (SELECT 1 FROM public.ca_promo_profit_overrides o WHERE o.grant_id = c.grant_id)
           )
         ));
      SELECT COALESCE(sum(u.fees_spent), 0) INTO v_spent
        FROM public.ca_promo_unlock_receipts u
        JOIN public.ca_promo_play_through_grants g ON g.id = u.grant_id
       WHERE g.club_id = p_club AND g.user_id = p_user AND u.step = 'winnings'
         AND g.granted_at >= v_start
         AND (
           g.closed_at IS NULL
           OR g.close_reason = 'met'
           OR EXISTS (
             SELECT 1
               FROM public.ca_promo_profit_custody c
               JOIN public.ca_promo_profit_gates w ON w.grant_id = c.grant_id
              WHERE c.grant_id = g.id AND c.amount > 0 AND w.unlocked_at IS NULL
                AND NOT EXISTS (SELECT 1 FROM public.ca_promo_profit_overrides o WHERE o.grant_id = c.grant_id)
           )
         );
      v_fees := GREATEST(v_fees - v_spent, 0);
      v_excess := GREATEST(v_fees - v_target, 0);
    END IF;
  END IF;

  FOR r IN
    SELECT g.*, w.unlocked_at, o.overridden_at, p.id AS phase_id, p.source_kind AS phase_kind,
           EXISTS (SELECT 1 FROM public.ca_promo_profit_custody c WHERE c.grant_id = g.id AND c.amount > 0) AS has_winnings
      FROM public.ca_promo_profit_fee_phases p
      JOIN public.ca_promo_play_through_grants g ON g.id = p.grant_id
      JOIN public.ca_promo_profit_gates w ON w.grant_id = g.id
      LEFT JOIN public.ca_promo_profit_overrides o ON o.grant_id = g.id
     WHERE g.club_id = p_club AND g.user_id = p_user
     ORDER BY g.granted_at, g.id, p.activated_at, p.id
  LOOP
    IF NOT (r.closed_at IS NULL OR (r.unlocked_at IS NULL AND r.overridden_at IS NULL AND r.has_winnings)) THEN
      rows := rows || jsonb_build_array(jsonb_build_object(
        'grant_id', r.id, 'fee_start', 0, 'fees', 0, 'principal_target', r.fee_target, 'profit_target', 0,
        'principal_state', CASE WHEN r.close_reason = 'met' THEN 'met' ELSE 'closed' END,
        'profit_state', CASE WHEN r.unlocked_at IS NOT NULL THEN 'met' WHEN r.overridden_at IS NOT NULL THEN 'override' ELSE 'lost' END,
        'consumed_prefix', 0, 'phase_id', r.phase_id, 'phase_kind', r.phase_kind, 'profit_earned', 0));
      CONTINUE;
    END IF;

    v_own := public.fn_ca_promo_fees_spent(r.id);
    IF r.closed_at IS NULL AND r.phase_kind = 'gift' THEN
      -- Hold every open grant until the combined active requirement is met.
      v_own := GREATEST(r.fee_target - GREATEST(v_target - v_fees, 0), 0);
      v_principal_state := CASE WHEN v_fees >= v_target THEN 'met_pending'
                                WHEN r.expires_at <= now_at THEN 'expired_pending' ELSE 'locked' END;
    ELSE
      v_principal_state := CASE WHEN r.phase_kind = 'gift' AND r.close_reason = 'met' THEN 'met' ELSE 'closed' END;
    END IF;
    v_profit_state := CASE
      WHEN r.unlocked_at IS NOT NULL THEN 'met'
      WHEN r.overridden_at IS NOT NULL THEN 'override'
      WHEN v_fees >= v_target AND (v_winnings <= 0 OR v_excess >= v_winnings_target) THEN 'met_pending'
      ELSE 'locked' END;
    rows := rows || jsonb_build_array(jsonb_build_object(
      'grant_id', r.id, 'fee_start', v_own, 'fees', v_fees, 'principal_target', r.fee_target,
      'profit_target', v_winnings_target, 'principal_state', v_principal_state, 'profit_state', v_profit_state,
      'consumed_prefix', v_target, 'phase_id', r.phase_id, 'phase_kind', r.phase_kind,
      'profit_earned', LEAST(v_excess, v_winnings_target)));
  END LOOP;

  RETURN QUERY
  SELECT x.grant_id, x.fee_start, x.fees, x.principal_target, x.profit_target,
         x.principal_state, x.profit_state, x.consumed_prefix, x.phase_id, x.phase_kind, x.profit_earned
    FROM jsonb_to_recordset(rows) x(
      grant_id uuid, fee_start numeric, fees numeric, principal_target numeric, profit_target numeric,
      principal_state text, profit_state text, consumed_prefix numeric, phase_id uuid, phase_kind text, profit_earned numeric);
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_promo_shared_fee_state_live(uuid,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_shared_fee_state_live(uuid,uuid) TO service_role;

-- One open alert for the whole sweep: it fires at the first account that fails and
-- resolves when no account is failing.
CREATE FUNCTION smarter_private.ca_promo_sweep_error_is_heard()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  v_failing boolean := NEW.last_error IS NOT NULL;
BEGIN
  IF NOT v_failing AND EXISTS (SELECT 1 FROM public.ca_promo_profit_sweep_state s WHERE s.last_error IS NOT NULL) THEN
    RETURN NULL;
  END IF;
  PERFORM public.fn_record_operational_alert(
    'promo-unlock-sweep', 'promo-unlock-sweep-failing', 'PromoUnlockSweepFailing',
    CASE WHEN v_failing THEN 'firing' ELSE 'resolved' END, 'warning',
    jsonb_build_object(
      'problem_key', 'promo-unlock-sweep-failing',
      'summary', CASE WHEN v_failing
        THEN 'The promo sweep cannot settle an account. The same refusal stops that player cashing out or entering a game.'
        ELSE 'The promo sweep settles every account again.' END,
      'club_id', NEW.club_id, 'user_id', NEW.user_id, 'error', left(NEW.last_error, 300),
      'read', 'SELECT * FROM public.ca_promo_profit_sweep_state WHERE last_error IS NOT NULL',
      'target_task_id', '01a09b86-5ba8-7290-8657-1041f13dd3ca'));
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  -- The alert store being unavailable never stops the sweep; last_error keeps the record.
  RAISE WARNING 'promo sweep alert not recorded: %', SQLERRM;
  RETURN NULL;
END $function$;
REVOKE ALL ON FUNCTION smarter_private.ca_promo_sweep_error_is_heard() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER ca_promo_sweep_error_is_heard_new
  AFTER INSERT ON public.ca_promo_profit_sweep_state
  FOR EACH ROW WHEN (NEW.last_error IS NOT NULL)
  EXECUTE FUNCTION smarter_private.ca_promo_sweep_error_is_heard();
CREATE TRIGGER ca_promo_sweep_error_is_heard
  AFTER UPDATE OF last_error ON public.ca_promo_profit_sweep_state
  FOR EACH ROW WHEN (OLD.last_error IS DISTINCT FROM NEW.last_error)
  EXECUTE FUNCTION smarter_private.ca_promo_sweep_error_is_heard();

INSERT INTO smarter_private.reliability_alert_classes
  (priority, source_pattern, alertname_pattern, severity_pattern, incident_class,
   default_severity, escalate_immediately, is_incident, note)
SELECT 150, 'promo-unlock-sweep', '%', '%', 'money_integrity', 'warning', false, true,
       'the promo sweep cannot settle an account; resolves when no account is failing (20261231021218)'
 WHERE NOT EXISTS (
   SELECT 1 FROM smarter_private.reliability_alert_classes
    WHERE source_pattern = 'promo-unlock-sweep' AND alertname_pattern = '%'
      AND severity_pattern = '%');

-- @probe-for: public.fn_ca_promo_shared_fee_state_live
DO $probe$
DECLARE v_club uuid := gen_random_uuid(); v_user uuid := gen_random_uuid(); r record;
BEGIN
  PERFORM public.fn_ca_promo_shared_fee_state_live(v_club, v_user);
  -- An open grant reaches the changed requirement; an empty copy has none.
  FOR r IN SELECT g.club_id, g.user_id FROM public.ca_promo_play_through_grants g
            WHERE g.closed_at IS NULL ORDER BY g.granted_at DESC LIMIT 1 LOOP
    PERFORM public.fn_ca_promo_shared_fee_state_live(r.club_id, r.user_id);
  END LOOP;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

DO $postimage$
BEGIN
  IF md5(pg_get_functiondef('public.fn_ca_promo_shared_fee_state_live(uuid,uuid)'::regprocedure)) IS DISTINCT FROM '25f612cff73631ae29b0deec38985ed0' THEN
    RAISE EXCEPTION 'post-image mismatch on fn_ca_promo_shared_fee_state_live(uuid,uuid)';
  END IF;
END $postimage$;
COMMIT;

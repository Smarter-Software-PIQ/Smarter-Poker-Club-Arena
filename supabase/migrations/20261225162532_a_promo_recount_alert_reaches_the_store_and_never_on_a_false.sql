-- A PROMO RECOUNT ALERT REACHES THE STORE, AND NEVER ON A FALSE COUNT.
--
-- 20261225060936 counts every promo unlock a second time and alerts on a
-- shortfall. Its first finding, 09:35 Chicago on December 25, showed two faults.
-- 1. The alert was filed under a layer the store does not accept ('promo'), so it
--    was refused and nobody was told (ca_incident_file_failures b9f01ac0). Its law
--    had replaced the store with a stand-in that accepts anything.
-- 2. The finding was false. The last receipt of one unlock run asked for the start
--    of its fees again after the run had closed the older promos; the start had
--    moved from 03:00 to 06:12 and 9.09 in honest fees read as 8.59. No chip was
--    unlocked by that receipt.
--
-- Every receipt of one run now shares the run's start. The alert uses the ledger
-- layer, is heard for any club, and a finding that cannot be filed stops the step,
-- which the audit reports, instead of being marked as counted.
--
-- The one receipt written with the wrong start is given its run's start and is
-- counted again by the next audit. No chips move.
-- LOCKS: none on a table. One row of ca_promo_unlock_receipts is updated.
--
-- @replaces-md5: public.fn_ca_promo_unlock_says_since_when()=d7fbf69ca279889acc0661d11290d186
-- @replaces-md5: public.fn_ca_promo_recount_unlocks(integer)=f7f5a307adbf269b423451e0b587ff27
-- @live-proof: position('promo_unlock_shortfall_not_filed' in pg_get_functiondef('public.fn_ca_promo_recount_unlocks(integer)'::regprocedure)) > 0

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

CREATE OR REPLACE FUNCTION public.fn_ca_promo_unlock_says_since_when()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  -- Never the writer's own word for it.
  -- ONE_RUN_ONE_PERIOD_20261225: every receipt of one unlock run is counted over
  -- the same fees, so they share its start. Asked again after the first promos
  -- closed, the start had moved and an honest unlock looked 0.50 short.
  SELECT COALESCE((SELECT min(u.pool_from)
                     FROM public.ca_promo_play_through_grants o
                     JOIN public.ca_promo_unlock_receipts u ON u.grant_id = o.id
                    WHERE o.club_id = g.club_id AND o.user_id = g.user_id
                      AND u.unlocked_at >= transaction_timestamp()),
                  public.fn_ca_promo_pool_start(g.club_id, g.user_id), g.granted_at) INTO NEW.pool_from
    FROM public.ca_promo_play_through_grants g WHERE g.id = NEW.grant_id;
  NEW.recounted_at := NULL;
  NEW.recounted_fees := NULL;
  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_ca_promo_recount_unlocks(p_limit integer DEFAULT 200)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  r record;
  v_fees numeric;
  v_spent numeric;
  v_short numeric;
  v_checked integer := 0;
  v_bad integer := 0;
  v_incident uuid;
BEGIN
  IF NOT public.fn_caller_is_engine() THEN
    RAISE EXCEPTION 'service_role_required' USING ERRCODE = '42501';
  END IF;
  FOR r IN
    SELECT g.club_id, g.user_id, u.pool_from, max(u.unlocked_at) AS last_at, max(u.pool_fees) AS claimed
      FROM public.ca_promo_unlock_receipts u
      JOIN public.ca_promo_play_through_grants g ON g.id = u.grant_id
     WHERE u.recounted_at IS NULL AND u.pool_from IS NOT NULL
     GROUP BY g.club_id, g.user_id, u.pool_from
     ORDER BY min(u.unlocked_at)
     LIMIT GREATEST(1, LEAST(COALESCE(p_limit, 200), 500))
  LOOP
    -- The raw fee tables, before any refund, so a refund made after an unlock is
    -- not called a wrong unlock. A hand's clock may trail its posting by a moment.
    SELECT COALESCE((SELECT sum(a.rake_amount) FROM public.rake_attributions a
                      WHERE a.player_id = r.user_id AND a.club_id = r.club_id
                        AND a.created_at >= r.pool_from - interval '2 seconds'
                        AND a.created_at <= r.last_at + interval '1 minute'), 0)
         + COALESCE((SELECT sum(f.rake_credit) FROM public.accounting_tournament_fee_sources f
                      WHERE f.club_id = r.club_id AND f.player_id = r.user_id
                        AND f.charged_at >= r.pool_from - interval '2 seconds' AND f.charged_at <= r.last_at
                        AND NOT EXISTS (SELECT 1 FROM public.ca_promo_event_fee_consumption_receipts c
                                         WHERE c.charge_ledger_id = f.source_charge_ledger_id)
                        AND EXISTS (SELECT 1 FROM public.tournaments t
                                     WHERE t.id = f.tournament_id AND t.started_at IS NOT NULL)), 0)
         + COALESCE((SELECT sum(c.gross_fee) FROM public.ca_promo_event_fee_consumption_receipts c
                      WHERE c.club_id = r.club_id AND c.player_id = r.user_id
                        AND c.earned_at >= r.pool_from - interval '2 seconds' AND c.earned_at <= r.last_at
                        AND EXISTS (SELECT 1 FROM public.tournament_refund_entitlements e
                                      JOIN public.tournaments t ON t.id = e.tournament_id
                                     WHERE e.id = c.entitlement_id AND t.started_at IS NOT NULL)), 0)
      INTO v_fees;
    SELECT COALESCE(sum(u.fees_spent), 0) INTO v_spent
      FROM public.ca_promo_play_through_grants g
      JOIN public.ca_promo_unlock_receipts u ON u.grant_id = g.id
     WHERE g.club_id = r.club_id AND g.user_id = r.user_id
       AND u.unlocked_at >= r.pool_from AND u.unlocked_at <= r.last_at;

    v_short := GREATEST(v_spent, r.claimed) - v_fees;
    IF v_short > 0.01 THEN
      v_bad := v_bad + 1;
      -- The club goes in under its own name: with p_club_id set, the store keeps
      -- only the union's clubs, and a shortfall is heard whatever the club.
      v_incident := public.fn_ca_raise_drift_incident(
        p_source => 'promo_job:unlock_recount', p_classification => 'ledger_imbalance', p_severity => 'critical',
        p_dedupe_key => 'promo-unlock-recount:' || r.club_id || ':' || r.user_id,
        p_discrepancy => round(v_short, 2), p_expected => round(v_fees, 2),
        p_actual => round(GREATEST(v_spent, r.claimed), 2),
        p_layer => 'ledger', p_entity_type => 'player', p_entity_id => r.user_id,
        p_suspected_cause => 'Promo chips were unlocked for more fees than the raw fee tables hold.',
        p_metadata => jsonb_build_object('user_id', r.user_id, 'player_club', r.club_id, 'pool_from', r.pool_from,
          'last_unlock', r.last_at, 'raw_fees', v_fees, 'fees_spent', v_spent, 'fees_claimed', r.claimed));
      IF v_incident IS NULL THEN
        -- The store answers NULL when it could not file. Never mark that counted:
        -- the audit reports the failed step and the next hour counts it again.
        RAISE EXCEPTION 'promo_unlock_shortfall_not_filed: % short by %', r.user_id, round(v_short, 2);
      END IF;
    END IF;
    UPDATE public.ca_promo_unlock_receipts u
       SET recounted_at = clock_timestamp(), recounted_fees = v_fees
      FROM public.ca_promo_play_through_grants g
     WHERE g.id = u.grant_id AND g.club_id = r.club_id AND g.user_id = r.user_id
       AND u.pool_from = r.pool_from AND u.recounted_at IS NULL AND u.unlocked_at <= r.last_at;
    v_checked := v_checked + 1;
  END LOOP;
  RETURN jsonb_build_object('checked', v_checked, 'short', v_bad);
END;
$function$;

-- Receipts of one run are written within a second of each other.
UPDATE public.ca_promo_unlock_receipts t
   SET pool_from = run.pool_from, recounted_at = NULL, recounted_fees = NULL
  FROM (SELECT u.grant_id, u.step, min(x.pool_from) AS pool_from
          FROM public.ca_promo_unlock_receipts u
          JOIN public.ca_promo_play_through_grants g ON g.id = u.grant_id
          JOIN public.ca_promo_play_through_grants o ON o.club_id = g.club_id AND o.user_id = g.user_id
          JOIN public.ca_promo_unlock_receipts x ON x.grant_id = o.id AND x.pool_fees = u.pool_fees
           AND x.unlocked_at BETWEEN u.unlocked_at - interval '1 second' AND u.unlocked_at
         WHERE u.recounted_fees < u.pool_fees - 0.01
         GROUP BY u.grant_id, u.step) run
 WHERE t.grant_id = run.grant_id AND t.step = run.step AND run.pool_from < t.pool_from;

REVOKE ALL ON FUNCTION public.fn_ca_promo_unlock_says_since_when() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_ca_promo_recount_unlocks(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_recount_unlocks(integer) TO service_role;

-- @probe-for: public.fn_ca_promo_recount_unlocks
DO $probe$
BEGIN
  PERFORM public.fn_ca_promo_recount_unlocks(1);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
-- @probe-exempt: public.fn_ca_promo_unlock_says_since_when is a trigger; tests/promo-unlock-rules.law.test.ts fires it on every unlock

COMMIT;

-- A RETIRED CLUB'S JACKPOT SWITCH DOES NOT JUDGE ITS PAST HANDS (2026-12-28).
-- Full account: docs/changelog/2026-12-28-settled-money-alerts-close-on-their-evidence.md.
--
-- 1. fn_rake_law_violations files bbj_club_switch_ignored when a hand paid the
--    jackpot fee and its club has the fee switched off. It reads the switch as
--    it is now. Retiring a club switches it off, so a test club that dealt a
--    fee hand at 07:18 UTC and retired at 07:20 was filed as 0.06 taken against
--    the club's wishes. A retired club deals nothing, so its switch says
--    nothing about the hands before it retired. A club still in play is judged
--    exactly as before.
--
-- 2. Four alerts whose question is answered are closed, each on a reading made
--    again here, so the file rolls back whole if the board has moved:
--    - horse_split.late_return_deferred (Nov 9, 5.00): the prize went back to
--      the club bank four seconds later, inside a 10.00 return.
--    - fn_union_integrity_sweep (Dec 24): two people met in eight heads-up
--      tournaments. They won four each and sent each other nothing.
--    - bbj_club_switch_ignored (Dec 28, 0.06): item 1.
--    - fn_union_treasury_selftest lapsed_week_unclosed (Dec 28): true when
--      raised. The week's books closed at 14:17 UTC, four hours late; PR 14884
--      traces why (late seat credits unproven at statement time).
--
-- No chips move and no ledger row changes.
--
-- @live-proof: (SELECT position('A RETIRED CLUB DEALS NOTHING' IN pg_get_functiondef('public.fn_rake_law_violations(interval)'::regprocedure)) > 0)

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '10s';

DO $patch$
DECLARE
  v_src text := pg_get_functiondef('public.fn_rake_law_violations(interval)'::regprocedure);
  v_old text := '    FROM h WHERE bbj_rake_enabled IS FALSE AND bbj > 0.005';
  v_new text := '    /* A RETIRED CLUB DEALS NOTHING (2026-12-28): retiring turns its switch off, after its hands. */
    FROM h WHERE bbj_rake_enabled IS FALSE AND bbj > 0.005
     AND NOT EXISTS (SELECT 1 FROM public.clubs rc WHERE rc.id = h.club_id AND rc.lifecycle_status = ''retired'')';
BEGIN
  IF md5(v_src) IS DISTINCT FROM '69381ead05c4100837a85962c1352999' THEN
    RAISE EXCEPTION 'fn_rake_law_violations changed: re-read before editing' USING ERRCODE = '55000';
  END IF;
  IF (length(v_src) - length(replace(v_src, v_old, ''))) / length(v_old) <> 1 THEN
    RAISE EXCEPTION 'the jackpot switch line was not found exactly once' USING ERRCODE = '55000';
  END IF;
  EXECUTE replace(v_src, v_old, v_new);
END
$patch$;

-- @probe-for: public.fn_rake_law_violations
DO $probe$
BEGIN
  PERFORM count(*) FROM public.fn_rake_law_violations(interval '10 minutes');
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

DO $post$
BEGIN
  IF md5(pg_get_functiondef('public.fn_rake_law_violations(interval)'::regprocedure))
       IS DISTINCT FROM '2a7a8fc1b88ecc9416dde2e67ef181f6' THEN
    RAISE EXCEPTION 'fn_rake_law_violations is not the reviewed body' USING ERRCODE = '55000';
  END IF;
END $post$;

DO $close$
DECLARE
  v_n integer;
  v jsonb;
  v_ref constant text := 'migration 20261228145655';
BEGIN
  -- The rehearsal copy holds no rows: nothing to read, nothing to close.
  IF NOT EXISTS (SELECT 1 FROM public.financial_alerts WHERE id = '1a1b825a-d8fd-448c-99ea-655321715d07') THEN
    RETURN;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.chip_ledger
                  WHERE idempotency_key = 'club_bank_claim:fc8da46d-242c-c71a-4e0e-443b381111cf'
                    AND from_entity_id = '2f957a53-4316-49a2-8ca3-efe437a315cb' AND amount = 10.00)
     OR EXISTS (SELECT 1 FROM public.club_members
                 WHERE user_id = '2f957a53-4316-49a2-8ca3-efe437a315cb'
                   AND club_id = 'a0000000-0000-0000-0000-000000000001' AND COALESCE(chip_balance, 0) <> 0) THEN
    RAISE EXCEPTION 'the late prize is not proven returned';
  END IF;
  UPDATE public.financial_alerts SET resolved = true, resolved_at = now(),
    resolution = 'Verified 2026-12-28: the 5.00 went back to the club bank four seconds later, inside a 10.00 return (club_bank_claim:fc8da46d), and the departed record holds nothing. ' || v_ref
   WHERE id = 'f87b4de7-d39b-41c4-96f8-104a8ddcd81c' AND resolved_at IS NULL;

  IF EXISTS (SELECT 1 FROM public.chip_ledger
              WHERE created_at > '2026-12-23 00:00+00'
                AND ((from_entity_id = '6bcbc505-1add-4f2b-b206-0cc254aff8e6' AND to_entity_id = '97aef73f-ff96-4e30-a7e9-423f2bd77639')
                  OR (from_entity_id = '97aef73f-ff96-4e30-a7e9-423f2bd77639' AND to_entity_id = '6bcbc505-1add-4f2b-b206-0cc254aff8e6'))) THEN
    RAISE EXCEPTION 'the two heads-up opponents have since moved chips between them: review again';
  END IF;
  UPDATE public.financial_alerts SET resolved = true, resolved_at = now(),
    resolution = 'Reviewed 2026-12-28: eight heads-up tournaments between two people, four wins each, no chips sent between them. Ordinary play. A new signal still files. ' || v_ref
   WHERE id = '7cf30552-3570-41be-a3b9-225972277d96' AND resolved_at IS NULL;

  IF NOT EXISTS (SELECT 1 FROM public.clubs
                  WHERE id = 'ab6e87f0-e788-4e9e-a4af-b80a8202569b' AND lifecycle_status = 'retired'
                    AND name = 'Cert RH 42254185') THEN
    RAISE EXCEPTION 'the test club behind the 0.06 finding is not retired';
  END IF;
  v := public.fn_ca_incident_action('6bb1bb78-7d25-492a-b7b7-87493b470f49', 'resolve',
    'The fee was correct when the hand was played. The test club retired two minutes later, which turned its switch off.',
    NULL, 'fn_rake_law_violations judged a past hand by a retired club''s switch.', v_ref);
  IF v->>'ok' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'incident 6bb1bb78 did not close: %', v; END IF;

  IF NOT EXISTS (SELECT 1 FROM public.union_accounting_runs
                  WHERE scope_id = 'fade0000-0000-0000-0000-000000000001' AND status = 'complete'
                    AND period_end = '2026-12-28 08:00+00') THEN
    RAISE EXCEPTION 'the December 21 to 28 union week is not closed';
  END IF;
  v := public.fn_ca_incident_action('a7904fc2-6875-41d0-8830-2b3e634a0b64', 'resolve',
    'The December 21 to 28 week is closed: its books completed at 14:17 UTC.',
    NULL, 'The alert was right: the close took 39 attempts and finished four hours late. PR 14884 traces that to late seat credits that were unproven when statements were certified.', v_ref);
  IF v->>'ok' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'incident a7904fc2 did not close: %', v; END IF;

  -- The alerts those two incidents were raised from, where the incident's own resolution did not reach them.
  UPDATE public.financial_alerts SET resolved = true, resolved_at = now(),
    resolution = 'Closed with its incident. ' || v_ref
   WHERE id IN ('1a1b825a-d8fd-448c-99ea-655321715d07', '3a312678-2802-4d71-96fe-0268a0370d24',
                'e85f0729-1f6e-45b3-98c8-564da150ddab') AND resolved_at IS NULL;

  SELECT count(*) INTO v_n FROM public.financial_alerts
   WHERE resolved_at IS NULL AND id IN ('f87b4de7-d39b-41c4-96f8-104a8ddcd81c', '7cf30552-3570-41be-a3b9-225972277d96',
     '1a1b825a-d8fd-448c-99ea-655321715d07', '3a312678-2802-4d71-96fe-0268a0370d24', 'e85f0729-1f6e-45b3-98c8-564da150ddab');
  IF v_n <> 0 THEN RAISE EXCEPTION '% of the five alerts are still open', v_n; END IF;
END
$close$;

COMMIT;

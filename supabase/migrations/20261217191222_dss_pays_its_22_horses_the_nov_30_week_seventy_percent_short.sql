-- 20261217191222_dss_pays_its_22_horses_the_nov_30_week_seventy_percent_short.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- AUTHORITY. The owner's rule is that a horse holds a flat 70% player
-- rakeback. 20261202231328 fixed the member-row fallback to the volume ladder
-- from 2026-12-03 04:12 UTC. 20261203060615 paid the 22 Deep Stack Society
-- horses the closed weeks of Nov 2 to Nov 23. The week of Nov 30 to Dec 6 was
-- paid on 2026-12-07 with the rake earned before the fix still priced at the
-- ladder. The owner ordered this difference paid in his own words, "Pay the
-- horses" (2026-12-17 13:10 America/Chicago, 19:10 UTC), in answer to the
-- question naming the 22 horses and 2,315.25 for that week. Settled under
-- CLAUDE.md 10.9 as well.
--
-- WHAT IS OWED (read from rows, 2026-12-17 19:11 UTC). One paid payout row per
-- horse for the period starting 2026-11-30: round(user_rake_contribution *
-- 0.70, 2) - payout_amount, 22 rows, 2,315.25 in all. Every other horse in the
-- week was paid 70%. Same treatment and payer as 20261203060615: one settlement
-- credit per horse from the Deep Stack Society bank into its home wallet.
--
-- NO ONE IS PAID TWICE. The block refuses if any of its keys or adjustments
-- exist, if the week's underpaid horses or amounts no longer read as listed, or
-- if any rakeback, settlement or adjustment credit other than a weekly round
-- payout reached one of these horses after the order.
--
-- Probe (rolled back): SET LOCAL ca.horse_seventy_nov30_probe = 'on'; then
-- the DO block in one call.
--
-- @already-made-whole-guard: refuses if any rakeback, settlement or adjustment credit other than a weekly round payout reached any of the 22 horses after the owner's order at 2026-12-17 19:10 UTC.
-- @rehearsal-schema-only-exempt: pays 22 live horses from a live weekly rakeback row each and a live club bank; a schema-only restore holds none of those rows, so the population check refuses by design.
-- @live-proof: (SELECT count(*) FROM public.ca_manual_adjustments WHERE decision_note = 'migration 20261217191222_dss_pays_its_22_horses_the_nov_30_week_seventy_percent_short' AND status = 'settled') = 22 AND (SELECT sum(amount) FROM public.ca_manual_adjustments WHERE decision_note = 'migration 20261217191222_dss_pays_its_22_horses_the_nov_30_week_seventy_percent_short' AND status = 'settled') = 2315.25 AND (SELECT count(*) FROM public.ca_manual_adjustments a JOIN public.chip_ledger l ON l.idempotency_key = 'horse_seventy_backpay:20261130:' || a.target_id::text WHERE a.decision_note = 'migration 20261217191222_dss_pays_its_22_horses_the_nov_30_week_seventy_percent_short' AND l.amount = a.amount AND l.category = 'settlement' AND l.from_type = 'club_treasury' AND l.from_entity_id = '2a1132b9-5ba2-42e6-9f01-30a7fcffebe3' AND l.to_type = 'player_wallet' AND l.to_entity_id = a.target_id) = 22

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '10s';

DO $settle$
DECLARE
  c_mig    constant text := '20261217191222_dss_pays_its_22_horses_the_nov_30_week_seventy_percent_short';
  c_actor  constant uuid := '2d1cd6c3-5700-4af9-a271-d4863fdab20d';
  c_club   constant uuid := '2a1132b9-5ba2-42e6-9f01-30a7fcffebe3';
  c_order  constant timestamptz := '2026-12-17 19:10:28+00';
  c_weeks  constant date[] := ARRAY['2026-11-30']::date[];
  c_total  constant numeric := 2315.25;
  c_desc   constant text := 'Rakeback Back Pay At The Horse 70% Rate, Week Of Nov 30 To Dec 6';
  c_cases  constant jsonb := '[
    ["036f0b55-c601-4d09-982a-5294cf4ea15d", 64.28],
    ["2610f833-88cd-4a55-b255-75b75070b5da", 137.58],
    ["2de00543-57b1-425e-8ea0-66cb294c1de9", 79.75],
    ["2f957a53-4316-49a2-8ca3-efe437a315cb", 11.40],
    ["387b6e20-0019-429c-b8c1-e6bf5f8e7538", 266.51],
    ["476de23f-010f-4bd2-84d0-c0519f532dce", 5.20],
    ["61e51804-44c0-466d-a5d8-e9e5316f9f8c", 12.35],
    ["7e4ba828-ba3c-43ca-a9f7-8a697be64c15", 24.70],
    ["8703e327-5739-475e-b256-8eca013b9b7b", 3.68],
    ["890b3040-18ae-4cdf-a7c8-c2df3336765b", 22.91],
    ["8ac71583-0d59-47af-899e-b4cea19e1fc6", 15.96],
    ["8c3ac914-6aae-4937-b438-ba1def687aef", 35.28],
    ["92ecbaed-bdec-49ae-96db-90e3d61a8f7b", 49.56],
    ["93ecbb64-e602-47f1-a314-056504d6b3be", 357.33],
    ["99079d3e-4df5-411c-be9c-77878eebf5f9", 154.56],
    ["9ecd6262-2315-4bc6-a77c-d842033c08bd", 251.42],
    ["b1dd1863-7dab-47b5-b35e-548f951a7619", 10.56],
    ["d9025f02-260a-4c89-9311-e00b792d35c4", 210.96],
    ["de0fe8e7-d317-43b7-bd5f-82dbac01418a", 32.12],
    ["ed3f0662-8da7-4c24-b8d7-a1000d60cb1f", 262.14],
    ["edd28444-0a9a-4eb4-acb1-4136f6d71af2", 292.70],
    ["fc82ea80-c4cd-48d8-b8c5-43c01e38140c", 14.30]
  ]'::jsonb;
  v_probe  boolean := COALESCE(current_setting('ca.horse_seventy_nov30_probe', true), '') = 'on';
  v_users  uuid[];
  v_case   jsonb; v_user uuid; v_amount numeric; v_owed numeric; v_rows integer; v_name text;
  v_key    text; v_reason text; v_adj uuid; v_leg uuid; v_leg_ok boolean;
  v_wallet numeric; v_after numeric; v_bank numeric; v_bank_after numeric; v_bank_open numeric;
  v_paid   numeric := 0; v_receipts jsonb := '[]'::jsonb;
BEGIN
  SELECT array_agg((c->>0)::uuid ORDER BY c->>0) INTO v_users FROM jsonb_array_elements(c_cases) c;
  IF cardinality(v_users) <> 22 OR (SELECT count(DISTINCT u) FROM unnest(v_users) u) <> 22
     OR (SELECT sum((c->>1)::numeric) FROM jsonb_array_elements(c_cases) c) <> c_total THEN
    RAISE EXCEPTION 'the case list is not 22 horses totalling %', c_total;
  END IF;

  -- 1. The outcome is read, not assumed: the whole underpaid horse population
  --    of the week is exactly these 22, 22 paid rows, 2,315.25.
  IF (SELECT count(*) || ':' || count(DISTINCT pp.user_id) || ':' || sum(round(pp.user_rake_contribution * 0.70, 2) - pp.payout_amount)::numeric(14,2)
        FROM public.rakeback_period_payouts pp JOIN public.rakeback_periods rp ON rp.id = pp.rakeback_period_id
       WHERE pp.club_id = c_club AND rp.period_start::date = ANY (c_weeks) AND pp.user_id = ANY (v_users)
         AND pp.rakeback_pct < 70 AND pp.status = 'paid' AND rp.status = 'paid')
     IS DISTINCT FROM '22:22:2315.25'
     OR (SELECT count(*) FROM public.rakeback_period_payouts pp JOIN public.rakeback_periods rp ON rp.id = pp.rakeback_period_id
          JOIN public.profiles pr ON pr.id = pp.user_id
         WHERE pp.club_id = c_club AND rp.period_start::date = ANY (c_weeks) AND pr.is_horse IS TRUE AND pp.rakeback_pct < 70) <> 22 THEN
    RAISE EXCEPTION 'the Nov 30 week shortfall of the 22 horses no longer reads 22 rows, 2315.25, or other horses are short';
  END IF;

  -- 2. Nobody is paid twice: not by this file's keys or adjustments, and not
  --    by any other make-good that reached a horse after the order.
  IF EXISTS (SELECT 1 FROM public.ca_manual_adjustments WHERE decision_note = 'migration ' || c_mig)
     OR EXISTS (SELECT 1 FROM public.wallet_credit_idempotency
                 WHERE key = ANY (ARRAY(SELECT 'horse_seventy_backpay:20261130:' || u::text FROM unnest(v_users) u)))
     OR EXISTS (SELECT 1 FROM public.chip_ledger
                 WHERE idempotency_key = ANY (ARRAY(SELECT 'horse_seventy_backpay:20261130:' || u::text FROM unnest(v_users) u))) THEN
    RAISE EXCEPTION 'this Nov 30 week back pay already exists';
  END IF;
  IF EXISTS (SELECT 1 FROM public.chip_ledger l
              WHERE l.to_type = 'player_wallet' AND l.to_entity_id = ANY (v_users)
                AND l.category IN ('rakeback', 'settlement', 'adjustment')
                AND COALESCE(l.idempotency_key, '') NOT LIKE 'round3-period:%'
                AND l.created_at > c_order) THEN
    RAISE EXCEPTION 'a rakeback, settlement or adjustment credit already reached one of these horses after the order';
  END IF;

  SELECT chip_treasury INTO STRICT v_bank_open FROM public.clubs WHERE id = c_club FOR UPDATE;
  IF v_bank_open < c_total THEN RAISE EXCEPTION 'the Deep Stack Society bank holds % of %', v_bank_open, c_total; END IF;

  FOR v_case IN SELECT c FROM jsonb_array_elements(c_cases) c ORDER BY c->>0 LOOP
    v_user := (v_case->>0)::uuid; v_amount := (v_case->>1)::numeric;
    SELECT p.username INTO STRICT v_name FROM public.profiles p WHERE p.id = v_user AND p.is_horse IS TRUE;
    IF public.fn_player_home_club(v_user, NULL) IS DISTINCT FROM c_club THEN
      RAISE EXCEPTION 'horse % does not hold its home wallet in Deep Stack Society', v_name;
    END IF;
    SELECT count(*), sum(round(pp.user_rake_contribution * 0.70, 2) - pp.payout_amount) INTO v_rows, v_owed
      FROM public.rakeback_period_payouts pp JOIN public.rakeback_periods rp ON rp.id = pp.rakeback_period_id
     WHERE pp.club_id = c_club AND pp.user_id = v_user AND rp.period_start::date = ANY (c_weeks)
       AND pp.rakeback_pct < 70 AND pp.status = 'paid' AND rp.status = 'paid';
    IF v_rows <> 1 OR v_owed IS DISTINCT FROM v_amount THEN
      RAISE EXCEPTION 'horse % reads % rows owing %, listed %', v_name, v_rows, v_owed, v_amount;
    END IF;
    SELECT chip_balance INTO STRICT v_wallet FROM public.club_members
     WHERE club_id = c_club AND user_id = v_user AND status IN ('active', 'approved') FOR UPDATE;

    v_key := 'horse_seventy_backpay:20261130:' || v_user::text;
    v_reason := v_name || ' is one of the 22 Deep Stack Society horses (alejandrohar0d5, aviator, bountyhuntr, '
      || 'brickyard_benny, check_raise_charlie, emmahayd27, evelyn_richter, floaty_flo, fresnod, gary_pena, iso_ivan, '
      || 'jeremyrad686, modestokaren, normapapffe, oasis, oc_sophia, paul_avila, philippapro2cb, tango, torch, '
      || 'twincitycaro, valuebet_val) whose weekly rakeback for the week of Nov 30 to Dec 6 priced the rake they earned '
      || 'before the fix (20261202231328, effective 2026-12-03 04:12 UTC) at the volume ladder instead of the owner''s flat '
      || '70% horse rate. This credit is the difference to 70% on that week''s paid row, ' || v_amount::text
      || ' chips, paid from the Deep Stack Society club bank on the owner''s order of 2026-12-17 19:10 UTC. '
      || 'Decided under CLAUDE.md 10.9. Migration ' || c_mig;
    v_adj := public.fn_ca_adjustment_under_10_9(NULL, v_user, v_amount, v_reason, c_mig,
               'Claude on the owner''s order: horse 70% rakeback back pay, week of Nov 30 to Dec 6');

    PERFORM public.fn_ca_declare_ledger('settlement', 'club_treasury', c_club, NULL, v_key, ARRAY['clubs']);
    PERFORM set_config('app.ledger_correlation', v_adj::text, true);
    SELECT chip_treasury INTO STRICT v_bank FROM public.clubs WHERE id = c_club;
    UPDATE public.clubs SET chip_treasury = chip_treasury - v_amount, updated_at = now()
     WHERE id = c_club AND chip_treasury >= v_amount RETURNING chip_treasury INTO v_bank_after;
    IF v_bank_after IS NULL THEN RAISE EXCEPTION 'the club bank no longer holds % for %', v_amount, v_name; END IF;
    IF public.fn_credit_and_log(v_user, v_amount, v_key, 'settlement', c_desc, NULL) IS NOT TRUE THEN
      RAISE EXCEPTION 'the credit door did not pay %', v_name;
    END IF;
    PERFORM set_config('app.ledger_autoskip_clubs', '', true);
    PERFORM set_config('app.ledger_counterparty', '', true);
    PERFORM set_config('app.ledger_counterparty_entity', '', true);
    PERFORM set_config('app.ledger_counterparty_label', '', true);
    PERFORM set_config('app.ledger_category', '', true);
    PERFORM set_config('app.ledger_idempotency_key', '', true);
    PERFORM set_config('app.ledger_correlation', '', true);

    -- Post-image: one bank debit, one wallet credit, one journal leg, one receipt.
    SELECT chip_balance INTO STRICT v_after FROM public.club_members WHERE club_id = c_club AND user_id = v_user;
    IF round(v_after - v_wallet, 2) <> v_amount OR round(v_bank - v_bank_after, 2) <> v_amount THEN
      RAISE EXCEPTION 'conservation failed for %: wallet moved %, bank moved %', v_name, v_after - v_wallet, v_bank - v_bank_after;
    END IF;
    IF (SELECT count(*) FROM public.chip_ledger WHERE idempotency_key = v_key) <> 1 THEN
      RAISE EXCEPTION 'the credit to % wrote other than one journal leg', v_name;
    END IF;
    -- The leg is read by its key alone and its shape checked here. Read with
    -- the shape in the WHERE clause, production's planner walked the Deep
    -- Stack Society bank's whole outbound history instead of the key's unique
    -- index, and the first install was refused by the 10 s statement timeout
    -- at this line (2026-12-17 23:27 UTC, nothing paid).
    SELECT l.id,
           (l.amount = v_amount AND l.category = 'settlement'
            AND l.from_type = 'club_treasury' AND l.from_entity_id = c_club
            AND l.to_type = 'player_wallet' AND l.to_entity_id = v_user AND l.club_id = c_club)
      INTO STRICT v_leg, v_leg_ok
      FROM public.chip_ledger l WHERE l.idempotency_key = v_key;
    IF v_leg_ok IS NOT TRUE THEN
      RAISE EXCEPTION 'the journal leg for % is not one bank-to-wallet settlement of %', v_name, v_amount;
    END IF;
    IF (SELECT count(*) FROM public.wallet_credit_idempotency k
         WHERE k.key = v_key AND k.user_id = v_user AND k.amount = v_amount) <> 1 THEN
      RAISE EXCEPTION 'the idempotency receipt for % is missing', v_name;
    END IF;
    UPDATE public.ca_manual_adjustments SET status = 'settled' WHERE id = v_adj AND status = 'approved';
    IF NOT FOUND THEN RAISE EXCEPTION 'the adjustment for % did not settle', v_name; END IF;

    v_paid := v_paid + v_amount;
    v_receipts := v_receipts || jsonb_build_array(jsonb_build_object('user_id', v_user, 'username', v_name,
      'amount', v_amount, 'wallet_before', v_wallet, 'wallet_after', v_after, 'adjustment_id', v_adj, 'ledger_id', v_leg));
  END LOOP;

  IF v_paid <> c_total
     OR (SELECT chip_treasury FROM public.clubs WHERE id = c_club) <> v_bank_open - c_total
     OR (SELECT count(*) FROM public.ca_manual_adjustments WHERE decision_note = 'migration ' || c_mig AND status = 'settled') <> 22 THEN
    RAISE EXCEPTION 'settlement total failed: paid %, bank % to %', v_paid, v_bank_open,
      (SELECT chip_treasury FROM public.clubs WHERE id = c_club);
  END IF;

  INSERT INTO public.financial_alerts(severity, source, message, context, resolved, resolved_at, resolved_by, resolution)
  VALUES ('warning', 'horse_seventy_backpay',
    'Deep Stack Society Horses Paid Their 70% Rakeback Back Pay For The Week Of Nov 30',
    jsonb_build_object('migration', c_mig, 'club_id', c_club, 'weeks', to_jsonb(c_weeks), 'horses', 22,
      'payout_rows', 22, 'total', c_total, 'bank_before', v_bank_open, 'bank_after', v_bank_open - c_total,
      'owner_order_at', c_order, 'root_fix', '20261202231328', 'receipts', v_receipts),
    true, now(), c_actor,
    'The 22 Deep Stack Society horses were paid the volume ladder instead of the flat 70% horse rate on the rake they '
    || 'earned in the week of Nov 30 before the fix. Each was credited the difference from the club bank on the owner''s '
    || 'order; 2,315.25 in all. The member-row fallback that caused it is fixed by 20261202231328. Migration ' || c_mig);

  -- The deferred conservation checks run at COMMIT. They are forced early only
  -- in a probe (forcing them in the install trips the applier's own claim check).
  IF v_probe THEN
    SET CONSTRAINTS ALL IMMEDIATE;
    RAISE EXCEPTION 'PROBE OK (rolled back): 22 horses paid %, bank % -> %', v_paid, v_bank_open, v_bank_open - c_total;
  END IF;
END
$settle$;

COMMIT;

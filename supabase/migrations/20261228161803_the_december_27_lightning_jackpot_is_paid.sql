-- THE DECEMBER 27 LIGHTNING JACKPOT IS PAID (2026-12-28). 700.00 chips, six players.
--
-- Hand 63629027 (NLH 0.50/1.00 Lightning, 2026-12-28 03:59 UTC): aces full
-- beaten by four of a kind, a mini jackpot of the small tier. The payout waited
-- for the 22:00 Chicago cutover, as it should. Every retry was then refused:
-- it asked who sat at the host table now, and tried to add chips to a seat the
-- player's next Lightning hand was holding. After 25 tries it was never asked
-- again. No chip moved and no payout row exists.
--
-- The causes are fixed by 20261228141801 (#14888: a Lightning seat is never
-- credited, the wallet is) and #14890 (a claim is never given up). The engine
-- that carries #14890 is not out yet, so the claim is settled here, under
-- CLAUDE.md 10.9, through the platform's own door with the claim's own
-- parameters. That door is idempotent on pool, table and hand: an engine that
-- asks later is answered "already paid".
--
-- groveellsworth 350.00, rowanellsworth 175.00, and 43.75 each to acehighjack,
-- jaspergalloway, mia_dahlstr_m and slatebellamy, each to the club wallet, out
-- of the Midway Union jackpot reserve. Run on production in one self-aborting
-- transaction before this file was written: those amounts, wallets up 700.00,
-- pool down 700.00, nothing parked, both alerts closed.
--
-- @already-made-whole-guard: refuses if this hand has a payout row, or if any of the six received an adjustment credit after the hand.
-- @rehearsal-schema-only-exempt: pays live players from a live claim and pool; a schema-only restore holds neither, so the claim read refuses by design.
-- @live-proof: (SELECT count(*) || ':' || sum(r.amount)::numeric(12,2) FROM public.bbj_payout_recipients r JOIN public.bbj_payouts p ON p.id = r.payout_id WHERE p.table_id = '019b8da5-b177-4c10-94ec-49830d76d46c' AND p.hand_number = 63629027) = '6:700.00'

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $settle$
DECLARE
  c_claim constant uuid := 'f7ff3d42-a66c-446d-b343-d6b13ff3a0ac';
  c_pool  constant uuid := 'f9806a7f-e7a2-47d2-a676-36336e3a5337';
  c_ref   constant text := 'migration 20261228161803_the_december_27_lightning_jackpot_is_paid';
  c public.pending_fee_distributions;
  r record;
  v jsonb;
  v_ids uuid[];
  v_pool numeric; v_pool_after numeric; v_wallets numeric; v_wallets_after numeric;
  v_shares text;
BEGIN
  SELECT * INTO c FROM public.pending_fee_distributions
   WHERE id = c_claim AND kind = 'bbj_payout' AND resolved_at IS NULL
     AND table_id = '019b8da5-b177-4c10-94ec-49830d76d46c' AND hand_number = 63629027
     FOR UPDATE;
  IF NOT FOUND THEN
    -- The engine that carries #14890 asked first and paid it: nothing is owed.
    IF (SELECT count(*) || ':' || sum(x.amount)::numeric(12,2) FROM public.bbj_payout_recipients x
          JOIN public.bbj_payouts p ON p.id = x.payout_id
         WHERE p.table_id = '019b8da5-b177-4c10-94ec-49830d76d46c' AND p.hand_number = 63629027)
         IS DISTINCT FROM '6:700.00' THEN
      RAISE EXCEPTION 'the claim is closed and the six players are not paid: read the hand again';
    END IF;
    IF EXISTS (SELECT 1 FROM public.ca_drift_incidents
                WHERE id = '80319638-3999-4141-bacc-8440f5df98f5' AND resolved_at IS NULL) THEN
      PERFORM public.fn_ca_incident_action('80319638-3999-4141-bacc-8440f5df98f5', 'resolve',
        'The engine paid the 700.00 mini jackpot of hand 63629027 to its six players.', NULL,
        'The retry asked who sat at the host table now instead of using the claim, and gave up after 25 tries. Fixed by #14888 and #14890.',
        c_ref);
    END IF;
    RETURN;
  END IF;
  IF (SELECT pool_id FROM public.bbj_contributions WHERE table_id = c.table_id AND hand_number = c.hand_number)
       IS DISTINCT FROM c_pool THEN
    RAISE EXCEPTION 'the hand did not bank its drop into the pool that was read';
  END IF;
  v_ids := ARRAY(SELECT x::uuid FROM jsonb_array_elements_text(c.contributions->'dealtInPlayerIds') x);
  IF EXISTS (SELECT 1 FROM public.bbj_payouts WHERE table_id = c.table_id AND hand_number = c.hand_number)
     OR EXISTS (SELECT 1 FROM public.chip_ledger l
                 WHERE l.to_type = 'player_wallet' AND l.to_entity_id = ANY (v_ids)
                   AND l.category = 'adjustment' AND l.created_at > c.created_at) THEN
    RAISE EXCEPTION 'this jackpot, or a make-good for it, was already paid';
  END IF;

  SELECT backup_balance INTO STRICT v_pool FROM public.bbj_pools WHERE id = c_pool FOR UPDATE;
  SELECT sum(chip_balance) INTO v_wallets FROM public.club_members WHERE user_id = ANY (v_ids);

  SELECT * INTO STRICT r FROM public.fn_bbj_mini_payout(c_pool, c.table_id, c.hand_number,
    c.contributions->>'tierId', (c.contributions->>'loserUserId')::uuid,
    (c.contributions->>'winnerUserId')::uuid, v_ids, ARRAY[]::uuid[], c.contributions->'metadata');

  SELECT backup_balance INTO STRICT v_pool_after FROM public.bbj_pools WHERE id = c_pool;
  SELECT sum(chip_balance) INTO v_wallets_after FROM public.club_members WHERE user_id = ANY (v_ids);
  SELECT string_agg(x.amount::numeric(12,2)::text, ',' ORDER BY x.amount DESC) INTO v_shares
    FROM public.bbj_payout_recipients x WHERE x.payout_id = r.payout_id;
  IF r.applied IS NOT TRUE OR r.total_payout <> 700.00
     OR v_shares IS DISTINCT FROM '350.00,175.00,43.75,43.75,43.75,43.75'
     OR v_pool - v_pool_after <> 700.00 OR v_wallets_after - v_wallets <> 700.00
     OR EXISTS (SELECT 1 FROM public.bbj_unclaimed_shares WHERE payout_id = r.payout_id) THEN
    RAISE EXCEPTION 'the payout is not the one that was read: % shares %', to_jsonb(r), v_shares;
  END IF;

  UPDATE public.pending_fee_distributions
     SET resolved_at = now(), last_attempt_at = now(), last_error = 'paid 700.00 to 6 recipients by ' || c_ref
   WHERE id = c_claim;

  v := public.fn_ca_incident_action('80319638-3999-4141-bacc-8440f5df98f5', 'resolve',
    'The 700.00 mini jackpot of hand 63629027 is paid to its six players.', NULL,
    'The retry asked who sat at the host table now instead of using the claim, and gave up after 25 tries. Fixed by #14888 and #14890.',
    c_ref);
  IF v->>'ok' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'the incident did not close: %', v; END IF;
  IF EXISTS (SELECT 1 FROM public.financial_alerts WHERE resolved_at IS NULL
              AND id IN ('9eae1e74-ec8a-47d6-9868-430c122f7550', '7b2017ca-0bb4-4658-903e-f27fe8081d13')) THEN
    RAISE EXCEPTION 'the two alerts of this claim are still open';
  END IF;
END
$settle$;

COMMIT;

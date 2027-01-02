-- 20270102142101_former_agents_hold_their_own_chips_again_five_of_five.sql
--
-- THIRTEEN OF THE SIXTY FIVE FORMER AGENTS GET THEIR OWN CHIPS BACK: 6,808.33. FILE FIVE OF FIVE.
--
-- AUTHORITY. CLAUDE.md 10.9.
--
-- WHAT HAPPENED, and the cause, are told in 20270102113002, which was to return all 65 balances, 46,179.32, in one
-- transaction. Production refused it twice at its own 8 seconds, on January 2 at 7:42 and 8:16 AM Central, and nothing moved.
-- The first time the question whether somebody had already been made whole was too slow. The second time the 65
-- movements were: each writes the ledger and runs every check of it. So they are installed thirteen at a time. The
-- five files carry the same 65 people, amounts and keys: 9,171.54 + 19,370.15 + 3,858.06 + 6,971.24 + 6,808.33 = 46,179.32.
--
-- WHO GETS WHAT. Each receives the whole balance of their own agent wallet in their own player wallet in the same
-- club, and nothing else changes:
--   * KINGS CLUB (1 person, 251.91):
--     Lucky 251.91.
--   * The Felt Society (12 people, 6,556.42):
--     BBSNIPER 5493.37, Mr Wade 17.56, xmachine 157.55, the_outlaw 47.44, OldKurt 31.28, Mr Drew 100.75,
--     the_sixes 69.72, b.rossi89 120.34, rhale 70.62, AuntieRosa 71.97, j.petrov95 129.29, shortdealer 246.53.
-- Nobody else is owed anything by this, no club, union or agent pays anything, and no chip is made.
--
-- ALREADY MADE WHOLE. Read on production on 2027-01-02, 7:49 to 7:51 AM Central, for all 65 over every ledger row since the
-- last commission reached one of these wallets (2026-11-02 18:23:37 UTC): 27,853 rows to them and 73,032 from them.
-- Nothing entered or left an agent wallet, and no correction, adjustment, commission, agent send or credit of the
-- same amount reached a player wallet. The ledger refuses every change and every delete, so that answer stands.
-- The install reads what was written after row 38150000 (12:32 AM Central that day, hours before that read).
--
-- PROOF. All five blocks run with production's own functions and deferred ledger checks in a rehearsal copy, and are
-- undone there: scripts/dev/rehearsals/former_agents_hold_their_own_chips_again_in_five.verify.sql.
--
-- @already-made-whole-guard: refuses if anything entered or left one of these agent wallets, or a correction, adjustment, commission, agent send or a credit of the same amount reached its owner, after the last commission of November 2, 2026.
-- @rehearsal-schema-only-exempt: moves the live balances of 13 named wallets; a schema-only restore holds none of them, so the row check refuses by design.
-- @live-proof: (SELECT count(*) || ':' || sum(l.amount)::numeric(12,2) FROM public.chip_ledger l WHERE l.idempotency_key IN ('former-agent-wallet:stranded-20270102:a0000000-0000-0000-0000-000000000001:bf3263c5-bb5c-4858-9c41-a94afbadcf4e', 'former-agent-wallet:stranded-20270102:a0000000-0000-0000-0000-000000000001:c0129701-3117-4d31-a342-59bf5d2d31e2', 'former-agent-wallet:stranded-20270102:a0000000-0000-0000-0000-000000000001:ca905025-0dfc-4353-ac1e-444ce5763c83', 'former-agent-wallet:stranded-20270102:a0000000-0000-0000-0000-000000000001:cb50fee0-a87b-4ac8-a6fe-8e665c5ddd8c', 'former-agent-wallet:stranded-20270102:a0000000-0000-0000-0000-000000000001:cba6d788-80d9-43e3-a151-005e76b32701', 'former-agent-wallet:stranded-20270102:a0000000-0000-0000-0000-000000000001:d1187172-6cd3-477a-b035-bbb677d0a62f', 'former-agent-wallet:stranded-20270102:a0000000-0000-0000-0000-000000000001:d69e25e8-c1a7-4c38-8a7e-30784cba86c3', 'former-agent-wallet:stranded-20270102:a0000000-0000-0000-0000-000000000001:db695c4b-1034-4201-afc4-a12af4d1f0f9', 'former-agent-wallet:stranded-20270102:a0000000-0000-0000-0000-000000000001:e7925474-ad31-4cfb-826b-010039bcff3d', 'former-agent-wallet:stranded-20270102:a0000000-0000-0000-0000-000000000001:ea9d8824-5c38-40d4-894d-c1f2398b3a32', 'former-agent-wallet:stranded-20270102:a0000000-0000-0000-0000-000000000001:f8058099-1f42-4de5-ba90-a27dde896f4a', 'former-agent-wallet:stranded-20270102:a0000000-0000-0000-0000-000000000001:f829c7e3-85e1-4f7b-83d8-7f7b2e11d2ee', 'former-agent-wallet:stranded-20270102:a41434bb-8d0c-400a-8f0d-e8b3d65afed4:388dc5ea-0e9f-4a49-865f-d14737f58713') AND l.from_type = 'agent_wallet' AND l.to_type = 'player_wallet' AND l.from_entity_id = l.to_entity_id) = '13:6808.33'

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $settle$
DECLARE
  c_total constant numeric := 6808.33;
  -- Every ledger row up to this number was read for all 13 before this was written (see the header).
  c_read  constant bigint := 38150000;
  c_cases constant jsonb := '[
    ["a0000000-0000-0000-0000-000000000001", "bf3263c5-bb5c-4858-9c41-a94afbadcf4e", 5493.37],
    ["a0000000-0000-0000-0000-000000000001", "c0129701-3117-4d31-a342-59bf5d2d31e2", 17.56],
    ["a0000000-0000-0000-0000-000000000001", "ca905025-0dfc-4353-ac1e-444ce5763c83", 157.55],
    ["a0000000-0000-0000-0000-000000000001", "cb50fee0-a87b-4ac8-a6fe-8e665c5ddd8c", 47.44],
    ["a0000000-0000-0000-0000-000000000001", "cba6d788-80d9-43e3-a151-005e76b32701", 31.28],
    ["a0000000-0000-0000-0000-000000000001", "d1187172-6cd3-477a-b035-bbb677d0a62f", 100.75],
    ["a0000000-0000-0000-0000-000000000001", "d69e25e8-c1a7-4c38-8a7e-30784cba86c3", 69.72],
    ["a0000000-0000-0000-0000-000000000001", "db695c4b-1034-4201-afc4-a12af4d1f0f9", 120.34],
    ["a0000000-0000-0000-0000-000000000001", "e7925474-ad31-4cfb-826b-010039bcff3d", 70.62],
    ["a0000000-0000-0000-0000-000000000001", "ea9d8824-5c38-40d4-894d-c1f2398b3a32", 71.97],
    ["a0000000-0000-0000-0000-000000000001", "f8058099-1f42-4de5-ba90-a27dde896f4a", 129.29],
    ["a0000000-0000-0000-0000-000000000001", "f829c7e3-85e1-4f7b-83d8-7f7b2e11d2ee", 246.53],
    ["a41434bb-8d0c-400a-8f0d-e8b3d65afed4", "388dc5ea-0e9f-4a49-865f-d14737f58713", 251.91]
  ]'::jsonb;
  v_probe boolean := COALESCE(current_setting('ca.former_agent_wallet_probe', true), '') = 'on';
  v_case jsonb; v_club uuid; v_user uuid; v_amount numeric; v_wallet numeric; v_after numeric; v_moved numeric;
  v_left boolean;
  v_paid numeric := 0; v_people integer := 0;
BEGIN
  IF (SELECT count(DISTINCT (c->>0) || (c->>1)) || ':' || sum((c->>2)::numeric) FROM jsonb_array_elements(c_cases) c)
     IS DISTINCT FROM '13:6808.33' THEN
    RAISE EXCEPTION 'the list is not 13 wallets totalling %', c_total;
  END IF;

  FOR v_case IN SELECT c FROM jsonb_array_elements(c_cases) c ORDER BY c->>0, c->>1 LOOP
    v_club := (v_case->>0)::uuid; v_user := (v_case->>1)::uuid; v_amount := (v_case->>2)::numeric;

    -- 1. It is still what was read: a player here, no longer an agent, holding exactly this and owing nothing.
    PERFORM 1 FROM public.club_members m JOIN public.agents a ON a.club_id = m.club_id AND a.user_id = m.user_id
     WHERE m.club_id = v_club AND m.user_id = v_user AND m.role = 'player' AND m.membership_lifecycle_status = 'active'
       AND a.status = 'suspended' AND a.agent_wallet_balance = v_amount
       AND COALESCE(a.promo_wallet_balance, 0) = 0 AND COALESCE(a.credit_used, 0) = 0
     FOR NO KEY UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'member % no longer holds % as a former agent', v_user, v_amount; END IF;
  END LOOP;

  -- 2. Nobody is paid twice: nothing entered or left one of these wallets since, and nobody made it good by hand.
  -- All 13 are locked now, so nothing can reach them between this read and the movement. One read of the rows
  -- written since, by their number, which only the ledger itself gives out.
  WITH since AS MATERIALIZED (
    SELECT l.club_id, l.from_type, l.from_entity_id, l.to_type, l.to_entity_id, l.category, l.amount
      FROM public.chip_ledger l
     WHERE l.chain_seq > c_read
       AND (l.from_type = 'agent_wallet' OR l.to_type = 'agent_wallet' OR (l.to_type = 'player_wallet' AND l.category IN
         ('adjustment', 'correction', 'commission', 'agent_send', 'club_bank_send', 'settlement', 'treasury_transfer', 'promo_send', 'transfer')))
  ), people AS MATERIALIZED (
    SELECT (c->>0)::uuid AS club_id, (c->>1)::uuid AS user_id, (c->>2)::numeric AS amount FROM jsonb_array_elements(c_cases) c
  )
  SELECT p.user_id, l.from_type = 'agent_wallet' AND l.from_entity_id = p.user_id INTO v_user, v_left
    FROM since l JOIN people p ON p.club_id = l.club_id
   WHERE (l.from_type = 'agent_wallet' AND l.from_entity_id = p.user_id)
      OR (l.to_entity_id = p.user_id AND (l.to_type = 'agent_wallet'
        OR (l.to_type = 'player_wallet' AND (l.category IN ('adjustment', 'correction', 'commission', 'agent_send') OR l.amount = p.amount))))
   LIMIT 1;
  IF FOUND AND v_left THEN
    RAISE EXCEPTION 'chips left the agent wallet of member % after the list was read', v_user;
  ELSIF FOUND THEN
    RAISE EXCEPTION 'a credit that may already have made member % whole was found', v_user;
  END IF;

  FOR v_case IN SELECT c FROM jsonb_array_elements(c_cases) c ORDER BY c->>0, c->>1 LOOP
    v_club := (v_case->>0)::uuid; v_user := (v_case->>1)::uuid; v_amount := (v_case->>2)::numeric;
    SELECT m.chip_balance INTO STRICT v_wallet FROM public.club_members m WHERE m.club_id = v_club AND m.user_id = v_user;

    -- 3. The same movement the weekly payout makes (20270102111433), once under this key.
    v_moved := smarter_private.former_agent_wallet_to_player(v_club, v_user, 'stranded-20270102',
      'Weekly Agent Rakeback Moved To Your Player Wallet');
    SELECT m.chip_balance INTO STRICT v_after FROM public.club_members m WHERE m.club_id = v_club AND m.user_id = v_user;
    IF v_moved IS DISTINCT FROM v_amount OR v_after - v_wallet IS DISTINCT FROM v_amount
       OR (SELECT a.agent_wallet_balance FROM public.agents a WHERE a.club_id = v_club AND a.user_id = v_user) IS DISTINCT FROM 0::numeric THEN
      RAISE EXCEPTION 'member % was to receive % and received %', v_user, v_amount, v_after - v_wallet;
    END IF;
    v_paid := v_paid + v_moved; v_people := v_people + 1;
  END LOOP;
  IF v_people <> 13 OR v_paid <> c_total THEN
    RAISE EXCEPTION 'the total failed: % people, % chips', v_people, v_paid;
  END IF;

  -- The deferred ledger checks run at COMMIT; they are forced early only in a rehearsal.
  IF v_probe THEN
    SET CONSTRAINTS ALL IMMEDIATE;
    RAISE EXCEPTION 'PROBE OK (rolled back): % people, % chips', v_people, v_paid;
  END IF;
END
$settle$;

COMMIT;

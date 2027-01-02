-- 20270102142054_former_agents_hold_their_own_chips_again_one_of_five.sql
--
-- THIRTEEN OF THE SIXTY FIVE FORMER AGENTS GET THEIR OWN CHIPS BACK: 9,171.54. FILE ONE OF FIVE.
--
-- AUTHORITY. CLAUDE.md 10.9.
--
-- WHAT HAPPENED, read from chip_ledger on 2027-01-02. 65 people were agents in October 2026 and were made players before
-- the payout of the weeks they had worked (October 19 in The Felt Society and Deep Stack Society, October 30 in KINGS
-- CLUB). The commission they had earned was paid afterwards, on October 27 and 28 and November 2, into their agent
-- wallets, and it paid the players who had been under them. What is left is theirs, 46,179.32 in all, and a player has
-- no agent wallet on any screen, so none of them could use it. The cause is fixed in 20270102111433: the weekly payout
-- now moves what a former agent is left with itself, through the function these files call.
--
-- WHY FIVE FILES. One file, 20270102113002, was to return all 65 balances in one transaction. Production refused it at its
-- own 8 seconds every time it was sent on January 2, first at 7:42 and last at 8:29 AM Central, and nothing moved. The
-- first time the question whether somebody had already been made whole was too slow. After that the movements were:
-- each one adds up the person's promo fees again, 0.03 to 0.6 seconds. It was taken off main because a merged file that
-- cannot install holds every newer one, and nothing was ever recorded under its version. Git keeps it at commit
-- 01b0b7399f2f673476051fc62b55b03ac7dba169. The five files carry the same 65 people, amounts and keys:
-- 9,171.54 + 19,370.15 + 3,858.06 + 6,971.24 + 6,808.33 = 46,179.32.
--
-- WHO GETS WHAT. Each receives the whole balance of their own agent wallet in their own player wallet in the same
-- club, and nothing else changes:
--   * Deep Stack Society (13 people, 9,171.54):
--     rosanguyen 207.22, b.rossi86 1177.55, goat_01 1461.46, jam111 178.78, rocketsHawk 162.07, xrungood 96.32,
--     Snap Bob 237.55, xbutton 1158.37, RexCIN 1363.37, LojackNit22 280.06, Will 69.20, LilEarl 1316.93,
--     the_shark 1462.66.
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
-- @live-proof: (SELECT count(*) || ':' || sum(l.amount)::numeric(12,2) FROM public.chip_ledger l WHERE l.idempotency_key IN ('former-agent-wallet:stranded-20270102:2a1132b9-5ba2-42e6-9f01-30a7fcffebe3:01bd8786-371e-4ba2-85d6-baab469bba07', 'former-agent-wallet:stranded-20270102:2a1132b9-5ba2-42e6-9f01-30a7fcffebe3:0362d601-667c-4301-b3a0-e371615a2bc3', 'former-agent-wallet:stranded-20270102:2a1132b9-5ba2-42e6-9f01-30a7fcffebe3:060c946d-db8d-4d27-b1ec-a203435764f1', 'former-agent-wallet:stranded-20270102:2a1132b9-5ba2-42e6-9f01-30a7fcffebe3:19ab1b66-ddba-4b06-bea0-f55c9a3100c7', 'former-agent-wallet:stranded-20270102:2a1132b9-5ba2-42e6-9f01-30a7fcffebe3:1c1c117c-bf60-4282-810c-0658f2528e11', 'former-agent-wallet:stranded-20270102:2a1132b9-5ba2-42e6-9f01-30a7fcffebe3:29c910f7-50f6-440a-b841-711b066b0d0a', 'former-agent-wallet:stranded-20270102:2a1132b9-5ba2-42e6-9f01-30a7fcffebe3:2db815f9-4302-40c8-b2e3-4bb992e1cff2', 'former-agent-wallet:stranded-20270102:2a1132b9-5ba2-42e6-9f01-30a7fcffebe3:39c80529-9a09-4ac9-8e64-9f55dff498d4', 'former-agent-wallet:stranded-20270102:2a1132b9-5ba2-42e6-9f01-30a7fcffebe3:551eef11-d58e-4d80-921b-3240252f2865', 'former-agent-wallet:stranded-20270102:2a1132b9-5ba2-42e6-9f01-30a7fcffebe3:55b1db30-81b5-4a80-bb8f-e38ba46d5563', 'former-agent-wallet:stranded-20270102:2a1132b9-5ba2-42e6-9f01-30a7fcffebe3:5bb4ca99-bee2-4bc2-ae7c-4d8b9a4d960c', 'former-agent-wallet:stranded-20270102:2a1132b9-5ba2-42e6-9f01-30a7fcffebe3:5c3c64a2-4459-44a2-9381-e73a4cd5d0c5', 'former-agent-wallet:stranded-20270102:2a1132b9-5ba2-42e6-9f01-30a7fcffebe3:5dcd833e-240f-4a62-bbf9-2dcb69dcb465') AND l.from_type = 'agent_wallet' AND l.to_type = 'player_wallet' AND l.from_entity_id = l.to_entity_id) = '13:9171.54'

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $settle$
DECLARE
  c_total constant numeric := 9171.54;
  -- Every ledger row up to this number was read for all 13 before this was written (see the header).
  c_read  constant bigint := 38150000;
  c_cases constant jsonb := '[
    ["2a1132b9-5ba2-42e6-9f01-30a7fcffebe3", "01bd8786-371e-4ba2-85d6-baab469bba07", 207.22],
    ["2a1132b9-5ba2-42e6-9f01-30a7fcffebe3", "0362d601-667c-4301-b3a0-e371615a2bc3", 1177.55],
    ["2a1132b9-5ba2-42e6-9f01-30a7fcffebe3", "060c946d-db8d-4d27-b1ec-a203435764f1", 1461.46],
    ["2a1132b9-5ba2-42e6-9f01-30a7fcffebe3", "19ab1b66-ddba-4b06-bea0-f55c9a3100c7", 178.78],
    ["2a1132b9-5ba2-42e6-9f01-30a7fcffebe3", "1c1c117c-bf60-4282-810c-0658f2528e11", 162.07],
    ["2a1132b9-5ba2-42e6-9f01-30a7fcffebe3", "29c910f7-50f6-440a-b841-711b066b0d0a", 96.32],
    ["2a1132b9-5ba2-42e6-9f01-30a7fcffebe3", "2db815f9-4302-40c8-b2e3-4bb992e1cff2", 237.55],
    ["2a1132b9-5ba2-42e6-9f01-30a7fcffebe3", "39c80529-9a09-4ac9-8e64-9f55dff498d4", 1158.37],
    ["2a1132b9-5ba2-42e6-9f01-30a7fcffebe3", "551eef11-d58e-4d80-921b-3240252f2865", 1363.37],
    ["2a1132b9-5ba2-42e6-9f01-30a7fcffebe3", "55b1db30-81b5-4a80-bb8f-e38ba46d5563", 280.06],
    ["2a1132b9-5ba2-42e6-9f01-30a7fcffebe3", "5bb4ca99-bee2-4bc2-ae7c-4d8b9a4d960c", 69.20],
    ["2a1132b9-5ba2-42e6-9f01-30a7fcffebe3", "5c3c64a2-4459-44a2-9381-e73a4cd5d0c5", 1316.93],
    ["2a1132b9-5ba2-42e6-9f01-30a7fcffebe3", "5dcd833e-240f-4a62-bbf9-2dcb69dcb465", 1462.66]
  ]'::jsonb;
  v_probe boolean := COALESCE(current_setting('ca.former_agent_wallet_probe', true), '') = 'on';
  v_case jsonb; v_club uuid; v_user uuid; v_amount numeric; v_wallet numeric; v_after numeric; v_moved numeric;
  v_left boolean;
  v_paid numeric := 0; v_people integer := 0;
BEGIN
  IF (SELECT count(DISTINCT (c->>0) || (c->>1)) || ':' || sum((c->>2)::numeric) FROM jsonb_array_elements(c_cases) c)
     IS DISTINCT FROM '13:9171.54' THEN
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

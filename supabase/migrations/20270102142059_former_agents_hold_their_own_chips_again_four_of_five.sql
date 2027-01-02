-- 20270102142059_former_agents_hold_their_own_chips_again_four_of_five.sql
--
-- THIRTEEN OF THE SIXTY FIVE FORMER AGENTS GET THEIR OWN CHIPS BACK: 6,971.24. FILE FOUR OF FIVE.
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
--   * The Felt Society (13 people, 6,971.24):
--     EddieRVA 67.12, RakeBull 87.62, MamaOwen 35.34, ghostt 40.50, Papa Rachel 725.59, the_kicker 5128.76,
--     EarlI 351.30, zoe1980 116.26, Allin44 73.61, TPAMaya 44.67, cobalt55 94.38, tr3youtlaw 51.58,
--     Suited Drew 154.51.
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
-- @live-proof: (SELECT count(*) || ':' || sum(l.amount)::numeric(12,2) FROM public.chip_ledger l WHERE l.idempotency_key IN ('former-agent-wallet:stranded-20270102:a0000000-0000-0000-0000-000000000001:4358b50c-cc20-4e2a-a725-3ecc18e52fde', 'former-agent-wallet:stranded-20270102:a0000000-0000-0000-0000-000000000001:4845cbbb-a29c-4b34-8fbe-b8658bd6c16c', 'former-agent-wallet:stranded-20270102:a0000000-0000-0000-0000-000000000001:58bf72d7-7815-46f1-8fb0-91b2bf565a3a', 'former-agent-wallet:stranded-20270102:a0000000-0000-0000-0000-000000000001:5bbd93d5-5d24-4c3c-90f6-0f13f007b238', 'former-agent-wallet:stranded-20270102:a0000000-0000-0000-0000-000000000001:7f2fcb20-a23c-4003-b2de-f23c01460d71', 'former-agent-wallet:stranded-20270102:a0000000-0000-0000-0000-000000000001:89a23158-4840-4e26-b9b6-d837eca341ad', 'former-agent-wallet:stranded-20270102:a0000000-0000-0000-0000-000000000001:9b2787f1-04a4-4d6c-a437-c387fae89627', 'former-agent-wallet:stranded-20270102:a0000000-0000-0000-0000-000000000001:aba9beb0-16b9-420a-8247-f5ceabe76b47', 'former-agent-wallet:stranded-20270102:a0000000-0000-0000-0000-000000000001:ac61ed82-19cf-41b9-a65e-cfd099da1ecf', 'former-agent-wallet:stranded-20270102:a0000000-0000-0000-0000-000000000001:b4cd2cf5-7b88-4383-9b3c-d1cc231828e7', 'former-agent-wallet:stranded-20270102:a0000000-0000-0000-0000-000000000001:b5e78a91-cc79-4fb0-989d-b47da1363a33', 'former-agent-wallet:stranded-20270102:a0000000-0000-0000-0000-000000000001:b6d34da3-9b2d-40b9-9dc3-8a46b74e651f', 'former-agent-wallet:stranded-20270102:a0000000-0000-0000-0000-000000000001:be61d864-3269-46de-976b-06871c6ce271') AND l.from_type = 'agent_wallet' AND l.to_type = 'player_wallet' AND l.from_entity_id = l.to_entity_id) = '13:6971.24'

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $settle$
DECLARE
  c_total constant numeric := 6971.24;
  -- Every ledger row up to this number was read for all 13 before this was written (see the header).
  c_read  constant bigint := 38150000;
  c_cases constant jsonb := '[
    ["a0000000-0000-0000-0000-000000000001", "4358b50c-cc20-4e2a-a725-3ecc18e52fde", 67.12],
    ["a0000000-0000-0000-0000-000000000001", "4845cbbb-a29c-4b34-8fbe-b8658bd6c16c", 87.62],
    ["a0000000-0000-0000-0000-000000000001", "58bf72d7-7815-46f1-8fb0-91b2bf565a3a", 35.34],
    ["a0000000-0000-0000-0000-000000000001", "5bbd93d5-5d24-4c3c-90f6-0f13f007b238", 40.50],
    ["a0000000-0000-0000-0000-000000000001", "7f2fcb20-a23c-4003-b2de-f23c01460d71", 725.59],
    ["a0000000-0000-0000-0000-000000000001", "89a23158-4840-4e26-b9b6-d837eca341ad", 5128.76],
    ["a0000000-0000-0000-0000-000000000001", "9b2787f1-04a4-4d6c-a437-c387fae89627", 351.30],
    ["a0000000-0000-0000-0000-000000000001", "aba9beb0-16b9-420a-8247-f5ceabe76b47", 116.26],
    ["a0000000-0000-0000-0000-000000000001", "ac61ed82-19cf-41b9-a65e-cfd099da1ecf", 73.61],
    ["a0000000-0000-0000-0000-000000000001", "b4cd2cf5-7b88-4383-9b3c-d1cc231828e7", 44.67],
    ["a0000000-0000-0000-0000-000000000001", "b5e78a91-cc79-4fb0-989d-b47da1363a33", 94.38],
    ["a0000000-0000-0000-0000-000000000001", "b6d34da3-9b2d-40b9-9dc3-8a46b74e651f", 51.58],
    ["a0000000-0000-0000-0000-000000000001", "be61d864-3269-46de-976b-06871c6ce271", 154.51]
  ]'::jsonb;
  v_probe boolean := COALESCE(current_setting('ca.former_agent_wallet_probe', true), '') = 'on';
  v_case jsonb; v_club uuid; v_user uuid; v_amount numeric; v_wallet numeric; v_after numeric; v_moved numeric;
  v_left boolean;
  v_paid numeric := 0; v_people integer := 0;
BEGIN
  IF (SELECT count(DISTINCT (c->>0) || (c->>1)) || ':' || sum((c->>2)::numeric) FROM jsonb_array_elements(c_cases) c)
     IS DISTINCT FROM '13:6971.24' THEN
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

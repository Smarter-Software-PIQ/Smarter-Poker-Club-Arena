-- SUPERSEDED BY 20270102142054
-- and 20270102142056, 20270102142057, 20270102142059 and 20270102142101: the same 65 people, amounts and keys, thirteen to a file.
-- THIS FILE MUST NEVER RUN. Production refused it twice at its own 8 seconds and nothing moved.
--
-- 20270102113002_sixty_five_former_agents_hold_their_own_chips_again.sql
--
-- SIXTY FIVE PEOPLE HOLD 46,179.32 CHIPS IN A WALLET THEY CANNOT OPEN. THEY GET THEIR OWN CHIPS BACK.
--
-- AUTHORITY. CLAUDE.md 10.9.
--
-- WHAT HAPPENED, read from chip_ledger on 2027-01-02. These people were agents in October 2026 and were made
-- players before the payout of the weeks they had worked (October 19 in The Felt Society and Deep Stack Society,
-- October 30 in KINGS CLUB). Their wallets were empty then. The commission they had earned was paid afterwards, on
-- October 27 and 28 and November 2, into their agent wallets, and it paid the players who had been under them. What
-- is left is theirs. A player has no agent wallet on any screen, so none of them could use it. For every one of the
-- 65, what came into the agent wallet less what left it since October 20 is exactly the balance below.
--
-- WHO GETS WHAT. Each receives the whole balance of their own agent wallet in their own player wallet in the same
-- club, and nothing else changes:
--   * Deep Stack Society (32 people, 32,048.14):
--     nu7r0ck 7862.13, king_01 7138.00, flushwhiz66 2135.33, LouSr 2025.31, the_shark 1462.66,
--     goat_01 1461.46, RexCIN 1363.37, LilEarl 1316.93, CLEDale 1213.25, b.rossi86 1177.55,
--     xbutton 1158.37, pokercaro 887.77, LojackNit22 280.06, Snap Bob 237.55, ZoePHX 219.00,
--     jax_trey 216.09, rosanguyen 207.22, jam111 178.78, Trips Mia 166.12, rocketsHawk 162.07,
--     xnines 144.39, DarkCaptain 123.42, SlowBinkFox 109.48, hou_ingrid 108.70, r.klein77 107.02,
--     MANIAC 104.48, KICKERWHIZ 103.27, xrungood 96.32, OwenTheBull 95.86, Will 69.20, a.ruiz77 68.20,
--     nit_84 48.78.
--   * KINGS CLUB (1 person, 251.91):
--     Lucky 251.91.
--   * The Felt Society (32 people, 13,879.27):
--     BBSNIPER 5493.37, the_kicker 5128.76, Papa Rachel 725.59, EarlI 351.30, shortdealer 246.53,
--     xmachine 157.55, Suited Drew 154.51, j.petrov95 129.29, b.rossi89 120.34, zoe1980 116.26,
--     Kicker Wes 111.66, Mr Drew 100.75, cobalt55 94.38, RakeBull 87.62, Allin44 73.61, AuntieRosa 71.97,
--     rhale 70.62, the_sixes 69.72, the_doc 68.53, EddieRVA 67.12, k.lopez71 51.92, tr3youtlaw 51.58,
--     the_outlaw 47.44, TPAMaya 44.67, ghostt 40.50, MamaOwen 35.34, UncleJules 34.05, Ace Zoe 33.79,
--     OldKurt 31.28, SadWizard 26.06, roc_sofia 25.60, Mr Wade 17.56.
-- Nobody else is owed anything by this, no club, union or agent pays anything, and no chip is made.
--
-- CAUSE, fixed first in 20270102111433: the weekly payout now moves what a former agent is left with to their player
-- wallet when its last round is done. This file makes the same movement through the same function.
--
-- ALREADY MADE WHOLE. Read on production on 2027-01-02, 7:49 to 7:51 AM Central, for all 65 people over every ledger row since
-- the last commission reached one of these wallets (2026-11-02 18:23:37 UTC): 27,853 rows to them and 73,032 from
-- them. Nothing entered or left an agent wallet, and no correction, adjustment, commission, agent send or credit of
-- the same amount reached a player wallet. The ledger refuses every change and every delete, so that answer stands.
-- The install reads what was written after row 38150000 (12:32 AM Central that day, hours before that read).
-- The first install asked the whole question again, person by person: 0.75 s each on production, 49 s for 65, and
-- its 8 s ended it at 7:42 AM Central with nothing moved. The read below took 1.4 s for 304,825 rows, three days
-- of the ledger.
--
-- PROOF. The whole block runs with production's own functions and deferred ledger checks in a rehearsal copy, and is
-- undone there: scripts/dev/rehearsals/20270102113002_sixty_five_former_agents_hold_their_own_chips_again.verify.sql.
--
-- @already-made-whole-guard: refuses if anything entered or left one of these agent wallets, or a correction, adjustment, commission, agent send or a credit of the same amount reached its owner, after the last commission of November 2, 2026.
-- @rehearsal-schema-only-exempt: moves the live balances of 65 named wallets; a schema-only restore holds none of them, so the row check refuses by design.
-- @live-proof: (SELECT count(*) || ':' || sum(l.amount)::numeric(12,2) FROM public.agents a JOIN public.chip_ledger l ON l.idempotency_key = 'former-agent-wallet:stranded-20270102:' || a.club_id || ':' || a.user_id WHERE l.from_type = 'agent_wallet' AND l.to_type = 'player_wallet' AND l.from_entity_id = l.to_entity_id) = '65:46179.32'

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $settle$
DECLARE
  c_total constant numeric := 46179.32;
  -- Every ledger row up to this number was read for all 65 before this was written (see the header).
  c_read  constant bigint := 38150000;
  c_cases constant jsonb := '[
    ["2a1132b9-5ba2-42e6-9f01-30a7fcffebe3", "a9ff80c3-8482-4206-a6c0-ea4cdfd81698", 7862.13],
    ["2a1132b9-5ba2-42e6-9f01-30a7fcffebe3", "939e0a53-3152-49d0-8929-6c20447359ea", 7138.00],
    ["2a1132b9-5ba2-42e6-9f01-30a7fcffebe3", "f55bdf9b-aa62-4168-825c-77e0c515f680", 2135.33],
    ["2a1132b9-5ba2-42e6-9f01-30a7fcffebe3", "9e5abf96-3fe6-4bd5-8641-d6c95d5b64bf", 2025.31],
    ["2a1132b9-5ba2-42e6-9f01-30a7fcffebe3", "5dcd833e-240f-4a62-bbf9-2dcb69dcb465", 1462.66],
    ["2a1132b9-5ba2-42e6-9f01-30a7fcffebe3", "060c946d-db8d-4d27-b1ec-a203435764f1", 1461.46],
    ["2a1132b9-5ba2-42e6-9f01-30a7fcffebe3", "551eef11-d58e-4d80-921b-3240252f2865", 1363.37],
    ["2a1132b9-5ba2-42e6-9f01-30a7fcffebe3", "5c3c64a2-4459-44a2-9381-e73a4cd5d0c5", 1316.93],
    ["2a1132b9-5ba2-42e6-9f01-30a7fcffebe3", "606719d4-ff19-410d-8a44-40810f8c2780", 1213.25],
    ["2a1132b9-5ba2-42e6-9f01-30a7fcffebe3", "0362d601-667c-4301-b3a0-e371615a2bc3", 1177.55],
    ["2a1132b9-5ba2-42e6-9f01-30a7fcffebe3", "39c80529-9a09-4ac9-8e64-9f55dff498d4", 1158.37],
    ["2a1132b9-5ba2-42e6-9f01-30a7fcffebe3", "fcd210bb-6685-46a9-bbf2-a137697e83dc", 887.77],
    ["2a1132b9-5ba2-42e6-9f01-30a7fcffebe3", "55b1db30-81b5-4a80-bb8f-e38ba46d5563", 280.06],
    ["2a1132b9-5ba2-42e6-9f01-30a7fcffebe3", "2db815f9-4302-40c8-b2e3-4bb992e1cff2", 237.55],
    ["2a1132b9-5ba2-42e6-9f01-30a7fcffebe3", "7967196f-a0ca-4ac7-8e0a-46ef2b007abb", 219.00],
    ["2a1132b9-5ba2-42e6-9f01-30a7fcffebe3", "62611529-4764-4634-bc1c-a596a4ae428f", 216.09],
    ["2a1132b9-5ba2-42e6-9f01-30a7fcffebe3", "01bd8786-371e-4ba2-85d6-baab469bba07", 207.22],
    ["2a1132b9-5ba2-42e6-9f01-30a7fcffebe3", "19ab1b66-ddba-4b06-bea0-f55c9a3100c7", 178.78],
    ["2a1132b9-5ba2-42e6-9f01-30a7fcffebe3", "c46f04f8-3d62-400c-802f-7f757665513e", 166.12],
    ["2a1132b9-5ba2-42e6-9f01-30a7fcffebe3", "1c1c117c-bf60-4282-810c-0658f2528e11", 162.07],
    ["2a1132b9-5ba2-42e6-9f01-30a7fcffebe3", "632df610-5d0d-48b3-b7ca-906d3db5643e", 144.39],
    ["2a1132b9-5ba2-42e6-9f01-30a7fcffebe3", "681b2902-7aba-4d91-9012-ae90670280e2", 123.42],
    ["2a1132b9-5ba2-42e6-9f01-30a7fcffebe3", "c401b45c-8a60-4480-9900-f452454d77be", 109.48],
    ["2a1132b9-5ba2-42e6-9f01-30a7fcffebe3", "7ffbf0aa-b2f9-42c2-87dc-26756309e17c", 108.70],
    ["2a1132b9-5ba2-42e6-9f01-30a7fcffebe3", "a477eee0-c67e-4c09-ad19-974f41779d7b", 107.02],
    ["2a1132b9-5ba2-42e6-9f01-30a7fcffebe3", "ad7951e6-88d8-4b9e-807c-bd9753790e66", 104.48],
    ["2a1132b9-5ba2-42e6-9f01-30a7fcffebe3", "b7804a7e-c068-4496-bee4-c3a582a33816", 103.27],
    ["2a1132b9-5ba2-42e6-9f01-30a7fcffebe3", "29c910f7-50f6-440a-b841-711b066b0d0a", 96.32],
    ["2a1132b9-5ba2-42e6-9f01-30a7fcffebe3", "ac254a0e-a02b-49be-993d-e89a5803a653", 95.86],
    ["2a1132b9-5ba2-42e6-9f01-30a7fcffebe3", "5bb4ca99-bee2-4bc2-ae7c-4d8b9a4d960c", 69.20],
    ["2a1132b9-5ba2-42e6-9f01-30a7fcffebe3", "a6cd08f3-d81f-4d69-a4bb-42e869393a9d", 68.20],
    ["2a1132b9-5ba2-42e6-9f01-30a7fcffebe3", "5e65716f-140b-44d9-8e9a-2aacf8b50d8d", 48.78],
    ["a41434bb-8d0c-400a-8f0d-e8b3d65afed4", "388dc5ea-0e9f-4a49-865f-d14737f58713", 251.91],
    ["a0000000-0000-0000-0000-000000000001", "bf3263c5-bb5c-4858-9c41-a94afbadcf4e", 5493.37],
    ["a0000000-0000-0000-0000-000000000001", "89a23158-4840-4e26-b9b6-d837eca341ad", 5128.76],
    ["a0000000-0000-0000-0000-000000000001", "7f2fcb20-a23c-4003-b2de-f23c01460d71", 725.59],
    ["a0000000-0000-0000-0000-000000000001", "9b2787f1-04a4-4d6c-a437-c387fae89627", 351.30],
    ["a0000000-0000-0000-0000-000000000001", "f829c7e3-85e1-4f7b-83d8-7f7b2e11d2ee", 246.53],
    ["a0000000-0000-0000-0000-000000000001", "ca905025-0dfc-4353-ac1e-444ce5763c83", 157.55],
    ["a0000000-0000-0000-0000-000000000001", "be61d864-3269-46de-976b-06871c6ce271", 154.51],
    ["a0000000-0000-0000-0000-000000000001", "f8058099-1f42-4de5-ba90-a27dde896f4a", 129.29],
    ["a0000000-0000-0000-0000-000000000001", "db695c4b-1034-4201-afc4-a12af4d1f0f9", 120.34],
    ["a0000000-0000-0000-0000-000000000001", "aba9beb0-16b9-420a-8247-f5ceabe76b47", 116.26],
    ["a0000000-0000-0000-0000-000000000001", "005428fe-a366-461f-a23d-ef08f837a94b", 111.66],
    ["a0000000-0000-0000-0000-000000000001", "d1187172-6cd3-477a-b035-bbb677d0a62f", 100.75],
    ["a0000000-0000-0000-0000-000000000001", "b5e78a91-cc79-4fb0-989d-b47da1363a33", 94.38],
    ["a0000000-0000-0000-0000-000000000001", "4845cbbb-a29c-4b34-8fbe-b8658bd6c16c", 87.62],
    ["a0000000-0000-0000-0000-000000000001", "ac61ed82-19cf-41b9-a65e-cfd099da1ecf", 73.61],
    ["a0000000-0000-0000-0000-000000000001", "ea9d8824-5c38-40d4-894d-c1f2398b3a32", 71.97],
    ["a0000000-0000-0000-0000-000000000001", "e7925474-ad31-4cfb-826b-010039bcff3d", 70.62],
    ["a0000000-0000-0000-0000-000000000001", "d69e25e8-c1a7-4c38-8a7e-30784cba86c3", 69.72],
    ["a0000000-0000-0000-0000-000000000001", "113fc1bc-25f5-4508-8244-2aa3aa04a3cf", 68.53],
    ["a0000000-0000-0000-0000-000000000001", "4358b50c-cc20-4e2a-a725-3ecc18e52fde", 67.12],
    ["a0000000-0000-0000-0000-000000000001", "289adf4a-4078-4aef-9038-ef2c11122456", 51.92],
    ["a0000000-0000-0000-0000-000000000001", "b6d34da3-9b2d-40b9-9dc3-8a46b74e651f", 51.58],
    ["a0000000-0000-0000-0000-000000000001", "cb50fee0-a87b-4ac8-a6fe-8e665c5ddd8c", 47.44],
    ["a0000000-0000-0000-0000-000000000001", "b4cd2cf5-7b88-4383-9b3c-d1cc231828e7", 44.67],
    ["a0000000-0000-0000-0000-000000000001", "5bbd93d5-5d24-4c3c-90f6-0f13f007b238", 40.50],
    ["a0000000-0000-0000-0000-000000000001", "58bf72d7-7815-46f1-8fb0-91b2bf565a3a", 35.34],
    ["a0000000-0000-0000-0000-000000000001", "32a4fc92-d1d4-472b-a585-ac19a7e10616", 34.05],
    ["a0000000-0000-0000-0000-000000000001", "2930eb16-c2ad-4cb6-a1d6-7bb650e3cf08", 33.79],
    ["a0000000-0000-0000-0000-000000000001", "cba6d788-80d9-43e3-a151-005e76b32701", 31.28],
    ["a0000000-0000-0000-0000-000000000001", "22af2652-f8ae-4b84-8f3d-d2894f435d79", 26.06],
    ["a0000000-0000-0000-0000-000000000001", "171038e5-f50e-4bdd-988f-621a7ce9479c", 25.60],
    ["a0000000-0000-0000-0000-000000000001", "c0129701-3117-4d31-a342-59bf5d2d31e2", 17.56]
  ]'::jsonb;
  v_probe boolean := COALESCE(current_setting('ca.former_agent_wallet_probe', true), '') = 'on';
  v_case jsonb; v_club uuid; v_user uuid; v_amount numeric; v_wallet numeric; v_after numeric; v_moved numeric;
  v_left boolean;
  v_paid numeric := 0; v_people integer := 0;
BEGIN
  IF (SELECT count(DISTINCT (c->>0) || (c->>1)) || ':' || sum((c->>2)::numeric) FROM jsonb_array_elements(c_cases) c)
     IS DISTINCT FROM '65:46179.32' THEN
    RAISE EXCEPTION 'the list is not 65 wallets totalling %', c_total;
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
  -- All 65 are locked now, so nothing can reach them between this read and the movement. One read of the rows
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
  IF v_people <> 65 OR v_paid <> c_total THEN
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

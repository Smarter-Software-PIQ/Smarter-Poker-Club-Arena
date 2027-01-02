-- Runs the whole blocks of the five files 2027010214xxxx_former_agents_hold_their_own_chips_again_*_of_five with
-- production's own movement function, journal triggers and deferred ledger checks, in the schema-only copy. The 65
-- balances are those read from production on 2027-01-02; every player wallet starts at 100. $mig1$ to $mig5$ hold
-- the files' own blocks, byte for byte (tests/the-stranded-agent-wallets-are-returned.law.test.ts compares them).
-- Everything rolls back: the pass is the final error.
DO $verify$
DECLARE
  c_blocks constant text[] := ARRAY[$mig1$DO $settle$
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
$settle$;$mig1$,
$mig2$DO $settle$
DECLARE
  c_total constant numeric := 19370.15;
  -- Every ledger row up to this number was read for all 13 before this was written (see the header).
  c_read  constant bigint := 38150000;
  c_cases constant jsonb := '[
    ["2a1132b9-5ba2-42e6-9f01-30a7fcffebe3", "5e65716f-140b-44d9-8e9a-2aacf8b50d8d", 48.78],
    ["2a1132b9-5ba2-42e6-9f01-30a7fcffebe3", "606719d4-ff19-410d-8a44-40810f8c2780", 1213.25],
    ["2a1132b9-5ba2-42e6-9f01-30a7fcffebe3", "62611529-4764-4634-bc1c-a596a4ae428f", 216.09],
    ["2a1132b9-5ba2-42e6-9f01-30a7fcffebe3", "632df610-5d0d-48b3-b7ca-906d3db5643e", 144.39],
    ["2a1132b9-5ba2-42e6-9f01-30a7fcffebe3", "681b2902-7aba-4d91-9012-ae90670280e2", 123.42],
    ["2a1132b9-5ba2-42e6-9f01-30a7fcffebe3", "7967196f-a0ca-4ac7-8e0a-46ef2b007abb", 219.00],
    ["2a1132b9-5ba2-42e6-9f01-30a7fcffebe3", "7ffbf0aa-b2f9-42c2-87dc-26756309e17c", 108.70],
    ["2a1132b9-5ba2-42e6-9f01-30a7fcffebe3", "939e0a53-3152-49d0-8929-6c20447359ea", 7138.00],
    ["2a1132b9-5ba2-42e6-9f01-30a7fcffebe3", "9e5abf96-3fe6-4bd5-8641-d6c95d5b64bf", 2025.31],
    ["2a1132b9-5ba2-42e6-9f01-30a7fcffebe3", "a477eee0-c67e-4c09-ad19-974f41779d7b", 107.02],
    ["2a1132b9-5ba2-42e6-9f01-30a7fcffebe3", "a6cd08f3-d81f-4d69-a4bb-42e869393a9d", 68.20],
    ["2a1132b9-5ba2-42e6-9f01-30a7fcffebe3", "a9ff80c3-8482-4206-a6c0-ea4cdfd81698", 7862.13],
    ["2a1132b9-5ba2-42e6-9f01-30a7fcffebe3", "ac254a0e-a02b-49be-993d-e89a5803a653", 95.86]
  ]'::jsonb;
  v_probe boolean := COALESCE(current_setting('ca.former_agent_wallet_probe', true), '') = 'on';
  v_case jsonb; v_club uuid; v_user uuid; v_amount numeric; v_wallet numeric; v_after numeric; v_moved numeric;
  v_left boolean;
  v_paid numeric := 0; v_people integer := 0;
BEGIN
  IF (SELECT count(DISTINCT (c->>0) || (c->>1)) || ':' || sum((c->>2)::numeric) FROM jsonb_array_elements(c_cases) c)
     IS DISTINCT FROM '13:19370.15' THEN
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
$settle$;$mig2$,
$mig3$DO $settle$
DECLARE
  c_total constant numeric := 3858.06;
  -- Every ledger row up to this number was read for all 13 before this was written (see the header).
  c_read  constant bigint := 38150000;
  c_cases constant jsonb := '[
    ["2a1132b9-5ba2-42e6-9f01-30a7fcffebe3", "ad7951e6-88d8-4b9e-807c-bd9753790e66", 104.48],
    ["2a1132b9-5ba2-42e6-9f01-30a7fcffebe3", "b7804a7e-c068-4496-bee4-c3a582a33816", 103.27],
    ["2a1132b9-5ba2-42e6-9f01-30a7fcffebe3", "c401b45c-8a60-4480-9900-f452454d77be", 109.48],
    ["2a1132b9-5ba2-42e6-9f01-30a7fcffebe3", "c46f04f8-3d62-400c-802f-7f757665513e", 166.12],
    ["2a1132b9-5ba2-42e6-9f01-30a7fcffebe3", "f55bdf9b-aa62-4168-825c-77e0c515f680", 2135.33],
    ["2a1132b9-5ba2-42e6-9f01-30a7fcffebe3", "fcd210bb-6685-46a9-bbf2-a137697e83dc", 887.77],
    ["a0000000-0000-0000-0000-000000000001", "005428fe-a366-461f-a23d-ef08f837a94b", 111.66],
    ["a0000000-0000-0000-0000-000000000001", "113fc1bc-25f5-4508-8244-2aa3aa04a3cf", 68.53],
    ["a0000000-0000-0000-0000-000000000001", "171038e5-f50e-4bdd-988f-621a7ce9479c", 25.60],
    ["a0000000-0000-0000-0000-000000000001", "22af2652-f8ae-4b84-8f3d-d2894f435d79", 26.06],
    ["a0000000-0000-0000-0000-000000000001", "289adf4a-4078-4aef-9038-ef2c11122456", 51.92],
    ["a0000000-0000-0000-0000-000000000001", "2930eb16-c2ad-4cb6-a1d6-7bb650e3cf08", 33.79],
    ["a0000000-0000-0000-0000-000000000001", "32a4fc92-d1d4-472b-a585-ac19a7e10616", 34.05]
  ]'::jsonb;
  v_probe boolean := COALESCE(current_setting('ca.former_agent_wallet_probe', true), '') = 'on';
  v_case jsonb; v_club uuid; v_user uuid; v_amount numeric; v_wallet numeric; v_after numeric; v_moved numeric;
  v_left boolean;
  v_paid numeric := 0; v_people integer := 0;
BEGIN
  IF (SELECT count(DISTINCT (c->>0) || (c->>1)) || ':' || sum((c->>2)::numeric) FROM jsonb_array_elements(c_cases) c)
     IS DISTINCT FROM '13:3858.06' THEN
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
$settle$;$mig3$,
$mig4$DO $settle$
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
$settle$;$mig4$,
$mig5$DO $settle$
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
$settle$;$mig5$];
  c_totals constant text[] := ARRAY['9171.54', '19370.15', '3858.06', '6971.24', '6808.33'];
  c_cases jsonb; c_block text; v_file integer; v_slowest integer := 0;
  m text; n integer; x record; v_from timestamptz; v_ms integer;
BEGIN
  SELECT jsonb_agg(c) INTO c_cases FROM unnest(c_blocks) b, jsonb_array_elements((regexp_match(b, $re$c_cases constant jsonb := '(.*?)'::jsonb$re$))[1]::jsonb) c;
  IF (SELECT count(DISTINCT c->>1) || ':' || sum((c->>2)::numeric) FROM jsonb_array_elements(c_cases) c) IS DISTINCT FROM '65:46179.32' THEN
    RAISE EXCEPTION 'VERIFY FAILED the five files are not the 65 people and 46179.32';
  END IF;
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  ALTER TABLE public.clubs DISABLE TRIGGER aaa_ca_refuse_replica_money_write;
  ALTER TABLE public.club_members DISABLE TRIGGER aaa_ca_refuse_replica_money_write;
  ALTER TABLE public.agents DISABLE TRIGGER aaa_ca_refuse_replica_money_write;
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.ca_chip_store_coverage (store, treatment, counted_by, notes) VALUES
    ('player_wallet', 'counted', 'member_wallets + member_promo', 'production registry row'),
    ('agent_wallet', 'counted', 'agent_wallets', 'production registry row')
  ON CONFLICT (store) DO NOTHING;
  INSERT INTO auth.users (id, email) SELECT q, q::text || '@players.example'
    FROM (SELECT '2d1cd6c3-5700-4af9-a271-d4863fdab20d'::uuid q UNION SELECT (c->>1)::uuid FROM jsonb_array_elements(c_cases) c) u ON CONFLICT (id) DO NOTHING;
  INSERT INTO public.profiles (id, username) SELECT q, 'v_' || left(replace(q::text, '-', ''), 20)
    FROM (SELECT '2d1cd6c3-5700-4af9-a271-d4863fdab20d'::uuid q UNION SELECT (c->>1)::uuid FROM jsonb_array_elements(c_cases) c) u ON CONFLICT (id) DO NOTHING;
  INSERT INTO public.clubs (id, club_id, name, owner_id, chip_treasury)
    SELECT k, 990000 + row_number() OVER (ORDER BY k), 'Verify ' || left(k::text, 4), '2d1cd6c3-5700-4af9-a271-d4863fdab20d', 0
      FROM (SELECT DISTINCT (c->>0)::uuid k FROM jsonb_array_elements(c_cases) c) d;
  INSERT INTO public.club_members (club_id, user_id, status, role, chip_balance, joined_at)
    SELECT (c->>0)::uuid, (c->>1)::uuid, 'active', 'player', 100, now() - interval '90 days' FROM jsonb_array_elements(c_cases) c;
  INSERT INTO public.agents (club_id, user_id, role, status, commission_rate, player_rakeback_rate, agent_wallet_balance, business_balance)
    SELECT (c->>0)::uuid, (c->>1)::uuid, 'agent', 'suspended', 0, 0, (c->>2)::numeric, (c->>2)::numeric FROM jsonb_array_elements(c_cases) c;
  -- The ledger these people have: 428 rows to each and 1,123 from each since November 2, and a day of everybody's
  -- rows (140,000) written after the read.
  ALTER TABLE public.chip_ledger DISABLE TRIGGER aaa_ca_refuse_replica_money_write;
  INSERT INTO public.chip_ledger (performed_by, from_type, from_entity_id, to_type, to_entity_id, amount, category, club_id, created_at, chain_seq)
    SELECT (c->>1)::uuid, CASE WHEN g <= 428 THEN 'table_stack' ELSE 'player_wallet' END, CASE WHEN g <= 428 THEN gen_random_uuid() ELSE (c->>1)::uuid END,
           CASE WHEN g <= 428 THEN 'player_wallet' ELSE 'table_stack' END, CASE WHEN g <= 428 THEN (c->>1)::uuid ELSE gen_random_uuid() END,
           (c->>2)::numeric, CASE WHEN g <= 428 THEN 'cashout' ELSE 'buyin' END, (c->>0)::uuid, '2026-11-03'::timestamptz + g * interval '50 minutes',
           30000000 + row_number() OVER (ORDER BY g, c->>1)
      FROM jsonb_array_elements(c_cases) c CROSS JOIN generate_series(1, 1551) g;
  INSERT INTO public.chip_ledger (performed_by, from_type, from_entity_id, to_type, to_entity_id, amount, category, club_id, created_at, chain_seq)
    SELECT '2d1cd6c3-5700-4af9-a271-d4863fdab20d', 'table_stack', gen_random_uuid(), 'player_wallet', gen_random_uuid(), 10, 'cashout',
           '2a1132b9-5ba2-42e6-9f01-30a7fcffebe3', now() - interval '1 hour', 38150000 + g FROM generate_series(1, 140000) g;
  ALTER TABLE public.chip_ledger ENABLE ALWAYS TRIGGER aaa_ca_refuse_replica_money_write;
  ANALYZE public.chip_ledger;
  PERFORM setval('public.chip_ledger_chain_seq', 38300000);
  SET LOCAL session_replication_role = origin;
  ALTER TABLE public.clubs ENABLE ALWAYS TRIGGER aaa_ca_refuse_replica_money_write;
  ALTER TABLE public.club_members ENABLE ALWAYS TRIGGER aaa_ca_refuse_replica_money_write;
  ALTER TABLE public.agents ENABLE ALWAYS TRIGGER aaa_ca_refuse_replica_money_write;

  -- 1. The probe: the whole block, every deferred check forced, then undone by its own error.
  PERFORM set_config('ca.former_agent_wallet_probe', 'on', true);
  FOR v_file IN 1..5 LOOP
    BEGIN
      EXECUTE c_blocks[v_file];
      RAISE EXCEPTION 'the probe did not stop itself';
    EXCEPTION WHEN raise_exception THEN m := SQLERRM; END;
    IF m IS DISTINCT FROM 'PROBE OK (rolled back): 13 people, ' || c_totals[v_file] || ' chips' THEN RAISE EXCEPTION 'VERIFY FAILED the probe of file % said: %', v_file, m; END IF;
    RAISE NOTICE 'file %: %', v_file, m;
  END LOOP;
  PERFORM set_config('ca.former_agent_wallet_probe', '', true);

  -- 2. What it must refuse. Each case is undone before the next.
  FOR x IN SELECT * FROM (VALUES
    ('a correction that reached one of them', 'already have made member', $q$INSERT INTO public.chip_ledger (performed_by, from_type, from_entity_id, to_type, to_entity_id, amount, category, club_id, created_at, chain_seq)
       VALUES ('2d1cd6c3-5700-4af9-a271-d4863fdab20d', 'club_treasury', 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4', 'player_wallet', '388dc5ea-0e9f-4a49-865f-d14737f58713', 1, 'correction', 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4', now(), 38290001)$q$),
    ('the same amount sent from the bank by hand', 'already have made member', $q$INSERT INTO public.chip_ledger (performed_by, from_type, from_entity_id, to_type, to_entity_id, amount, category, club_id, created_at, chain_seq)
       VALUES ('2d1cd6c3-5700-4af9-a271-d4863fdab20d', 'club_treasury', 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4', 'player_wallet', '388dc5ea-0e9f-4a49-865f-d14737f58713', 251.91, 'club_bank_send', 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4', now(), 38290001)$q$),
    ('chips that left the agent wallet', 'chips left the agent wallet', $q$INSERT INTO public.chip_ledger (performed_by, from_type, from_entity_id, to_type, to_entity_id, amount, category, club_id, created_at, chain_seq)
       VALUES ('2d1cd6c3-5700-4af9-a271-d4863fdab20d', 'agent_wallet', '388dc5ea-0e9f-4a49-865f-d14737f58713', 'club_treasury', 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4', 1, 'club_bank_claim', 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4', now(), 38290001)$q$),
    ('a balance that changed', 'no longer holds', $q$UPDATE public.agents SET agent_wallet_balance = agent_wallet_balance + 1 WHERE user_id = 'a9ff80c3-8482-4206-a6c0-ea4cdfd81698'$q$),
    ('one who is an agent again', 'no longer holds', $q$UPDATE public.agents SET status = 'active' WHERE user_id = 'a9ff80c3-8482-4206-a6c0-ea4cdfd81698'$q$),
    ('one who left the club', 'no longer holds', $q$UPDATE public.club_members SET membership_lifecycle_status = 'departed' WHERE user_id = 'a9ff80c3-8482-4206-a6c0-ea4cdfd81698'$q$)
  ) t(what, says, change) LOOP
    -- The file that holds the person this case is about.
    SELECT b INTO STRICT c_block FROM unnest(c_blocks) b WHERE b LIKE '%' || (regexp_match(x.change, '388dc5ea-0e9f-4a49-865f-d14737f58713|a9ff80c3-8482-4206-a6c0-ea4cdfd81698'))[1] || '%';
    m := NULL;
    BEGIN
      ALTER TABLE public.chip_ledger DISABLE TRIGGER aaa_ca_refuse_replica_money_write;
      ALTER TABLE public.agents DISABLE TRIGGER aaa_ca_refuse_replica_money_write;
      ALTER TABLE public.club_members DISABLE TRIGGER aaa_ca_refuse_replica_money_write;
      SET LOCAL session_replication_role = replica;
      EXECUTE x.change;
      SET LOCAL session_replication_role = origin;
      EXECUTE c_block;
      RAISE EXCEPTION 'it paid';
    EXCEPTION WHEN raise_exception THEN m := SQLERRM; END;
    IF m NOT LIKE '%' || x.says || '%' THEN RAISE EXCEPTION 'VERIFY FAILED %: %', x.what, m; END IF;
    RAISE NOTICE 'refused, %: %', x.what, m;
  END LOOP;

  -- 3. The install itself, then everything COMMIT would check, then a second run.
  FOR v_file IN 1..5 LOOP
    v_from := clock_timestamp();
    EXECUTE c_blocks[v_file];
    SET CONSTRAINTS ALL IMMEDIATE;
    SET CONSTRAINTS ALL DEFERRED;
    v_ms := 1000 * extract(epoch FROM clock_timestamp() - v_from);
    v_slowest := greatest(v_slowest, v_ms);
  END LOOP;
  SELECT count(*) INTO n FROM jsonb_array_elements(c_cases) c JOIN public.club_members m ON m.club_id = (c->>0)::uuid AND m.user_id = (c->>1)::uuid
    JOIN public.agents a ON a.club_id = m.club_id AND a.user_id = m.user_id WHERE m.chip_balance = 100 + (c->>2)::numeric AND a.agent_wallet_balance = 0;
  IF n <> 65 THEN RAISE EXCEPTION 'VERIFY FAILED only % of 65 hold their chips', n; END IF;
  IF (SELECT count(*) || ':' || sum(amount) FROM public.chip_ledger WHERE category = 'agent_send' AND from_entity_id = to_entity_id) IS DISTINCT FROM '65:46179.32'
     OR (SELECT count(*) FROM public.chip_transactions WHERE metadata->>'former_agent' = 'true' AND reversible_until IS NULL) <> 65 THEN
    RAISE EXCEPTION 'VERIFY FAILED the journal or the receipts are not 65 for 46179.32';
  END IF;
  FOR v_file IN 1..5 LOOP
    m := NULL;
    BEGIN EXECUTE c_blocks[v_file]; EXCEPTION WHEN raise_exception THEN m := SQLERRM; END;
    IF m IS NULL OR m NOT LIKE '%no longer holds%' THEN RAISE EXCEPTION 'VERIFY FAILED a second run of file %: %', v_file, m; END IF;
  END LOOP;

  RAISE EXCEPTION 'VERIFY PASSED 65 people received 46179.32 once, 6 wrong states refused, a second run refused. The slowest of the five files took % ms (240,815 ledger rows)', v_slowest;
END $verify$;

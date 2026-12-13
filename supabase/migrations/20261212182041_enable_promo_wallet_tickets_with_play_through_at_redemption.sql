-- 20261212182041_enable_promo_wallet_tickets_with_play_through_at_redemption.sql
--
-- Owner direction (2026-12-12):
--   Owners, co-owners, super agents, agents, and sub agents must be able to
--   send tournament tickets funded from their promo wallet
--   (agents.promo_wallet_balance).
--
-- Financial & Promo Play Through hardening:
--   1. Re-enable public.fn_cashier_promo_ticket_send for the exact five roles
--      ('owner', 'co_owner', 'super_agent', 'agent', 'sub_agent'), preserving
--      every existing lock order, idempotency replay, downline scope check,
--      7-day 50-chip downline cap, 24-hour agent cap, escrow autoledger leg,
--      ticket-book / daily-limit triggers, and REVOKE from browser roles
--      (browsers enter through fn_cashier_promo_ticket_batch with live-session
--      enforcement).
--   2. Close the Promo Play Through bypass at BOTH ticket consumption doors
--      (public.fn_redeem_tournament_ticket and
--      public.fn_ca_use_cashier_entry_ticket): any promo-funded ticket issued
--      at or after ca_promo_play_through_settings.enforced_from records a
--      'promo_ticket_redeem' play-through grant funded from ('promo_wallet',
--      issued_by) using the exact ticket_redeem chip_ledger row, so redeemed
--      or tournament-entered promo tickets carry the live 4x/2x/30d custody
--      and return expired principal to the issuer's promo wallet. Historical
--      pre-enforcement promo tickets create no retroactive grant.
--
-- @live-proof: md5(pg_get_functiondef('public.fn_cashier_promo_ticket_send(uuid,uuid,numeric,text)'::regprocedure)) = '8c70cd52877a9097639378472afe66a4' AND md5(pg_get_functiondef('public.fn_redeem_tournament_ticket(uuid)'::regprocedure)) = '84691b2a6337e28ebee9cbd3ad1ac5f4' AND md5(pg_get_functiondef('public.fn_ca_use_cashier_entry_ticket(uuid,uuid,uuid)'::regprocedure)) = 'c607430665b9d26b7cdf343723b8d3b5' AND NOT has_function_privilege('authenticated', 'public.fn_cashier_promo_ticket_send(uuid,uuid,numeric,text)', 'EXECUTE') AND has_function_privilege('authenticated', 'public.fn_cashier_promo_ticket_batch(uuid,jsonb,uuid)', 'EXECUTE')

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '10s';

DO $patch$
DECLARE
  body text;
  n text;
BEGIN
  -- 1. Re-enable public.fn_cashier_promo_ticket_send for the five authorized roles.
  -- e50dda5c is the live body (after 20261116154719); 310b74c7 is the last
  -- post-image declared before the post-image law (20261113021529). The exact
  -- replacement below still guarantees only the live body can pass.
  body := pg_get_functiondef('public.fn_cashier_promo_ticket_send(uuid,uuid,numeric,text)'::regprocedure);
  IF md5(body) NOT IN ('e50dda5c2e8f6a5bca3b9c6ddc1e58be', '310b74c72f83bf023dc25a64f9950486') THEN
    RAISE EXCEPTION 'fn_cashier_promo_ticket_send preimage differs: %', md5(body);
  END IF;

  n := replace(
    body,
    $o$  RETURN jsonb_build_object('success',false,'error_code','promo_ticket_purchase_forbidden','error','Tickets Require Cashable Player Or Agent Chips. Send Promo Chips Directly To The Player Instead.');
  v_role := public.fn_club_bank_role(p_club_id);
  if v_role is null
     or v_role not in ('owner', 'co_owner', 'admin', 'super_agent', 'agent', 'sub_agent') then
    return jsonb_build_object('success', false,
      'error', 'Only An Agent Or Club Staff May Send From A Promo Wallet');
  end if;$o$,
    $n$  v_role := public.fn_club_bank_role(p_club_id);
  if v_role is null
     or v_role not in ('owner', 'co_owner', 'super_agent', 'agent', 'sub_agent') then
    return jsonb_build_object('success', false,
      'error', 'Only An Owner, Co-Owner, Super Agent, Agent, Or Sub Agent May Send A Ticket From A Promo Wallet');
  end if;$n$
  );
  IF n = body THEN
    RAISE EXCEPTION 'fn_cashier_promo_ticket_send role hunk missing';
  END IF;
  body := n;

  n := replace(
    body,
    $o$    select coalesce(sum(t.amount), 0) into v_sent
      from public.chip_transactions t
     where t.club_id = p_club_id
       and t.to_user_id = p_holder_id
       and t.transaction_type = 'promo_wallet_send'
       and t.metadata ->> 'actor_role' in ('super_agent', 'agent', 'sub_agent')
       and t.created_at > v_limit_time - interval '168 hours';$o$,
    $n$    -- Unified 7-day downline promo allowance across all funding sources
    -- (promo_wallet_send plus agent_wallet_send/peer_transfer -> promo_wallet).
    v_sent := public.fn_ca_agent_promo_downline_sent_7d(p_club_id, p_holder_id, v_limit_time);$n$
  );
  IF n = body THEN
    RAISE EXCEPTION 'fn_cashier_promo_ticket_send 7d allowance hunk missing';
  END IF;
  body := n;

  n := replace(
    body,
    $o$       'value', p_value,
       'sender_promo_after', v_after),$o$,
    $n$       'value', p_value,
       'play_through_subject', true,
       'sender_promo_after', v_after),$n$
  );
  IF n = body THEN
    RAISE EXCEPTION 'fn_cashier_promo_ticket_send metadata hunk missing';
  END IF;
  EXECUTE n;

  -- 2. Attach Promo Play Through grant when a post-enforcement promo ticket is redeemed.
  -- 2fbb6a87 is the live body (after 20261211015845 live-session gate);
  -- 49cb942d is the last post-image declared before the post-image law (20261112204754).
  body := pg_get_functiondef('public.fn_redeem_tournament_ticket(uuid)'::regprocedure);
  IF md5(body) NOT IN ('2fbb6a874fc2247fb6ff8967af1169c3', '49cb942d53af3521ff14a6502520924c') THEN
    RAISE EXCEPTION 'fn_redeem_tournament_ticket preimage differs: %', md5(body);
  END IF;

  n := replace(
    body,
    $o$  v_issue public.chip_transactions%ROWTYPE;
  v_escrow_entity uuid;
BEGIN$o$,
    $n$  v_issue public.chip_transactions%ROWTYPE;
  v_escrow_entity uuid;
  v_enforced_from timestamptz;
  v_redeem_ledger_id uuid;
BEGIN$n$
  );
  IF n = body THEN
    RAISE EXCEPTION 'fn_redeem_tournament_ticket declare hunk missing';
  END IF;
  body := n;

  n := replace(
    body,
    $o$  INSERT INTO public.wallet_transactions(
    user_id,wallet_type,type,amount,category,description,balance_after)
  VALUES(
    v_me,'PLAYER','credit',v_t.value,'transfer',
    'Tournament Ticket Redeemed: Escrow Released',v_after);

  RETURN jsonb_build_object($o$,
    $n$  INSERT INTO public.wallet_transactions(
    user_id,wallet_type,type,amount,category,description,balance_after)
  VALUES(
    v_me,'PLAYER','credit',v_t.value,'transfer',
    'Tournament Ticket Redeemed: Escrow Released',v_after);

  -- Promo-funded tickets issued after Promo Play Through enforcement carry the
  -- same play-through grant into the holder wallet upon redemption. Historical
  -- pre-enforcement promo tickets create no retroactive grant.
  IF v_issue.transaction_type='promo_wallet_send'
     AND v_issue.metadata->>'destination'='tournament_ticket' THEN
    SELECT s.enforced_from INTO v_enforced_from
      FROM public.ca_promo_play_through_settings s
     WHERE s.id;
    IF v_enforced_from IS NOT NULL
       AND COALESCE(v_issue.created_at,v_t.created_at)>=v_enforced_from THEN
      SELECT cl.id INTO v_redeem_ledger_id
        FROM public.chip_ledger cl
       WHERE cl.club_id=v_t.club_id
         AND cl.from_type='escrow'
         AND cl.to_type='player_wallet'
         AND cl.to_entity_id=v_me
         AND cl.category='ticket_redeem'
         AND (v_escrow_entity IS NULL OR cl.from_entity_id=v_escrow_entity)
       ORDER BY cl.created_at DESC, cl.id DESC
       LIMIT 1;
      PERFORM public.fn_ca_promo_play_through_record_grant(
        v_t.club_id,
        v_me,
        v_t.value,
        'promo_ticket_redeem',
        'promo_ticket_redeem:'||p_ticket_id::text,
        v_redeem_ledger_id,
        'promo_wallet',
        v_t.issued_by,
        NULL
      );
    END IF;
  END IF;

  RETURN jsonb_build_object($n$
  );
  IF n = body THEN
    RAISE EXCEPTION 'fn_redeem_tournament_ticket grant hunk missing';
  END IF;
  EXECUTE n;

  -- 3. Attach Promo Play Through grant when a post-enforcement promo ticket enters a tournament.
  body := pg_get_functiondef('public.fn_ca_use_cashier_entry_ticket(uuid,uuid,uuid)'::regprocedure);
  IF md5(body) <> '0d5b384945f80b0b127663bbc5a64652' THEN
    RAISE EXCEPTION 'fn_ca_use_cashier_entry_ticket preimage differs: %', md5(body);
  END IF;

  n := replace(
    body,
    $o$  v_registration uuid;
  v_receipt uuid;
BEGIN$o$,
    $n$  v_registration uuid;
  v_receipt uuid;
  v_issue public.chip_transactions%ROWTYPE;
  v_enforced_from timestamptz;
  v_redeem_ledger_id uuid;
BEGIN$n$
  );
  IF n = body THEN
    RAISE EXCEPTION 'fn_ca_use_cashier_entry_ticket declare hunk missing';
  END IF;
  body := n;

  n := replace(
    body,
    $o$    INSERT INTO public.wallet_transactions(
      user_id,wallet_type,type,amount,category,description,balance_after)
    VALUES(
      v_uid,'PLAYER','credit',v_tk.value,'transfer',
      'Tournament Ticket Used For Entry',v_after_credit);

    -- (b) The ordinary entry door, paid from that same wallet.$o$,
    $n$    INSERT INTO public.wallet_transactions(
      user_id,wallet_type,type,amount,category,description,balance_after)
    VALUES(
      v_uid,'PLAYER','credit',v_tk.value,'transfer',
      'Tournament Ticket Used For Entry',v_after_credit);

    -- Promo-funded tickets issued after Promo Play Through enforcement carry the
    -- same play-through grant into the holder wallet right before tournament
    -- registration spends it; a refused registration (CT001) rolls both back.
    SELECT ct.* INTO v_issue
      FROM public.chip_transactions ct
     WHERE ct.transaction_type='promo_wallet_send'
       AND ct.metadata->>'destination'='tournament_ticket'
       AND ct.metadata->>'ticket_id'=v_tk.id::text
     LIMIT 1;
    IF FOUND THEN
      SELECT s.enforced_from INTO v_enforced_from
        FROM public.ca_promo_play_through_settings s
       WHERE s.id;
      IF v_enforced_from IS NOT NULL
         AND COALESCE(v_issue.created_at,v_tk.created_at)>=v_enforced_from THEN
        SELECT cl.id INTO v_redeem_ledger_id
          FROM public.chip_ledger cl
         WHERE cl.club_id=v_tk.club_id
           AND cl.from_type='escrow'
           AND cl.from_entity_id=v_tk.id
           AND cl.to_type='player_wallet'
           AND cl.to_entity_id=v_uid
           AND cl.category='ticket_redeem'
         ORDER BY cl.created_at DESC, cl.id DESC
         LIMIT 1;
        PERFORM public.fn_ca_promo_play_through_record_grant(
          v_tk.club_id,
          v_uid,
          v_tk.value,
          'promo_ticket_redeem',
          'promo_ticket_redeem:'||v_tk.id::text,
          v_redeem_ledger_id,
          'promo_wallet',
          v_tk.issued_by,
          NULL
        );
      END IF;
    END IF;

    -- (b) The ordinary entry door, paid from that same wallet.$n$
  );
  IF n = body THEN
    RAISE EXCEPTION 'fn_ca_use_cashier_entry_ticket grant hunk missing';
  END IF;
  EXECUTE n;
END $patch$;

REVOKE ALL ON FUNCTION public.fn_cashier_promo_ticket_send(uuid, uuid, numeric, text)
  FROM PUBLIC, anon, authenticated;

DO $post_images$
BEGIN
  IF md5(pg_get_functiondef('public.fn_cashier_promo_ticket_send(uuid,uuid,numeric,text)'::regprocedure)) IS DISTINCT FROM '8c70cd52877a9097639378472afe66a4' THEN
    RAISE EXCEPTION 'Post-image differs for public.fn_cashier_promo_ticket_send(uuid,uuid,numeric,text)';
  END IF;
  IF md5(pg_get_functiondef('public.fn_redeem_tournament_ticket(uuid)'::regprocedure)) IS DISTINCT FROM '84691b2a6337e28ebee9cbd3ad1ac5f4' THEN
    RAISE EXCEPTION 'Post-image differs for public.fn_redeem_tournament_ticket(uuid)';
  END IF;
  IF md5(pg_get_functiondef('public.fn_ca_use_cashier_entry_ticket(uuid,uuid,uuid)'::regprocedure)) IS DISTINCT FROM 'c607430665b9d26b7cdf343723b8d3b5' THEN
    RAISE EXCEPTION 'Post-image differs for public.fn_ca_use_cashier_entry_ticket(uuid,uuid,uuid)';
  END IF;
END $post_images$;

-- @probe-for: public.fn_cashier_promo_ticket_send
DO $probe$
DECLARE v_res jsonb;
BEGIN
  v_res := public.fn_cashier_promo_ticket_send(NULL::uuid, NULL::uuid, NULL::numeric, NULL::text);
  IF COALESCE((v_res->>'success')::boolean, true) IS NOT FALSE THEN
    RAISE EXCEPTION 'fn_cashier_promo_ticket_send probe unexpectedly succeeded';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_redeem_tournament_ticket
DO $probe$
DECLARE v_res jsonb;
BEGIN
  v_res := public.fn_redeem_tournament_ticket(NULL::uuid);
  IF COALESCE((v_res->>'success')::boolean, true) IS NOT FALSE THEN
    RAISE EXCEPTION 'fn_redeem_tournament_ticket probe unexpectedly succeeded';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_ca_use_cashier_entry_ticket
DO $probe$
DECLARE v_res jsonb;
BEGIN
  IF EXISTS (SELECT 1 FROM public.ca_mtt_admission_contract WHERE singleton) THEN
    v_res := public.fn_ca_use_cashier_entry_ticket(gen_random_uuid(), gen_random_uuid(), gen_random_uuid());
    IF COALESCE((v_res->>'ok')::boolean, true) IS NOT FALSE THEN
      RAISE EXCEPTION 'fn_ca_use_cashier_entry_ticket probe unexpectedly succeeded';
    END IF;
  ELSE
    -- Schema-only rehearsal has 0 rows in public.ca_mtt_admission_contract and
    -- the immutability trigger (MTT_ADMISSION_CONTRACT_IMMUTABLE) forbids seeding.
    -- Passing NULL arguments executes the compiled PL/pgSQL body cleanly through
    -- its fail-closed 22004 guard without mutating the immutable contract table.
    BEGIN
      v_res := public.fn_ca_use_cashier_entry_ticket(NULL::uuid, NULL::uuid, NULL::uuid);
      RAISE EXCEPTION 'fn_ca_use_cashier_entry_ticket null-arg probe unexpectedly succeeded';
    EXCEPTION WHEN null_value_not_allowed THEN
      IF SQLERRM <> 'tournament, ticket and beneficiary ids are required' THEN RAISE; END IF;
    END;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;

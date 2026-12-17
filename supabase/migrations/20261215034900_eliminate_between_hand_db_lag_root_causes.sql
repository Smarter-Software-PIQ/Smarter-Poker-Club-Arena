-- 20261215034900_eliminate_between_hand_db_lag_root_causes
--
-- Reserved by scripts/reserve-migration-version.sh on 2026-12-15 03:49:00 UTC.
--
-- ELIMINATE BETWEEN-HAND LAG DATABASE ROOT CAUSES (2026-12-14).
--
-- Measured on production Postgres 2XL (8 vCPU, 32 GB, 4000 gp3 IOPS) during
-- 2026-12-15 02:30-03:25 UTC Prime Time (95-98% CPU, load1 23-33, 4581 IOPS
-- against 4000 IOPS cap, tournament fold over-budget 44%, cash fold 16.8%):
--
--   1. public.tournament_players_public (18.5% of live Postgres CPU):
--      The view previously filtered `WHERE tp.user_id = (SELECT auth.uid()) OR
--      fn_ca_can_read_tournament_roster(tp.tournament_id)`. Because the helper
--      is SECURITY DEFINER, Postgres cannot inline it and evaluated it once
--      per player row (300-900x per TournamentHUD poll at 2.3 calls/s):
--      EXPLAIN (ANALYZE, BUFFERS) on an 885-player tournament took 488.3 ms
--      and 36,816 shared buffer hits.
--      Root fix: rewrite as an exact disjoint UNION ALL:
--        - Own rows (`tp.user_id = (SELECT auth.uid())`) read directly with
--          zero calls to fn_ca_can_read_tournament_roster (0.55 ms, 54 hits).
--        - Other rows join `public.tournaments auth_t` on
--          `auth_t.id = tp.tournament_id AND fn_ca_can_read_tournament_roster(auth_t.id)`
--          so Postgres pushes `auth_t.id = $1` via equivalence class and runs
--          the authorization check ONCE per tournament instead of once per
--          player row (20.2 ms, 4,617 shared hits -- 24x faster, 8x less I/O).
--      Preserves exact 27-column projection, security_invoker = false, grants,
--      ca_closed_player_labels scrubbing, and fn_ca_can_read_tournament_roster.
--
--   2. public.fn_horse_fund_from_treasury (38.4% of cash next-hand breaches):
--      Migration 20261130134439 added an UNCONDITIONAL
--      `PERFORM 1 FROM public.clubs c WHERE c.id = v_fund_club FOR UPDATE;`
--      before calling fn_horse_fund_from_treasury_before_maintenance_gate.
--      In production 2,057 of 2,057 cash horse reloads over 24h (100.0%) paid
--      from the horse's own club_members wallet (`v_from_treasury = 0`), never
--      touching club treasury. Yet every reload serialized on the single
--      public.clubs row, causing 11-38.6 s settlement:horse_top_ups gaps even
--      during quiet hours.
--      Root fix: delegate both the conditional clubs lock (`IF v_from_treasury > 0`)
--      and the table_seats FOR UPDATE lock + unresolved table_pending_addons
--      check to fn_horse_fund_from_treasury_before_maintenance_gate (which
--      already enforces the exact [clubs if treasury > 0] -> table_seats lock
--      order and refuses over pending add-ons before moving any chip). When
--      the inner body returns `pending_addon_in_flight` and an unresolved
--      table_pending_addons row exists for that seat, release the receipt
--      claim and return the exact `{"success":false,"pending":true,"error":"rebuy_already_pending"}`
--      contract wallets.ts expects.
--
--   3. public.accounting_conversations(conversation_id) (9.3% live Postgres CPU):
--      accounting_conversations (8,867 rows, 2.4 MB) carried only its 5-column
--      primary key and zero index on conversation_id. Every call to
--      fn_messenger_private_accounting_threads and per-message
--      fn_accounting_correction_legacy_identity performed full sequential scans
--      (320 ms mean, 11,946 shared buffer hits per call).
--      Root fix: build idx_accounting_conversations_conversation_id CONCURRENTLY
--      outside the transaction block per the Migration Hygiene Law.
--
-- @replaces-md5: public.fn_horse_fund_from_treasury(uuid,uuid,numeric,uuid)=da0d2dd434d845892698ac84c16e7daf
-- @live-proof: (SELECT (SELECT count(*) = 1 FROM pg_catalog.pg_index i JOIN pg_catalog.pg_class c ON c.oid = i.indexrelid JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace JOIN pg_catalog.pg_class t ON t.oid = i.indrelid WHERE n.nspname = 'public' AND t.relname = 'accounting_conversations' AND c.relname = 'idx_accounting_conversations_conversation_id' AND i.indisvalid AND i.indisready AND i.indislive) AND position('UNION ALL' IN pg_get_viewdef('public.tournament_players_public'::regclass)) > 0 AND position('fn_ca_can_read_tournament_roster(auth_t.id)' IN pg_get_viewdef('public.tournament_players_public'::regclass)) > 0 AND position('ca_closed_player_labels' IN pg_get_viewdef('public.tournament_players_public'::regclass)) > 0 AND md5(pg_get_functiondef('public.fn_horse_fund_from_treasury(uuid,uuid,numeric,uuid)'::regprocedure)) = 'e1a7be4df8e73826123c2f6ba7750067' AND position('FROM public.clubs c WHERE c.id = v_fund_club FOR UPDATE' IN pg_get_functiondef('public.fn_horse_fund_from_treasury(uuid,uuid,numeric,uuid)'::regprocedure)) = 0)

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_accounting_conversations_conversation_id
  ON public.accounting_conversations (conversation_id);

BEGIN;

SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

-- 1. Confirm the concurrent index on accounting_conversations(conversation_id)
--    built cleanly and is valid, ready, and live.
DO $verify_index$
DECLARE
  v_valid boolean;
BEGIN
  SELECT EXISTS (
    SELECT 1
      FROM pg_catalog.pg_index i
      JOIN pg_catalog.pg_class c ON c.oid = i.indexrelid
      JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      JOIN pg_catalog.pg_class t ON t.oid = i.indrelid
     WHERE n.nspname = 'public'
       AND t.relname = 'accounting_conversations'
       AND c.relname = 'idx_accounting_conversations_conversation_id'
       AND i.indisvalid
       AND i.indisready
       AND i.indislive
  ) INTO v_valid;

  IF NOT v_valid THEN
    RAISE EXCEPTION 'idx_accounting_conversations_conversation_id missing or invalid';
  END IF;
END $verify_index$;

-- 2. Rewrite public.tournament_players_public as an exact disjoint UNION ALL
--    so fn_ca_can_read_tournament_roster evaluates once per tournament instead
--    of once per player row, while own-row reads skip the helper altogether.
CREATE OR REPLACE VIEW public.tournament_players_public
WITH (security_invoker = false) AS
SELECT
  tp.id,
  tp.tournament_id,
  tp.user_id,
  CASE
    WHEN closed.id IS NULL THEN tp.username
    WHEN EXISTS (
      SELECT 1
        FROM public.profiles reader
       WHERE reader.id = (SELECT auth.uid() AS uid)
         AND reader.role = ANY (ARRAY['admin'::text, 'superadmin'::text, 'god'::text])
    ) THEN tp.username
    ELSE closed.label
  END AS username,
  tp.chips,
  tp.status,
  tp."position",
  tp.prize,
  tp.rebuys,
  tp.add_on,
  tp.registered_at,
  tp.eliminated_at,
  tp.bounties_collected,
  tp.bounty_winnings,
  tp.mystery_bounty_value,
  tp.current_bounty,
  tp.table_id,
  tp.seat_number,
  tp.chip_count,
  tp.club_id,
  tp.is_satellite_qualifier,
  tp.rebuy_prompt_until,
  tp.push_15m_sent,
  tp.push_2m_sent,
  tp.source_satellite_id,
  tp.elimination_sequence,
  tp.terminal_closed_at
FROM public.tournament_players tp
LEFT JOIN public.ca_closed_player_labels closed ON closed.id = tp.user_id
WHERE tp.user_id = (SELECT auth.uid() AS uid)
UNION ALL
SELECT
  tp.id,
  tp.tournament_id,
  tp.user_id,
  CASE
    WHEN closed.id IS NULL THEN tp.username
    WHEN EXISTS (
      SELECT 1
        FROM public.profiles reader
       WHERE reader.id = (SELECT auth.uid() AS uid)
         AND reader.role = ANY (ARRAY['admin'::text, 'superadmin'::text, 'god'::text])
    ) THEN tp.username
    ELSE closed.label
  END AS username,
  tp.chips,
  tp.status,
  tp."position",
  tp.prize,
  tp.rebuys,
  tp.add_on,
  tp.registered_at,
  tp.eliminated_at,
  tp.bounties_collected,
  tp.bounty_winnings,
  tp.mystery_bounty_value,
  tp.current_bounty,
  tp.table_id,
  tp.seat_number,
  tp.chip_count,
  tp.club_id,
  tp.is_satellite_qualifier,
  tp.rebuy_prompt_until,
  tp.push_15m_sent,
  tp.push_2m_sent,
  tp.source_satellite_id,
  tp.elimination_sequence,
  tp.terminal_closed_at
FROM public.tournament_players tp
JOIN public.tournaments auth_t
  ON auth_t.id = tp.tournament_id
 AND public.fn_ca_can_read_tournament_roster(auth_t.id)
LEFT JOIN public.ca_closed_player_labels closed ON closed.id = tp.user_id
WHERE tp.user_id IS DISTINCT FROM (SELECT auth.uid() AS uid);

REVOKE ALL ON public.tournament_players_public FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.tournament_players_public TO anon, authenticated, service_role; -- security-ok: preserves existing definer view SELECT grant gated by fn_ca_can_read_tournament_roster and ca_closed_player_labels

-- 3. Remove the unconditional `public.clubs FOR UPDATE` lock from
--    public.fn_horse_fund_from_treasury while preserving the exact
--    [clubs if v_from_treasury > 0] -> table_seats lock order, pending-rebuy
--    serialization, and `rebuy_already_pending` contract.
DO $edit_horse_fund$
DECLARE
  v_sig constant regprocedure :=
    'public.fn_horse_fund_from_treasury(uuid,uuid,numeric,uuid)'::regprocedure;
  v_def text := pg_get_functiondef(v_sig);
  v_old constant text := $old$  /* A HORSE IS NEVER FUNDED OVER A PENDING REBUY (20261130134439). One
     rebuy in flight per seat, whoever owns it: the pending row is this bust's
     rebuy. The treasury row then the seat row are locked in the same order
     the funding body below already takes them, so no new lock order exists;
     the seat lock serializes this check with the door that writes pending
     rows. Nothing is debited and the receipt claim is released. */
  PERFORM 1 FROM public.clubs c WHERE c.id = v_fund_club FOR UPDATE;
  PERFORM 1 FROM public.table_seats ts
   WHERE ts.table_id = p_table_id AND ts.user_id = p_user_id AND ts.left_at IS NULL
   FOR UPDATE;
  IF EXISTS (SELECT 1 FROM public.table_pending_addons pa
              WHERE pa.table_id = p_table_id AND pa.user_id = p_user_id
                AND pa.resolved_at IS NULL) THEN
    PERFORM public.fn_release_entry_purchase_claim(
      'horse_funding', p_op_id::text, v_request
    );
    RETURN jsonb_build_object('success', false, 'pending', true, 'error', 'rebuy_already_pending');
  END IF;

  PERFORM public.fn_assert_cash_chip_purchase_table(p_table_id);
  v_response := public.fn_horse_fund_from_treasury_before_maintenance_gate(
    p_table_id, p_user_id, p_amount, p_op_id
  );
  IF NOT COALESCE((v_response->>'success')::boolean, false) THEN
    PERFORM public.fn_release_entry_purchase_claim(
      'horse_funding', p_op_id::text, v_request
    );
    RETURN v_response;
  END IF;$old$;
  v_new constant text := $new$  /* A HORSE IS NEVER FUNDED OVER A PENDING REBUY, WITHOUT SERIALIZING
     WALLET-ONLY REBUYS ON public.clubs (2026-12-14). The funding body below
     locks public.clubs FOR UPDATE ONLY when v_from_treasury > 0, then locks
     public.table_seats FOR UPDATE and refuses with pending_addon_in_flight
     when an unresolved table_pending_addons row or pending Lightning top-up
     intent exists. Delegating both locks and the check to the funding body
     preserves the exact [clubs if treasury > 0] -> table_seats lock order
     and exact pending-rebuy serialization without blocking wallet-paid
     reloads behind unrelated club-row locks. Checking table_pending_addons
     on insufficient club treasury also preserves rebuy_already_pending when
     another reload door already debited the horse's wallet into a pending
     add-on on a low-treasury club. */
  PERFORM public.fn_assert_cash_chip_purchase_table(p_table_id);
  v_response := public.fn_horse_fund_from_treasury_before_maintenance_gate(
    p_table_id, p_user_id, p_amount, p_op_id
  );
  IF NOT COALESCE((v_response->>'success')::boolean, false) THEN
    PERFORM public.fn_release_entry_purchase_claim(
      'horse_funding', p_op_id::text, v_request
    );
    IF v_response->>'error' IN ('pending_addon_in_flight', 'insufficient club treasury')
       AND EXISTS (
         SELECT 1
           FROM public.table_pending_addons pa
          WHERE pa.table_id = p_table_id
            AND pa.user_id = p_user_id
            AND pa.resolved_at IS NULL
       ) THEN
      RETURN jsonb_build_object(
        'success', false,
        'pending', true,
        'error', 'rebuy_already_pending'
      );
    END IF;
    RETURN v_response;
  END IF;$new$;
  v_hits integer;
BEGIN
  IF md5(v_def) = 'e1a7be4df8e73826123c2f6ba7750067' THEN
    RETURN; -- already installed
  END IF;
  IF md5(v_def) IS DISTINCT FROM 'da0d2dd434d845892698ac84c16e7daf' THEN
    RAISE EXCEPTION 'preimage of fn_horse_fund_from_treasury changed: got %', md5(v_def)
      USING ERRCODE = '55000';
  END IF;
  v_hits := (length(v_def) - length(replace(v_def, v_old, ''))) / length(v_old);
  IF v_hits <> 1 THEN
    RAISE EXCEPTION 'fn_horse_fund_from_treasury expected edited block once, found %', v_hits
      USING ERRCODE = '55000';
  END IF;
  EXECUTE replace(v_def, v_old, v_new);
END $edit_horse_fund$;

-- Declare and assert the exact post-image MD5 left installed.
DO $post$
DECLARE
  v_got text := md5(pg_get_functiondef(
    'public.fn_horse_fund_from_treasury(uuid,uuid,numeric,uuid)'::regprocedure
  ));
BEGIN
  IF v_got IS DISTINCT FROM 'e1a7be4df8e73826123c2f6ba7750067' THEN
    RAISE EXCEPTION 'postimage of fn_horse_fund_from_treasury drifted: got %', v_got
      USING ERRCODE = '55000';
  END IF;
END $post$;

-- @probe-for: public.fn_horse_fund_from_treasury
DO $probe$
DECLARE
  v_r jsonb;
  v_view_cnt integer;
BEGIN
  v_r := public.fn_horse_fund_from_treasury(
    gen_random_uuid(), gen_random_uuid(), 10, gen_random_uuid()
  );
  IF v_r->>'success' IS DISTINCT FROM 'false'
     OR v_r->>'error' IS DISTINCT FROM 'table has no club' THEN
    RAISE EXCEPTION 'probe expected table-has-no-club refusal, got %', v_r;
  END IF;

  v_r := public.fn_horse_fund_from_treasury(NULL, NULL, 0, NULL);
  IF v_r->>'success' IS DISTINCT FROM 'false' THEN
    RAISE EXCEPTION 'probe expected invalid-arg refusal, got %', v_r;
  END IF;

  SELECT count(*)::integer
    INTO v_view_cnt
    FROM public.tournament_players_public
   WHERE tournament_id = '00000000-0000-0000-0000-000000000000'::uuid;
  IF v_view_cnt <> 0 THEN
    RAISE EXCEPTION 'probe expected 0 rows for nil tournament_id, got %', v_view_cnt;
  END IF;

  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;

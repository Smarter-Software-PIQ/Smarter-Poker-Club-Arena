#!/usr/bin/env bash
# Native PostgreSQL 17 before/after proof for
# 20261213024000_harden_club_bank_reverse_promo_disburse_and_union_bbj_spin_rpcs.sql:
#   1. Installs all 8 exact live production pre-images and verifies exact MD5 matches.
#   2. Reproduces BEFORE defects on real PG17:
#      - fn_club_bank_reverse accepts a dead/revoked authenticated session (no 28000)
#      - fn_promo_disburse dead scale check silently rounds 10.005 -> 10.01
#      - fn_union_clawback_promo_from_club / fn_union_bbj_backup_transfer /
#        fn_union_promo_send silently round 10.005 -> 10.01
#      - fn_spin_reserve_wallet_fund creates balance-vs-ledger drift on 10.005
#        (union_wallets moves 10.005 while chip_ledger logs 10.01)
#   3. Installs 20261213024000 (verifying pre-image gate, 7 rolled-back probes,
#      and step 10 post-image/proconfig/ACL self-check).
#   4. Proves AFTER invariants on real PG17:
#      - fn_club_bank_reverse raises exact SQLSTATE 28000 on revoked session
#      - All 7 amount-taking doors refuse sub-cent (10.005, 0.004), NaN, <=0, >1e9
#      - Exact-cent 25.58 transfers succeed across all paths with zero wallet-vs-ledger drift
#      - Concurrent AB-BA stress across fn_union_promo_send('bbj_main'),
#        fn_union_fund_bbj_pool, and fn_union_bbj_backup_transfer('promo') completes
#        with ZERO deadlocks (40P01) and exact balance conservation
#      - Duplicate p_op_id replay returns duplicate=true with zero extra balance move
#      - @live-proof evaluates true and cashier-release-contract.sql stripped hashes
#        match all 3 contract functions
set -euo pipefail

HERE=$(cd "$(dirname "$0")" && pwd)
ROOT=$(cd "$HERE/../../.." && pwd)
MIGRATION="$ROOT/supabase/migrations/20261213024000_harden_club_bank_reverse_promo_disburse_and_union_bbj_spin_rpcs.sql"

if [ -n "${PG_BIN:-}" ]; then
  BIN="$PG_BIN"
elif [ -x "/opt/homebrew/opt/postgresql@17/bin/initdb" ]; then
  BIN="/opt/homebrew/opt/postgresql@17/bin"
else
  BIN=$(dirname "$(command -v initdb)")
fi

BASE_TMP="${TMPDIR:-/tmp}"
WORK=$(mktemp -d "${BASE_TMP%/}/cashier-union-secondary-sweep-proof.XXXXXX")
chmod 755 "$WORK"
AS=()
if [ "$(id -u)" = 0 ]; then
  chown postgres "$WORK" 2>/dev/null || true
  AS=(runuser -u postgres --)
fi
cleanup() {
  "${AS[@]}" "$BIN/pg_ctl" -D "$WORK/data" -m immediate stop >/dev/null 2>&1 || true
  rm -rf "$WORK"
}
trap cleanup EXIT

PGPORT=$(python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1",0)); print(s.getsockname()[1]); s.close()')
"${AS[@]}" "$BIN/initdb" -D "$WORK/data" -A trust -U postgres --encoding=UTF8 --locale=C >/dev/null
"${AS[@]}" "$BIN/pg_ctl" -D "$WORK/data" -o "-c listen_addresses=127.0.0.1 -p $PGPORT -c unix_socket_directories='' -c fsync=off" -l "$WORK/pg.log" -w start >/dev/null

PSQL=("$BIN/psql" -h 127.0.0.1 -p "$PGPORT" -U postgres -d postgres -v ON_ERROR_STOP=1 -q)

# 1. Seed minimal schema, helpers, and all 8 exact production pre-images.
"${PSQL[@]}" <<'SQL'
CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE service_role NOLOGIN;

CREATE SCHEMA auth;
CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT NULLIF(COALESCE(
    NULLIF(current_setting('request.jwt.claim.sub', true), ''),
    (NULLIF(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')
  ), '')::uuid;
$$;
CREATE OR REPLACE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$
  SELECT NULLIF(COALESCE(
    NULLIF(current_setting('request.jwt.claim.role', true), ''),
    (NULLIF(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role')
  ), '');
$$;

CREATE OR REPLACE FUNCTION public.fn_caller_is_engine() RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT COALESCE(auth.role(), 'service_role') = 'service_role';
$$;
CREATE OR REPLACE FUNCTION public.fn_caller_session_is_live() RETURNS boolean LANGUAGE plpgsql STABLE AS $$
BEGIN
  IF public.fn_caller_is_engine() THEN
    RETURN true;
  END IF;
  RETURN COALESCE(NULLIF(current_setting('app.test_session_live', true), '')::boolean, false);
END;
$$;
CREATE OR REPLACE FUNCTION public.fn_ca_require_second_factor() RETURNS void LANGUAGE plpgsql AS $$ BEGIN END; $$;
CREATE OR REPLACE FUNCTION public.fn_ca_declare_ledger(
  p_cat text, p_cp text, p_entity uuid, p_meta jsonb, p_idem text, p_skip text[]
) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM set_config('app.ledger_category', COALESCE(p_cat, ''), true);
  PERFORM set_config('app.ledger_counterparty', COALESCE(p_cp, ''), true);
  PERFORM set_config('app.ledger_idempotency_key', COALESCE(p_idem, ''), true);
  IF p_skip IS NOT NULL AND 'union_wallets' = ANY(p_skip) THEN
    PERFORM set_config('app.ledger_autoskip_union_wallets', '1', true);
  END IF;
END;
$$;
CREATE OR REPLACE FUNCTION public.fn_ca_ledger_declaration_save(p_skip text[]) RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_object('saved', true);
$$;
CREATE OR REPLACE FUNCTION public.fn_ca_ledger_declaration_restore(p_saved jsonb) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM set_config('app.ledger_autoskip_union_wallets', '', true);
END;
$$;
CREATE OR REPLACE FUNCTION public.fn_ca_promo_record_grant(
  p_club_id uuid, p_user_id uuid, p_amount numeric, p_source text, p_ref uuid
) RETURNS void LANGUAGE plpgsql AS $$ BEGIN END; $$;
CREATE OR REPLACE FUNCTION public.fn_bbj_parked_reserve(
  p_pool_id uuid, p_bank text
) RETURNS numeric LANGUAGE sql STABLE AS $$
  SELECT 0::numeric;
$$;
CREATE OR REPLACE FUNCTION public.fn_cashier_exact_intent_begin(
  p_kind text, p_club uuid, p_op uuid, p_intent jsonb
) RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_object('state', 'proceed');
$$;
CREATE OR REPLACE FUNCTION public.fn_cashier_exact_intent_finish(
  p_op uuid, p_result jsonb
) RETURNS jsonb LANGUAGE sql AS $$
  SELECT p_result;
$$;
CREATE OR REPLACE FUNCTION public.fn_club_bank_reverse_core_20261004(
  p_transaction_id uuid, p_reason text, p_op_id uuid
) RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_object('success', true, 'reversed', p_transaction_id, 'op_id', p_op_id);
$$;

CREATE TABLE public.unions (
  id uuid PRIMARY KEY,
  owner_id uuid NOT NULL
);
CREATE OR REPLACE FUNCTION public.fn_union_can_manage_wallets(p_union_id uuid, p_uid uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (SELECT 1 FROM public.unions WHERE id = p_union_id AND owner_id = p_uid);
$$;
CREATE TABLE public.union_admins (
  union_id uuid NOT NULL,
  user_id uuid NOT NULL,
  role text NOT NULL
);
CREATE TABLE public.clubs (
  id uuid PRIMARY KEY,
  name text NOT NULL DEFAULT 'Test Club',
  owner_id uuid,
  union_id uuid,
  is_union boolean DEFAULT false,
  chip_treasury numeric NOT NULL DEFAULT 0,
  promo_balance numeric NOT NULL DEFAULT 0,
  updated_at timestamptz DEFAULT now()
);
CREATE TABLE public.union_clubs (
  union_id uuid NOT NULL,
  club_id uuid NOT NULL,
  status text DEFAULT 'active'
);
CREATE TABLE public.club_members (
  club_id uuid NOT NULL,
  user_id uuid NOT NULL,
  role text DEFAULT 'player',
  status text DEFAULT 'active',
  chip_balance numeric NOT NULL DEFAULT 0,
  updated_at timestamptz DEFAULT now(),
  PRIMARY KEY (club_id, user_id)
);
CREATE TABLE public.union_wallets (
  union_id uuid PRIMARY KEY,
  chip_balance numeric NOT NULL DEFAULT 0,
  rake_wallet numeric NOT NULL DEFAULT 0,
  bbj_wallet numeric NOT NULL DEFAULT 0,
  promo_wallet numeric NOT NULL DEFAULT 0,
  spin_reserve_wallet numeric NOT NULL DEFAULT 0,
  updated_at timestamptz DEFAULT now()
);
CREATE TABLE public.bbj_pools (
  id uuid PRIMARY KEY,
  union_id uuid NOT NULL,
  club_id uuid,
  status text NOT NULL DEFAULT 'active',
  main_balance numeric NOT NULL DEFAULT 0,
  backup_balance numeric NOT NULL DEFAULT 0,
  promo_balance numeric NOT NULL DEFAULT 0,
  pool_amount numeric NOT NULL DEFAULT 0,
  total_contributed numeric NOT NULL DEFAULT 0,
  updated_at timestamptz DEFAULT now()
);
CREATE TABLE public.union_wallet_transactions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  union_id uuid NOT NULL,
  club_id uuid,
  wallet text NOT NULL,
  direction text NOT NULL,
  amount numeric NOT NULL,
  balance_after numeric NOT NULL,
  tx_type text NOT NULL,
  period_id uuid,
  notes text,
  created_by uuid,
  created_at timestamptz DEFAULT now()
);
CREATE UNIQUE INDEX uq_union_wallet_tx_op
  ON public.union_wallet_transactions (union_id, tx_type, period_id)
  WHERE period_id IS NOT NULL;
CREATE TABLE public.chip_transactions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  club_id uuid,
  from_user_id uuid,
  to_user_id uuid,
  amount numeric NOT NULL,
  transaction_type text NOT NULL,
  notes text,
  balance_after numeric,
  metadata jsonb,
  created_at timestamptz DEFAULT now()
);
CREATE TABLE public.chip_ledger (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  performed_by uuid,
  from_type text,
  from_entity_id uuid,
  from_label text,
  to_type text,
  to_entity_id uuid,
  to_label text,
  amount numeric NOT NULL,
  category text,
  club_id uuid,
  union_id uuid,
  description text,
  pre_from_balance numeric,
  post_from_balance numeric,
  pre_to_balance numeric,
  post_to_balance numeric,
  created_at timestamptz DEFAULT now()
);

CREATE OR REPLACE FUNCTION public.fn_club_bank_reverse(p_transaction_id uuid, p_reason text DEFAULT NULL::text, p_op_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_club uuid; v_amount numeric; v_intent jsonb; v_gate jsonb; v_result jsonb;
BEGIN
  -- Staff action: second factor when its policy row says so (20261211030036).
  PERFORM public.fn_ca_require_second_factor();
  IF p_op_id IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'A Retry Key Is Required'); END IF;
  SELECT club_id, amount INTO v_club, v_amount
    FROM public.chip_transactions WHERE id = p_transaction_id;
  v_intent := jsonb_build_object(
    'actor', auth.uid(), 'club', v_club, 'action', 'club_bank_reversal',
    'referenced_transaction', p_transaction_id, 'amount', v_amount,
    'reason', coalesce(nullif(btrim(p_reason), ''), 'Club Bank Send Reversed'));
  v_gate := public.fn_cashier_exact_intent_begin('club_bank_reversal', v_club, p_op_id, v_intent);
  IF v_gate ->> 'state' = 'return' THEN RETURN v_gate -> 'response'; END IF;
  v_result := public.fn_club_bank_reverse_core_20261004(p_transaction_id, p_reason, p_op_id);
  RETURN public.fn_cashier_exact_intent_finish(p_op_id, v_result);
END
$function$;

CREATE OR REPLACE FUNCTION public.fn_promo_disburse(p_source_kind text, p_source_id uuid, p_target_kind text, p_target_id uuid, p_amount numeric, p_note text DEFAULT NULL::text, p_club_id uuid DEFAULT NULL::uuid, p_op_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_actor    uuid := auth.uid();
  v_service  boolean := public.fn_caller_is_engine();
  v_amt      numeric := round(COALESCE(p_amount, 0), 2);
  v_op       uuid := COALESCE(p_op_id, gen_random_uuid());
  v_src      text := lower(COALESCE(p_source_kind, ''));
  v_tgt      text := lower(COALESCE(p_target_kind, ''));
  v_avail    numeric;
  v_after    numeric;
  v_to_after numeric;
  v_club     uuid;
  v_union    uuid;
  v_prior    record;
  v_tx       uuid;
  v_lands_as text;
  v_member_skip text := current_setting('app.ledger_autoskip_club_members', true);
BEGIN
  -- A dead session moves no money and changes no role (20261211232145).
  IF NOT public.fn_caller_session_is_live() THEN
    RAISE EXCEPTION 'SESSION_REVOKED: this session is signed out - sign in again' USING ERRCODE = '28000';
  END IF;
  IF v_actor IS NULL AND NOT v_service THEN
    RETURN jsonb_build_object('success', false, 'error', 'Not Authenticated');
  END IF;
  IF v_src NOT IN ('union', 'club') THEN
    RETURN jsonb_build_object('success', false, 'error', 'source must be union or club');
  END IF;
  IF v_tgt NOT IN ('club', 'player') THEN
    RETURN jsonb_build_object('success', false, 'error', 'target must be club or player');
  END IF;
  IF v_src = 'club' AND v_tgt = 'club' THEN
    RETURN jsonb_build_object('success', false, 'error', 'a club disburses promo to its players, not to a club');
  END IF;
  IF p_source_id IS NULL OR p_target_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'source and target are required');
  END IF;

  -- ONE DISBURSEMENT PER RETRY KEY (2026-12-10). The receipt read below used
  -- to run before any lock, so a second call with the same op id that read
  -- "no receipt" while the first was still open, and then took the club lane
  -- after the first committed, paid a second time. The key is now held first:
  -- the second call waits here for the first to finish and then reads its
  -- receipt (each statement of a read-committed caller takes a new snapshot).
  IF p_op_id IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('promo-disburse-op:' || v_op::text, 0));
  END IF;

  SELECT id, amount, metadata INTO v_prior
    FROM chip_transactions
   WHERE transaction_type = 'promo_disbursement'
     AND metadata ->> 'op_id' = v_op::text
   LIMIT 1;
  IF FOUND THEN
    RETURN jsonb_build_object('success', true, 'replayed', true,
      'transaction_id', v_prior.id, 'amount', v_prior.amount,
      'source_after', (v_prior.metadata ->> 'source_after')::numeric,
      'recipient_after', (v_prior.metadata ->> 'recipient_after')::numeric);
  END IF;

  IF v_amt <= 0 THEN
    RETURN jsonb_build_object('success', false, 'error', 'Amount Must Be Greater Than Zero');
  END IF;
  IF v_amt <> round(v_amt, 2) THEN
    RETURN jsonb_build_object('success', false, 'error', 'Chips Move In Hundredths At Most');
  END IF;
  IF v_amt > 1e9 THEN
    RETURN jsonb_build_object('success', false, 'error', 'Amount Exceeds The Single Send Limit');
  END IF;

  IF v_src = 'union' THEN
    v_union := p_source_id;
    IF NOT v_service AND NOT EXISTS (
         SELECT 1 FROM unions u WHERE u.id = v_union AND u.owner_id = v_actor) THEN
      RETURN jsonb_build_object('success', false, 'error', 'Only The Union Owner May Disburse Union Promo');
    END IF;
  ELSE
    v_club := p_source_id;
    IF NOT v_service AND NOT EXISTS (
         SELECT 1 FROM clubs c WHERE c.id = v_club AND c.owner_id = v_actor)
       AND NOT EXISTS (
         SELECT 1 FROM club_members m
          WHERE m.club_id = v_club AND m.user_id = v_actor
            AND m.role IN ('owner', 'co_owner')) THEN
      RETURN jsonb_build_object('success', false, 'error', 'Only The Club Owner May Disburse Club Promo');
    END IF;
  END IF;

  IF v_tgt = 'club' THEN
    IF NOT EXISTS (SELECT 1 FROM union_clubs uc
                    WHERE uc.union_id = v_union AND uc.club_id = p_target_id) THEN
      RETURN jsonb_build_object('success', false, 'error', 'That Club Is Not In This Union');
    END IF;
    v_club := p_target_id;
  ELSE
    IF v_src = 'union' THEN
      v_club := p_club_id;
      IF v_club IS NULL THEN
        SELECT m.club_id INTO v_club
          FROM club_members m
         WHERE (EXISTS(SELECT 1 FROM union_clubs uc WHERE uc.club_id=m.club_id AND uc.union_id=v_union)
                 OR (m.club_id=v_union AND EXISTS(SELECT 1 FROM clubs c WHERE c.id=v_union AND c.union_id=v_union AND c.is_union IS TRUE)))
           AND m.user_id = p_target_id
           AND COALESCE(m.status, 'active') IN ('active', 'approved')
         ORDER BY m.updated_at DESC NULLS LAST
         LIMIT 1;
      END IF;
      IF v_club IS NULL THEN
        RETURN jsonb_build_object('success', false, 'error', 'That Player Is Not In Any Club Of This Union');
      END IF;
      IF NOT EXISTS (SELECT 1 FROM union_clubs uc
                      WHERE uc.union_id = v_union AND uc.club_id = v_club)
         AND NOT (v_club=v_union AND EXISTS(SELECT 1 FROM clubs c
                    WHERE c.id=v_union AND c.union_id=v_union AND c.is_union IS TRUE)) THEN
        RETURN jsonb_build_object('success', false, 'error', 'That Club Is Not In This Union');
      END IF;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM club_members m
                    WHERE m.club_id = v_club AND m.user_id = p_target_id
                      AND COALESCE(m.status, 'active') IN ('active', 'approved')) THEN
      RETURN jsonb_build_object('success', false, 'error', 'That Player Is Not An Active Member Of That Club');
    END IF;
  END IF;

  IF NOT pg_try_advisory_xact_lock(hashtextextended('agent-agreement:'||v_club::text,0)) OR NOT pg_try_advisory_xact_lock(hashtextextended('cashier-hierarchy:'||v_club::text,0)) THEN RAISE EXCEPTION 'promo_cashier_lane_busy' USING ERRCODE='55P03'; END IF;

  IF v_src = 'union' THEN
    SELECT COALESCE(promo_wallet, 0) INTO v_avail
      FROM union_wallets WHERE union_id = v_union FOR UPDATE;
    IF v_avail IS NULL THEN
      RETURN jsonb_build_object('success', false, 'error', 'Union Wallet Not Found');
    END IF;
    IF v_avail < v_amt THEN
      RETURN jsonb_build_object('success', false, 'error', 'Insufficient Promo Balance',
                                'available', v_avail, 'requested', v_amt);
    END IF;

    PERFORM public.fn_ca_declare_ledger('promo', 'union_wallet', v_union, NULL,
                                        'promo_disburse:' || v_op::text, ARRAY['union_wallets']);
    PERFORM set_config('app.ledger_counterparty_label', 'union_wallets.promo_wallet', true);
    PERFORM set_config('app.ledger_correlation', v_op::text, true);

    UPDATE union_wallets
       SET promo_wallet = promo_wallet - v_amt, updated_at = now()
     WHERE union_id = v_union
     RETURNING round(promo_wallet, 2) INTO v_after;
  ELSE
    SELECT COALESCE(promo_balance, 0) INTO v_avail
      FROM clubs WHERE id = v_club FOR UPDATE;
    IF v_avail IS NULL THEN
      RETURN jsonb_build_object('success', false, 'error', 'Club Not Found');
    END IF;
    IF v_avail < v_amt THEN
      RETURN jsonb_build_object('success', false, 'error', 'Insufficient Promo Balance',
                                'available', v_avail, 'requested', v_amt);
    END IF;

    PERFORM public.fn_ca_declare_ledger('promo', 'promo_wallet', v_club, NULL,
                                        'promo_disburse:' || v_op::text, ARRAY['clubs']);
    PERFORM set_config('app.ledger_counterparty_label', 'clubs.promo_balance', true);
    PERFORM set_config('app.ledger_correlation', v_op::text, true);

    UPDATE clubs
       SET promo_balance = promo_balance - v_amt, updated_at = now()
     WHERE id = v_club
     RETURNING round(promo_balance, 2) INTO v_after;
  END IF;

  IF v_tgt = 'club' THEN
    v_lands_as := 'club_promo_wallet';
    UPDATE clubs
       SET promo_balance = COALESCE(promo_balance, 0) + v_amt, updated_at = now()
     WHERE id = v_club
     RETURNING round(promo_balance, 2) INTO v_to_after;
  ELSE
    v_lands_as := 'ordinary_chips';
    -- The common member writer has no source-column label. This promo door
    -- owns its exact union-promo leg; leave every other caller's writer alone.
    IF v_src = 'union' THEN
      PERFORM set_config('app.ledger_autoskip_club_members', '1', true);
    END IF;
    UPDATE club_members
       SET chip_balance = COALESCE(chip_balance, 0) + v_amt, updated_at = now()
     WHERE club_id = v_club AND user_id = p_target_id
     RETURNING round(chip_balance, 2) INTO v_to_after;
    IF v_src = 'union' THEN
      INSERT INTO public.chip_ledger
        (performed_by,from_type,from_entity_id,from_label,to_type,to_entity_id,to_label,
         amount,category,club_id,union_id,description,
         pre_from_balance,post_from_balance,pre_to_balance,post_to_balance)
      VALUES
        (COALESCE(v_actor,'2d1cd6c3-5700-4af9-a271-d4863fdab20d'::uuid),
         'union_wallet',v_union,'union_wallets.promo_wallet',
         'player_wallet',p_target_id,'club_members.chip_balance',
         v_amt,'promo',v_club,v_union,'Union Promo Disbursement',
         v_avail,v_after,v_to_after-v_amt,v_to_after);
      PERFORM set_config('app.ledger_autoskip_club_members',COALESCE(v_member_skip,''),true);
    END IF;
  END IF;

  PERFORM set_config('app.ledger_autoskip_union_wallets', '', true);
  PERFORM set_config('app.ledger_autoskip_clubs', '', true);

  IF v_to_after IS NULL THEN
    RAISE EXCEPTION 'promo disbursement credit found no row: % %', v_tgt, p_target_id;
  END IF;

  INSERT INTO chip_transactions
    (club_id, from_user_id, to_user_id, amount, transaction_type, notes, metadata, balance_after)
  VALUES
    (v_club, v_actor,
     CASE WHEN v_tgt = 'player' THEN p_target_id END,
     v_amt, 'promo_disbursement',
     COALESCE(NULLIF(btrim(p_note), ''), 'Promo Disbursement'),
     jsonb_build_object('op_id', v_op,
                        'source_kind', v_src, 'source_id', p_source_id,
                        'target_kind', v_tgt, 'target_id', p_target_id,
                        'authorised_by', v_actor,
                        'source_after', v_after,
                        'recipient_after', v_to_after,
                        'lands_as', v_lands_as),
     v_to_after)
  RETURNING id INTO v_tx;

  IF v_src = 'union' THEN
    INSERT INTO union_wallet_transactions
      (union_id, club_id, wallet, direction, amount, balance_after, tx_type, notes, created_by)
    VALUES
      (v_union, v_club, 'promo_wallet', 'debit', v_amt, v_after, 'promo_disbursement',
       COALESCE(NULLIF(btrim(p_note), ''), 'Promo disbursed by the union owner')
         || ' (' || v_tgt || ')',
       v_actor);
  END IF;

  RETURN jsonb_build_object('success', true, 'replayed', false,
    'transaction_id', v_tx, 'op_id', v_op, 'amount', v_amt,
    'source_kind', v_src, 'target_kind', v_tgt, 'club_id', v_club,
    'source_after', v_after, 'recipient_after', v_to_after,
    'lands_as', v_lands_as);
END
$function$;

CREATE OR REPLACE FUNCTION public.fn_union_clawback_promo_from_club(p_union_id uuid, p_club_id uuid, p_amount numeric, p_notes text DEFAULT NULL::text, p_op_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid       uuid := auth.uid();
  v_amt       numeric := round(COALESCE(p_amount, 0), 2);
  v_op        uuid := COALESCE(p_op_id, gen_random_uuid());
  v_is_lead   boolean;
  v_club_name text;
  v_pot_after numeric;
  v_after     numeric;
  v_note      text;
BEGIN
  -- A dead session moves no money and changes no role (20261211015845).
  IF NOT public.fn_caller_session_is_live() THEN
    RAISE EXCEPTION 'SESSION_REVOKED: this session is signed out - sign in again' USING ERRCODE = '28000';
  END IF;
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'not authenticated');
  END IF;
  IF v_amt <= 0 THEN
    RETURN jsonb_build_object('success', false, 'error', 'amount must be > 0');
  END IF;
  IF v_amt > 1e9 THEN
    RETURN jsonb_build_object('success', false, 'error', 'Amount Exceeds The Single Send Limit');
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM union_admins ua
     WHERE ua.union_id = p_union_id AND ua.user_id = v_uid AND ua.role = 'union_lead'
  ) OR EXISTS (
    SELECT 1 FROM unions u WHERE u.id = p_union_id AND u.owner_id = v_uid
  ) INTO v_is_lead;
  IF NOT v_is_lead THEN
    RETURN jsonb_build_object('success', false, 'error', 'union lead access required');
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM union_clubs uc WHERE uc.union_id = p_union_id AND uc.club_id = p_club_id
  ) THEN
    RETURN jsonb_build_object('success', false, 'error', 'club is not in this union');
  END IF;

  PERFORM 1 FROM union_wallets WHERE union_id = p_union_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'union wallet not found');
  END IF;
  SELECT c.name INTO v_club_name FROM clubs c WHERE c.id = p_club_id FOR UPDATE;
  IF v_club_name IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'club not found');
  END IF;
  v_note := COALESCE(NULLIF(btrim(p_notes), ''),
                     'Promo Pulled Back From ' || v_club_name || ' Promo Wallet');

  PERFORM public.fn_ca_declare_ledger('promo', 'union_wallet', p_union_id, NULL,
    'union_promo_clawback:' || v_op::text, ARRAY['union_wallets']);
  PERFORM set_config('app.ledger_correlation', v_op::text, true);
  PERFORM set_config('app.ledger_counterparty_label', 'union_wallets.promo_wallet', true);

  UPDATE clubs
     SET promo_balance = COALESCE(promo_balance, 0) - v_amt, updated_at = now()
   WHERE id = p_club_id AND COALESCE(promo_balance, 0) >= v_amt
   RETURNING promo_balance INTO v_pot_after;
  IF NOT FOUND THEN
    PERFORM set_config('app.ledger_autoskip_union_wallets', '', true);
    RETURN jsonb_build_object('success', false, 'error', 'insufficient club promo wallet balance',
      'club_promo', (SELECT COALESCE(promo_balance, 0) FROM clubs WHERE id = p_club_id),
      'requested', v_amt);
  END IF;

  UPDATE union_wallets
     SET promo_wallet = COALESCE(promo_wallet, 0) + v_amt, updated_at = now()
   WHERE union_id = p_union_id
   RETURNING promo_wallet INTO v_after;
  PERFORM set_config('app.ledger_autoskip_union_wallets', '', true);

  INSERT INTO union_wallet_transactions
    (union_id, club_id, wallet, direction, amount, balance_after, tx_type, period_id, notes, created_by)
  VALUES
    (p_union_id, p_club_id, 'promo_wallet', 'credit', v_amt, v_after, 'promo_clawback', v_op,
     v_note, v_uid);

  INSERT INTO chip_transactions
    (club_id, from_user_id, to_user_id, amount, transaction_type, notes, balance_after, metadata)
  VALUES
    (p_club_id, v_uid, NULL, v_amt, 'union_promo_clawback', v_note, v_pot_after,
     jsonb_build_object('union_id', p_union_id, 'op_id', v_op,
                        'source', 'club_promo_wallet',
                        'club_promo_after', v_pot_after,
                        'union_promo_after', v_after));

  RETURN jsonb_build_object('success', true, 'amount', v_amt, 'op_id', v_op,
                            'club_promo_after', v_pot_after, 'promo_after', v_after);
EXCEPTION WHEN unique_violation THEN
  RETURN jsonb_build_object('success', false, 'duplicate', true,
                            'error', 'operation already processed');
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_union_bbj_backup_transfer(p_union_id uuid, p_amount numeric, p_destination text, p_op_id uuid, p_created_by uuid DEFAULT NULL::uuid, p_notes text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_amt     numeric := round(COALESCE(p_amount, 0), 2);
  v_pool_id uuid;
  v_backup  numeric;
  v_main    numeric;
  v_promo_after numeric;
  v_res jsonb;
BEGIN
  IF v_amt <= 0 THEN
    RETURN jsonb_build_object('success', false, 'error', 'amount must be > 0');
  END IF;
  IF p_destination NOT IN ('main', 'promo') THEN
    RETURN jsonb_build_object('success', false, 'error', 'destination must be main or promo');
  END IF;
  IF p_op_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'op_id_required');
  END IF;

  SELECT id, COALESCE(backup_balance,0), COALESCE(main_balance,0)
    INTO v_pool_id, v_backup, v_main
    FROM bbj_pools
   WHERE union_id = p_union_id AND status = 'active'
   FOR UPDATE;

  IF v_pool_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'no active BBJ pool for this union');
  END IF;
  IF v_backup-public.fn_bbj_parked_reserve(v_pool_id,'backup') < v_amt THEN
    RETURN jsonb_build_object('success', false, 'error', 'insufficient backup balance',
                              'available', v_backup-public.fn_bbj_parked_reserve(v_pool_id,'backup'), 'requested', v_amt);
  END IF;

  IF p_destination = 'main' THEN
    -- A bank move inside the pool: declared, recorded, idempotent on the op id.
    v_res := public.fn_bbj_move_between_banks(v_pool_id, 'backup', 'main', v_amt,
               COALESCE(NULLIF(p_notes, ''), 'union owner: BBJ backup -> main jackpot'),
               'union-backup-transfer:' || p_op_id::text);
    IF (v_res->>'ok')::boolean IS DISTINCT FROM true THEN
      RETURN jsonb_build_object('success', false, 'error', COALESCE(v_res->>'reason', 'move refused'));
    END IF;
    IF (v_res->>'replayed')::boolean THEN
      RETURN jsonb_build_object('success', false, 'duplicate', true, 'error', 'operation already processed');
    END IF;

    -- 'bbj_wallet', not 'bbj_pool': the CHECK constraint on this table lists
    -- six wallet names and bbj_pool is not one of them. The chips never left
    -- the BBJ system, they changed bank inside it.
    INSERT INTO union_wallet_transactions
      (union_id, wallet, direction, amount, balance_after, tx_type, period_id, notes, created_by)
    VALUES
      (p_union_id, 'bbj_wallet', 'debit', v_amt, v_main + v_amt, 'bbj_backup_to_main', p_op_id,
       COALESCE(NULLIF(p_notes, ''), 'BBJ backup -> main jackpot'), p_created_by);

    RETURN jsonb_build_object('success', true, 'destination', 'main', 'amount', v_amt,
                              'pool_id', v_pool_id,
                              'backup_after', v_backup - v_amt,
                              'main_after', v_main + v_amt);
  END IF;

  /* DECLARED (Phase 4.3): the reserve leaves the pool for the union's promo
     wallet. The pool debit is journalled bbj_pool -> union_wallet; the wallet
     credit is autoskipped so the one move is one leg. */
  PERFORM public.fn_ca_declare_ledger('promo', 'union_wallet', p_union_id, NULL,
                                      'bbj_backup_to_promo:' || p_op_id::text, ARRAY['union_wallets']);
  PERFORM set_config('app.ledger_counterparty_label', 'union_wallets.promo_wallet', true);
  UPDATE bbj_pools
     SET backup_balance = COALESCE(backup_balance,0) - v_amt, updated_at = now()
   WHERE id = v_pool_id;
  PERFORM set_config('app.ledger_category', '', true);
  PERFORM set_config('app.ledger_counterparty', '', true);
  PERFORM set_config('app.ledger_counterparty_entity', '', true);
  PERFORM set_config('app.ledger_idempotency_key', '', true);

  INSERT INTO union_wallets (union_id, promo_wallet)
  VALUES (p_union_id, v_amt)
  ON CONFLICT (union_id) DO UPDATE
    SET promo_wallet = COALESCE(union_wallets.promo_wallet, 0) + EXCLUDED.promo_wallet,
        updated_at = now()
  RETURNING promo_wallet INTO v_promo_after;
  PERFORM set_config('app.ledger_autoskip_union_wallets', '', true);

  IF v_promo_after IS NULL THEN
    RAISE EXCEPTION 'promo wallet credit failed for union %', p_union_id;
  END IF;

  INSERT INTO union_wallet_transactions
    (union_id, wallet, direction, amount, balance_after, tx_type, period_id, notes, created_by)
  VALUES
    (p_union_id, 'promo_wallet', 'credit', v_amt, v_promo_after, 'bbj_backup_to_promo', p_op_id,
     COALESCE(NULLIF(p_notes, ''), 'BBJ backup -> promo wallet'), p_created_by);

  RETURN jsonb_build_object('success', true, 'destination', 'promo', 'amount', v_amt,
                            'pool_id', v_pool_id,
                            'backup_after', v_backup - v_amt,
                            'promo_after', v_promo_after);
EXCEPTION WHEN unique_violation THEN
  RETURN jsonb_build_object('success', false, 'duplicate', true,
                            'error', 'operation already processed');
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_union_fund_bbj_pool(p_union_id uuid, p_amount numeric, p_main_pct numeric DEFAULT 50, p_backup_pct numeric DEFAULT 25, p_promo_pct numeric DEFAULT 25, p_notes text DEFAULT NULL::text, p_created_by uuid DEFAULT NULL::uuid, p_op_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE
  v_balance numeric;
  v_after numeric;
  v_pool_id uuid;
  v_main numeric;
  v_backup numeric;
  v_promo numeric;
BEGIN
  IF p_amount IS NULL OR p_amount <= 0 OR p_amount <> round(p_amount, 2) THEN
    RETURN jsonb_build_object('success', false, 'error', 'amount must be > 0, to two decimals');
  END IF;
  IF ROUND(COALESCE(p_main_pct,0) + COALESCE(p_backup_pct,0) + COALESCE(p_promo_pct,0)) <> 100 THEN
    RETURN jsonb_build_object('success', false, 'error', 'split percentages must total 100');
  END IF;

  SELECT id INTO v_pool_id FROM bbj_pools WHERE union_id = p_union_id AND status = 'active' FOR UPDATE;
  IF v_pool_id IS NULL THEN
    RAISE EXCEPTION 'no active BBJ pool for union %', p_union_id;
  END IF;

  SELECT chip_balance INTO v_balance FROM union_wallets
   WHERE union_id = p_union_id FOR UPDATE;
  IF v_balance IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'union wallet not found');
  END IF;
  IF v_balance < p_amount THEN
    RETURN jsonb_build_object('success', false, 'error', 'insufficient union chip balance',
                              'balance', v_balance, 'requested', p_amount);
  END IF;

  /* DECLARED (Phase 4.3): one move, union bank -> the pool's banks. The
     union-side write is autoskipped; the pool-side writes are journalled as
     union_wallet -> bbj_pool, one leg per bank, which is what the per-bank
     reconcile reads. */
  PERFORM set_config('app.ledger_autoskip_union_wallets', '1', true);
  UPDATE union_wallets
     SET chip_balance = chip_balance - p_amount, updated_at = NOW()
   WHERE union_id = p_union_id
   RETURNING chip_balance INTO v_after;
  PERFORM set_config('app.ledger_autoskip_union_wallets', '', true);

  v_main   := ROUND(p_amount * p_main_pct / 100.0, 2);
  v_backup := ROUND(p_amount * p_backup_pct / 100.0, 2);
  v_promo  := ROUND(p_amount - v_main - v_backup, 2);
  PERFORM public.fn_ca_declare_ledger('transfer', 'union_wallet', p_union_id, NULL,
                                      CASE WHEN p_op_id IS NULL THEN NULL ELSE 'bbj_fund:' || p_op_id::text END, NULL);
  PERFORM set_config('app.ledger_counterparty_label', 'union_wallets.chip_balance', true);
  UPDATE bbj_pools
     SET main_balance      = COALESCE(main_balance, 0) + v_main,
         backup_balance    = COALESCE(backup_balance, 0) + v_backup,
         promo_balance     = COALESCE(promo_balance, 0) + v_promo,
         total_contributed = COALESCE(total_contributed, 0) + p_amount,
         updated_at        = NOW()
   WHERE id = v_pool_id;
  PERFORM set_config('app.ledger_category', '', true);
  PERFORM set_config('app.ledger_counterparty', '', true);
  PERFORM set_config('app.ledger_counterparty_entity', '', true);
  PERFORM set_config('app.ledger_idempotency_key', '', true);

  INSERT INTO union_wallet_transactions (
    union_id, wallet, direction, amount, balance_after, tx_type, period_id, notes, created_by
  ) VALUES (
    p_union_id, 'chip_balance', 'debit', p_amount, v_after, 'bbj_fund',
    p_op_id, COALESCE(NULLIF(p_notes, ''), 'Union bank -> shared BBJ pool'), p_created_by
  );

  RETURN jsonb_build_object(
    'success', true, 'amount', p_amount, 'pool_id', v_pool_id,
    'main', v_main, 'backup', v_backup, 'promo', v_promo,
    'union_balance_after', v_after
  );
EXCEPTION WHEN unique_violation THEN
  RETURN jsonb_build_object('success', false, 'duplicate', true,
                            'error', 'operation already processed');
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_union_promo_send(p_union_id uuid, p_amount numeric, p_destination text, p_club_id uuid, p_op_id uuid, p_created_by uuid DEFAULT NULL::uuid, p_notes text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_amt        numeric := round(COALESCE(p_amount, 0), 2);
  v_actor      uuid := COALESCE(p_created_by, auth.uid());
  v_promo      numeric;
  v_after      numeric;
  v_club_after numeric;
  v_pool_id    uuid;
  v_club_name  text;
  v_note       text;
BEGIN
  IF COALESCE(auth.role(), '') <> 'service_role'
     AND NOT public.fn_union_can_manage_wallets(p_union_id, auth.uid()) THEN
    RETURN jsonb_build_object('success', false,
      'error', 'Only the union owner, co-owner or an admin can send from union wallets.');
  END IF;
  IF v_amt <= 0 THEN
    RETURN jsonb_build_object('success', false, 'error', 'amount must be > 0');
  END IF;
  IF p_destination NOT IN ('club', 'bbj_main') THEN
    RETURN jsonb_build_object('success', false, 'error', 'destination must be club or bbj_main');
  END IF;
  IF p_op_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'op_id_required');
  END IF;

  SELECT COALESCE(promo_wallet, 0) INTO v_promo
    FROM union_wallets WHERE union_id = p_union_id FOR UPDATE;
  IF v_promo IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'union wallet not found');
  END IF;
  IF v_promo < v_amt THEN
    RETURN jsonb_build_object('success', false, 'error', 'insufficient promo balance',
                              'available', v_promo, 'requested', v_amt);
  END IF;

  IF p_destination = 'club' THEN
    IF p_club_id IS NULL THEN
      RETURN jsonb_build_object('success', false, 'error', 'club_id required');
    END IF;
    -- A union may only fund ITS OWN clubs. Without this a promo transfer is a
    -- chip mint into any club in the database.
    IF NOT EXISTS (SELECT 1 FROM union_clubs uc
                    WHERE uc.union_id = p_union_id AND uc.club_id = p_club_id) THEN
      RETURN jsonb_build_object('success', false, 'error', 'club is not in this union');
    END IF;
    SELECT c.name INTO v_club_name FROM clubs c WHERE c.id = p_club_id FOR UPDATE;
    IF v_club_name IS NULL THEN
      RETURN jsonb_build_object('success', false, 'error', 'club not found');
    END IF;
    v_note := COALESCE(NULLIF(btrim(p_notes), ''), 'Union Promo Wallet To ' || v_club_name || ' Promo Wallet');

    -- CHIP STANDARD 2.4: ONE journal row, union_wallet -> promo_wallet(club).
    -- The union_wallets trigger is skipped; the clubs trigger writes the row
    -- with the union wallet as its counterparty.
    PERFORM public.fn_ca_declare_ledger('promo_send', 'union_wallet', p_union_id, NULL,
      'union_promo_to_club:' || p_op_id::text, ARRAY['union_wallets']);
    PERFORM set_config('app.ledger_counterparty_label', 'union_wallets.promo_wallet', true);
    PERFORM set_config('app.ledger_correlation', p_op_id::text, true);

    UPDATE union_wallets SET promo_wallet = promo_wallet - v_amt, updated_at = now()
     WHERE union_id = p_union_id RETURNING promo_wallet INTO v_after;

    -- THE CLUB'S PROMO WALLET. Not chip_treasury: that is the Club Bank, and
    -- a promo send that lands there is a promo send nobody can find.
    UPDATE clubs SET promo_balance = COALESCE(promo_balance, 0) + v_amt, updated_at = now()
     WHERE id = p_club_id RETURNING promo_balance INTO v_club_after;

    PERFORM set_config('app.ledger_autoskip_union_wallets', '', true);

    INSERT INTO union_wallet_transactions
      (union_id, club_id, wallet, direction, amount, balance_after, tx_type, period_id, notes, created_by)
    VALUES
      (p_union_id, p_club_id, 'promo_wallet', 'debit', v_amt, v_after, 'promo_to_club', p_op_id,
       v_note, v_actor);

    INSERT INTO chip_transactions
      (club_id, from_user_id, to_user_id, amount, transaction_type, notes, balance_after, metadata)
    VALUES
      (p_club_id, v_actor, NULL, v_amt, 'union_promo_to_club', v_note, v_club_after,
       jsonb_build_object('union_id', p_union_id, 'op_id', p_op_id,
                          'destination', 'club_promo_wallet',
                          'union_promo_after', v_after,
                          'club_promo_after', v_club_after));

    RETURN jsonb_build_object('success', true, 'destination', 'club', 'amount', v_amt,
                              'promo_after', v_after,
                              'club_promo_after', v_club_after,
                              'club_treasury_after', NULL);
  END IF;

  -- destination = 'bbj_main'
  -- CHIP STANDARD (2026-09-05): this branch is a jackpot door and declares
  -- itself like every other one (Phase 4.3). ONE journal row,
  -- union_wallet -> bbj_pool (bbj_pools.main_balance), keyed on the
  -- operation, so the BBJ meter sees the seed and nothing lands in suspense.
  PERFORM public.fn_ca_declare_ledger('promo_send', 'union_wallet', p_union_id, NULL,
    'union_promo_to_bbj:' || p_op_id::text, ARRAY['union_wallets']);
  PERFORM set_config('app.ledger_counterparty_label', 'union_wallets.promo_wallet', true);
  PERFORM set_config('app.ledger_correlation', p_op_id::text, true);

  UPDATE union_wallets SET promo_wallet = promo_wallet - v_amt, updated_at = now()
   WHERE union_id = p_union_id RETURNING promo_wallet INTO v_after;

  UPDATE bbj_pools
     SET main_balance = COALESCE(main_balance,0) + v_amt,
         pool_amount  = COALESCE(pool_amount,0)  + v_amt,
         updated_at   = now()
   WHERE union_id = p_union_id AND status = 'active'
   RETURNING id INTO v_pool_id;
  IF v_pool_id IS NULL THEN
    RAISE EXCEPTION 'no active BBJ pool for union %', p_union_id;
  END IF;
  PERFORM set_config('app.ledger_autoskip_union_wallets', '', true);

  INSERT INTO union_wallet_transactions
    (union_id, wallet, direction, amount, balance_after, tx_type, period_id, notes, created_by)
  VALUES
    (p_union_id, 'promo_wallet', 'debit', v_amt, v_after, 'promo_to_bbj_main', p_op_id,
     COALESCE(NULLIF(p_notes, ''), 'Promo wallet -> main jackpot'), v_actor);

  RETURN jsonb_build_object('success', true, 'destination', 'bbj_main', 'amount', v_amt,
                            'promo_after', v_after, 'pool_id', v_pool_id);
EXCEPTION WHEN unique_violation THEN
  RETURN jsonb_build_object('success', false, 'duplicate', true,
                            'error', 'operation already processed');
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_spin_reserve_wallet_fund(p_union_id uuid, p_amount numeric, p_from_wallet text DEFAULT NULL::text, p_note text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v_from numeric; v_after numeric; v_res numeric; v_saved jsonb;
BEGIN
  IF COALESCE(p_amount,0) <= 0 THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'amount_must_be_positive');
  END IF;

  /* NOT FROM NOWHERE (2026-10-02, 20261002140203). With no source wallet
     this credited spin_reserve_wallet out of thin air ("operator deposit")
     with no counterparty. The only reachable caller,
     fn_spin_reserve_wallet_fund_op, already refuses that; the core now does
     too. Chips enter a union through its mint. */
  IF p_from_wallet IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'source_wallet_required',
      'allowed', jsonb_build_array('promo_wallet', 'rake_wallet', 'chip_balance'));
  END IF;
  IF p_from_wallet NOT IN ('promo_wallet','rake_wallet','chip_balance') THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'unsupported_source_wallet');
  END IF;

  -- NOT ON CONFLICT: union_wallets carries no advertised unique constraint on
  -- union_id, and an ON CONFLICT naming a column without one is a runtime
  -- error rather than a no-op.
  INSERT INTO public.union_wallets (union_id)
  SELECT p_union_id
   WHERE NOT EXISTS (SELECT 1 FROM public.union_wallets w WHERE w.union_id = p_union_id);

  EXECUTE format('SELECT %I FROM public.union_wallets WHERE union_id = $1 FOR UPDATE', p_from_wallet)
    INTO v_from USING p_union_id;
  IF COALESCE(v_from,0) < p_amount THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'insufficient_union_funds',
      'wallet', p_from_wallet, 'available', COALESCE(v_from,0), 'requested', p_amount);
  END IF;

  /* THE UNION NAMES ITS OWN MOVE (2026-10-02, 20261002140203). The promo,
     rake and Spin reserve sub-wallets are one ledger account (union_wallet);
     moving between them moves no balance the ledger counts, so the
     union_wallets journal stands down and no leg is owed. From the main bank
     it is a real transfer, union_bank -> union_wallet, written here as one
     leg naming the union on both sides - the shape every declaring union
     payer writes, and the one the accounting invoice can address (a leg
     naming the wallet row was refused: accounting_invoice_recipient_missing,
     measured 2026-10-02). */
  v_saved := public.fn_ca_ledger_declaration_save(ARRAY['union_wallets']);
  PERFORM set_config('app.ledger_autoskip_union_wallets', '1', true);

  EXECUTE format(
    'UPDATE public.union_wallets SET %I = %I - $1, updated_at = now()
      WHERE union_id = $2 RETURNING %I', p_from_wallet, p_from_wallet, p_from_wallet)
    INTO v_after USING p_amount, p_union_id;
  INSERT INTO public.union_wallet_transactions
    (union_id, wallet, direction, amount, balance_after, tx_type, notes)
  VALUES (p_union_id, p_from_wallet, 'debit', p_amount, v_after,
          'spin_reserve_wallet_fund',
          COALESCE(p_note, 'moved to the Spin reserve wallet'));

  UPDATE public.union_wallets
     SET spin_reserve_wallet = spin_reserve_wallet + p_amount, updated_at = now()
   WHERE union_id = p_union_id RETURNING spin_reserve_wallet INTO v_res;

  IF p_from_wallet = 'chip_balance' THEN
    INSERT INTO public.chip_ledger
      (performed_by, from_type, from_entity_id, from_label,
       to_type, to_entity_id, to_label,
       amount, category, union_id, description)
    VALUES (COALESCE(auth.uid(), '2d1cd6c3-5700-4af9-a271-d4863fdab20d'::uuid),
            'union_bank', p_union_id, 'union_wallets.chip_balance',
            'union_wallet', p_union_id, 'union_wallets.spin_reserve_wallet',
            round(p_amount, 2), 'treasury_transfer', p_union_id,
            'union main bank funded the Spin reserve wallet (fn_spin_reserve_wallet_fund)');
  END IF;

  PERFORM public.fn_ca_ledger_declaration_restore(v_saved);

  INSERT INTO public.union_wallet_transactions
    (union_id, wallet, direction, amount, balance_after, tx_type, notes)
  VALUES (p_union_id, 'spin_reserve_wallet', 'credit', p_amount, v_res,
          'spin_reserve_wallet_fund',
          COALESCE(p_note, format('from %s', p_from_wallet)));

  RETURN jsonb_build_object('ok', true, 'spin_reserve_wallet', v_res);
END; $function$;

CREATE OR REPLACE FUNCTION public.fn_spin_reserve_wallet_fund_op(p_union_id uuid, p_amount numeric, p_from_wallet text, p_note text, p_op_id uuid, p_created_by uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_res     jsonb;
  v_before  uuid[];
  v_target  uuid;
  v_stamped int;
BEGIN
  IF p_op_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'op_id_required');
  END IF;

  IF p_from_wallet IS NULL OR p_from_wallet NOT IN ('promo_wallet', 'rake_wallet', 'chip_balance') THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'source_wallet_required',
      'allowed', jsonb_build_array('promo_wallet', 'rake_wallet', 'chip_balance'));
  END IF;

  BEGIN
    SELECT COALESCE(array_agg(id), '{}'::uuid[]) INTO v_before
      FROM public.union_wallet_transactions
     WHERE union_id = p_union_id
       AND tx_type  = 'spin_reserve_wallet_fund'
       AND wallet   = 'spin_reserve_wallet'
       AND period_id IS NULL;

    v_res := public.fn_spin_reserve_wallet_fund(p_union_id, p_amount, p_from_wallet, p_note);

    -- A business refusal moved nothing and claims no op id, so it is returned
    -- as-is and may be retried.
    IF COALESCE((v_res ->> 'ok')::boolean, false) IS NOT TRUE THEN
      RETURN v_res;
    END IF;

    SELECT id INTO v_target
      FROM public.union_wallet_transactions
     WHERE union_id  = p_union_id
       AND tx_type   = 'spin_reserve_wallet_fund'
       AND wallet    = 'spin_reserve_wallet'
       AND direction = 'credit'
       AND period_id IS NULL
       AND NOT (id = ANY (v_before))
     ORDER BY created_at DESC, id DESC
     LIMIT 1;

    IF v_target IS NULL THEN
      RAISE EXCEPTION 'spin reserve fund wrote no credit row for op %', p_op_id;
    END IF;

    UPDATE public.union_wallet_transactions t
       SET period_id  = p_op_id,
           created_by = COALESCE(p_created_by, t.created_by)
     WHERE t.id = v_target;
    GET DIAGNOSTICS v_stamped = ROW_COUNT;

    RETURN v_res || jsonb_build_object('op_id', p_op_id, 'ledger_rows', v_stamped);
  EXCEPTION
    WHEN unique_violation THEN
      -- Everything above, credit and debit included, rolls back to the start
      -- of this block. The original operation still stands.
      RETURN jsonb_build_object('ok', false, 'duplicate', true,
        'reason', 'already_processed', 'op_id', p_op_id);
  END;
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_club_bank_reverse(uuid, text, uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_club_bank_reverse(uuid, text, uuid) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.fn_promo_disburse(text, uuid, text, uuid, numeric, text, uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_promo_disburse(text, uuid, text, uuid, numeric, text, uuid, uuid) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.fn_union_clawback_promo_from_club(uuid, uuid, numeric, text, uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_union_clawback_promo_from_club(uuid, uuid, numeric, text, uuid) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.fn_union_bbj_backup_transfer(uuid, numeric, text, uuid, uuid, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_union_bbj_backup_transfer(uuid, numeric, text, uuid, uuid, text) TO service_role;
REVOKE ALL ON FUNCTION public.fn_union_fund_bbj_pool(uuid, numeric, numeric, numeric, numeric, text, uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_union_fund_bbj_pool(uuid, numeric, numeric, numeric, numeric, text, uuid, uuid) TO service_role;
REVOKE ALL ON FUNCTION public.fn_union_promo_send(uuid, numeric, text, uuid, uuid, uuid, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_union_promo_send(uuid, numeric, text, uuid, uuid, uuid, text) TO service_role;
REVOKE ALL ON FUNCTION public.fn_spin_reserve_wallet_fund(uuid, numeric, text, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_spin_reserve_wallet_fund(uuid, numeric, text, text) TO service_role;
REVOKE ALL ON FUNCTION public.fn_spin_reserve_wallet_fund_op(uuid, numeric, text, text, uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_spin_reserve_wallet_fund_op(uuid, numeric, text, text, uuid, uuid) TO service_role;

INSERT INTO public.unions (id, owner_id) VALUES
  ('11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222');
INSERT INTO public.clubs (id, name, owner_id, union_id, chip_treasury, promo_balance) VALUES
  ('33333333-3333-4333-8333-333333333333', 'Kings Club', '22222222-2222-4222-8222-222222222222', '11111111-1111-4111-8111-111111111111', 500000, 1000);
INSERT INTO public.union_clubs (union_id, club_id, status) VALUES
  ('11111111-1111-4111-8111-111111111111', '33333333-3333-4333-8333-333333333333', 'active');
INSERT INTO public.club_members (club_id, user_id, role, status, chip_balance) VALUES
  ('33333333-3333-4333-8333-333333333333', '44444444-4444-4444-8444-444444444444', 'player', 'active', 100);
INSERT INTO public.union_wallets (union_id, chip_balance, rake_wallet, bbj_wallet, promo_wallet, spin_reserve_wallet) VALUES
  ('11111111-1111-4111-8111-111111111111', 100000, 5000, 1000, 10000, 1000);
INSERT INTO public.bbj_pools (id, union_id, status, main_balance, backup_balance, promo_balance, pool_amount, total_contributed) VALUES
  ('55555555-5555-4555-8555-555555555555', '11111111-1111-4111-8111-111111111111', 'active', 5000, 5000, 1000, 5000, 11000);
INSERT INTO public.chip_transactions (id, club_id, amount, transaction_type) VALUES
  ('66666666-6666-4666-8666-666666666666', '33333333-3333-4333-8333-333333333333', 50, 'club_bank_send');
SQL

echo "[proof] BEFORE: verifying pre-image defects reproduce on exact live production functions..."
"${PSQL[@]}" <<'SQL'
DO $$
DECLARE
  v_res jsonb;
  v_wallet_before numeric;
  v_wallet_after numeric;
  v_ledger_amt numeric;
BEGIN
  -- Pre-image sanity pin: confirm exact live production fn_club_bank_reverse pre-image
  IF md5(pg_get_functiondef('public.fn_club_bank_reverse(uuid,text,uuid)'::regprocedure)) <> '2f829b9cbc8a0cbaa61be09a5baf30f3' THEN
    RAISE EXCEPTION 'PREIMAGE DRIFT fn_club_bank_reverse';
  END IF;
  -- Defect 1 (BEFORE): fn_club_bank_reverse accepts a dead/revoked browser session (NO 28000)!
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  PERFORM set_config('request.jwt.claim.sub', '22222222-2222-4222-8222-222222222222', true);
  PERFORM set_config('app.test_session_live', 'false', true);
  v_res := public.fn_club_bank_reverse('66666666-6666-4666-8666-666666666666', 'dead-session-before', gen_random_uuid());
  IF COALESCE((v_res->>'success')::boolean, false) IS NOT TRUE THEN
    RAISE EXCEPTION 'BEFORE defect 1 did not reproduce: expected fn_club_bank_reverse to succeed on revoked session, got %', v_res;
  END IF;

  -- Defect 2 (BEFORE): fn_promo_disburse dead scale check silently rounds 10.005 -> 10.01!
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  v_res := public.fn_promo_disburse(
    'union', '11111111-1111-4111-8111-111111111111',
    'player', '44444444-4444-4444-8444-444444444444',
    10.005, 'before-subcent', '33333333-3333-4333-8333-333333333333', gen_random_uuid()
  );
  IF COALESCE((v_res->>'success')::boolean, false) IS NOT TRUE OR (v_res->>'amount')::numeric <> 10.01 THEN
    RAISE EXCEPTION 'BEFORE defect 2 did not reproduce: expected silent rounding 10.005 -> 10.01, got %', v_res;
  END IF;

  -- Defect 3 (BEFORE): fn_union_bbj_backup_transfer silently rounds 10.005 -> 10.01!
  v_res := public.fn_union_bbj_backup_transfer(
    '11111111-1111-4111-8111-111111111111', 10.005, 'promo', gen_random_uuid(), NULL, 'before-subcent'
  );
  IF COALESCE((v_res->>'success')::boolean, false) IS NOT TRUE OR (v_res->>'amount')::numeric <> 10.01 THEN
    RAISE EXCEPTION 'BEFORE defect 3 did not reproduce: expected silent rounding 10.005 -> 10.01, got %', v_res;
  END IF;

  -- Defect 4 (BEFORE): fn_spin_reserve_wallet_fund creates balance-vs-ledger drift on 10.005!
  SELECT chip_balance INTO v_wallet_before FROM public.union_wallets WHERE union_id = '11111111-1111-4111-8111-111111111111';
  v_res := public.fn_spin_reserve_wallet_fund('11111111-1111-4111-8111-111111111111', 10.005, 'chip_balance', 'before-drift');
  SELECT chip_balance INTO v_wallet_after FROM public.union_wallets WHERE union_id = '11111111-1111-4111-8111-111111111111';
  SELECT amount INTO v_ledger_amt FROM public.chip_ledger ORDER BY created_at DESC LIMIT 1;
  IF (v_wallet_before - v_wallet_after) = v_ledger_amt THEN
    RAISE EXCEPTION 'BEFORE defect 4 did not reproduce: expected drift between wallet delta (%) and ledger (%)',
      (v_wallet_before - v_wallet_after), v_ledger_amt;
  END IF;
  RAISE EXCEPTION 'before-rollback';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'before-rollback' THEN RAISE; END IF;
END $$;
SQL
echo "[proof] BEFORE defects reproduced cleanly (and rolled back)."

echo "[proof] INSTALL: applying 20261213024000..."
"${PSQL[@]}" -f "$MIGRATION"
echo "[proof] INSTALL: 20261213024000 applied cleanly (pre-image gate, 7 probes, and post-image/ACL self-check passed)."

echo "[proof] AFTER: verifying every hardened invariant and boundary..."
"${PSQL[@]}" <<'SQL'
DO $$
DECLARE
  v_res jsonb;
  v_sqlstate text;
  v_op uuid;
  v_wallet_before numeric;
  v_wallet_after numeric;
  v_spin_before numeric;
  v_spin_after numeric;
  v_ledger_amt numeric;
  v_live_ok boolean;
  v_stripped text;
  c_staff_2fa_guard constant text := E'\n  -- Staff action: second factor when its policy row says so (20261211030036).\n'
    || E'  PERFORM public.fn_ca_require_second_factor();';
  c_dec11_session_gate_guard constant text := E'\n  -- A dead session moves no money and changes no role (20261211232145).\n'
    || E'  IF NOT public.fn_caller_session_is_live() THEN\n'
    || E'    RAISE EXCEPTION ''SESSION_REVOKED: this session is signed out - sign in again'' USING ERRCODE = ''28000'';\n'
    || E'  END IF;';
BEGIN
  -- 1. fn_club_bank_reverse rejects dead/revoked authenticated session with exact SQLSTATE 28000!
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  PERFORM set_config('request.jwt.claim.sub', '22222222-2222-4222-8222-222222222222', true);
  PERFORM set_config('app.test_session_live', 'false', true);
  BEGIN
    PERFORM public.fn_club_bank_reverse('66666666-6666-4666-8666-666666666666', 'revoked', gen_random_uuid());
    RAISE EXCEPTION 'AFTER failure: fn_club_bank_reverse did not reject dead session!';
  EXCEPTION WHEN OTHERS THEN
    v_sqlstate := SQLSTATE;
    IF v_sqlstate <> '28000' THEN
      RAISE EXCEPTION 'AFTER failure: fn_club_bank_reverse expected 28000, got % (%)', v_sqlstate, SQLERRM;
    END IF;
  END;

  -- Live authenticated session succeeds on fn_club_bank_reverse
  PERFORM set_config('app.test_session_live', 'true', true);
  v_res := public.fn_club_bank_reverse('66666666-6666-4666-8666-666666666666', 'live', gen_random_uuid());
  IF COALESCE((v_res->>'success')::boolean, false) IS NOT TRUE THEN
    RAISE EXCEPTION 'AFTER failure: live session fn_club_bank_reverse failed: %', v_res;
  END IF;

  -- 2. fn_promo_disburse rejects sub-cent (10.005, 0.004), NaN, <=0, >1e9; moves exact 25.58; replays idempotently
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  FOREACH v_ledger_amt IN ARRAY ARRAY[10.005, 0.004, 'NaN'::numeric, 0, -5, 1000000000.01] LOOP
    v_res := public.fn_promo_disburse(
      'union', '11111111-1111-4111-8111-111111111111',
      'player', '44444444-4444-4444-8444-444444444444',
      v_ledger_amt, 'bad-amt', '33333333-3333-4333-8333-333333333333', gen_random_uuid()
    );
    IF COALESCE((v_res->>'success')::boolean, true) IS NOT FALSE THEN
      RAISE EXCEPTION 'AFTER failure: fn_promo_disburse accepted bad amount %: %', v_ledger_amt, v_res;
    END IF;
  END LOOP;
  v_op := gen_random_uuid();
  v_res := public.fn_promo_disburse(
    'union', '11111111-1111-4111-8111-111111111111',
    'player', '44444444-4444-4444-8444-444444444444',
    25.58, 'exact-cents', '33333333-3333-4333-8333-333333333333', v_op
  );
  IF COALESCE((v_res->>'success')::boolean, false) IS NOT TRUE OR (v_res->>'amount')::numeric <> 25.58 THEN
    RAISE EXCEPTION 'AFTER failure: fn_promo_disburse 25.58 failed: %', v_res;
  END IF;
  v_res := public.fn_promo_disburse(
    'union', '11111111-1111-4111-8111-111111111111',
    'player', '44444444-4444-4444-8444-444444444444',
    25.58, 'exact-cents', '33333333-3333-4333-8333-333333333333', v_op
  );
  IF COALESCE((v_res->>'replayed')::boolean, false) IS NOT TRUE THEN
    RAISE EXCEPTION 'AFTER failure: fn_promo_disburse replay failed: %', v_res;
  END IF;

  -- 3. fn_union_clawback_promo_from_club refuses dead session, sub-cent, NaN, >1e9; moves exact 25.58
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  PERFORM set_config('request.jwt.claim.sub', '22222222-2222-4222-8222-222222222222', true);
  PERFORM set_config('app.test_session_live', 'false', true);
  BEGIN
    PERFORM public.fn_union_clawback_promo_from_club(
      '11111111-1111-4111-8111-111111111111', '33333333-3333-4333-8333-333333333333',
      25.58, 'dead', gen_random_uuid()
    );
    RAISE EXCEPTION 'AFTER failure: fn_union_clawback_promo_from_club did not reject dead session!';
  EXCEPTION WHEN OTHERS THEN
    IF SQLSTATE <> '28000' THEN
      RAISE EXCEPTION 'AFTER failure: fn_union_clawback_promo_from_club expected 28000, got %', SQLSTATE;
    END IF;
  END;
  PERFORM set_config('app.test_session_live', 'true', true);
  FOREACH v_ledger_amt IN ARRAY ARRAY[10.005, 0.004, 'NaN'::numeric, 0, -1, 1000000000.01] LOOP
    v_res := public.fn_union_clawback_promo_from_club(
      '11111111-1111-4111-8111-111111111111', '33333333-3333-4333-8333-333333333333',
      v_ledger_amt, 'bad', gen_random_uuid()
    );
    IF COALESCE((v_res->>'success')::boolean, true) IS NOT FALSE THEN
      RAISE EXCEPTION 'AFTER failure: fn_union_clawback_promo_from_club accepted %: %', v_ledger_amt, v_res;
    END IF;
  END LOOP;
  v_res := public.fn_union_clawback_promo_from_club(
    '11111111-1111-4111-8111-111111111111', '33333333-3333-4333-8333-333333333333',
    25.58, 'exact', gen_random_uuid()
  );
  IF COALESCE((v_res->>'success')::boolean, false) IS NOT TRUE OR (v_res->>'amount')::numeric <> 25.58 THEN
    RAISE EXCEPTION 'AFTER failure: fn_union_clawback_promo_from_club 25.58 failed: %', v_res;
  END IF;

  -- 4. fn_union_bbj_backup_transfer, fn_union_fund_bbj_pool, fn_union_promo_send reject bad amounts and accept exact cents
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  FOREACH v_ledger_amt IN ARRAY ARRAY[10.005, 0.004, 'NaN'::numeric, 0, -1, 1000000000.01] LOOP
    IF COALESCE((public.fn_union_bbj_backup_transfer('11111111-1111-4111-8111-111111111111', v_ledger_amt, 'promo', gen_random_uuid(), NULL, 'bad')->>'success')::boolean, true) IS NOT FALSE THEN
      RAISE EXCEPTION 'AFTER failure: fn_union_bbj_backup_transfer accepted %', v_ledger_amt;
    END IF;
    IF COALESCE((public.fn_union_fund_bbj_pool('11111111-1111-4111-8111-111111111111', v_ledger_amt, 50, 25, 25, 'bad', NULL, gen_random_uuid())->>'success')::boolean, true) IS NOT FALSE THEN
      RAISE EXCEPTION 'AFTER failure: fn_union_fund_bbj_pool accepted %', v_ledger_amt;
    END IF;
    IF COALESCE((public.fn_union_promo_send('11111111-1111-4111-8111-111111111111', v_ledger_amt, 'bbj_main', NULL, gen_random_uuid(), NULL, 'bad')->>'success')::boolean, true) IS NOT FALSE THEN
      RAISE EXCEPTION 'AFTER failure: fn_union_promo_send accepted %', v_ledger_amt;
    END IF;
  END LOOP;

  -- 5. fn_spin_reserve_wallet_fund & _op reject sub-cent/NaN/>1e9 and achieve ZERO wallet-vs-ledger drift + idempotent replay
  FOREACH v_ledger_amt IN ARRAY ARRAY[10.005, 0.004, 'NaN'::numeric, 0, -1, 1000000000.01] LOOP
    IF COALESCE((public.fn_spin_reserve_wallet_fund('11111111-1111-4111-8111-111111111111', v_ledger_amt, 'chip_balance', 'bad')->>'ok')::boolean, true) IS NOT FALSE THEN
      RAISE EXCEPTION 'AFTER failure: fn_spin_reserve_wallet_fund accepted %', v_ledger_amt;
    END IF;
    IF COALESCE((public.fn_spin_reserve_wallet_fund_op('11111111-1111-4111-8111-111111111111', v_ledger_amt, 'chip_balance', 'bad', gen_random_uuid(), NULL)->>'ok')::boolean, true) IS NOT FALSE THEN
      RAISE EXCEPTION 'AFTER failure: fn_spin_reserve_wallet_fund_op accepted %', v_ledger_amt;
    END IF;
  END LOOP;

  v_op := gen_random_uuid();
  SELECT chip_balance, spin_reserve_wallet INTO v_wallet_before, v_spin_before
    FROM public.union_wallets WHERE union_id = '11111111-1111-4111-8111-111111111111';
  v_res := public.fn_spin_reserve_wallet_fund_op(
    '11111111-1111-4111-8111-111111111111', 25.58, 'chip_balance', 'exact-spin', v_op, NULL
  );
  IF COALESCE((v_res->>'ok')::boolean, false) IS NOT TRUE THEN
    RAISE EXCEPTION 'AFTER failure: fn_spin_reserve_wallet_fund_op 25.58 failed: %', v_res;
  END IF;
  SELECT chip_balance, spin_reserve_wallet INTO v_wallet_after, v_spin_after
    FROM public.union_wallets WHERE union_id = '11111111-1111-4111-8111-111111111111';
  SELECT amount INTO v_ledger_amt FROM public.chip_ledger ORDER BY created_at DESC LIMIT 1;
  IF (v_wallet_before - v_wallet_after) <> 25.58 OR (v_spin_after - v_spin_before) <> 25.58 OR v_ledger_amt <> 25.58 THEN
    RAISE EXCEPTION 'AFTER failure: spin reserve drift! wallet_delta=%, spin_delta=%, ledger=%',
      (v_wallet_before - v_wallet_after), (v_spin_after - v_spin_before), v_ledger_amt;
  END IF;
  -- Replay same p_op_id -> duplicate=true, zero extra balance move!
  v_res := public.fn_spin_reserve_wallet_fund_op(
    '11111111-1111-4111-8111-111111111111', 25.58, 'chip_balance', 'exact-spin', v_op, NULL
  );
  IF COALESCE((v_res->>'duplicate')::boolean, false) IS NOT TRUE THEN
    RAISE EXCEPTION 'AFTER failure: spin reserve op replay expected duplicate=true, got %', v_res;
  END IF;
  IF (SELECT chip_balance FROM public.union_wallets WHERE union_id = '11111111-1111-4111-8111-111111111111') <> v_wallet_after THEN
    RAISE EXCEPTION 'AFTER failure: spin reserve replay mutated balance!';
  END IF;

  -- 6. Verify exact raw post-image MD5s and stripped hashes match cashier-release-contract.sql pins
  IF md5(pg_get_functiondef('public.fn_club_bank_reverse(uuid,text,uuid)'::regprocedure)) <> '7044c86591ecdd593178bbd1932953cf'
     OR md5(pg_get_functiondef('public.fn_promo_disburse(text,uuid,text,uuid,numeric,text,uuid,uuid)'::regprocedure)) <> '4cb99a0b1a13adbbbdbe6d8c17c5cd97'
     OR md5(pg_get_functiondef('public.fn_union_clawback_promo_from_club(uuid,uuid,numeric,text,uuid)'::regprocedure)) <> 'be9b4b35c63e90090b3120835a110a70' THEN
    RAISE EXCEPTION 'RAW POSTIMAGE DRIFT';
  END IF;
  v_stripped := md5(replace(replace(pg_get_functiondef('public.fn_club_bank_reverse(uuid,text,uuid)'::regprocedure), c_staff_2fa_guard, ''), c_dec11_session_gate_guard, ''));
  IF v_stripped <> 'f05a9436c6912d7da680a15a4ec33c58' THEN
    RAISE EXCEPTION 'CONTRACT HASH DRIFT fn_club_bank_reverse: got %', v_stripped;
  END IF;
  v_stripped := md5(replace(replace(pg_get_functiondef('public.fn_promo_disburse(text,uuid,text,uuid,numeric,text,uuid,uuid)'::regprocedure), c_staff_2fa_guard, ''), c_dec11_session_gate_guard, ''));
  IF v_stripped <> 'ca0aa4a04f1f8e3993415016e3c79674' THEN
    RAISE EXCEPTION 'CONTRACT HASH DRIFT fn_promo_disburse: got %', v_stripped;
  END IF;
  v_stripped := md5(replace(replace(pg_get_functiondef('public.fn_union_clawback_promo_from_club(uuid,uuid,numeric,text,uuid)'::regprocedure), c_staff_2fa_guard, ''), c_dec11_session_gate_guard, ''));
  IF v_stripped <> 'be9b4b35c63e90090b3120835a110a70' THEN
    RAISE EXCEPTION 'CONTRACT HASH DRIFT fn_union_clawback_promo_from_club: got %', v_stripped;
  END IF;

  -- 7. Evaluate @live-proof predicate
  SELECT (
    position('fn_caller_session_is_live()' in pg_get_functiondef('public.fn_club_bank_reverse(uuid,text,uuid)'::regprocedure)) > 0
    AND position('p_amount <> round(p_amount, 2)' in pg_get_functiondef('public.fn_promo_disburse(text,uuid,text,uuid,numeric,text,uuid,uuid)'::regprocedure)) > 0
    AND position('p_amount <> round(p_amount, 2)' in pg_get_functiondef('public.fn_union_clawback_promo_from_club(uuid,uuid,numeric,text,uuid)'::regprocedure)) > 0
    AND position('p_amount <> round(p_amount, 2)' in pg_get_functiondef('public.fn_union_bbj_backup_transfer(uuid,numeric,text,uuid,uuid,text)'::regprocedure)) > 0
    AND position('p_amount <> round(p_amount, 2)' in pg_get_functiondef('public.fn_union_fund_bbj_pool(uuid,numeric,numeric,numeric,numeric,text,uuid,uuid)'::regprocedure)) > 0
    AND position('p_amount <> round(p_amount, 2)' in pg_get_functiondef('public.fn_union_promo_send(uuid,numeric,text,uuid,uuid,uuid,text)'::regprocedure)) > 0
    AND position('p_amount <> round(p_amount, 2)' in pg_get_functiondef('public.fn_spin_reserve_wallet_fund(uuid,numeric,text,text)'::regprocedure)) > 0
    AND position('p_amount <> round(p_amount, 2)' in pg_get_functiondef('public.fn_spin_reserve_wallet_fund_op(uuid,numeric,text,text,uuid,uuid)'::regprocedure)) > 0
    AND (SELECT proconfig @> ARRAY['search_path=public, pg_temp', 'lock_timeout=5s'] FROM pg_proc WHERE oid = 'public.fn_promo_disburse(text,uuid,text,uuid,numeric,text,uuid,uuid)'::regprocedure)
  ) INTO v_live_ok;
  IF NOT v_live_ok THEN
    RAISE EXCEPTION '@live-proof predicate evaluated FALSE!';
  END IF;
END $$;
SQL

echo "[proof] CONCURRENCY: running 30 parallel cross-function BBJ/union-wallet operations (zero 40P01 deadlocks)..."
BEFORE_TOTAL=$("$BIN/psql" -h 127.0.0.1 -p "$PGPORT" -U postgres -d postgres -t -A -c "
  SELECT (uw.chip_balance + uw.promo_wallet + bp.main_balance + bp.backup_balance + bp.promo_balance)
    FROM public.union_wallets uw
    JOIN public.bbj_pools bp ON bp.union_id = uw.union_id
   WHERE uw.union_id = '11111111-1111-4111-8111-111111111111';
")

PIDS=()
for i in $(seq 1 10); do
  ("$BIN/psql" -h 127.0.0.1 -p "$PGPORT" -U postgres -d postgres -v ON_ERROR_STOP=1 -q -c "
    SELECT set_config('request.jwt.claim.role', 'service_role', false);
    DO \$\$ DECLARE r jsonb; BEGIN
      r := public.fn_union_promo_send('11111111-1111-4111-8111-111111111111', 10.25, 'bbj_main', NULL, gen_random_uuid(), NULL, 'conc-promo-$i');
      IF COALESCE((r->>'success')::boolean, false) IS NOT TRUE THEN RAISE EXCEPTION 'conc-promo failed: %', r; END IF;
    END \$\$;
  " >"$WORK/p_$i.log" 2>&1) &
  PIDS+=($!)

  ("$BIN/psql" -h 127.0.0.1 -p "$PGPORT" -U postgres -d postgres -v ON_ERROR_STOP=1 -q -c "
    SELECT set_config('request.jwt.claim.role', 'service_role', false);
    DO \$\$ DECLARE r jsonb; BEGIN
      r := public.fn_union_fund_bbj_pool('11111111-1111-4111-8111-111111111111', 12.34, 50, 25, 25, 'conc-fund-$i', NULL, gen_random_uuid());
      IF COALESCE((r->>'success')::boolean, false) IS NOT TRUE THEN RAISE EXCEPTION 'conc-fund failed: %', r; END IF;
    END \$\$;
  " >"$WORK/f_$i.log" 2>&1) &
  PIDS+=($!)

  ("$BIN/psql" -h 127.0.0.1 -p "$PGPORT" -U postgres -d postgres -v ON_ERROR_STOP=1 -q -c "
    SELECT set_config('request.jwt.claim.role', 'service_role', false);
    DO \$\$ DECLARE r jsonb; BEGIN
      r := public.fn_union_bbj_backup_transfer('11111111-1111-4111-8111-111111111111', 5.15, 'promo', gen_random_uuid(), NULL, 'conc-backup-$i');
      IF COALESCE((r->>'success')::boolean, false) IS NOT TRUE THEN RAISE EXCEPTION 'conc-backup failed: %', r; END IF;
    END \$\$;
  " >"$WORK/b_$i.log" 2>&1) &
  PIDS+=($!)
done

FAIL=0
for pid in "${PIDS[@]}"; do
  if ! wait "$pid"; then
    FAIL=1
  fi
done
if [ "$FAIL" -ne 0 ]; then
  echo "[proof] CONCURRENCY FAILURE:"
  head -n 50 "$WORK"/*.log
  exit 1
fi

AFTER_TOTAL=$("$BIN/psql" -h 127.0.0.1 -p "$PGPORT" -U postgres -d postgres -t -A -c "
  SELECT (uw.chip_balance + uw.promo_wallet + bp.main_balance + bp.backup_balance + bp.promo_balance)
    FROM public.union_wallets uw
    JOIN public.bbj_pools bp ON bp.union_id = uw.union_id
   WHERE uw.union_id = '11111111-1111-4111-8111-111111111111';
")
if [ "$BEFORE_TOTAL" != "$AFTER_TOTAL" ]; then
  echo "[proof] CONSERVATION MISMATCH: before=$BEFORE_TOTAL after=$AFTER_TOTAL"
  exit 1
fi

echo "[proof] ALL PASS (30/30 concurrent BBJ/union transfers serialized with zero deadlocks; exact conservation: $BEFORE_TOTAL == $AFTER_TOTAL)."

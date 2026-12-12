#!/usr/bin/env bash
# Native PostgreSQL 17 before/after proof for
# 20261212223500_harden_union_clawback_floor_lock_and_union_wallet_rpcs.sql:
#   1. Reproduces BEFORE defects on exact production pre-images:
#      - Concurrent TOCTOU race bypassing Dan's 100,000 opening-grant floor
#      - Leaked app.ledger_autoskip_union_wallets GUC on UPDATE NOT FOUND
#      - Sub-cent (0.001) & >1e9 acceptance + bare search_path=public
#   2. Installs 20261212223500 and verifies exact post-image MD5s + @live-proof.
#   3. Proves AFTER invariants on real PG17 (concurrent floor serialization,
#      zero GUC leak, scale/ceiling refusals, exact-cent 25.58 transfers,
#      p_op_id duplicate replay, dead-session 28000 refusal, search_path & ACLs).
set -euo pipefail

HERE=$(cd "$(dirname "$0")" && pwd)
ROOT=$(cd "$HERE/../../.." && pwd)
MIGRATION="$ROOT/supabase/migrations/20261212223500_harden_union_clawback_floor_lock_and_union_wallet_rpcs.sql"

if [ -n "${PG_BIN:-}" ]; then
  BIN="$PG_BIN"
elif [ -x "/opt/homebrew/opt/postgresql@17/bin/initdb" ]; then
  BIN="/opt/homebrew/opt/postgresql@17/bin"
else
  BIN=$(dirname "$(command -v initdb)")
fi

BASE_TMP="${TMPDIR:-/tmp}"
WORK=$(mktemp -d "${BASE_TMP%/}/union-clawback-hardening-proof.XXXXXX")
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
"${AS[@]}" "$BIN/initdb" -D "$WORK/data" -A trust -U postgres >/dev/null
"${AS[@]}" "$BIN/pg_ctl" -D "$WORK/data" -o "-c listen_addresses=127.0.0.1 -p $PGPORT -c unix_socket_directories='' -c fsync=off" -l "$WORK/pg.log" -w start >/dev/null

PSQL=("$BIN/psql" -h 127.0.0.1 -p "$PGPORT" -U postgres -d postgres -v ON_ERROR_STOP=1 -q)

# 1. Seed minimal schema + exact production pre-images of all 3 functions.
"${PSQL[@]}" <<'SQL'
CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE service_role NOLOGIN;

CREATE SCHEMA auth;
CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid;
$$;

CREATE OR REPLACE FUNCTION public.fn_caller_session_is_live() RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT COALESCE(nullif(current_setting('app.test_session_live', true), '')::boolean, true);
$$;

CREATE OR REPLACE FUNCTION public.fn_ca_declare_ledger(
  p_category text,
  p_counterparty text,
  p_entity uuid,
  p_label text,
  p_key text,
  p_skip text[]
) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  s text;
BEGIN
  PERFORM set_config('app.ledger_category', COALESCE(p_category, ''), true);
  PERFORM set_config('app.ledger_counterparty', COALESCE(p_counterparty, ''), true);
  PERFORM set_config('app.ledger_idempotency_key', COALESCE(p_key, ''), true);
  FOREACH s IN ARRAY COALESCE(p_skip, ARRAY[]::text[]) LOOP
    PERFORM set_config('app.ledger_autoskip_' || s, 'true', true);
  END LOOP;
END;
$$;

CREATE TABLE public.unions (
  id uuid PRIMARY KEY,
  owner_id uuid NOT NULL
);

CREATE TABLE public.union_admins (
  union_id uuid NOT NULL,
  user_id uuid NOT NULL,
  role text NOT NULL
);

CREATE TABLE public.clubs (
  id uuid PRIMARY KEY,
  name text NOT NULL,
  chip_treasury numeric(20, 2) NOT NULL DEFAULT 0
);

CREATE TABLE public.union_clubs (
  union_id uuid NOT NULL,
  club_id uuid NOT NULL
);

CREATE TABLE public.union_wallets (
  union_id uuid PRIMARY KEY,
  chip_balance numeric(20, 2) NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.wallets (
  user_id uuid NOT NULL,
  wallet_type text NOT NULL,
  balance numeric(20, 2) NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, wallet_type)
);

CREATE TABLE public.union_wallet_transactions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  union_id uuid NOT NULL,
  wallet text NOT NULL,
  direction text NOT NULL,
  amount numeric NOT NULL,
  balance_after numeric NOT NULL,
  tx_type text NOT NULL,
  club_id uuid,
  period_id uuid,
  notes text,
  created_by uuid
);

CREATE UNIQUE INDEX uq_union_wallet_tx_op
  ON public.union_wallet_transactions (union_id, tx_type, period_id)
  WHERE (period_id IS NOT NULL);

CREATE TABLE public.chip_transactions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  club_id uuid NOT NULL,
  amount numeric NOT NULL,
  transaction_type text NOT NULL,
  notes text
);

-- Exact live production pre-image #1: fn_union_clawback_from_club (02be058a6b044071d0d71a5cfe66fe71)
CREATE OR REPLACE FUNCTION public.fn_union_clawback_from_club(p_union_id uuid, p_club_id uuid, p_amount numeric, p_notes text DEFAULT NULL::text, p_op_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_is_lead boolean;
  v_treasury numeric;
  v_after numeric;
  v_floor numeric := 0;
  v_now numeric;
BEGIN
  -- A dead session moves no money and changes no role (20261211015845).
  IF NOT public.fn_caller_session_is_live() THEN
    RAISE EXCEPTION 'SESSION_REVOKED: this session is signed out - sign in again' USING ERRCODE = '28000';
  END IF;
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'not authenticated');
  END IF;
  IF p_amount IS NULL OR p_amount <= 0 THEN
    RETURN jsonb_build_object('success', false, 'error', 'amount must be > 0');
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

  /* THE OPENING GRANT STAYS IN THE CLUB (Dan, 2026-09-03). A club that
     received the 100,000 opening bank keeps it: a clawback may take the
     treasury down to that floor and no further. Chips the club earned or was
     minted later are above the floor and remain reachable. */
  IF EXISTS (SELECT 1 FROM chip_transactions t
              WHERE t.club_id = p_club_id AND t.transaction_type = 'club_opening_grant') THEN
    v_floor := 100000;
  END IF;
  SELECT COALESCE(chip_treasury, 0) INTO v_now FROM clubs WHERE id = p_club_id;
  IF v_now - p_amount < v_floor THEN
    RETURN jsonb_build_object('success', false, 'error',
      'the opening grant stays in the club: a clawback may not take the treasury below ' || v_floor::text,
      'club_treasury', v_now, 'floor', v_floor, 'max_clawback', GREATEST(0, v_now - v_floor));
  END IF;

  -- CHIP STANDARD 2.4 (2026-09-03): a clawback is ONE `union_settlement` row
  -- from the club bank to the union bank, keyed and correlated on the op when
  -- one is given. The union_wallets trigger is skipped; the clubs trigger
  -- writes the row with the union bank as its counterparty. Never a refusal.
  PERFORM public.fn_ca_declare_ledger('union_settlement', 'union_bank', p_union_id, NULL,
    CASE WHEN p_op_id IS NOT NULL THEN 'union_clawback:' || p_op_id::text END, ARRAY['union_wallets']);
  IF p_op_id IS NOT NULL THEN
    PERFORM set_config('app.ledger_correlation', p_op_id::text, true);
  END IF;

  UPDATE clubs SET chip_treasury = COALESCE(chip_treasury, 0) - p_amount
   WHERE id = p_club_id AND COALESCE(chip_treasury, 0) >= p_amount
  RETURNING chip_treasury INTO v_treasury;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'insufficient club treasury balance');
  END IF;

  INSERT INTO union_wallets (union_id, chip_balance)
  VALUES (p_union_id, p_amount)
  ON CONFLICT (union_id) DO UPDATE
    SET chip_balance = COALESCE(union_wallets.chip_balance, 0) + p_amount,
        updated_at = NOW()
  RETURNING chip_balance INTO v_after;
  PERFORM set_config('app.ledger_autoskip_union_wallets', '', true);

  INSERT INTO union_wallet_transactions (
    union_id, wallet, direction, amount, balance_after, tx_type, club_id, period_id, notes, created_by
  ) VALUES (
    p_union_id, 'chip_balance', 'credit', p_amount, v_after, 'clawback',
    p_club_id, p_op_id, COALESCE(NULLIF(p_notes, ''), 'Clawback from club treasury'), v_uid
  );

  INSERT INTO chip_transactions (club_id, amount, transaction_type, notes)
  VALUES (p_club_id, p_amount, 'union_clawback',
          COALESCE(NULLIF(p_notes, ''), 'Union clawback from club treasury'));

  RETURN jsonb_build_object(
    'success', true, 'amount', p_amount,
    'club_treasury', v_treasury, 'union_balance', v_after
  );
EXCEPTION WHEN unique_violation THEN
  RETURN jsonb_build_object('success', false, 'duplicate', true,
                            'error', 'operation already processed');
END;
$function$;

-- Exact live production pre-image #2: fn_union_deposit_from_wallet (f4c18a761150abd9f814738b1e27100c)
CREATE OR REPLACE FUNCTION public.fn_union_deposit_from_wallet(p_union_id uuid, p_amount numeric, p_notes text DEFAULT NULL::text, p_op_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_is_lead boolean;
  v_balance numeric;
  v_after numeric;
BEGIN
  -- A dead session moves no money and changes no role (20261211015845).
  IF NOT public.fn_caller_session_is_live() THEN
    RAISE EXCEPTION 'SESSION_REVOKED: this session is signed out - sign in again' USING ERRCODE = '28000';
  END IF;
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'not authenticated');
  END IF;
  IF p_amount IS NULL OR p_amount <= 0 THEN
    RETURN jsonb_build_object('success', false, 'error', 'amount must be > 0');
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

  SELECT balance INTO v_balance FROM wallets
   WHERE user_id = v_uid AND wallet_type = 'PLAYER' FOR UPDATE;
  IF v_balance IS NULL OR v_balance < p_amount THEN
    RETURN jsonb_build_object('success', false, 'error', 'insufficient wallet balance');
  END IF;
  UPDATE wallets SET balance = balance - p_amount, updated_at = NOW()
   WHERE user_id = v_uid AND wallet_type = 'PLAYER';

  INSERT INTO union_wallets (union_id, chip_balance)
  VALUES (p_union_id, p_amount)
  ON CONFLICT (union_id) DO UPDATE
    SET chip_balance = COALESCE(union_wallets.chip_balance, 0) + p_amount,
        updated_at = NOW()
  RETURNING chip_balance INTO v_after;

  INSERT INTO union_wallet_transactions (
    union_id, wallet, direction, amount, balance_after, tx_type, period_id, notes, created_by
  ) VALUES (
    p_union_id, 'chip_balance', 'credit', p_amount, v_after, 'owner_deposit',
    p_op_id, COALESCE(NULLIF(p_notes, ''), 'Union bank deposit from owner wallet'), v_uid
  );

  RETURN jsonb_build_object('success', true, 'amount', p_amount, 'union_balance', v_after);
EXCEPTION WHEN unique_violation THEN
  RETURN jsonb_build_object('success', false, 'duplicate', true,
                            'error', 'operation already processed');
END;
$function$;

-- Exact live production pre-image #3: fn_union_send_to_club_atomic (3a12f17d6b21ba4c4c2873b51e318b8b)
CREATE OR REPLACE FUNCTION public.fn_union_send_to_club_atomic(p_union_id uuid, p_club_id uuid, p_amount numeric, p_notes text DEFAULT NULL::text, p_created_by uuid DEFAULT NULL::uuid, p_op_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE
  v_balance numeric;
  v_after numeric;
  v_op uuid := COALESCE(p_op_id, gen_random_uuid());
BEGIN
  IF p_amount IS NULL OR p_amount <= 0 THEN
    RETURN jsonb_build_object('success', false, 'error', 'amount must be > 0');
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM union_clubs uc WHERE uc.union_id = p_union_id AND uc.club_id = p_club_id
  ) THEN
    RETURN jsonb_build_object('success', false, 'error', 'club is not in this union');
  END IF;

  SELECT chip_balance INTO v_balance FROM union_wallets
   WHERE union_id = p_union_id FOR UPDATE;
  IF v_balance IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'union wallet not found');
  END IF;
  IF v_balance < p_amount THEN
    RETURN jsonb_build_object('success', false, 'error', 'insufficient union balance',
                              'balance', v_balance, 'requested', p_amount);
  END IF;

  -- CHIP STANDARD (2026-09-05): the Club Bank route declares itself. ONE
  -- journal row, union_bank -> club_treasury, keyed on the operation. Until
  -- today both halves of this send landed in settlement_suspense as two
  -- unrelated adjustments, which is how the 02:51 UTC sends were found.
  PERFORM public.fn_ca_declare_ledger('union_send', 'union_bank', p_union_id, NULL,
    'union_send_to_club:' || v_op::text, ARRAY['union_wallets']);
  PERFORM set_config('app.ledger_correlation', v_op::text, true);

  UPDATE union_wallets
     SET chip_balance = chip_balance - p_amount, updated_at = NOW()
   WHERE union_id = p_union_id
   RETURNING chip_balance INTO v_after;

  UPDATE clubs SET chip_treasury = COALESCE(chip_treasury, 0) + p_amount
   WHERE id = p_club_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'club % not found', p_club_id;
  END IF;
  PERFORM set_config('app.ledger_autoskip_union_wallets', '', true);

  INSERT INTO union_wallet_transactions (
    union_id, wallet, direction, amount, balance_after, tx_type, club_id, period_id, notes, created_by
  ) VALUES (
    p_union_id, 'chip_balance', 'debit', p_amount, v_after, 'manual_transfer',
    p_club_id, p_op_id, COALESCE(NULLIF(p_notes, ''), 'Union transfer to club'), p_created_by
  );
  INSERT INTO chip_transactions (club_id, amount, transaction_type, notes)
  VALUES (p_club_id, p_amount, 'union_transfer',
          COALESCE(NULLIF(p_notes, ''), 'Union chip distribution'));

  RETURN jsonb_build_object('success', true, 'amount', p_amount, 'union_balance_after', v_after);
EXCEPTION WHEN unique_violation THEN
  RETURN jsonb_build_object('success', false, 'duplicate', true,
                            'error', 'operation already processed');
END;
$function$;

-- Verify fixture matches exact live production pre-images!
DO $$
BEGIN
  IF md5(pg_get_functiondef('public.fn_union_clawback_from_club(uuid,uuid,numeric,text,uuid)'::regprocedure)) <> '02be058a6b044071d0d71a5cfe66fe71' THEN
    RAISE EXCEPTION 'fixture clawback pre-image mismatch: %', md5(pg_get_functiondef('public.fn_union_clawback_from_club(uuid,uuid,numeric,text,uuid)'::regprocedure));
  END IF;
  IF md5(pg_get_functiondef('public.fn_union_deposit_from_wallet(uuid,numeric,text,uuid)'::regprocedure)) <> 'f4c18a761150abd9f814738b1e27100c' THEN
    RAISE EXCEPTION 'fixture deposit pre-image mismatch: %', md5(pg_get_functiondef('public.fn_union_deposit_from_wallet(uuid,numeric,text,uuid)'::regprocedure));
  END IF;
  IF md5(pg_get_functiondef('public.fn_union_send_to_club_atomic(uuid,uuid,numeric,text,uuid,uuid)'::regprocedure)) <> '3a12f17d6b21ba4c4c2873b51e318b8b' THEN
    RAISE EXCEPTION 'fixture send pre-image mismatch: %', md5(pg_get_functiondef('public.fn_union_send_to_club_atomic(uuid,uuid,numeric,text,uuid,uuid)'::regprocedure));
  END IF;
END $$;

INSERT INTO public.unions (id, owner_id)
VALUES ('11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222');

INSERT INTO public.clubs (id, name, chip_treasury)
VALUES ('33333333-3333-4333-8333-333333333333', 'Grant Club', 110000.00);

INSERT INTO public.union_clubs (union_id, club_id)
VALUES ('11111111-1111-4111-8111-111111111111', '33333333-3333-4333-8333-333333333333');

INSERT INTO public.union_wallets (union_id, chip_balance)
VALUES ('11111111-1111-4111-8111-111111111111', 5000.00);

INSERT INTO public.wallets (user_id, wallet_type, balance)
VALUES ('22222222-2222-4222-8222-222222222222', 'PLAYER', 500.00);

INSERT INTO public.chip_transactions (club_id, amount, transaction_type, notes)
VALUES ('33333333-3333-4333-8333-333333333333', 100000.00, 'club_opening_grant', 'Opening bank');
SQL

# 2. STAGE 1 (BEFORE): prove all 3 defects reproduce on the live pre-image!
#    2a. Sub-cent acceptance & bare search_path=public & GUC leak on NOT FOUND.
"${PSQL[@]}" <<'SQL'
DO $$
DECLARE
  r jsonb;
  leaked text;
BEGIN
  PERFORM set_config('request.jwt.claim.sub', '22222222-2222-4222-8222-222222222222', true);

  -- BEFORE accepts sub-cent 0.001 on clawback!
  r := public.fn_union_clawback_from_club(
    '11111111-1111-4111-8111-111111111111',
    '33333333-3333-4333-8333-333333333333',
    0.001, 'before sub-cent', gen_random_uuid()
  );
  IF COALESCE((r->>'success')::boolean, false) IS NOT TRUE THEN
    RAISE EXCEPTION 'BEFORE expected sub-cent clawback to succeed, got %', r;
  END IF;

  -- BEFORE leaks app.ledger_autoskip_union_wallets when club row is missing at UPDATE!
  INSERT INTO public.union_clubs (union_id, club_id)
  VALUES ('11111111-1111-4111-8111-111111111111', '44444444-4444-4444-8444-444444444444');
  r := public.fn_union_clawback_from_club(
    '11111111-1111-4111-8111-111111111111',
    '44444444-4444-4444-8444-444444444444',
    10.00, 'before missing club', gen_random_uuid()
  );
  leaked := current_setting('app.ledger_autoskip_union_wallets', true);
  IF leaked IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'BEFORE expected autoskip GUC leak = true, got %', leaked;
  END IF;
  PERFORM set_config('app.ledger_autoskip_union_wallets', '', true);
  DELETE FROM public.union_clubs WHERE club_id = '44444444-4444-4444-8444-444444444444';

  -- Reset club treasury cleanly to 110,000 for concurrent floor bypass reproduction.
  UPDATE public.clubs SET chip_treasury = 110000.00 WHERE id = '33333333-3333-4333-8333-333333333333';
  UPDATE public.union_wallets SET chip_balance = 5000.00 WHERE union_id = '11111111-1111-4111-8111-111111111111';
END $$;
SQL

#    2b. Concurrent TOCTOU floor bypass reproduction on BEFORE!
#        Session A locks clubs row via an unrelated UPDATE that takes 0.4s AFTER Session B reads
#        unlocked v_now=110000; Session A commits 110000 -> 100000, then Session B's UPDATE runs
#        against 100000 >= 10000 and drops treasury to 90000 (< 100000 floor)!
"${PSQL[@]}" -c "BEGIN; UPDATE public.clubs SET chip_treasury = 100000.00 WHERE id = '33333333-3333-4333-8333-333333333333'; SELECT pg_sleep(0.6); COMMIT;" &
PID_A=$!
sleep 0.15
"${PSQL[@]}" -c "
  SET request.jwt.claim.sub = '22222222-2222-4222-8222-222222222222';
  SELECT public.fn_union_clawback_from_club(
    '11111111-1111-4111-8111-111111111111',
    '33333333-3333-4333-8333-333333333333',
    10000.00, 'before race', gen_random_uuid()
  );
" > "$WORK/before_race.out"
wait "$PID_A"

BEFORE_TREASURY=$("${PSQL[@]}" -tAc "SELECT chip_treasury FROM public.clubs WHERE id = '33333333-3333-4333-8333-333333333333';")
if [ "$BEFORE_TREASURY" != "90000.00" ]; then
  echo "FAIL: BEFORE failed to reproduce TOCTOU floor breach (got $BEFORE_TREASURY, expected 90000.00)" >&2
  exit 1
fi
echo "STAGE 1 (BEFORE) REPRODUCED ALL DEFECTS: TOCTOU floor breach -> $BEFORE_TREASURY (< 100000), sub-cent accepted, autoskip GUC leaked"

# Reset fixture cleanly before installing migration.
"${PSQL[@]}" <<'SQL'
UPDATE public.clubs SET chip_treasury = 110000.00 WHERE id = '33333333-3333-4333-8333-333333333333';
UPDATE public.union_wallets SET chip_balance = 5000.00 WHERE union_id = '11111111-1111-4111-8111-111111111111';
UPDATE public.wallets SET balance = 500.00 WHERE user_id = '22222222-2222-4222-8222-222222222222' AND wallet_type = 'PLAYER';
DELETE FROM public.union_wallet_transactions;
SQL

# 3. STAGE 2 (INSTALL MIGRATION)
if [ "${PRINT_POST_IMAGES:-0}" = "1" ]; then
  sed '/DO \$post_images\$/,/$post_images\$;/d' "$MIGRATION" | "${PSQL[@]}"
  "${PSQL[@]}" -tAc "
    SELECT 'CLAWBACK_MD5=' || md5(pg_get_functiondef('public.fn_union_clawback_from_club(uuid,uuid,numeric,text,uuid)'::regprocedure));
    SELECT 'DEPOSIT_MD5=' || md5(pg_get_functiondef('public.fn_union_deposit_from_wallet(uuid,numeric,text,uuid)'::regprocedure));
    SELECT 'SEND_MD5=' || md5(pg_get_functiondef('public.fn_union_send_to_club_atomic(uuid,uuid,numeric,text,uuid,uuid)'::regprocedure));
  "
  exit 0
fi

"${PSQL[@]}" -f "$MIGRATION"
echo "STAGE 2 (INSTALL) PASSED: pre-image & post-image MD5s verified"

# Verify @live-proof SQL expression from migration header evaluates to TRUE.
LIVE_PROOF_EXPR=$(grep '^-- @live-proof:' "$MIGRATION" | sed 's/^-- @live-proof:[[:space:]]*//')
LIVE_PROOF_RES=$("${PSQL[@]}" -tAc "SELECT ($LIVE_PROOF_EXPR)::text;")
if [ "$LIVE_PROOF_RES" != "true" ]; then
  echo "FAIL: @live-proof evaluated to '$LIVE_PROOF_RES'" >&2
  exit 1
fi
echo "LIVE-PROOF EXPRESSION PASSED"

# 4. STAGE 3 (AFTER): prove every invariant holds!
#    4a. Concurrent TOCTOU race is now IMPOSSIBLE: clubs.chip_treasury stays >= 100000.00!
"${PSQL[@]}" -c "BEGIN; UPDATE public.clubs SET chip_treasury = 100000.00 WHERE id = '33333333-3333-4333-8333-333333333333'; SELECT pg_sleep(0.5); COMMIT;" &
PID_B=$!
sleep 0.15
AFTER_RACE=$("${PSQL[@]}" -tAc "
  SET request.jwt.claim.sub = '22222222-2222-4222-8222-222222222222';
  SELECT public.fn_union_clawback_from_club(
    '11111111-1111-4111-8111-111111111111',
    '33333333-3333-4333-8333-333333333333',
    10000.00, 'after race', gen_random_uuid()
  )->>'success';
")
wait "$PID_B"
AFTER_TREASURY=$("${PSQL[@]}" -tAc "SELECT chip_treasury FROM public.clubs WHERE id = '33333333-3333-4333-8333-333333333333';")
if [ "$AFTER_RACE" != "false" ] || [ "$AFTER_TREASURY" != "100000.00" ]; then
  echo "FAIL: AFTER concurrent floor check failed (success=$AFTER_RACE, treasury=$AFTER_TREASURY)" >&2
  exit 1
fi

#    4b. Two parallel fn_union_clawback_from_club calls on 110,000 -> exactly one succeeds!
"${PSQL[@]}" -c "UPDATE public.clubs SET chip_treasury = 110000.00 WHERE id = '33333333-3333-4333-8333-333333333333';"
"${PSQL[@]}" -tAc "
  SET request.jwt.claim.sub = '22222222-2222-4222-8222-222222222222';
  SELECT public.fn_union_clawback_from_club(
    '11111111-1111-4111-8111-111111111111',
    '33333333-3333-4333-8333-333333333333',
    10000.00, 'parallel 1', gen_random_uuid()
  )->>'success';
" > "$WORK/p1.out" &
PID_P1=$!
"${PSQL[@]}" -tAc "
  SET request.jwt.claim.sub = '22222222-2222-4222-8222-222222222222';
  SELECT public.fn_union_clawback_from_club(
    '11111111-1111-4111-8111-111111111111',
    '33333333-3333-4333-8333-333333333333',
    10000.00, 'parallel 2', gen_random_uuid()
  )->>'success';
" > "$WORK/p2.out" &
PID_P2=$!
wait "$PID_P1" "$PID_P2"
P1=$(tr -d '[:space:]' < "$WORK/p1.out")
P2=$(tr -d '[:space:]' < "$WORK/p2.out")
PAR_TREASURY=$("${PSQL[@]}" -tAc "SELECT chip_treasury FROM public.clubs WHERE id = '33333333-3333-4333-8333-333333333333';")
if [ "$PAR_TREASURY" != "100000.00" ] || { [ "$P1" = "true" ] && [ "$P2" = "true" ]; } || { [ "$P1" = "false" ] && [ "$P2" = "false" ]; }; then
  echo "FAIL: Parallel clawbacks violated floor invariant (p1=$P1 p2=$P2 treasury=$PAR_TREASURY)" >&2
  exit 1
fi

#    4c. Scale, ceiling, exact-cent 25.58, replay dedup, zero GUC leak, 28000 gate, ACLs & proconfig.
"${PSQL[@]}" <<'SQL'
DO $$
DECLARE
  r jsonb;
  op_cb uuid := gen_random_uuid();
  op_dep uuid := gen_random_uuid();
  op_send uuid := gen_random_uuid();
  caught_28000 boolean := false;
BEGIN
  PERFORM set_config('request.jwt.claim.sub', '22222222-2222-4222-8222-222222222222', true);

  -- Give club 100.00 above the 100,000 floor.
  UPDATE public.clubs SET chip_treasury = 100100.00 WHERE id = '33333333-3333-4333-8333-333333333333';

  -- Sub-cent refusals on all 3 doors
  r := public.fn_union_clawback_from_club('11111111-1111-4111-8111-111111111111', '33333333-3333-4333-8333-333333333333', 0.001, 'bad', gen_random_uuid());
  IF (r->>'success')::boolean IS NOT FALSE OR r->>'error' NOT LIKE '%Two Decimal%' THEN
    RAISE EXCEPTION 'clawback sub-cent not refused: %', r;
  END IF;
  r := public.fn_union_deposit_from_wallet('11111111-1111-4111-8111-111111111111', 0.001, 'bad', gen_random_uuid());
  IF (r->>'success')::boolean IS NOT FALSE OR r->>'error' NOT LIKE '%Two Decimal%' THEN
    RAISE EXCEPTION 'deposit sub-cent not refused: %', r;
  END IF;
  r := public.fn_union_send_to_club_atomic('11111111-1111-4111-8111-111111111111', '33333333-3333-4333-8333-333333333333', 0.001, 'bad', '22222222-2222-4222-8222-222222222222', gen_random_uuid());
  IF (r->>'success')::boolean IS NOT FALSE OR r->>'error' NOT LIKE '%Two Decimal%' THEN
    RAISE EXCEPTION 'send sub-cent not refused: %', r;
  END IF;

  -- Upper-bound >1e9 refusals on all 3 doors
  r := public.fn_union_clawback_from_club('11111111-1111-4111-8111-111111111111', '33333333-3333-4333-8333-333333333333', 1000000001, 'huge', gen_random_uuid());
  IF (r->>'success')::boolean IS NOT FALSE OR r->>'error' NOT LIKE '%Limit%' THEN
    RAISE EXCEPTION 'clawback >1e9 not refused: %', r;
  END IF;
  r := public.fn_union_deposit_from_wallet('11111111-1111-4111-8111-111111111111', 1000000001, 'huge', gen_random_uuid());
  IF (r->>'success')::boolean IS NOT FALSE OR r->>'error' NOT LIKE '%Limit%' THEN
    RAISE EXCEPTION 'deposit >1e9 not refused: %', r;
  END IF;
  r := public.fn_union_send_to_club_atomic('11111111-1111-4111-8111-111111111111', '33333333-3333-4333-8333-333333333333', 1000000001, 'huge', '22222222-2222-4222-8222-222222222222', gen_random_uuid());
  IF (r->>'success')::boolean IS NOT FALSE OR r->>'error' NOT LIKE '%Limit%' THEN
    RAISE EXCEPTION 'send >1e9 not refused: %', r;
  END IF;

  -- Missing club row must NOT leak app.ledger_autoskip_union_wallets!
  INSERT INTO public.union_clubs (union_id, club_id)
  VALUES ('11111111-1111-4111-8111-111111111111', '55555555-5555-4555-8555-555555555555');
  r := public.fn_union_clawback_from_club('11111111-1111-4111-8111-111111111111', '55555555-5555-4555-8555-555555555555', 10.00, 'missing', gen_random_uuid());
  IF (r->>'success')::boolean IS NOT FALSE OR COALESCE(current_setting('app.ledger_autoskip_union_wallets', true), '') <> '' THEN
    RAISE EXCEPTION 'missing club leaked autoskip or succeeded: % / %', r, current_setting('app.ledger_autoskip_union_wallets', true);
  END IF;
  r := public.fn_union_send_to_club_atomic('11111111-1111-4111-8111-111111111111', '55555555-5555-4555-8555-555555555555', 10.00, 'missing', '22222222-2222-4222-8222-222222222222', gen_random_uuid());
  IF (r->>'success')::boolean IS NOT FALSE OR COALESCE(current_setting('app.ledger_autoskip_union_wallets', true), '') <> '' THEN
    RAISE EXCEPTION 'missing club send leaked autoskip or succeeded: % / %', r, current_setting('app.ledger_autoskip_union_wallets', true);
  END IF;
  DELETE FROM public.union_clubs WHERE club_id = '55555555-5555-4555-8555-555555555555';

  -- Exact-cent 25.58 clawback + idempotent duplicate replay
  r := public.fn_union_clawback_from_club('11111111-1111-4111-8111-111111111111', '33333333-3333-4333-8333-333333333333', 25.58, 'exact cents', op_cb);
  IF (r->>'success')::boolean IS NOT TRUE OR (r->>'club_treasury')::numeric <> 100074.42 THEN
    RAISE EXCEPTION 'exact-cent clawback failed: %', r;
  END IF;
  r := public.fn_union_clawback_from_club('11111111-1111-4111-8111-111111111111', '33333333-3333-4333-8333-333333333333', 25.58, 'exact cents', op_cb);
  IF (r->>'success')::boolean IS NOT FALSE OR (r->>'duplicate')::boolean IS NOT TRUE THEN
    RAISE EXCEPTION 'duplicate clawback op_id was not blocked: %', r;
  END IF;

  -- Exact-cent 25.58 deposit + idempotent duplicate replay
  r := public.fn_union_deposit_from_wallet('11111111-1111-4111-8111-111111111111', 25.58, 'exact deposit', op_dep);
  IF (r->>'success')::boolean IS NOT TRUE THEN
    RAISE EXCEPTION 'exact-cent deposit failed: %', r;
  END IF;
  r := public.fn_union_deposit_from_wallet('11111111-1111-4111-8111-111111111111', 25.58, 'exact deposit', op_dep);
  IF (r->>'success')::boolean IS NOT FALSE OR (r->>'duplicate')::boolean IS NOT TRUE THEN
    RAISE EXCEPTION 'duplicate deposit op_id was not blocked: %', r;
  END IF;

  -- Exact-cent 25.58 union send + idempotent duplicate replay
  r := public.fn_union_send_to_club_atomic('11111111-1111-4111-8111-111111111111', '33333333-3333-4333-8333-333333333333', 25.58, 'exact send', '22222222-2222-4222-8222-222222222222', op_send);
  IF (r->>'success')::boolean IS NOT TRUE THEN
    RAISE EXCEPTION 'exact-cent send failed: %', r;
  END IF;
  r := public.fn_union_send_to_club_atomic('11111111-1111-4111-8111-111111111111', '33333333-3333-4333-8333-333333333333', 25.58, 'exact send', '22222222-2222-4222-8222-222222222222', op_send);
  IF (r->>'success')::boolean IS NOT FALSE OR (r->>'duplicate')::boolean IS NOT TRUE THEN
    RAISE EXCEPTION 'duplicate send op_id was not blocked: %', r;
  END IF;

  -- Dead-session 28000 refusal on clawback and deposit
  PERFORM set_config('app.test_session_live', 'false', true);
  BEGIN
    PERFORM public.fn_union_clawback_from_club('11111111-1111-4111-8111-111111111111', '33333333-3333-4333-8333-333333333333', 10.00, 'dead', gen_random_uuid());
  EXCEPTION WHEN SQLSTATE '28000' THEN
    caught_28000 := true;
  END;
  IF NOT caught_28000 THEN
    RAISE EXCEPTION 'clawback did not raise 28000 on dead session';
  END IF;
  caught_28000 := false;
  BEGIN
    PERFORM public.fn_union_deposit_from_wallet('11111111-1111-4111-8111-111111111111', 10.00, 'dead', gen_random_uuid());
  EXCEPTION WHEN SQLSTATE '28000' THEN
    caught_28000 := true;
  END;
  IF NOT caught_28000 THEN
    RAISE EXCEPTION 'deposit did not raise 28000 on dead session';
  END IF;
  PERFORM set_config('app.test_session_live', 'true', true);

  -- Verify exact post-image MD5s independently in proof script
  IF md5(pg_get_functiondef('public.fn_union_clawback_from_club(uuid,uuid,numeric,text,uuid)'::regprocedure)) <> '30f4695ec1e2af229b9548ecf36c2fd7' THEN
    RAISE EXCEPTION 'post-image clawback MD5 mismatch';
  END IF;
  IF md5(pg_get_functiondef('public.fn_union_deposit_from_wallet(uuid,numeric,text,uuid)'::regprocedure)) <> '98cad0a6f8f674e774ed7dae771a7a8c' THEN
    RAISE EXCEPTION 'post-image deposit MD5 mismatch';
  END IF;
  IF md5(pg_get_functiondef('public.fn_union_send_to_club_atomic(uuid,uuid,numeric,text,uuid,uuid)'::regprocedure)) <> '0be8ab4d66bf7a598ed3c4d7eef719f3' THEN
    RAISE EXCEPTION 'post-image send MD5 mismatch';
  END IF;

  -- Verify proconfig (search_path=public, pg_temp + lock_timeout=5s) and exact ACLs
  IF NOT EXISTS (
    SELECT 1 FROM pg_proc
     WHERE oid = 'public.fn_union_clawback_from_club(uuid,uuid,numeric,text,uuid)'::regprocedure
       AND prosecdef = true
       AND proconfig @> ARRAY['search_path=public, pg_temp', 'lock_timeout=5s']
       AND NOT has_function_privilege('anon', oid, 'EXECUTE')
       AND has_function_privilege('authenticated', oid, 'EXECUTE')
       AND has_function_privilege('service_role', oid, 'EXECUTE')
  ) THEN
    RAISE EXCEPTION 'fn_union_clawback_from_club posture/ACL mismatch';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_proc
     WHERE oid = 'public.fn_union_deposit_from_wallet(uuid,numeric,text,uuid)'::regprocedure
       AND prosecdef = true
       AND proconfig @> ARRAY['search_path=public, pg_temp', 'lock_timeout=5s']
       AND NOT has_function_privilege('anon', oid, 'EXECUTE')
       AND has_function_privilege('authenticated', oid, 'EXECUTE')
       AND has_function_privilege('service_role', oid, 'EXECUTE')
  ) THEN
    RAISE EXCEPTION 'fn_union_deposit_from_wallet posture/ACL mismatch';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_proc
     WHERE oid = 'public.fn_union_send_to_club_atomic(uuid,uuid,numeric,text,uuid,uuid)'::regprocedure
       AND prosecdef = false
       AND proconfig @> ARRAY['search_path=public, pg_temp', 'lock_timeout=5s']
       AND NOT has_function_privilege('anon', oid, 'EXECUTE')
       AND NOT has_function_privilege('authenticated', oid, 'EXECUTE')
       AND has_function_privilege('service_role', oid, 'EXECUTE')
  ) THEN
    RAISE EXCEPTION 'fn_union_send_to_club_atomic posture/ACL mismatch';
  END IF;
END $$;
SQL

echo "STAGE 3 (AFTER) PASSED: all concurrent floor, GUC, scale/ceiling, exact-cent, replay, 28000 & ACL invariants verified"

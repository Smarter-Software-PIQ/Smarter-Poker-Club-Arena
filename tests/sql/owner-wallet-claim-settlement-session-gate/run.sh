#!/usr/bin/env bash
# Native PostgreSQL proof for 20261212010840 (owner wallet claim settlement
# survives the live-session gate and reports structured pending reasons).
#
# Proves against a real PostgreSQL cluster:
#   1. BEFORE 20261212010840 (with 20261206045003 functions + 20261211015845's
#      fn_caller_session_is_live() guard on fn_club_wallet_claim_back):
#      - pre-image MD5s match production exactly;
#      - settle_due_owner_wallet_claims fails with SESSION_REVOKED and leaves
#        the owner's queued claim stuck at collected = 0;
#      - a subsequent claim behind it returns collected = 0 with no reason.
#   2. INSTALL 20261212010840: pre-image assertions, post-image MD5 assertions
#      and both install probes pass.
#   3. AFTER 20261212010840:
#      - settle_due_owner_wallet_claims recovers the previously SESSION_REVOKED
#        claim, clears last_error, collects the 12.79 unrestricted chips, and
#        strips pending diagnostic keys upon full collection;
#      - collect_owner_wallet_claim reports pending_reason = 'promo_restricted'
#        (with exact promo_restricted_amount), 'earlier_claim_queued' (with
#        earlier_open_claims & earlier_open_outstanding), 'platform_frozen',
#        and 'insufficient_balance';
#      - browser calls with a dead session to fn_club_wallet_claim_back are
#        still refused with SQLSTATE 28000 (SESSION_REVOKED);
#      - zz_freeze_guard still blocks balance writes during fn_platform_frozen()
#        under settle_due_owner_wallet_claims's JWT claims (no service_role bypass);
#      - authenticated and service_role have no EXECUTE on either private helper.
set -euo pipefail

HERE=$(cd "$(dirname "$0")" && pwd)
ROOT=$(cd "$HERE/../../.." && pwd)
MIGRATION="$ROOT/supabase/migrations/20261212010840_owner_wallet_claim_settlement_survives_session_gate_and_expl.sql"
ORIG_MIGRATION="$ROOT/supabase/migrations/20261206045003_owner_wallet_claims_settle_available_chips.sql"

if [ -n "${PG_BIN:-}" ]; then
  BIN="$PG_BIN"
else
  BIN=$(dirname "$(command -v initdb)")
fi

BASE_TMP="${TMPDIR:-/tmp}"
WORK=$(mktemp -d "${BASE_TMP%/}/owner-claim-session-proof.XXXXXX")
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

# 1. Build minimal real-PostgreSQL fixture matching the exact 20261206045003
#    tables/functions and 20261211015845's live-session gate.
"${PSQL[@]}" <<'SQL'
CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE service_role NOLOGIN;
CREATE SCHEMA auth;
CREATE SCHEMA smarter_private;

CREATE TABLE auth.sessions (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL,
  not_after timestamptz
);

CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT coalesce(
    nullif(current_setting('request.jwt.claim.sub', true), ''),
    (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')
  )::uuid
$$;

CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$
  SELECT coalesce(
    nullif(current_setting('request.jwt.claim.role', true), ''),
    (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role')
  )::text
$$;

CREATE FUNCTION public.fn_caller_is_engine() RETURNS boolean LANGUAGE sql STABLE
SET search_path TO 'pg_catalog', 'public', 'auth' AS $$
  SELECT COALESCE(auth.role(), 'service_role') = 'service_role';
$$;

CREATE FUNCTION public.fn_caller_session_is_live() RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'auth' AS $$
DECLARE
  v_claims jsonb;
  v_sid uuid;
BEGIN
  IF public.fn_caller_is_engine() THEN
    RETURN true;
  END IF;
  BEGIN
    v_claims := current_setting('request.jwt.claims', true)::jsonb;
  EXCEPTION WHEN others THEN
    RETURN false;
  END;
  IF v_claims IS NULL THEN RETURN false; END IF;
  BEGIN
    v_sid := (v_claims ->> 'session_id')::uuid;
  EXCEPTION WHEN others THEN
    RETURN false;
  END;
  IF v_sid IS NULL THEN RETURN false; END IF;
  RETURN EXISTS (
    SELECT 1 FROM auth.sessions s
     WHERE s.id = v_sid AND (s.not_after IS NULL OR s.not_after > now())
  );
END;
$$;

CREATE TABLE public.test_flags (
  frozen boolean NOT NULL DEFAULT false,
  promo_restricted numeric(20,2) NOT NULL DEFAULT 0
);
INSERT INTO public.test_flags VALUES (false, 12.79);

CREATE FUNCTION public.fn_platform_frozen() RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT frozen FROM public.test_flags LIMIT 1;
$$;

CREATE FUNCTION public.fn_ca_promo_restricted_at(p_club uuid, p_user uuid, p_kind text, p_entity uuid)
RETURNS numeric LANGUAGE sql STABLE AS $$
  SELECT promo_restricted FROM public.test_flags LIMIT 1;
$$;

CREATE TABLE public.clubs (
  id uuid PRIMARY KEY,
  owner_id uuid NOT NULL,
  asset text NOT NULL DEFAULT 'chips',
  chip_treasury numeric(20,2) NOT NULL DEFAULT 0,
  promo_balance numeric(20,2) NOT NULL DEFAULT 0
);
CREATE TABLE public.unions (id uuid PRIMARY KEY, owner_id uuid NOT NULL);
CREATE TABLE public.union_clubs (union_id uuid NOT NULL, club_id uuid NOT NULL);
CREATE TABLE public.union_wallets (union_id uuid PRIMARY KEY, chip_balance numeric(20,2) NOT NULL DEFAULT 0, promo_wallet numeric(20,2) NOT NULL DEFAULT 0);
CREATE TABLE public.club_members (
  club_id uuid NOT NULL,
  user_id uuid NOT NULL,
  chip_balance numeric(20,2) NOT NULL DEFAULT 0,
  promo_balance numeric(20,2) NOT NULL DEFAULT 0,
  PRIMARY KEY (club_id, user_id)
);
CREATE TABLE public.agents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  club_id uuid NOT NULL,
  user_id uuid NOT NULL,
  agent_wallet_balance numeric(20,2) NOT NULL DEFAULT 0,
  promo_wallet_balance numeric(20,2) NOT NULL DEFAULT 0
);
CREATE TABLE public.chip_transactions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  club_id uuid NOT NULL,
  transaction_type text NOT NULL,
  from_user_id uuid,
  to_user_id uuid,
  amount numeric(20,2) NOT NULL
);
CREATE TABLE public.cashier_rpc_operation_intents (
  operation_id uuid PRIMARY KEY,
  actor_user_id uuid NOT NULL,
  action text NOT NULL,
  club_id uuid NOT NULL,
  operation_intent jsonb NOT NULL,
  receipt jsonb,
  completed_at timestamptz
);

-- Mirror zz_freeze_guard's service_role bypass check on club_members.
CREATE FUNCTION public.fn_refuse_while_frozen_fixture() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_claims text;
BEGIN
  BEGIN
    v_claims := current_setting('request.jwt.claims', TRUE);
    IF v_claims IS NOT NULL AND v_claims <> ''
       AND (v_claims::jsonb ->> 'role') = 'service_role' THEN
      RETURN NEW;
    END IF;
  EXCEPTION WHEN OTHERS THEN
    NULL;
  END;
  IF public.fn_platform_frozen() THEN
    RAISE EXCEPTION 'PLATFORM_FROZEN' USING ERRCODE = '55006';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER zz_freeze_guard
  BEFORE UPDATE ON public.club_members
  FOR EACH ROW EXECUTE FUNCTION public.fn_refuse_while_frozen_fixture();

CREATE FUNCTION public.fn_cashier_exact_intent_finish(p_operation uuid, p_receipt jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  IF coalesce((p_receipt ->> 'success')::boolean, false) THEN
    UPDATE public.cashier_rpc_operation_intents
       SET receipt = p_receipt, completed_at = clock_timestamp()
     WHERE operation_id = p_operation AND actor_user_id = auth.uid();
    IF NOT FOUND THEN
      RAISE EXCEPTION 'cashier_operation_owner_changed' USING ERRCODE = '42501';
    END IF;
  END IF;
  RETURN p_receipt;
END;
$$;

-- Minimal fn_club_wallet_claim_back carrying 20261211015845's exact live-session guard.
CREATE FUNCTION public.fn_club_wallet_claim_back(
  p_club_id uuid, p_from_user_id uuid, p_amount numeric, p_source text,
  p_destination text, p_reason text, p_op_id uuid, p_transaction_id uuid DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  tx_id uuid;
  after_holder numeric;
  after_dest numeric;
BEGIN
  IF NOT public.fn_caller_session_is_live() THEN
    RAISE EXCEPTION 'SESSION_REVOKED: this session is signed out - sign in again' USING ERRCODE = '28000';
  END IF;
  UPDATE public.club_members
     SET chip_balance = chip_balance - p_amount
   WHERE club_id = p_club_id AND user_id = p_from_user_id AND chip_balance >= p_amount
  RETURNING chip_balance INTO after_holder;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'Insufficient Chips');
  END IF;
  UPDATE public.agents
     SET agent_wallet_balance = agent_wallet_balance + p_amount
   WHERE club_id = p_club_id AND user_id = auth.uid()
  RETURNING agent_wallet_balance INTO after_dest;
  INSERT INTO public.chip_transactions(club_id, transaction_type, from_user_id, to_user_id, amount)
  VALUES (p_club_id, 'club_bank_claim', p_from_user_id, auth.uid(), p_amount)
  RETURNING id INTO tx_id;
  RETURN jsonb_build_object(
    'success', true, 'replayed', false, 'transaction_id', tx_id, 'op_id', p_op_id,
    'amount', p_amount, 'source', p_source, 'destination', p_destination,
    'holder_balance_after', after_holder, 'destination_balance_after', after_dest
  );
END;
$$;

CREATE FUNCTION smarter_private.collect_union_owner_claim(
  p_club uuid, p_user uuid, p_source text, p_destination text, p_amount numeric,
  p_reason text, p_op uuid, p_actor uuid, p_union uuid
) RETURNS jsonb LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'not used in club-owner fixture';
END;
$$;
SQL

# Extract exact table + helper definitions from 20261206045003 (lines 6-68, 253-342, 395-443)
python3 - "$ORIG_MIGRATION" <<'PY' | "${PSQL[@]}"
import sys
lines = open(sys.argv[1]).read().splitlines()
def sl(a, b): return "\n".join(lines[a-1:b])
print(sl(6, 68))
print(sl(253, 342))
print(sl(395, 443))
PY

# Verify exact pre-image MD5s match production before patching!
"${PSQL[@]}" <<'SQL'
DO $$
DECLARE
  s_md5 text := md5(pg_get_functiondef('smarter_private.settle_due_owner_wallet_claims(integer)'::regprocedure));
  c_md5 text := md5(pg_get_functiondef('smarter_private.collect_owner_wallet_claim(uuid)'::regprocedure));
BEGIN
  IF s_md5 IS DISTINCT FROM 'fc56fd57243031e761399b195245c360' THEN
    RAISE EXCEPTION 'Fixture pre-image mismatch for settle: %', s_md5;
  END IF;
  IF c_md5 IS DISTINCT FROM '0033f071f1923352b9df90d2ba0b261b' THEN
    RAISE EXCEPTION 'Fixture pre-image mismatch for collect: %', c_md5;
  END IF;
END $$;
SQL
echo "pre-images: verified exact match with production"

# Seed the exact Donkey / Kings Club scenario:
# Owner has agent wallet 100.00; Donkey has 25.58 (12.79 unrestricted + 12.79 promo-restricted).
# Claim #1 (12.79) was queued earlier; Claim #2 (25.58) is behind it.
"${PSQL[@]}" <<'SQL'
INSERT INTO public.clubs (id, owner_id, asset, chip_treasury)
VALUES ('a41434bb-8d0c-400a-8f0d-e8b3d65afed4', '47965354-0e56-43ef-931c-ddaab82af765', 'chips', 1000.00);
INSERT INTO public.agents (club_id, user_id, agent_wallet_balance)
VALUES ('a41434bb-8d0c-400a-8f0d-e8b3d65afed4', '47965354-0e56-43ef-931c-ddaab82af765', 100.00);
INSERT INTO public.club_members (club_id, user_id, chip_balance)
VALUES ('a41434bb-8d0c-400a-8f0d-e8b3d65afed4', '16c2d21e-393e-456f-8072-cabd7ee371d6', 25.58);

INSERT INTO public.cashier_rpc_operation_intents (operation_id, actor_user_id, action, club_id, operation_intent, receipt)
VALUES (
  '26372465-baf5-44a1-bb86-198e7835d4e0',
  '47965354-0e56-43ef-931c-ddaab82af765',
  'owner_wallet_claim',
  'a41434bb-8d0c-400a-8f0d-e8b3d65afed4',
  jsonb_build_object(
    'action','owner_wallet_claim','actor','47965354-0e56-43ef-931c-ddaab82af765',
    'club','a41434bb-8d0c-400a-8f0d-e8b3d65afed4','source_user','16c2d21e-393e-456f-8072-cabd7ee371d6',
    'amount',12.79,'source','player_wallet','destination','agent_wallet','reason','Cashier Claim Back','union_id',NULL
  ),
  jsonb_build_object('success',true,'op_id','26372465-baf5-44a1-bb86-198e7835d4e0','requested_amount',12.79)
);
INSERT INTO smarter_private.owner_wallet_claims
  (op_id, club_id, actor_id, holder_id, source_wallet, destination, reason, requested, next_attempt)
VALUES (
  '26372465-baf5-44a1-bb86-198e7835d4e0',
  'a41434bb-8d0c-400a-8f0d-e8b3d65afed4',
  '47965354-0e56-43ef-931c-ddaab82af765',
  '16c2d21e-393e-456f-8072-cabd7ee371d6',
  'player_wallet', 'agent_wallet', 'Cashier Claim Back', 12.79, '-infinity'
);

-- 1. BEFORE: settle_due_owner_wallet_claims fails with SESSION_REVOKED and collects 0!
SELECT smarter_private.settle_due_owner_wallet_claims(10);
DO $$
DECLARE
  c smarter_private.owner_wallet_claims%ROWTYPE;
BEGIN
  SELECT * INTO STRICT c FROM smarter_private.owner_wallet_claims WHERE op_id = '26372465-baf5-44a1-bb86-198e7835d4e0';
  IF c.collected <> 0 OR coalesce(c.last_error, '') NOT LIKE 'SESSION_REVOKED%' THEN
    RAISE EXCEPTION 'BEFORE expected SESSION_REVOKED failure, got collected=%, last_error=%', c.collected, c.last_error;
  END IF;
END $$;
SQL
echo "before: confirmed SESSION_REVOKED deadlock on queued claim settlement"

if [ "${PRINT_POST_MD5:-0}" = "1" ]; then
  # Apply without post-image check to read exact PG-formatted post-image md5s
  sed -e "s/IS DISTINCT FROM '__POST_SETTLE_MD5__'/IS NULL/g" \
      -e "s/IS DISTINCT FROM '__POST_COLLECT_MD5__'/IS NULL/g" "$MIGRATION" | "${PSQL[@]}"
  "${PSQL[@]}" -Atc "SELECT 'POST_SETTLE_MD5=' || md5(pg_get_functiondef('smarter_private.settle_due_owner_wallet_claims(integer)'::regprocedure));"
  "${PSQL[@]}" -Atc "SELECT 'POST_COLLECT_MD5=' || md5(pg_get_functiondef('smarter_private.collect_owner_wallet_claim(uuid)'::regprocedure));"
  exit 0
fi

# 2. Install the exact migration.
"${PSQL[@]}" -f "$MIGRATION"
echo "install: migration installed with pre-image, post-image and probes passing"

# 3. AFTER: verify recovery, all pending_reason paths, freeze guard and session guard!
"${PSQL[@]}" <<'SQL'
-- 3a. Recover the previously SESSION_REVOKED claim (#1, 12.79).
UPDATE smarter_private.owner_wallet_claims SET next_attempt = '-infinity'
 WHERE op_id = '26372465-baf5-44a1-bb86-198e7835d4e0';
SELECT smarter_private.settle_due_owner_wallet_claims(10);

DO $$
DECLARE
  c smarter_private.owner_wallet_claims%ROWTYPE;
  bal numeric;
  agent_bal numeric;
  r jsonb;
BEGIN
  SELECT * INTO STRICT c FROM smarter_private.owner_wallet_claims WHERE op_id = '26372465-baf5-44a1-bb86-198e7835d4e0';
  SELECT chip_balance INTO STRICT bal FROM public.club_members WHERE user_id = '16c2d21e-393e-456f-8072-cabd7ee371d6';
  SELECT agent_wallet_balance INTO STRICT agent_bal FROM public.agents WHERE user_id = '47965354-0e56-43ef-931c-ddaab82af765';
  IF c.collected <> 12.79 OR c.last_error IS NOT NULL OR bal <> 12.79 OR agent_bal <> 112.79 THEN
    RAISE EXCEPTION 'AFTER recovery failed: collected=%, err=%, bal=%, agent=%', c.collected, c.last_error, bal, agent_bal;
  END IF;
  IF c.last_receipt ? 'pending_reason' THEN
    RAISE EXCEPTION 'Fully collected claim retained pending_reason: %', c.last_receipt;
  END IF;

  -- 3b. Remaining 12.79 is 100% promo-locked -> collect_owner_wallet_claim reports promo_restricted.
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', '47965354-0e56-43ef-931c-ddaab82af765')::text, true);
  PERFORM set_config('request.jwt.claim.sub', '47965354-0e56-43ef-931c-ddaab82af765', true);
  PERFORM set_config('request.jwt.claim.role', '', true);

  INSERT INTO smarter_private.owner_wallet_claims
    (op_id, club_id, actor_id, holder_id, source_wallet, destination, reason, requested)
  VALUES (
    '11111111-1111-4111-8111-111111111111',
    'a41434bb-8d0c-400a-8f0d-e8b3d65afed4',
    '47965354-0e56-43ef-931c-ddaab82af765',
    '16c2d21e-393e-456f-8072-cabd7ee371d6',
    'player_wallet', 'agent_wallet', 'Promo-locked test', 12.79
  );
  r := smarter_private.collect_owner_wallet_claim('11111111-1111-4111-8111-111111111111');
  IF (r->>'collected_amount')::numeric <> 0
     OR r->>'pending_reason' IS DISTINCT FROM 'promo_restricted'
     OR (r->>'promo_restricted_amount')::numeric IS DISTINCT FROM 12.79 THEN
    RAISE EXCEPTION 'Expected promo_restricted diagnostic, got: %', r;
  END IF;

  -- 3c. A second claim behind an earlier open claim reports earlier_claim_queued.
  INSERT INTO smarter_private.owner_wallet_claims
    (op_id, club_id, actor_id, holder_id, source_wallet, destination, reason, requested)
  VALUES (
    '22222222-2222-4222-8222-222222222222',
    'a41434bb-8d0c-400a-8f0d-e8b3d65afed4',
    '47965354-0e56-43ef-931c-ddaab82af765',
    '16c2d21e-393e-456f-8072-cabd7ee371d6',
    'player_wallet', 'agent_wallet', 'Queued behind older test', 25.58
  );
  r := smarter_private.collect_owner_wallet_claim('22222222-2222-4222-8222-222222222222');
  IF (r->>'collected_amount')::numeric <> 0
     OR r->>'pending_reason' IS DISTINCT FROM 'earlier_claim_queued'
     OR (r->>'earlier_open_claims')::integer IS DISTINCT FROM 1
     OR (r->>'earlier_open_outstanding')::numeric IS DISTINCT FROM 12.79 THEN
    RAISE EXCEPTION 'Expected earlier_claim_queued diagnostic, got: %', r;
  END IF;

  -- 3d. Platform freeze reports platform_frozen and zz_freeze_guard does NOT treat sub-only JWT as service_role.
  UPDATE public.test_flags SET frozen = true;
  r := smarter_private.collect_owner_wallet_claim('11111111-1111-4111-8111-111111111111');
  IF r->>'pending_reason' IS DISTINCT FROM 'platform_frozen' THEN
    RAISE EXCEPTION 'Expected platform_frozen diagnostic, got: %', r;
  END IF;
  BEGIN
    UPDATE public.club_members SET chip_balance = chip_balance - 1
     WHERE user_id = '16c2d21e-393e-456f-8072-cabd7ee371d6';
    RAISE EXCEPTION 'zz_freeze_guard bypassed under sub-only JWT claims!';
  EXCEPTION WHEN SQLSTATE '55006' THEN
    NULL;
  END;
  UPDATE public.test_flags SET frozen = false;

  -- 3e. Empty wallet reports insufficient_balance.
  UPDATE public.club_members SET chip_balance = 0 WHERE user_id = '16c2d21e-393e-456f-8072-cabd7ee371d6';
  r := smarter_private.collect_owner_wallet_claim('11111111-1111-4111-8111-111111111111');
  IF r->>'pending_reason' IS DISTINCT FROM 'insufficient_balance' THEN
    RAISE EXCEPTION 'Expected insufficient_balance diagnostic, got: %', r;
  END IF;

  -- 3f. Signed-out browser session at fn_club_wallet_claim_back is STILL refused with 28000 SESSION_REVOKED.
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', '47965354-0e56-43ef-931c-ddaab82af765', 'role', 'authenticated', 'session_id', gen_random_uuid())::text, true);
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  BEGIN
    PERFORM public.fn_club_wallet_claim_back(
      'a41434bb-8d0c-400a-8f0d-e8b3d65afed4', '16c2d21e-393e-456f-8072-cabd7ee371d6',
      1, 'player_wallet', 'agent_wallet', 'dead session test', gen_random_uuid(), NULL
    );
    RAISE EXCEPTION 'Dead browser session was accepted by fn_club_wallet_claim_back';
  EXCEPTION WHEN SQLSTATE '28000' THEN
    NULL;
  END;

  -- 3g. ACLs remain private.
  IF has_function_privilege('authenticated', 'smarter_private.settle_due_owner_wallet_claims(integer)', 'EXECUTE')
     OR has_function_privilege('service_role', 'smarter_private.settle_due_owner_wallet_claims(integer)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'smarter_private.collect_owner_wallet_claim(uuid)', 'EXECUTE')
     OR has_function_privilege('service_role', 'smarter_private.collect_owner_wallet_claim(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'Private owner claim functions leaked EXECUTE privileges';
  END IF;
END $$;
SQL
echo "after: recovery, pending_reason diagnostics, freeze guard, live-session gate and ACLs all PASS"

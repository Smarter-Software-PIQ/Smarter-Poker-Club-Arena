#!/usr/bin/env bash
# =============================================================================
#  A LIFETIME VIP DIAMOND LOT EXPIRES 90 UTC DAYS AFTER ISSUE, IN EVERY
#  SESSION TIME ZONE - PG17 PROOF
# =============================================================================
#
# Red before, green after, against a throwaway PostgreSQL 17 cluster on a unix
# socket. Never against production.
#
# The pre-image is the table and grant_lifetime_vip_monthly_diamonds exactly as
# supabase/bootstrap/pokeriq-20261203.sql captured them, pinned to the md5 of
# pg_get_functiondef read from production (read-only) on 2026-12-11, so a
# drifted capture fails here instead of proving something about another body.
#
#   --before   run the cases against the old rule only and expect them to FAIL
#              (exit 0 when the old rule is shown wrong, 1 otherwise)
set -euo pipefail

repo_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
bootstrap="${repo_dir}/supabase/bootstrap/pokeriq-20261203.sql"
migration="$(ls "${repo_dir}"/supabase/migrations/*_vip_diamond_lot_expiry_is_computed_in_utc.sql)"
PRODUCTION_GRANT_MD5='467a479424b3e381b542b0bf69f1cd19'
mode="${1:-}"

pg17_bin="${PG17_BINDIR:-${PGBIN:-}}"
if [[ -z "$pg17_bin" ]] && command -v brew >/dev/null 2>&1; then
  pg17_bin="$(brew --prefix postgresql@17 2>/dev/null)/bin"
fi
if [[ -z "$pg17_bin" || ! -x "${pg17_bin}/initdb" ]] && command -v pg_config >/dev/null 2>&1; then
  pg17_bin="$(pg_config --bindir)"
fi
if [[ ! -x "${pg17_bin}/initdb" ]] || ! "${pg17_bin}/postgres" --version | grep -Eq ' 17\.'; then
  echo 'PostgreSQL 17 tools are required. Set PG17_BINDIR to their bin directory.' >&2
  exit 2
fi
export LC_ALL=C LANG=C

probe_root="$(mktemp -d "/tmp/ca-vip-lot-expiry-pg17.XXXXXX")"
cluster_dir="${probe_root}/cluster"; socket_dir="${probe_root}/socket"
mkdir -p "$socket_dir"
port="$((43432 + ($$ % 10000)))"
cleanup() {
  [[ -d "$cluster_dir" ]] && "${pg17_bin}/pg_ctl" -D "$cluster_dir" -m immediate stop >/dev/null 2>&1 || true
  [[ "$probe_root" == /tmp/ca-vip-lot-expiry-pg17.* ]] && rm -rf "$probe_root"
}
trap cleanup EXIT

"${pg17_bin}/initdb" -D "$cluster_dir" --auth=trust --no-locale --username=postgres >/dev/null
"${pg17_bin}/pg_ctl" -D "$cluster_dir" -l "${probe_root}/postgres.log" \
  -o "-k ${socket_dir} -p ${port} -c listen_addresses='' -c TimeZone=UTC" -w start >/dev/null \
  || { sed -n '1,200p' "${probe_root}/postgres.log" >&2; exit 1; }

psql_cmd=("${pg17_bin}/psql" -X -q -v ON_ERROR_STOP=1 -h "$socket_dir" -p "$port" -U postgres -d postgres)
q() { "${psql_cmd[@]}" -Atc "$1"; }
fail() { echo "PROBE FAILED: $*" >&2; exit 1; }
expect_eq() {
  [[ "$2" == "$3" ]] || fail "$1: got '$2', wanted '$3'"
  printf '  ok  %-66s %s\n' "$1" "$2"
}

# --- fixture: Supabase roles, auth.role(), and the tables the writer reads ---
"${psql_cmd[@]}" >/dev/null <<'SQL'
CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN;
CREATE SCHEMA auth;
CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$ SELECT current_setting('probe.role', true) $$;
CREATE TABLE public.profiles (id uuid PRIMARY KEY, is_vip boolean, vip_tier text, lifetime_vip_since timestamptz);
CREATE TABLE public.diamond_transactions (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid, reference_id text);
CREATE FUNCTION public.fn_ca_mint(text, text, uuid, integer, text, text, text) RETURNS jsonb
LANGUAGE plpgsql AS $$ BEGIN
  INSERT INTO public.diamond_transactions(user_id, reference_id) VALUES ($3, $6);
  RETURN jsonb_build_object('ok', true, 'balance_after', $4);
END $$;
SQL

# --- pre-image: the captured table and writer, byte for byte ---
awk 'index($0,"CREATE TABLE public.lifetime_vip_diamond_lots (")==1{c=1} c{print} c&&/^\);$/{exit}' \
  "$bootstrap" > "${probe_root}/table.sql"
awk 'index($0,"CREATE FUNCTION public.grant_lifetime_vip_monthly_diamonds(")==1{c=1} c{print} c&&/^\$\$;$/{exit}' \
  "$bootstrap" > "${probe_root}/grant.sql"
[[ -s "${probe_root}/table.sql" && -s "${probe_root}/grant.sql" ]] || fail 'could not extract the pre-image from the bootstrap capture'
"${psql_cmd[@]}" -f "${probe_root}/table.sql" >/dev/null
"${psql_cmd[@]}" -f "${probe_root}/grant.sql" >/dev/null
echo '== pre-image =='
expect_eq 'grant_lifetime_vip_monthly_diamonds md5 equals production' \
  "$(q "SELECT md5(pg_get_functiondef('public.grant_lifetime_vip_monthly_diamonds(uuid,date)'::regprocedure))")" \
  "$PRODUCTION_GRANT_MD5"

# --- rows: one issued in UTC before the 2026-11-01 Chicago change (crosses it),
#     one inside summer time (crosses nothing), one still issuing ---
"${psql_cmd[@]}" >/dev/null <<'SQL'
SET TimeZone = 'UTC';
INSERT INTO public.lifetime_vip_diamond_lots(id, user_id, grant_month, status, issued_at, expires_at, mint_op_id)
VALUES ('00000000-0000-4000-8000-000000000001', gen_random_uuid(), '2026-10-01', 'active',
        '2026-10-01 05:00:00+00', '2026-10-01 05:00:00+00'::timestamptz + interval '90 days', 'probe:crosses'),
       ('00000000-0000-4000-8000-000000000002', gen_random_uuid(), '2026-06-01', 'active',
        '2026-06-01 05:00:00+00', '2026-06-01 05:00:00+00'::timestamptz + interval '90 days', 'probe:summer'),
       ('00000000-0000-4000-8000-000000000003', gen_random_uuid(), '2026-12-01', 'issuing', NULL, NULL, 'probe:issuing');
SQL

# The cases. Each prints 'ok' or the error; the caller compares.
spend_in_chicago() {
  "${pg17_bin}/psql" -X -q -h "$socket_dir" -p "$port" -U postgres -d postgres -Atc "
    SET TimeZone = 'America/Chicago';
    UPDATE public.lifetime_vip_diamond_lots
       SET remaining_amount = remaining_amount - 10, consumed_amount = consumed_amount + 10
     WHERE id = '00000000-0000-4000-8000-000000000001';
    SELECT 'ok';" 2>&1 | tail -1 || true
}
write_in_chicago() {
  "${pg17_bin}/psql" -X -q -h "$socket_dir" -p "$port" -U postgres -d postgres -Atc "
    SET TimeZone = 'America/Chicago';
    INSERT INTO public.lifetime_vip_diamond_lots(user_id, grant_month, status, issued_at, expires_at, mint_op_id)
    VALUES (gen_random_uuid(), '2026-10-01', 'active', '2026-10-01 05:00:00+00',
            (('2026-10-01 05:00:00+00'::timestamptz AT TIME ZONE 'UTC') + interval '90 days') AT TIME ZONE 'UTC', 'probe:chicago-utc');
    SELECT 'ok';" 2>&1 | tail -1 || true
}

if [[ "$mode" == "--before" ]]; then
  echo '== the old rule (expected to be shown wrong) =='
  r1="$(spend_in_chicago)"; r2="$(write_in_chicago)"
  echo "  spend from a Chicago session on a lot issued in UTC: $r1"
  echo "  UTC-computed expiry written from a Chicago session:  $r2"
  if [[ "$r1" != ok || "$r2" != ok ]]; then echo 'RED as expected: the old rule depends on the session time zone.'; exit 0; fi
  fail 'the old rule accepted both cases; this probe does not show the defect'
fi

echo '== migration =='
# The installer runs the file as one transaction; so does this.
"${psql_cmd[@]}" -f "$migration" >/dev/null
expect_eq 'UTC rule validated' \
  "$(q "SELECT convalidated FROM pg_constraint WHERE conrelid='public.lifetime_vip_diamond_lots'::regclass AND conname='lifetime_vip_diamond_lots_expiry_is_90_utc_days'")" t
expect_eq 'old session-time-zone rule gone' \
  "$(q "SELECT count(*) FROM pg_constraint WHERE conrelid='public.lifetime_vip_diamond_lots'::regclass AND conname='lifetime_vip_diamond_lots_check1'")" 0
expect_eq 'every pre-existing row still there' "$(q "SELECT count(*) FROM public.lifetime_vip_diamond_lots")" 3

echo '== after =='
expect_eq 'spend from a Chicago session on a lot issued in UTC' "$(spend_in_chicago)" ok
expect_eq 'UTC-computed expiry written from a Chicago session' "$(write_in_chicago)" ok
expect_eq 'a wrong expiry is still refused' "$("${pg17_bin}/psql" -X -q -h "$socket_dir" -p "$port" -U postgres -d postgres -Atc "
    INSERT INTO public.lifetime_vip_diamond_lots(user_id, grant_month, status, issued_at, expires_at, mint_op_id)
    VALUES (gen_random_uuid(), '2026-10-01', 'active', '2026-10-01 05:00:00+00', '2026-12-30 06:00:00+00', 'probe:wrong');
    SELECT 'ok';" 2>&1 | grep -c 'lifetime_vip_diamond_lots_expiry_is_90_utc_days' || true)" 1
expect_eq 'an issued lot without an expiry is now refused' "$("${pg17_bin}/psql" -X -q -h "$socket_dir" -p "$port" -U postgres -d postgres -Atc "
    INSERT INTO public.lifetime_vip_diamond_lots(user_id, grant_month, status, issued_at, expires_at, mint_op_id)
    VALUES (gen_random_uuid(), '2026-10-01', 'active', now(), NULL, 'probe:noexpiry');
    SELECT 'ok';" 2>&1 | grep -c 'lifetime_vip_diamond_lots_expiry_is_90_utc_days' || true)" 1

# The writer, run from a Chicago session, writes the UTC expiry the rule wants.
for tz in America/Chicago UTC Pacific/Auckland; do
  uid="$(q "SELECT gen_random_uuid()")"
  q "INSERT INTO public.profiles VALUES ('${uid}', true, 'lifetime', '2020-01-01')" >/dev/null
  out="$("${pg17_bin}/psql" -X -q -h "$socket_dir" -p "$port" -U postgres -d postgres -Atc "
    SET TimeZone = '${tz}'; SET probe.role = 'service_role';
    SELECT (public.grant_lifetime_vip_monthly_diamonds('${uid}',
             date_trunc('month', now() AT TIME ZONE 'America/Chicago')::date)->>'success');" 2>&1 | tail -1 || true)"
  expect_eq "writer succeeds from a ${tz} session" "$out" true
  expect_eq "writer's expiry is 90 UTC days (${tz})" "$(q "
    SELECT expires_at = ((issued_at AT TIME ZONE 'UTC') + interval '90 days') AT TIME ZONE 'UTC'
      FROM public.lifetime_vip_diamond_lots WHERE user_id='${uid}'")" t
done
expect_eq 'writer installed body md5' \
  "$(q "SELECT md5(pg_get_functiondef('public.grant_lifetime_vip_monthly_diamonds(uuid,date)'::regprocedure))")" \
  "$(grep -o "IS DISTINCT FROM '[0-9a-f]\{32\}'" "$migration" | tail -1 | grep -o '[0-9a-f]\{32\}')"

echo '== a second install is refused and changes nothing =='
if "${psql_cmd[@]}" -f "$migration" >/dev/null 2>"${probe_root}/second.err"; then fail 'the file installed twice'; fi
grep -q 'VIP_LOT_EXPIRY_PREIMAGE' "${probe_root}/second.err" || fail "second install refused for another reason: $(cat "${probe_root}/second.err")"
echo '  ok  second install refused by the pre-image check'
echo 'PASS'

-- 20261211234233_a_decoy_credential_alerts_once_and_opens_nothing.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- A DECOY CREDENTIAL ALERTS ONCE AND OPENS NOTHING (2026-12-11, security
-- swarm item 1, lane account-security).
--
-- WHY. World Hub, Club Commander, Club Arena and the workers are PUBLIC
-- repositories. A leaked credential is found by a scanner within minutes, and
-- nothing told us when one was tried. Decoy credentials (values in this
-- platform's own key formats, planted where a real leak would plausibly sit)
-- turn that first try into an alert. A decoy is not a credential anywhere: no
-- route, engine endpoint or role accepts it, so recognising one only adds the
-- alert to the refusal that would have happened anyway.
--
-- WHERE THE DECOYS ARE IS NOT IN ANY REPOSITORY. This file holds no value and
-- no fingerprint. The registry is smarter_private.security_decoy_credentials,
-- filled after install by an operator through
-- public.fn_security_decoy_register (service role only), with the SHA-256 of
-- each value and where it was planted. Nothing a public reader can see says
-- which values are decoys.
--
-- WHAT THIS ADDS
--   smarter_private.security_decoy_credentials  fingerprint (sha256 hex of the
--     value), label, planted_where, active. RLS on, no grant to any browser
--     role, and smarter_private is not exposed through the API.
--   smarter_private.security_decoy_uses  one row per (source, clock hour):
--     the source is the caller's address, kept only as an HMAC under a random
--     per-install pepper (never the address itself), with the decoys, the
--     components and the routes it tried, the last user agent and the number
--     of uses. The unique key is what makes "one alert per source per hour"
--     exact under any concurrency.
--   smarter_private.security_decoy_settings  the pepper (one row).
--   public.fn_security_decoy_fingerprints()  the active fingerprints, for the
--     World Hub and engine caches (a credential is only checked against the
--     registry after it has already failed real authentication).
--   public.fn_security_decoy_record_use(fingerprint, component, route,
--     address, user_agent)  answers {"decoy": false} for anything not in the
--     registry and records nothing; for a decoy it records the use and, the
--     first time that source is seen in the clock hour, raises exactly one
--     Production Alert (fn_record_operational_alert, source 'security-decoy',
--     severity critical, addressed to the Production Alerts fleet) carrying
--     the component, route, address hash and user agent. Past 30 sources in
--     one hour every further source is still recorded but shares ONE flood
--     alert for that hour, so a botnet cannot flood the inbox.
--   public.fn_security_decoy_resolve_quiet()  resolves (status 'resolved')
--     the firing decoy alerts of every source that has been quiet for a full
--     clock hour; investigation_status is left to the fleet.
--   public.fn_security_decoy_register(value_sha256, label, planted_where)
--     the operator's door (scripts/ops/register-decoy-credential.mjs).
--   All four: SECURITY DEFINER, search_path pinned, EXECUTE revoked from
--   PUBLIC, anon and authenticated and granted to service_role only. Probed
--   below inside always-undone subtransactions.
--
-- COST. Three new tables in smarter_private, no foreign key to any existing
-- relation, no lock on a hot table; one transaction; 2 s lock_timeout and a
-- 10 s statement budget. periodic-work: none added. Writes happen only when a
-- registered decoy is presented.
--
-- Native proof: tests/sql/security-decoys-2026-12-11/run.sh.
-- Pinned by tests/a-decoy-credential-alerts-once-and-opens-nothing.law.test.ts.
--
-- @live-proof: to_regclass('smarter_private.security_decoy_credentials') IS NOT NULL AND to_regclass('smarter_private.security_decoy_uses') IS NOT NULL AND has_function_privilege('service_role', 'public.fn_security_decoy_record_use(text,text,text,text,text)', 'EXECUTE') AND NOT has_function_privilege('anon', 'public.fn_security_decoy_record_use(text,text,text,text,text)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_security_decoy_fingerprints()', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_security_decoy_register(text,text,text)', 'EXECUTE')

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '10s';

DO $pre$
BEGIN
  IF to_regnamespace('smarter_private') IS NULL THEN
    RAISE EXCEPTION 'DECOY_PREREQUISITE: schema smarter_private is not installed' USING ERRCODE = '55000';
  END IF;
  IF to_regprocedure('extensions.hmac(bytea,bytea,text)') IS NULL
     OR to_regprocedure('extensions.gen_random_bytes(integer)') IS NULL THEN
    RAISE EXCEPTION 'DECOY_PREREQUISITE: pgcrypto (extensions.hmac, extensions.gen_random_bytes) is not installed'
      USING ERRCODE = '55000';
  END IF;
  IF to_regprocedure('public.fn_record_operational_alert(text,text,text,text,text,jsonb)') IS NULL THEN
    RAISE EXCEPTION 'DECOY_PREREQUISITE: public.fn_record_operational_alert (the Production Alerts inbox) is not installed'
      USING ERRCODE = '55000';
  END IF;
END
$pre$;

-- ── Registry ────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS smarter_private.security_decoy_credentials (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  fingerprint    text NOT NULL UNIQUE CHECK (fingerprint ~ '^[0-9a-f]{64}$'),
  label          text NOT NULL CHECK (char_length(label) BETWEEN 1 AND 80),
  planted_where  text NOT NULL CHECK (char_length(planted_where) BETWEEN 1 AND 300),
  active         boolean NOT NULL DEFAULT true,
  created_at     timestamptz NOT NULL DEFAULT clock_timestamp()
);
ALTER TABLE smarter_private.security_decoy_credentials ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON smarter_private.security_decoy_credentials FROM PUBLIC, anon, authenticated, service_role;

CREATE TABLE IF NOT EXISTS smarter_private.security_decoy_settings (
  singleton  boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  pepper     bytea NOT NULL CHECK (octet_length(pepper) = 32)
);
ALTER TABLE smarter_private.security_decoy_settings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON smarter_private.security_decoy_settings FROM PUBLIC, anon, authenticated, service_role;
INSERT INTO smarter_private.security_decoy_settings (singleton, pepper)
VALUES (true, extensions.gen_random_bytes(32))
ON CONFLICT (singleton) DO NOTHING;

CREATE TABLE IF NOT EXISTS smarter_private.security_decoy_uses (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  address_hash  text NOT NULL CHECK (address_hash ~ '^[0-9a-f]{64}$'),
  hour_bucket   timestamptz NOT NULL,
  first_at      timestamptz NOT NULL DEFAULT clock_timestamp(),
  last_at       timestamptz NOT NULL DEFAULT clock_timestamp(),
  uses          integer NOT NULL DEFAULT 1 CHECK (uses >= 1),
  decoy_labels  text[] NOT NULL DEFAULT '{}',
  components    text[] NOT NULL DEFAULT '{}',
  routes        text[] NOT NULL DEFAULT '{}',
  user_agent    text,
  alert_id      bigint,
  alert_kind    text NOT NULL CHECK (alert_kind IN ('source', 'flood', 'none')),
  UNIQUE (address_hash, hour_bucket)
);
CREATE INDEX IF NOT EXISTS security_decoy_uses_hour_idx ON smarter_private.security_decoy_uses (hour_bucket);
ALTER TABLE smarter_private.security_decoy_uses ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON smarter_private.security_decoy_uses FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON TABLE smarter_private.security_decoy_credentials IS
  'Decoy credential registry (20261211234233). Fingerprints only (sha256 hex of the planted value). Service role through SECURITY DEFINER functions only. Which values are decoys is recorded nowhere else.';
COMMENT ON TABLE smarter_private.security_decoy_uses IS
  'One row per (source address HMAC, clock hour) that presented a decoy credential (20261211234233). The unique key bounds alerts to one per source per hour.';

-- ── Fingerprints for the caches ─────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.fn_security_decoy_fingerprints()
RETURNS text[]
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
  SELECT coalesce(array_agg(fingerprint ORDER BY fingerprint), '{}'::text[])
    FROM smarter_private.security_decoy_credentials
   WHERE active;
$function$;
REVOKE ALL ON FUNCTION public.fn_security_decoy_fingerprints() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_security_decoy_fingerprints() TO service_role;

-- ── Registration (operator) ─────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.fn_security_decoy_register(
  p_fingerprint text, p_label text, p_planted_where text
) RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  v_id uuid;
BEGIN
  IF p_fingerprint IS NULL OR p_fingerprint !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'DECOY_INVALID: the fingerprint must be the 64-hex sha256 of the planted value'
      USING ERRCODE = '22023';
  END IF;
  INSERT INTO smarter_private.security_decoy_credentials (fingerprint, label, planted_where)
  VALUES (p_fingerprint, left(btrim(p_label), 80), left(btrim(p_planted_where), 300))
  ON CONFLICT (fingerprint) DO UPDATE
     SET label = EXCLUDED.label, planted_where = EXCLUDED.planted_where, active = true
  RETURNING id INTO v_id;
  RETURN v_id;
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_security_decoy_register(text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_security_decoy_register(text, text, text) TO service_role;

-- ── Resolution: a source that has gone quiet ────────────────────────────────
-- A decoy-use alert reports activity, so it resolves when that activity has
-- stopped: no use from the same source in the current or the previous clock
-- hour. The flood alert resolves the same way once its hour is two hours old.
-- Resolution never touches investigation_status: the Production Alerts fleet
-- still triages every row. Called by fn_security_decoy_record_use on every
-- decoy use and by the daily provider account watch; no timer of its own.
CREATE OR REPLACE FUNCTION public.fn_security_decoy_resolve_quiet()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  v_cutoff timestamptz := date_trunc('hour', clock_timestamp()) - interval '1 hour';
  v_count  integer;
BEGIN
  UPDATE public.operational_alert_events e
     SET status = 'resolved',
         payload = e.payload || jsonb_build_object('resolved_at', clock_timestamp(),
           'resolution', 'no further use of a decoy credential from this source for a full clock hour')
   WHERE e.source = 'security-decoy' AND e.status = 'firing'
     AND CASE WHEN pg_input_is_valid(e.payload->>'hour', 'timestamp with time zone')
              THEN (e.payload->>'hour')::timestamptz < v_cutoff ELSE false END
     AND NOT EXISTS (
       SELECT 1 FROM smarter_private.security_decoy_uses u
        WHERE u.address_hash = e.payload->>'address_hash' AND u.hour_bucket >= v_cutoff);
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_security_decoy_resolve_quiet() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_security_decoy_resolve_quiet() TO service_role;

-- ── A use ───────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.fn_security_decoy_record_use(
  p_fingerprint text, p_component text, p_route text, p_address text, p_user_agent text
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  c_flood_after constant integer := 30;
  v_decoy      smarter_private.security_decoy_credentials%ROWTYPE;
  v_pepper     bytea;
  v_address    text := left(coalesce(nullif(btrim(p_address), ''), 'unknown'), 100);
  v_hash       text;
  v_hour       timestamptz := date_trunc('hour', clock_timestamp());
  v_component  text := left(coalesce(nullif(btrim(p_component), ''), 'unknown'), 40);
  v_route      text := left(coalesce(nullif(btrim(p_route), ''), 'unknown'), 200);
  v_ua         text := left(nullif(btrim(p_user_agent), ''), 300);
  v_inserted   boolean;
  v_row_id     bigint;
  v_sources    integer;
  v_kind       text := 'none';
  v_alert      bigint;
BEGIN
  IF p_fingerprint IS NULL OR p_fingerprint !~ '^[0-9a-f]{64}$' THEN
    RETURN jsonb_build_object('decoy', false);
  END IF;
  SELECT * INTO v_decoy FROM smarter_private.security_decoy_credentials
   WHERE fingerprint = p_fingerprint AND active;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('decoy', false);
  END IF;

  PERFORM public.fn_security_decoy_resolve_quiet();
  SELECT pepper INTO v_pepper FROM smarter_private.security_decoy_settings WHERE singleton;
  v_hash := encode(extensions.hmac(convert_to(v_address, 'UTF8'), v_pepper, 'sha256'), 'hex');

  INSERT INTO smarter_private.security_decoy_uses AS u
         (address_hash, hour_bucket, decoy_labels, components, routes, user_agent, alert_kind)
  VALUES (v_hash, v_hour, ARRAY[v_decoy.label], ARRAY[v_component], ARRAY[v_route], v_ua, 'none')
  ON CONFLICT (address_hash, hour_bucket) DO UPDATE
     SET uses = u.uses + 1,
         last_at = clock_timestamp(),
         user_agent = coalesce(EXCLUDED.user_agent, u.user_agent),
         decoy_labels = CASE WHEN v_decoy.label = ANY (u.decoy_labels) OR cardinality(u.decoy_labels) >= 20
                             THEN u.decoy_labels ELSE u.decoy_labels || v_decoy.label END,
         components = CASE WHEN v_component = ANY (u.components) OR cardinality(u.components) >= 10
                           THEN u.components ELSE u.components || v_component END,
         routes = CASE WHEN v_route = ANY (u.routes) OR cardinality(u.routes) >= 20
                       THEN u.routes ELSE u.routes || v_route END
  RETURNING id, (xmax = 0) INTO v_row_id, v_inserted;

  IF NOT v_inserted THEN
    RETURN jsonb_build_object('decoy', true, 'alerted', false);
  END IF;

  SELECT count(*) INTO v_sources FROM smarter_private.security_decoy_uses WHERE hour_bucket = v_hour;
  IF v_sources <= c_flood_after THEN
    v_kind := 'source';
  ELSIF v_sources = c_flood_after + 1 THEN
    v_kind := 'flood';
  END IF;

  IF v_kind <> 'none' THEN
    BEGIN
      v_alert := public.fn_record_operational_alert(
        'security-decoy',
        CASE v_kind WHEN 'source' THEN 'decoy-use:' || v_hash || ':' || to_char(v_hour AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24')
                    ELSE 'decoy-flood:' || to_char(v_hour AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24') END,
        CASE v_kind WHEN 'source' THEN 'DecoyCredentialUsed' ELSE 'DecoyCredentialFlood' END,
        'firing', 'critical',
        jsonb_build_object(
          'summary', CASE v_kind
            WHEN 'source' THEN 'A decoy credential (' || v_decoy.label || ') was presented to ' || v_component || ' ' || v_route
              || '. It was refused and opened nothing. Someone has read a public repository and is trying what they found.'
            ELSE 'More than ' || c_flood_after || ' sources presented decoy credentials this hour; further sources are recorded in smarter_private.security_decoy_uses without separate alerts.' END,
          'component', v_component,
          'route', v_route,
          'address_hash', v_hash,
          'user_agent', v_ua,
          'decoy_label', v_decoy.label,
          'planted_where', v_decoy.planted_where,
          'hour', v_hour,
          'use_row_id', v_row_id,
          'target_task_id', '01a09b86-5ba8-7290-8657-1041f13dd3ca'));
    EXCEPTION WHEN OTHERS THEN
      -- The use row is the record even when the inbox is unavailable.
      RAISE WARNING 'security_decoy_alert_failed SQLSTATE=%', SQLSTATE;
      v_alert := NULL;
    END;
  END IF;

  UPDATE smarter_private.security_decoy_uses SET alert_id = v_alert, alert_kind = v_kind WHERE id = v_row_id;
  RETURN jsonb_build_object('decoy', true, 'alerted', v_alert IS NOT NULL, 'alert_id', v_alert, 'alert_kind', v_kind);
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_security_decoy_record_use(text, text, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_security_decoy_record_use(text, text, text, text, text) TO service_role;

-- ── Probes (always undone) ──────────────────────────────────────────────────
-- @probe-for: public.fn_security_decoy_record_use
DO $probe$
DECLARE
  fp text := repeat('ab', 32);
  r1 jsonb; r2 jsonb; r3 jsonb; r4 jsonb;
BEGIN
  PERFORM public.fn_security_decoy_register(fp, 'probe', 'probe');
  r1 := public.fn_security_decoy_record_use(fp, 'probe', '/probe', '192.0.2.1', 'probe');
  r2 := public.fn_security_decoy_record_use(fp, 'probe', '/probe', '192.0.2.1', 'probe');
  r3 := public.fn_security_decoy_record_use(fp, 'probe', '/probe', '192.0.2.2', 'probe');
  r4 := public.fn_security_decoy_record_use(repeat('cd', 32), 'probe', '/probe', '192.0.2.3', 'probe');
  IF (r1->>'alerted')::boolean IS NOT TRUE THEN
    RAISE EXCEPTION 'DECOY_PROBE: the first use from a source must alert, got %', r1;
  END IF;
  IF (r2->>'alerted')::boolean IS NOT FALSE THEN
    RAISE EXCEPTION 'DECOY_PROBE: a second use from the same source in the hour must not alert, got %', r2;
  END IF;
  IF (r3->>'alerted')::boolean IS NOT TRUE THEN
    RAISE EXCEPTION 'DECOY_PROBE: a second source must alert once, got %', r3;
  END IF;
  IF (r4->>'decoy')::boolean IS NOT FALSE THEN
    RAISE EXCEPTION 'DECOY_PROBE: an unregistered value is not a decoy, got %', r4;
  END IF;
  IF (SELECT count(*) FROM public.operational_alert_events WHERE source = 'security-decoy' AND payload->>'component' = 'probe') <> 2 THEN
    RAISE EXCEPTION 'DECOY_PROBE: expected exactly two alert rows';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_security_decoy_fingerprints
DO $probe$
BEGIN
  PERFORM public.fn_security_decoy_register(repeat('ef', 32), 'probe', 'probe');
  IF NOT (repeat('ef', 32) = ANY (public.fn_security_decoy_fingerprints())) THEN
    RAISE EXCEPTION 'DECOY_PROBE: a registered fingerprint is not listed';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_security_decoy_resolve_quiet
DO $probe$
BEGIN
  IF public.fn_security_decoy_resolve_quiet() IS NULL THEN
    RAISE EXCEPTION 'DECOY_PROBE: resolve_quiet must answer a count';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_security_decoy_register
DO $probe$
BEGIN
  BEGIN
    PERFORM public.fn_security_decoy_register('not-a-digest', 'probe', 'probe');
    RAISE EXCEPTION 'DECOY_PROBE: a malformed fingerprint was accepted';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

DO $done$ BEGIN RAISE NOTICE 'security decoys: installed'; END $done$;

COMMIT;

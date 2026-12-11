-- 20261211200557_a_player_is_told_when_a_new_device_signs_in_and_can_sign_out.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- A PLAYER IS TOLD WHEN A NEW DEVICE SIGNS IN, AND CAN SIGN OUT EVERYWHERE
-- (2026-12-11, player protection, lane account-security).
--
-- WHY. Account takeover is the commonest way a player loses chips, and the
-- platform told nobody when their account signed in from somewhere new. The
-- only device list (public.user_sessions, World Hub Settings > Connected
-- Devices) keeps raw IP addresses, keys a device on browser name + IP, and its
-- "Remove" signs nothing out.
--
-- WHAT THIS ADDS (World Hub is the only caller, through its service role, and
-- only after it has verified the caller's own Supabase session):
--
--   public.account_sign_in_devices   one row per (account, browser). The
--     browser is named by device_key: HMAC-SHA256, keyed per account, of a
--     random 256-bit id the server keeps in an HttpOnly, Secure cookie. No IP
--     address and no raw user agent is stored, only a short label such as
--     "Chrome On macOS". RLS on; a signed-in player may read the label and
--     times of their OWN rows (never device_key); no browser role can write.
--     Bounded per account: 50 rows, and rows unseen for 400 days are dropped
--     by the writer itself (no cron).
--
--   public.account_security_events   append-only audit of new-device notices
--     and Sign Out Everywhere. RLS on, owner-only reads, service role may only
--     SELECT and INSERT, and the existing fn_ca_audit_append_only trigger
--     refuses UPDATE, DELETE and TRUNCATE (its own trigger name, so the ten
--     tables of 20261211030041 keep their count).
--
--   fn_account_sign_in_device_record(user, key, label, session, is_sign_in)
--     upsert; answers notify=true only for a sign-in from a browser this
--     account has never used while the account already has another recorded
--     device. The first device an account ever records is its baseline (no
--     notice), so the rollout does not message every player at once.
--   fn_account_sign_in_device_notice_result(user, device, delivered, channels)
--     records whether the notice reached the player (durable: the row is
--     'pending' from the moment notify=true is answered until this runs).
--   fn_account_sign_out_everywhere_record(user, label, outcome, detail)
--     audits a Sign Out Everywhere request and its result.
--   fn_account_sign_in_devices_list(user, this_device_key)
--     the Settings "Where You're Signed In" list; signed_in is read from
--     auth.sessions by the session id the device last signed in with, through
--     its runtime regclass (a schema-only copy may lack Supabase's auth
--     tables), and is NULL when it cannot be read.
--
--   All four: SECURITY DEFINER, search_path pinned, EXECUTE revoked from
--   PUBLIC, anon and authenticated and granted to service_role only. Each is
--   probed below inside an always-undone subtransaction.
--
-- COST. Two new tables, no foreign key to any existing relation (auth.users
-- included), so no lock on a hot table; one transaction; 2 s lock_timeout and
-- a 10 s statement budget. periodic-work: none added.
--
-- Native proof: tests/sql/player-protection-2026-12-11/run.sh.
-- Pinned by tests/a-sign-in-device-record-stays-off-the-browser.law.test.ts.
--
-- @live-proof: to_regclass('public.account_sign_in_devices') IS NOT NULL AND to_regclass('public.account_security_events') IS NOT NULL AND has_function_privilege('service_role', 'public.fn_account_sign_in_device_record(uuid,text,text,uuid,boolean)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_account_sign_in_device_record(uuid,text,text,uuid,boolean)', 'EXECUTE') AND NOT has_function_privilege('anon', 'public.fn_account_sign_in_devices_list(uuid,text)', 'EXECUTE') AND NOT has_table_privilege('authenticated', 'public.account_sign_in_devices', 'INSERT') AND NOT has_table_privilege('authenticated', 'public.account_security_events', 'INSERT')

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '10s';

DO $pre$
BEGIN
  IF to_regprocedure('public.fn_ca_audit_append_only()') IS NULL THEN
    RAISE EXCEPTION 'PLAYER_PROTECTION_PREREQUISITE: public.fn_ca_audit_append_only() (20261211030041) is not installed'
      USING ERRCODE = '55000';
  END IF;
END
$pre$;

-- ── Devices ─────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.account_sign_in_devices (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id          uuid NOT NULL,
  device_key       text NOT NULL CHECK (device_key ~ '^[0-9a-f]{64}$'),
  device_label     text NOT NULL CHECK (char_length(device_label) BETWEEN 1 AND 80),
  first_seen_at    timestamptz NOT NULL DEFAULT now(),
  last_seen_at     timestamptz NOT NULL DEFAULT now(),
  last_sign_in_at  timestamptz,
  last_session_id  uuid,
  sign_in_count    integer NOT NULL DEFAULT 0 CHECK (sign_in_count >= 0),
  notice_status    text NOT NULL DEFAULT 'none'
                   CHECK (notice_status IN ('none', 'baseline', 'pending', 'sent', 'failed')),
  notice_at        timestamptz,
  CONSTRAINT account_sign_in_devices_one_row_per_browser UNIQUE (user_id, device_key)
);
CREATE INDEX IF NOT EXISTS account_sign_in_devices_by_account
  ON public.account_sign_in_devices (user_id, last_seen_at DESC);

ALTER TABLE public.account_sign_in_devices ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.account_sign_in_devices FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT (id, device_label, first_seen_at, last_seen_at, last_sign_in_at)
  ON public.account_sign_in_devices TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.account_sign_in_devices TO service_role;
DROP POLICY IF EXISTS account_sign_in_devices_owner_reads ON public.account_sign_in_devices;
CREATE POLICY account_sign_in_devices_owner_reads ON public.account_sign_in_devices
  FOR SELECT TO authenticated USING (user_id = (SELECT auth.uid()));

-- ── Audit ───────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.account_security_events (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id       uuid NOT NULL,
  event         text NOT NULL CHECK (event IN ('new_device_sign_in', 'sign_out_everywhere')),
  outcome       text NOT NULL CHECK (outcome IN ('sent', 'failed', 'revoked', 'refused')),
  device_label  text CHECK (device_label IS NULL OR char_length(device_label) BETWEEN 1 AND 80),
  detail        jsonb NOT NULL DEFAULT '{}'::jsonb
                CHECK (jsonb_typeof(detail) = 'object' AND octet_length(detail::text) <= 2000),
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS account_security_events_by_account
  ON public.account_security_events (user_id, created_at DESC);

ALTER TABLE public.account_security_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.account_security_events FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT (id, event, outcome, device_label, created_at)
  ON public.account_security_events TO authenticated;
GRANT SELECT, INSERT ON public.account_security_events TO service_role;
DROP POLICY IF EXISTS account_security_events_owner_reads ON public.account_security_events;
CREATE POLICY account_security_events_owner_reads ON public.account_security_events
  FOR SELECT TO authenticated USING (user_id = (SELECT auth.uid()));

DROP TRIGGER IF EXISTS zz_account_security_events_append_only ON public.account_security_events;
CREATE TRIGGER zz_account_security_events_append_only
  BEFORE UPDATE OR DELETE ON public.account_security_events
  FOR EACH ROW EXECUTE FUNCTION public.fn_ca_audit_append_only();
DROP TRIGGER IF EXISTS zz_account_security_events_no_truncate ON public.account_security_events;
CREATE TRIGGER zz_account_security_events_no_truncate
  BEFORE TRUNCATE ON public.account_security_events
  FOR EACH STATEMENT EXECUTE FUNCTION public.fn_ca_audit_append_only();

-- ── Record a sign-in (or a sighting) of one browser ─────────────────────────
CREATE OR REPLACE FUNCTION public.fn_account_sign_in_device_record(
  p_user_id uuid, p_device_key text, p_device_label text, p_session_id uuid, p_is_sign_in boolean)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  v_label    text := left(coalesce(nullif(btrim(p_device_label), ''), 'Unknown Device'), 80);
  v_sign_in  boolean := coalesce(p_is_sign_in, false);
  v_others   integer;
  v_id       uuid;
  v_status   text;
  v_inserted boolean;
BEGIN
  IF p_user_id IS NULL OR p_device_key IS NULL OR p_device_key !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'SIGN_IN_DEVICE_INVALID: an account and a 64-hex device key are required'
      USING ERRCODE = '22023';
  END IF;

  SELECT count(*) INTO v_others
    FROM public.account_sign_in_devices d
   WHERE d.user_id = p_user_id AND d.device_key <> p_device_key;

  INSERT INTO public.account_sign_in_devices AS d
    (user_id, device_key, device_label, last_session_id, sign_in_count, last_sign_in_at, notice_status)
  VALUES
    (p_user_id, p_device_key, v_label, p_session_id,
     CASE WHEN v_sign_in THEN 1 ELSE 0 END,
     CASE WHEN v_sign_in THEN now() END,
     CASE WHEN NOT v_sign_in THEN 'none' WHEN v_others = 0 THEN 'baseline' ELSE 'pending' END)
  ON CONFLICT (user_id, device_key) DO UPDATE SET
    device_label    = EXCLUDED.device_label,
    last_seen_at    = now(),
    last_session_id = coalesce(EXCLUDED.last_session_id, d.last_session_id),
    sign_in_count   = d.sign_in_count
                      + CASE WHEN v_sign_in AND EXCLUDED.last_session_id IS DISTINCT FROM d.last_session_id
                             THEN 1 ELSE 0 END,
    last_sign_in_at = CASE WHEN v_sign_in AND EXCLUDED.last_session_id IS DISTINCT FROM d.last_session_id
                           THEN now() ELSE d.last_sign_in_at END
  RETURNING d.id, d.notice_status, (d.xmax = 0) INTO v_id, v_status, v_inserted;

  -- Bounded per account, by the writer itself: unseen for 400 days, or past
  -- the 50 most recently seen browsers. Never the row just written.
  DELETE FROM public.account_sign_in_devices d
   WHERE d.user_id = p_user_id AND d.id <> v_id
     AND (d.last_seen_at < now() - interval '400 days'
          OR d.id IN (SELECT x.id FROM public.account_sign_in_devices x
                       WHERE x.user_id = p_user_id AND x.id <> v_id
                       ORDER BY x.last_seen_at DESC, x.id OFFSET 49));

  RETURN jsonb_build_object(
    'device_id', v_id,
    'is_new', v_inserted,
    'notify', v_inserted AND v_status = 'pending',
    'other_devices', v_others);
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_account_sign_in_device_record(uuid, text, text, uuid, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_account_sign_in_device_record(uuid, text, text, uuid, boolean) TO service_role;

-- ── Record whether the new-device notice reached the player ────────────────
CREATE OR REPLACE FUNCTION public.fn_account_sign_in_device_notice_result(
  p_user_id uuid, p_device_id uuid, p_delivered boolean, p_channels jsonb)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  v_label text;
  v_outcome text := CASE WHEN coalesce(p_delivered, false) THEN 'sent' ELSE 'failed' END;
BEGIN
  IF p_user_id IS NULL OR p_device_id IS NULL THEN
    RAISE EXCEPTION 'SIGN_IN_DEVICE_INVALID: an account and a device are required' USING ERRCODE = '22023';
  END IF;

  UPDATE public.account_sign_in_devices d
     SET notice_status = v_outcome, notice_at = now()
   WHERE d.id = p_device_id AND d.user_id = p_user_id AND d.notice_status = 'pending'
  RETURNING d.device_label INTO v_label;
  IF NOT FOUND THEN
    RETURN false;
  END IF;

  INSERT INTO public.account_security_events (user_id, event, outcome, device_label, detail)
  VALUES (p_user_id, 'new_device_sign_in', v_outcome, v_label,
          jsonb_build_object('channels',
            CASE WHEN jsonb_typeof(p_channels) = 'object' AND octet_length(p_channels::text) <= 1000
                 THEN p_channels ELSE '{}'::jsonb END));
  RETURN true;
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_account_sign_in_device_notice_result(uuid, uuid, boolean, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_account_sign_in_device_notice_result(uuid, uuid, boolean, jsonb) TO service_role;

-- ── Audit a Sign Out Everywhere ─────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.fn_account_sign_out_everywhere_record(
  p_user_id uuid, p_device_label text, p_outcome text, p_detail jsonb)
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  v_id bigint;
BEGIN
  IF p_user_id IS NULL OR p_outcome IS NULL OR p_outcome NOT IN ('revoked', 'failed', 'refused') THEN
    RAISE EXCEPTION 'SIGN_OUT_EVERYWHERE_INVALID: an account and an outcome (revoked, failed, refused) are required'
      USING ERRCODE = '22023';
  END IF;
  INSERT INTO public.account_security_events (user_id, event, outcome, device_label, detail)
  VALUES (p_user_id, 'sign_out_everywhere', p_outcome,
          left(nullif(btrim(p_device_label), ''), 80),
          CASE WHEN jsonb_typeof(p_detail) = 'object' AND octet_length(p_detail::text) <= 1000
               THEN p_detail ELSE '{}'::jsonb END)
  RETURNING id INTO v_id;
  RETURN v_id;
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_account_sign_out_everywhere_record(uuid, text, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_account_sign_out_everywhere_record(uuid, text, text, jsonb) TO service_role;

-- ── Where You're Signed In ──────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.fn_account_sign_in_devices_list(p_user_id uuid, p_this_device_key text)
RETURNS TABLE (id uuid, device_label text, first_seen_at timestamptz, last_seen_at timestamptz,
               last_sign_in_at timestamptz, signed_in boolean, this_device boolean)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  -- Supabase's own table; a schema-only copy may not hold it, so it is named
  -- only through the regclass this lookup returns.
  v_sessions regclass := to_regclass('auth.sessions');
BEGIN
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'SIGN_IN_DEVICE_INVALID: an account is required' USING ERRCODE = '22023';
  END IF;
  IF v_sessions IS NULL THEN
    RETURN QUERY
      SELECT d.id, d.device_label, d.first_seen_at, d.last_seen_at, d.last_sign_in_at,
             NULL::boolean, (p_this_device_key IS NOT NULL AND d.device_key = p_this_device_key)
        FROM public.account_sign_in_devices d
       WHERE d.user_id = p_user_id
       ORDER BY (p_this_device_key IS NOT NULL AND d.device_key = p_this_device_key) DESC, d.last_seen_at DESC
       LIMIT 50;
    RETURN;
  END IF;
  RETURN QUERY EXECUTE format(
    'SELECT d.id, d.device_label, d.first_seen_at, d.last_seen_at, d.last_sign_in_at,
            (d.last_session_id IS NOT NULL AND EXISTS (
               SELECT 1 FROM %s s
                WHERE s.id = d.last_session_id AND s.user_id = d.user_id
                  AND (s.not_after IS NULL OR s.not_after > statement_timestamp()))),
            ($2 IS NOT NULL AND d.device_key = $2)
       FROM public.account_sign_in_devices d
      WHERE d.user_id = $1
      ORDER BY ($2 IS NOT NULL AND d.device_key = $2) DESC, d.last_seen_at DESC
      LIMIT 50', v_sessions)
    USING p_user_id, p_this_device_key;
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_account_sign_in_devices_list(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_account_sign_in_devices_list(uuid, text) TO service_role;

-- ── Probes (always undone) ──────────────────────────────────────────────────
-- @probe-for: public.fn_account_sign_in_device_record
DO $probe$
DECLARE
  u uuid := gen_random_uuid();
  first_answer jsonb; second_answer jsonb; again jsonb;
BEGIN
  first_answer := public.fn_account_sign_in_device_record(u, repeat('a', 64), 'Chrome On macOS', gen_random_uuid(), true);
  IF (first_answer->>'notify')::boolean OR NOT (first_answer->>'is_new')::boolean THEN
    RAISE EXCEPTION 'PLAYER_PROTECTION_PROBE: the first device of an account must be its baseline, got %', first_answer;
  END IF;
  second_answer := public.fn_account_sign_in_device_record(u, repeat('b', 64), 'Safari On iOS', gen_random_uuid(), true);
  IF NOT (second_answer->>'notify')::boolean THEN
    RAISE EXCEPTION 'PLAYER_PROTECTION_PROBE: a second, new device must be noticed, got %', second_answer;
  END IF;
  again := public.fn_account_sign_in_device_record(u, repeat('b', 64), 'Safari On iOS', gen_random_uuid(), true);
  IF (again->>'notify')::boolean OR (again->>'is_new')::boolean THEN
    RAISE EXCEPTION 'PLAYER_PROTECTION_PROBE: a known device must not be noticed twice, got %', again;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_account_sign_in_device_notice_result
DO $probe$
DECLARE
  u uuid := gen_random_uuid();
  dev uuid;
BEGIN
  PERFORM public.fn_account_sign_in_device_record(u, repeat('c', 64), 'Chrome On Windows', NULL, true);
  dev := (public.fn_account_sign_in_device_record(u, repeat('d', 64), 'Firefox On Linux', NULL, true)->>'device_id')::uuid;
  IF NOT public.fn_account_sign_in_device_notice_result(u, dev, true, '{"in_app": true, "email": true}'::jsonb) THEN
    RAISE EXCEPTION 'PLAYER_PROTECTION_PROBE: a pending notice was not recorded';
  END IF;
  IF public.fn_account_sign_in_device_notice_result(u, dev, true, '{}'::jsonb) THEN
    RAISE EXCEPTION 'PLAYER_PROTECTION_PROBE: a notice was recorded twice';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.account_security_events e
                  WHERE e.user_id = u AND e.event = 'new_device_sign_in' AND e.outcome = 'sent') THEN
    RAISE EXCEPTION 'PLAYER_PROTECTION_PROBE: the notice left no audit row';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_account_sign_out_everywhere_record
DO $probe$
DECLARE
  u uuid := gen_random_uuid();
BEGIN
  IF public.fn_account_sign_out_everywhere_record(u, 'Chrome On macOS', 'revoked', '{"scope": "global"}'::jsonb) IS NULL THEN
    RAISE EXCEPTION 'PLAYER_PROTECTION_PROBE: sign out everywhere left no audit row';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_account_sign_in_devices_list
DO $probe$
DECLARE
  u uuid := gen_random_uuid();
  n integer;
  mine boolean;
BEGIN
  PERFORM public.fn_account_sign_in_device_record(u, repeat('e', 64), 'Edge On Windows', gen_random_uuid(), true);
  PERFORM public.fn_account_sign_in_device_record(u, repeat('f', 64), 'Chrome On Android', gen_random_uuid(), true);
  PERFORM public.fn_account_sign_in_device_record(gen_random_uuid(), repeat('f', 64), 'Not Mine', NULL, true);
  SELECT count(*), bool_or(l.this_device) INTO n, mine
    FROM public.fn_account_sign_in_devices_list(u, repeat('f', 64)) l;
  IF n <> 2 OR NOT mine THEN
    RAISE EXCEPTION 'PLAYER_PROTECTION_PROBE: the list must hold exactly this account''s 2 devices and flag this one (got %, %)', n, mine;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- ── Postconditions ─────────────────────────────────────────────────────────
DO $post$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'public.fn_account_sign_in_device_record(uuid,text,text,uuid,boolean)',
    'public.fn_account_sign_in_device_notice_result(uuid,uuid,boolean,jsonb)',
    'public.fn_account_sign_out_everywhere_record(uuid,text,text,jsonb)',
    'public.fn_account_sign_in_devices_list(uuid,text)'] LOOP
    IF has_function_privilege('anon', f, 'EXECUTE') OR has_function_privilege('authenticated', f, 'EXECUTE') THEN
      RAISE EXCEPTION 'PLAYER_PROTECTION_POSTCONDITION: a browser role can execute %', f;
    END IF;
    IF NOT has_function_privilege('service_role', f, 'EXECUTE') THEN
      RAISE EXCEPTION 'PLAYER_PROTECTION_POSTCONDITION: service_role cannot execute %', f;
    END IF;
  END LOOP;
  IF has_table_privilege('authenticated', 'public.account_sign_in_devices', 'INSERT, UPDATE, DELETE')
     OR has_table_privilege('anon', 'public.account_sign_in_devices', 'SELECT, INSERT, UPDATE, DELETE')
     OR has_column_privilege('authenticated', 'public.account_sign_in_devices', 'device_key', 'SELECT')
     OR has_table_privilege('authenticated', 'public.account_security_events', 'INSERT, UPDATE, DELETE')
     OR has_table_privilege('anon', 'public.account_security_events', 'SELECT, INSERT, UPDATE, DELETE')
     OR has_table_privilege('service_role', 'public.account_security_events', 'UPDATE, DELETE, TRUNCATE') THEN
    RAISE EXCEPTION 'PLAYER_PROTECTION_POSTCONDITION: a role holds more than this migration grants';
  END IF;
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.account_sign_in_devices'::regclass)
     OR NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.account_security_events'::regclass) THEN
    RAISE EXCEPTION 'PLAYER_PROTECTION_POSTCONDITION: row-level security is off';
  END IF;
  RAISE NOTICE 'player protection: installed';
END
$post$;

COMMIT;

-- 20261211213330_front_door_csp_violation_samples_and_signup_pass_hook.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- THE FRONT DOOR (security swarm, Dan 2026-12-11: "FULLY BUILD, FIX AND
-- ENHANCE... FULLY WIRED IN AND TESTED BEFORE CLAIMING SUCCESS").
-- Companion of Smarter-Poker-World-Hub draft PR on branch
-- wip/frontdoor-security-1211 (pages/api/auth/front-door.js and
-- pages/api/security/csp-report.js).
--
-- 1. CSP VIOLATION SAMPLES. smarter.poker enforces script-src by hash. Until
--    now a refused script was one runtime-log line per serverless instance,
--    so "a new blocked source on many pages" (something legitimate broke, or
--    an injection attempt) reached nobody. smarter_private.csp_violation_shapes
--    keeps ONE compact row per violation shape (disposition, directive,
--    blocked origin or keyword): counts, up to 10 sample page PATHS, and a
--    rolling one-hour window of distinct pages and distinct reporter keys.
--    No full URL, no query string, no cookie, no address: the reporter key
--    is an HMAC the World Hub computes under its own server secret, and this
--    function refuses anything that is not that shape. public.fn_csp_report_record
--    returns the shapes that have just crossed the spike line (enforced, at
--    least 5 distinct reporters on at least 3 distinct pages inside the hour,
--    not alerted in the last 6 hours) so the caller raises ONE Production
--    Alerts row per episode. A single address cannot fake a spike: it is one
--    reporter, and the World Hub caps each address durably before calling.
--
-- 2. SIGNUP FRONT-DOOR PASS AND THE before-user-created AUTH HOOK.
--    Signup, sign-in and password reset go from the browser straight to
--    Supabase Auth, so a script can farm accounts (25-chip signup bonus,
--    referral diamonds) without ever touching smarter.poker. The World Hub
--    now runs Vercel BotID plus durable per-address and per-device limits at
--    /api/auth/front-door and, for a human signup, records a 15-minute pass
--    for that address (public.fn_front_door_pass_issue; the email is hashed
--    here with a database-held salt, never stored raw).
--    public.fn_auth_before_user_created(event) is written for Supabase Auth's
--    "Before User Created" hook. It judges ONLY a self-service email signup
--    (provider email, not anonymous, not pre-confirmed): OAuth, phone, SSO and
--    service-created users pass untouched. A judged signup with a pass goes
--    ahead (the front door already counted its address: 10 per hour). One
--    WITHOUT a pass is counted per requesting address (check_rate_limit_strict,
--    hashed address key, 5 per hour and 20 per day by default) and refused.
--    MODE: smarter_private.front_door_settings.signup_hook_mode starts as
--    'observe': nothing is refused, every judgement is counted per day in
--    smarter_private.front_door_daily_outcomes, so the owner can see what
--    'enforce' WOULD refuse before switching it. Any internal error returns
--    '{}' (allow) and is counted as hook_error: an outage of this function
--    never stops a real person signing up, and Supabase Auth's own per-address
--    limits still apply.
--    NOT DONE HERE (live setting, main session applies): enabling the hook in
--    Supabase Auth > Hooks > Before User Created -> Postgres function
--    public.fn_auth_before_user_created. Until then this function is inert.
--
-- No foreign key to any table; no lock on a hot table; new objects only.
--
-- @live-proof: to_regclass('smarter_private.csp_violation_shapes') IS NOT NULL AND to_regclass('smarter_private.front_door_passes') IS NOT NULL AND to_regprocedure('public.fn_csp_report_record(text,jsonb)') IS NOT NULL AND to_regprocedure('public.fn_front_door_pass_issue(text,text,text)') IS NOT NULL AND to_regprocedure('public.fn_auth_before_user_created(jsonb)') IS NOT NULL AND NOT has_function_privilege('anon', 'public.fn_csp_report_record(text,jsonb)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_front_door_pass_issue(text,text,text)', 'EXECUTE') AND has_function_privilege('service_role', 'public.fn_csp_report_record(text,jsonb)', 'EXECUTE') AND has_function_privilege('supabase_auth_admin', 'public.fn_auth_before_user_created(jsonb)', 'EXECUTE') AND NOT has_function_privilege('anon', 'public.fn_auth_before_user_created(jsonb)', 'EXECUTE') AND NOT has_function_privilege('service_role', 'public.fn_auth_before_user_created(jsonb)', 'EXECUTE')

BEGIN;

SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

CREATE SCHEMA IF NOT EXISTS smarter_private;

-- ── Settings and salt ────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS smarter_private.front_door_settings (
  key        text PRIMARY KEY CHECK (key ~ '^[a-z_]{1,60}$'),
  value      text NOT NULL CHECK (length(value) <= 200),
  note       text,
  updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO smarter_private.front_door_settings (key, value, note) VALUES
  ('signup_hook_mode', 'observe', 'observe = count only, enforce = refuse; anything else counts as observe'),
  ('signup_per_address_hour', '5', 'self-service email signups per hashed address per hour'),
  ('signup_per_address_day', '20', 'self-service email signups per hashed address per day'),
  ('signup_pass_minutes', '15', 'how long a front-door pass stays valid'),
  ('csp_spike_reporters', '5', 'distinct reporters inside the window before a spike alert'),
  ('csp_spike_pages', '3', 'distinct pages inside the window before a spike alert'),
  ('csp_window_minutes', '60', 'rolling window for spike counting'),
  ('csp_realert_hours', '6', 'quiet period before the same shape alerts again')
ON CONFLICT (key) DO NOTHING;

CREATE TABLE IF NOT EXISTS smarter_private.front_door_salt (
  id   boolean PRIMARY KEY DEFAULT true CHECK (id),
  salt bytea NOT NULL
);
INSERT INTO smarter_private.front_door_salt (id, salt)
VALUES (true, extensions.gen_random_bytes(32))
ON CONFLICT (id) DO NOTHING;

REVOKE ALL ON smarter_private.front_door_settings, smarter_private.front_door_salt
  FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION smarter_private.fn_front_door_setting(p_key text, p_default text)
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'smarter_private'
AS $function$
  SELECT COALESCE((SELECT s.value FROM smarter_private.front_door_settings s WHERE s.key = p_key), p_default)
$function$;

CREATE OR REPLACE FUNCTION smarter_private.fn_front_door_int(p_key text, p_default integer)
RETURNS integer
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'smarter_private'
AS $function$
DECLARE
  v text := smarter_private.fn_front_door_setting(p_key, NULL);
BEGIN
  IF v ~ '^[0-9]{1,6}$' AND v::integer > 0 THEN
    RETURN v::integer;
  END IF;
  RETURN p_default;
END
$function$;

-- Keyed, one-way name for a network address or an email address. The salt
-- never leaves the database. Used by this hook and by the retention job
-- (20261211213411), so an address hashed there and one counted here agree.
CREATE OR REPLACE FUNCTION smarter_private.fn_front_door_key(p_kind text, p_value text)
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'smarter_private', 'extensions'
AS $function$
  SELECT CASE
           WHEN p_value IS NULL OR btrim(p_value) = '' THEN NULL
           ELSE 'h:' || left(encode(extensions.hmac(
                  convert_to(p_kind || ':' || lower(btrim(p_value)), 'UTF8'),
                  (SELECT s.salt FROM smarter_private.front_door_salt s WHERE s.id),
                  'sha256'), 'hex'), 40)
         END
$function$;

REVOKE ALL ON FUNCTION smarter_private.fn_front_door_setting(text, text),
                       smarter_private.fn_front_door_int(text, integer),
                       smarter_private.fn_front_door_key(text, text)
  FROM PUBLIC, anon, authenticated, service_role;

-- @probe-for: smarter_private.fn_front_door_int
DO $probe$
BEGIN
  IF smarter_private.fn_front_door_int('signup_pass_minutes', 99) <> 15
     OR smarter_private.fn_front_door_int('no_such_setting', 7) <> 7 THEN
    RAISE EXCEPTION 'fn_front_door_int returned the wrong value' USING ERRCODE = 'P0001';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- ── Daily outcome counters (what the hook did, or would have done) ───────────
CREATE TABLE IF NOT EXISTS smarter_private.front_door_daily_outcomes (
  day     date   NOT NULL,
  outcome text   NOT NULL CHECK (outcome ~ '^[a-z_]{1,40}$'),
  n       bigint NOT NULL DEFAULT 0,
  PRIMARY KEY (day, outcome)
);
REVOKE ALL ON smarter_private.front_door_daily_outcomes FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION smarter_private.fn_front_door_note(p_outcome text)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'smarter_private'
AS $function$
  INSERT INTO smarter_private.front_door_daily_outcomes AS o (day, outcome, n)
  VALUES ((now() AT TIME ZONE 'America/Chicago')::date, p_outcome, 1)
  ON CONFLICT (day, outcome) DO UPDATE SET n = o.n + 1
$function$;
REVOKE ALL ON FUNCTION smarter_private.fn_front_door_note(text) FROM PUBLIC, anon, authenticated, service_role;

-- ── Front-door passes ────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS smarter_private.front_door_passes (
  pass_id      bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  email_key    text        NOT NULL CHECK (email_key ~ '^h:[0-9a-f]{40}$'),
  action       text        NOT NULL CHECK (action IN ('signup')),
  reporter_key text        CHECK (reporter_key IS NULL OR reporter_key ~ '^[a-z]{1,4}:[0-9a-f]{16,64}$'),
  issued_at    timestamptz NOT NULL DEFAULT now(),
  expires_at   timestamptz NOT NULL,
  used_count   integer     NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS front_door_passes_lookup_idx
  ON smarter_private.front_door_passes (email_key, action, expires_at DESC);
CREATE INDEX IF NOT EXISTS front_door_passes_expires_idx
  ON smarter_private.front_door_passes (expires_at);
REVOKE ALL ON smarter_private.front_door_passes FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.fn_front_door_pass_issue(p_email text, p_action text, p_reporter text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'smarter_private', 'public'
SET statement_timeout TO '3s'
SET lock_timeout TO '500ms'
AS $function$
DECLARE
  v_email text := lower(btrim(COALESCE(p_email, '')));
  v_minutes integer := LEAST(60, smarter_private.fn_front_door_int('signup_pass_minutes', 15));
  v_expires timestamptz;
BEGIN
  IF p_action IS DISTINCT FROM 'signup' THEN
    RAISE EXCEPTION 'unknown front-door action' USING ERRCODE = '22023';
  END IF;
  IF length(v_email) < 3 OR length(v_email) > 254 OR v_email !~ '^[^@\s]+@[^@\s]+$' THEN
    RAISE EXCEPTION 'front-door pass needs an email address' USING ERRCODE = '22023';
  END IF;
  IF p_reporter IS NOT NULL AND p_reporter !~ '^[a-z]{1,4}:[0-9a-f]{16,64}$' THEN
    RAISE EXCEPTION 'reporter must be a hashed key' USING ERRCODE = '22023';
  END IF;
  v_expires := now() + make_interval(mins => v_minutes);
  INSERT INTO smarter_private.front_door_passes (email_key, action, reporter_key, expires_at)
  VALUES (smarter_private.fn_front_door_key('email', v_email), p_action, p_reporter, v_expires);
  RETURN jsonb_build_object('ok', true, 'expires_at', v_expires);
END
$function$;
REVOKE ALL ON FUNCTION public.fn_front_door_pass_issue(text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_front_door_pass_issue(text, text, text) TO service_role;

-- @probe-for: public.fn_front_door_pass_issue
DO $probe$
BEGIN
  PERFORM public.fn_front_door_pass_issue('probe@example.invalid', 'signup', 'a:0123456789abcdef0123');
  IF NOT EXISTS (SELECT 1 FROM smarter_private.front_door_passes
                  WHERE email_key = smarter_private.fn_front_door_key('email', 'probe@example.invalid')) THEN
    RAISE EXCEPTION 'pass was not recorded' USING ERRCODE = 'P0001';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- ── The before-user-created hook ─────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.fn_auth_before_user_created(event jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'smarter_private', 'public'
SET statement_timeout TO '3s'
SET lock_timeout TO '500ms'
AS $function$
DECLARE
  v_user     jsonb := COALESCE(event -> 'user', '{}'::jsonb);
  v_provider text  := lower(COALESCE(v_user -> 'app_metadata' ->> 'provider', ''));
  v_email    text  := lower(btrim(COALESCE(v_user ->> 'email', '')));
  v_ip       text  := NULLIF(btrim(COALESCE(event -> 'metadata' ->> 'ip_address', '')), '');
  v_enforce  boolean;
  v_addr     text;
  v_hour_ok  boolean := true;
  v_day_ok   boolean := true;
  v_pass     bigint;
BEGIN
  BEGIN
    -- Only a self-service email signup is judged.
    IF v_provider <> 'email' OR v_email = ''
       OR COALESCE(v_user ->> 'is_anonymous', 'false') = 'true'
       OR NULLIF(v_user ->> 'email_confirmed_at', '') IS NOT NULL THEN
      PERFORM smarter_private.fn_front_door_note('not_judged');
      RETURN '{}'::jsonb;
    END IF;

    v_enforce := smarter_private.fn_front_door_setting('signup_hook_mode', 'observe') = 'enforce';

    -- A pass means the World Hub front door already saw a person and counted
    -- this address durably (10 signups per address per hour there), so the
    -- signup goes ahead. This is also what keeps server-made signups
    -- (/api/auth/quick-signup reaches Auth from a Vercel address) from being
    -- counted against one shared address here.
    UPDATE smarter_private.front_door_passes p
       SET used_count = p.used_count + 1
     WHERE p.pass_id = (
             SELECT q.pass_id
               FROM smarter_private.front_door_passes q
              WHERE q.email_key = smarter_private.fn_front_door_key('email', v_email)
                AND q.action = 'signup'
                AND q.expires_at > now()
              ORDER BY q.expires_at DESC
              LIMIT 1)
    RETURNING p.pass_id INTO v_pass;

    IF v_pass IS NULL THEN
      -- No pass: this signup did not come through smarter.poker. Count the
      -- requesting address durably, then refuse (enforce) or count (observe).
      IF v_ip IS NOT NULL THEN
        v_addr := smarter_private.fn_front_door_key('address', v_ip);
        v_hour_ok := public.check_rate_limit_strict('fd-signup-addr-h:' || v_addr,
                       smarter_private.fn_front_door_int('signup_per_address_hour', 5), 3600);
        v_day_ok  := public.check_rate_limit_strict('fd-signup-addr-d:' || v_addr,
                       smarter_private.fn_front_door_int('signup_per_address_day', 20), 86400);
      END IF;
      IF NOT (v_hour_ok AND v_day_ok) THEN
        PERFORM smarter_private.fn_front_door_note(CASE WHEN v_enforce THEN 'refused_address_limit' ELSE 'would_refuse_address_limit' END);
        IF v_enforce THEN
          RETURN jsonb_build_object('error', jsonb_build_object(
            'http_code', 429,
            'message', 'Too Many New Accounts Have Been Created From This Network. Please Try Again Later.'));
        END IF;
        RETURN '{}'::jsonb;
      END IF;
      PERFORM smarter_private.fn_front_door_note(CASE WHEN v_enforce THEN 'refused_no_pass' ELSE 'would_refuse_no_pass' END);
      IF v_enforce THEN
        RETURN jsonb_build_object('error', jsonb_build_object(
          'http_code', 403,
          'message', 'Please Create Your Account On The Smarter.Poker Sign Up Page.'));
      END IF;
      RETURN '{}'::jsonb;
    END IF;

    PERFORM smarter_private.fn_front_door_note('passed');
    RETURN '{}'::jsonb;
  EXCEPTION WHEN OTHERS THEN
    -- Fail open: an error here must never stop a real signup. Supabase Auth's
    -- own per-address limits still apply.
    BEGIN
      PERFORM smarter_private.fn_front_door_note('hook_error');
    EXCEPTION WHEN OTHERS THEN
      NULL;
    END;
    RETURN '{}'::jsonb;
  END;
END
$function$;
REVOKE ALL ON FUNCTION public.fn_auth_before_user_created(jsonb) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_auth_before_user_created(jsonb) TO supabase_auth_admin;

-- @probe-for: public.fn_auth_before_user_created
DO $probe$
BEGIN
  -- Observe mode: a signup with no pass is counted and still allowed.
  IF public.fn_auth_before_user_created(
       '{"metadata":{"ip_address":"192.0.2.1"},"user":{"email":"probe@example.invalid","app_metadata":{"provider":"email"}}}'::jsonb)
     <> '{}'::jsonb THEN
    RAISE EXCEPTION 'observe mode refused a signup' USING ERRCODE = 'P0001';
  END IF;
  IF public.fn_auth_before_user_created('{"user":{"email":"x@example.invalid","app_metadata":{"provider":"google"}}}'::jsonb)
     <> '{}'::jsonb THEN
    RAISE EXCEPTION 'an OAuth signup was judged' USING ERRCODE = 'P0001';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- ── CSP violation samples ────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS smarter_private.csp_violation_shapes (
  shape_key        text        PRIMARY KEY CHECK (shape_key ~ '^[0-9a-f]{32}$'),
  disposition      text        NOT NULL CHECK (disposition IN ('enforce', 'report')),
  directive        text        NOT NULL CHECK (directive ~ '^[a-z][a-z-]{0,39}$'),
  blocked          text        NOT NULL CHECK (length(blocked) <= 120),
  first_seen       timestamptz NOT NULL DEFAULT now(),
  last_seen        timestamptz NOT NULL DEFAULT now(),
  total_count      bigint      NOT NULL DEFAULT 0,
  window_start     timestamptz NOT NULL DEFAULT now(),
  window_count     integer     NOT NULL DEFAULT 0,
  window_pages     text[]      NOT NULL DEFAULT '{}',
  window_reporters text[]      NOT NULL DEFAULT '{}',
  sample_pages     text[]      NOT NULL DEFAULT '{}',
  alerted_at       timestamptz
);
CREATE INDEX IF NOT EXISTS csp_violation_shapes_last_seen_idx
  ON smarter_private.csp_violation_shapes (last_seen);
REVOKE ALL ON smarter_private.csp_violation_shapes FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.fn_csp_report_record(p_reporter text, p_reports jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'smarter_private', 'public', 'extensions'
SET statement_timeout TO '3s'
SET lock_timeout TO '500ms'
AS $function$
DECLARE
  v_window    interval := make_interval(mins => smarter_private.fn_front_door_int('csp_window_minutes', 60));
  v_realert   interval := make_interval(hours => smarter_private.fn_front_door_int('csp_realert_hours', 6));
  v_reporters integer  := smarter_private.fn_front_door_int('csp_spike_reporters', 5);
  v_pages     integer  := smarter_private.fn_front_door_int('csp_spike_pages', 3);
  v_item      jsonb;
  v_disp      text;
  v_dir       text;
  v_blocked   text;
  v_page      text;
  v_key       text;
  v_row       smarter_private.csp_violation_shapes;
  v_recorded  integer := 0;
  v_rejected  integer := 0;
  v_alerts    jsonb := '[]'::jsonb;
BEGIN
  IF p_reporter IS NULL OR p_reporter !~ '^[a-z]{1,4}:[0-9a-f]{16,64}$' THEN
    RAISE EXCEPTION 'reporter must be a hashed key' USING ERRCODE = '22023';
  END IF;
  IF p_reports IS NULL OR jsonb_typeof(p_reports) <> 'array' THEN
    RAISE EXCEPTION 'reports must be an array' USING ERRCODE = '22023';
  END IF;

  FOR v_item IN SELECT e FROM jsonb_array_elements(p_reports) WITH ORDINALITY AS t(e, i) WHERE t.i <= 5 LOOP
    v_disp    := v_item ->> 'disposition';
    v_dir     := v_item ->> 'directive';
    v_blocked := COALESCE(v_item ->> 'blocked', '');
    v_page    := COALESCE(v_item ->> 'page', '');
    -- Compact and query-free, or not recorded at all.
    IF jsonb_typeof(v_item) <> 'object'
       OR v_disp IS NULL OR v_disp NOT IN ('enforce', 'report')
       OR v_dir IS NULL OR v_dir !~ '^[a-z][a-z-]{0,39}$'
       OR length(v_blocked) > 120 OR v_blocked ~ '[?#\s]'
       OR length(v_page) > 200 OR v_page ~ '[?#\s]' THEN
      v_rejected := v_rejected + 1;
      CONTINUE;
    END IF;
    IF v_blocked = '' THEN v_blocked := 'none'; END IF;
    IF v_page = '' THEN v_page := 'none'; END IF;
    v_key := md5(v_disp || '|' || v_dir || '|' || v_blocked);

    INSERT INTO smarter_private.csp_violation_shapes AS s
           (shape_key, disposition, directive, blocked, total_count, window_count,
            window_pages, window_reporters, sample_pages)
    VALUES (v_key, v_disp, v_dir, v_blocked, 1, 1, ARRAY[v_page], ARRAY[p_reporter], ARRAY[v_page])
    ON CONFLICT (shape_key) DO UPDATE SET
      last_seen        = now(),
      total_count      = s.total_count + 1,
      window_start     = CASE WHEN s.window_start < now() - v_window THEN now() ELSE s.window_start END,
      window_count     = CASE WHEN s.window_start < now() - v_window THEN 1 ELSE s.window_count + 1 END,
      window_pages     = CASE
                           WHEN s.window_start < now() - v_window THEN ARRAY[v_page]
                           WHEN v_page = ANY (s.window_pages) OR cardinality(s.window_pages) >= 20 THEN s.window_pages
                           ELSE s.window_pages || v_page END,
      window_reporters = CASE
                           WHEN s.window_start < now() - v_window THEN ARRAY[p_reporter]
                           WHEN p_reporter = ANY (s.window_reporters) OR cardinality(s.window_reporters) >= 20 THEN s.window_reporters
                           ELSE s.window_reporters || p_reporter END,
      sample_pages     = CASE
                           WHEN v_page = ANY (s.sample_pages) OR cardinality(s.sample_pages) >= 10 THEN s.sample_pages
                           ELSE s.sample_pages || v_page END
    RETURNING * INTO v_row;
    v_recorded := v_recorded + 1;

    IF v_row.disposition = 'enforce'
       AND cardinality(v_row.window_reporters) >= v_reporters
       AND cardinality(v_row.window_pages) >= v_pages
       AND (v_row.alerted_at IS NULL OR v_row.alerted_at < now() - v_realert) THEN
      UPDATE smarter_private.csp_violation_shapes SET alerted_at = now() WHERE shape_key = v_key;
      v_alerts := v_alerts || jsonb_build_object(
        'shape_key', v_key,
        'directive', v_row.directive,
        'blocked', v_row.blocked,
        'pages', to_jsonb(v_row.window_pages[1:5]),
        'page_count', cardinality(v_row.window_pages),
        'reporter_count', cardinality(v_row.window_reporters),
        'window_count', v_row.window_count,
        'first_seen', v_row.first_seen,
        'new_source', v_row.first_seen > now() - v_window,
        'episode', to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24'));
    END IF;
  END LOOP;

  RETURN jsonb_build_object('recorded', v_recorded, 'rejected', v_rejected, 'alerts', v_alerts);
END
$function$;
REVOKE ALL ON FUNCTION public.fn_csp_report_record(text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_csp_report_record(text, jsonb) TO service_role;

-- @probe-for: public.fn_csp_report_record
DO $probe$
BEGIN
  IF (public.fn_csp_report_record('a:0123456789abcdef0123',
        '[{"disposition":"enforce","directive":"script-src-elem","blocked":"https://probe.invalid","page":"/probe"},
          {"disposition":"enforce","directive":"script-src-elem","blocked":"https://probe.invalid","page":"/probe?token=x"}]'::jsonb)
        ->> 'recorded')::integer <> 1 THEN
    RAISE EXCEPTION 'csp sample did not record exactly the clean report' USING ERRCODE = 'P0001';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMENT ON FUNCTION public.fn_csp_report_record(text, jsonb) IS
  'Service-role only. Records at most 5 compact CSP violation shapes for one hashed reporter; returns shapes that crossed the spike line (enforced, >=5 reporters on >=3 pages inside the window, not alerted in 6h).';
COMMENT ON FUNCTION public.fn_auth_before_user_created(jsonb) IS
  'Supabase Auth before-user-created hook. Judges only self-service email signups: durable per-address limit and a World Hub front-door pass. Mode in smarter_private.front_door_settings.signup_hook_mode (observe|enforce). Fails open.';
COMMENT ON FUNCTION public.fn_front_door_pass_issue(text, text, text) IS
  'Service-role only. Records a 15-minute signup pass for an email (stored as a salted HMAC) after the World Hub front door saw a human.';

COMMIT;

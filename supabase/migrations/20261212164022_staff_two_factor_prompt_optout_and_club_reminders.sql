-- 20261212164022_staff_two_factor_prompt_optout_and_club_reminders.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- ACCOUNT-LEVEL CROSS-DEVICE OPT-OUT FOR THE STAFF TWO-FACTOR PROMPT AND
-- OWNER-TRIGGERED UNENROLLED STAFF REMINDERS (2026-12-12, security wave 2b)
--
-- WHAT THIS SOLVES:
--   1. Cross-device "No" opt-out: clicking "No" on "Protect Your Club: Turn On
--      Two-Factor" previously saved only to browser localStorage, so a staff
--      member signing in on another device, browser, origin (club.smarter.poker
--      vs smarter.poker) or native app saw the prompt again.
--      public.staff_second_factor_prompt_optout records the opt-out per account
--      via public.fn_ca_decline_staff_second_factor_prompt(), and
--      public.fn_ca_my_second_factor_status() now exposes prompt_declined and
--      sets prompt_enrollment = false once declined on any device.
--   2. Owner reminders without exposing staff names: a club owner sees
--      "Staff With Two-Factor: N Of M" in Club Settings (counts only, per
--      20261211234043) and cannot enable mandatory staff 2FA until all staff
--      are enrolled. public.fn_ca_remind_unenrolled_club_staff_two_factor(club)
--      lets the club owner send a rate-limited (once per 24h per club) in-app
--      notification to unenrolled owners, co-owners and admins of that club,
--      returning counts only (never names or user ids) and writing an audit
--      row.
--
-- SAFETY & COST:
--   - Two small new tables with RLS enabled and zero browser table privileges;
--     no foreign keys onto hot tables (clubs, auth.users).
--   - Two new browser-callable SECURITY DEFINER RPCs, both gated with
--     public.fn_caller_session_is_live() as their first statement, plus one
--     backwards-compatible CREATE OR REPLACE of fn_ca_my_second_factor_status().
--   - Self-unwinding probes prove dead-session 28000 refusals and status keys
--     before COMMIT.
--   - periodic-work: none added.
--
-- Native proof: tests/sql/staff-second-factor-optout-and-reminders-2026-12-12/run.sh.
-- Pinned by: tests/staff-two-factor-optout-and-reminders.law.test.ts.
--
-- ROLLBACK: restore fn_ca_my_second_factor_status() from 20261211030036; drop
-- fn_ca_decline_staff_second_factor_prompt(),
-- fn_ca_remind_unenrolled_club_staff_two_factor(uuid),
-- club_staff_two_factor_reminder_log, and staff_second_factor_prompt_optout.
--
-- @live-proof: (SELECT to_regclass('public.staff_second_factor_prompt_optout') IS NOT NULL AND to_regclass('public.club_staff_two_factor_reminder_log') IS NOT NULL AND to_regprocedure('public.fn_ca_decline_staff_second_factor_prompt()') IS NOT NULL AND to_regprocedure('public.fn_ca_remind_unenrolled_club_staff_two_factor(uuid)') IS NOT NULL AND strpos(pg_get_functiondef('public.fn_ca_my_second_factor_status()'::regprocedure), 'staff_second_factor_prompt_optout') > 0)

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

-- 1. Account-level permanent "No" opt-out for the staff 2FA prompt.
--    No FK onto auth.users (avoids hot-table locks).
CREATE TABLE IF NOT EXISTS public.staff_second_factor_prompt_optout (
  user_id     uuid PRIMARY KEY,
  declined_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.staff_second_factor_prompt_optout ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.staff_second_factor_prompt_optout FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.staff_second_factor_prompt_optout TO service_role;
COMMENT ON TABLE public.staff_second_factor_prompt_optout IS
  'Per-account permanent opt-out written when a staff member clicks No on Protect Your Club: Turn On Two-Factor. Managed only through fn_ca_decline_staff_second_factor_prompt. 20261212164022.';

-- 2. Per-club 24-hour rate limit for owner-triggered staff 2FA reminders.
--    No FK onto clubs (CLAUDE.md section 2 rule 10).
CREATE TABLE IF NOT EXISTS public.club_staff_two_factor_reminder_log (
  club_id        uuid PRIMARY KEY,
  reminded_by    uuid NOT NULL,
  reminded_at    timestamptz NOT NULL DEFAULT now(),
  reminded_count integer NOT NULL DEFAULT 0 CHECK (reminded_count >= 0)
);
ALTER TABLE public.club_staff_two_factor_reminder_log ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.club_staff_two_factor_reminder_log FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.club_staff_two_factor_reminder_log TO service_role;
COMMENT ON TABLE public.club_staff_two_factor_reminder_log IS
  'Per-club 24h cooldown ledger for fn_ca_remind_unenrolled_club_staff_two_factor. 20261212164022.';

-- 3. Authenticated staff member records permanent opt-out for their own account.
CREATE OR REPLACE FUNCTION public.fn_ca_decline_staff_second_factor_prompt()
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'auth'
AS $function$
DECLARE
  v_uid         uuid;
  v_declined_at timestamptz;
BEGIN
  IF NOT public.fn_caller_session_is_live() THEN
    RAISE EXCEPTION 'SESSION_REVOKED: this session is signed out - sign in again' USING ERRCODE = '28000';
  END IF;
  v_uid := auth.uid();
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'AUTH_REQUIRED: sign in to save this preference' USING ERRCODE = '42501';
  END IF;

  INSERT INTO public.staff_second_factor_prompt_optout AS o (user_id, declined_at)
  VALUES (v_uid, now())
  ON CONFLICT (user_id) DO UPDATE
    SET declined_at = LEAST(o.declined_at, EXCLUDED.declined_at)
  RETURNING o.declined_at INTO v_declined_at;

  RETURN jsonb_build_object(
    'declined', true,
    'declined_at', v_declined_at
  );
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_decline_staff_second_factor_prompt() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_ca_decline_staff_second_factor_prompt() TO authenticated, service_role;

-- 4. Status read: preserves every existing field, adds prompt_declined, and
--    keeps prompt_enrollment false once the caller has clicked No on any device.
CREATE OR REPLACE FUNCTION public.fn_ca_my_second_factor_status()
RETURNS jsonb
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'auth'
AS $function$
DECLARE
  v_scopes   text[];
  v_verified boolean;
  v_required boolean;
  v_aal2     boolean;
  v_declined boolean;
  v_factors  regclass;
BEGIN
  IF auth.uid() IS NULL THEN
    RETURN jsonb_build_object('signed_in', false);
  END IF;
  v_scopes := public.fn_ca_caller_staff_scopes();
  v_verified := false;
  v_factors := to_regclass('auth.mfa_factors');
  IF v_factors IS NOT NULL THEN
    EXECUTE format('SELECT EXISTS (SELECT 1 FROM %s f WHERE f.user_id = $1 AND f.status::text = %L)',
                   v_factors, 'verified')
      INTO v_verified USING auth.uid();
  END IF;
  v_required := public.fn_ca_second_factor_required();
  v_aal2 := public.fn_caller_has_aal2();
  SELECT EXISTS (
    SELECT 1 FROM public.staff_second_factor_prompt_optout o WHERE o.user_id = auth.uid()
  ) INTO v_declined;
  RETURN jsonb_build_object(
    'signed_in', true,
    'aal', CASE WHEN v_aal2 THEN 'aal2' ELSE 'aal1' END,
    'staff', cardinality(v_scopes) > 0,
    'has_verified_factor', v_verified,
    'required', v_required,
    'prompt_declined', COALESCE(v_declined, false),
    'prompt_enrollment', cardinality(v_scopes) > 0 AND NOT v_verified AND NOT COALESCE(v_declined, false),
    'blocked', v_required AND NOT v_aal2
  );
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_my_second_factor_status() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_ca_my_second_factor_status() TO authenticated, service_role;

-- 5. Owner-only reminder to unenrolled staff of THIS club (24h cooldown, counts only).
CREATE OR REPLACE FUNCTION public.fn_ca_remind_unenrolled_club_staff_two_factor(p_club_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'auth'
AS $function$
DECLARE
  v_actor         uuid;
  v_actor_profile uuid;
  v_club_name     text;
  v_last_at       timestamptz;
  v_now           timestamptz := now();
  v_factors       regclass;
  v_targets       uuid[];
  v_target        uuid;
  v_reminded      integer := 0;
  v_link          text;
  c_unenrolled    constant text :=
    'WITH staff AS (
       SELECT DISTINCT s.user_id
         FROM (
           SELECT c.owner_id AS user_id FROM public.clubs c WHERE c.id = $1
           UNION ALL
           SELECT cm.user_id
             FROM public.club_members cm
            WHERE cm.club_id = $1
              AND cm.role::text IN (''owner'', ''co_owner'', ''admin'')
              AND COALESCE(cm.status::text, ''active'') IN (''active'', ''approved'')
         ) s
        WHERE s.user_id IS NOT NULL
          AND s.user_id <> $2
          AND EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = s.user_id))';
BEGIN
  IF NOT public.fn_caller_session_is_live() THEN
    RAISE EXCEPTION 'SESSION_REVOKED: this session is signed out - sign in again' USING ERRCODE = '28000';
  END IF;
  IF p_club_id IS NULL THEN
    RAISE EXCEPTION 'INVALID_ARGUMENT: a club id is required' USING ERRCODE = '22023';
  END IF;
  SELECT c.name INTO v_club_name FROM public.clubs c WHERE c.id = p_club_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'CLUB_NOT_FOUND' USING ERRCODE = 'P0002';
  END IF;
  IF NOT public.fn_ca_caller_owns_club(p_club_id) THEN
    RAISE EXCEPTION 'NOT_CLUB_OWNER: only the club owner can remind club staff about two-factor'
      USING ERRCODE = '42501';
  END IF;

  v_actor := auth.uid();
  PERFORM pg_advisory_xact_lock(hashtextextended('ca_2fa_remind:' || p_club_id::text, 0));

  SELECT l.reminded_at INTO v_last_at
    FROM public.club_staff_two_factor_reminder_log l
   WHERE l.club_id = p_club_id
   FOR UPDATE;

  IF v_last_at IS NOT NULL AND v_last_at > v_now - interval '24 hours' THEN
    RAISE EXCEPTION 'REMINDER_COOLDOWN: staff were already reminded within the last 24 hours'
      USING ERRCODE = 'P0001',
            DETAIL = jsonb_build_object('next_allowed_at', v_last_at + interval '24 hours')::text;
  END IF;

  v_factors := to_regclass('auth.mfa_factors');
  IF v_factors IS NULL THEN
    EXECUTE c_unenrolled || ' SELECT COALESCE(array_agg(staff.user_id ORDER BY staff.user_id), ARRAY[]::uuid[]) FROM staff'
      INTO v_targets USING p_club_id, v_actor;
  ELSE
    EXECUTE c_unenrolled || format(
      ' SELECT COALESCE(array_agg(staff.user_id ORDER BY staff.user_id), ARRAY[]::uuid[])
          FROM staff
         WHERE NOT EXISTS (
           SELECT 1 FROM %s f WHERE f.user_id = staff.user_id AND f.status::text = %L
         )', v_factors, 'verified')
      INTO v_targets USING p_club_id, v_actor;
  END IF;

  v_reminded := COALESCE(cardinality(v_targets), 0);
  IF v_reminded = 0 THEN
    RETURN jsonb_build_object(
      'reminded_count', 0,
      'all_other_staff_enrolled', true
    );
  END IF;

  v_link := '/hub/club-arena/clubs/' || p_club_id::text || '/settings#settings-two-factor';
  SELECT p.id INTO v_actor_profile FROM public.profiles p WHERE p.id = v_actor;
  FOREACH v_target IN ARRAY v_targets LOOP
    INSERT INTO public.notifications (user_id, type, title, message, link, action_url, data, actor_id)
    VALUES (
      v_target,
      'club_security',
      'Turn On Two-Factor Authentication',
      format('%s Asked Club Staff To Turn On Two-Factor Authentication In Club Settings.',
             COALESCE(NULLIF(trim(v_club_name), ''), 'Your Club')),
      v_link,
      v_link,
      jsonb_build_object('club_id', p_club_id, 'reason', 'staff_two_factor_reminder'),
      v_actor_profile
    );
  END LOOP;

  INSERT INTO public.club_staff_two_factor_reminder_log AS l (club_id, reminded_by, reminded_at, reminded_count)
  VALUES (p_club_id, v_actor, v_now, v_reminded)
  ON CONFLICT (club_id) DO UPDATE
    SET reminded_by = EXCLUDED.reminded_by,
        reminded_at = EXCLUDED.reminded_at,
        reminded_count = EXCLUDED.reminded_count;

  INSERT INTO public.audit_trail
    (actor_id, actor_role, action, target_type, target_id, club_id, before_state, after_state)
  VALUES
    (v_actor, 'owner', 'remind_staff_two_factor', 'club', p_club_id, p_club_id,
     '{}'::jsonb,
     jsonb_build_object('reminded_count', v_reminded));

  RETURN jsonb_build_object(
    'reminded_count', v_reminded,
    'reminded_at', v_now,
    'next_allowed_at', v_now + interval '24 hours'
  );
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_remind_unenrolled_club_staff_two_factor(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_ca_remind_unenrolled_club_staff_two_factor(uuid) TO authenticated, service_role;

-- Self-unwinding probes before COMMIT.

-- @probe-for: public.fn_ca_decline_staff_second_factor_prompt
DO $probe$
BEGIN
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  PERFORM set_config('request.jwt.claims',
    jsonb_build_object('role', 'authenticated', 'sub', gen_random_uuid(), 'session_id', gen_random_uuid(), 'aal', 'aal1')::text, true);
  IF public.fn_caller_session_is_live() THEN
    RAISE EXCEPTION 'live-session probe: nonexistent session reads as live';
  END IF;
  BEGIN
    PERFORM public.fn_ca_decline_staff_second_factor_prompt();
    RAISE EXCEPTION 'live-session probe: fn_ca_decline_staff_second_factor_prompt answered a dead session' USING ERRCODE = 'P0D01';
  EXCEPTION WHEN SQLSTATE '28000' THEN
    NULL;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_ca_remind_unenrolled_club_staff_two_factor
DO $probe$
BEGIN
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  PERFORM set_config('request.jwt.claims',
    jsonb_build_object('role', 'authenticated', 'sub', gen_random_uuid(), 'session_id', gen_random_uuid(), 'aal', 'aal2')::text, true);
  IF public.fn_caller_session_is_live() THEN
    RAISE EXCEPTION 'live-session probe: nonexistent session reads as live';
  END IF;
  BEGIN
    PERFORM public.fn_ca_remind_unenrolled_club_staff_two_factor(NULL::uuid);
    RAISE EXCEPTION 'live-session probe: fn_ca_remind_unenrolled_club_staff_two_factor answered a dead session' USING ERRCODE = 'P0D01';
  EXCEPTION WHEN SQLSTATE '28000' THEN
    NULL;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_ca_my_second_factor_status
DO $probe$
DECLARE
  v_status jsonb;
BEGIN
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  PERFORM set_config('request.jwt.claims',
    jsonb_build_object('role', 'authenticated', 'sub', gen_random_uuid(), 'aal', 'aal1')::text, true);
  v_status := public.fn_ca_my_second_factor_status();
  IF NOT (v_status ? 'prompt_declined' AND v_status ? 'prompt_enrollment') THEN
    RAISE EXCEPTION 'status probe: fn_ca_my_second_factor_status missing prompt_declined or prompt_enrollment';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;

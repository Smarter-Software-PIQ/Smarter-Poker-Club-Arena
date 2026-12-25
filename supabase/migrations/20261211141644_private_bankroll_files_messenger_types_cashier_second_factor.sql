-- 20261211141644_private_bankroll_files_messenger_types_cashier_second_factor.sql
--
-- Version reserved by scripts/new-migration.mjs.
--
-- SECURITY BACKLOG (2026-12-11, security swarm lane X3). The storage and
-- staff-second-factor lanes of 2026-12-10 left a backlog
-- (World Hub .agent/audits/2026-12-10-storage-buckets-and-service-role-overuse.md,
-- Club Arena #13145, World Hub #3899). This file carries the database half of
-- four of its items. Read from production on 2026-12-11.
--
-- 1. BANKROLL FILES ARE PRIVATE (backlog item 2).
--    Bankroll receipts, W-2G photos, dealer documents and session photos were
--    uploaded to user-media/<uid>/bankroll/, a PUBLIC bucket: anyone holding a
--    link could read a tax form for ever. New bucket `bankroll-private`
--    (private, 25 MB, the photo and PDF types the vault accepts) with four
--    owner-only rules: an account reads, writes, overwrites and deletes only
--    objects whose first folder is its own id. World Hub (same change set)
--    uploads there and signs every read with the owner's own session. The six
--    objects already in user-media/<uid>/bankroll/ are NOT moved or deleted
--    (owner rule: never delete existing files); they stay readable by exact
--    URL until the owner decides to migrate them.
--    authenticated_update_own_objects already ends in ELSE false, so no
--    object can be renamed into the new bucket from another one.
--
-- 2. MESSENGER ATTACHMENTS TAKE THE PHONE TYPES (backlog item 1).
--    The main Messenger moves its photo/video uploads from the PUBLIC
--    social-media bucket to the private messenger_media bucket (World Hub,
--    same change set). The Messenger composer accepts what an iPhone and an
--    Android camera produce (QuickTime/M4V/3GP/HEVC/MKV video, HEIC/HEIF
--    photos), which messenger_media did not, so those types are appended.
--    The bucket stays private; its participant policies are unchanged.
--
-- 3. CAGE STAFF HAVE THEIR OWN SECOND-FACTOR ROW (task item 6).
--    Club Commander's cage money routes (buy-in, cash-out, markers, fills,
--    chip movement) now ask guardStaffSecondFactor. Owners and managers are
--    governed by the existing commander_owner / commander_manager rows; the
--    cashier and dual-rate roles had no row, so they could never be asked.
--    New scope `commander_cashier`, installed OFF (no Commander enrolment
--    screen exists yet; ON would lock every cashier out of the cage).
--
-- 4. PLATFORM-AUTHORITY WRITES CARRY THEIR ACTOR (task item 7).
--    World Hub writes two of the privileged changes #3899 put behind the
--    second factor with the service role, so auth.uid() is NULL inside the
--    database and nothing records who acted:
--      - /api/club-arena/bbj set_enabled wrote clubs.bbj_enabled directly;
--        fn_audit_club_settings_change returns early on a NULL auth.uid(), so
--        the toggle left no audit row at all.
--      - /api/club-arena/union-invoice issue/send called
--        fn_union_issue_weekly_invoices with no actor.
--    Two service-role-only functions take the verified actor id from the
--    route and write the change and its audit_trail row in ONE transaction:
--      fn_ca_set_club_bbj_enabled_as(p_actor, p_club_id, p_enabled)
--      fn_union_issue_weekly_invoices_as(p_actor, p_union_id, p_start, p_end, p_notify)
--    The route still authorises the caller first; these functions refuse a
--    NULL actor, an actor with no profile and (for the club) a missing club.
--    The scheduled Monday run keeps calling the original function: it has no
--    person behind it.
--
-- No hot-table lock: functions, one storage bucket row, storage policies (as
-- 20261211030014 did) and a CHECK on the 8-row policy table.
-- periodic-work: none added.
--
-- Native proof: tests/sql/security-backlog-2026-12-11/run.sh (as the browser
-- roles, before and after, installed twice). Law:
-- tests/security-backlog-2026-12-11.law.test.ts.
--
-- @live-proof: (SELECT NOT public FROM storage.buckets WHERE id = 'bankroll-private') AND EXISTS (SELECT 1 FROM public.staff_second_factor_policy WHERE scope = 'commander_cashier' AND NOT enforce) AND to_regprocedure('public.fn_ca_set_club_bbj_enabled_as(uuid,uuid,boolean)') IS NOT NULL AND to_regprocedure('public.fn_union_issue_weekly_invoices_as(uuid,uuid,timestamptz,timestamptz,boolean)') IS NOT NULL

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '10s';

-- 1 + 2. Storage (skipped on a schema copy without the storage schema).
DO $storage$
BEGIN
  IF to_regclass('storage.objects') IS NULL OR to_regclass('storage.buckets') IS NULL THEN
    RETURN;
  END IF;

  INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
  VALUES ('bankroll-private', 'bankroll-private', false, 26214400,
          ARRAY['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif', 'application/pdf'])
  ON CONFLICT (id) DO UPDATE
     SET public = false,
         file_size_limit = 26214400,
         allowed_mime_types = ARRAY['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif', 'application/pdf'];

  EXECUTE 'DROP POLICY IF EXISTS bankroll_private_owner_read ON storage.objects';
  EXECUTE $p$CREATE POLICY bankroll_private_owner_read ON storage.objects
    FOR SELECT TO authenticated
    USING (bucket_id = 'bankroll-private'
      AND (storage.foldername(name))[1] = (SELECT auth.uid())::text)$p$;

  EXECUTE 'DROP POLICY IF EXISTS bankroll_private_owner_insert ON storage.objects';
  EXECUTE $p$CREATE POLICY bankroll_private_owner_insert ON storage.objects
    FOR INSERT TO authenticated
    WITH CHECK (bucket_id = 'bankroll-private'
      AND (storage.foldername(name))[1] = (SELECT auth.uid())::text)$p$;

  EXECUTE 'DROP POLICY IF EXISTS bankroll_private_owner_update ON storage.objects';
  EXECUTE $p$CREATE POLICY bankroll_private_owner_update ON storage.objects
    FOR UPDATE TO authenticated
    USING (bucket_id = 'bankroll-private'
      AND (storage.foldername(name))[1] = (SELECT auth.uid())::text)
    WITH CHECK (bucket_id = 'bankroll-private'
      AND (storage.foldername(name))[1] = (SELECT auth.uid())::text)$p$;

  EXECUTE 'DROP POLICY IF EXISTS bankroll_private_owner_delete ON storage.objects';
  EXECUTE $p$CREATE POLICY bankroll_private_owner_delete ON storage.objects
    FOR DELETE TO authenticated
    USING (bucket_id = 'bankroll-private'
      AND (storage.foldername(name))[1] = (SELECT auth.uid())::text)$p$;

  -- 2. The phone types the Messenger composer accepts, appended once.
  UPDATE storage.buckets b
     SET allowed_mime_types = b.allowed_mime_types || ARRAY(
           SELECT t FROM unnest(ARRAY['video/quicktime', 'video/x-m4v', 'video/3gpp', 'video/3gpp2',
                                      'video/x-msvideo', 'video/hevc', 'video/x-matroska',
                                      'image/heic', 'image/heif']) AS t
            WHERE NOT (t = ANY (b.allowed_mime_types)))
   WHERE b.id = 'messenger_media' AND b.allowed_mime_types IS NOT NULL;

  IF (SELECT public FROM storage.buckets WHERE id = 'messenger_media') IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'SECURITY_BACKLOG_POSTCONDITION: messenger_media must stay private';
  END IF;
END
$storage$;

-- 3. The cashier row, OFF.
DO $policy$
DECLARE
  v_con text;
BEGIN
  IF to_regclass('public.staff_second_factor_policy') IS NULL THEN
    RAISE EXCEPTION 'SECURITY_BACKLOG_PREREQUISITE: 20261211030036 (staff_second_factor_policy) is not installed'
      USING ERRCODE = '55000';
  END IF;
  SELECT c.conname INTO v_con
    FROM pg_constraint c
   WHERE c.conrelid = 'public.staff_second_factor_policy'::regclass
     AND c.contype = 'c'
     AND pg_get_constraintdef(c.oid) LIKE '%commander_manager%';
  IF v_con IS NOT NULL THEN
    EXECUTE format('ALTER TABLE public.staff_second_factor_policy DROP CONSTRAINT %I', v_con);
  END IF;
  ALTER TABLE public.staff_second_factor_policy
    ADD CONSTRAINT staff_second_factor_policy_scope_check CHECK (scope IN (
      'wh_platform_admin',
      'ca_platform_admin', 'ca_club_owner', 'ca_club_co_owner', 'ca_club_admin',
      'commander_owner', 'commander_manager', 'commander_cashier')) NOT VALID;
END
$policy$;

-- Two-phase: the CHECK above is added NOT VALID (no full-table lock at add
-- time); validating it takes only SHARE UPDATE EXCLUSIVE on this small
-- policy table.
ALTER TABLE public.staff_second_factor_policy
  VALIDATE CONSTRAINT staff_second_factor_policy_scope_check;

INSERT INTO public.staff_second_factor_policy (scope, enforce, note) VALUES
  ('commander_cashier', false, 'Club Commander cashier and dual-rate cage money actions; off until Commander has an enrolment screen')
ON CONFLICT (scope) DO NOTHING;

-- 4a. The BBJ switch, with its actor.
CREATE OR REPLACE FUNCTION public.fn_ca_set_club_bbj_enabled_as(p_actor uuid, p_club_id uuid, p_enabled boolean)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_before boolean;
  v_role   text;
BEGIN
  IF p_actor IS NULL OR p_club_id IS NULL OR p_enabled IS NULL THEN
    RAISE EXCEPTION 'ACTOR_REQUIRED: a privileged club change names the person who made it'
      USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = p_actor) THEN
    RAISE EXCEPTION 'ACTOR_UNKNOWN: % has no profile', p_actor USING ERRCODE = '22023';
  END IF;

  SELECT bbj_enabled INTO v_before FROM public.clubs WHERE id = p_club_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'club_not_found');
  END IF;

  UPDATE public.clubs SET bbj_enabled = p_enabled WHERE id = p_club_id;

  v_role := public.fn_audit_actor_role(p_club_id, p_actor);
  IF v_role = 'system' AND EXISTS (SELECT 1 FROM public.profiles
                                    WHERE id = p_actor AND role IN ('admin', 'superadmin', 'god')) THEN
    v_role := 'platform_admin';
  END IF;

  -- Same transaction as the change: no audit row, no change.
  INSERT INTO public.audit_trail
    (actor_id, actor_role, action, target_type, target_id, club_id, before_state, after_state)
  VALUES
    (p_actor, v_role, 'update_club_settings', 'club', p_club_id, p_club_id,
     jsonb_build_object('bbj_enabled', v_before), jsonb_build_object('bbj_enabled', p_enabled));

  RETURN jsonb_build_object('ok', true, 'club_id', p_club_id, 'bbj_enabled', p_enabled,
                            'before', v_before, 'actor_role', v_role);
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_set_club_bbj_enabled_as(uuid, uuid, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_set_club_bbj_enabled_as(uuid, uuid, boolean) TO service_role;
COMMENT ON FUNCTION public.fn_ca_set_club_bbj_enabled_as(uuid, uuid, boolean) IS
  'World Hub /api/club-arena/bbj set_enabled: the change and its audit_trail row with the verified actor, one transaction. 20261211141644.';

-- Runs the body before COMMIT in a subtransaction that is always undone: the
-- refusals, then (where a profile exists) the missing-club path, which writes
-- nothing. Any error other than the two expected refusals aborts the install.
-- @probe-for: public.fn_ca_set_club_bbj_enabled_as
DO $probe$
DECLARE
  v_actor uuid;
  v_out   jsonb;
BEGIN
  BEGIN
    PERFORM public.fn_ca_set_club_bbj_enabled_as(NULL, gen_random_uuid(), true);
    RAISE EXCEPTION 'SECURITY_BACKLOG_PROBE: a NULL actor was accepted';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  BEGIN
    PERFORM public.fn_ca_set_club_bbj_enabled_as(gen_random_uuid(), gen_random_uuid(), true);
    RAISE EXCEPTION 'SECURITY_BACKLOG_PROBE: an unknown actor was accepted';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  SELECT id INTO v_actor FROM public.profiles LIMIT 1;
  IF v_actor IS NOT NULL THEN
    v_out := public.fn_ca_set_club_bbj_enabled_as(v_actor, gen_random_uuid(), true);
    IF v_out ->> 'reason' IS DISTINCT FROM 'club_not_found' THEN
      RAISE EXCEPTION 'SECURITY_BACKLOG_PROBE: a missing club answered %', v_out;
    END IF;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- 4b. Weekly union invoices issued by a person, with that person recorded.
DO $invoice$
BEGIN
  IF to_regprocedure('public.fn_union_issue_weekly_invoices(uuid,timestamptz,timestamptz,boolean)') IS NULL THEN
    RAISE EXCEPTION 'SECURITY_BACKLOG_PREREQUISITE: fn_union_issue_weekly_invoices(uuid,timestamptz,timestamptz,boolean) is missing'
      USING ERRCODE = '55000';
  END IF;
END
$invoice$;

CREATE OR REPLACE FUNCTION public.fn_union_issue_weekly_invoices_as(
  p_actor uuid, p_union_id uuid, p_start timestamptz, p_end timestamptz, p_notify boolean DEFAULT true)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_result jsonb;
  v_role   text;
BEGIN
  IF p_actor IS NULL OR p_union_id IS NULL THEN
    RAISE EXCEPTION 'ACTOR_REQUIRED: issuing union invoices on behalf of a person names that person'
      USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = p_actor) THEN
    RAISE EXCEPTION 'ACTOR_UNKNOWN: % has no profile', p_actor USING ERRCODE = '22023';
  END IF;

  v_result := to_jsonb(public.fn_union_issue_weekly_invoices(p_union_id, p_start, p_end, COALESCE(p_notify, true)));

  v_role := CASE
    WHEN EXISTS (SELECT 1 FROM public.unions WHERE id = p_union_id AND owner_id = p_actor) THEN 'union_admin'
    WHEN EXISTS (SELECT 1 FROM public.union_admins WHERE union_id = p_union_id AND user_id = p_actor) THEN 'union_admin'
    WHEN EXISTS (SELECT 1 FROM public.profiles WHERE id = p_actor
                  AND (role IN ('admin', 'superadmin', 'god') OR is_admin IS TRUE)) THEN 'platform_admin'
    ELSE 'system'
  END;

  INSERT INTO public.audit_trail
    (actor_id, actor_role, action, target_type, target_id, before_state, after_state)
  VALUES
    (p_actor, v_role, 'issue_union_invoices', 'union', p_union_id, NULL,
     jsonb_build_object('period_start', p_start, 'period_end', p_end, 'notify', COALESCE(p_notify, true),
                        'success', COALESCE(v_result -> 'success', 'null'::jsonb)));

  RETURN v_result;
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_union_issue_weekly_invoices_as(uuid, uuid, timestamptz, timestamptz, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_union_issue_weekly_invoices_as(uuid, uuid, timestamptz, timestamptz, boolean) TO service_role;
COMMENT ON FUNCTION public.fn_union_issue_weekly_invoices_as(uuid, uuid, timestamptz, timestamptz, boolean) IS
  'World Hub /api/club-arena/union-invoice issue/send by a signed-in lead: the issue and its audit_trail row with the verified actor, one transaction. 20261211141644.';

-- The refusals run before COMMIT (the issue itself is never driven here: it
-- delivers messages). Any other error aborts the install.
-- @probe-for: public.fn_union_issue_weekly_invoices_as
DO $probe$
BEGIN
  BEGIN
    PERFORM public.fn_union_issue_weekly_invoices_as(NULL, gen_random_uuid(), NULL, NULL, true);
    RAISE EXCEPTION 'SECURITY_BACKLOG_PROBE: a NULL actor was accepted';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  BEGIN
    PERFORM public.fn_union_issue_weekly_invoices_as(gen_random_uuid(), gen_random_uuid(), NULL, NULL, true);
    RAISE EXCEPTION 'SECURITY_BACKLOG_PROBE: an unknown actor was accepted';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;

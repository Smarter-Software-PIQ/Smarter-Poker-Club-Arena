-- 20261211142714_notification_health_by_type_and_day.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- WHAT THIS CHANGES, AND WHY:
--
-- Dan, 2026-12-11 (notification hardening swarm, lane L5): a notification
-- health view for operators, per notification type per day: created, queued,
-- sent, skipped (digested), skipped (other), failed, displayed on a device,
-- plus join notice receipts that failed.
--
-- /admin/push-health answers "is push working" over a rolling seven days, by
-- event only. It cannot answer the question Dan asked on 2026-12-10: "did the
-- join notices that were created yesterday reach a phone". This reader answers
-- it from the records themselves, with no sampling:
--
--   created   public.notifications rows (the in-app record) by type
--   queued    public.push_outbox rows by event
--   sent / digested / skipped / failed / waiting   push_outbox.status and
--             failure_reason ('digested_into:<carrier>' is a digest)
--   tracked / displayed   smarter_private.push_device_receipts: rows a device
--             receipt was minted for, and rows a device reported displaying.
--             Only receipt events mint receipts, so "displayed" is reported
--             beside "tracked" and never as a rate over every row.
--   join receipts   smarter_private.club_invite_join_notifications by state,
--             and the most recent failed ones with their error.
--
-- READ ONLY. STABLE, no writes, no locks beyond ordinary reads, bounded to a
-- fixed seven Chicago days a caller cannot widen, statement_timeout 10s.
-- Measured on production 2026-12-11 with the same CTEs: 115 ms over 27,948
-- outbox rows and 29,976 notification rows.
--
-- AUTHORITY. The same rule as fn_push_health_snapshot: the actor named must be
-- the caller (or the service-role engine path the World Hub route uses after it
-- has verified the JWT and the admin second factor), and must hold profile role
-- admin or god. Anybody else gets 42501. Player names are not returned for the
-- type rows at all; failed join receipts return usernames only, which an admin
-- already sees in every operator view.
--
-- No hot table is locked: CREATE FUNCTION touches only the catalog.
--
-- @live-proof: (SELECT to_regprocedure('public.fn_notification_health_by_type(uuid)') IS NOT NULL AND position('smarter_private.push_device_receipts' in pg_get_functiondef('public.fn_notification_health_by_type(uuid)'::regprocedure)) > 0 AND position('admin_required' in pg_get_functiondef('public.fn_notification_health_by_type(uuid)'::regprocedure)) > 0 AND NOT has_function_privilege('anon', 'public.fn_notification_health_by_type(uuid)', 'EXECUTE'))

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';

CREATE OR REPLACE FUNCTION public.fn_notification_health_by_type(p_user_id uuid)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public
SET statement_timeout = '10s'
AS $function$
DECLARE
  stamp timestamptz := statement_timestamp();
  first_day date := (stamp AT TIME ZONE 'America/Chicago')::date - 6;
  window_start timestamptz := (first_day::timestamp AT TIME ZONE 'America/Chicago');
  result jsonb;
BEGIN
  IF p_user_id IS NULL OR (auth.uid() IS DISTINCT FROM p_user_id AND NOT public.fn_caller_is_engine())
     OR NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = p_user_id AND role IN ('admin', 'god'))
  THEN
    RAISE EXCEPTION 'admin_required' USING ERRCODE = '42501';
  END IF;

  WITH created AS (
    SELECT COALESCE(n.type, 'unknown') AS kind,
           (n.created_at AT TIME ZONE 'America/Chicago')::date AS day,
           count(*) AS created
      FROM public.notifications n
     WHERE n.created_at >= window_start AND n.created_at <= stamp
     GROUP BY 1, 2
  ), outbox AS MATERIALIZED (
    SELECT o.id, COALESCE(o.event, 'unknown') AS kind, o.status, o.failure_reason,
           (o.created_at AT TIME ZONE 'America/Chicago')::date AS day
      FROM public.push_outbox o
     WHERE o.created_at >= window_start AND o.created_at <= stamp
  ), receipts AS MATERIALIZED (
    SELECT r.push_outbox_id,
           bool_or(r.displayed_at IS NOT NULL AND r.displayed_at <= stamp) AS displayed
      FROM smarter_private.push_device_receipts r
      JOIN outbox o ON o.id = r.push_outbox_id
     GROUP BY r.push_outbox_id
  ), pushed AS (
    SELECT o.kind, o.day,
           count(*) AS queued,
           count(*) FILTER (WHERE o.status = 'sent') AS sent,
           count(*) FILTER (WHERE o.status = 'skipped' AND o.failure_reason LIKE 'digested_into:%') AS digested,
           count(*) FILTER (WHERE o.status = 'skipped' AND COALESCE(o.failure_reason, '') NOT LIKE 'digested_into:%') AS skipped,
           count(*) FILTER (WHERE o.status = 'failed') AS failed,
           count(*) FILTER (WHERE o.status IN ('pending', 'processing')) AS waiting,
           count(r.push_outbox_id) AS tracked,
           count(*) FILTER (WHERE r.displayed) AS displayed
      FROM outbox o
      LEFT JOIN receipts r ON r.push_outbox_id = o.id
     GROUP BY o.kind, o.day
  ), merged AS (
    SELECT COALESCE(c.kind, p.kind) AS type, COALESCE(c.day, p.day) AS day,
           COALESCE(c.created, 0) AS created, COALESCE(p.queued, 0) AS queued,
           COALESCE(p.sent, 0) AS sent, COALESCE(p.digested, 0) AS digested,
           COALESCE(p.skipped, 0) AS skipped, COALESCE(p.failed, 0) AS failed,
           COALESCE(p.waiting, 0) AS waiting, COALESCE(p.tracked, 0) AS tracked,
           COALESCE(p.displayed, 0) AS displayed
      FROM created c
      FULL JOIN pushed p ON p.kind = c.kind AND p.day = c.day
  ), join_states AS (
    SELECT j.state, count(*) AS count
      FROM smarter_private.club_invite_join_notifications j
     GROUP BY j.state
  ), join_failed AS (
    SELECT j.club_id, c.name AS club_name,
           pm.username AS member_username, pr.username AS recipient_username,
           j.attempts, j.last_error, j.last_sqlstate, j.created_at, j.updated_at, j.last_attempt_at
      FROM smarter_private.club_invite_join_notifications j
      LEFT JOIN public.clubs c ON c.id = j.club_id
      LEFT JOIN public.profiles pm ON pm.id = j.member_user_id
      LEFT JOIN public.profiles pr ON pr.id = j.recipient_user_id
     WHERE j.state <> 'queued'
       AND j.updated_at < stamp - interval '2 minutes'
     ORDER BY j.updated_at DESC
     LIMIT 50
  )
  SELECT jsonb_build_object(
    'schemaVersion', 1,
    'observedAt', stamp,
    'timeZone', 'America/Chicago',
    'firstDay', first_day,
    'lastDay', (stamp AT TIME ZONE 'America/Chicago')::date,
    'rows', COALESCE((SELECT jsonb_agg(jsonb_build_object(
        'type', m.type, 'day', m.day, 'created', m.created, 'queued', m.queued,
        'sent', m.sent, 'digested', m.digested, 'skipped', m.skipped, 'failed', m.failed,
        'waiting', m.waiting, 'tracked', m.tracked, 'displayed', m.displayed)
        ORDER BY m.day DESC, (m.created + m.queued) DESC, m.type) FROM merged m), '[]'::jsonb),
    'joinReceipts', jsonb_build_object(
      'states', COALESCE((SELECT jsonb_object_agg(s.state, s.count) FROM join_states s), '{}'::jsonb),
      'unqueued', COALESCE((SELECT jsonb_agg(jsonb_build_object(
          'clubId', f.club_id, 'clubName', f.club_name,
          'memberUsername', f.member_username, 'recipientUsername', f.recipient_username,
          'attempts', f.attempts, 'lastError', f.last_error, 'lastSqlstate', f.last_sqlstate,
          'createdAt', f.created_at, 'updatedAt', f.updated_at, 'lastAttemptAt', f.last_attempt_at)
          ORDER BY f.updated_at DESC) FROM join_failed f), '[]'::jsonb))
  ) INTO result;
  RETURN result;
END
$function$;

-- Run the new body once before COMMIT, in a subtransaction that is always
-- undone. With an admin on the copy it runs as that admin and checks the
-- shape; on a copy with no admin it proves a stranger is refused (42501).
-- @probe-for: public.fn_notification_health_by_type
DO $probe$
DECLARE
  v_admin uuid;
  v_out jsonb;
BEGIN
  SELECT p.id INTO v_admin FROM public.profiles p WHERE p.role IN ('admin', 'god') ORDER BY p.id LIMIT 1;
  IF v_admin IS NULL THEN
    BEGIN
      PERFORM public.fn_notification_health_by_type(gen_random_uuid());
      RAISE EXCEPTION 'notification health answered a caller who is not an admin';
    EXCEPTION WHEN insufficient_privilege THEN
      NULL;
    END;
  ELSE
    PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
    v_out := public.fn_notification_health_by_type(v_admin);
    IF v_out->>'schemaVersion' IS DISTINCT FROM '1' OR jsonb_typeof(v_out->'rows') IS DISTINCT FROM 'array'
       OR jsonb_typeof(v_out->'joinReceipts'->'unqueued') IS DISTINCT FROM 'array' THEN
      RAISE EXCEPTION 'notification health returned an unexpected shape';
    END IF;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMENT ON FUNCTION public.fn_notification_health_by_type(uuid) IS
  'Read-only notification health per type per Chicago day for seven days (created, queued, sent, digested, skipped, failed, waiting, device tracked, device displayed) plus join notice receipts not queued. Admin or god only. 20261211142714.';

REVOKE ALL ON FUNCTION public.fn_notification_health_by_type(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_notification_health_by_type(uuid) TO authenticated, service_role;

COMMIT;

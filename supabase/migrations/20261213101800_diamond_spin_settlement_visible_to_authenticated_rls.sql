-- @live-proof: position('diamond_spin_settlement' in pg_get_functiondef('public.fn_messenger_notification_visible_to(uuid,uuid)'::regprocedure)) > 0 AND position('accounting_invoice_detail' in pg_get_functiondef('public.fn_messenger_notification_visible_to(uuid,uuid)'::regprocedure)) > 0 AND EXISTS (SELECT 1 FROM pg_policy WHERE polrelid = 'public.notifications'::regclass AND polname = 'messenger_private_notification_content' AND NOT polpermissive)
-- Root-cause fix (2026-12-12):
-- `fn_diamond_spin_settle_day()` intentionally writes `diamond_spin_settlement`
-- ("Diamond Spins Daily Statement") with `data->>'_push' = 'ledger_only'` to keep
-- it out of `push_outbox` while keeping it visible in the in-app Notifications feed
-- (owner ruling 2026-09-21 R17).
--
-- However, `20261015102509_transfer_receipts_ledger_only_not_notifications.sql`
-- added `COALESCE(n.data->>'_push','') <> 'ledger_only'` to
-- `fn_messenger_notification_visible_to(uuid, uuid)`, which backs the RESTRICTIVE
-- SELECT RLS policy `messenger_private_notification_content` on `public.notifications`.
-- Once `/api/notifications/delete` and `/api/notifications/mark-read` moved from
-- service-role to `callerSupabase(req)` (role `authenticated`), `feed.js` (service
-- role) still rendered `diamond_spin_settlement` as Unread while `mark-read` and
-- `delete` (authenticated RLS) silently matched 0 rows.
--
-- Allowing `n.type = 'diamond_spin_settlement'` in `fn_messenger_notification_visible_to`
-- restores authenticated SELECT/UPDATE/DELETE parity for Diamond Spins Daily Statements
-- while preserving:
--   1. `diamond_spin_settlement` stays out of `push_outbox` (`_push = 'ledger_only'`)
--   2. `accounting_invoice_detail` ("Transfer Recorded") stays hidden from the bell & push
--   3. All other `_push = 'ledger_only'` rows remain hidden from authenticated reads.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.fn_messenger_notification_visible_to(
  p_notification_id uuid,
  p_user_id uuid
)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $function$
BEGIN
  IF p_user_id IS NULL OR (NOT public.fn_caller_is_engine() AND auth.uid() IS DISTINCT FROM p_user_id) THEN
    RETURN false;
  END IF;
  RETURN EXISTS (
    SELECT 1
    FROM public.notifications n
    LEFT JOIN public.accounting_invoice_deliveries d ON d.notification_id = n.id
    WHERE n.id = p_notification_id
      AND n.user_id = p_user_id
      AND n.type IS DISTINCT FROM 'accounting_invoice_detail'
      AND (
        COALESCE(n.data->>'_push', '') <> 'ledger_only'
        OR n.type = 'diamond_spin_settlement'
      )
      AND COALESCE(d.delivery_mode, 'immediate') <> 'weekly_detail'
      AND (
        d.invoice_id IS NULL
        OR public.fn_messenger_invoice_visible_to(d.invoice_id, p_user_id)
      )
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_messenger_notification_visible_to(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_messenger_notification_visible_to(uuid, uuid) TO authenticated, service_role;

-- @probe-for: public.fn_messenger_notification_visible_to
DO $probe$
DECLARE
  v_ok boolean;
BEGIN
  SELECT public.fn_messenger_notification_visible_to(gen_random_uuid(), gen_random_uuid()) INTO v_ok;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;

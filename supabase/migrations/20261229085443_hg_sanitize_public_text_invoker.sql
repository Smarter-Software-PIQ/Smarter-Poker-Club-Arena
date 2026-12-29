-- Telemetry Exposure 52427956267 flagged this immutable formatter. Its body
-- only filters caller-supplied text with built-in string operations. It reads
-- no tables and needs no owner rights. Preserve the exact body and ACL.
-- Rollback: ALTER FUNCTION public.hg_sanitize_public_text(text) SECURITY DEFINER;
-- @live-proof: EXISTS (SELECT 1 FROM pg_proc WHERE oid = 'public.hg_sanitize_public_text(text)'::regprocedure AND NOT prosecdef AND provolatile = 'i')
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

ALTER FUNCTION public.hg_sanitize_public_text(text) SECURITY INVOKER;

DO $proof$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_proc
    WHERE oid = 'public.hg_sanitize_public_text(text)'::regprocedure
      AND NOT prosecdef AND provolatile = 'i'
  ) OR NOT has_function_privilege('authenticated', 'public.hg_sanitize_public_text(text)', 'EXECUTE')
    OR has_function_privilege('anon', 'public.hg_sanitize_public_text(text)', 'EXECUTE')
    OR public.hg_sanitize_public_text('Meet at 123 Main St') IS DISTINCT FROM 'Meet at [private address redacted]'
  THEN
    RAISE EXCEPTION 'Home Game text formatter privilege or redaction contract failed';
  END IF;
END
$proof$;
COMMIT;

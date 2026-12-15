-- 20261215024000_owner_alert_summary_never_truncates_mid_word.sql
--
-- OWNER ALERT SUMMARIES NEVER TRUNCATE MID-WORD (2026-12-14).
--
-- WHAT BROKE:
--   public.fn_ca_a_real_alert_reaches_the_owner() sliced every alert summary
--   with `left(btrim(...), 300)` before appending
--   `format(' %s more of this kind since the last alert.', ...)`.
--   MergedMigrationNotInstalled summaries are ~430 characters (naming the file,
--   merge time, SHA, and the three-hourly deferral warning), so every migration
--   page was chopped mid-word ("...Do NOT Hand-Dispatch Apply Merged Mi 4 More
--   Of This Kind Since The Last Alert."), cutting off the critical explanation
--   ("an install now strands the active cutover certificate").
--
-- ROOT FIX:
--   Raise the summary cap from 300 to 500 chars (540 with entity tag) and, if
--   a summary still exceeds 500 chars, truncate cleanly at the last whitespace
--   boundary with '...' instead of slicing mid-word.
--
-- @replaces-md5: public.fn_ca_a_real_alert_reaches_the_owner()=c25df0b5d70cb5e932c8912fd5781748
-- @probe-exempt: public.fn_ca_a_real_alert_reaches_the_owner is a trigger function (RETURNS trigger) and cannot be invoked directly outside a trigger; verified by exact anchor replacement, readback and tests/a-real-alert-reaches-the-owner.law.test.ts
-- @rehearsal-schema-only-exempt: amends the live trigger function public.fn_ca_a_real_alert_reaches_the_owner() by exact pre-image MD5 and anchor substitution
-- @live-proof: (SELECT md5(pg_get_functiondef('public.fn_ca_a_real_alert_reaches_the_owner()'::regprocedure)) = '88c7c880b6f4650af24056891f2ec732' AND strpos(pg_get_functiondef('public.fn_ca_a_real_alert_reaches_the_owner()'::regprocedure), 'OWNER ALERT SUMMARY NEVER TRUNCATES MID-WORD (20261215024000)') > 0 AND strpos(pg_get_functiondef('public.fn_ca_a_real_alert_reaches_the_owner()'::regprocedure), 'length(v_summary) > 500') > 0 AND NOT has_function_privilege('anon', 'public.fn_ca_a_real_alert_reaches_the_owner()', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_ca_a_real_alert_reaches_the_owner()', 'EXECUTE'))

BEGIN;

SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '5s';

DO $amend$
DECLARE
  v_sig constant regprocedure := 'public.fn_ca_a_real_alert_reaches_the_owner()'::regprocedure;
  v_def text := pg_get_functiondef(v_sig);
  v_new text;
  v_old_summary constant text := $old_s$  v_summary := left(btrim(COALESCE(
      NULLIF(CASE WHEN v_kind = 'hand_delay' THEN format(
        '%s %s hands have been delayed for %s minutes (p95 +%s ms over the %s ms budget).%s',
        NEW.payload->'original_event'->'context'->>'kind', NEW.payload->'original_event'->'context'->>'shape',
        NEW.payload->'original_event'->'context'->>'sustained_minutes',
        NEW.payload->'original_event'->'context'->>'unintended_p95_ms',
        NEW.payload->'original_event'->'context'->>'budget_ms',
        COALESCE(' ' || NULLIF(NEW.payload->'original_event'->'context'->>'attribution', ''), '')) END, ''),
      NULLIF(CASE WHEN v_kind IN ('releases', 'daily_window', 'migrations', 'cutover_readiness') THEN NEW.payload->>'summary' END, ''),
      NULLIF(NEW.payload->'alert'->'annotations'->>'summary', ''),
      NULLIF(NEW.payload->'original_event'->>'summary', ''),
      NULLIF(btrim(NEW.payload->'original_notification'->>'message'), ''),
      NULLIF(NEW.payload->'original_notification'->>'title', ''),
      NEW.alertname)), 300);$old_s$;
  v_new_summary constant text := $new_s$  -- OWNER ALERT SUMMARY NEVER TRUNCATES MID-WORD (20261215024000).
  v_summary := btrim(COALESCE(
      NULLIF(CASE WHEN v_kind = 'hand_delay' THEN format(
        '%s %s hands have been delayed for %s minutes (p95 +%s ms over the %s ms budget).%s',
        NEW.payload->'original_event'->'context'->>'kind', NEW.payload->'original_event'->'context'->>'shape',
        NEW.payload->'original_event'->'context'->>'sustained_minutes',
        NEW.payload->'original_event'->'context'->>'unintended_p95_ms',
        NEW.payload->'original_event'->'context'->>'budget_ms',
        COALESCE(' ' || NULLIF(NEW.payload->'original_event'->'context'->>'attribution', ''), '')) END, ''),
      NULLIF(CASE WHEN v_kind IN ('releases', 'daily_window', 'migrations', 'cutover_readiness') THEN NEW.payload->>'summary' END, ''),
      NULLIF(NEW.payload->'alert'->'annotations'->>'summary', ''),
      NULLIF(NEW.payload->'original_event'->>'summary', ''),
      NULLIF(btrim(NEW.payload->'original_notification'->>'message'), ''),
      NULLIF(NEW.payload->'original_notification'->>'title', ''),
      NEW.alertname));
  IF length(v_summary) > 500 THEN
    v_summary := regexp_replace(left(v_summary, 497), '\s+\S*$', '') || '...';
  END IF;$new_s$;
  v_old_tag constant text := $old_t$  IF v_entity_tag <> '' THEN
    v_summary := left(v_summary || ' ' || v_entity_tag, 320);
  END IF;$old_t$;
  v_new_tag constant text := $new_t$  IF v_entity_tag <> '' THEN
    v_summary := left(v_summary || ' ' || v_entity_tag, 540);
  END IF;$new_t$;
BEGIN
  IF strpos(v_def, 'OWNER ALERT SUMMARY NEVER TRUNCATES MID-WORD (20261215024000)') > 0 THEN
    RAISE NOTICE 'fn_ca_a_real_alert_reaches_the_owner already updated for word-boundary summary cap';
    RETURN;
  END IF;
  IF md5(v_def) IS DISTINCT FROM 'c25df0b5d70cb5e932c8912fd5781748' THEN
    RAISE EXCEPTION 'OWNER_ALERT_SUMMARY_PREIMAGE_DRIFT: got %', md5(v_def)
      USING ERRCODE = '55000';
  END IF;
  IF (length(v_def) - length(replace(v_def, v_old_summary, ''))) / length(v_old_summary) <> 1 THEN
    RAISE EXCEPTION 'OWNER_ALERT_SUMMARY_ANCHOR_NOT_ONCE'
      USING ERRCODE = '55000';
  END IF;
  IF (length(v_def) - length(replace(v_def, v_old_tag, ''))) / length(v_old_tag) <> 1 THEN
    RAISE EXCEPTION 'OWNER_ALERT_ENTITY_TAG_ANCHOR_NOT_ONCE'
      USING ERRCODE = '55000';
  END IF;
  v_new := replace(replace(v_def, v_old_summary, v_new_summary), v_old_tag, v_new_tag);
  EXECUTE v_new;
  IF md5(pg_get_functiondef(v_sig)) IS DISTINCT FROM '88c7c880b6f4650af24056891f2ec732'
     OR strpos(pg_get_functiondef(v_sig), 'OWNER ALERT SUMMARY NEVER TRUNCATES MID-WORD (20261215024000)') = 0
     OR strpos(pg_get_functiondef(v_sig), 'length(v_summary) > 500') = 0 THEN
    RAISE EXCEPTION 'OWNER_ALERT_SUMMARY_AMENDMENT_NOT_READ_BACK: got %', md5(pg_get_functiondef(v_sig))
      USING ERRCODE = '55000';
  END IF;
END
$amend$;

REVOKE ALL ON FUNCTION public.fn_ca_a_real_alert_reaches_the_owner() FROM PUBLIC, anon, authenticated;

COMMIT;

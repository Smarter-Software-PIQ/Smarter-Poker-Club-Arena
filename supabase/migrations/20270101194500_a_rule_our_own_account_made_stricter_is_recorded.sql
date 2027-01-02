-- 20270101194500_a_rule_our_own_account_made_stricter_is_recorded.sql
--
-- A RULE OUR OWN ACCOUNT MADE STRICTER IS RECORDED, NOT SENT TO THE OWNER (2027-01-01).
--
-- WHAT WAS WRONG. On December 27 at 6:41 AM the provider account watch raised a critical
-- ProviderAccountChange: the World Hub ruleset "main: no rewinds" had changed. What had
-- changed was one more required check ("U4.4: Policy functions are executable"), set at
-- 12:44 AM by GitHub account 254329056 (Smarter-Poker), the account every agent signs in
-- as. December 19 was the same on Club Arena. The watch never read who made a change, so
-- it could not say so.
--
-- WHAT IS TRUE NOW. World Hub's job also hands over who made each version of a ruleset
-- (made_by, from GitHub's ruleset history). A ruleset change is recorded as a warning for
-- the agents, and not as a critical alert, only when ALL of these hold:
--   every version since the last reading was made by that account, and the list reaches
--     back past the last reading, so none is missing;
--   nothing was loosened: still active, same branches, same bypass list, and every rule and
--     every required check that was there is still there.
-- Anything else stays critical: an unknown account, a list that could not be read, a check
-- removed, a bypass added, a new or removed ruleset, and every other kind of change. The
-- account is also the owner's own, which is why a change that loosens a rule is always
-- told, whoever made it.
--
-- Until World Hub sends made_by, every change is critical, as today.
--
-- @replaces-md5: public.fn_provider_account_observe(text,jsonb,jsonb,jsonb)=d8d38c9303cc37a3717bcd50e707802a
-- @live-proof: md5(pg_get_functiondef('public.fn_provider_account_observe(text,jsonb,jsonb,jsonb)'::regprocedure)) = '1013e5f05c1f9047e4f84af7bb658aa3'
-- @probe-exempt: public.fn_provider_account_observe always inserts a run. Exact body pinned and exercised by tests/sql/provider-account-watch-2026-12-11/run.sh on isolated PG17.
-- @probe-for: smarter_private.provider_ruleset_change_is_ours

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

CREATE OR REPLACE FUNCTION smarter_private.provider_ruleset_change_is_ours(p_old jsonb, p_new jsonb, p_made_by jsonb, p_since timestamp with time zone)
 RETURNS boolean
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'pg_catalog'
AS $function$
  WITH version AS (
    SELECT (v ->> 'at')::timestamptz AS at, v ->> 'actor' AS actor
      FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p_made_by) = 'array' THEN p_made_by ELSE '[]'::jsonb END) v
     WHERE pg_input_is_valid(v ->> 'at', 'timestamp with time zone')
  ), rule AS (
    SELECT o AS was,
           (SELECT n FROM jsonb_array_elements(p_new -> 'rules') n WHERE n ->> 'type' = o ->> 'type' LIMIT 1) AS now
      FROM jsonb_array_elements(p_old -> 'rules') o
  )
  SELECT coalesce(
        (SELECT bool_and(coalesce(actor = 'User:254329056', false)) FROM version WHERE at > p_since)
    AND EXISTS (SELECT 1 FROM version WHERE at <= p_since)
    AND p_new ->> 'enforcement' = 'active'
    AND (p_new - 'rules' - 'enforcement' - 'name') = (p_old - 'rules' - 'enforcement' - 'name')
    AND jsonb_typeof(p_new -> 'bypass_actors') = 'array'
    AND NOT EXISTS (SELECT 1 FROM rule WHERE NOT coalesce(CASE
          WHEN was ->> 'type' = 'required_status_checks' THEN
                (now #- '{parameters,required_status_checks}') = (was #- '{parameters,required_status_checks}')
            AND (now #> '{parameters,required_status_checks}') @> (was #> '{parameters,required_status_checks}')
          ELSE now = was END, false)), false);
$function$;
REVOKE ALL ON FUNCTION smarter_private.provider_ruleset_change_is_ours(jsonb, jsonb, jsonb, timestamp with time zone) FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON FUNCTION smarter_private.provider_ruleset_change_is_ours(jsonb, jsonb, jsonb, timestamp with time zone) IS
  'True only for a GitHub ruleset change that our own agents'' account made and that loosened nothing (20270101194500). False whenever it cannot tell.';

DO $record_our_own$
DECLARE
  v_fn regprocedure := 'public.fn_provider_account_observe(text,jsonb,jsonb,jsonb)'::regprocedure;
  v_def text := pg_get_functiondef(v_fn);
  e record;
BEGIN
  IF md5(v_def) IS DISTINCT FROM 'd8d38c9303cc37a3717bcd50e707802a' THEN
    RAISE EXCEPTION 'pre-image drift on %: %', v_fn, md5(v_def) USING ERRCODE = '55000';
  END IF;
  FOR e IN SELECT * FROM (VALUES
    ($a$               left(i->>'summary', 300) AS summary
$a$, $b$               left(i->>'summary', 300) AS summary,
               i->'made_by' AS made_by
$b$),
    ($a$b.detail AS old_detail,
$a$, $b$b.detail AS old_detail, b.last_seen AS read_before,
$b$),
    ($a$            'ProviderAccountChange', 'firing', r.severity,
$a$, $b$            'ProviderAccountChange', 'firing',
            CASE WHEN v_provider = 'github' AND v_kind = 'ruleset' AND r.change = 'changed'
                  AND smarter_private.provider_ruleset_change_is_ours(r.old_detail, r.detail, r.made_by, r.read_before)
                 THEN 'warning' ELSE r.severity END,
$b$),
    ($a$'previous', r.old_detail, 'run_id', v_run$a$, $b$'previous', r.old_detail, 'made_by', r.made_by, 'run_id', v_run$b$)
  ) AS x(was, becomes) LOOP
    IF length(v_def) - length(replace(v_def, e.was, '')) <> length(e.was) THEN
      RAISE EXCEPTION 'this text must occur exactly once: %', e.was USING ERRCODE = '55000';
    END IF;
    v_def := replace(v_def, e.was, e.becomes);
  END LOOP;
  EXECUTE v_def;
  IF md5(pg_get_functiondef(v_fn)) IS DISTINCT FROM '1013e5f05c1f9047e4f84af7bb658aa3' THEN
    RAISE EXCEPTION 'unexpected post-image: %', md5(pg_get_functiondef(v_fn)) USING ERRCODE = '55000';
  END IF;
END
$record_our_own$;
REVOKE ALL ON FUNCTION public.fn_provider_account_observe(text, jsonb, jsonb, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_provider_account_observe(text, jsonb, jsonb, jsonb) TO service_role;

DO $probe$
DECLARE
  v_was constant jsonb := '{"enforcement":"active","bypass_actors":[],"rules":[{"type":"deletion"}]}';
  v_by constant jsonb := '[{"at":"2026-12-27T06:44:28Z","actor":"User:254329056"},{"at":"2026-11-28T20:49:46Z","actor":"User:254329056"}]';
  v_ours boolean;
  v_unread boolean;
BEGIN
  v_ours := smarter_private.provider_ruleset_change_is_ours(v_was, jsonb_set(v_was, '{rules,1}', '{"type":"non_fast_forward"}'), v_by, '2026-12-26 23:27:07+00');
  v_unread := smarter_private.provider_ruleset_change_is_ours(v_was, v_was, NULL, '2026-12-26 23:27:07+00');
  IF NOT v_ours OR v_unread THEN
    RAISE EXCEPTION 'a stricter rule of our own must be recorded and one it cannot read must be told';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;

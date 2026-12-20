-- @live-proof: to_regprocedure('smarter_private.hg_report_to_inbox()') IS NOT NULL
--
-- TIER:    3
-- AFFECTS: new trigger function smarter_private.hg_report_to_inbox.
-- NEEDS:   20261218041000_home_game_round3_schema (hg_safety_alerts,
--          hg_age_flags); public.live_help_tickets with its
--          zz_bug_report_reaches_owner trigger.
--
-- WHAT WAS WRONG: a Home Game safety report, age flag, listing or host report
-- and help request reached only the staff page (and, for two of them, the
-- automated alert queue). Every other report on the site arrives in the
-- owner's Messenger "Report A Bug" chat with a phone push. Nobody was told.
--
-- WHAT THIS DOES: one function writes the same [BUG] ticket the other reports
-- write, in the report's own transaction. That table's existing trigger
-- delivers it (fn_route_bug_report_to_owner) and keeps its own receipt and
-- fault handling. No second delivery path. The message names the game and the
-- player and never carries an address. 20261218182100 attaches it.
-- periodic-work: none.
-- @probe-exempt: smarter_private.hg_report_to_inbox is a trigger function and cannot be called directly; World Hub home-game-report-inbox-postgres.test.mjs fires it through all four tables.
--
-- UNDO: DROP FUNCTION smarter_private.hg_report_to_inbox() after the triggers.

BEGIN;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='10s';

DO $pre$
BEGIN
  IF to_regclass('public.hg_safety_alerts') IS NULL OR to_regclass('public.hg_age_flags') IS NULL
     OR to_regclass('public.hg_reports') IS NULL OR to_regclass('public.hg_help') IS NULL THEN
    RAISE EXCEPTION 'pre-flight failed: a Home Games report table is missing';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.live_help_tickets'::regclass
                  AND tgname = 'zz_bug_report_reaches_owner' AND tgenabled IN ('O','A')) THEN
    RAISE EXCEPTION 'pre-flight failed: the bug report route is not attached';
  END IF;
END $pre$;

CREATE OR REPLACE FUNCTION smarter_private.hg_report_to_inbox()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  -- One body serves four tables, so the row is read by key.
  r jsonb := to_jsonb(NEW);
  grp uuid := (r ->> 'group_id')::uuid;
  sender uuid := coalesce(r ->> 'user_id', r ->> 'reporter')::uuid;
  game_title text;
  group_name text;
  about text;
  what text;
  level text := 'medium';
  note_ text := nullif(btrim(regexp_replace(coalesce(r ->> 'note', ''), '\s+', ' ', 'g')), '');
BEGIN
  IF TG_TABLE_NAME = 'hg_safety_alerts' THEN
    SELECT e.group_id, coalesce(nullif(btrim(regexp_replace(e.title, '\s+', ' ', 'g')), ''), 'Home Game') INTO grp, game_title
      FROM public.commander_home_games e WHERE e.id = (r ->> 'game_id')::uuid;
    level := CASE WHEN r ->> 'kind' = 'other' THEN 'high' ELSE 'critical' END;
    what := CASE r ->> 'kind' WHEN 'emergency' THEN 'Emergency At The Game'
                              WHEN 'unsafe' THEN 'A Player Feels Unsafe' ELSE 'Problem At The Game' END;
  ELSIF TG_TABLE_NAME = 'hg_age_flags' THEN
    sender := (r ->> 'flagged_by')::uuid;
    about := public.fn_hg_caller_display_name((r ->> 'user_id')::uuid);
    level := 'high';
    what := 'Possible Underage Player';
  ELSIF TG_TABLE_NAME = 'hg_reports' THEN
    level := CASE WHEN r ->> 'topic' IN ('safety', 'underage', 'harassment') THEN 'high' ELSE 'medium' END;
    what := initcap(r ->> 'target') || ' Report: ' || initcap(r ->> 'topic');
  ELSE
    SELECT m.group_id, m.user_id INTO grp, sender
      FROM public.commander_home_members m WHERE m.id = (r ->> 'member_id')::uuid;
    what := 'Help Request: ' || (r ->> 'topic');
  END IF;
  SELECT btrim(regexp_replace(g.name, '\s+', ' ', 'g')) INTO group_name FROM public.commander_home_groups g WHERE g.id = grp;

  INSERT INTO public.live_help_tickets (user_id, subject, description, priority, status)
  VALUES (sender,
    left('[BUG] Home Game ' || what || coalesce(' - ' || group_name, ''), 200),
    concat_ws(E'\n',
      'Group: ' || coalesce(group_name, 'Removed'),
      'Game: ' || game_title,
      'Player: ' || about,
      'What Is Wrong: ' || what,
      '',
      coalesce('They Say: ' || note_, 'No Note Was Added.'),
      '',
      CASE TG_TABLE_NAME
        WHEN 'hg_age_flags' THEN 'This Player Cannot Join New Home Games Until You Answer In Safety And Age Review.'
        ELSE 'Answer It On The Home Game Operations Page.' END)
    || E'\n\n---\nPage: https://smarter.poker/hub/admin/home-game-operations'
    || E'\nUser Agent: Home Games' || E'\nReported: ' || now()::text,
    level, 'open');
  RETURN NULL;
END $function$;

REVOKE ALL ON FUNCTION smarter_private.hg_report_to_inbox() FROM PUBLIC, anon, authenticated;

COMMIT;

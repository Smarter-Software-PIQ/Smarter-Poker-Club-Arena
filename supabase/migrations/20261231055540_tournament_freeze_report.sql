-- 20261231055540_tournament_freeze_report.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- WHO WAITED, AND HOW LONG, WHEN A TOURNAMENT FROZE (owner order, Dan,
-- 2026-12-30, after the Nightly 35K restart loop 20:45 to 21:25 Chicago).
--
-- WHAT WAS MISSING. After a freeze nobody could say which real players sat
-- through it or for how long without writing the query by hand.
--
-- WHAT THIS ADDS. One read-only function,
--   public.fn_ca_tournament_freeze_report(p_tournament_id, p_from, p_to)
-- For every human player of the event (profiles.is_horse is false) seated in
-- the window it returns one row: display name, the tables they sat at, hands
-- dealt, the longest stretch with no cards (from the end of one hand they
-- were dealt to the start of the next, cut to the window), total minutes in
-- stretches longer than two minutes, the same total counting only what is
-- left of each stretch once the hourly synchronized break (:55 to :02) is
-- taken out of it, and whether and when they were
-- knocked out in the window with the time that knockout was recorded. A
-- last row summarises. It reads hand_history, tournament_players, profiles,
-- tables and tournaments and writes nothing.
--
-- IT DOES NOT DECIDE OR PAY ANY COMPENSATION. It moves no chips and offers no
-- amount; what to do with the answer is the owner's decision.
--
-- WHO MAY CALL IT. The service role, a direct database session, or a platform
-- admin with a live session. Anyone else is refused (42501). EXECUTE is
-- revoked from PUBLIC and anon.
--
-- No table is created or altered and no lock is taken on a hot table.
--
-- @live-proof: to_regprocedure('public.fn_ca_tournament_freeze_report(uuid,timestamptz,timestamptz)') IS NOT NULL
-- @live-proof: NOT has_function_privilege('anon', 'public.fn_ca_tournament_freeze_report(uuid,timestamptz,timestamptz)', 'EXECUTE')
-- @live-proof: (SELECT p.provolatile = 's' AND p.prosecdef FROM pg_proc p WHERE p.oid = 'public.fn_ca_tournament_freeze_report(uuid,timestamptz,timestamptz)'::regprocedure)

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

CREATE OR REPLACE FUNCTION public.fn_ca_tournament_freeze_report(
  p_tournament_id uuid,
  p_from timestamptz,
  p_to timestamptz
)
 RETURNS TABLE(
   row_kind text,
   user_id uuid,
   display_name text,
   tables_played text,
   hands_dealt integer,
   longest_gap_minutes numeric,
   longest_gap_from timestamptz,
   longest_gap_to timestamptz,
   minutes_in_gaps_over_2 numeric,
   minutes_in_gaps_over_2_outside_breaks numeric,
   knocked_out_in_window boolean,
   knocked_out_at timestamptz,
   knockout_recorded_at timestamptz,
   finish_position integer,
   note text
 )
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
#variable_conflict use_column
BEGIN
  -- TOURNAMENT_FREEZE_REPORT_20261230. Read-only. Service role, a direct
  -- database session, or a platform admin with a live session.
  IF COALESCE(auth.role(), '') = 'service_role' OR session_user IN ('postgres', 'supabase_admin') THEN
    NULL;
  ELSIF public.fn_is_platform_admin() IS TRUE THEN
    IF public.fn_caller_session_is_live() IS NOT TRUE THEN
      RAISE EXCEPTION 'The tournament freeze report is for platform staff' USING ERRCODE = '42501';
    END IF;
  ELSE
    RAISE EXCEPTION 'The tournament freeze report is for platform staff' USING ERRCODE = '42501';
  END IF;
  IF p_tournament_id IS NULL OR p_from IS NULL OR p_to IS NULL OR p_to <= p_from THEN
    RAISE EXCEPTION 'A tournament and a window that ends after it starts are required' USING ERRCODE = '22023';
  END IF;
  IF p_to - p_from > interval '24 hours' THEN
    RAISE EXCEPTION 'The window may be at most 24 hours' USING ERRCODE = '22023';
  END IF;

  RETURN QUERY
  WITH bounds AS (
    SELECT p_tournament_id AS tid, p_from AS w_from, p_to AS w_to
  ), event AS (
    SELECT t.id, t.name, COALESCE(t.synchronized_breaks, false) AS sync_breaks
      FROM public.tournaments t, bounds b WHERE t.id = b.tid
  ), hands AS (
    -- Every hand of the event that touches the window, with one hour either
    -- side so each player's last hand before it and first hand after it are
    -- known. Read through idx_hand_history_tournament_created.
    SELECT h.id, h.table_id, h.started_at, COALESCE(h.ended_at, h.created_at) AS ended_at, h.players
      FROM public.hand_history h, bounds b
     WHERE h.tournament_id = b.tid
       AND h.created_at >= b.w_from - interval '1 hour'
       AND h.created_at <= b.w_to + interval '1 hour'
       AND h.started_at IS NOT NULL
  ), dealt AS (
    SELECT (p.elem ->> 'userId')::uuid AS user_id, h.table_id, h.started_at, h.ended_at
      FROM hands h
     CROSS JOIN LATERAL jsonb_array_elements(
       CASE WHEN jsonb_typeof(h.players) = 'array' THEN h.players ELSE '[]'::jsonb END) AS p(elem)
     WHERE (p.elem ->> 'userId') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  ), people AS (
    -- Human players of this event (profiles.is_horse is false) who were dealt
    -- a hand in the window, or sat through all of it without one.
    SELECT tp.user_id,
           COALESCE(NULLIF(btrim(pr.display_name), ''), NULLIF(btrim(pr.username), ''), NULLIF(btrim(tp.username), ''), 'Player') AS display_name,
           tp.status, tp.eliminated_at, tp."position"
      FROM public.tournament_players tp
      JOIN public.profiles pr ON pr.id = tp.user_id AND pr.is_horse IS FALSE
      JOIN bounds b ON tp.tournament_id = b.tid
  ), series AS (
    SELECT d.user_id, d.table_id, d.started_at, d.ended_at,
           lag(d.ended_at) OVER w AS previous_ended_at,
           row_number() OVER (PARTITION BY d.user_id ORDER BY d.started_at DESC, d.ended_at DESC) AS from_last
      FROM dealt d
      JOIN people pe ON pe.user_id = d.user_id
    WINDOW w AS (PARTITION BY d.user_id ORDER BY d.started_at, d.ended_at)
  ), last_hand AS (
    SELECT s.user_id, s.ended_at AS last_ended_at FROM series s WHERE s.from_last = 1
  ), fate AS (
    -- Knocked out in the window: the player's last hand of the event ended
    -- inside it and the roster says eliminated. The roster's own time is when
    -- the knockout was recorded, which in a freeze is later.
    SELECT pe.user_id, pe.display_name, pe.status, pe.eliminated_at, pe."position", lh.last_ended_at,
           (pe.status = 'eliminated' AND lh.last_ended_at >= b.w_from AND lh.last_ended_at <= b.w_to) AS knocked_out,
           (pe.status = 'eliminated' AND lh.last_ended_at < b.w_from) AS out_before
      FROM people pe
      JOIN bounds b ON true
      LEFT JOIN last_hand lh ON lh.user_id = pe.user_id
  ), gaps AS (
    -- Time with no cards: from the end of one hand the player was dealt to the
    -- start of the next, cut to the window.
    SELECT s.user_id, GREATEST(s.previous_ended_at, b.w_from) AS gap_from, LEAST(s.started_at, b.w_to) AS gap_to
      FROM series s JOIN bounds b ON true
     WHERE s.previous_ended_at IS NOT NULL
    UNION ALL
    -- Still in the event with no further hand in view: waiting to the end of the window.
    SELECT f.user_id, GREATEST(f.last_ended_at, b.w_from), b.w_to
      FROM fate f JOIN bounds b ON true
     WHERE f.last_ended_at IS NOT NULL AND f.last_ended_at < b.w_to
       AND (f.status IS DISTINCT FROM 'eliminated' OR f.eliminated_at > b.w_to + interval '1 hour')
       AND NOT EXISTS (SELECT 1 FROM series s2 WHERE s2.user_id = f.user_id AND s2.started_at >= b.w_to)
  ), measured AS (
    SELECT g.user_id, g.gap_from, g.gap_to,
           extract(epoch FROM (g.gap_to - g.gap_from)) / 60.0 AS minutes,
           -- The part of this gap inside a synchronized break (:55 to :02 of every hour).
           CASE WHEN (SELECT e.sync_breaks FROM event e) THEN COALESCE((
             SELECT sum(extract(epoch FROM (LEAST(g.gap_to, k.hr + interval '62 minutes') - GREATEST(g.gap_from, k.hr + interval '55 minutes'))) / 60.0)
               FROM generate_series(date_trunc('hour', g.gap_from) - interval '1 hour', date_trunc('hour', g.gap_to), interval '1 hour') AS k(hr)
              WHERE LEAST(g.gap_to, k.hr + interval '62 minutes') > GREATEST(g.gap_from, k.hr + interval '55 minutes')), 0) ELSE 0 END AS break_minutes
      FROM gaps g
     WHERE g.gap_to > g.gap_from
  ), per_player AS (
    SELECT f.user_id, f.display_name, f.knocked_out, f.last_ended_at, f.eliminated_at, f."position",
           (SELECT string_agg(x.name, ', ' ORDER BY x.first_at)
              FROM (SELECT COALESCE(tb.name, s.table_id::text) AS name, min(s.started_at) AS first_at
                      FROM series s JOIN bounds b ON true LEFT JOIN public.tables tb ON tb.id = s.table_id
                     WHERE s.user_id = f.user_id AND s.ended_at >= b.w_from AND s.started_at <= b.w_to
                     GROUP BY 1) x) AS table_names,
           (SELECT count(*) FROM series s JOIN bounds b ON true
             WHERE s.user_id = f.user_id AND s.started_at >= b.w_from AND s.started_at <= b.w_to) AS hands_dealt,
           lg.gap_from AS longest_from, lg.gap_to AS longest_to, COALESCE(lg.minutes, 0) AS longest_minutes,
           COALESCE((SELECT sum(m.minutes) FROM measured m WHERE m.user_id = f.user_id AND m.minutes > 2), 0) AS over_two,
           COALESCE((SELECT sum(m.minutes - m.break_minutes) FROM measured m WHERE m.user_id = f.user_id AND m.minutes - m.break_minutes > 2), 0) AS over_two_outside_breaks
      FROM fate f
      LEFT JOIN LATERAL (SELECT m.gap_from, m.gap_to, m.minutes FROM measured m
                          WHERE m.user_id = f.user_id ORDER BY m.minutes DESC, m.gap_from LIMIT 1) lg ON true
     WHERE NOT COALESCE(f.out_before, false)
       AND f.last_ended_at IS NOT NULL
       AND EXISTS (SELECT 1 FROM series s JOIN bounds b ON true
                    WHERE s.user_id = f.user_id AND s.ended_at >= b.w_from - interval '1 hour' AND s.started_at <= b.w_to)
  )
  SELECT 'player'::text, pp.user_id, pp.display_name, pp.table_names, pp.hands_dealt::integer,
         round(pp.longest_minutes::numeric, 1), pp.longest_from, pp.longest_to,
         round(pp.over_two::numeric, 1),
         round(pp.over_two_outside_breaks::numeric, 1),
         pp.knocked_out,
         CASE WHEN pp.knocked_out THEN pp.last_ended_at END,
         CASE WHEN pp.knocked_out THEN pp.eliminated_at END,
         CASE WHEN pp.knocked_out THEN pp."position" END,
         NULL::text
    FROM per_player pp
  UNION ALL
  SELECT 'summary', NULL, (SELECT e.name FROM event e), NULL,
         COALESCE(sum(pp.hands_dealt), 0)::integer,
         round(COALESCE(max(pp.longest_minutes), 0)::numeric, 1), NULL, NULL,
         round(COALESCE(sum(pp.over_two), 0)::numeric, 1),
         round(COALESCE(sum(pp.over_two_outside_breaks), 0)::numeric, 1),
         NULL, NULL, NULL, NULL,
         count(*) || ' human player(s) seated in the window; '
           || count(*) FILTER (WHERE pp.over_two_outside_breaks > 0) || ' waited more than 2 minutes outside a scheduled break; '
           || count(*) FILTER (WHERE pp.knocked_out) || ' knocked out in the window. '
           || 'This report measures waiting only. It does not decide or pay any compensation.'
    FROM per_player pp
   ORDER BY 1, 9 DESC NULLS LAST, 3;
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_tournament_freeze_report(uuid, timestamptz, timestamptz) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_ca_tournament_freeze_report(uuid, timestamptz, timestamptz) TO authenticated, service_role;

COMMENT ON FUNCTION public.fn_ca_tournament_freeze_report(uuid, timestamptz, timestamptz) IS
  'Read-only: per human player of a tournament, how long they waited between hands in a window, and whether they were knocked out in it. Platform staff and the service role only. Measures waiting; does not decide or pay any compensation.';

-- @probe-for: public.fn_ca_tournament_freeze_report
-- A window with no such tournament answers with its summary row alone and no
-- players; a window that ends before it starts is refused; nothing is written.
DO $probe$
DECLARE
  v_rows integer;
  v_kind text;
BEGIN
  BEGIN
    SELECT count(*), min(r.row_kind) INTO v_rows, v_kind
      FROM public.fn_ca_tournament_freeze_report(
        '00000000-0000-4000-8000-0000000f4a01'::uuid, now() - interval '45 minutes', now()) r;
    IF v_rows <> 1 OR v_kind <> 'summary' THEN
      RAISE EXCEPTION 'the freeze report of an unknown tournament is not one summary row: % rows, %', v_rows, v_kind;
    END IF;
    BEGIN
      PERFORM 1 FROM public.fn_ca_tournament_freeze_report(
        '00000000-0000-4000-8000-0000000f4a01'::uuid, now(), now() - interval '1 minute');
      RAISE EXCEPTION 'the freeze report accepted a window that ends before it starts';
    EXCEPTION WHEN invalid_parameter_value THEN NULL;
    END;
  EXCEPTION
    -- Where the installing session is not staff the refusal is the answer.
    WHEN insufficient_privilege OR invalid_authorization_specification THEN NULL;
    WHEN raise_exception THEN
      IF SQLERRM NOT LIKE 'SESSION_REVOKED:%' THEN RAISE; END IF;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;

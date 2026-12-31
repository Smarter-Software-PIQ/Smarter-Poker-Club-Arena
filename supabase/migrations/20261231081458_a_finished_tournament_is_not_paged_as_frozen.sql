-- 20261231081458_a_finished_tournament_is_not_paged_as_frozen.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- A FINISHED TOURNAMENT IS NOT PAGED AS FROZEN (owner, Dan, 2026-12-31 01:59
-- Chicago: "YOU SAID YOU FIXED ALL THESE ISSUES!!! TOURNAMENT IS FROZEN").
--
-- WHAT WAS TRUE. At 01:57 Chicago on 2026-12-31 the owner was paged
-- "Tournament Is Frozen ... busted players waiting 5m 1s to be recorded out
-- ... PLO4 Heads-Up 2 (Midway Union)". PLO4 Heads-Up 2 (f632cb4e) had
-- completed at 01:51:44, two seconds after its only bust, and paid its whole
-- pool. Three more finished heads-up Sit & Gos (4d2e30b9, 5d96876c, eed64d65)
-- were paged the same way within twenty minutes. The engine's bust wait
-- (pull request #15303) was never ended when an event finished; pull request
-- #15394 ends it at the source, in the engine.
--
-- This file is the second lock, in the route itself. The owner page for kind
-- 'tournament_frozen' read the tournament only to name it and to ask whose
-- club it is in. It never asked whether the tournament was still being
-- played. A tournament that has COMPLETED or been CANCELLED has no table left
-- to freeze, whatever any signal still says about it.
--
-- WHAT THIS CHANGES (one transaction, one function body, no table touched):
--   fn_ca_a_real_alert_reaches_the_owner, kind 'tournament_frozen': when the
--   alert names a tournament whose status is COMPLETED or CANCELLED, nothing
--   is sent (no bell, no Messenger) and the page state is untouched, so it
--   cannot hold back a tournament that really is frozen. A tournament that is
--   RUNNING, or that cannot be read, is paged exactly as before. The alert row
--   itself stays recorded for the agents.
--
-- No chips, seats, rosters or tournament rows are written.
--
-- @replaces-md5: public.fn_ca_a_real_alert_reaches_the_owner()=aa519e5a99f3a5a31ecaffe3905e5385
-- @live-proof: strpos(pg_get_functiondef('public.fn_ca_a_real_alert_reaches_the_owner()'::regprocedure), 'A_FINISHED_TOURNAMENT_IS_NOT_FROZEN_20261231') > 0
-- @live-proof: strpos(pg_get_functiondef('public.fn_ca_a_real_alert_reaches_the_owner()'::regprocedure), 'A_FROZEN_TOURNAMENT_REACHES_THE_OWNER_20261230') > 0
-- @live-proof: strpos(pg_get_functiondef('public.fn_ca_a_real_alert_reaches_the_owner()'::regprocedure), 'A_FROZEN_TOURNAMENT_IS_IN_HIS_OWN_CLUBS_20261230') > 0

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $pre$
BEGIN
  IF md5(pg_get_functiondef('public.fn_ca_a_real_alert_reaches_the_owner()'::regprocedure)) IS DISTINCT FROM 'aa519e5a99f3a5a31ecaffe3905e5385' THEN
    RAISE EXCEPTION 'FINISHED_NOT_FROZEN_20261231: fn_ca_a_real_alert_reaches_the_owner pre-image drift';
  END IF;
END
$pre$;

-- The status read, patched into the installed body at an anchor that must
-- match exactly once: the line that opens the tournament read of the
-- 'tournament_frozen' kind.
DO $patch$
DECLARE
  v_page text := pg_get_functiondef('public.fn_ca_a_real_alert_reaches_the_owner()'::regprocedure);
  c_old constant text := E'    -- itself stays recorded for the agents.\n    IF v_tournament_id ~* ''^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'' THEN\n';
BEGIN
  IF (length(v_page) - length(replace(v_page, c_old, ''))) / length(c_old) <> 1 THEN
    RAISE EXCEPTION 'fn_ca_a_real_alert_reaches_the_owner anchor did not match exactly once';
  END IF;
  v_page := replace(v_page, c_old, c_old || $rule$      -- A_FINISHED_TOURNAMENT_IS_NOT_FROZEN_20261231 (owner, 2026-12-31 01:59
      -- Chicago, paged "frozen" for PLO4 Heads-Up 2, which had completed and
      -- paid six minutes earlier). A tournament that has COMPLETED or been
      -- CANCELLED has no table left to freeze, whatever a signal still says
      -- about it: nothing is sent and the page state is untouched. A
      -- tournament that is running, or that cannot be read, is paged as before.
      IF EXISTS (
        SELECT 1
          FROM public.tournaments t
         WHERE t.id = v_tournament_id::uuid
           AND t.status IN ('COMPLETED', 'CANCELLED')
      ) THEN
        RETURN NULL;
      END IF;
$rule$);
  EXECUTE v_page;
END
$patch$;

-- @probe-exempt: public.fn_ca_a_real_alert_reaches_the_owner trigger function on operational_alert_events, not callable directly; the probe below drives it with synthetic Alertmanager alerts and checks the page state it writes
-- The 2026-12-31 page, replayed: a critical "busts not recorded" alert that
-- names a COMPLETED tournament of the owner's own clubs, then a CANCELLED one,
-- leaves the page state exactly as it was; the same alert naming a tournament
-- that cannot be read still pages at once. Everything unwinds.
DO $probe$
DECLARE
  c_unknown constant uuid := '00000000-0000-4000-8000-0000000f4081';
  c_summary constant text := 'A tournament has had busted players waiting 5m 1s to be recorded out; its tables cannot break or balance';
  v_state jsonb;
  v_sent bigint;
  v_status text;
  v_finished uuid;
  v_checked integer := 0;
BEGIN
  -- A rehearsal copy holds the schema and no rows: the kind's clock row is
  -- made here so the route runs there too. Production already has it.
  INSERT INTO public.ca_owner_page_state (kind) VALUES ('tournament_frozen') ON CONFLICT (kind) DO NOTHING;
  UPDATE public.ca_owner_page_state
     SET last_firing_at = NULL, last_paged_at = NULL, window_started_at = NULL, pages_in_window = 0,
         held_since_page = 0, last_subject_key = NULL
   WHERE kind = 'tournament_frozen';
  SELECT to_jsonb(s), s.pages_sent INTO v_state, v_sent
    FROM public.ca_owner_page_state s WHERE s.kind = 'tournament_frozen';

  FOREACH v_status IN ARRAY ARRAY['COMPLETED', 'CANCELLED'] LOOP
    -- A recent finished tournament in a club the owner page serves. Only the
    -- twenty most recent of each status are read, through the index that
    -- orders them (idx_tournaments_completed_ended_at, then
    -- idx_tournaments_status_start_time), so the install reads a few pages
    -- however large the ledger is.
    SELECT t.id INTO v_finished
      FROM (
        (SELECT x.id, x.club_id, x.union_id, x.ended_at AS at
           FROM public.tournaments x
          WHERE v_status = 'COMPLETED' AND x.status = 'COMPLETED' AND x.ended_at IS NOT NULL
          ORDER BY x.ended_at DESC
          LIMIT 20)
        UNION ALL
        (SELECT x.id, x.club_id, x.union_id, x.start_time AS at
           FROM public.tournaments x
          WHERE v_status = 'CANCELLED' AND x.status = 'CANCELLED' AND x.start_time IS NOT NULL
          ORDER BY x.start_time DESC
          LIMIT 20)
      ) t
      JOIN public.clubs c ON c.id = t.club_id
     WHERE EXISTS (
             SELECT 1 FROM public.ca_incident_recipients r
              WHERE r.scope = 'platform' AND r.active AND r.senior AND r.user_id IS NOT NULL
                AND (c.owner_id = r.user_id
                     OR EXISTS (SELECT 1 FROM public.club_members m
                                 WHERE m.club_id = c.id AND m.user_id = r.user_id
                                   AND m.status = 'active' AND m.departed_at IS NULL)
                     OR EXISTS (SELECT 1 FROM public.unions u
                                 WHERE u.owner_id = r.user_id AND u.id IN (c.union_id, t.union_id))))
     ORDER BY t.at DESC
     LIMIT 1;
    CONTINUE WHEN v_finished IS NULL;
    v_checked := v_checked + 1;
    PERFORM public.fn_record_operational_alert(
      'alertmanager', 'probe-finished-20261231:' || v_status, 'TournamentBustsNotRecorded', 'firing', 'critical',
      jsonb_build_object('alert', jsonb_build_object(
        'labels', jsonb_build_object('alertname', 'TournamentBustsNotRecorded', 'severity', 'critical',
                                     'component', 'tournament', 'tournament_id', v_finished),
        'annotations', jsonb_build_object('summary', c_summary))));
    IF (SELECT to_jsonb(s) FROM public.ca_owner_page_state s WHERE s.kind = 'tournament_frozen')
       IS DISTINCT FROM v_state THEN
      RAISE EXCEPTION 'a % tournament was paged as frozen', v_status;
    END IF;
  END LOOP;
  RAISE NOTICE 'finished tournaments replayed: %', v_checked;

  -- A tournament that cannot be read is never lost: it still pages at once.
  PERFORM public.fn_record_operational_alert(
    'alertmanager', 'probe-finished-20261231:unknown', 'TournamentBustsNotRecorded', 'firing', 'critical',
    jsonb_build_object('alert', jsonb_build_object(
      'labels', jsonb_build_object('alertname', 'TournamentBustsNotRecorded', 'severity', 'critical',
                                   'component', 'tournament', 'tournament_id', c_unknown),
      'annotations', jsonb_build_object('summary', c_summary))));
  IF (SELECT s.pages_sent FROM public.ca_owner_page_state s WHERE s.kind = 'tournament_frozen')
     IS DISTINCT FROM v_sent + 1
     OR (SELECT s.last_subject_key FROM public.ca_owner_page_state s WHERE s.kind = 'tournament_frozen')
        IS DISTINCT FROM 'tournament_frozen:' || c_unknown::text THEN
    RAISE EXCEPTION 'a frozen tournament that cannot be read no longer pages';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- The image this change leaves installed (computed read-only from the
-- installed body on production with the same replacement, 2026-12-31).
DO $post$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.fn_ca_a_real_alert_reaches_the_owner()', 'aa519e5a99f3a5a31ecaffe3905e5385', 'd774fefbbf677c819bb7cbd48a6acfd1')
  ) AS installed(signature, pre, post) LOOP
    IF md5(pg_get_functiondef(r.signature::regprocedure)) IS DISTINCT FROM r.post THEN
      RAISE EXCEPTION 'FINISHED_NOT_FROZEN_20261231: post-image mismatch on %: %', r.signature, md5(pg_get_functiondef(r.signature::regprocedure));
    END IF;
  END LOOP;
END $post$;

COMMIT;

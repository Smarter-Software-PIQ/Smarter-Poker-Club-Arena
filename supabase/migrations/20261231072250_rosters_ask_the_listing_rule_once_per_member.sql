-- Player Management asks who may be listed once per member.
--
-- WHY. 20261230174418 put public.fn_ca_listed_player(...) at four places in
-- ca_club_roster_rows and one in ca_club_members_summary. Each call costs about a
-- millisecond, and the roster asked for every member, every agent-to-player link,
-- and twice for every member's agent. At the gateway ca_club_members_page went
-- from a median of 271 ms to 3,689 ms on 2026-12-30 in the hour that change was
-- installed (operational_alert_events 466415).
-- WHAT. The roster asks once per member into a set and reads that set at the four
-- places. Both readers call the rule itself instead of its wrapper, which reads
-- the same profile a second time through a view; these functions run as their
-- owner, so the wrapper's row security never applied here. Measured on production,
-- read only, for Midway: roster 4,860 ms to 587 ms with none of 733 rows different
-- on one snapshot, summary 850 ms to 415 ms with the same answer.
-- Who is listed does not change, and neither does who may read a roster.
-- @replaces-md5: public.ca_club_roster_rows(uuid)=cc3707d50ada603cb9acef7e88dc78c3
-- @replaces-md5: public.ca_club_members_summary(uuid)=fde522b0b685057e0af7563e0a0b2d00
-- @live-proof: md5(pg_get_functiondef('public.ca_club_roster_rows(uuid)'::regprocedure)) = 'beb3f3a2600b350e0ee12b34f29f6512'
-- @live-proof: md5(pg_get_functiondef('public.ca_club_members_summary(uuid)'::regprocedure)) = '89acb8fd48af2289619221c0e9ef3f61'
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $migration$
DECLARE
  item record;
  body text;
BEGIN
  FOR item IN
    SELECT signature, preimage, postimage,
           array_agg(needle ORDER BY step) AS needles,
           array_agg(replacement ORDER BY step) AS replacements
      FROM (VALUES
    ('public.ca_club_roster_rows(uuid)', 'cc3707d50ada603cb9acef7e88dc78c3', 'beb3f3a2600b350e0ee12b34f29f6512', 0, $n0$  WITH RECURSIVE base AS MATERIALIZED (
$n0$, $n1$  WITH RECURSIVE listed AS MATERIALIZED (
    -- Who may be listed, asked once per member and used by every read below.
    -- With public.fn_ca_listed_player(...) at each of the four places a
    -- 1,390-member club took over 4 seconds. OFFSET 0 keeps the rule above the
    -- UNION; below it, every agent is asked about once per player again.
    SELECT m.uid
      FROM (SELECT DISTINCT cm.user_id AS uid
              FROM public.club_members cm
             WHERE cm.club_id = p_club_id
            UNION
            SELECT cm.agent_id
              FROM public.club_members cm
             WHERE cm.club_id = p_club_id AND cm.agent_id IS NOT NULL
            OFFSET 0) m
     WHERE smarter_private.fn_ca_listed_player(m.uid)
  ),
  base AS MATERIALIZED (
$n1$),
    ('public.ca_club_roster_rows(uuid)', 'cc3707d50ada603cb9acef7e88dc78c3', 'beb3f3a2600b350e0ee12b34f29f6512', 1, $n2$AND public.fn_ca_listed_player(cm.user_id)$n2$, $n3$AND cm.user_id IN (SELECT ls.uid FROM listed ls)$n3$),
    ('public.ca_club_roster_rows(uuid)', 'cc3707d50ada603cb9acef7e88dc78c3', 'beb3f3a2600b350e0ee12b34f29f6512', 2, $n4$AND public.fn_ca_listed_player(c.descendant)$n4$, $n5$AND c.descendant IN (SELECT ls.uid FROM listed ls)$n5$),
    ('public.ca_club_roster_rows(uuid)', 'cc3707d50ada603cb9acef7e88dc78c3', 'beb3f3a2600b350e0ee12b34f29f6512', 3, $n6$AND public.fn_ca_listed_player(b.m_agent_id)$n6$, $n7$AND b.m_agent_id IN (SELECT ls.uid FROM listed ls)$n7$),
    ('public.ca_club_roster_rows(uuid)', 'cc3707d50ada603cb9acef7e88dc78c3', 'beb3f3a2600b350e0ee12b34f29f6512', 4, $n8$AND public.fn_ca_listed_player(u.id)$n8$, $n9$AND u.id IN (SELECT ls.uid FROM listed ls)$n9$),
    ('public.ca_club_members_summary(uuid)', 'fde522b0b685057e0af7563e0a0b2d00', '89acb8fd48af2289619221c0e9ef3f61', 0, $n10$AND public.fn_ca_listed_player(cm.user_id)
$n10$, $n11$
       -- The rule itself, not public.fn_ca_listed_player(...), which reads the
       -- profile again through a view and doubles the cost of every member.
       AND smarter_private.fn_ca_listed_player(cm.user_id)
$n11$)
      ) AS edits(signature, preimage, postimage, step, needle, replacement)
     GROUP BY signature, preimage, postimage
  LOOP
    body := pg_get_functiondef(item.signature::regprocedure);
    IF md5(body) <> item.preimage THEN
      RAISE EXCEPTION 'ROSTER_LISTING_PREIMAGE_MISMATCH: %', item.signature;
    END IF;
    FOR i IN 1..cardinality(item.needles) LOOP
      IF cardinality(string_to_array(body, item.needles[i])) <> 2 THEN
        RAISE EXCEPTION 'ROSTER_LISTING_NEEDLE_MISMATCH: %', item.signature;
      END IF;
      body := replace(body, item.needles[i], item.replacements[i]);
    END LOOP;
    EXECUTE body;
    IF md5(pg_get_functiondef(item.signature::regprocedure)) <> item.postimage THEN
      RAISE EXCEPTION 'ROSTER_LISTING_POSTIMAGE_MISMATCH: %', item.signature;
    END IF;
  END LOOP;
END
$migration$;

-- @probe-for: public.ca_club_roster_rows
DO $probe$
BEGIN
  PERFORM set_config('request.jwt.claims',json_build_object('role','authenticated','sub',COALESCE((SELECT c.owner_id FROM public.clubs c WHERE c.id='a41434bb-8d0c-400a-8f0d-e8b3d65afed4'),'00000000-0000-4000-8000-000000000001'::uuid))::text,true);
  BEGIN
    PERFORM public.ca_club_roster_rows('a41434bb-8d0c-400a-8f0d-e8b3d65afed4'::uuid);
  EXCEPTION WHEN insufficient_privilege THEN
    -- Only a copy without the KINGS CLUB owner may be refused.
    IF (SELECT c.owner_id FROM public.clubs c WHERE c.id='a41434bb-8d0c-400a-8f0d-e8b3d65afed4') IS NOT NULL THEN RAISE; END IF;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.ca_club_members_summary
DO $probe$
BEGIN
  PERFORM set_config('request.jwt.claims',json_build_object('role','authenticated','sub',COALESCE((SELECT c.owner_id FROM public.clubs c WHERE c.id='a41434bb-8d0c-400a-8f0d-e8b3d65afed4'),'00000000-0000-4000-8000-000000000001'::uuid))::text,true);
  BEGIN
    PERFORM public.ca_club_members_summary('a41434bb-8d0c-400a-8f0d-e8b3d65afed4'::uuid);
  EXCEPTION WHEN insufficient_privilege THEN
    -- Only a copy without the KINGS CLUB owner may be refused.
    IF (SELECT c.owner_id FROM public.clubs c WHERE c.id='a41434bb-8d0c-400a-8f0d-e8b3d65afed4') IS NOT NULL THEN RAISE; END IF;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;

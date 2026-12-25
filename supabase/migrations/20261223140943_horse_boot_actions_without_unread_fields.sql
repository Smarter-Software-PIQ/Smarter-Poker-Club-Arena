-- 20261223140943_horse_boot_actions_without_unread_fields.sql
-- @live-proof: (SELECT to_regprocedure('public.fn_horse_boot_actions(public.hand_history)') IS NOT NULL)
--
-- WHY. Every Horse decision worker rebuilds the exploit reads from the last 72 h of hands with a person before the
-- engine may deal (server/src/services/HorseExploitHydrator.ts). One 1,000-hand page of that read is 22.7 MB of JSON,
-- 21.1 MB of it `actions`, and most of that is two fields the rebuild never uses: each action's `observationIdentity`
-- and its `publicNode` seat and board snapshot, of which it reads only `pot` and `toCall`. At the 2026-12-23 13:00Z
-- cutover each of four workers read twelve such pages one after another (13:00:48 to 13:01:25), and the engine took
-- 61.4 s to become ready to deal. The count of such hands doubled in four days (5,726 on Dec 19, 12,673 on Dec 23).
--
-- WHAT. One read-only computed column: a hand's own `actions` without what the rebuild does not read. A river action
-- keeps its whole `publicNode` (completedHandActionsForMind reads it). Nothing stored changes. Measured on the newest
-- 1,000 such hands: 22.7 MB a page becomes 5.8 MB.
--
-- The engine asks for it by name and, while this function is not installed, reads the plain column as before, so
-- neither order of install and release breaks a boot. No table, no trigger, nothing on the hand-write path.
BEGIN;
SET LOCAL lock_timeout = '3s';

CREATE FUNCTION public.fn_horse_boot_actions(h public.hand_history)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'pg_catalog', 'public'
AS $function$
  SELECT CASE WHEN jsonb_typeof(h.actions) = 'array' THEN
    (SELECT coalesce(jsonb_agg(
        CASE
          WHEN jsonb_typeof(a) <> 'object' THEN a
          WHEN jsonb_typeof(a->'publicNode') = 'object' AND a->>'stage' IS DISTINCT FROM 'river' THEN
            jsonb_set(a - 'observationIdentity', '{publicNode}', jsonb_strip_nulls(jsonb_build_object(
              'pot', a->'publicNode'->'pot', 'toCall', a->'publicNode'->'toCall')))
          ELSE a - 'observationIdentity'
        END ORDER BY o), '[]'::jsonb)
       FROM jsonb_array_elements(h.actions) WITH ORDINALITY AS x(a, o))
    ELSE h.actions END;
$function$;
REVOKE ALL ON FUNCTION public.fn_horse_boot_actions(public.hand_history) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_horse_boot_actions(public.hand_history) TO service_role;

-- @probe-for: public.fn_horse_boot_actions
-- Runs the new body once (the newest five hands, by the created_at index), always undone.
DO $probe$
BEGIN
  PERFORM public.fn_horse_boot_actions(x::public.hand_history)
    FROM (SELECT * FROM public.hand_history ORDER BY created_at DESC LIMIT 5) x;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;

-- The horse presence tick never holds up a hand save (alert 466046, 2026-12-31).
--
-- WHY IT BROKE: fn_horse_presence_tick locks profiles rows FOR UPDATE to write is_online
-- and last_seen. That is the one row lock that blocks a foreign key check, and saving a
-- tournament hand checks profiles for every seat. Since 20261229191500 the tick shares a
-- transaction with every other minute watch, so the lock lasts until the slowest one
-- ends: up to 38 seconds at :07 and :37, when the archived alert clean-up runs after it.
-- In the 24 hours to 02:19Z on December 31, 83 statements were cancelled waiting on
-- those rows, every one at :07 or :37.
-- WHAT CHANGES: FOR NO KEY UPDATE, the lock the tick's own UPDATE takes anyway. A second
-- tick still skips a taken row; a foreign key check no longer waits.
-- #15218 makes the clean-up fast. This makes its speed harmless to a hand.
-- @replaces-md5: smarter_private.fn_horse_presence_tick()=95e8e54b5cb8f881549227a3475532ca
-- @live-proof: position('FOR NO KEY UPDATE OF pr SKIP LOCKED' in pg_get_functiondef('smarter_private.fn_horse_presence_tick()'::regprocedure)) > 0 AND position('FOR UPDATE OF pr' in pg_get_functiondef('smarter_private.fn_horse_presence_tick()'::regprocedure)) = 0
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $preimage$
BEGIN
  IF md5(pg_get_functiondef('smarter_private.fn_horse_presence_tick()'::regprocedure)) IS DISTINCT FROM '95e8e54b5cb8f881549227a3475532ca' THEN
    RAISE EXCEPTION 'pre-image drift on fn_horse_presence_tick()';
  END IF;
END $preimage$;

CREATE OR REPLACE FUNCTION smarter_private.fn_horse_presence_tick()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
SET lock_timeout = '2s'
SET statement_timeout = '20s'
AS $fn$
DECLARE v_now timestamptz := now(); v_on integer := 0; v_off integer := 0;
BEGIN
  IF NOT pg_try_advisory_xact_lock(hashtext('horse-presence-heartbeat')) THEN RETURN -1; END IF;
  WITH zones AS (SELECT name FROM pg_timezone_names),
  horses AS (
    SELECT c.profile_id AS id, coalesce(z.name, 'America/Los_Angeles') AS zone
      FROM public.content_authors c LEFT JOIN zones z ON z.name = c.timezone
     WHERE c.is_active AND c.profile_id IS NOT NULL),
  clock AS (SELECT h.id, (v_now AT TIME ZONE h.zone) AS lt FROM horses h),
  recent AS (
    SELECT author_id AS id FROM public.social_posts WHERE created_at > v_now - interval '10 minutes'
    UNION SELECT author_id FROM public.social_comments WHERE created_at > v_now - interval '10 minutes'
    UNION SELECT user_id FROM public.social_likes WHERE created_at > v_now - interval '10 minutes'),
  want AS (
    SELECT c.id,
      ( EXISTS (SELECT 1 FROM recent r WHERE r.id = c.id)
        OR EXISTS (
          SELECT 1 FROM generate_series(0, 2) AS s(i)
          CROSS JOIN LATERAL (SELECT hashtextextended(c.id::text || ':' || to_char(c.lt, 'YYYY-MM-DD') || ':' || s.i, 0) & 2147483647 AS h) x
          WHERE s.i < (hashtextextended(c.id::text || ':' || to_char(c.lt, 'YYYY-MM-DD'), 0) & 2147483647) % 3
            AND (extract(hour FROM c.lt) * 60 + extract(minute FROM c.lt))::int
                BETWEEN 480 + x.h % 900 AND 480 + x.h % 900 + 3 + (x.h / 900) % 12) ) AS online
    FROM clock c),
  to_stamp AS (
    SELECT pr.id FROM public.profiles pr JOIN want w ON w.id = pr.id
     WHERE w.online
       AND (pr.is_online IS NOT TRUE OR pr.last_seen IS NULL OR pr.last_seen < v_now - interval '45 seconds')
       FOR NO KEY UPDATE OF pr SKIP LOCKED),
  stamped AS (
    UPDATE public.profiles p SET is_online = true, last_seen = v_now
      FROM to_stamp l WHERE p.id = l.id
    RETURNING p.id),
  to_sign_out AS (
    SELECT pr.id FROM public.profiles pr JOIN want w ON w.id = pr.id
     WHERE NOT w.online AND pr.is_online IS TRUE
       AND pr.last_seen > v_now - interval '2 minutes'
       AND (hashtextextended(pr.id::text || ':' || extract(epoch FROM pr.last_seen)::text, 0) & 2147483647) % 5 = 0
       FOR NO KEY UPDATE OF pr SKIP LOCKED),
  signed_out AS (
    UPDATE public.profiles p SET is_online = false
      FROM to_sign_out l WHERE p.id = l.id
    RETURNING p.id)
  SELECT (SELECT count(*) FROM stamped), (SELECT count(*) FROM signed_out) INTO v_on, v_off;
  RETURN v_on;
END
$fn$;

REVOKE ALL ON FUNCTION smarter_private.fn_horse_presence_tick() FROM PUBLIC, anon, authenticated;

-- @probe-for: smarter_private.fn_horse_presence_tick
DO $probe$
BEGIN
  PERFORM smarter_private.fn_horse_presence_tick();
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

DO $postimage$
BEGIN
  IF md5(pg_get_functiondef('smarter_private.fn_horse_presence_tick()'::regprocedure)) IS DISTINCT FROM '47cef93dabf4845fdc86c1b2c1e925a1' THEN
    RAISE EXCEPTION 'post-image mismatch on fn_horse_presence_tick()';
  END IF;
END $postimage$;
COMMIT;

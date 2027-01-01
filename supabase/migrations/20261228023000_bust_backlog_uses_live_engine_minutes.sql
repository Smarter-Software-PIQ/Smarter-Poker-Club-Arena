-- 2026-12-28: Measure bust backlog age in live engine minutes
-- (public.fn_ca_engine_live_minutes) inside public.fn_ca_bust_backlog_stalled,
-- matching public.fn_ca_tournament_dark_candidates ("A FROZEN ENGINE MINUTE IS
-- NOT A STUCK MINUTE").
--
-- Root cause (Dec 27-28, 2026): Every 3-hour engine maintenance freeze
-- (13:03Z, 16:03Z, 19:03Z, 22:03Z, 01:03Z), players who busted right before
-- the freeze (~:58Z) remained pending during the 5-minute declared freeze and
-- crossed fn_ca_bust_backlog_page(4)'s raw wall-clock threshold at :03:00Z
-- even though live engine minutes were only 1.2-2.0 min, then resolved right
-- after thaw at :05Z (auto-closing at :07:00Z).
--
-- Fix: keep the fast wall-clock pre-filter and require either live engine
-- minutes >= p_minutes OR a 3x / 30-minute wall-clock safety cap so a stuck
-- or undeclared freeze still pages.
--
-- @replaces-md5: public.fn_ca_bust_backlog_stalled(integer)=744b6a478c3c185f6da6edeb795df2c7
-- @probe-for: public.fn_ca_bust_backlog_stalled
-- @live-proof: SELECT md5(pg_get_functiondef('public.fn_ca_bust_backlog_stalled(integer)'::regprocedure)) = '86ff21ab4d6fc66f36811b20c027e9c2'

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $edit_bust_backlog$
DECLARE
  v_def text;
  v_acl aclitem[];
  v_old text;
  v_new text;
BEGIN
  v_def := pg_get_functiondef('public.fn_ca_bust_backlog_stalled(integer)'::regprocedure);
  SELECT p.proacl INTO v_acl
    FROM pg_proc p
   WHERE p.oid = 'public.fn_ca_bust_backlog_stalled(integer)'::regprocedure;

  v_old := $q$       AND l.created_at < now() - make_interval(mins => GREATEST(p_minutes, 1))$q$;
  v_new := $q$       -- A_FROZEN_ENGINE_MINUTE_IS_NOT_A_STALLED_BUST_20261228: count only live
       -- engine minutes (fn_ca_engine_live_minutes), matching fn_ca_tournament_dark_candidates,
       -- with a 3x / 30-minute wall-clock safety cap so a stuck freeze still pages.
       AND l.created_at < now() - make_interval(mins => GREATEST(p_minutes, 1))
       AND (public.fn_ca_engine_live_minutes(l.created_at, now()) >= GREATEST(p_minutes, 1)
            OR l.created_at < now() - GREATEST(make_interval(mins => 3 * GREATEST(p_minutes, 1)), interval '30 minutes'))$q$;

  IF (length(v_def) - length(replace(v_def, v_old, ''))) / length(v_old) <> 1 THEN
    RAISE EXCEPTION 'bust-backlog-live-mins-20261228: age predicate is not written exactly once in fn_ca_bust_backlog_stalled';
  END IF;

  EXECUTE replace(v_def, v_old, v_new);

  v_def := pg_get_functiondef('public.fn_ca_bust_backlog_stalled(integer)'::regprocedure);
  IF strpos(v_def, 'A_FROZEN_ENGINE_MINUTE_IS_NOT_A_STALLED_BUST_20261228') = 0
     OR strpos(v_def, 'fn_ca_engine_live_minutes') = 0 THEN
    RAISE EXCEPTION 'bust-backlog-live-mins-20261228: fn_ca_bust_backlog_stalled did not take the live-minutes guard';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_proc p
     WHERE p.oid = 'public.fn_ca_bust_backlog_stalled(integer)'::regprocedure
       AND p.proacl IS NOT DISTINCT FROM v_acl
  ) THEN
    RAISE EXCEPTION 'bust-backlog-live-mins-20261228: grants changed on fn_ca_bust_backlog_stalled';
  END IF;
END $edit_bust_backlog$;

-- @probe-for: public.fn_ca_bust_backlog_stalled
DO $probe$
DECLARE
  v_cnt integer;
BEGIN
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  BEGIN
    SELECT count(*) INTO v_cnt FROM public.fn_ca_bust_backlog_stalled(4);
    IF v_cnt IS NULL OR v_cnt < 0 THEN
      RAISE EXCEPTION 'bust-backlog-live-mins-20261228: unexpected probe count %', v_cnt;
    END IF;
    RAISE EXCEPTION 'probe-unwind';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM <> 'probe-unwind' THEN
      RAISE;
    END IF;
  END;
END $probe$;

DO $post$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.fn_ca_bust_backlog_stalled(integer)', '86ff21ab4d6fc66f36811b20c027e9c2')
  ) AS installed(signature, post) LOOP
    IF md5(pg_get_functiondef(r.signature::regprocedure)) IS DISTINCT FROM r.post THEN
      RAISE EXCEPTION 'bust-backlog-live-mins-20261228: post-image mismatch on %: %', r.signature,
        md5(pg_get_functiondef(r.signature::regprocedure));
    END IF;
  END LOOP;
END $post$;

COMMIT;

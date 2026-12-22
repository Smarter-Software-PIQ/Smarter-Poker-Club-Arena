-- TIER:         1
-- AUTHOR:       Home Games (audit of 2026-12-22).
-- AFFECTS:      smarter_private.hg_saved_search_list: one more key, 'checked'.
-- IRREVERSIBLE: no.
-- @live-proof: position('''checked'', s.baselined' IN pg_get_functiondef('smarter_private.hg_saved_search_list(uuid)'::regprocedure)) > 0
--
-- WHY: a player who turned alerts on had no way to know the server had ever
-- looked, and neither did the daily live check: a sweep that silently stopped
-- looked exactly like a quiet week. 'checked' is true once the sweep has
-- finished a check of that search. It becomes true on finish, not on claim, so
-- a sweep that starts and dies does not count.
--
-- ROLLBACK: a new migration that removes the key; older readers ignore it.
BEGIN;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='10s';
-- The installed body is the one 20261222012124 created.
DO $pre$
BEGIN
 IF md5(pg_get_functiondef('smarter_private.hg_saved_search_list(uuid)'::regprocedure)) IS DISTINCT FROM '445cda68dbdcb8071fb302005119d73f' THEN
  RAISE EXCEPTION 'pre-flight failed: hg_saved_search_list is not the body 20261222012124 installed' USING ERRCODE='55000'; END IF;
END $pre$;
CREATE OR REPLACE FUNCTION smarter_private.hg_saved_search_list(u uuid) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog, public AS $$
 SELECT jsonb_build_object('limit', 8,
  'alertsPaused', NOT smarter_private.hg_feature_on('saved_search_alerts'),
  'searches', coalesce((SELECT jsonb_agg(jsonb_build_object('id', s.id, 'name', s.name, 'value', s.value,
      'seen', to_jsonb(s.seen), 'alerts', s.alerts, 'hasLocation', s.near_lat IS NOT NULL, 'alertedAt', s.alerted_at,
      'checked', s.baselined)
      ORDER BY s.updated_at DESC, s.id)
    FROM public.hg_saved_searches s WHERE s.user_id = u), '[]'::jsonb))
$$;
REVOKE ALL ON FUNCTION smarter_private.hg_saved_search_list(uuid) FROM PUBLIC, anon, authenticated, service_role;
DO $post$
BEGIN
 IF md5(pg_get_functiondef('smarter_private.hg_saved_search_list(uuid)'::regprocedure)) IS DISTINCT FROM 'a65306763bbe2b1601db1834301d26a6' THEN
  RAISE EXCEPTION 'Post-image differs for smarter_private.hg_saved_search_list(uuid)'; END IF;
END $post$;
COMMIT;

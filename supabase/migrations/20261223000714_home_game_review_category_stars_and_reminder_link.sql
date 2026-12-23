-- TIER:         1
-- AUTHOR:       Home Games (leftovers of the 2026-12-22 audit).
-- AFFECTS:      commander_home_game_reviews: three nullable columns.
--               fn_enforce_home_game_reviews_edit_integrity: they count as an edit,
--               and a reviewer cannot change the moderation columns.
--               fn_home_game_recap_prompt: the link it sends.
-- IRREVERSIBLE: no.
-- @live-proof: md5(pg_get_functiondef('public.fn_home_game_recap_prompt()'::regprocedure)) = '93de0f1e3b061941012be6e8b727382e'
-- @live-proof: md5(pg_get_functiondef('public.fn_enforce_home_game_reviews_edit_integrity()'::regprocedure)) = '92a9680c60ec32ecaef90325b2e2ebe5'
-- @live-proof: (SELECT count(*) = 3 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'commander_home_game_reviews' AND column_name IN ('game_quality','host_rating','location_rating'))
-- @probe-exempt: public.fn_enforce_home_game_reviews_edit_integrity a trigger function cannot be called directly; World Hub's PostgreSQL test drives it by update.
--
-- WHY:
-- 1. The review form asked for Game Quality, Host and Location stars that no
--    column could hold, so they were thrown away behind a thank-you. They get
--    columns: optional, whole stars, 1 to 5.
-- 2. The "How was the game?" reminder linked to
--    /hub/home-games/<slug>/games/<id>. No such page exists, so a player who
--    tapped it met a 404 and never the form. It now opens the room page that
--    holds the form and names the game being reviewed.
-- 3. Row security lets a reviewer update their own row, and nothing guarded
--    the moderation columns there, so the author of a hidden review could
--    unhide it. A browser role can no longer change them; the moderation
--    functions run as their owner and are untouched.
--
-- The table is empty and cold; the columns are nullable with no default, so
-- nothing is rewritten. Both functions are pinned to the installed bodies.
--
-- ROLLBACK: a new migration that restores the two bodies and drops the
-- columns; Commander must stop writing them first.
BEGIN;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='10s';
DO $pre$
BEGIN
 IF md5(pg_get_functiondef('public.fn_home_game_recap_prompt()'::regprocedure)) IS DISTINCT FROM '663374f02f5e17cb638291dabfc25cc6'
  OR md5(pg_get_functiondef('public.fn_enforce_home_game_reviews_edit_integrity()'::regprocedure)) IS DISTINCT FROM 'c4667c46b8ab54480c38e44b92fd7607' THEN
  RAISE EXCEPTION 'pre-flight failed: a review function is not the installed body this file replaces' USING ERRCODE='55000'; END IF;
END $pre$;

ALTER TABLE public.commander_home_game_reviews
  ADD COLUMN game_quality integer CONSTRAINT commander_home_game_reviews_game_quality_check CHECK (game_quality BETWEEN 1 AND 5),
  ADD COLUMN host_rating integer CONSTRAINT commander_home_game_reviews_host_rating_check CHECK (host_rating BETWEEN 1 AND 5),
  ADD COLUMN location_rating integer CONSTRAINT commander_home_game_reviews_location_rating_check CHECK (location_rating BETWEEN 1 AND 5);

DO $migration$
DECLARE
 body text := pg_get_functiondef('public.fn_enforce_home_game_reviews_edit_integrity()'::regprocedure);
 sticky_ constant text := '  -- Sticky is_edited';
 rating_ constant text := 'OR NEW.rating IS DISTINCT FROM OLD.rating THEN';
 prompt text := pg_get_functiondef('public.fn_home_game_recap_prompt()'::regprocedure);
 link_ constant text := $q$'/hub/home-games/' || COALESCE(v_slug, v_attendee.group_id::text) || '/games/' || v_attendee.game_id::text$q$;
BEGIN
 IF (length(body)-length(replace(body,rating_,'')))/length(rating_) <> 1
  OR (length(body)-length(replace(body,sticky_,'')))/length(sticky_) <> 1
  OR (length(prompt)-length(replace(prompt,link_,'')))/length(link_) <> 1 THEN
  RAISE EXCEPTION 'HOME_GAMES_PREIMAGE_CHANGED: home game reviews' USING ERRCODE='55000'; END IF;
 EXECUTE replace(replace(body,sticky_,
  E'  -- Hiding a review is moderation, never the reviewer''s own act\n  IF (NEW.is_hidden, NEW.hidden_at, NEW.hidden_by, NEW.hidden_reason)\n     IS DISTINCT FROM (OLD.is_hidden, OLD.hidden_at, OLD.hidden_by, OLD.hidden_reason) THEN\n    RAISE EXCEPTION ''SYSTEM_ONLY_FIELD''\n          USING HINT = ''hidden fields are managed by moderation'';\n  END IF;\n\n' || sticky_),rating_,
  E'OR NEW.rating IS DISTINCT FROM OLD.rating\n     OR NEW.game_quality IS DISTINCT FROM OLD.game_quality\n     OR NEW.host_rating IS DISTINCT FROM OLD.host_rating\n     OR NEW.location_rating IS DISTINCT FROM OLD.location_rating THEN');
 EXECUTE replace(prompt,link_,
  $q$'/hub/commander/home-games/' || v_attendee.group_id::text || '?review=' || v_attendee.game_id::text$q$);
END $migration$;
DO $post$
BEGIN
 IF md5(pg_get_functiondef('public.fn_home_game_recap_prompt()'::regprocedure)) IS DISTINCT FROM '93de0f1e3b061941012be6e8b727382e'
  OR md5(pg_get_functiondef('public.fn_enforce_home_game_reviews_edit_integrity()'::regprocedure)) IS DISTINCT FROM '92a9680c60ec32ecaef90325b2e2ebe5' THEN
  RAISE EXCEPTION 'Post-image differs for a home game review function'; END IF;
END $post$;

-- @probe-for: public.fn_home_game_recap_prompt
DO $probe$
BEGIN
  PERFORM public.fn_home_game_recap_prompt();
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
COMMIT;

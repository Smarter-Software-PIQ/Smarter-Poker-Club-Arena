-- 20270101230728_every_standalone_club_may_turn_on_horses.sql
--
-- EVERY CLUB OUTSIDE A UNION MAY TURN ON HORSES (2027-01-01, owner order).
--
-- 20270101202711 built Horses for a club outside every union and opened them to
-- the club certificate's own private club alone. This moves that one row to
-- every club. It turns Horses on for nobody: a club without a setting has none,
-- and each owner turns them on himself, with his own limits, in Club Settings.
--
-- IT REFUSES UNLESS PRODUCTION HAS SHOWN IT WORKS. Where the stage row exists (an
-- empty copy of the schema has none), a Horse must have been lent, played and come
-- home in the certificate's club, none may still be out from an old visit, and
-- 20270101212629 (a busy club skips only itself) must be installed.
--
-- Putting it back is the same one row, back to 'certification'.
--
-- @standalone-clubs: this is for them alone; a union club's Horses are run as before.
-- @live-proof: (SELECT stage FROM smarter_private.club_horse_stage) = 'every_club'

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $move$
DECLARE
  v_stage text;
BEGIN
  SELECT s.stage INTO v_stage FROM smarter_private.club_horse_stage s FOR UPDATE;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  IF v_stage IS DISTINCT FROM 'certification' THEN
    RAISE EXCEPTION 'the stage is % and not certification', v_stage;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations m WHERE m.version = '20270101212629') THEN
    RAISE EXCEPTION '20270101212629 is not installed yet';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM smarter_private.club_horse_visits v
      JOIN public.clubs c ON c.id = v.club_id
     WHERE v.status = 'closed' AND v.returned > 0
       AND public.fn_ca_reserved_certification_identity(c.owner_id)) THEN
    RAISE EXCEPTION 'no Horse has been lent and come home in the certificate''s club yet';
  END IF;
  IF EXISTS (
    SELECT 1 FROM smarter_private.club_horse_visits v
     WHERE v.status = 'open' AND v.opened_at < now() - interval '1 hour') THEN
    RAISE EXCEPTION 'a Horse has been out for more than an hour in the certificate''s club';
  END IF;
  UPDATE smarter_private.club_horse_stage
     SET stage = 'every_club',
         moved_by = '20270101230728: the club certificate passed its Horse case on production',
         changed_at = now()
   WHERE singleton AND stage = 'certification';
END
$move$;

COMMIT;

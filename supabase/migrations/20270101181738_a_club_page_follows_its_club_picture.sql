-- @install-window: daily-maintenance
-- @locks: public.clubs
-- A club's page carries the club's picture of today.
--
-- WHY. A club's social page is given a copy of the club's picture when it is made, and nothing
-- changed the copy afterwards. An owner who replaced or removed the logo in Club Settings left the
-- page naming the old one, and Club Settings deletes the old file: Messenger and the menu then asked
-- for a picture that was gone. Club Savage's page still named a crest retired in December.
-- WHAT. When a club's picture changes, a page that still shows the club's old picture shows the new
-- one, or none. A page whose owner chose a picture of its own keeps it. One function and one trigger.
-- The trigger is on clubs, so it goes in the daily window. The engine never writes these two columns.
-- @live-proof: (SELECT count(*) FROM pg_trigger WHERE tgrelid = 'public.clubs'::regclass AND tgname = 'zz_club_page_follows_its_picture' AND tgenabled = 'O') = 1
-- @live-proof: NOT has_function_privilege('anon','smarter_private.club_page_follows_its_picture()','EXECUTE') AND NOT has_function_privilege('authenticated','smarter_private.club_page_follows_its_picture()','EXECUTE')
BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '5s';

CREATE OR REPLACE FUNCTION smarter_private.club_page_follows_its_picture()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  UPDATE public.social_pages page
     SET avatar_url = COALESCE(NEW.avatar_url, NEW.logo_url)
   WHERE page.linked_entity_type = 'club'
     AND page.linked_entity_id = NEW.id::text
     AND page.avatar_url IS NOT DISTINCT FROM COALESCE(OLD.avatar_url, OLD.logo_url)
     AND page.avatar_url IS DISTINCT FROM COALESCE(NEW.avatar_url, NEW.logo_url);
  RETURN NULL;
END;
$function$;

REVOKE ALL ON FUNCTION smarter_private.club_page_follows_its_picture() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS zz_club_page_follows_its_picture ON public.clubs;
CREATE TRIGGER zz_club_page_follows_its_picture
  AFTER UPDATE OF logo_url, avatar_url ON public.clubs
  FOR EACH ROW
  WHEN (COALESCE(OLD.avatar_url, OLD.logo_url) IS DISTINCT FROM COALESCE(NEW.avatar_url, NEW.logo_url))
  EXECUTE FUNCTION smarter_private.club_page_follows_its_picture();

COMMIT;

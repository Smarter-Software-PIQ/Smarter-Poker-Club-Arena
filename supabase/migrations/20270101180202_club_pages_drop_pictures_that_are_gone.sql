-- 20270101180202_club_pages_drop_pictures_that_are_gone.sql
--
-- A club's social page keeps its own copy of the club's picture, taken when the
-- page is made. Six copies name a picture that does not exist:
--   * Club Savage's page still names a retired built-in crest, although the club
--     has had its own logo since. It takes the club's picture.
--   * The pages of five closed test clubs name logo files that were deleted. They
--     take none. Messenger's menu asked for four of them on every page.
-- Each row is changed only while it still says exactly that. Two columns of six
-- reference rows; no money, no club row, no function.
--
-- @live-proof: NOT EXISTS (SELECT 1 FROM public.social_pages WHERE linked_entity_type = 'club' AND avatar_url = '/hub/club-arena/club-logos/preset-09.webp')

BEGIN;

SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

UPDATE public.social_pages page
   SET avatar_url = club.avatar_url
  FROM public.clubs club
 WHERE page.linked_entity_type = 'club'
   AND page.linked_entity_id = club.id::text
   AND page.avatar_url = '/hub/club-arena/club-logos/preset-09.webp'
   AND club.avatar_url IS DISTINCT FROM page.avatar_url;

UPDATE public.social_pages page
   SET avatar_url = NULL
  FROM public.clubs club
 WHERE page.linked_entity_type = 'club'
   AND page.linked_entity_id = club.id::text
   AND club.lifecycle_status = 'retired'
   AND (club.name LIKE 'Cert RH %' OR club.name LIKE 'Crest Cert %')
   AND page.avatar_url LIKE '%/storage/v1/object/public/club-assets/%'
   AND NOT EXISTS (
     SELECT 1 FROM storage.objects file
      WHERE file.bucket_id = 'club-assets'
        AND page.avatar_url LIKE '%/club-assets/' || file.name);

COMMIT;

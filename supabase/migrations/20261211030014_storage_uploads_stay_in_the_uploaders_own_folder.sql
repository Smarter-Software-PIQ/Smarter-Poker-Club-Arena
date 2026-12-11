-- 20261211030014_storage_uploads_stay_in_the_uploaders_own_folder.sql
--
-- Version reserved by scripts/new-migration.mjs.
--
-- STORAGE UPLOADS STAY IN THE UPLOADER'S OWN FOLDER (2026-12-10, security
-- swarm lane W3-A). Bucket flags and storage policies read from production's
-- catalog on 2026-12-10 (storage.buckets, pg_policies schemaname = 'storage').
--
-- WHAT WAS WRONG:
--   1. "Authenticated upload to allowlisted buckets" let ANY signed-in account
--      INSERT ANY object name into avatars, live-recordings, social-media,
--      stories, uploads and user-media. Storage policies are permissive (OR),
--      so it silently cancelled every per-folder rule those buckets carry
--      ("Users can upload own avatar", "Broadcasters can upload recordings",
--      stories_upload_own, user_media_upload_own): anyone could file an
--      object under another account's folder (avatars/<victim>/...,
--      user-media/<victim>/bankroll/..., stories/stories/<victim>/...), all of
--      them public buckets served from the project's own domain.
--   2. social_media_upload_own and uploads_authenticated_insert checked the
--      bucket only, despite the name.
--   3. "club logos authenticated insert" let any signed-in account write any
--      club-logos/* name into club-assets, and "club logos owner update" let an
--      owner move an object to any club-logos/* name.
--   4. magazine-assets and ad-creatives had SELECT policies for PUBLIC: anyone
--      could LIST them (enumerate every object, unpublished issues and
--      not-yet-approved creatives included). A public bucket serves its objects
--      by URL without any SELECT policy; the policy only adds listing.
--   5. authenticated_update_own_objects (every bucket) and
--      uploads_authenticated_update checked only that the caller owned the
--      object, so an owner could RENAME an object into another account's
--      folder or into another bucket, which undid every folder rule by a
--      second step.
--   6. avatars had no MIME allowlist (any type, e.g. text/html or SVG with
--      script, from a public bucket on our storage domain), social-media
--      accepted image/svg+xml (World Hub's upload-url already refuses it: the
--      stored-XSS vector), and the user-writable buckets carried 50 GB caps
--      far above anything a client sends.
--
-- WHAT THIS CHANGES:
--   a. The blanket allowlist INSERT policy is dropped. Each user-writable
--      bucket keeps exactly one INSERT rule that names the uploader's folder:
--        avatars          <uid>/...                       (unchanged policy)
--        live-recordings  <uid>/... | live-thumbnails/<uid>/... | clips/<uid>/...
--        social-media     <folder>/<uid>/...              (caption guard stays)
--        stories          stories/<uid>/...               (unchanged policy)
--        uploads          <folder>/<uid>/...
--        user-media       <uid>/...                       (unchanged policy)
--        club-assets      club-logos/<uid>/... | club-logos/<club uuid>-* for
--                         that club's owner, co-owner or admin (fn_club_is_staff)
--   a2. Every UPDATE rule asks for the same folder rule on the new row, so an
--      object cannot be moved out of its owner's folder or bucket; an
--      in-place overwrite (upsert) still passes.
--   b. magazine_assets_public_read and "ad creatives public read" are dropped:
--      the objects stay public by URL; nobody can list the buckets.
--      "club assets public read" stays: the club-card upsert of one staff
--      member over another's card reads the existing row through it
--      (fn_ca_can_overwrite_club_card), and club art is public by design.
--   c. Bucket settings: avatars images only; social-media loses
--      image/svg+xml; messenger_media gains the voice-note types World Hub
--      records (audio/aac, audio/ogg, audio/wav) and a 25 MB cap (the
--      messenger's own limit); stories 50 MB (World Hub's cap); live-recordings
--      1 GB (GoLive stops recording at 512 MB); social-media 5 GB (upload-url's
--      video cap). Server-written buckets are untouched.
--
-- CALLERS TRACED (World Hub, Club Arena, Commander, 2026-12-10). Direct
-- browser uploads, the only ones these policies govern (service-role and
-- signed-upload-URL uploads are authorised by the server):
--   live-recordings: GoLiveModal live-thumbnails/<uid>/, EndStreamModal
--     <uid>/<stream> and live-thumbnails/<uid>/, ScheduleLiveModal <uid>/,
--     LiveStreamViewer clips/<uid>/, streamPreviewCapture <uid>/previews/.
--   social-media: SandboxComponents now sandbox/<uid>/hand-*.png (World Hub,
--     same change set; it wrote sandbox/hand-*.png before). Everything else
--     goes through /api/social/upload-url (signed upload URL, <folder>/<uid>/).
--   user-media: MediaLibrary and bankroll receiptStorage <uid>/...
--   uploads: World Hub useMessengerService.uploadMedia wrote messenger/<uid>/;
--     the same change set moves it to the private messenger_media bucket.
--   club-assets: Club Arena ClubsService club-logos/<uid>/<request>,
--     ClubSettingsPage club-logos/<club uuid>-<time>; club-cards unchanged.
--   avatars / stories: no direct browser writer today (server routes).
-- periodic-work: none added.
--
-- The storage half is skipped on a schema copy without the storage schema
-- (the merge rehearsal), as 20261209025630 does. Native proof:
-- tests/sql/storage-uploads-2026-12-10/run.sh (before and after, as the
-- browser roles). Law: tests/storage-uploads-stay-in-their-folder.law.test.ts.
--
-- @live-proof: NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'storage' AND tablename = 'objects' AND policyname IN ('Authenticated upload to allowlisted buckets', 'magazine_assets_public_read', 'ad creatives public read')) AND (SELECT allowed_mime_types IS NOT NULL FROM storage.buckets WHERE id = 'avatars') AND NOT (SELECT 'image/svg+xml' = ANY (allowed_mime_types) FROM storage.buckets WHERE id = 'social-media')

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '10s';

DO $storage$
BEGIN
  IF to_regclass('storage.objects') IS NULL OR to_regclass('storage.buckets') IS NULL THEN
    RETURN;
  END IF;

  -- The blanket policy dropped is still the one that was read.
  IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'storage' AND tablename = 'objects'
               AND policyname = 'Authenticated upload to allowlisted buckets')
     AND (SELECT with_check FROM pg_policies WHERE schemaname = 'storage' AND tablename = 'objects'
            AND policyname = 'Authenticated upload to allowlisted buckets')
         IS DISTINCT FROM '(bucket_id = ANY (ARRAY[''avatars''::text, ''live-recordings''::text, ''social-media''::text, ''stories''::text, ''uploads''::text, ''user-media''::text]))' THEN
    RAISE EXCEPTION 'STORAGE_UPLOADS_PREIMAGE_CHANGED: the allowlist upload policy is no longer the one this migration read'
      USING ERRCODE = '55000';
  END IF;

  -- a. No bucket-wide upload door.
  EXECUTE 'DROP POLICY IF EXISTS "Authenticated upload to allowlisted buckets" ON storage.objects';

  EXECUTE 'DROP POLICY IF EXISTS "Broadcasters can upload recordings" ON storage.objects';
  EXECUTE $p$CREATE POLICY "Broadcasters can upload recordings" ON storage.objects
    FOR INSERT TO authenticated
    WITH CHECK (bucket_id = 'live-recordings' AND (
      (storage.foldername(name))[1] = (SELECT auth.uid())::text
      OR ((storage.foldername(name))[1] IN ('live-thumbnails', 'clips')
          AND (storage.foldername(name))[2] = (SELECT auth.uid())::text)))$p$;

  EXECUTE 'DROP POLICY IF EXISTS social_media_upload_own ON storage.objects';
  EXECUTE $p$CREATE POLICY social_media_upload_own ON storage.objects
    FOR INSERT TO authenticated
    WITH CHECK (bucket_id = 'social-media'
      AND (storage.foldername(name))[2] = (SELECT auth.uid())::text)$p$;

  EXECUTE 'DROP POLICY IF EXISTS uploads_authenticated_insert ON storage.objects';
  EXECUTE $p$CREATE POLICY uploads_authenticated_insert ON storage.objects
    FOR INSERT TO authenticated
    WITH CHECK (bucket_id = 'uploads'
      AND (storage.foldername(name))[2] = (SELECT auth.uid())::text)$p$;

  EXECUTE 'DROP POLICY IF EXISTS "club logos authenticated insert" ON storage.objects';
  EXECUTE $p$CREATE POLICY "club logos authenticated insert" ON storage.objects
    FOR INSERT TO authenticated
    WITH CHECK (bucket_id = 'club-assets' AND (
      name LIKE 'club-logos/' || (SELECT auth.uid())::text || '/%'
      OR (substring(name FROM '^club-logos/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})-[^/]+$') IS NOT NULL
          AND public.fn_club_is_staff(substring(name FROM '^club-logos/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})-')::uuid,
                                      (SELECT auth.uid())))))$p$;

  EXECUTE 'DROP POLICY IF EXISTS "club logos owner update" ON storage.objects';
  EXECUTE $p$CREATE POLICY "club logos owner update" ON storage.objects
    FOR UPDATE TO authenticated
    USING (bucket_id = 'club-assets' AND owner = (SELECT auth.uid()))
    WITH CHECK (bucket_id = 'club-assets' AND (
      name LIKE 'club-logos/' || (SELECT auth.uid())::text || '/%'
      OR (substring(name FROM '^club-logos/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})-[^/]+$') IS NOT NULL
          AND public.fn_club_is_staff(substring(name FROM '^club-logos/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})-')::uuid,
                                      (SELECT auth.uid())))))$p$;

  -- a2. An UPDATE is a second way to choose a name. Storage policies are
  -- permissive, so an owner-only UPDATE rule let an account upload into its
  -- own folder and then rename (move) the object into another account's
  -- folder or into another bucket entirely, past every folder rule above.
  -- The NEW row of an update must satisfy the same folder rule its bucket's
  -- INSERT asks for; a bucket with no browser upload rule takes no browser
  -- move. An in-place overwrite (upsert) keeps its name and still passes.
  EXECUTE 'DROP POLICY IF EXISTS authenticated_update_own_objects ON storage.objects';
  EXECUTE $p$CREATE POLICY authenticated_update_own_objects ON storage.objects
    FOR UPDATE TO authenticated
    USING (owner = (SELECT auth.uid()))
    WITH CHECK (owner = (SELECT auth.uid()) AND CASE bucket_id
      WHEN 'avatars' THEN (storage.foldername(name))[1] = (SELECT auth.uid())::text
      WHEN 'user-media' THEN (storage.foldername(name))[1] = (SELECT auth.uid())::text
      WHEN 'live-recordings' THEN (storage.foldername(name))[1] = (SELECT auth.uid())::text
        OR ((storage.foldername(name))[1] IN ('live-thumbnails', 'clips')
            AND (storage.foldername(name))[2] = (SELECT auth.uid())::text)
      WHEN 'stories' THEN (storage.foldername(name))[1] = 'stories'
        AND (storage.foldername(name))[2] = (SELECT auth.uid())::text
      WHEN 'social-media' THEN (storage.foldername(name))[2] = (SELECT auth.uid())::text
      WHEN 'uploads' THEN (storage.foldername(name))[2] = (SELECT auth.uid())::text
      WHEN 'messenger_media' THEN public.fn_messenger_media_participant(name)
      WHEN 'club-assets' THEN name LIKE 'club-logos/' || (SELECT auth.uid())::text || '/%'
        OR (substring(name FROM '^club-logos/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})-[^/]+$') IS NOT NULL
            AND public.fn_club_is_staff(substring(name FROM '^club-logos/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})-')::uuid,
                                        (SELECT auth.uid())))
        OR (name LIKE 'club-cards/%' AND public.fn_ca_can_write_club_art(name))
      ELSE false
    END)$p$;

  EXECUTE 'DROP POLICY IF EXISTS uploads_authenticated_update ON storage.objects';
  EXECUTE $p$CREATE POLICY uploads_authenticated_update ON storage.objects
    FOR UPDATE TO authenticated
    USING (bucket_id = 'uploads' AND owner = (SELECT auth.uid()))
    WITH CHECK (bucket_id = 'uploads' AND owner = (SELECT auth.uid())
      AND (storage.foldername(name))[2] = (SELECT auth.uid())::text)$p$;

  -- b. Public by URL, not listable.
  EXECUTE 'DROP POLICY IF EXISTS magazine_assets_public_read ON storage.objects';
  EXECUTE 'DROP POLICY IF EXISTS "ad creatives public read" ON storage.objects';

  -- c. Bucket settings.
  UPDATE storage.buckets
     SET allowed_mime_types = ARRAY['image/jpeg', 'image/png', 'image/webp', 'image/gif']
   WHERE id = 'avatars';
  UPDATE storage.buckets
     SET allowed_mime_types = array_remove(allowed_mime_types, 'image/svg+xml'),
         file_size_limit = 5368709120
   WHERE id = 'social-media';
  UPDATE storage.buckets
     SET allowed_mime_types = ARRAY['image/jpeg', 'image/png', 'image/gif', 'image/webp',
                                    'video/mp4', 'video/webm',
                                    'audio/webm', 'audio/mp4', 'audio/mpeg', 'audio/aac', 'audio/ogg', 'audio/wav',
                                    'application/pdf'],
         file_size_limit = 26214400
   WHERE id = 'messenger_media';
  UPDATE storage.buckets SET file_size_limit = 52428800 WHERE id = 'stories';
  UPDATE storage.buckets SET file_size_limit = 1073741824 WHERE id = 'live-recordings';

  -- Postconditions.
  IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'storage' AND tablename = 'objects'
               AND permissive = 'PERMISSIVE' AND cmd IN ('INSERT', 'ALL')
               AND 'authenticated' = ANY (roles)
               AND with_check ~ '^\(bucket_id = ANY \(') THEN
    RAISE EXCEPTION 'STORAGE_UPLOADS_POSTCONDITION: a bucket-wide upload policy is still installed';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'storage' AND tablename = 'objects'
               AND policyname IN ('magazine_assets_public_read', 'ad creatives public read')) THEN
    RAISE EXCEPTION 'STORAGE_UPLOADS_POSTCONDITION: a public listing policy is still installed';
  END IF;
END
$storage$;

COMMIT;

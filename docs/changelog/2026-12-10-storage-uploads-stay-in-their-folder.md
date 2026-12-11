# 2026-12-10 Storage uploads stay in the uploader's own folder

Security swarm lane W3-A. Read from production's catalog (storage.buckets,
pg_policies schemaname = 'storage') on 2026-12-10.

## Found
- `Authenticated upload to allowlisted buckets` (INSERT, any name) cancelled the
  per-folder rules of avatars, live-recordings, social-media, stories, uploads
  and user-media: any signed-in account could file objects under another
  account's folder in public buckets.
- `authenticated_update_own_objects` and `uploads_authenticated_update` let an
  owner rename (move) an object into another account's folder or bucket.
- `social_media_upload_own`, `uploads_authenticated_insert` and
  `club logos authenticated insert` checked the bucket only.
- magazine-assets and ad-creatives were listable by anon.
- avatars had no MIME allowlist; social-media accepted image/svg+xml.
  (Bucket size caps are left at 50 GB: World Hub CHECK 7 pins that tier.)

## Fixed
`supabase/migrations/20261211030014_storage_uploads_stay_in_the_uploaders_own_folder.sql`
(policies and bucket rows only, one transaction, ordinary install). World Hub
moves the last two browser writers whose paths had no account folder
(Sandbox share image, messenger attachments to the private messenger_media
bucket) in the same lane's World Hub PR.

## Proof
`bash tests/sql/storage-uploads-2026-12-10/run.sh`: 34 cases before and after
on PostgreSQL 16; 18 of 19 RESTRICTED cases were open before, 0 failures after
the first and second install; verify.sql all true.
Law: `tests/storage-uploads-stay-in-their-folder.law.test.ts`.

## Left (see the World Hub audit note)
- user-media `<uid>/bankroll/*` receipts and old `social-media/messages/*`
  messenger images, and the main messenger's attachments
  (`/api/social/upload-url` folder `messages`), are still in public buckets;
  making them private needs signed-URL rendering across the messenger pages.
- player-photos has no browser INSERT rule, so PlayerNotes photo upload fails;
  left closed (opponent photos do not belong in a public bucket).

# tests/storage-uploads-stay-in-their-folder.law.test.ts

Storage uploads stay in the uploader's own folder (2026-12-10): no bucket-wide INSERT policy on storage.objects, every user-writable bucket's INSERT and UPDATE rule names the uploader's folder (an owner cannot move an object into another account's folder or bucket), magazine-assets and ad-creatives are not listable, avatars take images only and social-media refuses SVG (20261211030014; native proof tests/sql/storage-uploads-2026-12-10/run.sh).

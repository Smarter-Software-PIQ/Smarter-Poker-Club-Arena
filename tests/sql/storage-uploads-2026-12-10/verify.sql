-- Bucket settings after the migration: one row per check, ok = t.
SELECT 'avatars images only' AS check, allowed_mime_types = ARRAY['image/jpeg','image/png','image/webp','image/gif'] AS ok FROM storage.buckets WHERE id = 'avatars'
UNION ALL SELECT 'social-media refuses svg', NOT ('image/svg+xml' = ANY (allowed_mime_types)) AND 'text/vtt' = ANY (allowed_mime_types) FROM storage.buckets WHERE id = 'social-media'
UNION ALL SELECT 'messenger_media voice types, still private', allowed_mime_types @> ARRAY['audio/webm','audio/mp4','audio/aac','audio/ogg','audio/wav'] AND NOT public FROM storage.buckets WHERE id = 'messenger_media'
UNION ALL SELECT 'video buckets keep the 50 GB tier (World Hub CHECK 7)', bool_and(file_size_limit >= 53687091200) FROM storage.buckets WHERE id IN ('social-media','live-recordings','messenger_media','user-media','stories')
UNION ALL SELECT 'no bucket-wide upload policy', NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'storage' AND policyname = 'Authenticated upload to allowlisted buckets');

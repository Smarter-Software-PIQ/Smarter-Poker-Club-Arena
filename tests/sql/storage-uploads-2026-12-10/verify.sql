-- Bucket settings after the migration: one row per check, ok = t.
SELECT 'avatars images only' AS check, allowed_mime_types = ARRAY['image/jpeg','image/png','image/webp','image/gif'] AS ok FROM storage.buckets WHERE id = 'avatars'
UNION ALL SELECT 'social-media refuses svg', NOT ('image/svg+xml' = ANY (allowed_mime_types)) AND 'text/vtt' = ANY (allowed_mime_types) AND file_size_limit = 5368709120 FROM storage.buckets WHERE id = 'social-media'
UNION ALL SELECT 'messenger_media voice types and 25 MB', allowed_mime_types @> ARRAY['audio/webm','audio/mp4','audio/aac','audio/ogg','audio/wav'] AND file_size_limit = 26214400 AND NOT public FROM storage.buckets WHERE id = 'messenger_media'
UNION ALL SELECT 'stories 50 MB', file_size_limit = 52428800 FROM storage.buckets WHERE id = 'stories'
UNION ALL SELECT 'live-recordings 1 GB', file_size_limit = 1073741824 FROM storage.buckets WHERE id = 'live-recordings'
UNION ALL SELECT 'no bucket-wide upload policy', NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'storage' AND policyname = 'Authenticated upload to allowlisted buckets');

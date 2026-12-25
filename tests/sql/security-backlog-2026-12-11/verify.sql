-- After the install, as the service role's owner; rolled back. ok = t.
BEGIN;
SELECT 'bankroll-private is private, 25 MB, photos and PDF' AS check,
  NOT public AND file_size_limit = 26214400 AND allowed_mime_types @> ARRAY['image/jpeg','application/pdf'] AS ok
  FROM storage.buckets WHERE id = 'bankroll-private'
UNION ALL SELECT 'messenger_media takes phone video and HEIC, stays private',
  allowed_mime_types @> ARRAY['video/quicktime','image/heic','audio/webm'] AND NOT public
  AND (SELECT count(*) FROM unnest(allowed_mime_types) x WHERE x = 'video/quicktime') = 1
  FROM storage.buckets WHERE id = 'messenger_media'
UNION ALL SELECT 'commander_cashier row installed OFF', NOT enforce FROM public.staff_second_factor_policy WHERE scope = 'commander_cashier'
UNION ALL SELECT 'existing rows untouched', (SELECT enforce FROM public.staff_second_factor_policy WHERE scope = 'wh_platform_admin');
SELECT 'bbj set by the club owner', (public.fn_ca_set_club_bbj_enabled_as('a0000000-0000-4000-8000-000000000001', 'cc000000-0000-4000-8000-000000000001', true) ->> 'ok')::boolean;
SELECT 'bbj audit row names the owner, same transaction',
  EXISTS (SELECT 1 FROM public.audit_trail WHERE actor_id = 'a0000000-0000-4000-8000-000000000001' AND actor_role = 'owner'
          AND action = 'update_club_settings' AND after_state = '{"bbj_enabled": true}' AND before_state = '{"bbj_enabled": false}')
  AND (SELECT bbj_enabled FROM public.clubs WHERE id = 'cc000000-0000-4000-8000-000000000001');
SELECT 'bbj set by a platform god', (public.fn_ca_set_club_bbj_enabled_as('90000000-0000-4000-8000-000000000009', 'cc000000-0000-4000-8000-000000000001', false) ->> 'actor_role') = 'platform_admin';
SELECT 'invoices issued by a union owner', (public.fn_union_issue_weekly_invoices_as('a0000000-0000-4000-8000-000000000001', 'dd000000-0000-4000-8000-000000000001', NULL, NULL, true) ->> 'success')::boolean;
SELECT 'the issue is recorded with its actor (a later statement sees the same transaction)', EXISTS (SELECT 1 FROM public.audit_trail WHERE action = 'issue_union_invoices' AND actor_role = 'union_admin' AND target_id = 'dd000000-0000-4000-8000-000000000001');
ROLLBACK;
SELECT 'a missing actor is refused', t.raises('SELECT public.fn_ca_set_club_bbj_enabled_as(NULL, ''cc000000-0000-4000-8000-000000000001'', true)') = '22023';
SELECT 'an unknown actor is refused', t.raises('SELECT public.fn_union_issue_weekly_invoices_as(''eeeeeeee-0000-4000-8000-000000000000'', ''dd000000-0000-4000-8000-000000000001'', NULL, NULL, true)') = '22023';

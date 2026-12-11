/**
 * STORAGE UPLOADS STAY IN THE UPLOADER'S OWN FOLDER (2026-12-10, security
 * swarm lane W3-A).
 *
 * Storage policies are permissive (OR). One bucket-wide INSERT policy,
 * "Authenticated upload to allowlisted buckets", silently cancelled every
 * per-folder rule on avatars, live-recordings, social-media, stories, uploads
 * and user-media, and an owner-only UPDATE rule let any account rename its own
 * object into another account's folder or another bucket. magazine-assets and
 * ad-creatives could be LISTED by anyone. 20261211030014 drops the blanket
 * door, gives each bucket one folder-scoped INSERT rule, makes every UPDATE
 * rule ask the same folder rule of the new row, removes the listing policies
 * and tightens bucket MIME and size settings.
 *
 * Behaviour is proved on a real PostgreSQL by
 * tests/sql/storage-uploads-2026-12-10/run.sh (34 cases, before and after).
 * This law keeps a later migration from reopening the door.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

const DIR = resolve(process.cwd(), 'supabase/migrations');
const LAW = '20261211030014_storage_uploads_stay_in_the_uploaders_own_folder.sql';
const read = (f: string) => readFileSync(join(DIR, f), 'utf8');
const code = (sql: string) => sql.replace(/--[^\n]*/g, '');
const squash = (s: string) => s.replace(/\s+/g, ' ');
const later = () =>
  readdirSync(DIR)
    .filter((f) => /^\d{14}_.*\.sql$/.test(f) && f > LAW)
    .sort();

/** The text of one CREATE POLICY ... $p$ body in the law migration. */
function policy(sql: string, name: string): string {
  const quoted = name.includes(' ') ? `"${name}"` : name;
  const start = sql.indexOf(`CREATE POLICY ${quoted} ON storage.objects`);
  expect(start, name).toBeGreaterThan(-1);
  return sql.slice(start, sql.indexOf('$p$', start));
}

const UID = "(SELECT auth.uid())::text";

describe('storage uploads stay in their folder', () => {
  const sql = squash(code(read(LAW)));

  it('drops the bucket-wide upload door and the public listing policies', () => {
    expect(sql).toContain('DROP POLICY IF EXISTS "Authenticated upload to allowlisted buckets" ON storage.objects');
    expect(sql).not.toContain('CREATE POLICY "Authenticated upload to allowlisted buckets"');
    expect(sql).toContain('DROP POLICY IF EXISTS magazine_assets_public_read ON storage.objects');
    expect(sql).toContain('DROP POLICY IF EXISTS "ad creatives public read" ON storage.objects');
  });

  it('every rewritten INSERT rule names the uploader folder', () => {
    expect(policy(sql, 'social_media_upload_own')).toContain(`(storage.foldername(name))[2] = ${UID}`);
    expect(policy(sql, 'uploads_authenticated_insert')).toContain(`(storage.foldername(name))[2] = ${UID}`);
    const live = policy(sql, 'Broadcasters can upload recordings');
    expect(live).toContain(`(storage.foldername(name))[1] = ${UID}`);
    expect(live).toContain("(storage.foldername(name))[1] IN ('live-thumbnails', 'clips')");
    const logo = policy(sql, 'club logos authenticated insert');
    expect(logo).toContain(`name LIKE 'club-logos/' || ${UID} || '/%'`);
    expect(logo).toContain('public.fn_club_is_staff(');
  });

  it('an UPDATE cannot move an object out of its folder or bucket', () => {
    const own = policy(sql, 'authenticated_update_own_objects');
    expect(own).toMatch(/WITH CHECK \(owner = \(SELECT auth\.uid\(\)\) AND CASE bucket_id/);
    expect(own).toContain('ELSE false');
    for (const b of ['avatars', 'user-media', 'live-recordings', 'stories', 'social-media', 'uploads', 'messenger_media', 'club-assets']) {
      expect(own, b).toContain(`WHEN '${b}' THEN`);
    }
    expect(policy(sql, 'uploads_authenticated_update')).toContain(`(storage.foldername(name))[2] = ${UID}`);
    expect(policy(sql, 'club logos owner update')).toContain(`name LIKE 'club-logos/' || ${UID} || '/%'`);
  });

  it('tightens the user-writable bucket settings', () => {
    expect(sql).toContain("SET allowed_mime_types = ARRAY['image/jpeg', 'image/png', 'image/webp', 'image/gif'] WHERE id = 'avatars'");
    expect(sql).toContain("array_remove(allowed_mime_types, 'image/svg+xml')");
    expect(sql).toMatch(/'audio\/aac', 'audio\/ogg', 'audio\/wav'.*WHERE id = 'messenger_media'/);
    // World Hub build-safety-gate CHECK 7 holds the video buckets at 50 GB.
    expect(sql.split('BEGIN;')[1]).not.toContain('file_size_limit');
  });

  it('no later migration reopens a bucket-wide upload, a public listing or an owner-only move', () => {
    for (const f of later()) {
      const body = squash(code(read(f)));
      expect(body, f).not.toMatch(/CREATE POLICY "Authenticated upload to allowlisted buckets"/);
      expect(body, f).not.toMatch(
        /CREATE POLICY [^ ]+ ON storage\.objects FOR INSERT TO (authenticated|public|anon)[^$]*WITH CHECK \(\(?bucket_id = (ANY \(|'[a-z_-]+'(::text)?\)?\)?\$)/
      );
      expect(body, f).not.toMatch(
        /CREATE POLICY (magazine_assets_public_read|"ad creatives public read") ON storage\.objects/
      );
      expect(body, f).not.toMatch(
        /CREATE POLICY authenticated_update_own_objects ON storage\.objects[^$]*WITH CHECK \(owner = (\(SELECT )?auth\.uid\(\)\)?\)\$/
      );
      expect(body, f).not.toMatch(/UPDATE storage\.buckets SET allowed_mime_types = NULL WHERE id = 'avatars'/);
    }
  });

  it('the native proof ships beside it', () => {
    const run = readFileSync(resolve(process.cwd(), 'tests/sql/storage-uploads-2026-12-10/run.sh'), 'utf8');
    expect(run).toContain(LAW);
  });
});

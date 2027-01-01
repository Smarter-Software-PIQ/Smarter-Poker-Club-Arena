/**
 * A club's social page keeps a copy of the club's picture. Nothing changed it when
 * the owner replaced or removed the logo (January 1, 2027), so it named a deleted
 * file. Installs the real migration on a scratch PostgreSQL.
 */
import { spawnSync, execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const bin = [
  process.env.PG_BIN,
  '/opt/homebrew/opt/postgresql@17/bin',
  '/opt/homebrew/bin',
  '/usr/lib/postgresql/18/bin',
  '/usr/lib/postgresql/17/bin',
  '/usr/lib/postgresql/16/bin',
  '/usr/bin',
].find((dir) => dir && ['initdb', 'pg_ctl', 'psql'].every((n) => existsSync(`${dir}/${n}`)));
const migration = readdirSync('supabase/migrations').find((file) =>
  file.endsWith('_a_club_page_follows_its_club_picture.sql')
)!;
const env = { ...process.env, LC_ALL: 'C', LANG: 'C' };
for (const key of Object.keys(env)) if (key.startsWith('PG') && key !== 'PG_BIN') delete env[key];

let scratch = '';
const sql = (input: string) => {
  const run = spawnSync(
    `${bin}/psql`,
    ['-XqAt', '-v', 'ON_ERROR_STOP=1', '-h', scratch, '-U', 'postgres', '-d', 'postgres'],
    { input, encoding: 'utf8', env }
  );
  expect(run.status, run.stderr).toBe(0);
  return run.stdout.trim();
};
const CLUB = '00000000-0000-4000-8000-00000000000a';
const OTHER = '00000000-0000-4000-8000-00000000000b';
const OWNER = '00000000-0000-4000-8000-000000000001';

describe.skipIf(!bin)("a club page follows its club's picture", () => {
  beforeAll(() => {
    scratch = mkdtempSync(join(tmpdir(), 'cp-'));
    execFileSync(`${bin}/initdb`, ['-D', `${scratch}/d`, '-U', 'postgres', '--auth=trust'], {
      env,
    });
    execFileSync(
      `${bin}/pg_ctl`,
      [
        '-D',
        `${scratch}/d`,
        '-l',
        `${scratch}/log`,
        '-w',
        '-o',
        `-k ${scratch} -c listen_addresses=''`,
        'start',
      ],
      { env, stdio: 'ignore' }
    );
    sql(`
      CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
      CREATE SCHEMA smarter_private;
      CREATE TABLE public.clubs (id uuid PRIMARY KEY, owner_id uuid, name text, logo_url text, avatar_url text);
      CREATE TABLE public.social_pages (name text, avatar_url text, linked_entity_type text, linked_entity_id text);
      ALTER TABLE public.clubs ENABLE ROW LEVEL SECURITY;
      CREATE POLICY own ON public.clubs TO authenticated USING (owner_id = '${OWNER}');
      GRANT SELECT, UPDATE ON public.clubs TO authenticated;
      ${readFileSync(`supabase/migrations/${migration}`, 'utf8')}
    `);
  }, 60_000);
  afterAll(() => {
    if (!scratch) return;
    spawnSync(`${bin}/pg_ctl`, ['-D', `${scratch}/d`, '-m', 'immediate', 'stop'], { env });
    rmSync(scratch, { recursive: true, force: true });
  });

  const pages = (change: string) =>
    sql(`
      BEGIN;
      INSERT INTO clubs VALUES ('${CLUB}', '${OWNER}', 'A', '/old', '/old'), ('${OTHER}', '${OWNER}', 'B', '/old', '/old');
      INSERT INTO social_pages VALUES ('copy', '/old', 'club', '${CLUB}'), ('chosen', '/mine', 'club', '${CLUB}'),
        ('other club', '/old', 'club', '${OTHER}'), ('home game', '/old', 'home_group', '${CLUB}');
      SET LOCAL ROLE authenticated;
      ${change}
      RESET ROLE;
      SELECT string_agg(name || '=' || COALESCE(avatar_url, 'none'), ', ' ORDER BY name) FROM social_pages;
      ROLLBACK;
    `);
  const others = 'home game=/old, other club=/old';

  it('takes the new picture, as the owner saves it, and leaves one of its own choosing', () => {
    expect(
      pages(`UPDATE clubs SET logo_url = '/new', avatar_url = '/new' WHERE id = '${CLUB}';`)
    ).toBe(`chosen=/mine, copy=/new, ${others}`);
  });
  it('takes none when the picture is removed', () => {
    expect(pages(`UPDATE clubs SET logo_url = NULL, avatar_url = NULL WHERE id = '${CLUB}';`)).toBe(
      `chosen=/mine, copy=none, ${others}`
    );
  });
  it('is not touched by any other change to the club', () => {
    expect(pages(`UPDATE clubs SET name = 'Z', logo_url = '/old' WHERE id = '${CLUB}';`)).toBe(
      `chosen=/mine, copy=/old, ${others}`
    );
  });
});

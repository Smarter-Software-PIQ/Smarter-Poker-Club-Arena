import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import {
  SCRATCH_POSTGRES_PORT,
  scratchPostgresListenOptions,
  scratchPostgresSocket,
  showServerLogWhenStartFails,
} from '../helpers/scratchPostgres';
import { migrationTransactionShape } from '../../scripts/ci/migration-transaction-shape.mjs';
import { validateWindowMigration } from '../../scripts/ci/maintenance-window-migrations.mjs';
import { unbatchedHotTableBackfillFindings } from '../../scripts/ci/migration-unbatched-backfill-guard.mjs';
import { tableSizeAndLockFindings } from '../../scripts/ci/migration-table-size-and-lock-guard.mjs';

const ROOT = resolve(__dirname, '../..');
const MIGRATION_FILE = '20261225163300_clubs_reject_retired_animal_logo_crests.sql';
const MIGRATION_PATH = resolve(ROOT, 'supabase/migrations', MIGRATION_FILE);
const MIGRATION_SQL = readFileSync(MIGRATION_PATH, 'utf8');

const bin = [
  process.env.PG_BIN,
  '/opt/homebrew/opt/postgresql@17/bin',
  '/opt/homebrew/bin',
  '/usr/lib/postgresql/18/bin',
  '/usr/lib/postgresql/17/bin',
  '/usr/lib/postgresql/16/bin',
  '/usr/bin',
].find((dir) => dir && ['initdb', 'pg_ctl', 'psql'].every((name) => existsSync(`${dir}/${name}`)));

let scratch = '';
let socket = '';
let started = false;
let env: NodeJS.ProcessEnv = {};
const asRoot = typeof process.getuid === 'function' && process.getuid() === 0;
const serverUser = 'nobody';

function runCmd(cmd: string, args: string[], input?: string) {
  const isServerCmd = cmd === 'initdb' || cmd === 'pg_ctl';
  return asRoot && isServerCmd
    ? execFileSync('runuser', ['-u', serverUser, '--', `${bin}/${cmd}`, ...args], {
        cwd: scratch,
        env,
        input,
        encoding: 'utf8',
        stdio: ['pipe', 'pipe', 'pipe'],
      })
    : execFileSync(`${bin}/${cmd}`, args, {
        cwd: ROOT,
        env,
        input,
        encoding: 'utf8',
        stdio: ['pipe', 'pipe', 'pipe'],
      });
}

function psqlExec(sqlText: string) {
  const r = spawnSync(`${bin}/psql`, ['-X', '-v', 'ON_ERROR_STOP=1', '-At'], {
    cwd: ROOT,
    env,
    input: sqlText,
    encoding: 'utf8',
  });
  return {
    status: r.status ?? 1,
    stdout: (r.stdout ?? '').trim(),
    stderr: (r.stderr ?? '').trim(),
  };
}

function sql(text: string): string {
  const r = psqlExec(text);
  expect(r.status, r.stderr).toBe(0);
  return r.stdout;
}

beforeAll(() => {
  if (!bin) throw new Error('PostgreSQL binaries are required for clubs logo guard PG proof');
  scratch = mkdtempSync(resolve(tmpdir(), 'club-logo-guard-'));
  if (asRoot) chmodSync(scratch, 0o777);
  socket = scratchPostgresSocket();
  const data = resolve(scratch, 'data');
  env = {
    ...process.env,
    LC_ALL: 'C',
    LANG: 'C',
    PGHOST: socket,
    PGPORT: SCRATCH_POSTGRES_PORT,
    PGDATABASE: 'postgres',
    PGUSER: asRoot ? serverUser : process.env.USER || 'runner',
    PGSSLMODE: 'disable',
  };
  delete env.PGSERVICE;
  delete env.PGSERVICEFILE;

  runCmd('initdb', ['-D', data, '-A', 'trust', '--no-locale']);
  showServerLogWhenStartFails(resolve(scratch, 'postgres.log'), () =>
    runCmd('pg_ctl', [
      '-D',
      data,
      '-l',
      resolve(scratch, 'postgres.log'),
      '-o',
      scratchPostgresListenOptions(socket),
      '-w',
      'start',
    ])
  );
  started = true;

  sql(`
    CREATE ROLE anon;
    CREATE ROLE authenticated;
    CREATE ROLE service_role;

    CREATE TABLE public.clubs (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      name text NOT NULL,
      logo_url text,
      avatar_url text,
      card_image_url text
    );

    -- Seed pre-existing rows before installing the migration.
    INSERT INTO public.clubs (id, name, logo_url, avatar_url, card_image_url) VALUES
      ('00000000-0000-4000-8000-000000000001', 'Wolf Logo Only',
        '/club-logos/preset-09.webp', '/club-logos/preset-19.webp', 'https://cdn.example.com/cards/1.webp'),
      ('00000000-0000-4000-8000-000000000002', 'Knight Avatar Only',
        'https://cdn.example.com/custom-logo.png', 'https://cdn.example.com/club-logos/preset-15.JPEG?v=2#top', 'https://cdn.example.com/cards/2.webp'),
      ('00000000-0000-4000-8000-000000000003', 'Both Retired',
        'club-logos/preset-10.png', '  /club-logos/PRESET-14.WEBP  ', 'https://cdn.example.com/cards/3.webp'),
      ('00000000-0000-4000-8000-000000000004', 'Kept Crest Club',
        '/club-logos/preset-19.webp', '/club-logos/preset-13.webp', 'https://cdn.example.com/cards/4.webp');
  `);

  // Apply the migration verbatim.
  sql(MIGRATION_SQL);
}, 120_000);

afterAll(() => {
  if (started) {
    spawnSync(`${bin}/pg_ctl`, ['-D', resolve(scratch, 'data'), '-m', 'immediate', '-w', 'stop'], {
      env,
    });
  }
  if (scratch) rmSync(scratch, { recursive: true, force: true });
  if (socket) rmSync(socket, { recursive: true, force: true });
}, 60_000);

describe('clubs_reject_retired_animal_logo_crests migration', () => {
  it('satisfies transaction shape, maintenance window validation, and @live-proof queries', () => {
    const shape = migrationTransactionShape(MIGRATION_FILE, MIGRATION_SQL);
    expect(shape.ok ? 'ok' : shape.reason).toBe('ok');
    expect(validateWindowMigration(MIGRATION_FILE, MIGRATION_SQL)).toBe(true);
    expect(unbatchedHotTableBackfillFindings(MIGRATION_SQL).findings).toEqual([]);
    expect(tableSizeAndLockFindings(MIGRATION_FILE, MIGRATION_SQL)).toEqual([]);

    const liveProofs = MIGRATION_SQL.split('\n')
      .filter((line) => line.startsWith('-- @live-proof:'))
      .map((line) => line.replace(/^-- @live-proof:\s*/, '').trim());
    expect(liveProofs.length).toBeGreaterThanOrEqual(2);
    for (const expr of liveProofs) {
      expect(sql(`SELECT (${expr})::text`), expr).toBe('true');
    }

    expect(
      sql(
        "SELECT has_function_privilege('anon', 'public.fn_clubs_reject_retired_animal_logo_crests()', 'EXECUTE')"
      )
    ).toBe('f');
    expect(
      sql(
        "SELECT has_function_privilege('authenticated', 'public.fn_clubs_reject_retired_animal_logo_crests()', 'EXECUTE')"
      )
    ).toBe('f');
  });

  it('clears pre-existing retired animal crests and nulls card_image_url on matched rows only', () => {
    const row1 = sql(
      "SELECT COALESCE(logo_url, '<NULL>') || '|' || COALESCE(avatar_url, '<NULL>') || '|' || COALESCE(card_image_url, '<NULL>') FROM public.clubs WHERE id = '00000000-0000-4000-8000-000000000001'"
    );
    expect(row1).toBe('<NULL>|/club-logos/preset-19.webp|<NULL>');

    const row2 = sql(
      "SELECT COALESCE(logo_url, '<NULL>') || '|' || COALESCE(avatar_url, '<NULL>') || '|' || COALESCE(card_image_url, '<NULL>') FROM public.clubs WHERE id = '00000000-0000-4000-8000-000000000002'"
    );
    expect(row2).toBe('https://cdn.example.com/custom-logo.png|<NULL>|<NULL>');

    const row3 = sql(
      "SELECT COALESCE(logo_url, '<NULL>') || '|' || COALESCE(avatar_url, '<NULL>') || '|' || COALESCE(card_image_url, '<NULL>') FROM public.clubs WHERE id = '00000000-0000-4000-8000-000000000003'"
    );
    expect(row3).toBe('<NULL>|<NULL>|<NULL>');

    const row4 = sql(
      "SELECT COALESCE(logo_url, '<NULL>') || '|' || COALESCE(avatar_url, '<NULL>') || '|' || COALESCE(card_image_url, '<NULL>') FROM public.clubs WHERE id = '00000000-0000-4000-8000-000000000004'"
    );
    expect(row4).toBe(
      '/club-logos/preset-19.webp|/club-logos/preset-13.webp|https://cdn.example.com/cards/4.webp'
    );
  });

  const retiredCases = [
    '/club-logos/preset-09.webp',
    'club-logos/preset-9.webp',
    '/club-logos/preset-10.png',
    'https://cdn.smarter.poker/club-logos/preset-11.jpg?v=3',
    '/club-logos/preset-12.jpeg#crest',
    'https://cdn.smarter.poker/assets/club-logos/PRESET-14.WEBP?bust=1#top',
    '  /club-logos/Preset-15.JpEg  ',
  ];

  it.each(retiredCases)('rejects INSERT with retired crest %s in logo_url or avatar_url', (url) => {
    const escaped = url.replaceAll("'", "''");
    const insLogo = psqlExec(
      `INSERT INTO public.clubs (name, logo_url) VALUES ('Bad Logo', '${escaped}');`
    );
    expect(insLogo.status).not.toBe(0);
    expect(insLogo.stderr).toContain(
      'retired animal club logo crest is not permitted in clubs.logo_url'
    );

    const insAvatar = psqlExec(
      `INSERT INTO public.clubs (name, avatar_url) VALUES ('Bad Avatar', '${escaped}');`
    );
    expect(insAvatar.status).not.toBe(0);
    expect(insAvatar.stderr).toContain(
      'retired animal club logo crest is not permitted in clubs.avatar_url'
    );
  });

  it.each(retiredCases)('rejects UPDATE with retired crest %s in logo_url or avatar_url', (url) => {
    const escaped = url.replaceAll("'", "''");
    const updLogo = psqlExec(
      `UPDATE public.clubs SET logo_url = '${escaped}' WHERE id = '00000000-0000-4000-8000-000000000004';`
    );
    expect(updLogo.status).not.toBe(0);
    expect(updLogo.stderr).toContain(
      'retired animal club logo crest is not permitted in clubs.logo_url'
    );

    const updAvatar = psqlExec(
      `UPDATE public.clubs SET avatar_url = '${escaped}' WHERE id = '00000000-0000-4000-8000-000000000004';`
    );
    expect(updAvatar.status).not.toBe(0);
    expect(updAvatar.stderr).toContain(
      'retired animal club logo crest is not permitted in clubs.avatar_url'
    );
  });

  it('allows kept presets, custom uploaded URLs, NULLs, and unrelated column updates', () => {
    const allowedCases = [
      '/club-logos/preset-01.webp',
      '/club-logos/preset-08.webp',
      '/club-logos/preset-13.webp',
      '/club-logos/preset-16.webp',
      '/club-logos/preset-19.webp?v=2',
      'https://kuklfnapbkmacvwxktbh.supabase.co/storage/v1/object/public/club-assets/custom/my-club.webp',
      '/hub/club-arena/images/kings-club-logo.png',
    ];

    for (const url of allowedCases) {
      const escaped = url.replaceAll("'", "''");
      sql(
        `INSERT INTO public.clubs (name, logo_url, avatar_url) VALUES ('Allowed Club', '${escaped}', '${escaped}');`
      );
    }

    sql(
      "UPDATE public.clubs SET logo_url = '/club-logos/preset-19.webp', avatar_url = NULL WHERE id = '00000000-0000-4000-8000-000000000001';"
    );
    sql(
      "UPDATE public.clubs SET name = 'Renamed Kept Club' WHERE id = '00000000-0000-4000-8000-000000000004';"
    );
    expect(
      sql("SELECT name FROM public.clubs WHERE id = '00000000-0000-4000-8000-000000000004'")
    ).toBe('Renamed Kept Club');
  });
});

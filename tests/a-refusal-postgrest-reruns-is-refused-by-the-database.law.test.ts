/**
 * A REFUSAL POSTGREST RERUNS IS REFUSED BY THE DATABASE (2026-12-18).
 *
 * October's law (postgrest-never-reruns-a-refusal) reads Club Arena migrations.
 * Club Commander and World Hub install into the same database, so nine of
 * their functions brought custom 40001 raises back and one stale clock change
 * was rerun 85,553 times in a day. The guard now lives in the database. This
 * runs the guard's own SQL on a real PostgreSQL.
 * docs/changelog/2026-12-18-a-refusal-postgrest-reruns-is-refused-by-the-database.md
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const FILE =
  'supabase/migrations/20261219000256_a_refusal_postgrest_reruns_is_refused_by_the_database.sql';
const migration = readFileSync(FILE, 'utf8');
const guard = migration.slice(
  migration.indexOf('CREATE FUNCTION smarter_private.fn_ca_raises_rerun_code'),
  migration.indexOf('COMMIT;')
);

const bin = [
  process.env.PG_BIN,
  process.env.PG17_BINDIR,
  '/opt/homebrew/opt/postgresql@17/bin',
  '/usr/lib/postgresql/18/bin',
  '/usr/lib/postgresql/17/bin',
  '/usr/lib/postgresql/16/bin',
].find((dir) => dir && ['initdb', 'pg_ctl', 'psql'].every((n) => existsSync(`${dir}/${n}`)));

let scratch = '';
let started = false;
const env: NodeJS.ProcessEnv = { ...process.env, LC_ALL: 'C', LANG: 'C' };
for (const k of Object.keys(env)) if (k.startsWith('PG')) delete env[k];

function psql(sql: string) {
  const r = spawnSync(
    `${bin}/psql`,
    [
      '-h',
      join(scratch, 's'),
      '-U',
      'postgres',
      '-d',
      'postgres',
      '-XqAt',
      '-v',
      'ON_ERROR_STOP=1',
    ],
    { input: sql, encoding: 'utf8', env }
  );
  return { ok: r.status === 0, out: (r.stdout || '').trim(), err: r.stderr || '' };
}

const fn = (name: string, body: string, replace = '') =>
  `CREATE ${replace} FUNCTION ${name} RETURNS void LANGUAGE plpgsql AS $x$ BEGIN ${body} END $x$;`;

beforeAll(() => {
  if (!bin) throw new Error('PostgreSQL is required: this proof is never skipped');
  scratch = mkdtempSync(join(process.env.PG_SCRATCH_PARENT || tmpdir(), 'rerun-'));
  mkdirSync(join(scratch, 's'));
  execFileSync(`${bin}/initdb`, ['-D', join(scratch, 'd'), '-A', 'trust', '-U', 'postgres'], {
    env,
    stdio: 'pipe',
  });
  execFileSync(
    `${bin}/pg_ctl`,
    [
      '-D',
      join(scratch, 'd'),
      '-l',
      join(scratch, 'log'),
      '-w',
      '-o',
      `-c listen_addresses='' -c unix_socket_directories=${join(scratch, 's')}`,
      'start',
    ],
    { env, stdio: 'pipe' }
  );
  started = true;
  const setup = psql(
    `CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
     CREATE SCHEMA smarter_private; BEGIN; ${guard} COMMIT;`
  );
  expect(setup.err).toBe('');
}, 90_000);

afterAll(() => {
  if (started)
    spawnSync(`${bin}/pg_ctl`, ['-D', join(scratch, 'd'), '-m', 'immediate', 'stop'], { env });
  if (scratch) rmSync(scratch, { recursive: true, force: true });
});

describe('a refusal postgrest reruns is refused by the database', () => {
  it.each([
    ["RAISE EXCEPTION 'x' USING ERRCODE = '40001';"],
    ["RAISE EXCEPTION 'x' USING ERRCODE='serialization_failure';"],
    ["RAISE SQLSTATE '40001';"],
    ['RAISE serialization_failure;'],
  ])('refuses a function that says %s', (body) => {
    for (const schema of ['public', 'smarter_private']) {
      const r = psql(fn(`${schema}.f_new()`, body));
      expect(r.ok).toBe(false);
      expect(r.err).toContain('POSTGREST_RERUN_REFUSED');
      expect(r.err).toContain('PT409');
    }
  });

  it('refuses it when a good function is replaced by a bad one, and keeps the good one', () => {
    expect(psql(fn('public.f_good()', "RAISE EXCEPTION 'x' USING ERRCODE = 'PT409';")).ok).toBe(
      true
    );
    const bad = psql(
      fn('public.f_good()', "RAISE EXCEPTION 'x' USING ERRCODE = '40001';", 'OR REPLACE')
    );
    expect(bad.ok).toBe(false);
    expect(psql("SELECT prosrc LIKE '%PT409%' FROM pg_proc WHERE proname='f_good'").out).toBe('t');
  });

  it('lets a function catch or classify the code, and lets a reviewed one raise it', () => {
    for (const sql of [
      fn('public.f_catch()', 'NULL; EXCEPTION WHEN serialization_failure THEN NULL;'),
      fn('public.f_list()', "IF SQLSTATE IN ('40001','40P01') THEN NULL; END IF;"),
      fn('public.fn_union_pnl_original_frame()', "RAISE EXCEPTION 'x' USING ERRCODE='40001';"),
    ])
      expect(psql(sql).err).toBe('');
    // The exception is for that exact function, not for its name.
    expect(
      psql(
        fn(
          'public.fn_union_pnl_original_frame(a int)',
          "RAISE EXCEPTION 'x' USING ERRCODE='40001';"
        )
      ).ok
    ).toBe(false);
  });

  it('keeps exactly the nine functions October reviewed', () => {
    const inventory = JSON.parse(
      readFileSync('tests/fixtures/postgrest-never-reruns-a-refusal/inventory.json', 'utf8')
    ) as { sites: Array<{ signature: string; decision: string }> };
    const reviewed = [
      ...new Set(
        inventory.sites.filter((s) => s.decision === 'keep_40001').map((s) => s.signature)
      ),
    ].sort();
    const list = migration.slice(
      migration.indexOf('unnest(ARRAY['),
      migration.indexOf(']) AS kept(signature)')
    );
    expect([...list.matchAll(/'(public\.[^']+)'/g)].map((m) => m[1]).sort()).toEqual(reviewed);
  });

  it('no later migration drops or disables the guard', async () => {
    const { readdirSync } = await import('node:fs');
    const later = readdirSync('supabase/migrations').filter(
      (f) => f.endsWith('.sql') && f > FILE.split('/').pop()!
    );
    expect(
      later.filter((f) =>
        /(?:DROP|ALTER)\s+EVENT\s+TRIGGER\s+(?:IF\s+EXISTS\s+)?ca_postgrest_rerun_refused/i.test(
          readFileSync(`supabase/migrations/${f}`, 'utf8')
        )
      )
    ).toEqual([]);
  });
});

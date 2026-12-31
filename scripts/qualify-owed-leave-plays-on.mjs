// 2026-11-14: an owed leave alone at its table plays on in its game
// (migration 20261231092300). Throwaway PostgreSQL cluster built from the
// lightning-blind-off fixture (installed production images, hash checked) with
// 20261109224717 and 20261113225904 applied, as production has them. BEFORE the
// migration there is no door, so the engine's only answer for a held leave alone
// at its table is the per-table waiver; AFTER it the door's answers (keep while
// a compatible Main deals, the bounds, the refusals, the record and its access)
// are proved. The move itself is production's fn_cash_seat_move_execute and is
// not simulated here; dealing the owed hands is the existing blind-off path.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { original, root } from './qualification/stable-admin-floor/fixture.mjs';

const fixture = path.join(root, 'scripts/qualification/lightning-blind-off');
const here = path.join(root, 'scripts/qualification/owed-leave-plays-on');
const door =
  'supabase/migrations/20261113225904_a_lightning_leave_that_owes_hands_returns_the_seat_to_the_po.sql';
const prior = 'supabase/migrations/20261109224717_a_lightning_blind_off_always_completes.sql';
const migration =
  'supabase/migrations/20261231092300_an_owed_leave_alone_at_its_table_plays_on_in_its_own_game.sql';
const pg = process.env.PG_BIN || '/usr/lib/postgresql/17/bin';
const base = process.env.TMPDIR || os.tmpdir();
const dir = fs.mkdtempSync(path.join(base, 'owed-leave-plays-on-'));
const port = String(45000 + Math.floor(Math.random() * 15000));
let identity = {};
let user = process.env.USER || 'postgres';
if (process.getuid?.() === 0) {
  const id = (flag) =>
    Number(spawnSync('id', [flag, 'postgres'], { encoding: 'utf8' }).stdout.trim());
  identity = { uid: id('-u'), gid: id('-g') };
  user = 'postgres';
  fs.chownSync(dir, identity.uid, identity.gid);
}
function run(bin, argv, options = {}) {
  const result = spawnSync(path.join(pg, bin), argv, { encoding: 'utf8', ...identity, ...options });
  if (result.status !== 0) throw Error(`${bin} failed: ${result.stderr || result.stdout}`);
  return result.stdout;
}
const psql = (db, extra = []) => [
  '-h',
  dir,
  '-p',
  port,
  '-U',
  user,
  '-d',
  db,
  '-v',
  'ON_ERROR_STOP=1',
  '-q',
  ...extra,
];
const query = (db, sql, extra) => run('psql', psql(db, extra), { input: sql });
const readFixture = (file) => fs.readFileSync(path.join(fixture, file), 'utf8');
const readRepo = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const manifest = JSON.parse(readFixture('manifest.json'));
const migrations = fs.readdirSync(path.join(root, 'supabase/migrations'));
const fromRepository = manifest.fromRepository
  .map(([version, name]) => {
    const file = migrations.find((m) => m.startsWith(version));
    if (!file) throw Error(`Migration ${version} absent`);
    return original(`supabase/migrations/${file}`, name);
  })
  .join('\n');
const clubPatch = /DO \$patch\$[\s\S]*?END \$patch\$;/.exec(
  readRepo(`supabase/migrations/${migrations.find((m) => m.startsWith('20261107040516'))}`)
)?.[0];
if (!clubPatch) throw Error('20261107040516 patch block absent');
function build(db) {
  run('createdb', ['-h', dir, '-p', port, '-U', user, db]);
  query(
    db,
    `DO $$ BEGIN IF current_setting('server_version_num')::int NOT BETWEEN 160000 AND 179999 OR inet_server_addr() IS NOT NULL OR EXISTS (SELECT 1 FROM pg_class WHERE relnamespace = 'public'::regnamespace) THEN RAISE EXCEPTION 'fresh isolated PostgreSQL 16 or 17 only'; END IF; END $$;`
  );
  query(db, readFixture('schema.sql'));
  // The one column this door writes that the blind-off fixture did not need.
  query(db, "ALTER TABLE table_seats ADD COLUMN status text DEFAULT 'active';");
  // What this door reads that the blind-off fixture did not model: the table's
  // own game fields and chair count, and the game's move capability. The
  // Classic predicate is production's contract (template 'classic' never moves).
  query(
    db,
    "ALTER TABLE tables ADD COLUMN role text DEFAULT 'main', ADD COLUMN main_index integer, ADD COLUMN game_variant text DEFAULT 'nlh', ADD COLUMN small_blind numeric DEFAULT 0.25, " +
      'ADD COLUMN big_blind numeric DEFAULT 0.5, ADD COLUMN max_players integer DEFAULT 6; ' +
      "ALTER TABLE cash_games ADD COLUMN must_move boolean DEFAULT true, ADD COLUMN template_name text DEFAULT 'madness', " +
      "ADD COLUMN ruleset_snapshot jsonb DEFAULT '{}'::jsonb; " +
      'CREATE FUNCTION fn_cash_game_never_moves_players(p_template text, p_rules jsonb) RETURNS boolean ' +
      "LANGUAGE sql IMMUTABLE AS $$SELECT coalesce(lower(p_template), '') = 'classic'$$; " +
      'ALTER TABLE cash_games ADD COLUMN handedness integer DEFAULT 6; ' +
      // Production's census row shape (20260905030000); the census itself is
      // modelled from the seats plus a test table of holds, as open_unreserved
      // is seats not held by a seated player or a hold.
      'CREATE TYPE cash_cluster_census_row AS (id uuid, role text, main_index integer, lifecycle text, status text, ' +
      'created_at timestamptz, max_players integer, seated integer, reserved integer, open_unreserved integer, breaking boolean); ' +
      'CREATE TABLE sim_holds(table_id uuid, n integer); ' +
      'CREATE FUNCTION fn_cash_cluster_census(p_game_id uuid, p_now timestamptz DEFAULT clock_timestamp()) ' +
      'RETURNS cash_cluster_census_row[] LANGUAGE sql STABLE AS $$ SELECT coalesce(array_agg(ROW(t.id, t.role, NULL::int, ' +
      't.lifecycle, NULL::text, NULL::timestamptz, t.max_players, x.seated, x.reserved, ' +
      'greatest(0, t.max_players - x.seated - x.reserved), t.lifecycle = $b$breaking$b$)::cash_cluster_census_row), ' +
      "'{}') FROM tables t CROSS JOIN LATERAL (SELECT (SELECT count(*)::int FROM table_seats s WHERE s.table_id = t.id " +
      'AND s.left_at IS NULL) AS seated, coalesce((SELECT sum(h.n)::int FROM sim_holds h WHERE h.table_id = t.id), 0) ' +
      'AS reserved) x WHERE t.cluster_id = p_game_id $$;'
  );
  query(
    db,
    'SET check_function_bodies = off;\n' +
      fromRepository +
      '\n' +
      readFixture('installed-production.sql')
  );
  query(db, clubPatch);
  for (const [sig, md5] of Object.entries(manifest.installed)) {
    const got = query(db, `SELECT md5(pg_get_functiondef('${sig}'::regprocedure));`, [
      '-At',
    ]).trim();
    if (got !== md5) throw Error(`Fixture image of ${sig} is ${got}, production was ${md5}`);
  }
  query(db, readFixture('sim.sql'));
  query(db, readRepo(prior));
  query(db, readRepo(door));
}
let started = false;
try {
  run('initdb', ['-D', path.join(dir, 'data'), '-A', 'trust', '--no-locale', '-U', user]);
  run('pg_ctl', [
    '-D',
    path.join(dir, 'data'),
    '-l',
    path.join(dir, 'postgres.log'),
    '-o',
    `-k ${dir} -p ${port} -c listen_addresses='' -c shared_memory_type=mmap`,
    '-w',
    'start',
  ]);
  started = true;
  run('psql', psql('postgres'), {
    input: 'CREATE ROLE service_role; CREATE ROLE authenticated; CREATE ROLE anon;',
  });
  const behavior = fs.readFileSync(path.join(here, 'behavior.sql'), 'utf8');

  build('before');
  const before = query('before', behavior, ['-v', 'mode=before', '-v', 'after=false']);
  console.log(before);
  if (!before.includes('Q0 WAIVER REPRODUCED'))
    throw Error('Q0 did not reproduce before the migration');

  build('after');
  // The migration probes its own door, which only the engine may open. This
  // fixture reads the engine's identity from a setting.
  query(
    'after',
    `CREATE TABLE IF NOT EXISTS public.ca_money_rpc_registry (
       proname text PRIMARY KEY, status text NOT NULL, notes text,
       added_at timestamptz NOT NULL DEFAULT now());`
  );
  query('after', `SET test.engine = 'true';\n${readRepo(migration)}`);
  const after = query('after', behavior, ['-v', 'mode=after', '-v', 'after=true']);
  console.log(after);
  for (const s of ['Q1 PLAYS ON', 'Q2-Q10 PASS'])
    if (!after.includes(s)) throw Error(`${s} missing after the migration`);
  if (
    !before.includes('OWED_LEAVE_PLAYS_ON_POSTGRES_PASS before') ||
    !after.includes('OWED_LEAVE_PLAYS_ON_POSTGRES_PASS after')
  )
    throw Error('Behavior did not run to its end');
  console.log('OWED_LEAVE_PLAYS_ON_QUALIFIED: waiver reproduced before, play-on proved after');
} finally {
  if (started) run('pg_ctl', ['-D', path.join(dir, 'data'), '-m', 'immediate', '-w', 'stop']);
  fs.rmSync(dir, { recursive: true, force: true });
}

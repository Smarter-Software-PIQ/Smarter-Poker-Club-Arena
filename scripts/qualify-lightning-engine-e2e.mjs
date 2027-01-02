// Real ServerTableEngine + LightningRegistry + LightningPresenceReporter <-> PostgreSQL 17 E2E proof.
// Boots an isolated throwaway PostgreSQL 17 cluster with the real Lightning + Hit-and-Run +
// occupancy-bound cashout schema/migrations (ZERO mocked SQL RPCs), then executes
// server/src/lightning/LightningEvictionEndToEndPg17.test.ts against that live PG 17 socket.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { original, root } from './qualification/stable-admin-floor/fixture.mjs';

const blindOffDir = path.join(root, 'scripts/qualification/lightning-blind-off');
const migrationsDir = path.join(root, 'supabase/migrations');
const migrations = fs.readdirSync(migrationsDir);

function resolvePgBin() {
  if (process.env.PG_BIN) return process.env.PG_BIN;
  for (const candidate of [
    '/usr/lib/postgresql/17/bin',
    '/opt/homebrew/opt/postgresql@17/bin',
    '/opt/homebrew/bin',
  ]) {
    if (
      fs.existsSync(path.join(candidate, 'initdb')) &&
      fs.existsSync(path.join(candidate, 'pg_ctl'))
    ) {
      return candidate;
    }
  }
  throw new Error('PostgreSQL 17 binaries not found; set PG_BIN');
}

const pg = resolvePgBin();
const base = process.env.TMPDIR || os.tmpdir();
const dir = fs.mkdtempSync(path.join(base, 'lg-e2e-'));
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
  if (result.status !== 0) {
    throw new Error(`${bin} failed (exit ${result.status}): ${result.stderr || result.stdout}`);
  }
  return result.stdout;
}

const psqlArgs = (db, extra = []) => [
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
const query = (db, sql, extra = []) => run('psql', psqlArgs(db, extra), { input: sql });
const readBlindOff = (file) => fs.readFileSync(path.join(blindOffDir, file), 'utf8');
const migrationText = (version) => {
  const file = migrations.find((name) => name.startsWith(version));
  if (!file) throw new Error(`Migration ${version} absent`);
  return fs.readFileSync(path.join(migrationsDir, file), 'utf8');
};
const migrationPath = (version) => {
  const file = migrations.find((name) => name.startsWith(version));
  if (!file) throw new Error(`Migration ${version} absent`);
  return `supabase/migrations/${file}`;
};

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

  run('psql', psqlArgs('postgres'), {
    input: 'CREATE ROLE service_role; CREATE ROLE authenticated; CREATE ROLE anon;',
  });

  const db = 'e2e';
  run('createdb', ['-h', dir, '-p', port, '-U', user, db]);

  // 1. Load real Lightning blind-off schema + installed production functions + triggers.
  const manifest = JSON.parse(readBlindOff('manifest.json'));
  const fromRepository = manifest.fromRepository
    .map(([version, name]) => original(migrationPath(version), name))
    .join('\n');
  const clubPatch = /DO \$patch\$[\s\S]*?END \$patch\$;/.exec(migrationText('20261107040516'))?.[0];
  if (!clubPatch) throw new Error('20261107040516 patch block absent');

  query(db, readBlindOff('schema.sql'));
  query(
    db,
    'SET check_function_bodies = off;\n' +
      fromRepository +
      '\n' +
      readBlindOff('installed-production.sql')
  );
  query(db, clubPatch);
  query(db, readBlindOff('sim.sql'));

  // 2. Apply real Lightning blind-off, room departure, sit-out, and eviction-hardening migrations.
  query(db, migrationText('20261109224717'));
  const stopAcl = migrationText('20261008111425')
    .split('\n')
    .filter((line) =>
      /^(REVOKE|GRANT).* ON FUNCTION public\.fn_lightning_stop_playing\(uuid\)/.test(line)
    );
  query(db, stopAcl.join('\n'));
  query(db, migrationText('20261112203847'));
  query(db, original(migrationPath('20261001154813'), 'fn_lightning_my_session'));
  for (const version of ['20261001201216', '20261001222856']) {
    const block = /DO \$sub_session\$[\s\S]*?END\s+\$sub_session\$;/.exec(migrationText(version));
    if (!block) throw new Error(`Session-owner patch absent in ${version}`);
    query(db, block[0]);
  }
  query(
    db,
    `
    ALTER TABLE public.tables ADD COLUMN IF NOT EXISTS current_players integer DEFAULT 0;
    ALTER TABLE public.tables ADD COLUMN IF NOT EXISTS union_id uuid;
    ALTER TABLE public.clubs ADD COLUMN IF NOT EXISTS asset text DEFAULT 'chips';
    ALTER TABLE public.clubs ADD COLUMN IF NOT EXISTS is_platform boolean DEFAULT false;
    ALTER TABLE public.clubs ADD COLUMN IF NOT EXISTS union_id uuid;
    ALTER TABLE public.table_seats ADD COLUMN IF NOT EXISTS status text DEFAULT 'active';
    ALTER TABLE public.table_seats ADD COLUMN IF NOT EXISTS club_id uuid;
    ALTER TABLE public.seat_departure_requests ADD PRIMARY KEY (occupancy_id);
    CREATE TABLE IF NOT EXISTS public.tournaments(id uuid PRIMARY KEY);
    CREATE TABLE IF NOT EXISTS public.anti_cheat_events(
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      event_type text NOT NULL,
      player_id uuid,
      club_id uuid,
      table_id uuid,
      details jsonb,
      triggered_by text,
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS public.club_members(
      user_id uuid,
      club_id uuid,
      role text DEFAULT 'member',
      chip_balance numeric,
      updated_at timestamptz,
      status text DEFAULT 'active',
      PRIMARY KEY (user_id, club_id)
    );
    CREATE TABLE IF NOT EXISTS public.wallets(
      user_id uuid,
      wallet_type text,
      balance numeric,
      locked_balance numeric,
      updated_at timestamptz,
      UNIQUE(user_id, wallet_type)
    );
    CREATE TABLE IF NOT EXISTS public.wallet_transactions(
      user_id uuid,
      wallet_type text,
      type text,
      amount numeric,
      category text,
      description text,
      table_id uuid,
      balance_after numeric
    );
    CREATE TABLE IF NOT EXISTS public.chip_transactions(
      club_id uuid,
      to_user_id uuid,
      amount numeric,
      transaction_type text,
      notes text,
      table_id uuid,
      metadata jsonb
    );
    CREATE TABLE IF NOT EXISTS public.wallet_credit_idempotency(
      key text PRIMARY KEY,
      user_id uuid,
      amount numeric
    );
    CREATE TABLE IF NOT EXISTS public.session_closes(
      user_id uuid,
      table_id uuid,
      stack numeric,
      reason text
    );
    CREATE FUNCTION public.fn_player_home_club(uuid, uuid) RETURNS uuid LANGUAGE sql AS $$SELECT NULL::uuid$$;
    CREATE FUNCTION public.fn_ensure_club_wallet(uuid, uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
      SELECT EXISTS(SELECT 1 FROM public.club_members WHERE user_id = $1 AND club_id = $2 AND status IN ('active', 'approved'))
    $$;
    CREATE FUNCTION public.fn_offer_open_seat(p_table_id uuid) RETURNS jsonb LANGUAGE sql AS $$
      SELECT '{"ok":false,"reason":"nobody_waiting"}'::jsonb
    $$;
    CREATE FUNCTION public.fn_cash_session_close(p_u uuid, p_t uuid, p_s numeric, p_r text) RETURNS void LANGUAGE plpgsql AS $$
    BEGIN
      UPDATE public.cash_player_session
         SET closed_at = COALESCE(closed_at, clock_timestamp())
       WHERE player_id = p_u AND table_id = p_t AND closed_at IS NULL;
      INSERT INTO public.session_closes(user_id, table_id, stack, reason)
      VALUES (p_u, p_t, p_s, p_r);
    END
    $$;
  `
  );

  // Real credit + occupancy-bound cashout functions & receipt table from repo migrations/fixtures.
  query(
    db,
    fs.readFileSync(path.join(root, 'scripts/dev/fixtures/departure-credit-function.sql'), 'utf8')
  );
  const depSql = migrationText('20260908220604');
  const receiptTable =
    /CREATE TABLE IF NOT EXISTS public\.seat_cashout_receipts \([\s\S]*?\n\);/.exec(depSql);
  if (!receiptTable) throw new Error('seat_cashout_receipts DDL missing');
  query(db, receiptTable[0]);
  query(
    db,
    [
      original(migrationPath('20260908220604'), 'atomic_seat_cashout_locked'),
      original(migrationPath('20260908220604'), 'fn_request_seat_departure'),
      original(migrationPath('20260908220604'), 'fn_cashout_seat_occupancy'),
      original(migrationPath('20260908220604'), 'fn_get_seat_cashout_receipt'),
    ].join('\n')
  );
  query(db, migrationText('20260909040806'));
  query(db, migrationText('20260909072021'));

  query(db, migrationText('20261114220925'));
  query(db, migrationText('20261114222043'));
  query(db, migrationText('20261115151713'));
  // The sit-out takes its table before its seat, as production has since November 23. Without it this database held the
  // body before that fix, and a sit-out still being saved deadlocked with the blind-off that follows it (2027-01-02).
  query(db, "SELECT set_config('test.engine', 'true', false);\n" + migrationText('20261123024034'));
  query(
    db,
    'ALTER TABLE public.cash_player_session ADD COLUMN IF NOT EXISTS hr_big_win_required integer NOT NULL DEFAULT 0, ADD COLUMN IF NOT EXISTS hr_big_win_played integer NOT NULL DEFAULT 0;'
  );
  query(db, original(migrationPath('20261111174148'), 'fn_lightning_blind_off_waive'));
  query(
    db,
    'REVOKE ALL ON FUNCTION public.fn_lightning_blind_off_waive(uuid, uuid, uuid, text) FROM PUBLIC, anon, authenticated; GRANT EXECUTE ON FUNCTION public.fn_lightning_blind_off_waive(uuid, uuid, uuid, text) TO service_role;'
  );
  query(db, "SELECT set_config('test.engine', 'true', false);\n" + migrationText('20261212214541'));

  // 2b. Apply Wave 1 (20261213053925) schema, exact pre-images, ACLs, and migration verbatim,
  //     then verify every @live-proof post-image MD5 predicate before booting the Engine suite.
  query(db, readBlindOff('wave1-schema.sql'));
  query(db, 'SET check_function_bodies = off;\n' + readBlindOff('wave1-preimages.sql'));
  query(
    db,
    `
    REVOKE ALL ON FUNCTION public.fn_lightning_player_legality(uuid,timestamp with time zone,uuid[],jsonb) FROM PUBLIC, anon, authenticated;
    GRANT EXECUTE ON FUNCTION public.fn_lightning_player_legality(uuid,timestamp with time zone,uuid[],jsonb) TO service_role;
    REVOKE ALL ON FUNCTION public.fn_lightning_form_hand(uuid,uuid[],smallint,smallint,uuid,interval,interval,timestamp with time zone,text,uuid,jsonb) FROM PUBLIC, anon, authenticated;
    GRANT EXECUTE ON FUNCTION public.fn_lightning_form_hand(uuid,uuid[],smallint,smallint,uuid,interval,interval,timestamp with time zone,text,uuid,jsonb) TO service_role;
    REVOKE ALL ON FUNCTION public.fn_lightning_instance_begin_dealing(uuid,interval,timestamp with time zone) FROM PUBLIC, anon, authenticated;
    GRANT EXECUTE ON FUNCTION public.fn_lightning_instance_begin_dealing(uuid,interval,timestamp with time zone) TO service_role;
    REVOKE ALL ON FUNCTION public.fn_lightning_pool_enter(uuid,timestamp with time zone) FROM PUBLIC, anon, authenticated;
    GRANT EXECUTE ON FUNCTION public.fn_lightning_pool_enter(uuid,timestamp with time zone) TO service_role;
    REVOKE ALL ON FUNCTION public.fn_cash_session_evaluate(uuid,jsonb) FROM PUBLIC, anon, authenticated;
    GRANT EXECUTE ON FUNCTION public.fn_cash_session_evaluate(uuid,jsonb) TO service_role;
    REVOKE ALL ON FUNCTION public.fn_lightning_alert_sweep(timestamp with time zone) FROM PUBLIC, anon, authenticated;
    GRANT EXECUTE ON FUNCTION public.fn_lightning_alert_sweep(timestamp with time zone) TO service_role;
    REVOKE ALL ON FUNCTION public.fn_cash_game_lobby(uuid) FROM PUBLIC, anon;
    GRANT EXECUTE ON FUNCTION public.fn_cash_game_lobby(uuid) TO authenticated, service_role;
    `
  );
  const wave1Sql = migrationText('20261213053925');
  query(db, "SELECT set_config('test.engine', 'true', false);\n" + wave1Sql);
  const wave1LiveProofs = [...wave1Sql.matchAll(/^-- @live-proof: (.+)$/gm)];
  if (wave1LiveProofs.length === 0) {
    throw new Error('20261213053925 has no @live-proof predicates');
  }
  for (const [, predicate] of wave1LiveProofs) {
    if (query(db, 'SELECT (' + predicate + ');', ['-At']).trim() !== 't') {
      throw new Error('Installed 20261213053925 @live-proof predicate failed: ' + predicate);
    }
  }

  // 3. Execute real ServerTableEngine + LightningRegistry + LightningPresenceReporter vitest E2E suite.
  const vitestBin = path.join(root, 'server/node_modules/.bin/vitest');
  if (!fs.existsSync(vitestBin)) {
    throw new Error(`server vitest binary missing at ${vitestBin}`);
  }
  const vitestResult = spawnSync(
    vitestBin,
    ['run', 'src/lightning/LightningEvictionEndToEndPg17.test.ts'],
    {
      cwd: path.join(root, 'server'),
      stdio: 'inherit',
      env: {
        ...process.env,
        TMPDIR: base,
        CA_LIGHTNING_E2E_PG_HOST: dir,
        CA_LIGHTNING_E2E_PG_PORT: port,
        CA_LIGHTNING_E2E_PG_USER: user,
        CA_LIGHTNING_E2E_PG_DB: db,
      },
    }
  );
  if (vitestResult.status !== 0) {
    throw new Error(`LightningEvictionEndToEndPg17 vitest failed with exit ${vitestResult.status}`);
  }
  console.log('LIGHTNING_ENGINE_PG17_E2E_PASS');
} finally {
  if (started) run('pg_ctl', ['-D', path.join(dir, 'data'), '-m', 'immediate', '-w', 'stop']);
  fs.rmSync(dir, { recursive: true, force: true });
}

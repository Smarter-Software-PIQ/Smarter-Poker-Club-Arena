// A Lightning blind off always completes (migration 20261109224717).
// Throwaway PostgreSQL cluster, the INSTALLED production definitions (hash
// checked against production), and the lifecycle run twice: BEFORE the
// migration the strand must reproduce; AFTER it the blind off must complete.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline';
import { original, root } from './qualification/stable-admin-floor/fixture.mjs';

const here = path.join(root, 'scripts/qualification/lightning-blind-off');
const migration = 'supabase/migrations/20261109224717_a_lightning_blind_off_always_completes.sql';
const pg = process.env.PG_BIN || '/usr/lib/postgresql/17/bin';
const base = process.env.TMPDIR || os.tmpdir();
const dir = fs.mkdtempSync(path.join(base, 'lg-'));
const port = String(45000 + Math.floor(Math.random() * 15000));
// initdb refuses root: a root container runs the cluster as the postgres user.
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
const read = (file) => fs.readFileSync(path.join(here, file), 'utf8');
const manifest = JSON.parse(read('manifest.json'));
const migrations = fs.readdirSync(path.join(root, 'supabase/migrations'));
const fromRepository = manifest.fromRepository
  .map(([version, name]) => {
    const file = migrations.find((m) => m.startsWith(version));
    if (!file) throw Error(`Migration ${version} absent`);
    return original(`supabase/migrations/${file}`, name);
  })
  .join('\n');
// The installed fn_cash_session_evaluate is the 20261106 image patched in
// place by 20261107040516: replay that file's own patch block.
const clubPatch = /DO \$patch\$[\s\S]*?END \$patch\$;/.exec(
  fs.readFileSync(
    path.join(
      root,
      'supabase/migrations',
      migrations.find((m) => m.startsWith('20261107040516'))
    ),
    'utf8'
  )
)?.[0];
if (!clubPatch) throw Error('20261107040516 patch block absent');
const assertHashes = (db) => {
  for (const [sig, md5] of Object.entries(manifest.installed)) {
    const got = query(db, `SELECT md5(pg_get_functiondef('${sig}'::regprocedure));`, [
      '-At',
    ]).trim();
    if (got !== md5) throw Error(`Fixture image of ${sig} is ${got}, production is ${md5}`);
  }
};
function build(db) {
  run('createdb', ['-h', dir, '-p', port, '-U', user, db]);
  query(
    db,
    `DO $$ BEGIN IF current_setting('server_version_num')::int NOT BETWEEN 160000 AND 179999 OR inet_server_addr() IS NOT NULL OR EXISTS (SELECT 1 FROM pg_class WHERE relnamespace = 'public'::regnamespace) THEN RAISE EXCEPTION 'fresh isolated PostgreSQL 16 or 17 only'; END IF; END $$;`
  );
  query(db, read('schema.sql'));
  query(
    db,
    'SET check_function_bodies = off;\n' + fromRepository + '\n' + read('installed-production.sql')
  );
  query(db, clubPatch);
  assertHashes(db);
  query(db, read('sim.sql'));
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
  const sql = fs.readFileSync(path.join(root, migration), 'utf8');

  build('before');
  const before = query('before', read('behavior.sql'), ['-v', 'mode=before']);
  console.log(before);
  for (const s of ['S1', 'S2', 'S4', 'S6'])
    if (!before.includes(`${s} STRAND REPRODUCED`))
      throw Error(`${s} did not reproduce before the migration`);

  build('after');
  query('after', sql);
  // Installed twice is refused by its own guard, never silently re-patched.
  const again = spawnSync(path.join(pg, 'psql'), psql('after'), {
    input: sql,
    encoding: 'utf8',
    ...identity,
  });
  if (again.status === 0 || !/LIGHTNING_BLIND_OFF_SOURCE_CHANGED/.test(again.stderr))
    throw Error('The migration did not refuse a changed installed image');
  const after = query('after', read('behavior.sql'), ['-v', 'mode=after']);
  console.log(after);
  for (const s of ['S1', 'S2', 'S4', 'S6'])
    if (!after.includes(`${s} COMPLETES`)) throw Error(`${s} did not complete after the migration`);
  if (
    !before.includes('LIGHTNING_BLIND_OFF_POSTGRES_PASS before') ||
    !after.includes('LIGHTNING_BLIND_OFF_POSTGRES_PASS after')
  )
    throw Error('Behavior did not run to its end');
  // The function images above exclude ACLs. Reapply the originating grants
  // before testing which legacy and scoped RPCs PostgREST roles can execute.
  const migrationText = (version) => {
    const file = migrations.find((name) => name.startsWith(version));
    if (!file) throw Error(`Migration ${version} absent`);
    return fs.readFileSync(path.join(root, 'supabase/migrations', file), 'utf8');
  };
  const stopAcl = migrationText('20261008111425')
    .split('\n')
    .filter((line) =>
      /^(REVOKE|GRANT).* ON FUNCTION public\.fn_lightning_stop_playing\(uuid\)/.test(line)
    );
  if (stopAcl.length !== 2) throw Error('Unrecognized original stop grants');
  query('after', stopAcl.join('\n'));
  query('after', migrationText('20261112203847'));
  const sessionSource = migrations.find((name) => name.startsWith('20261001154813'));
  query('after', original(`supabase/migrations/${sessionSource}`, 'fn_lightning_my_session'));
  for (const version of ['20261001201216', '20261001222856']) {
    const block = /DO \$sub_session\$[\s\S]*?END\s+\$sub_session\$;/.exec(migrationText(version));
    if (!block) throw Error(`Session-owner patch absent in ${version}`);
    query('after', block[0]);
  }
  // Additional columns/constraint used by the canonical occupancy-bound
  // departure writer; the blind-off fixture never had to queue this request.
  query(
    'after',
    `
    ALTER TABLE table_seats ADD COLUMN status text DEFAULT 'active';
    ALTER TABLE seat_departure_requests ADD PRIMARY KEY(occupancy_id);
  `
  );
  const departureMigration = migrations.find((name) => name.startsWith('20260908220604'));
  query(
    'after',
    original(`supabase/migrations/${departureMigration}`, 'fn_request_seat_departure')
  );
  const receiptTable =
    /CREATE TABLE IF NOT EXISTS public\.seat_cashout_receipts \([\s\S]*?\n\);/.exec(
      migrationText('20260908220604')
    );
  if (!receiptTable) throw Error('Canonical occupancy receipt table missing');
  query('after', receiptTable[0]);
  query(
    'after',
    original(`supabase/migrations/${departureMigration}`, 'fn_get_seat_cashout_receipt')
  );
  const baseline = query('after', read('scoped-room-leave.sql'), ['-v', 'before=true']);
  if (!baseline.includes('LEGACY_STALE_ROOM_CLOSED_SUCCESSOR'))
    throw Error('Legacy stale-tab defect not reproduced');
  query('after', migrationText('20261114220925'));
  const scoped = query('after', read('scoped-room-leave.sql'), ['-v', 'before=false']);
  if (!scoped.includes('SCOPED_LIGHTNING_LEAVE_POSTGRES_PASS'))
    throw Error('Scoped leave proof incomplete');
  // Hold A's successful departure open on one real connection. An admission on
  // another must wait for the same anchor and recheck eligibility after commit.
  const owner = spawn(path.join(pg, 'psql'), psql('after', ['-At']), { ...identity });
  const lines = createInterface({ input: owner.stdout });
  let ownerError = '';
  owner.stderr.on('data', (data) => {
    ownerError += data;
  });
  const closed = new Promise((resolve) => owner.on('close', resolve));
  owner.stdin.write(`BEGIN; SELECT set_config('test.engine','true',true);
    SELECT sim.ok(sim.prepare_held_departure() @> '{"ok":true,"blind_off":false}', 'A owns the pending leave');
    \\echo DEPARTURE_HELD
`);
  try {
    let held = false;
    for await (const line of lines) {
      if (line === 'DEPARTURE_HELD') {
        held = true;
        break;
      }
    }
    if (!held) throw Error('Departure owner did not retain its transaction: ' + ownerError);
    query(
      'after',
      `
      SET lock_timeout = '350ms';
      DO $$ BEGIN
        PERFORM sim.readmit_held_seat();
        RAISE EXCEPTION 'Admission did not serialize with pending physical departure';
      EXCEPTION WHEN lock_not_available THEN NULL; END $$;
    `
    );
    owner.stdin.end('COMMIT;\n');
    if ((await closed) !== 0) throw Error('Departure commit failed: ' + ownerError);
    query(
      'after',
      `
      SELECT sim.ok(sim.readmit_held_seat() IS NULL AND
        EXISTS (SELECT 1 FROM seat_departure_requests WHERE user_id = sim.h()) AND
        NOT EXISTS (SELECT 1 FROM lightning_pool_session WHERE player_id = sim.h() AND exited_at IS NULL),
        'pending physical departure bars a successor after the shared lock releases');
    `
    );
  } finally {
    if (!owner.stdin.writableEnded) owner.stdin.end('ROLLBACK;\n');
    await closed;
  }
  const retirement = migrationText('20261114222043');
  query('after', retirement);
  for (const [, predicate] of retirement.matchAll(/^-- @live-proof: (.+)$/gm)) {
    if (query('after', 'SELECT (' + predicate + ');', ['-At']).trim() !== 't')
      throw Error('Installed retirement predicate failed: ' + predicate);
  }
  const retired = query('after', read('retired-room-leave.sql'));
  if (!retired.includes('RETIRED_ROOM_LEAVE_POSTGRES_PASS'))
    throw Error('Legacy retirement proof incomplete');
  console.log(retired);
  console.log(baseline + scoped);
  console.log('SCOPED_DEPARTURE_SERIALIZES_ADMISSION_PASS');
  console.log('LIGHTNING_BLIND_OFF_QUALIFIED: strand reproduced before, completion proved after');
  query('after', migrationText('20261115151713'));
  const sitout = query(
    'after',
    `
    SELECT sim.reset();
    UPDATE table_seats SET is_sitting_out=true WHERE user_id=sim.h();
    SELECT sim.ok(sim.deal_many(2)=0 AND NOT (sim.state()->>'blind_off')::boolean,'plain sit-out reproduces owed-hand exclusion');
    SELECT sim.reset();
    SELECT set_config('test.engine','true',false);
    SELECT sim.ok(fn_cash_seat_sitout(sim.t(),sim.h(),(SELECT occupancy_id FROM table_seats WHERE user_id=sim.h()),true) @> '{"blind_off":true,"sitting_out":true,"hands_remaining":7}','owed sitout becomes blind off');
    SELECT sim.ok(NOT (SELECT is_sitting_out FROM table_seats WHERE user_id=sim.h()),'physical anchor stays eligible');
    SELECT sim.disconnect();
    SELECT sim.ok(sim.deal_many(12,ARRAY[sim.h()])=7,'remaining seven dealt to absent player');
    SELECT sim.ok(sim.release(),'completed blind off leaves through normal owner');
    SELECT sim.reset();
    SELECT set_config('test.engine','true',false);
    SELECT fn_cash_seat_sitout(sim.t(),sim.h(),(SELECT occupancy_id FROM table_seats WHERE user_id=sim.h()),true);
    SELECT fn_cash_seat_sitout(sim.t(),sim.h(),(SELECT occupancy_id FROM table_seats WHERE user_id=sim.h()),false);
    SELECT sim.ok(NOT (sim.state()->>'blind_off')::boolean AND (sim.state()->>'pool_open')::boolean,'return clears blind off without closing pool');
    SELECT sim.ok((sim.deal()->>'dealt')::boolean,'return is legal for the next available hand');
    SELECT sim.ok(fn_cash_seat_sitout(sim.t(),sim.h(),gen_random_uuid(),true) IS NULL,'stale occupancy cannot change successor');
    SELECT sim.reset(25);
    SELECT set_config('test.engine','true',false);
    SELECT sim.ok(fn_cash_seat_sitout(sim.t(),sim.h(),(SELECT occupancy_id FROM table_seats WHERE user_id=sim.h()),true) @> '{"blind_off":false,"hands_remaining":0}','no obligation retains ordinary sitout');
    SELECT sim.ok((SELECT is_sitting_out FROM table_seats WHERE user_id=sim.h()),'no obligation is sat out');
    SELECT fn_cash_seat_sitout(sim.t(),sim.h(),(SELECT occupancy_id FROM table_seats WHERE user_id=sim.h()),false);
    SELECT sim.ok(NOT (SELECT is_sitting_out FROM table_seats WHERE user_id=sim.h()),'ordinary return clears persisted sitout');
    -- The anchor remains Lightning even when an earlier stop closed its pool.
    SELECT sim.reset(25);
    SELECT sim.stop();
    UPDATE table_seats SET stack=40 WHERE user_id=sim.h();
    UPDATE cash_player_session SET hr_hands_required=10,hr_hands_played=3,hr_reference_stack=40,hr_started_at=now() WHERE player_id=sim.h();
    SELECT sim.ok(fn_cash_seat_sitout(sim.t(),sim.h(),(SELECT occupancy_id FROM table_seats WHERE user_id=sim.h()),true) @> '{"blind_off":true,"hands_remaining":7}','closed pool cannot suppress owed blind off');
    SELECT sim.disconnect();
    SELECT sim.ok(sim.deal_many(12,ARRAY[sim.h()])=7 AND sim.release(),'reentered original anchor completes obligation and releases');
    SELECT sim.reset(25);
    SELECT sim.stop();
    DO $$ BEGIN
      PERFORM fn_cash_seat_sitout(sim.t(),sim.h(),(SELECT occupancy_id FROM table_seats WHERE user_id=sim.h()),false);
      RAISE EXCEPTION 'closed room return acknowledged';
    EXCEPTION WHEN SQLSTATE 'P2S02' THEN NULL; END $$;
    -- Returning must cancel a queued next-hand stop atomically too.
    SELECT sim.reset(25);
    UPDATE table_seats SET is_sitting_out=true WHERE user_id=sim.h();
    UPDATE lightning_pool_session SET stop_requested_at=clock_timestamp() WHERE player_id=sim.h() AND exited_at IS NULL;
    SELECT fn_cash_seat_sitout(sim.t(),sim.h(),(SELECT occupancy_id FROM table_seats WHERE user_id=sim.h()),false);
    SELECT sim.ok(NOT EXISTS(SELECT 1 FROM lightning_pool_session WHERE player_id=sim.h() AND exited_at IS NULL AND stop_requested_at IS NOT NULL),'return withdraws the exact queued stop');
    SELECT sim.ok((sim.deal()->>'dealt')::boolean,'queued-stop return enters the next available deal');
    SELECT sim.reset(25);
    UPDATE table_seats SET leave_pending=true WHERE user_id=sim.h();
    UPDATE lightning_pool_session SET stop_requested_at=clock_timestamp() WHERE player_id=sim.h() AND exited_at IS NULL;
    SELECT sim.ok(fn_cash_seat_sitout(sim.t(),sim.h(),(SELECT occupancy_id FROM table_seats WHERE user_id=sim.h()),false) IS NULL,'return cannot resurrect confirmed departure');
    SELECT sim.ok(EXISTS(SELECT 1 FROM lightning_pool_session WHERE player_id=sim.h() AND exited_at IS NULL AND stop_requested_at IS NOT NULL),'confirmed leave retains its stop');
    SELECT sim.reset(25);
    UPDATE table_seats SET is_sitting_out=true WHERE user_id=sim.h();
    UPDATE lightning_pool_session SET stop_requested_at=clock_timestamp() WHERE player_id=sim.h() AND exited_at IS NULL;
    INSERT INTO responsible_gaming_limits VALUES(sim.h());
    DO $$ BEGIN
      PERFORM fn_cash_seat_sitout(sim.t(),sim.h(),(SELECT occupancy_id FROM table_seats WHERE user_id=sim.h()),false);
      RAISE EXCEPTION 'excluded return accepted';
    EXCEPTION WHEN SQLSTATE 'P2S01' THEN NULL; END $$;
    SELECT sim.ok((SELECT is_sitting_out FROM table_seats WHERE user_id=sim.h()) AND EXISTS(SELECT 1 FROM lightning_pool_session WHERE player_id=sim.h() AND stop_requested_at IS NOT NULL),'refused return preserves chair and queued stop');
    SELECT sim.reset();
    SELECT set_config('test.engine','false',false);
    DO $$ BEGIN
      PERFORM fn_cash_seat_sitout(sim.t(),sim.h(),(SELECT occupancy_id FROM table_seats WHERE user_id=sim.h()),true);
      RAISE EXCEPTION 'unauthorized transition accepted';
    EXCEPTION WHEN insufficient_privilege THEN NULL; END $$;
    SELECT sim.reset();
    SELECT set_config('test.engine','true',false);
    SELECT fn_cash_seat_sitout(sim.t(),sim.h(),(SELECT occupancy_id FROM table_seats WHERE user_id=sim.h()),true);
    SELECT fn_cash_seat_sitout(sim.t(),sim.h(),(SELECT occupancy_id FROM table_seats WHERE user_id=sim.h()),true);
    SELECT sim.ok((sim.state()->>'played')::int=3 AND (SELECT count(*) FROM lightning_pool_session WHERE player_id=sim.h() AND exited_at IS NULL)=1,'duplicate sitout preserves count and unique session');
    SELECT sim.reset();
    UPDATE table_seats SET is_sitting_out=true WHERE user_id=sim.h();
    CREATE FUNCTION sim.refuse_flag() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'TEST_FLAG_REFUSED'; END $$;
    CREATE TRIGGER test_flag_refused AFTER UPDATE OF hr_blind_off ON cash_player_session FOR EACH ROW EXECUTE FUNCTION sim.refuse_flag();
    DO $$ BEGIN
      PERFORM fn_cash_seat_sitout(sim.t(),sim.h(),(SELECT occupancy_id FROM table_seats WHERE user_id=sim.h()),true);
      RAISE EXCEPTION 'fault not exercised';
    EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'TEST_FLAG_REFUSED' THEN RAISE; END IF; END $$;
    SELECT sim.ok((SELECT is_sitting_out FROM table_seats WHERE user_id=sim.h()) AND NOT (sim.state()->>'blind_off')::boolean,'failed transaction rolls back eligibility and flag together');
    DROP TRIGGER test_flag_refused ON cash_player_session;
    CREATE OR REPLACE FUNCTION fn_platform_frozen() RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT coalesce(current_setting('test.frozen',true),'false')::boolean $$;
    SELECT set_config('test.frozen','true',false);
    DO $$ BEGIN
      PERFORM fn_cash_seat_sitout(sim.t(),sim.h(),(SELECT occupancy_id FROM table_seats WHERE user_id=sim.h()),false);
      RAISE EXCEPTION 'frozen transition accepted';
    EXCEPTION WHEN object_in_use THEN NULL; END $$;
    SELECT sim.ok((SELECT is_sitting_out FROM table_seats WHERE user_id=sim.h()),'freeze preserves original seat');
    SELECT set_config('test.frozen','false',false);
    SELECT sim.reset();
    INSERT INTO responsible_gaming_limits VALUES(sim.h());
    SELECT sim.ok(fn_cash_seat_sitout(sim.t(),sim.h(),(SELECT occupancy_id FROM table_seats WHERE user_id=sim.h()),true) @> '{"blind_off":true,"hands_remaining":0}','existing responsible-gaming owner waives blind-off obligation');
    SELECT sim.ok(sim.deal_many(2)=0 AND sim.release(),'excluded player is not dealt and can leave');
    SELECT 'LIGHTNING_SITOUT_BLINDOFF_RETURN_POSTGRES_PASS';
  `
  );
  if (!sitout.includes('LIGHTNING_SITOUT_BLINDOFF_RETURN_POSTGRES_PASS'))
    throw Error('Sit-out proof incomplete');
  console.log(sitout);

  // 2026-12-12 (solrac719): bring fn_lightning_blind_off_waive up to the
  // installed production pre-image (20261111174148 big-win columns + body),
  // prove all 3 SQL strands + non-idempotent room departure BEFORE 20261212214541,
  // apply 20261212214541 verbatim (including its pre-image guard, post-image
  // assertions, and all four inline @probe-for subtransaction probes), verify
  // duplicate install refusal + @live-proof MD5s, and prove every scenario
  // completes AFTER.
  query(
    'after',
    'ALTER TABLE cash_player_session ADD COLUMN IF NOT EXISTS hr_big_win_required integer NOT NULL DEFAULT 0, ADD COLUMN IF NOT EXISTS hr_big_win_played integer NOT NULL DEFAULT 0;'
  );
  const bigWinMigration = migrations.find((name) => name.startsWith('20261111174148'));
  if (!bigWinMigration) throw Error('Migration 20261111174148 absent');
  query(
    'after',
    original(`supabase/migrations/${bigWinMigration}`, 'fn_lightning_blind_off_waive')
  );
  query(
    'after',
    'REVOKE ALL ON FUNCTION public.fn_lightning_blind_off_waive(uuid, uuid, uuid, text) FROM PUBLIC, anon, authenticated; GRANT EXECUTE ON FUNCTION public.fn_lightning_blind_off_waive(uuid, uuid, uuid, text) TO service_role;'
  );

  const evictionBefore = query('after', read('disconnect-and-sitout-owed.sql'), [
    '-v',
    'mode=before',
  ]);
  console.log(evictionBefore);
  for (const s of ['D1', 'D3', 'D4', 'D6'])
    if (!evictionBefore.includes(`${s} STRAND REPRODUCED`))
      throw Error(`${s} did not reproduce before 20261212214541`);
  if (!evictionBefore.includes('LIGHTNING_DISCONNECT_SITOUT_OWED_POSTGRES_PASS before'))
    throw Error('Disconnect/sit-out before proof did not finish');

  const evictionHardeningSql = migrationText('20261212214541');
  // Production migration runs as postgres with NULL auth.role() (engine authority);
  // the fixture stubs fn_caller_is_engine() via test.engine.
  query('after', "SELECT set_config('test.engine','true',false);\n" + evictionHardeningSql);
  // Installing twice must be refused by its own pre-image MD5 guard.
  const evictionAgain = spawnSync(path.join(pg, 'psql'), psql('after'), {
    input: "SELECT set_config('test.engine','true',false);\n" + evictionHardeningSql,
    encoding: 'utf8',
    ...identity,
  });
  if (
    evictionAgain.status === 0 ||
    !/LIGHTNING_EVICTION_PREIMAGE_DRIFTED/.test(evictionAgain.stderr)
  )
    throw Error('20261212214541 did not refuse a changed installed image');
  for (const [, predicate] of evictionHardeningSql.matchAll(/^-- @live-proof: (.+)$/gm)) {
    if (query('after', 'SELECT (' + predicate + ');', ['-At']).trim() !== 't')
      throw Error('Installed 20261212214541 @live-proof predicate failed: ' + predicate);
  }

  const evictionAfter = query('after', read('disconnect-and-sitout-owed.sql'), [
    '-v',
    'mode=after',
  ]);
  console.log(evictionAfter);
  for (const s of ['D1', 'D3', 'D4', 'D6'])
    if (!evictionAfter.includes(`${s} COMPLETES`))
      throw Error(`${s} did not complete after 20261212214541`);
  if (!evictionAfter.includes('LIGHTNING_DISCONNECT_SITOUT_OWED_POSTGRES_PASS after'))
    throw Error('Disconnect/sit-out after proof did not finish');

  // L1 (2-connection PostgreSQL 17 lock-order proof): fn_cash_session_set_blind_off
  // must lock lightning_pool_session BEFORE cash_player_session so it never
  // deadlocks (40P01) against fn_lightning_reap_expired_disconnects.
  async function runLockOrderL1(label, passBanner) {
    query('after', 'SELECT sim.reset();');
    const connA = spawn(path.join(pg, 'psql'), psql('after', ['-At']), { ...identity });
    const linesA = createInterface({ input: connA.stdout });
    let errA = '';
    connA.stderr.on('data', (d) => {
      errA += d;
    });
    const doneA = new Promise((resolve) => connA.on('close', resolve));
    const connB = spawn(path.join(pg, 'psql'), psql('after', ['-At']), { ...identity });
    let errB = '';
    connB.stderr.on('data', (d) => {
      errB += d;
    });
    const doneB = new Promise((resolve) => connB.on('close', resolve));
    try {
      connA.stdin.write(
        'BEGIN;\nSELECT id FROM public.lightning_pool_session WHERE player_id = sim.h() AND exited_at IS NULL FOR UPDATE;\n\\echo L1_PS_LOCKED\n'
      );
      let locked = false;
      for await (const line of linesA) {
        if (line === 'L1_PS_LOCKED') {
          locked = true;
          break;
        }
      }
      if (!locked) throw Error(`${label} connA did not lock lightning_pool_session: ${errA}`);
      connB.stdin.end(
        "BEGIN;\nSET LOCAL lock_timeout = '5s';\nSELECT set_config('test.engine','true',true);\nSELECT public.fn_cash_session_set_blind_off(sim.t(), sim.h(), true);\nCOMMIT;\n"
      );
      // Wait until connB is actually waiting on connA's lock.
      let waiting = false;
      for (let i = 0; i < 40; i++) {
        const w = query(
          'after',
          "SELECT count(*) FROM pg_stat_activity WHERE datname = 'after' AND wait_event_type = 'Lock' AND query LIKE '%fn_cash_session_set_blind_off%';",
          ['-At']
        ).trim();
        if (Number(w) > 0) {
          waiting = true;
          break;
        }
        await new Promise((r) => setTimeout(r, 50));
      }
      if (!waiting)
        throw Error(
          `${label} connB did not block waiting for lightning_pool_session lock: ${errB}`
        );
      // If connB had already locked cash_player_session, this UPDATE would 40P01 deadlock!
      connA.stdin.end(
        "SET LOCAL lock_timeout = '3s';\nUPDATE public.cash_player_session SET hr_blind_off = true WHERE player_id = sim.h() AND closed_at IS NULL;\nCOMMIT;\n"
      );
      const [codeA, codeB] = await Promise.all([doneA, doneB]);
      if (codeA !== 0 || codeB !== 0) {
        throw Error(
          `${label} reaper vs set_blind_off lock-order failed: codeA=${codeA} errA=${errA} codeB=${codeB} errB=${errB}`
        );
      }
      query(
        'after',
        `SELECT sim.ok((sim.state()->>'blind_off')::boolean AND (sim.state()->>'pool_open')::boolean, '${label} reaper + set_blind_off serialized cleanly');`
      );
      console.log(passBanner);
    } finally {
      if (!connA.stdin.writableEnded) connA.stdin.end('ROLLBACK;\n');
      if (!connB.stdin.writableEnded) connB.stdin.end('ROLLBACK;\n');
      await Promise.all([doneA, doneB]);
    }
  }

  // L2 (2-connection PostgreSQL 17 multi-row batch lock-order proof):
  // fn_lightning_reap_expired_disconnects must sort its locked batch by
  // (player_id, id) so multi-row cash_player_session updates follow the same
  // ascending player_id order as fn_cash_session_evaluate (20261123024428).
  async function runLockOrderL2(label, passBanner) {
    const pLow = '10000000-0000-4000-8000-000000000001'; // sim.h()
    const pHigh = '10000000-0000-4000-8000-000000000099';
    query(
      'after',
      `
      SELECT sim.reset();
      INSERT INTO public.table_seats(table_id, user_id, seat_number, stack)
      VALUES (sim.t(), '${pHigh}', 5, 40);
      INSERT INTO public.cash_player_session(player_id, scope_type, scope_id, table_id, cluster_id, baseline,
        hr_engine_ack, hr_hands_required, hr_hands_played, hr_reference_stack, hr_started_at)
      VALUES ('${pHigh}', 'table', sim.t(), sim.t(), sim.c(), 25, true, 10, 3, 40, now() - interval '10 minutes');
      INSERT INTO public.lightning_pool_session(cluster_id, cluster_epoch, player_id, anchor_seat_id, cash_player_session_id, disconnected_at)
      SELECT sim.c(), 1, '${pHigh}', ts.id, cs.id, clock_timestamp() - interval '15 minutes'
        FROM public.table_seats ts
        JOIN public.cash_player_session cs ON cs.player_id = ts.user_id AND cs.closed_at IS NULL
       WHERE ts.user_id = '${pHigh}';
      INSERT INTO public.lightning_pool_slot(cluster_id, pool_session_id, player_id)
      SELECT sim.c(), ps.id, '${pHigh}' FROM public.lightning_pool_session ps WHERE ps.player_id = '${pHigh}' AND ps.exited_at IS NULL;
      UPDATE public.lightning_pool_session
         SET disconnected_at = clock_timestamp() - interval '10 minutes'
       WHERE player_id = '${pLow}' AND exited_at IS NULL;
      `
    );
    const connA = spawn(path.join(pg, 'psql'), psql('after', ['-At']), { ...identity });
    const linesA = createInterface({ input: connA.stdout });
    let errA = '';
    connA.stderr.on('data', (d) => {
      errA += d;
    });
    const doneA = new Promise((resolve) => connA.on('close', resolve));
    const connB = spawn(path.join(pg, 'psql'), psql('after', ['-At']), { ...identity });
    let errB = '';
    connB.stderr.on('data', (d) => {
      errB += d;
    });
    const doneB = new Promise((resolve) => connB.on('close', resolve));
    try {
      connA.stdin.write(
        `BEGIN;\nSELECT id FROM public.cash_player_session WHERE player_id = '${pLow}' AND closed_at IS NULL FOR UPDATE;\n\\echo L2_LOW_LOCKED\n`
      );
      let locked = false;
      for await (const line of linesA) {
        if (line === 'L2_LOW_LOCKED') {
          locked = true;
          break;
        }
      }
      if (!locked) throw Error(`${label} connA did not lock P_low cash_player_session: ${errA}`);
      connB.stdin.end(
        "BEGIN;\nSET LOCAL lock_timeout = '5s';\nSELECT public.fn_lightning_reap_expired_disconnects(sim.c(), clock_timestamp(), 200);\nCOMMIT;\n"
      );
      let waiting = false;
      for (let i = 0; i < 40; i++) {
        const w = query(
          'after',
          "SELECT count(*) FROM pg_stat_activity WHERE datname = 'after' AND wait_event_type = 'Lock' AND query LIKE '%fn_lightning_reap_expired_disconnects%';",
          ['-At']
        ).trim();
        if (Number(w) > 0) {
          waiting = true;
          break;
        }
        await new Promise((r) => setTimeout(r, 50));
      }
      if (!waiting)
        throw Error(`${label} connB did not block on P_low cash_player_session: ${errB}`);
      // If connB had processed P_high first (earlier disconnected_at), locking P_high here would 40P01 deadlock!
      connA.stdin.end(
        `SET LOCAL lock_timeout = '3s';\nSELECT id FROM public.cash_player_session WHERE player_id = '${pHigh}' AND closed_at IS NULL FOR UPDATE;\nCOMMIT;\n`
      );
      const [codeA, codeB] = await Promise.all([doneA, doneB]);
      if (codeA !== 0 || codeB !== 0) {
        throw Error(
          `${label} reaper multi-row player_id lock-order failed: codeA=${codeA} errA=${errA} codeB=${codeB} errB=${errB}`
        );
      }
      query(
        'after',
        `SELECT sim.ok((SELECT count(*) FROM public.cash_player_session WHERE player_id IN ('${pLow}','${pHigh}') AND closed_at IS NULL AND hr_blind_off) = 2, '${label} both players transitioned to blind-off without deadlock');`
      );
      console.log(passBanner);
    } finally {
      if (!connA.stdin.writableEnded) connA.stdin.end('ROLLBACK;\n');
      if (!connB.stdin.writableEnded) connB.stdin.end('ROLLBACK;\n');
      await Promise.all([doneA, doneB]);
    }
  }

  await runLockOrderL1('L1', 'L1_REAPER_VS_SET_BLIND_OFF_NO_DEADLOCK_PASS');
  await runLockOrderL2('L2', 'L2_REAPER_BATCH_PLAYER_ID_ORDER_NO_DEADLOCK_PASS');

  console.log(
    'LIGHTNING_DISCONNECT_SITOUT_OWED_QUALIFIED: strands reproduced before, completion and lock-order proved after'
  );

  // 2026-12-13 (Wave 1): bring all 9 functions up to exact live production
  // pre-images, prove every Wave 1 strand/gap BEFORE 20261213053925, apply
  // 20261213053925 verbatim (pre-image guards, anchored form_hand & lobby
  // patches, post-image MD5s, all 9 inline @probe-for subtransaction probes),
  // verify duplicate install refusal + @live-proof MD5s, prove every scenario
  // completes AFTER, and re-verify both 2-connection lock-order proofs L1 & L2.
  query('after', read('wave1-schema.sql'));
  query('after', 'SET check_function_bodies = off;\n' + read('wave1-preimages.sql'));
  query(
    'after',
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

  const wave1Before = query('after', read('wave1-proof.sql'), ['-v', 'mode=before']);
  console.log(wave1Before);
  for (const s of ['W1', 'W2', 'W3', 'W4', 'W5', 'W6', 'W7', 'W8', 'W9']) {
    if (!wave1Before.includes(`${s} STRAND REPRODUCED`))
      throw Error(`${s} did not reproduce before 20261213053925`);
  }
  if (!wave1Before.includes('LIGHTNING_WAVE1_POSTGRES_PASS before'))
    throw Error('Wave 1 before proof did not finish');

  const wave1Sql = migrationText('20261213053925');
  query('after', "SELECT set_config('test.engine','true',false);\n" + wave1Sql);
  // Installing twice must be refused by its own pre-image MD5 guard.
  const wave1Again = spawnSync(path.join(pg, 'psql'), psql('after'), {
    input: "SELECT set_config('test.engine','true',false);\n" + wave1Sql,
    encoding: 'utf8',
    ...identity,
  });
  if (wave1Again.status === 0 || !/LIGHTNING_WAVE1_PREIMAGE_DRIFTED/.test(wave1Again.stderr))
    throw Error('20261213053925 did not refuse a changed installed image');
  for (const [, predicate] of wave1Sql.matchAll(/^-- @live-proof: (.+)$/gm)) {
    if (query('after', 'SELECT (' + predicate + ');', ['-At']).trim() !== 't')
      throw Error('Installed 20261213053925 @live-proof predicate failed: ' + predicate);
  }

  const wave1After = query('after', read('wave1-proof.sql'), ['-v', 'mode=after']);
  console.log(wave1After);
  for (const s of ['W1', 'W2', 'W3', 'W4', 'W5', 'W6', 'W7', 'W8', 'W9']) {
    if (!wave1After.includes(`${s} COMPLETES`))
      throw Error(`${s} did not complete after 20261213053925`);
  }
  if (!wave1After.includes('LIGHTNING_WAVE1_POSTGRES_PASS after'))
    throw Error('Wave 1 after proof did not finish');

  // Re-prove all 2-connection concurrency lock-order proofs (L1, L2, L3) after 20261213053925.
  query('after', 'SELECT sim.wave1_reset();');
  await runLockOrderL1('WAVE1_L1', 'WAVE1_L1_REAPER_VS_SET_BLIND_OFF_NO_DEADLOCK_PASS');
  query('after', 'SELECT sim.wave1_reset();');
  await runLockOrderL2('WAVE1_L2', 'WAVE1_L2_REAPER_BATCH_PLAYER_ID_ORDER_NO_DEADLOCK_PASS');

  // WAVE1_L3 (2-connection PostgreSQL 17 lock-order proof):
  // fn_lightning_reap_expired_disconnects and fn_cash_session_set_blind_off must
  // lock smarter_private.lightning_top_up_intents BEFORE cash_player_session so
  // neither can AB/BA deadlock (40P01) against lightning_top_up_finish(..., NULL)
  // -> atomic_table_addon -> fn_cash_session_add_baseline.
  async function runLockOrderL3(label, connBSql, waitLike, passBanner) {
    query(
      'after',
      `
      SELECT sim.wave1_reset();
      INSERT INTO smarter_private.lightning_top_up_intents(table_id, user_id, anchor_seat_id, pool_session_id, cluster_id, status)
      SELECT sim.t(), sim.h(), ts.id, ps.id, sim.c(), 'pending'
        FROM public.table_seats ts
        JOIN public.lightning_pool_session ps ON ps.anchor_seat_id = ts.id AND ps.exited_at IS NULL
       WHERE ts.table_id = sim.t() AND ts.user_id = sim.h();
      UPDATE public.lightning_pool_session
         SET disconnected_at = clock_timestamp() - interval '10 minutes'
       WHERE player_id = sim.h() AND exited_at IS NULL;
      `
    );
    const connA = spawn(path.join(pg, 'psql'), psql('after', ['-At']), { ...identity });
    const linesA = createInterface({ input: connA.stdout });
    let errA = '';
    connA.stderr.on('data', (d) => {
      errA += d;
    });
    const doneA = new Promise((resolve) => connA.on('close', resolve));
    const connB = spawn(path.join(pg, 'psql'), psql('after', ['-At']), { ...identity });
    let errB = '';
    connB.stderr.on('data', (d) => {
      errB += d;
    });
    const doneB = new Promise((resolve) => connB.on('close', resolve));
    try {
      connA.stdin.write(
        "BEGIN;\nSELECT request_id FROM smarter_private.lightning_top_up_intents WHERE table_id = sim.t() AND user_id = sim.h() AND status = 'pending' FOR UPDATE;\n\\echo L3_INTENT_LOCKED\n"
      );
      let locked = false;
      for await (const line of linesA) {
        if (line === 'L3_INTENT_LOCKED') {
          locked = true;
          break;
        }
      }
      if (!locked) throw Error(`${label} connA did not lock lightning_top_up_intents: ${errA}`);
      connB.stdin.end(connBSql);
      let waiting = false;
      for (let i = 0; i < 40; i++) {
        const w = query(
          'after',
          `SELECT count(*) FROM pg_stat_activity WHERE datname = 'after' AND wait_event_type = 'Lock' AND query LIKE '%${waitLike}%';`,
          ['-At']
        ).trim();
        if (Number(w) > 0) {
          waiting = true;
          break;
        }
        await new Promise((r) => setTimeout(r, 50));
      }
      if (!waiting)
        throw Error(`${label} connB did not block waiting on lightning_top_up_intents: ${errB}`);
      // If connB had already locked cash_player_session before calling lightning_top_up_finish,
      // locking cash_player_session here (as atomic_table_addon -> fn_cash_session_add_baseline
      // does) would immediately 40P01 deadlock!
      connA.stdin.end(
        "SET LOCAL lock_timeout = '3s';\nSELECT id FROM public.cash_player_session WHERE player_id = sim.h() AND closed_at IS NULL FOR UPDATE;\nCOMMIT;\n"
      );
      const [codeA, codeB] = await Promise.all([doneA, doneB]);
      if (codeA !== 0 || codeB !== 0) {
        throw Error(
          `${label} intent vs cash_player_session lock-order failed: codeA=${codeA} errA=${errA} codeB=${codeB} errB=${errB}`
        );
      }
      query(
        'after',
        `SELECT sim.ok((sim.state()->>'blind_off')::boolean AND NOT EXISTS (SELECT 1 FROM smarter_private.lightning_top_up_intents WHERE table_id = sim.t() AND user_id = sim.h() AND status = 'pending'), '${label} serialized cleanly without 40P01 deadlock');`
      );
      console.log(passBanner);
    } finally {
      if (!connA.stdin.writableEnded) connA.stdin.end('ROLLBACK;\n');
      if (!connB.stdin.writableEnded) connB.stdin.end('ROLLBACK;\n');
      await Promise.all([doneA, doneB]);
    }
  }

  await runLockOrderL3(
    'WAVE1_L3',
    "BEGIN;\nSET LOCAL lock_timeout = '5s';\nSELECT public.fn_lightning_reap_expired_disconnects(sim.c(), clock_timestamp(), 200);\nCOMMIT;\n",
    'fn_lightning_reap_expired_disconnects',
    'WAVE1_L3_REAPER_VS_TOPUP_INTENT_NO_DEADLOCK_PASS'
  );
  await runLockOrderL3(
    'WAVE1_L3B',
    "BEGIN;\nSET LOCAL lock_timeout = '5s';\nSELECT set_config('test.engine','true',true);\nSELECT public.fn_cash_session_set_blind_off(sim.t(), sim.h(), true);\nCOMMIT;\n",
    'fn_cash_session_set_blind_off',
    'WAVE1_L3B_SET_BLIND_OFF_VS_TOPUP_INTENT_NO_DEADLOCK_PASS'
  );

  console.log(
    'LIGHTNING_WAVE1_QUALIFIED: all 10 functions, legality/form_hand/begin_dealing/pool_enter/waive/reaper/set_blind_off/evaluate/alerts/lobby and L1/L2/L3 proved on PG 17'
  );

  // 2026-12-13 (Wave 2 Audit Hardening — migrations 20261213111138 &
  // 20261213111353): bring all 17 functions up to exact live production
  // pre-images + exact ACLs, prove every pre-fix defect (A1..A7) reproduces
  // BEFORE 20261213111138, apply 20261213111138 verbatim (pre-image MD5
  // guards, all 17 patches, post-image MD5 assertions, all 16 inline
  // @probe-for probes), verify duplicate install refusal + @live-proof MD5s +
  // exact ACLs/prosecdef, apply 20261213111353 (3 CONCURRENTLY partial
  // indexes) + verify @live-proof index validity, prove A1..A7 + A8 EXPLAIN
  // ANALYZE partial index plans AFTER, and execute 4 NEW 2-connection PG 17
  // lock-order concurrency proofs (AUDIT_L4/L5/L6/L7) + L1/L2/L3 re-checks.
  query('after', read('wave2-audit-schema.sql'));
  query('after', 'SET check_function_bodies = off;\n' + read('wave2-audit-preimages.sql'));
  query(
    'after',
    `
    REVOKE ALL ON FUNCTION public.atomic_seat_cashout_locked(uuid,uuid,integer,text) FROM PUBLIC, anon, authenticated, service_role;
    REVOKE ALL ON FUNCTION public.fn_lightning_owed_leave_returns_to_pool(uuid,uuid,integer,uuid) FROM PUBLIC, anon, authenticated;
    GRANT EXECUTE ON FUNCTION public.fn_lightning_owed_leave_returns_to_pool(uuid,uuid,integer,uuid) TO service_role;
    REVOKE ALL ON FUNCTION public.fn_lightning_presence_report(uuid,uuid[],uuid[],timestamp with time zone) FROM PUBLIC, anon, authenticated;
    GRANT EXECUTE ON FUNCTION public.fn_lightning_presence_report(uuid,uuid[],uuid[],timestamp with time zone) TO service_role;
    REVOKE ALL ON FUNCTION public.fn_lightning_settle_hand(uuid,uuid,uuid,text,uuid,jsonb,numeric,numeric,jsonb) FROM PUBLIC, anon, authenticated;
    GRANT EXECUTE ON FUNCTION public.fn_lightning_settle_hand(uuid,uuid,uuid,text,uuid,jsonb,numeric,numeric,jsonb) TO service_role;
    REVOKE ALL ON FUNCTION public.fn_lightning_alert_raise(text,uuid,text,text,text,jsonb) FROM PUBLIC, anon, authenticated;
    GRANT EXECUTE ON FUNCTION public.fn_lightning_alert_raise(text,uuid,text,text,text,jsonb) TO service_role;
    REVOKE ALL ON FUNCTION public.fn_cash_cluster_commit_lightning(uuid,uuid) FROM PUBLIC, anon, authenticated;
    GRANT EXECUTE ON FUNCTION public.fn_cash_cluster_commit_lightning(uuid,uuid) TO service_role;
    REVOKE ALL ON FUNCTION public.fn_lightning_request_room_departure(uuid,uuid,uuid,integer,uuid,boolean) FROM PUBLIC, anon, authenticated;
    GRANT EXECUTE ON FUNCTION public.fn_lightning_request_room_departure(uuid,uuid,uuid,integer,uuid,boolean) TO service_role;
    REVOKE ALL ON FUNCTION public.fn_cash_seat_sitout(uuid,uuid,uuid,boolean) FROM PUBLIC, anon, authenticated;
    GRANT EXECUTE ON FUNCTION public.fn_cash_seat_sitout(uuid,uuid,uuid,boolean) TO service_role;
    REVOKE ALL ON FUNCTION public.fn_union_oversees_club(uuid,uuid) FROM PUBLIC, anon;
    GRANT EXECUTE ON FUNCTION public.fn_union_oversees_club(uuid,uuid) TO authenticated, service_role;
    `
  );

  // Verify exact live pre-image MD5s, prosecdef, and ACLs for all 17 functions.
  const wave2Expectations = [
    {
      sig: 'public.atomic_seat_cashout_locked(uuid,uuid,integer,text)',
      pre: '9015556503f3641fc303b8ccf1ef0cc4',
      secdef: true,
      anon: false,
      auth: false,
      svc: false,
    },
    {
      sig: 'public.fn_lightning_owed_leave_returns_to_pool(uuid,uuid,integer,uuid)',
      pre: '70b55ca88d6de6d05412d292a9f206fb',
      secdef: true,
      anon: false,
      auth: false,
      svc: true,
    },
    {
      sig: 'public.fn_lightning_form_hand(uuid,uuid[],smallint,smallint,uuid,interval,interval,timestamp with time zone,text,uuid,jsonb)',
      pre: '1c9ad5a5905372a8807f7ce8d7ae8885',
      secdef: false,
      anon: false,
      auth: false,
      svc: true,
    },
    {
      sig: 'public.fn_lightning_presence_report(uuid,uuid[],uuid[],timestamp with time zone)',
      pre: 'eb29c7bc94990a06365061ed3c309613',
      secdef: false,
      anon: false,
      auth: false,
      svc: true,
    },
    {
      sig: 'public.fn_lightning_settle_hand(uuid,uuid,uuid,text,uuid,jsonb,numeric,numeric,jsonb)',
      pre: '190995f1841c84ececd93b405887497d',
      secdef: true,
      anon: false,
      auth: false,
      svc: true,
    },
    {
      sig: 'public.fn_lightning_alert_raise(text,uuid,text,text,text,jsonb)',
      pre: '6b0b195dac5a83d49c503e83e6afeac6',
      secdef: false,
      anon: false,
      auth: false,
      svc: true,
    },
    {
      sig: 'public.fn_lightning_alert_sweep(timestamp with time zone)',
      pre: 'cc9429ddf1ce4d9c79f5fca5ce3df039',
      secdef: true,
      anon: false,
      auth: false,
      svc: true,
    },
    {
      sig: 'public.fn_cash_session_set_blind_off(uuid,uuid,boolean)',
      pre: '40e87bbe416879987558db61ae9bc22f',
      secdef: true,
      anon: false,
      auth: false,
      svc: true,
    },
    {
      sig: 'public.fn_lightning_blind_off_waive(uuid,uuid,uuid,text)',
      pre: '36ca8468c5ee55c623861f6e54f02365',
      secdef: true,
      anon: false,
      auth: false,
      svc: true,
    },
    {
      sig: 'public.fn_cash_session_evaluate(uuid,jsonb)',
      pre: 'c7739019f40ed86358ff4b4c60b7231e',
      secdef: true,
      anon: false,
      auth: false,
      svc: true,
    },
    {
      sig: 'public.fn_lightning_pool_enter(uuid,timestamp with time zone)',
      pre: 'ce08ecdc5514e572819999d98823fc1d',
      secdef: false,
      anon: false,
      auth: false,
      svc: true,
    },
    {
      sig: 'public.fn_cash_cluster_commit_lightning(uuid,uuid)',
      pre: 'e2842f54e70d26b67e9c310393bf5089',
      secdef: true,
      anon: false,
      auth: false,
      svc: true,
    },
    {
      sig: 'public.fn_lightning_reap_expired_disconnects(uuid,timestamp with time zone,integer)',
      pre: '9076ac41b24afb562ce4f17074f32331',
      secdef: false,
      anon: false,
      auth: false,
      svc: true,
    },
    {
      sig: 'public.fn_lightning_request_room_departure(uuid,uuid,uuid,integer,uuid,boolean)',
      pre: 'a9b2dff015562f77a0cc470427b032f3',
      secdef: true,
      anon: false,
      auth: false,
      svc: true,
    },
    {
      sig: 'public.fn_cash_seat_sitout(uuid,uuid,uuid,boolean)',
      pre: 'bc2872837ed14e560495c3e39c7af454',
      secdef: true,
      anon: false,
      auth: false,
      svc: true,
    },
    {
      sig: 'public.fn_cash_game_lobby(uuid)',
      pre: 'a75d5fa328a88ca04c906075919962cb',
      secdef: true,
      anon: false,
      auth: true,
      svc: true,
    },
    {
      sig: 'public.fn_union_oversees_club(uuid,uuid)',
      pre: '2ed531f458d444966db24ee271636acd',
      secdef: true,
      anon: false,
      auth: true,
      svc: true,
    },
  ];
  const assertWave2SecAndAcl = (stage) => {
    for (const item of wave2Expectations) {
      const row = query(
        'after',
        `SELECT prosecdef, has_function_privilege('anon', '${item.sig}'::regprocedure, 'EXECUTE'), has_function_privilege('authenticated', '${item.sig}'::regprocedure, 'EXECUTE'), has_function_privilege('service_role', '${item.sig}'::regprocedure, 'EXECUTE') FROM pg_proc WHERE oid = '${item.sig}'::regprocedure;`,
        ['-At', '-F', ',']
      ).trim();
      const expected = `${item.secdef ? 't' : 'f'},${item.anon ? 't' : 'f'},${item.auth ? 't' : 'f'},${item.svc ? 't' : 'f'}`;
      if (row !== expected) {
        throw Error(`Wave 2 ${stage} secdef/ACL drift on ${item.sig}: got=${row} exp=${expected}`);
      }
    }
  };
  for (const item of wave2Expectations) {
    const got = query('after', `SELECT md5(pg_get_functiondef('${item.sig}'::regprocedure));`, [
      '-At',
    ]).trim();
    if (got !== item.pre) {
      throw Error(`Wave 2 pre-image mismatch on ${item.sig}: got=${got} exp=${item.pre}`);
    }
  }
  assertWave2SecAndAcl('pre');

  const wave2Before = query('after', read('wave2-audit-proof.sql'), ['-v', 'mode=before']);
  console.log(wave2Before);
  for (const s of ['A1', 'A2', 'A3', 'A4', 'A5', 'A6', 'A7']) {
    if (!wave2Before.includes(`${s} STRAND REPRODUCED`))
      throw Error(`${s} did not reproduce before 20261213111138`);
  }
  if (!wave2Before.includes('LIGHTNING_WAVE2_AUDIT_POSTGRES_PASS before'))
    throw Error('Wave 2 audit before proof did not finish');

  const wave2AuditSql = migrationText('20261213111138');
  query('after', "SELECT set_config('test.engine','true',false);\n" + wave2AuditSql);
  // Installing twice must be refused by its own pre-image MD5 guard.
  const wave2Again = spawnSync(path.join(pg, 'psql'), psql('after'), {
    input: "SELECT set_config('test.engine','true',false);\n" + wave2AuditSql,
    encoding: 'utf8',
    ...identity,
  });
  if (wave2Again.status === 0 || !/LIGHTNING_AUDIT_PREIMAGE_DRIFTED/.test(wave2Again.stderr)) {
    throw Error('20261213111138 did not refuse a changed installed image');
  }
  for (const [, predicate] of wave2AuditSql.matchAll(/^-- @live-proof: (.+)$/gm)) {
    if (query('after', 'SELECT (' + predicate + ');', ['-At']).trim() !== 't')
      throw Error('Installed 20261213111138 @live-proof predicate failed: ' + predicate);
  }
  assertWave2SecAndAcl('post');

  const wave2IndexesSql = migrationText('20261213111353');
  query('after', wave2IndexesSql);
  for (const [, predicate] of wave2IndexesSql.matchAll(/^-- @live-proof: (.+)$/gm)) {
    if (query('after', 'SELECT (' + predicate + ');', ['-At']).trim() !== 't')
      throw Error('Installed 20261213111353 @live-proof predicate failed: ' + predicate);
  }

  const wave2After = query('after', read('wave2-audit-proof.sql'), ['-v', 'mode=after']);
  console.log(wave2After);
  for (const s of ['A1', 'A2', 'A3', 'A4', 'A5', 'A6', 'A7']) {
    if (!wave2After.includes(`${s} COMPLETES`))
      throw Error(`${s} did not complete after 20261213111138`);
  }
  if (!wave2After.includes('A8 PARTIAL_INDEX_PLANS_VERIFIED'))
    throw Error('A8 partial index planner verification failed');
  if (!wave2After.includes('LIGHTNING_WAVE2_AUDIT_POSTGRES_PASS after'))
    throw Error('Wave 2 audit after proof did not finish');

  // Re-verify existing L1, L2, L3, L3B concurrency proofs after 20261213111138.
  query('after', 'SELECT sim.wave2_reset();');
  await runLockOrderL1('AUDIT_L1', 'AUDIT_L1_REAPER_VS_SET_BLIND_OFF_NO_DEADLOCK_PASS');
  query('after', 'SELECT sim.wave2_reset();');
  await runLockOrderL2('AUDIT_L2', 'AUDIT_L2_REAPER_BATCH_PLAYER_ID_ORDER_NO_DEADLOCK_PASS');
  await runLockOrderL3(
    'AUDIT_L3',
    "BEGIN;\nSET LOCAL lock_timeout = '5s';\nSELECT public.fn_lightning_reap_expired_disconnects(sim.c(), clock_timestamp(), 200);\nCOMMIT;\n",
    'fn_lightning_reap_expired_disconnects',
    'AUDIT_L3_REAPER_VS_TOPUP_INTENT_NO_DEADLOCK_PASS'
  );
  await runLockOrderL3(
    'AUDIT_L3B',
    "BEGIN;\nSET LOCAL lock_timeout = '5s';\nSELECT set_config('test.engine','true',true);\nSELECT public.fn_cash_session_set_blind_off(sim.t(), sim.h(), true);\nCOMMIT;\n",
    'fn_cash_session_set_blind_off',
    'AUDIT_L3B_SET_BLIND_OFF_VS_TOPUP_INTENT_NO_DEADLOCK_PASS'
  );

  // AUDIT_L4 (2-connection PG 17 proof, F1): atomic_seat_cashout_locked locks
  // lightning_pool_session and lightning_top_up_intents BEFORE
  // fn_cash_session_close locks cash_player_session so it never AB/BA deadlocks
  // (40P01) against fn_lightning_reap_expired_disconnects.
  async function runAuditL4() {
    query(
      'after',
      `
      SELECT sim.wave2_reset(25);
      INSERT INTO smarter_private.lightning_top_up_intents(table_id, user_id, anchor_seat_id, pool_session_id, cluster_id, status)
      SELECT sim.t(), sim.h(), ts.id, ps.id, sim.c(), 'pending'
        FROM public.table_seats ts
        JOIN public.lightning_pool_session ps ON ps.anchor_seat_id = ts.id AND ps.exited_at IS NULL
       WHERE ts.table_id = sim.t() AND ts.user_id = sim.h();
      `
    );
    const connA = spawn(path.join(pg, 'psql'), psql('after', ['-At']), { ...identity });
    const linesA = createInterface({ input: connA.stdout });
    let errA = '';
    connA.stderr.on('data', (d) => {
      errA += d;
    });
    const doneA = new Promise((resolve) => connA.on('close', resolve));
    const connB = spawn(path.join(pg, 'psql'), psql('after', ['-At']), { ...identity });
    let errB = '';
    connB.stderr.on('data', (d) => {
      errB += d;
    });
    const doneB = new Promise((resolve) => connB.on('close', resolve));
    try {
      connA.stdin.write(
        'BEGIN;\nSELECT id FROM public.lightning_pool_session WHERE player_id = sim.h() AND exited_at IS NULL FOR UPDATE;\n\\echo L4_PS_LOCKED\n'
      );
      let locked = false;
      for await (const line of linesA) {
        if (line === 'L4_PS_LOCKED') {
          locked = true;
          break;
        }
      }
      if (!locked) throw Error(`AUDIT_L4 connA did not lock lightning_pool_session: ${errA}`);
      connB.stdin.end(
        "BEGIN;\nSET LOCAL lock_timeout = '5s';\nSELECT set_config('test.engine','true',true);\nSELECT public.atomic_seat_cashout_locked(sim.h(), sim.t(), NULL, 'forced');\nCOMMIT;\n"
      );
      let waiting = false;
      for (let i = 0; i < 40; i++) {
        const w = query(
          'after',
          "SELECT count(*) FROM pg_stat_activity WHERE datname = 'after' AND wait_event_type = 'Lock' AND query LIKE '%atomic_seat_cashout_locked%';",
          ['-At']
        ).trim();
        if (Number(w) > 0) {
          waiting = true;
          break;
        }
        await new Promise((r) => setTimeout(r, 50));
      }
      if (!waiting)
        throw Error(
          `AUDIT_L4 connB did not block waiting for lightning_pool_session before fn_cash_session_close: ${errB}`
        );
      // If atomic_seat_cashout_locked had already locked cash_player_session,
      // locking cash_player_session here would 40P01 deadlock!
      connA.stdin.end(
        "SET LOCAL lock_timeout = '3s';\nUPDATE public.cash_player_session SET stay_last_tick_at = clock_timestamp() WHERE player_id = sim.h() AND closed_at IS NULL;\nCOMMIT;\n"
      );
      const [codeA, codeB] = await Promise.all([doneA, doneB]);
      if (codeA !== 0 || codeB !== 0) {
        throw Error(
          `AUDIT_L4 cashout vs reaper lock-order failed: codeA=${codeA} errA=${errA} codeB=${codeB} errB=${errB}`
        );
      }
      query(
        'after',
        `SELECT sim.ok(
          EXISTS (SELECT 1 FROM public.table_seats WHERE table_id = sim.t() AND user_id = sim.h() AND left_at IS NOT NULL)
          AND NOT EXISTS (SELECT 1 FROM public.cash_player_session WHERE player_id = sim.h() AND closed_at IS NULL)
          AND NOT EXISTS (SELECT 1 FROM public.lightning_pool_session WHERE player_id = sim.h() AND exited_at IS NULL),
          'AUDIT_L4 atomic_seat_cashout_locked serialized cleanly without 40P01'
        );`
      );
      console.log('AUDIT_L4_CASHOUT_VS_REAPER_NO_DEADLOCK_PASS');
    } finally {
      if (!connA.stdin.writableEnded) connA.stdin.end('ROLLBACK;\n');
      if (!connB.stdin.writableEnded) connB.stdin.end('ROLLBACK;\n');
      await Promise.all([doneA, doneB]);
    }
  }

  // AUDIT_L5 (2-connection PG 17 proof, F2):
  // fn_lightning_owed_leave_returns_to_pool locks lightning_pool_session and
  // cancels top-up intents BEFORE locking cash_player_session so it never
  // deadlocks (40P01) against fn_lightning_reap_expired_disconnects.
  async function runAuditL5() {
    query(
      'after',
      `
      SELECT sim.wave2_reset();
      UPDATE public.table_seats SET leave_pending = true WHERE table_id = sim.t() AND user_id = sim.h();
      INSERT INTO public.seat_departure_requests(occupancy_id, user_id, table_id, seat_number, leave_mode, created_at)
      SELECT occupancy_id, user_id, table_id, seat_number, 'voluntary', now()
        FROM public.table_seats WHERE table_id = sim.t() AND user_id = sim.h();
      UPDATE public.cash_player_session SET hr_started_at = now() - interval '30 minutes'
       WHERE player_id = sim.h() AND closed_at IS NULL;
      INSERT INTO smarter_private.lightning_top_up_intents(table_id, user_id, anchor_seat_id, pool_session_id, cluster_id, status)
      SELECT sim.t(), sim.h(), ts.id, ps.id, sim.c(), 'pending'
        FROM public.table_seats ts
        JOIN public.lightning_pool_session ps ON ps.anchor_seat_id = ts.id AND ps.exited_at IS NULL
       WHERE ts.table_id = sim.t() AND ts.user_id = sim.h();
      `
    );
    const connA = spawn(path.join(pg, 'psql'), psql('after', ['-At']), { ...identity });
    const linesA = createInterface({ input: connA.stdout });
    let errA = '';
    connA.stderr.on('data', (d) => {
      errA += d;
    });
    const doneA = new Promise((resolve) => connA.on('close', resolve));
    const connB = spawn(path.join(pg, 'psql'), psql('after', ['-At']), { ...identity });
    let errB = '';
    connB.stderr.on('data', (d) => {
      errB += d;
    });
    const doneB = new Promise((resolve) => connB.on('close', resolve));
    try {
      connA.stdin.write(
        'BEGIN;\nSELECT id FROM public.lightning_pool_session WHERE player_id = sim.h() AND exited_at IS NULL FOR UPDATE;\n\\echo L5_PS_LOCKED\n'
      );
      let locked = false;
      for await (const line of linesA) {
        if (line === 'L5_PS_LOCKED') {
          locked = true;
          break;
        }
      }
      if (!locked) throw Error(`AUDIT_L5 connA did not lock lightning_pool_session: ${errA}`);
      connB.stdin.end(
        "BEGIN;\nSET LOCAL lock_timeout = '5s';\nSELECT set_config('test.engine','true',true);\nSELECT public.fn_lightning_owed_leave_returns_to_pool(sim.h(), sim.t(), (SELECT seat_number FROM public.table_seats WHERE table_id = sim.t() AND user_id = sim.h()), (SELECT occupancy_id FROM public.table_seats WHERE table_id = sim.t() AND user_id = sim.h()));\nCOMMIT;\n"
      );
      let waiting = false;
      for (let i = 0; i < 40; i++) {
        const w = query(
          'after',
          "SELECT count(*) FROM pg_stat_activity WHERE datname = 'after' AND wait_event_type = 'Lock' AND query LIKE '%fn_lightning_owed_leave_returns_to_pool%';",
          ['-At']
        ).trim();
        if (Number(w) > 0) {
          waiting = true;
          break;
        }
        await new Promise((r) => setTimeout(r, 50));
      }
      if (!waiting)
        throw Error(
          `AUDIT_L5 connB did not block waiting for lightning_pool_session before cash_player_session: ${errB}`
        );
      connA.stdin.end(
        "SET LOCAL lock_timeout = '3s';\nUPDATE public.cash_player_session SET stay_last_tick_at = clock_timestamp() WHERE player_id = sim.h() AND closed_at IS NULL;\nCOMMIT;\n"
      );
      const [codeA, codeB] = await Promise.all([doneA, doneB]);
      if (codeA !== 0 || codeB !== 0) {
        throw Error(
          `AUDIT_L5 owed_leave_returns_to_pool vs reaper lock-order failed: codeA=${codeA} errA=${errA} codeB=${codeB} errB=${errB}`
        );
      }
      query(
        'after',
        `SELECT sim.ok(
          (sim.state()->>'blind_off')::boolean
          AND NOT (SELECT leave_pending FROM public.table_seats WHERE table_id = sim.t() AND user_id = sim.h())
          AND NOT EXISTS (SELECT 1 FROM smarter_private.lightning_top_up_intents WHERE table_id = sim.t() AND user_id = sim.h() AND status = 'pending'),
          'AUDIT_L5 fn_lightning_owed_leave_returns_to_pool serialized cleanly without 40P01'
        );`
      );
      console.log('AUDIT_L5_OWED_LEAVE_VS_REAPER_NO_DEADLOCK_PASS');
    } finally {
      if (!connA.stdin.writableEnded) connA.stdin.end('ROLLBACK;\n');
      if (!connB.stdin.writableEnded) connB.stdin.end('ROLLBACK;\n');
      await Promise.all([doneA, doneB]);
    }
  }

  // AUDIT_L6 (2-connection PG 17 proof, F3): fn_lightning_form_hand locks
  // parent lightning_pool_session FOR SHARE BEFORE child lightning_pool_slot
  // FOR UPDATE so it never AB/BA deadlocks (40P01) against
  // fn_lightning_reap_expired_disconnects or fn_lightning_settle_hand.
  async function runAuditL6() {
    query('after', 'SELECT sim.wave2_reset();');
    const connA = spawn(path.join(pg, 'psql'), psql('after', ['-At']), { ...identity });
    const linesA = createInterface({ input: connA.stdout });
    let errA = '';
    connA.stderr.on('data', (d) => {
      errA += d;
    });
    const doneA = new Promise((resolve) => connA.on('close', resolve));
    const connB = spawn(path.join(pg, 'psql'), psql('after', ['-At']), { ...identity });
    let outB = '';
    let errB = '';
    connB.stdout.on('data', (d) => {
      outB += d;
    });
    connB.stderr.on('data', (d) => {
      errB += d;
    });
    const doneB = new Promise((resolve) => connB.on('close', resolve));
    try {
      connA.stdin.write(
        'BEGIN;\nSELECT id FROM public.lightning_pool_session WHERE player_id = sim.h() AND exited_at IS NULL FOR UPDATE;\n\\echo L6_PS_LOCKED\n'
      );
      let locked = false;
      for await (const line of linesA) {
        if (line === 'L6_PS_LOCKED') {
          locked = true;
          break;
        }
      }
      if (!locked) throw Error(`AUDIT_L6 connA did not lock lightning_pool_session: ${errA}`);
      connB.stdin.end(
        "BEGIN;\nSET LOCAL lock_timeout = '5s';\nSELECT public.fn_lightning_form_hand(sim.c(), ARRAY['10000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000002','10000000-0000-4000-8000-000000000003','10000000-0000-4000-8000-000000000004','10000000-0000-4000-8000-000000000005','10000000-0000-4000-8000-000000000006']::uuid[], 4::smallint, 6::smallint, NULL::uuid, interval '20 seconds', interval '45 seconds', clock_timestamp(), 'audit-l6-v1', gen_random_uuid(), '{}'::jsonb);\nCOMMIT;\n"
      );
      let waiting = false;
      for (let i = 0; i < 40; i++) {
        const w = query(
          'after',
          "SELECT count(*) FROM pg_stat_activity WHERE datname = 'after' AND wait_event_type = 'Lock' AND query LIKE '%fn_lightning_form_hand%';",
          ['-At']
        ).trim();
        if (Number(w) > 0) {
          waiting = true;
          break;
        }
        await new Promise((r) => setTimeout(r, 50));
      }
      if (!waiting)
        throw Error(
          `AUDIT_L6 connB did not block waiting for lightning_pool_session before lightning_pool_slot: outB=${outB} errB=${errB}`
        );
      // If fn_lightning_form_hand had locked lightning_pool_slot first (pre-fix),
      // locking lightning_pool_slot here would immediately 40P01 deadlock!
      connA.stdin.end(
        "SET LOCAL lock_timeout = '3s';\nSELECT id FROM public.lightning_pool_slot WHERE player_id = sim.h() AND closed_at IS NULL FOR UPDATE;\nCOMMIT;\n"
      );
      const [codeA, codeB] = await Promise.all([doneA, doneB]);
      if (codeA !== 0 || codeB !== 0) {
        throw Error(
          `AUDIT_L6 form_hand vs reaper lock-order failed: codeA=${codeA} errA=${errA} codeB=${codeB} errB=${errB}`
        );
      }
      const parsedB = JSON.parse(outB.trim().split('\n').pop());
      if (parsedB.reason === 'formation_contended' || parsedB.formed !== true) {
        throw Error(
          `AUDIT_L6 fn_lightning_form_hand did not form cleanly without contention/deadlock: ${outB}`
        );
      }
      console.log('AUDIT_L6_FORM_HAND_VS_REAPER_NO_DEADLOCK_PASS');
    } finally {
      if (!connA.stdin.writableEnded) connA.stdin.end('ROLLBACK;\n');
      if (!connB.stdin.writableEnded) connB.stdin.end('ROLLBACK;\n');
      await Promise.all([doneA, doneB]);
    }
  }

  // AUDIT_L7 (2-connection PG 17 proof, F11): fn_lightning_presence_report
  // pre-locks all target lightning_pool_session rows in ascending id order so
  // concurrent presence reports with reversed player arrays never 40P01 deadlock.
  async function runAuditL7() {
    const pLow = '10000000-0000-4000-8000-000000000001'; // sim.h()
    const pHigh = '10000000-0000-4000-8000-000000000099';
    const psLow = '00000000-0000-4000-8000-000000000101';
    const psHigh = '00000000-0000-4000-8000-000000000102';
    query(
      'after',
      `
      SELECT sim.wave2_reset();
      DELETE FROM public.lightning_pool_slot;
      DELETE FROM public.lightning_pool_session;
      INSERT INTO public.table_seats(table_id, user_id, seat_number, stack)
      VALUES (sim.t(), '${pHigh}', 5, 40);
      INSERT INTO public.cash_player_session(player_id, scope_type, scope_id, table_id, cluster_id, baseline)
      VALUES ('${pHigh}', 'table', sim.t(), sim.t(), sim.c(), 40);
      INSERT INTO public.lightning_pool_session(id, cluster_id, cluster_epoch, player_id, anchor_seat_id, cash_player_session_id, state, entered_at, starting_stack)
      SELECT '${psLow}', sim.c(), 1, '${pLow}', ts.id, cs.id, 'active', now() - interval '5 minutes', 40
        FROM public.table_seats ts JOIN public.cash_player_session cs ON cs.player_id = ts.user_id AND cs.closed_at IS NULL
       WHERE ts.user_id = '${pLow}';
      INSERT INTO public.lightning_pool_session(id, cluster_id, cluster_epoch, player_id, anchor_seat_id, cash_player_session_id, state, entered_at, starting_stack)
      SELECT '${psHigh}', sim.c(), 1, '${pHigh}', ts.id, cs.id, 'active', now() - interval '5 minutes', 40
        FROM public.table_seats ts JOIN public.cash_player_session cs ON cs.player_id = ts.user_id AND cs.closed_at IS NULL
       WHERE ts.user_id = '${pHigh}';
      `
    );
    const connA = spawn(path.join(pg, 'psql'), psql('after', ['-At']), { ...identity });
    const linesA = createInterface({ input: connA.stdout });
    let errA = '';
    connA.stderr.on('data', (d) => {
      errA += d;
    });
    const doneA = new Promise((resolve) => connA.on('close', resolve));
    const connB = spawn(path.join(pg, 'psql'), psql('after', ['-At']), { ...identity });
    let errB = '';
    connB.stderr.on('data', (d) => {
      errB += d;
    });
    const doneB = new Promise((resolve) => connB.on('close', resolve));
    try {
      connA.stdin.write(
        `BEGIN;\nSELECT id FROM public.lightning_pool_session WHERE id = '${psLow}' FOR UPDATE;\n\\echo L7_LOW_LOCKED\n`
      );
      let locked = false;
      for await (const line of linesA) {
        if (line === 'L7_LOW_LOCKED') {
          locked = true;
          break;
        }
      }
      if (!locked) throw Error(`AUDIT_L7 connA did not lock psLow: ${errA}`);
      // Pass players in REVERSED order [pHigh, pLow]; pre-lock ORDER BY s.id
      // must block on psLow BEFORE locking psHigh.
      connB.stdin.end(
        `BEGIN;\nSET LOCAL lock_timeout = '5s';\nSELECT public.fn_lightning_presence_report(sim.c(), ARRAY['${pHigh}', '${pLow}']::uuid[], ARRAY[]::uuid[], clock_timestamp());\nCOMMIT;\n`
      );
      let waiting = false;
      for (let i = 0; i < 40; i++) {
        const w = query(
          'after',
          "SELECT count(*) FROM pg_stat_activity WHERE datname = 'after' AND wait_event_type = 'Lock' AND query LIKE '%fn_lightning_presence_report%';",
          ['-At']
        ).trim();
        if (Number(w) > 0) {
          waiting = true;
          break;
        }
        await new Promise((r) => setTimeout(r, 50));
      }
      if (!waiting)
        throw Error(`AUDIT_L7 connB did not block waiting for psLow before psHigh: ${errB}`);
      // If connB had locked psHigh first, locking psHigh here would 40P01 deadlock!
      connA.stdin.end(
        `SET LOCAL lock_timeout = '3s';\nSELECT id FROM public.lightning_pool_session WHERE id = '${psHigh}' FOR UPDATE;\nCOMMIT;\n`
      );
      const [codeA, codeB] = await Promise.all([doneA, doneB]);
      if (codeA !== 0 || codeB !== 0) {
        throw Error(
          `AUDIT_L7 presence_report reversed-array lock-order failed: codeA=${codeA} errA=${errA} codeB=${codeB} errB=${errB}`
        );
      }
      query(
        'after',
        `SELECT sim.ok(
          (SELECT count(*) FROM public.lightning_pool_session WHERE id IN ('${psLow}','${psHigh}') AND disconnected_at IS NOT NULL) = 2,
          'AUDIT_L7 presence_report serialized cleanly without 40P01'
        );`
      );
      console.log('AUDIT_L7_PRESENCE_REPORT_REVERSED_ARRAY_NO_DEADLOCK_PASS');
    } finally {
      if (!connA.stdin.writableEnded) connA.stdin.end('ROLLBACK;\n');
      if (!connB.stdin.writableEnded) connB.stdin.end('ROLLBACK;\n');
      await Promise.all([doneA, doneB]);
    }
  }

  await runAuditL4();
  await runAuditL5();
  await runAuditL6();
  await runAuditL7();

  // =========================================================================
  // 20261213174500: Classic Cash / Must Move active blind-off leave_pending
  // parity in fn_lightning_alert_sweep (Section B9 raise + Section C resolve).
  // =========================================================================
  const alertSweepSig = 'public.fn_lightning_alert_sweep(timestamp with time zone)';
  const alertSweepPre = query('after', `SELECT md5(pg_get_functiondef('${alertSweepSig}'::regprocedure));`, [
    '-At',
  ]).trim();
  if (alertSweepPre !== 'acc803e6716136217404044717e06ca4') {
    throw Error(`20261213174500 pre-image mismatch: got=${alertSweepPre}`);
  }
  const classicBlindOffSeed = `
    SELECT sim.wave2_reset();
    DELETE FROM public.financial_alerts;
    UPDATE public.cash_games SET cluster_mode = 'must_move', lightning_enabled = false WHERE id = sim.c();
    UPDATE public.table_seats SET leave_pending = true, is_sitting_out = true WHERE table_id = sim.t() AND user_id = sim.h();
    INSERT INTO public.seat_departure_requests(occupancy_id, user_id, table_id, seat_number, leave_mode, created_at)
    SELECT occupancy_id, user_id, table_id, seat_number, 'voluntary', now() - interval '8 minutes'
      FROM public.table_seats WHERE table_id = sim.t() AND user_id = sim.h();
    UPDATE public.cash_player_session
       SET hr_blind_off = true,
           hr_engine_ack = true,
           opened_at = now() - interval '25 minutes',
           hr_started_at = now() - interval '15 minutes',
           stay_last_tick_at = now() - interval '2 minutes'
     WHERE player_id = sim.h() AND closed_at IS NULL;
  `;
  // BEFORE 20261213174500: healthy active Classic blind-off falsely raises stuck_leave_pending.
  query(
    'after',
    `
    ${classicBlindOffSeed}
    SELECT public.fn_lightning_alert_sweep(now());
    SELECT sim.ok(
      (SELECT count(*) FROM public.financial_alerts
        WHERE source = 'lightning_alerts' AND context ->> 'check' = 'stuck_leave_pending'
          AND resolved IS NOT TRUE) = 1,
      'A9 before-fix false positive on healthy Classic blind-off reproduced'
    );
    `
  );
  console.log('A9_BEFORE_FALSE_POSITIVE_REPRODUCED');

  const alertSweepFixSql = migrationText('20261213174500');
  query('after', "SELECT set_config('test.engine','true',false);\n" + alertSweepFixSql);
  const alertSweepAgain = spawnSync(path.join(pg, 'psql'), psql('after'), {
    input: "SELECT set_config('test.engine','true',false);\n" + alertSweepFixSql,
    encoding: 'utf8',
    ...identity,
  });
  if (alertSweepAgain.status === 0 || !/LIGHTNING_ALERT_SWEEP_PREIMAGE_DRIFTED/.test(alertSweepAgain.stderr)) {
    throw Error('20261213174500 did not refuse a changed installed image');
  }
  for (const [, predicate] of alertSweepFixSql.matchAll(/^-- @live-proof: (.+)$/gm)) {
    if (query('after', 'SELECT (' + predicate + ');', ['-At']).trim() !== 't')
      throw Error('Installed 20261213174500 @live-proof predicate failed: ' + predicate);
  }
  const alertSweepAcl = query(
    'after',
    `SELECT prosecdef, has_function_privilege('anon', '${alertSweepSig}'::regprocedure, 'EXECUTE'), has_function_privilege('authenticated', '${alertSweepSig}'::regprocedure, 'EXECUTE'), has_function_privilege('service_role', '${alertSweepSig}'::regprocedure, 'EXECUTE') FROM pg_proc WHERE oid = '${alertSweepSig}'::regprocedure;`,
    ['-At', '-F', ',']
  ).trim();
  if (alertSweepAcl !== 't,f,f,t') {
    throw Error(`20261213174500 secdef/ACL drift: got=${alertSweepAcl}`);
  }

  // AFTER 20261213174500:
  // 1. Existing open false-positive alert auto-resolves in Section C when seat is actively blinding off.
  // 2. Fresh sweep on healthy active Classic blind-off raises 0 alerts.
  // 3. Stalled Classic blind-off (>10m without progress) raises 1 alert, then resumes -> auto-resolves.
  // 4. Asked-before-HR exempt seat raises 1 alert.
  // 5. Forced leave_mode raises 1 alert.
  // 6. Active Lightning cluster raises 1 alert even with hr_blind_off=true.
  // 7. Missing seat_departure_requests row (NULL sdr join) raises 1 alert.
  query(
    'after',
    `
    SELECT public.fn_lightning_alert_sweep(now());
    SELECT sim.ok(
      (SELECT count(*) FROM public.financial_alerts
        WHERE source = 'lightning_alerts' AND context ->> 'check' = 'stuck_leave_pending'
          AND resolved IS NOT TRUE) = 0
      AND (SELECT count(*) FROM public.financial_alerts
        WHERE source = 'lightning_alerts' AND context ->> 'check' = 'stuck_leave_pending'
          AND resolved IS TRUE) = 1,
      'A9a active Classic blind-off auto-resolves prior false-positive alert and stays clear'
    );

    -- Stalled Classic blind-off (>10m without progress) MUST alert, then resuming progress MUST auto-resolve.
    DELETE FROM public.financial_alerts;
    UPDATE public.cash_player_session
       SET stay_last_tick_at = now() - interval '12 minutes'
     WHERE player_id = sim.h() AND closed_at IS NULL;
    SELECT public.fn_lightning_alert_sweep(now());
    SELECT sim.ok(
      (SELECT count(*) FROM public.financial_alerts
        WHERE source = 'lightning_alerts' AND context ->> 'check' = 'stuck_leave_pending'
          AND resolved IS NOT TRUE) = 1,
      'A9b stalled Classic blind-off (>10m) raises stuck_leave_pending'
    );
    UPDATE public.cash_player_session
       SET stay_last_tick_at = now() - interval '1 minute'
     WHERE player_id = sim.h() AND closed_at IS NULL;
    SELECT public.fn_lightning_alert_sweep(now());
    SELECT sim.ok(
      (SELECT count(*) FROM public.financial_alerts
        WHERE source = 'lightning_alerts' AND context ->> 'check' = 'stuck_leave_pending'
          AND resolved IS NOT TRUE) = 0,
      'A9c resumed Classic blind-off auto-resolves stuck_leave_pending'
    );

    -- Asked-before-HR exempt seat (sdr.created_at <= hr_started_at) MUST alert.
    DELETE FROM public.financial_alerts;
    UPDATE public.cash_player_session
       SET hr_started_at = now() - interval '7 minutes'
     WHERE player_id = sim.h() AND closed_at IS NULL;
    SELECT public.fn_lightning_alert_sweep(now());
    SELECT sim.ok(
      (SELECT count(*) FROM public.financial_alerts
        WHERE source = 'lightning_alerts' AND context ->> 'check' = 'stuck_leave_pending'
          AND resolved IS NOT TRUE) = 1,
      'A9d asked-before-HR exempt leave_pending raises stuck_leave_pending'
    );

    -- Forced admin kick MUST alert.
    DELETE FROM public.financial_alerts;
    UPDATE public.cash_player_session
       SET hr_started_at = now() - interval '15 minutes'
     WHERE player_id = sim.h() AND closed_at IS NULL;
    UPDATE public.seat_departure_requests SET leave_mode = 'forced' WHERE user_id = sim.h();
    SELECT public.fn_lightning_alert_sweep(now());
    SELECT sim.ok(
      (SELECT count(*) FROM public.financial_alerts
        WHERE source = 'lightning_alerts' AND context ->> 'check' = 'stuck_leave_pending'
          AND resolved IS NOT TRUE) = 1,
      'A9e forced leave_mode raises stuck_leave_pending'
    );

    -- Active Lightning cluster MUST alert even with hr_blind_off=true.
    DELETE FROM public.financial_alerts;
    UPDATE public.seat_departure_requests SET leave_mode = 'voluntary' WHERE user_id = sim.h();
    UPDATE public.cash_games SET cluster_mode = 'lightning', lightning_enabled = true WHERE id = sim.c();
    SELECT public.fn_lightning_alert_sweep(now());
    SELECT sim.ok(
      (SELECT count(*) FROM public.financial_alerts
        WHERE source = 'lightning_alerts' AND context ->> 'check' = 'stuck_leave_pending'
          AND resolved IS NOT TRUE) = 1,
      'A9f active Lightning cluster leave_pending raises stuck_leave_pending'
    );

    -- Missing seat_departure_requests row (NULL sdr join) MUST alert.
    DELETE FROM public.financial_alerts;
    UPDATE public.cash_games SET cluster_mode = 'must_move', lightning_enabled = false WHERE id = sim.c();
    DELETE FROM public.seat_departure_requests WHERE user_id = sim.h();
    UPDATE public.table_seats SET joined_at = now() - interval '25 minutes' WHERE table_id = sim.t() AND user_id = sim.h();
    SELECT public.fn_lightning_alert_sweep(now());
    SELECT sim.ok(
      (SELECT count(*) FROM public.financial_alerts
        WHERE source = 'lightning_alerts' AND context ->> 'check' = 'stuck_leave_pending'
          AND resolved IS NOT TRUE) = 1,
      'A9g missing seat_departure_requests row raises stuck_leave_pending'
    );
    `
  );
  console.log('A9_CLASSIC_BLINDOFF_LEAVE_PENDING_PARITY_PASS');

  console.log(
    'LIGHTNING_WAVE2_AUDIT_QUALIFIED: all 17 functions, 3 partial indexes, A1-A9, and L1-L7 proved on PG 17'
  );

  // When server dependencies are installed (local checkout / full CI shards),
  // also execute the real ServerTableEngine + LightningRegistry <-> PG17 E2E proof.
  if (fs.existsSync(path.join(root, 'server/node_modules/.bin/vitest'))) {
    const e2e = spawnSync(
      process.execPath,
      [path.join(root, 'scripts/qualify-lightning-engine-e2e.mjs')],
      {
        stdio: 'inherit',
        env: { ...process.env, PG_BIN: pg, TMPDIR: base },
      }
    );
    if (e2e.status !== 0) {
      throw Error(`qualify-lightning-engine-e2e.mjs failed with exit ${e2e.status}`);
    }
  }
} finally {
  if (started) run('pg_ctl', ['-D', path.join(dir, 'data'), '-m', 'immediate', '-w', 'stop']);
  fs.rmSync(dir, { recursive: true, force: true });
}

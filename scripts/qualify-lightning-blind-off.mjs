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

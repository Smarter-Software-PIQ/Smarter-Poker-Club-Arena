#!/usr/bin/env node
/** Actual PostgreSQL 17, exact production preimages and the verbatim migration.
 * Uses node-postgres so the proof needs server binaries, not a psql wrapper.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const parent = process.env.TMPDIR || process.env.RUNNER_TEMP;
assert.ok(parent, 'Set TMPDIR to owned scratch or provider runner temp');
const bin = process.env.PG_BIN || '/usr/lib/postgresql/17/bin';
assert.match(
  execFileSync(join(bin, 'postgres'), ['--version'], { encoding: 'utf8' }),
  /PostgreSQL\) 17\./
);
mkdirSync(parent, { recursive: true });
const dir = mkdtempSync(join(parent, 'drills-'));
const port = Number(process.env.PG_TEST_PORT || '55419');
assert.ok(
  Number.isInteger(port) && port > 1023 && port < 65536,
  'Valid private test port required'
);
const data = join(dir, 'd');
const run = (name, args) =>
  execFileSync(join(bin, name), args, { encoding: 'utf8', stdio: 'pipe', timeout: 60000 });
const migrationPath =
  'supabase/migrations/20261210154729_digest_excludes_explicit_synthetic_drills.sql';
const migration = readFileSync(join(root, migrationPath), 'utf8');
const preimages = readFileSync(
  join(root, 'tests/fixtures/digest-explicit-synthetic-drill-preimages.sql'),
  'utf8'
);
const signatures = [
  'public.fn_sp_daily_metrics_compute(date)',
  'public.fn_sp_digest_attention(date,jsonb)',
  'public.fn_sp_original_alert_proof(bigint)',
];
const expectedBefore = [
  '3d96a4be7c870c05501dd5a74b4dd473',
  '04eb6674f185bf73fffde755373cbe1d',
  '16ff998693e6b46df2f4cf3930f9f064',
];
let started = false;
let client;
try {
  run('initdb', [
    '-D',
    data,
    '-U',
    'postgres',
    '-A',
    'trust',
    '--no-locale',
    '--no-sync',
    '--encoding=UTF8',
  ]);
  run('pg_ctl', [
    '-D',
    data,
    '-l',
    join(dir, 'postgres.log'),
    '-o',
    `-c unix_socket_directories='' -h 127.0.0.1 -p ${port} -c shared_buffers=16MB -F`,
    '-w',
    'start',
  ]);
  started = true;
  client = new pg.Client({
    host: '127.0.0.1',
    port,
    user: 'postgres',
    database: 'postgres',
    statement_timeout: 8000,
  });
  await client.connect();
  const q = (sql, values) => client.query(sql, values);
  const scalar = async (sql, values) => Object.values((await q(sql, values)).rows[0])[0];
  const definition = (sig) => scalar('SELECT pg_get_functiondef($1::regprocedure)', [sig]);
  const proof = (id) => scalar('SELECT public.fn_sp_original_alert_proof($1)', [id]);
  await q(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    CREATE SCHEMA smarter_private;
    CREATE TABLE operational_alert_events(id bigint PRIMARY KEY,source text,event_key text,status text,
      alertname text,severity text,received_at timestamptz,last_received_at timestamptz,
      delivery_count integer,investigation_status text,payload jsonb,investigation jsonb,investigation_touched_at timestamptz);
    CREATE TABLE sp_daily_metrics(day date,metrics jsonb,attention jsonb,computed_at timestamptz,compute_ms integer);
    CREATE TABLE sp_daily_digest_runs(day date,status text);
    CREATE TABLE ca_drift_incidents(id uuid,status text,resolved_at timestamptz,deadline_at timestamptz);
    CREATE TABLE tournaments(id uuid,name text,tournament_type text,status text,started_at timestamptz);
    CREATE TABLE cashout_requests(completed_at timestamptz,cancelled_at timestamptz,status text,created_at timestamptz);
    CREATE TABLE settlement_invoices(invoice_type text,created_at timestamptz,message_sent boolean);
    CREATE TABLE wheel_configs(enabled boolean,exposure_allowance_chips numeric);
    CREATE TABLE diamond_game_configs(enabled boolean,exposure_allowance_chips numeric);
    CREATE TABLE client_error_events(received_at timestamptz,occurrences integer,automated boolean);
    CREATE FUNCTION fn_sp_setting(text,numeric) RETURNS numeric LANGUAGE sql AS $$ SELECT $2 $$;
    CREATE FUNCTION fn_diamond_spins_allowance_floor() RETURNS numeric LANGUAGE sql AS $$ SELECT 2500 $$;
    CREATE FUNCTION fn_sp_midway_free_buy_watch() RETURNS jsonb LANGUAGE sql AS $$ SELECT '[]'::jsonb $$;
    SET check_function_bodies=off;
  `);
  await q(preimages);
  for (let i = 0; i < signatures.length; i++) {
    assert.equal(
      await scalar('SELECT md5(pg_get_functiondef($1::regprocedure))', [signatures[i]]),
      expectedBefore[i]
    );
    await q(
      `REVOKE ALL ON FUNCTION ${signatures[i]} FROM PUBLIC,anon,authenticated; GRANT EXECUTE ON FUNCTION ${signatures[i]} TO service_role;`
    );
  }
  const authority = () =>
    scalar(
      `SELECT jsonb_agg(jsonb_build_object('oid',oid,'owner',proowner,'acl',proacl,'definer',prosecdef,'config',proconfig) ORDER BY oid) FROM pg_proc WHERE oid=ANY($1::regprocedure[])`,
      [signatures]
    );
  const previousAuthority = await authority();
  const evidence = {
    root_cause: 'Engine crash alarm drill (synthetic), not a production outage.',
    evidence:
      'Explicit drill=true, outage:drill identity and independent matching recovery; zero production engine failure.',
    closed_by: 'alerts-inbox-reader',
    verified_at: '2026-12-10T06:30:07Z',
  };
  const add = async (
    id,
    name,
    payload = {},
    investigationStatus = 'new',
    received = '2026-12-09T12:00:00Z',
    source = 'engine-crash-alarm',
    status = 'firing',
    investigation = {}
  ) =>
    q(
      `INSERT INTO operational_alert_events(id,source,event_key,status,alertname,severity,received_at,last_received_at,delivery_count,investigation_status,payload,investigation,investigation_touched_at)
    VALUES($1,$2,$3,$4,$5,'critical',$6,$6,1,$7,$8,$9,'2026-12-10T06:30:08Z')`,
      [
        id,
        source,
        `outage:${id}`,
        status,
        name,
        received,
        investigationStatus,
        payload,
        investigation,
      ]
    );
  await add(
    455204,
    'EngineCrashAlarmDrill',
    { drill: true },
    'test',
    '2026-12-09T21:03:43Z',
    'engine-crash-alarm',
    'firing',
    evidence
  );
  await add(
    455208,
    'EngineCrashAlarmDrill',
    { drill: true },
    'test',
    '2026-12-09T22:13:46Z',
    'engine-crash-alarm',
    'firing',
    evidence
  );
  await add(
    455205,
    'EngineCrashAlarmDrill',
    { resolves: 'outage:455204', resolved_at: '2026-12-09T21:04:00Z', drill: true },
    'test',
    '2026-12-09T21:04:00Z',
    'engine-crash-alarm',
    'resolved',
    evidence
  );
  await q("UPDATE operational_alert_events SET event_key='outage:455204:resolved' WHERE id=455205");
  await add(1, 'EngineUnreachable');
  await add(2, 'EngineUnreachable');
  await add(3, 'SsdVolumeUnusable');
  for (let i = 10; i < 15; i++) await add(i, 'EngineUnreachable', {}, 'new', '2026-12-08T12:00Z');
  await add(
    20,
    'SsdVolumeUnusable',
    { drill: true },
    'test',
    '2026-12-08T12:00Z',
    'engine-crash-alarm',
    'firing',
    evidence
  );
  // Execute the literal production subqueries rather than a reimplementation.
  const counts = async () => {
    const def = await definition(signatures[0]);
    const block = def
      .slice(def.indexOf("    'alerts_new'"), def.indexOf("    'alerts_fixed'"))
      .trim()
      .replace(/,$/, '');
    const window =
      " FROM (SELECT '2026-12-09T06:00Z'::timestamptz s,'2026-12-10T06:00Z'::timestamptz e) observed_window";
    const result = await scalar(`SELECT jsonb_build_object(${block})${window}`);
    const distinct = def.match(
      /'\{alerts_new,critical_distinct\}', to_jsonb\(\((SELECT[\s\S]*?)\)\)\);/
    )[1];
    result.critical_distinct = Number(await scalar(`SELECT (${distinct})${window}`));
    const fixed = def
      .slice(def.indexOf("    'alerts_fixed'"), def.indexOf("    'financial_alerts_new'"))
      .trim()
      .replace(/,$/, '');
    const restarts = def
      .slice(
        def.indexOf("    'engine_restarts_outside_break'"),
        def.indexOf("    'financial_alerts_open_actionable'")
      )
      .trim()
      .replace(/,$/, '');
    Object.assign(result, await scalar(`SELECT jsonb_build_object(${fixed},${restarts})${window}`));
    return result;
  };
  const attention = (health) =>
    scalar("SELECT public.fn_sp_digest_attention('2026-12-09',$1)", [{ health }]);
  const rising = async (health) =>
    (await attention(health)).find((x) => x.rule === 'critical_alert_rising');
  const before = await counts();
  assert.equal(
    before.alerts_new.critical,
    5,
    'reproduce two drills inflating three production failures'
  );
  assert.equal(before.critical_distinct, 3);
  assert.deepEqual(before.alert_names, {
    EngineCrashAlarmDrill: 2,
    EngineUnreachable: 2,
    SsdVolumeUnusable: 1,
  });
  assert.equal((await proof(455204)).reviewed, false, 'reproduce ignored substantive test review');
  assert.equal(
    (await proof(455204)).recovered,
    true,
    'reproduce drill presented as recovered production outage'
  );
  assert.equal(
    (await rising(before)).detail.source_events.some((x) => x.alertname === 'SsdVolumeUnusable'),
    false,
    'synthetic history hid the first real occurrence'
  );
  await q('INSERT INTO sp_daily_metrics VALUES($1,$2,$3,now(),1)', [
    '2026-12-09',
    { health: before },
    JSON.stringify(await attention(before)),
  ]);
  const originalRows = await scalar(
    'SELECT jsonb_agg(to_jsonb(e) ORDER BY id) FROM operational_alert_events e'
  );
  const storedMetrics = await scalar('SELECT to_jsonb(m) FROM sp_daily_metrics m');
  // Drift in a later edited function must roll back the earlier function edit.
  const originalAttention = await definition(signatures[1]);
  await q(originalAttention.replace('  RETURN a;', '  -- concurrent source change\n  RETURN a;'));
  await assert.rejects(q(migration), /SYNTHETIC_DRILL_PREIMAGE_CHANGED: fn_sp_digest_attention/);
  await q('ROLLBACK');
  assert.equal(
    await scalar('SELECT md5(pg_get_functiondef($1::regprocedure))', [signatures[0]]),
    expectedBefore[0]
  );
  await q(originalAttention);
  await q(migration);
  const after = await counts();
  assert.deepEqual(after.alerts_new, { critical: 3, warning: 0 });
  assert.equal(after.critical_distinct, 2);
  assert.deepEqual(after.alert_names, { EngineUnreachable: 2, SsdVolumeUnusable: 1 });
  assert.equal(
    after.alerts_top.reduce((sum, x) => sum + x.n, 0),
    3
  );
  assert.deepEqual(
    await authority(),
    previousAuthority,
    'no owner/ACL/OID/definer/search-path change'
  );
  assert.deepEqual(
    await scalar('SELECT jsonb_agg(to_jsonb(e) ORDER BY id) FROM operational_alert_events e'),
    originalRows
  );
  assert.deepEqual(
    await scalar('SELECT to_jsonb(m) FROM sp_daily_metrics m'),
    storedMetrics,
    'historical metrics remain immutable'
  );
  const reviewed = await proof(455204);
  assert.deepEqual(
    {
      kind: reviewed.kind,
      reviewed: reviewed.reviewed,
      verified: reviewed.verified,
      recovered: reviewed.recovered,
    },
    { kind: 'synthetic_drill', reviewed: true, verified: false, recovered: false }
  );
  assert.match(reviewed.reference, /^Reviewed synthetic drill:/);
  const current = await rising(after);
  assert.deepEqual(current.detail.source_events, [
    { alertname: 'SsdVolumeUnusable', expected_count: 1, event_ids: [3] },
  ]);
  const legacy = await rising(before);
  assert.deepEqual(
    legacy.detail.source_events.find((x) => x.alertname === 'EngineCrashAlarmDrill'),
    { alertname: 'EngineCrashAlarmDrill', expected_count: 2, event_ids: [455204, 455208] }
  );
  // A recovery of an ordinary real outage still does not prove a repair.
  await add(
    4,
    'EngineUnreachable',
    { resolves: 'outage:1', resolved_at: '2026-12-09T12:01Z' },
    'new',
    '2026-12-09T12:01Z',
    'engine-crash-alarm',
    'resolved'
  );
  await q("UPDATE operational_alert_events SET event_key='outage:1:resolved' WHERE id=4");
  assert.equal((await proof(1)).recovered, true);
  assert.equal((await proof(1)).verified, false);
  assert.equal((await proof(1)).reviewed, false);
  // False/malformed flags and a Drill suffix cannot suppress a real alert.
  await add(100, 'MixedDrill', { drill: 'true' });
  await add(101, 'MixedDrill', { drill: true });
  await add(102, 'MixedDrill', {}, 'test');
  await add(103, 'FalseFlagDrill', { drill: false });
  await add(104, 'UnknownPayloadDrill', null, null);
  assert.deepEqual(
    (await rising({ alert_names: { MixedDrill: 1 } })).detail.source_events[0].event_ids,
    [100]
  );
  assert.deepEqual(
    (await rising({ alert_names: { MixedDrill: 3 } })).detail.source_events[0].event_ids,
    [100, 101, 102]
  );
  for (const id of [101, 102]) {
    const p = await proof(id);
    assert.equal(p.reviewed, false);
    assert.equal(p.verified, false);
    assert.equal(p.recovered, false);
    assert.equal(p.kind, 'synthetic_drill');
  }
  for (const id of [100, 103, 104]) assert.equal((await proof(id)).kind, null);
  assert.equal((await counts()).alert_names.MixedDrill, 1);
  assert.equal((await counts()).alert_names.FalseFlagDrill, 1);
  assert.equal((await counts()).alert_names.UnknownPayloadDrill, 1);
  // Old delivery-count cohorts also retain their recovery twin IDs.
  assert.deepEqual(
    (await rising({ alert_names: { EngineCrashAlarmDrill: 3 } })).detail.source_events[0].event_ids,
    [455204, 455205, 455208]
  );
  const rejectReview = async (change) => {
    await q('BEGIN');
    await q(change);
    const p = await proof(455204);
    assert.equal(p.reviewed, false);
    assert.equal(p.verified, false);
    assert.equal(p.recovered, false);
    await q('ROLLBACK');
  };
  await rejectReview("UPDATE operational_alert_events SET investigation='{}' WHERE id=455204");
  await rejectReview(
    "UPDATE operational_alert_events SET investigation=jsonb_set(investigation,'{evidence}','\"short\"') WHERE id=455204"
  );
  await rejectReview(
    "UPDATE operational_alert_events SET investigation=jsonb_set(investigation,'{closed_by}','\"\"') WHERE id=455204"
  );
  await rejectReview(
    "UPDATE operational_alert_events SET investigation=jsonb_set(investigation,'{verified_at}','\"invalid\"') WHERE id=455204"
  );
  await rejectReview(
    "UPDATE operational_alert_events SET investigation=jsonb_set(investigation,'{verified_at}','\"2099-01-01T00:00:00Z\"') WHERE id=455204"
  );
  await rejectReview(
    "UPDATE operational_alert_events SET last_received_at='2026-12-10T07:00Z',delivery_count=2 WHERE id=455204"
  );
  await rejectReview(
    "UPDATE operational_alert_events SET investigation_touched_at='2026-12-08T06:30Z' WHERE id=455204"
  );
  await rejectReview(
    "UPDATE operational_alert_events SET investigation_status='verified_fixed' WHERE id=455204"
  );
  // Directly connected counts cannot reintroduce drill-as-repair or restart.
  await add(110, 'EngineRestartedOutsideTheBreak', { drill: true }, 'verified_fixed');
  await add(111, 'EngineRestartedOutsideTheBreak', {}, 'verified_fixed');
  await q(
    "UPDATE operational_alert_events SET investigation_touched_at='2026-12-09T12:01Z' WHERE id IN(110,111)"
  );
  const connected = await counts();
  assert.equal(connected.alerts_fixed, 1);
  assert.equal(connected.engine_restarts_outside_break, 1);
  assert.equal((await proof(110)).verified, false);
  assert.equal((await proof(111)).verified, true);
  for (const expression of [...migration.matchAll(/^-- @live-proof: (.*)$/gm)].map((x) => x[1]))
    assert.equal(await scalar(`SELECT ${expression}`), true);
  await assert.rejects(q(migration), /SYNTHETIC_DRILL_PREIMAGE_CHANGED/);
  await q('ROLLBACK');
  assert.deepEqual(await authority(), previousAuthority);
  console.log(
    JSON.stringify({
      status: 'PASS',
      postgres: await scalar('SHOW server_version'),
      beforeCritical: 5,
      afterCritical: 3,
      reviewedDrills: 2,
      verifiedDrills: 0,
      productionHistory: true,
      exactOldCohorts: true,
      malformedStaleAndFutureReviewRefused: true,
      ordinaryRecoveryPreserved: true,
      connectedCounts: true,
      sourceRowsAndStoredMetricsUnchanged: true,
      authorityPreserved: true,
      concurrentDriftAtomicRollback: true,
      replayRefused: true,
    })
  );
} catch (error) {
  if (existsSync(join(dir, 'postgres.log')))
    console.error(readFileSync(join(dir, 'postgres.log'), 'utf8'));
  throw error;
} finally {
  if (client) await client.end();
  if (started) run('pg_ctl', ['-D', data, '-m', 'immediate', '-w', 'stop']);
  rmSync(dir, { recursive: true, force: true });
}

#!/usr/bin/env node
/** Real SSD producer SQL through the maintained Reliability Controller intake.
 * Disposable PostgreSQL 17 only; no production credentials or outbound sender.
 * The existing production-object fixture retains the actual inbox writer. The
 * controller migration owns episode ordering, scope, intake and transitions.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { Client } = require('pg');
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const parent = process.env.TMPDIR || process.env.RUNNER_TEMP;
assert(parent, 'Set TMPDIR to task-owned scratch');
const pg = process.env.PG_BIN || '/usr/lib/postgresql/17/bin';
const port = 5432; // Names the private socket only.
const scratch = mkdtempSync(path.resolve(parent, 'ssd-pg-'));
const data = path.join(scratch, 'data');
let started = false;
let client;
let passed = 0;
const run = (name, args) => execFileSync(path.join(pg, name), args, { encoding: 'utf8', timeout: 60000 });
const sqlFor = (name, key, status, payload) => execFileSync(process.env.PYTHON || 'python3', ['-B', '-c',
  'import importlib.util,json,sys; s=importlib.util.spec_from_file_location("watch",sys.argv[1]); m=importlib.util.module_from_spec(s); s.loader.exec_module(m); print(m.sql_for(*json.loads(sys.argv[2])))',
  path.join(root, 'operations/ops-mac/ssd-watch/ssd-watch.py'),
  JSON.stringify([name, key, status, 'critical', payload]),
], { encoding: 'utf8', timeout: 10000 }).trim();
const ok = message => { passed++; console.log('ok - ' + message); };
const since = '2026-12-10T05:00:00+00:00';
const later = '2026-12-10T06:00:00+00:00';
const cleared = '2026-12-10T07:00:00+00:00';
const name = 'SsdVolumeUnusable';
const source = 'mac-studio.ssd-watch';
const firingKey = (volume, when = since) => `volume:${volume}:${when}:firing`;
const firing = (volume, when = since) => sqlFor(name, firingKey(volume, when), 'firing', {
  volume, since: when, error: "diskutil timeout; quote ' remains data", uuid: volume,
});
const resolution = (volume, when = since, extra = {}) => sqlFor(name, `volume:${volume}:${when}:resolved`, 'resolved', {
  condition: 'volume:' + volume, since: when, cleared_at: cleared, ...extra,
});
try {
  assert.match(run('postgres', ['--version']), /PostgreSQL\) 17\./, 'PostgreSQL 17 required');
  run('initdb', ['-D', data, '-U', 'postgres', '-A', 'trust', '--no-locale', '-E', 'UTF8']);
  // PostgreSQL starts in its data directory. Its parent is this test's private socket directory.
  const log = path.join(scratch, 'server.log');
  try {
    run('pg_ctl', ['-D', data, '-l', log, '-o', `-c listen_addresses='' -k .. -p ${port}`, '-w', 'start']);
  } catch (error) {
    try { console.error(readFileSync(log, 'utf8')); } catch { /* no server log before exec */ }
    throw error;
  }
  started = true;
  client = new Client({ host: scratch, port, user: 'postgres', database: 'postgres', connectionTimeoutMillis: 5000 });
  await client.connect();
  await client.query("SET statement_timeout='10s'; SET timezone='UTC'");
  for (const file of [
    'scripts/ci/fixtures/reliability-controller-production-objects.sql',
    'supabase/migrations/20261110000020_reliability_controller_stage_b.sql',
  ]) await client.query(readFileSync(path.join(root, file), 'utf8'));
  const rows = async query => (await client.query(query)).rows;
  const event = async key => (await client.query('SELECT * FROM public.operational_alert_events WHERE source=$1 AND event_key=$2', [source, key])).rows[0];
  const state = async id => (await client.query(`SELECT i.id,i.status,i.resolution_state,i.scope
    FROM smarter_private.reliability_incidents i JOIN smarter_private.reliability_observations o ON o.incident_id=i.id
    WHERE o.inbox_event_id=$1 ORDER BY o.id DESC LIMIT 1`, [id])).rows[0];

  // Reproduce the old producer protocol, not a mocked interpretation of it.
  await client.query('SELECT public.fn_record_operational_alert($1,$2,$3,$4,$5,$6)',
    [source, 'volume:legacy:' + since + ':firing', name, 'firing', 'critical', { volume: 'legacy', since }]);
  const old = await event('volume:legacy:' + since + ':firing');
  await client.query('SELECT public.fn_record_operational_alert($1,$2,$3,$4,$5,$6)',
    [source, 'volume:legacy:' + since + ':resolved', name, 'resolved', 'critical', { condition: 'volume:legacy', since, cleared_at: cleared }]);
  assert.equal((await event(old.event_key)).status, 'firing');
  assert.notEqual((await state(old.id)).status, 'verifying');
  assert.notEqual((await state(old.id)).status, 'recovered');
  ok('old appended recovery leaves the original firing and cannot establish its recovery');

  await client.query(firing('ssd1_work'));
  const first = await event(firingKey('ssd1_work'));
  const firstState = await state(first.id);
  assert.equal(firstState.scope.scope_id, 'ssd:ssd1_work');
  assert.equal(firstState.scope.host, 'ops-mac-studio');
  await client.query(firing('ssd1_archives'));
  const other = await event(firingKey('ssd1_archives'));
  assert.notEqual((await state(other.id)).id, firstState.id);
  ok('actual intake keeps different SSD volumes in different incident scopes');

  // Simulate server commit followed by a lost client acknowledgement.
  await client.query(firing('ssd1_work'));
  assert.equal((await event(first.event_key)).id, first.id);
  assert.equal(Number((await event(first.event_key)).delivery_count), 1);
  await client.query("UPDATE public.operational_alert_events SET investigation_status='investigating',investigation='{" + '"case":"keep"' + "}'::jsonb WHERE id=" + first.id);
  const before = await event(first.event_key);
  await client.query(resolution('ssd1_work'));
  const after = await event(first.event_key);
  assert.equal(after.status, 'resolved');
  assert.equal(after.investigation_status, 'investigating');
  assert.deepEqual(after.investigation, before.investigation);
  for (const [key, value] of Object.entries(before.payload)) assert.deepEqual(after.payload[key], value);
  assert.equal(after.payload.resolved_at, cleared);
  assert.equal((await state(first.id)).resolution_state, 'none');
  assert.equal((await state(first.id)).status, 'verifying');
  assert.equal((await event(other.event_key)).status, 'firing');
  ok('same-row resolution reaches the real controller and preserves all original evidence and the other drive');

  const count = (await rows('SELECT count(*)::int n FROM smarter_private.reliability_observations'))[0].n;
  await client.query(resolution('ssd1_work'));
  assert.equal((await rows('SELECT count(*)::int n FROM smarter_private.reliability_observations'))[0].n, count);
  assert.deepEqual(await event(first.event_key), after);
  ok('lost resolution acknowledgement is idempotent with no extra observation or altered evidence');

  await client.query(firing('ssd1_work', later));
  const next = await event(firingKey('ssd1_work', later));
  await client.query(resolution('ssd1_work'));
  assert.equal((await event(next.event_key)).status, 'firing');
  ok('a stale retry cannot resolve a later episode');

  await assert.rejects(client.query(resolution('ssd2_work')), /query returned no rows/);
  await client.query("UPDATE public.operational_alert_events SET payload=jsonb_set(payload,'{volume}','\"different\"') WHERE id=" + other.id);
  await assert.rejects(client.query(resolution('ssd1_archives')), /SSD_RECOVERY_IDENTITY_MISMATCH/);
  assert.equal((await event(other.event_key)).status, 'firing');
  ok('missing originals and mismatched volume evidence fail closed atomically');

  const concurrent = new Client({ host: scratch, port, user: 'postgres', database: 'postgres', connectionTimeoutMillis: 5000 });
  await concurrent.connect();
  try {
    await Promise.all([client.query(firing('ssd2_archives')), concurrent.query(firing('ssd2_archives'))]);
    const duplicate = await event(firingKey('ssd2_archives'));
    assert.equal(Number(duplicate.delivery_count), 1);
    assert.equal((await client.query('SELECT count(*)::int n FROM public.operational_alert_events WHERE source=$1 AND event_key=$2', [source, duplicate.event_key])).rows[0].n, 1);
  } finally {
    await concurrent.end();
  }
  ok('concurrent same-key deliveries retain one original observation');

  // No anonymous or player role gains write access from a source-only change.
  const acl = await rows("SELECT has_table_privilege('anon','public.operational_alert_events','UPDATE') a, has_table_privilege('authenticated','public.operational_alert_events','UPDATE') u");
  assert.deepEqual(acl[0], { a: false, u: false });
  assert.equal((await rows('SELECT count(*)::int n FROM public.social_messages'))[0].n, 0);
  ok('player permissions unchanged; isolated observation mode sends no message');
  console.log(JSON.stringify({ passed, postgres: 17, source: 'actual SSD producer and maintained controller intake' }));
} finally {
  if (client) await client.end();
  if (started) run('pg_ctl', ['-D', data, '-m', 'immediate', '-w', 'stop']);
  rmSync(scratch, { recursive: true, force: true });
}

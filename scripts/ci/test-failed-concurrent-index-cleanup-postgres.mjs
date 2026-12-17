#!/usr/bin/env node
/**
 * A failed concurrent build leaves no stub behind, against a real PostgreSQL
 * (failed-concurrent-index-cleanup.mjs).
 *
 * Builds a throwaway cluster with PG_BIN (production's major), makes real
 * INVALID indexes the way production got one (a CREATE INDEX CONCURRENTLY
 * that dies mid-build), and proves:
 *   1. the stub this run's own failed build left is removed and proven gone;
 *   2. an INVALID index that was already there before the build is untouched;
 *   3. a VALID index is untouched;
 *   4. an index on another table than the statement named is untouched;
 *   5. a refused DROP (lock budget) leaves the stub and says so, never throws;
 *   6. readers and writers of the table are not blocked while the drop runs.
 *
 * Usage: PG_BIN=/usr/lib/postgresql/17/bin node scripts/ci/test-failed-concurrent-index-cleanup-postgres.mjs
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';

import {
  readIndexState,
  removeOwnInvalidIndex,
  ownStubDecision,
} from './failed-concurrent-index-cleanup.mjs';

const PG_BIN = process.env.PG_BIN;
if (!PG_BIN) {
  console.error('PG_BIN is required (the directory holding initdb, pg_ctl and postgres).');
  process.exit(2);
}
const work = mkdtempSync(join(tmpdir(), 'own-stub-'));
const data = join(work, 'data');
const port = String(20000 + Math.floor(Math.random() * 20000));
let failures = 0;
const ok = (cond, what) => {
  if (cond) console.log(`ok - ${what}`);
  else {
    failures++;
    console.error(`NOT OK - ${what}`);
  }
};
const bin = (name) => join(PG_BIN, name);
// A postmaster started without a usable locale refuses to start on macOS.
const pgEnv = { ...process.env, LC_ALL: process.env.LC_ALL || 'C' };
function stop() {
  spawnSync(bin('pg_ctl'), ['-D', data, '-m', 'immediate', 'stop'], {
    stdio: 'ignore',
    env: pgEnv,
  });
  rmSync(work, { recursive: true, force: true });
}

try {
  execFileSync(bin('initdb'), ['-D', data, '-U', 'postgres', '-A', 'trust', '--no-sync'], {
    stdio: 'ignore',
    env: pgEnv,
  });
  execFileSync(
    bin('pg_ctl'),
    ['-D', data, '-o', `-p ${port} -c listen_addresses='' -k ${work}`, '-w', 'start'],
    { stdio: 'ignore', env: pgEnv }
  );
  const connect = async () => {
    const c = new pg.Client({
      host: work,
      port: Number(port),
      user: 'postgres',
      database: 'postgres',
    });
    await c.connect();
    return c;
  };
  const client = await connect();
  const IX = { schema: 'public', name: 'idx_stub_probe', table: 'stub_probe' };
  const state = () => readIndexState(client, IX);
  // A build that dies mid-way exactly as a cancelled one does: the stub stays.
  const failingBuild = (name, table = 'stub_probe') =>
    client.query(`CREATE INDEX CONCURRENTLY IF NOT EXISTS ${name} ON public.${table} ((1 / n))`);

  await client.query(`CREATE TABLE public.stub_probe (id int PRIMARY KEY, n int NOT NULL);
    INSERT INTO public.stub_probe SELECT g, g % 5 FROM generate_series(1, 2000) g;
    CREATE TABLE public.other_probe (id int PRIMARY KEY, n int NOT NULL);
    INSERT INTO public.other_probe VALUES (1, 0);`);

  // 1. Our own stub is removed and proven gone.
  let before = await state();
  ok(before.length === 0, 'nothing of that name exists before the build');
  let failed = false;
  await client.query('RESET statement_timeout');
  await failingBuild(IX.name).catch(() => (failed = true));
  ok(failed, 'the build fails mid-way (division by zero on a live row)');
  let left = await state();
  ok(left.length === 1 && left[0].valid === false, 'the failed build left an INVALID index');
  let result = await removeOwnInvalidIndex(client, IX, before);
  ok(
    result.removed === true && result.oid === left[0].oid,
    'the stub is reported removed by its oid'
  );
  ok((await state()).length === 0, 'and it is gone from the catalog');

  // 2. A stub that was already there is somebody else's: untouched.
  await client.query('RESET statement_timeout');
  await failingBuild(IX.name).catch(() => undefined);
  before = await state();
  ok(before.length === 1 && before[0].valid === false, 'an INVALID index exists before this run');
  await client.query('RESET statement_timeout');
  await failingBuild(IX.name).catch(() => undefined);
  result = await removeOwnInvalidIndex(client, IX, before);
  ok(
    result.removed === false && /existed before/.test(result.reason),
    `a stub that was there before is not ours: ${result.reason}`
  );
  ok((await state()).length === 1, 'and it is still in the catalog');
  await client.query('RESET statement_timeout');
  await client.query('DROP INDEX CONCURRENTLY public.idx_stub_probe');

  // 3. A VALID index is never dropped.
  before = await state();
  await client.query('RESET statement_timeout');
  await client.query('CREATE INDEX CONCURRENTLY idx_stub_probe ON public.stub_probe (n)');
  result = await removeOwnInvalidIndex(client, IX, before);
  ok(
    result.removed === false && /VALID/.test(result.reason),
    `a VALID index stays: ${result.reason}`
  );
  ok((await state()).length === 1, 'and it is still in the catalog');
  await client.query('RESET statement_timeout');
  await client.query('DROP INDEX CONCURRENTLY public.idx_stub_probe');

  // 4. A stub on another table than the statement named is not ours.
  before = await state();
  await client.query('RESET statement_timeout');
  await failingBuild(IX.name, 'other_probe').catch(() => undefined);
  result = await removeOwnInvalidIndex(client, IX, before);
  ok(
    result.removed === false && /not the table/.test(result.reason),
    `a stub on another table stays: ${result.reason}`
  );
  await client.query('RESET statement_timeout');
  await client.query('DROP INDEX CONCURRENTLY public.idx_stub_probe');

  // 5 and 6. While a reader's old transaction holds the table, the drop must
  // not block a writer; with the budget exhausted it is refused, not thrown.
  before = await state();
  await client.query('RESET statement_timeout');
  await failingBuild(IX.name).catch(() => undefined);
  const holder = await connect();
  const writer = await connect();
  await holder.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
  await holder.query('SELECT count(*) FROM public.stub_probe');
  // The drop waits for the holder's snapshot; shorten its budget for the test.
  const dropping = (async () => {
    const original = client.query.bind(client);
    client.query = (text, params) =>
      typeof text === 'string' &&
      /set_config\('statement_timeout'/.test(text) &&
      params?.[0] === '60000ms'
        ? original(text, ['1500ms'])
        : original(text, params);
    try {
      return await removeOwnInvalidIndex(client, IX, before);
    } finally {
      client.query = original;
    }
  })();
  await new Promise((r) => setTimeout(r, 300));
  const t0 = Date.now();
  await writer.query("SET statement_timeout = '1s'");
  let wrote = true;
  await writer
    .query('UPDATE public.stub_probe SET n = n WHERE id = 7')
    .catch(() => (wrote = false));
  let read = true;
  await writer.query('SELECT n FROM public.stub_probe WHERE id = 8').catch(() => (read = false));
  ok(
    wrote && read && Date.now() - t0 < 900,
    'a writer and a reader are not queued behind the drop'
  );
  result = await dropping;
  ok(
    result.removed === false && /refused|still in the catalog/.test(result.reason),
    `an exhausted budget is a refusal with a reason, never a throw: ${result.reason}`
  );
  await holder.query('ROLLBACK');
  await holder.end();
  await writer.end();
  // With the old snapshot gone the same call succeeds.
  left = await state();
  if (left.length === 1) {
    // A drop that timed out leaves the index marked not ready; it is still our own stub.
    result = await removeOwnInvalidIndex(client, IX, []);
    ok(result.removed === true, 'once the old snapshot ends the stub is removed');
  }
  ok((await state()).length === 0, 'nothing is left at the end');

  // The pure decision refuses anything that is not a plain, read, invalid, own index.
  ok(ownStubDecision(null, [], IX).drop === false, 'no before-state is never a drop');
  ok(
    ownStubDecision(
      [],
      [
        {
          oid: '1',
          valid: false,
          identity: true,
          backs_constraint: false,
          table_schema: 'public',
          table_name: 'stub_probe',
        },
      ],
      IX
    ).drop === false,
    'an identity index is never a drop'
  );
  await client.end();
} catch (e) {
  failures++;
  console.error(`NOT OK - the native proof could not run: ${e.stack || e.message}`);
} finally {
  stop();
}
if (failures) {
  console.error(`FAILED: ${failures} check(s)`);
  process.exit(1);
}
console.log('PASS: a failed concurrent build leaves no stub behind');

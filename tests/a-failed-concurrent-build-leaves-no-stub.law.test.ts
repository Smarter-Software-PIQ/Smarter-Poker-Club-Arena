/**
 * A FAILED CONCURRENT BUILD LEAVES NO STUB, AND A SIZE CEILING WITH NO SIZES IS NOT A PASS
 * (incident "Merged Migration Not Installed", 2026-12-16, reliability incident 08f6538b).
 *
 * 13:18 Chicago: 20261216163000 sent CREATE INDEX CONCURRENTLY on the 42 GB cash_cluster_events.
 * It ran the applier's whole 600 s statement budget, was cancelled, and left an INVALID index. A
 * second dispatch could not get past it (IF NOT EXISTS skips the build, the validity read refuses),
 * the migration and the two merged behind it stayed uninstalled for three hours and paged three
 * times, the ten-minute build timed out 52 database jobs and slowed every table, and the stub stayed
 * in production for fifteen hours behind a cleanup migration that may only run at 04:00. Four more
 * stubs of the same shape had been on hand_atomic_commits since November.
 *
 * Two holes, each closed where it was:
 *  1. The applier could not remove what its own failed build left. It now does, exactly and only
 *     that (scripts/ci/failed-concurrent-index-cleanup.mjs), proven against a real PostgreSQL by
 *     scripts/ci/test-failed-concurrent-index-cleanup-postgres.mjs.
 *  2. The pre-merge size ceiling of #13490 skips a table it has no size for. With table-stats.json
 *     missing or empty it compared nothing and passed everything. No sizes is now UNKNOWN.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';

import { sliceBetween } from './helpers/sourceWindow';

// @ts-expect-error plain ESM module
import {
  OWN_STUB_DROP_LOCK_TIMEOUT_MS,
  OWN_STUB_DROP_STATEMENT_TIMEOUT_MS,
  ownStubDecision,
  removeOwnInvalidIndex,
} from '../scripts/ci/failed-concurrent-index-cleanup.mjs';
// @ts-expect-error plain ESM module
import { unsizedConcurrentIndexFiles } from '../scripts/ci/migration-guards-before-merge.mjs';
// @ts-expect-error plain ESM module
import { sizeCheckedConcurrentIndexTables } from '../scripts/ci/migration-table-size-and-lock-guard.mjs';

const ROOT = resolve(__dirname, '..');
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8');

const IX = {
  schema: 'public',
  name: 'idx_cash_cluster_events_feeder_abandoned',
  table: 'cash_cluster_events',
};
const stub = (over: Record<string, unknown> = {}) => ({
  oid: '464391856',
  valid: false,
  identity: false,
  backs_constraint: false,
  table_schema: 'public',
  table_name: 'cash_cluster_events',
  ...over,
});

const INCIDENT_A = [
  'CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_cash_cluster_events_feeder_abandoned',
  "  ON public.cash_cluster_events (game_id, at DESC) WHERE kind = 'feeder_abandoned';",
  'BEGIN;',
  'SELECT 1;',
  'COMMIT;',
].join('\n');

/** A scripted session: answers catalog reads from a queue and records every statement sent. */
function session(catalog: Array<unknown[] | Error>, onDrop?: () => void) {
  const sent: string[] = [];
  return {
    sent,
    async query(text: string) {
      sent.push(text.replace(/\s+/g, ' ').trim());
      if (/^DROP INDEX/.test(text)) {
        onDrop?.();
        return { rows: [] };
      }
      if (/FROM pg_index/.test(text)) {
        const next = catalog.shift();
        if (next instanceof Error) throw next;
        return { rows: next ?? [] };
      }
      return { rows: [] };
    },
  };
}

describe('the applier removes exactly the stub its own failed build left', () => {
  it('the 2026-12-16 stub (absent before, INVALID after, on the named table) is its own', () => {
    expect(ownStubDecision([], [stub()], IX)).toEqual({ drop: true, oid: '464391856' });
  });

  it('an index that existed before the build was sent is never touched, VALID or not', () => {
    expect(ownStubDecision([stub()], [stub()], IX).drop).toBe(false);
    expect(ownStubDecision([stub({ valid: true })], [stub({ valid: true })], IX).drop).toBe(false);
  });

  it('a before-state that could not be read is never a drop', () => {
    expect(ownStubDecision(null, [stub()], IX).drop).toBe(false);
    expect(ownStubDecision(undefined as never, [stub()], IX).drop).toBe(false);
  });

  it('a VALID index, an identity or constraint index, another table, two rows or no row are never a drop', () => {
    expect(ownStubDecision([], [stub({ valid: true })], IX).drop).toBe(false);
    expect(ownStubDecision([], [stub({ valid: null })], IX).drop).toBe(false);
    expect(ownStubDecision([], [stub({ identity: true })], IX).drop).toBe(false);
    expect(ownStubDecision([], [stub({ backs_constraint: true })], IX).drop).toBe(false);
    expect(ownStubDecision([], [stub({ table_name: 'hand_history' })], IX).drop).toBe(false);
    expect(ownStubDecision([], [stub({ table_schema: 'smarter_private' })], IX).drop).toBe(false);
    expect(ownStubDecision([], [stub(), stub({ oid: '2' })], IX).drop).toBe(false);
    expect(ownStubDecision([], [], IX).drop).toBe(false);
    expect(ownStubDecision([], [stub({ oid: 'not-an-oid' })], IX).drop).toBe(false);
  });

  it('a name that is not a plain identifier is never interpolated into a DROP', () => {
    expect(ownStubDecision([], [stub()], { ...IX, name: 'x"; DROP TABLE clubs; --' }).drop).toBe(
      false
    );
    expect(ownStubDecision([], [stub()], { ...IX, schema: 'Public' }).drop).toBe(false);
  });

  it('sends one DROP INDEX CONCURRENTLY IF EXISTS under its own budgets, then proves the index gone', async () => {
    const s = session([[stub()], []]);
    await expect(removeOwnInvalidIndex(s, IX, [])).resolves.toEqual({
      removed: true,
      oid: '464391856',
    });
    const drops = s.sent.filter((q) => q.startsWith('DROP'));
    expect(drops).toEqual([
      'DROP INDEX CONCURRENTLY IF EXISTS "public"."idx_cash_cluster_events_feeder_abandoned"',
    ]);
    // CONCURRENTLY is the point: a plain DROP INDEX would queue every reader and writer of the table.
    expect(s.sent.some((q) => /^DROP INDEX (?!CONCURRENTLY)/.test(q))).toBe(false);
    expect(OWN_STUB_DROP_LOCK_TIMEOUT_MS).toBeLessThanOrEqual(5_000);
    expect(OWN_STUB_DROP_STATEMENT_TIMEOUT_MS).toBeLessThanOrEqual(60_000);
  });

  it('says removed only when the catalog proves it, and never retries', async () => {
    const stillThere = session([[stub()], [stub()]]);
    const result = await removeOwnInvalidIndex(stillThere, IX, []);
    expect(result.removed).toBe(false);
    expect(stillThere.sent.filter((q) => q.startsWith('DROP'))).toHaveLength(1);
  });

  it('a refused drop or an unreadable catalog is a reason, never a throw, and sends no second statement', async () => {
    const refused = session([[stub()]], () => {
      throw Object.assign(new Error('canceling statement due to lock timeout'), { code: '55P03' });
    });
    const a = await removeOwnInvalidIndex(refused, IX, []);
    expect(a).toMatchObject({ removed: false });
    expect((a as { reason: string }).reason).toContain('55P03');
    expect(refused.sent.filter((q) => q.startsWith('DROP'))).toHaveLength(1);

    const unreadable = session([new Error('connection terminated')]);
    const b = await removeOwnInvalidIndex(unreadable, IX, []);
    expect(b.removed).toBe(false);
    expect(unreadable.sent.some((q) => q.startsWith('DROP'))).toBe(false);
  });

  it('nothing is sent at all for an index that is not its own', async () => {
    const s = session([[stub()]]);
    const result = await removeOwnInvalidIndex(s, IX, [stub()]);
    expect(result.removed).toBe(false);
    expect(s.sent.some((q) => q.startsWith('DROP'))).toBe(false);
  });

  it('the applier reads the catalog before it sends the build and cleans before it closes the session', () => {
    const applier = read('scripts/ci/apply-recorded-migration.mjs');
    expect(applier).toContain("from './failed-concurrent-index-cleanup.mjs'");
    const loop = applier.slice(applier.indexOf('for (const ix of indexPreamble) {'));
    const readBefore = loop.indexOf('stateBeforeBuild = await readIndexState(client, ix)');
    const build = loop.indexOf('await client.query(ix.statement)');
    const cleanup = loop.indexOf('await removeOwnInvalidIndex(client, ix, stateBeforeBuild)');
    const close = loop.indexOf('await client.end()', cleanup);
    expect(readBefore).toBeGreaterThan(0);
    expect(build).toBeGreaterThan(readBefore);
    expect(cleanup).toBeGreaterThan(build);
    expect(close).toBeGreaterThan(cleanup);
    // The routes with their own exact recovery are left to it.
    expect(loop.slice(0, cleanup)).toContain(
      'cashHashRecoveryDeadline === null && !serialJournalIndex'
    );
    // It still refuses after a failed build: cleaning the stub is not installing the migration.
    expect(
      sliceBetween(loop, 'await removeOwnInvalidIndex(client, ix, stateBeforeBuild)', 'let valid;')
    ).toContain('process.exit(EXIT_REFUSED)');
  });

  it('the native proof runs against PostgreSQL 17 on every pull request that touches the applier', () => {
    const workflow = parse(read('.github/workflows/maintenance-window-migrations.yml'));
    const steps = workflow.jobs.qualify.steps as Array<{
      run?: string;
      env?: Record<string, string>;
    }>;
    const step = steps.find((s) =>
      String(s.run ?? '').includes('scripts/ci/test-failed-concurrent-index-cleanup-postgres.mjs')
    );
    expect(step, 'the native own-stub proof is not wired into the workflow').toBeDefined();
    expect(step!.env?.PG_BIN).toBe('/usr/lib/postgresql/17/bin');
    const paths = workflow.on.pull_request.paths as string[];
    expect(paths).toContain('scripts/ci/failed-concurrent-index-cleanup.mjs');
    expect(paths).toContain('scripts/ci/test-failed-concurrent-index-cleanup-postgres.mjs');
    expect(paths).toContain('scripts/ci/apply-recorded-migration.mjs');
  });
});

describe('a size ceiling with no sizes is not a pass', () => {
  const FILE = '20261216220001_incident_a_regression.sql';

  it('names the table whose size the ceiling has to know', () => {
    expect(sizeCheckedConcurrentIndexTables(FILE, INCIDENT_A)).toEqual([
      'public.cash_cluster_events',
    ]);
  });

  it('asks nothing of a file the ceiling does not apply to', () => {
    // Older than the guard, inside the daily window, or carrying the written exemption.
    expect(sizeCheckedConcurrentIndexTables('20261216163000_wave7c.sql', INCIDENT_A)).toEqual([]);
    expect(
      sizeCheckedConcurrentIndexTables(FILE, `-- @install-window: daily-maintenance\n${INCIDENT_A}`)
    ).toEqual([]);
    expect(
      sizeCheckedConcurrentIndexTables(
        FILE,
        `-- @large-table-index-ok: partial predicate matches under one percent of rows\n${INCIDENT_A}`
      )
    ).toEqual([]);
    expect(sizeCheckedConcurrentIndexTables(FILE, 'BEGIN;\nSELECT 1;\nCOMMIT;')).toEqual([]);
  });

  it('with no sizes loaded the incident file is UNKNOWN; with sizes loaded the ceiling itself answers', () => {
    const files = [{ name: FILE, sql: INCIDENT_A }];
    expect(unsizedConcurrentIndexFiles(files, [])).toEqual([
      { name: FILE, tables: ['public.cash_cluster_events'] },
    ]);
    expect(unsizedConcurrentIndexFiles(files, null)).toHaveLength(1);
    expect(
      unsizedConcurrentIndexFiles(files, [{ schemaname: 'public', relname: 'clubs' }])
    ).toEqual([]);
    expect(
      unsizedConcurrentIndexFiles([{ name: FILE, sql: 'BEGIN;\nSELECT 1;\nCOMMIT;' }], [])
    ).toEqual([]);
  });

  it('the guards job answers UNKNOWN (exit 2), never a pass, when it has such a file and no sizes', () => {
    const guards = read('scripts/ci/migration-guards-before-merge.mjs');
    const at = guards.indexOf('const unsized = unsizedConcurrentIndexFiles(');
    expect(at).toBeGreaterThan(0);
    const block = sliceBetween(
      guards,
      'const unsized = unsizedConcurrentIndexFiles(',
      '// Static answers first'
    );
    expect(block).toContain('**UNKNOWN**');
    expect(block).toContain('this is not a pass');
    expect(block).toContain('return 2;');
    // It runs before any file is judged, so no verdict can be printed over it.
    expect(at).toBeLessThan(guards.indexOf('const sizeAndLock = tableSizeAndLockFindings('));
  });
});

/**
 * A LOCK GUARD ADVISES ONLY A ROUTE THE APPLIER INSTALLS (2026-12-17).
 *
 * Registry: docs/laws.d/a-lock-guard-advises-only-an-installable-route.md
 *
 * The table-size and hot-lock guard refused a plain DROP INDEX in
 * 20261217184639 and told the author to "use DROP INDEX CONCURRENTLY outside a
 * transaction". The author did, and the applier then refused the file: only
 * CREATE INDEX CONCURRENTLY IF NOT EXISTS may precede BEGIN
 * (scripts/ci/migration-concurrent-preamble.mjs). Two gates gave advice that
 * cannot be followed together, and a PR went red twice. The drops moved to a
 * daily-maintenance window file (20261217193718). This law keeps the guard's
 * advice to the one route that installs, and proves that route installs.
 */
import { describe, expect, it } from 'vitest';
import { tableSizeAndLockFindings } from '../scripts/ci/migration-table-size-and-lock-guard.mjs';
import { splitConcurrentPreamble } from '../scripts/ci/migration-concurrent-preamble.mjs';

const ORDINARY_DROP = `BEGIN;
SET LOCAL lock_timeout = '1s';
DROP INDEX IF EXISTS public.idx_some_unused_index;
COMMIT;
`;

describe('a lock guard advises only a route the applier installs', () => {
  it('refuses a plain DROP INDEX in an ordinary migration and names the maintenance window', () => {
    const findings = tableSizeAndLockFindings('20991231000000_drop.sql', ORDINARY_DROP);
    const drop = findings.find((f: { kind: string }) => f.kind === 'non-concurrent-drop-index');
    expect(drop).toBeDefined();
    expect(drop!.reason).toContain('@install-window: daily-maintenance');
    expect(drop!.reason).not.toMatch(/use DROP INDEX CONCURRENTLY/i);
  });

  it('the applier refuses DROP INDEX CONCURRENTLY before BEGIN, so the guard may never suggest it', () => {
    const concurrent = `DROP INDEX CONCURRENTLY IF EXISTS public.idx_some_unused_index;\n${ORDINARY_DROP}`;
    expect(splitConcurrentPreamble(concurrent)).toMatchObject({ ok: false });
  });

  it('the advised route, a daily-maintenance window file, passes the guard', () => {
    const window = `-- @install-window: daily-maintenance\n-- @locks: public.tournament_payouts\n${ORDINARY_DROP}`;
    expect(tableSizeAndLockFindings('20991231000000_drop.sql', window)).toEqual([]);
    expect(splitConcurrentPreamble(window)).toMatchObject({ ok: true });
  });
});

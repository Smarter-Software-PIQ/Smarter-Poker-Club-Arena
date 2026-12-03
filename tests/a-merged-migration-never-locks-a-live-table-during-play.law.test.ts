/**
 * LAW: A MERGED MIGRATION NEVER TAKES A WRITER-BLOCKING LOCK ON A LIVE TABLE
 * DURING PLAY (2026-12-03).
 *
 * 2026-12-02 22:40 UTC: DROP TRIGGER and CREATE TRIGGER on
 * smarter_private.hand_submission_dispositions held ACCESS EXCLUSIVE for 38 s;
 * every hand save reads that table, 63 tournament tables fenced themselves and
 * three events stopped dealing. The database refuses such DDL from a manual
 * session, but the migration applier is allowed to run DDL, so the same two
 * statements in a merged ordinary migration would install during play.
 * CLAUDE.md Production DDL policy rule 10 says such a file waits for the daily
 * break; scripts/ci/check-migration-live-table-locks.mjs reads that rule from
 * the file before it merges (CI "Supabase Invariants - No Live Table Lock
 * During Play" and .husky/pre-push).
 *
 * What this pins:
 *   1. The check's live schemas equal the smarter_private.ca_live_schemas rows
 *      the migrations on the tree insert (before PR #12593 lands there are
 *      none, and the constant equals the one row that PR inserts), and its hot
 *      tables equal the smarter_private.ca_live_tables rows. A schema or table
 *      added to the database registry without the check, or the reverse, fails.
 *   2. It refuses the 2026-12-02 draft and passes the same draft once it
 *      declares the daily window.
 *   3. It is wired into CI and pre-push against the branch base, and its
 *      could-not-tell outcome has its own exit code and is never printed as OK.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  EXIT_COULD_NOT_TELL,
  EXIT_PASS,
  EXIT_REFUSE,
  LIVE_SCHEMAS,
  LIVE_TABLES,
  checkMigration,
  liveRegistryRowsOnTree,
} from '../scripts/ci/check-migration-live-table-locks.mjs';

const ROOT = process.cwd();
const read = (p: string) => readFileSync(resolve(ROOT, p), 'utf8');
const SCRIPT = 'scripts/ci/check-migration-live-table-locks.mjs';
/** The single row PR #12593's 20261202233707 inserts into ca_live_schemas. */
const FIRST_LIVE_SCHEMA_ROW = ['smarter_private'];

const DRAFT = [
  'BEGIN;',
  "SET LOCAL lock_timeout = '1s';",
  'DROP TRIGGER IF EXISTS trg_hand_submission_disposition_close_unreachable ON smarter_private.hand_submission_dispositions;',
  'CREATE TRIGGER trg_hand_submission_disposition_close_unreachable AFTER INSERT ON smarter_private.hand_submission_dispositions FOR EACH ROW EXECUTE FUNCTION smarter_private.fn_trg_disposition_close_unreachable_alert();',
  'COMMIT;',
  '',
].join('\n');

describe('a merged migration never locks a live table during play', () => {
  it('names the same live schemas as the ca_live_schemas rows on the tree', () => {
    const { rows, problems } = liveRegistryRowsOnTree('ca_live_schemas');
    expect(problems).toEqual([]);
    const expected = rows.length > 0 ? rows : FIRST_LIVE_SCHEMA_ROW;
    expect([...LIVE_SCHEMAS].sort()).toEqual([...expected].sort());
  });

  it('names the same hot tables as the ca_live_tables rows on the tree', () => {
    const { rows, problems } = liveRegistryRowsOnTree('ca_live_tables');
    expect(problems).toEqual([]);
    expect(rows.length).toBeGreaterThan(0);
    expect([...LIVE_TABLES].sort()).toEqual(rows);
  });

  it('refuses the 2026-12-02 draft and passes it inside the daily window', () => {
    const r = checkMigration('draft.sql', DRAFT);
    expect(r.outcome).toBe('refuse');
    expect(r.findings.map((f) => `${f.kind} ${f.relation} line ${f.line}`)).toEqual([
      'DROP TRIGGER smarter_private.hand_submission_dispositions line 3',
      'CREATE TRIGGER smarter_private.hand_submission_dispositions line 4',
    ]);
    expect(
      checkMigration('draft.sql', `-- @install-window: daily-maintenance\n${DRAFT}`).outcome
    ).toBe('exempt');
  });

  it('keeps could-not-tell distinct from pass and refuse', () => {
    expect(new Set([EXIT_PASS, EXIT_REFUSE, EXIT_COULD_NOT_TELL]).size).toBe(3);
    expect(EXIT_PASS).toBe(0);
    const src = read(SCRIPT);
    expect(src).toContain('This is not a pass.');
    expect(src).toContain('process.exit(EXIT_COULD_NOT_TELL)');
  });

  it('runs in CI against the merge base and in pre-push against the branch base', () => {
    const ci = read('.github/workflows/ci.yml');
    expect(ci).toContain(
      'node scripts/ci/check-migration-live-table-locks.mjs ${CA_GATE_BASE:+"$CA_GATE_BASE"}'
    );
    const hook = read('.husky/pre-push');
    expect(hook).toMatch(/node scripts\/ci\/check-migration-live-table-locks\.mjs "\$[A-Z_]+"/);
  });
});

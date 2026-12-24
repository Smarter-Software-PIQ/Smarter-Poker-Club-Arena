/**
 * A MIGRATION THAT FAILS A LAW ON THE MERGE DOES NOT GET ITS WINDOW (2026-12-23).
 *
 * #14120 merged at 07:10 Chicago with a list function written against the day
 * before's main. The status "Laws pass on the merge with current main" had
 * already said failure and named the law, but auto-merge was armed and nothing
 * read it. The installer refused the file on @replaces-md5 (production did not
 * change) and the drain stopped there, holding back a migration merged after it.
 */
import { describe, expect, it } from 'vitest';
import {
  ghRunner,
  LAWS_ON_MERGE_CONTEXT,
  MERGE_WINDOW_OVERRIDE_LABEL,
  publish,
} from '../scripts/ci/migration-merge-window.mjs';
import { CONTEXT } from '../scripts/ci/laws-on-current-main.mjs';

const OPEN = Date.parse('2026-12-18T10:20:00Z'); // 4:20 AM CST: the window is open
const MIGRATION = 'supabase/migrations/20261218041000_a_list_function.sql';
const NAMED = 'aTrialArmAndShareAreFixedAndCapped.law.test.ts fails with main a18eaa603672';

function verdict({
  state = 'FAILURE' as string | null,
  path = MIGRATION,
  changeType = 'ADDED',
  labels = [] as string[],
  body = '',
} = {}) {
  const contexts = state ? [{ context: CONTEXT, state, description: NAMED }] : [];
  const pr = {
    number: 14120,
    isDraft: false,
    updatedAt: '2026-12-18T09:00:00Z',
    baseRefName: 'main',
    headRefOid: 'b'.repeat(40),
    body,
    labels: { nodes: labels.map((name) => ({ name })) },
    commits: { nodes: [{ commit: { status: { contexts } } }] },
  };
  const files = [{ path, changeType, sql: 'BEGIN;\nSELECT 1;\nCOMMIT;\n' }];
  const prepared = [{ pr, files, error: null }] as unknown[] & { baseMigrations?: string[] };
  prepared.baseMigrations = [];
  const real = ghRunner.exec;
  ghRunner.exec = (() => '{}') as typeof ghRunner.exec;
  try {
    return publish(prepared, {
      repo: 'o/r',
      now: () => OPEN,
      cadence: 'three-hourly',
      log: () => {},
    })[0] as { state: string; description: string };
  } finally {
    ghRunner.exec = real;
  }
}

describe('a migration that fails a law on the merge waits', () => {
  it('reads the status the laws workflow writes', () => {
    expect(LAWS_ON_MERGE_CONTEXT).toBe(CONTEXT);
  });

  it('holds it inside an open window and names the law', () => {
    const held = verdict();
    expect(held.state).toBe('failure');
    expect(held.description).toContain('aTrialArmAndShareAreFixedAndCapped');
    expect(held.description.length).toBeLessThanOrEqual(140);
  });

  it('holds one that changes a migration already on main', () => {
    expect(verdict({ changeType: 'MODIFIED' }).state).toBe('failure');
  });

  it.each(['SUCCESS', 'PENDING', 'ERROR', 'EXPECTED', null])(
    'opens when the laws verdict is %s: only a failure says the merge is broken',
    (state) => {
      expect(verdict({ state }).state).toBe('success');
    }
  );

  it('never holds a pull request without a migration', () => {
    expect(verdict({ path: 'src/x.ts' }).state).toBe('success');
    expect(verdict({ changeType: 'DELETED' }).state).toBe('success');
  });

  it('opens under a written outage override', () => {
    const body = 'Outage override: production is down and this migration restores the cash tables';
    expect(verdict({ labels: [MERGE_WINDOW_OVERRIDE_LABEL], body }).state).toBe('success');
  });
});

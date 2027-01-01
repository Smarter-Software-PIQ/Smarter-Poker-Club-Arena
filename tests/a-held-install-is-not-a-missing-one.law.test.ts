/**
 * A HELD INSTALL IS NOT A MISSING ONE (2027-01-01). The hourly audit was red because a merged migration was
 * not live, while its sender held it until after the 4:00 PM cutover, as designed. Only a run that is still
 * open, and young enough to be the sender's, excuses a file; everything else keeps the audit red.
 */
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { installInProgress } from '../scripts/ci/install-in-progress.mjs';

const ROOT = resolve(__dirname, '..');
const FILE = '20270101174559_spin_metrics.sql';
const NOW = Date.parse('2027-01-01T20:30:00Z');
const run = (over = {}) => ({
  id: 7,
  status: 'in_progress',
  created_at: '2027-01-01T19:24:47Z',
  display_title: `Apply Merged Migration ${FILE} abc`,
  ...over,
});
function ask({
  applying = [] as object[],
  sending = [] as object[],
  pulls = 1,
  down = false,
} = {}) {
  const api = (path: string) => {
    if (down) throw new Error('HTTP 502');
    if (path.includes('apply-merged-migration.yml')) return { workflow_runs: applying };
    if (path.includes('dispatch-merged-migrations.yml')) {
      expect(path).toContain('head_sha=headsha');
      return { workflow_runs: sending };
    }
    if (path.includes('/pulls'))
      return Array.from({ length: pulls }, () => ({
        merge_commit_sha: 'm',
        head: { sha: 'headsha' },
      }));
    return [{ sha: 'm' }];
  };
  return installInProgress(FILE, { repo: 'o/r', api, now: NOW });
}

describe('a held install is not a missing one', () => {
  it('a sender that holds the file, and an installer waiting for a machine, both excuse it', () => {
    expect(ask({ sending: [run()] })).toContain('is holding it');
    expect(ask({ applying: [run({ status: 'queued' })] })).toContain('installer is queued');
  });

  it('nothing else does', () => {
    expect(ask()).toBeNull();
    expect(ask({ sending: [run({ status: 'completed' })] })).toBeNull();
    expect(ask({ applying: [run({ status: 'completed' })] })).toBeNull();
    expect(
      ask({ applying: [run({ display_title: 'Apply Merged Migration other.sql abc' })] })
    ).toBeNull();
    // Longer than the sender may live: something is stuck, and the audit says so.
    expect(ask({ sending: [run({ created_at: '2027-01-01T13:00:00Z' })] })).toBeNull();
    expect(ask({ sending: [run()], pulls: 2 })).toBeNull();
    expect(ask({ sending: [run()], down: true })).toBeNull();
  });

  it('the hourly audit can ask, and the check asks before it accuses', () => {
    const audit = parse(
      readFileSync(join(ROOT, '.github/workflows/production-integrity-audit.yml'), 'utf8')
    );
    const step = audit.jobs.migrations_are_live.steps.find((s: { id?: string }) => s.id === 'live');
    expect(step.env.GH_TOKEN).toBe('${{ github.token }}');
    expect(audit.permissions).toMatchObject({ actions: 'read', 'pull-requests': 'read' });
    const check = readFileSync(join(ROOT, 'scripts/ci/check-migrations-are-live.mjs'), 'utf8');
    expect(check.indexOf('installInProgress(m.file)')).toBeGreaterThan(0);
    expect(check.indexOf('installInProgress(m.file)')).toBeLessThan(
      check.indexOf('notApplied.push(')
    );
  });
});

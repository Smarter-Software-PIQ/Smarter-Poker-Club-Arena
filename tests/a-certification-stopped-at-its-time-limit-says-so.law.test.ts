/**
 * LAW: a certification stopped at its time limit says so, and keeps its log
 * (2026-12-23, alert 462494, run 50983343574).
 *
 * That run certified for 84 minutes until the job limit stopped it. The step
 * prints its log only after the session ends, so the log was lost, and the
 * status said the run "failed before certifying (provider, dispatch proof or
 * checkout)". Nobody could see where the time went. It had happened three
 * times in five days.
 *
 * The verdict step's own shell runs here against a fake `gh`.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

const workflow = parse(
  readFileSync(resolve(__dirname, '..', '.github/workflows/backup-engine.yml'), 'utf8')
);
const publish = workflow.jobs.certify.steps.find((s: any) => s.id === 'verdict');
const SHA = 'c'.repeat(40);
const LOG = [
  'Schema evidence matches',
  `[2026-12-22T05:56:59Z] certify ${SHA}: rollback rehearsal ok in 449s (adopt=17s)`,
  `[2026-12-22T06:43:37Z] certify ${SHA}: forward rehearsal ok in 2798s (adopt=17s)`,
  'a line with no stage',
].join('\n');

function verdict(env: Record<string, string>, log: string | null, current = 'pending') {
  const dir = mkdtempSync(join(tmpdir(), 'stopped-'));
  const calls = join(dir, 'calls');
  try {
    if (log !== null) writeFileSync(join(dir, 'certificate.out'), log);
    const fake = `gh() { case "$*" in *'-f state='*) printf '%s\\n' "$*" >> "$CALLS" ;; *) echo ${current} ;; esac; }\n`;
    const r = spawnSync('bash', ['-c', fake + publish.run], {
      cwd: dir,
      encoding: 'utf8',
      env: {
        PATH: process.env.PATH!,
        CALLS: calls,
        SHA,
        RC: '',
        YIELDED: '',
        HOST_LOST: '',
        CERTIFY: 'cancelled',
        JOB_STATUS: 'cancelled',
        INSTALLED: '',
        PENDING: 'success',
        WROTE_PENDING: '1',
        POLICY: 'success',
        REFRESH: 'success',
        TURN: '1',
        STATUS_CONTEXT: 'backup-engine/certified',
        GITHUB_REPOSITORY: 'o/r',
        GITHUB_SERVER_URL: 'https://github.com',
        GITHUB_RUN_ID: '1',
        ...env,
      },
    });
    return { ...r, calls: existsSync(calls) ? readFileSync(calls, 'utf8') : '' };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
const description = (calls: string) => /description=(.*) -f target_url=/.exec(calls)?.[1] ?? '';

describe('a certification stopped at its time limit', () => {
  it('is told that the certify step was cancelled', () => {
    expect(publish.env.CERTIFY).toBe('${{ steps.certify.outcome }}');
  });
  it('publishes error naming its last stage, and prints the log it had', () => {
    const r = verdict({}, LOG);
    expect(r.status, r.stderr).toBe(1);
    expect(r.calls).toContain('-f state=error');
    expect(description(r.calls)).toBe(
      'Backup Engine reached no verdict: stopped mid-certification (time limit or cancel). Last stage: forward rehearsal ok in 2798s (adopt=17s)'
    );
    expect(r.stdout).toContain('rollback rehearsal ok in 449s');
    expect(r.calls).not.toContain('failed before certifying');
  });
  it('fits 140 characters, and says so when nothing was logged', () => {
    const long = verdict({}, `[2026-12-22T06:43:37Z] certify ${SHA}: ${'x'.repeat(400)}\n`);
    expect(description(long.calls)).toHaveLength(140);
    for (const log of [null, '']) {
      const r = verdict({}, log);
      expect(r.status, r.stderr).toBe(1);
      expect(description(r.calls)).toContain('Last stage: none logged');
    }
  });
  it('never replaces a success this run did not overwrite', () => {
    const r = verdict({ PENDING: 'skipped', WROTE_PENDING: '' }, LOG, 'success');
    expect(r.status).toBe(1);
    expect(r.calls).toBe('');
  });
  it('leaves every other outcome as it was', () => {
    const refused = verdict({ RC: '1', CERTIFY: 'success', JOB_STATUS: 'success' }, LOG);
    expect(refused.calls).toContain('-f state=failure');
    const before = verdict({ CERTIFY: 'skipped', JOB_STATUS: 'failure' }, null);
    expect(description(before.calls)).toContain('failed before certifying');
    const policy = verdict({ POLICY: 'failure' }, LOG);
    expect(policy.calls).toContain('-f state=failure');
  });
});

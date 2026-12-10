/**
 * LAW (2026-12-10): a keep-serving Backup certifies a commit that has its own
 * Engine release prequalification.
 *
 * The 04:00 CST cycle on 2026-12-10 kept serving. Stage's keep-serving run
 * 48499387903 certified main's head a278290de75c, a docs-only commit. Engine
 * release prequalification runs only on pushes that touch engine paths, so
 * that head never had one, and select-daily-engine.py deferred the passing
 * certificate ("prequalification unavailable (no exact qualification)").
 *
 * The plan step now retargets a Stage or wakeup dispatch that names no sha to
 * the newest main commit prequalification ran on for a push, when it is an
 * ancestor of the run's commit. These cases run the plan step's own block with
 * the GitHub API replaced by a local function.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';

const backup = parse(readFileSync(resolve(__dirname, '..', '.github/workflows/backup-engine.yml'), 'utf8'));
const plan = backup.jobs.plan.steps.find((s: any) => s.id === 'plan');
const script: string = String(plan?.run ?? '');
const START = '# >>> keep-serving target is prequalified (2026-12-10)';
const END = '# <<< keep-serving target is prequalified';
const block = script.slice(script.indexOf(START), script.indexOf(END) + END.length);

const HEAD = 'a'.repeat(40);
const PQ = 'b'.repeat(40);

function runBlock(env: Record<string, string>, answers: { pq: string; rel: string }): string {
  const sh = `
set -euo pipefail
gh_api_retry() {
  case "$1" in
    *engine-release-prequalification.yml/runs*) echo "${answers.pq}" ;;
    *compare/*) echo "${answers.rel}" ;;
    *) return 1 ;;
  esac
}
sha="\${INPUT_SHA:-$GITHUB_SHA}"
${block}
echo "TARGET=$sha"
`;
  const r = spawnSync('bash', ['-c', sh], {
    env: { PATH: process.env.PATH ?? '', GITHUB_REPOSITORY: 'o/r', GITHUB_SHA: HEAD, ...env },
    encoding: 'utf8',
  });
  expect(r.status, r.stderr).toBe(0);
  return /TARGET=(\S+)/.exec(r.stdout)![1];
}

describe('LAW: a keep-serving Backup certifies a prequalified commit', () => {
  it('the block sits right after the plan step reads its sha, and the step receives the dispatch inputs', () => {
    expect(block.length).toBeGreaterThan(START.length + END.length);
    expect(script.indexOf('sha="${INPUT_SHA:-$GITHUB_SHA}"')).toBeLessThan(script.indexOf(START));
    expect(plan.env.INPUT_AFTER_CYCLE).toBe('${{ github.event.inputs.after_cycle }}');
    expect(plan.env.INPUT_WAKEUP_REASON).toBe('${{ github.event.inputs.wakeup_reason }}');
    expect(block).toContain('engine-release-prequalification.yml/runs?branch=main&event=push&per_page=1');
  });

  it('a keep-serving dispatch whose head has no prequalification certifies the newest prequalified ancestor', () => {
    const env = { EVENT: 'workflow_dispatch', INPUT_SHA: '', INPUT_AFTER_CYCLE: '2026-12-10T01' };
    expect(runBlock(env, { pq: PQ, rel: 'ahead' })).toBe(PQ);
    expect(runBlock({ ...env, INPUT_AFTER_CYCLE: '', INPUT_WAKEUP_REASON: 'no-owner' }, { pq: PQ, rel: 'ahead' })).toBe(PQ);
  });

  it('a head that is itself prequalified, a non-ancestor, or an unreadable answer keeps main', () => {
    const env = { EVENT: 'workflow_dispatch', INPUT_SHA: '', INPUT_AFTER_CYCLE: '2026-12-10T01' };
    expect(runBlock(env, { pq: HEAD, rel: 'ahead' })).toBe(HEAD);
    expect(runBlock(env, { pq: PQ, rel: 'diverged' })).toBe(HEAD);
    expect(runBlock(env, { pq: PQ, rel: 'unreadable' })).toBe(HEAD);
    expect(runBlock(env, { pq: '', rel: 'ahead' })).toBe(HEAD);
  });

  it('a person naming a sha, a manual dispatch, and push runs are never retargeted here', () => {
    expect(runBlock({ EVENT: 'workflow_dispatch', INPUT_SHA: 'c'.repeat(40), INPUT_AFTER_CYCLE: 'x' }, { pq: PQ, rel: 'ahead' })).toBe('c'.repeat(40));
    expect(runBlock({ EVENT: 'workflow_dispatch', INPUT_SHA: '' }, { pq: PQ, rel: 'ahead' })).toBe(HEAD);
    expect(runBlock({ EVENT: 'push', INPUT_SHA: '', INPUT_AFTER_CYCLE: 'x' }, { pq: PQ, rel: 'ahead' })).toBe(HEAD);
  });
});

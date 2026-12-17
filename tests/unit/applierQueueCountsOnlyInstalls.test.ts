/**
 * The applier queue waits only for an earlier run that still has an install
 * to finish (2026-12-17, runs 50170034194 and 50170165158).
 *
 * A run whose `Apply <file>` job is completed is not ahead, even while its
 * Backup wake or refusal report waits for a runner. An unreadable job list,
 * a queued Apply job or one still running keeps the run ahead. A run seen
 * finished is remembered, and the scan stops at the first run still
 * installing, so a poll costs one jobs read.
 */
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { parse } from 'yaml';

const ROOT = resolve(__dirname, '../..');
const WF = parse(readFileSync(resolve(ROOT, '.github/workflows/apply-merged-migration.yml'), 'utf8'));
const script: string = String(WF.jobs.apply.steps.find((s: any) => s.id === 'apply')?.run ?? '');

const start = script.indexOf('ahead=0\n  while read -r id status created; do');
const end = script.indexOf('done <<< "$earlier"', start);
const scan = script.slice(start, end + 'done <<< "$earlier"'.length);

const temps: string[] = [];
afterAll(() => temps.forEach((d) => rmSync(d, { recursive: true, force: true })));

/** jobs: run id -> what `gh api .../jobs --jq ...` prints; a missing id fails the read. */
function runScan(earlier: string, jobs: Record<string, string>, installsDone = '') {
  const work = mkdtempSync(join(tmpdir(), 'applier-queue-'));
  temps.push(work);
  const bin = join(work, 'bin');
  const answers = join(work, 'answers');
  mkdirSync(bin);
  mkdirSync(answers);
  for (const [id, line] of Object.entries(jobs)) writeFileSync(join(answers, id), `${line}\n`);
  writeFileSync(
    join(bin, 'gh'),
    `#!/usr/bin/env bash
echo "$2" >> "${join(work, 'calls')}"
id=$(echo "$2" | sed -n 's#.*/runs/\\([0-9]*\\)/jobs.*#\\1#p')
[ -f "${answers}/$id" ] || exit 1
cat "${answers}/$id"
`,
  );
  chmodSync(join(bin, 'gh'), 0o755);
  writeFileSync(join(work, 'calls'), '');
  const sh = `set -uo pipefail
set +e
GITHUB_REPOSITORY=o/r
installs_done="${installsDone}"
earlier='${earlier}'
${scan}
echo "AHEAD=$ahead"
echo "DONE=$installs_done"
`;
  const r = spawnSync('bash', ['-c', sh], {
    encoding: 'utf8',
    env: { PATH: `${bin}:${process.env.PATH}` },
  });
  const calls = readFileSync(join(work, 'calls'), 'utf8').trim().split('\n').filter(Boolean);
  return { ...r, calls };
}

const now = new Date().toISOString();
const old = new Date(Date.now() - 3600_000).toISOString();

describe('the applier queue counts only installs still to finish', () => {
  it('finds the scan in the Apply step', () => {
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    expect(script).toContain('installs_done=""');
    expect(script.indexOf('installs_done=""')).toBeLessThan(start);
    expect(scan).toContain('select(.name | startswith("Apply "))');
  });

  it('a run whose install finished is not ahead while its Backup wake waits for a runner', () => {
    const r = runScan(`101 queued ${now}`, { '101': '4 completed' });
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain('AHEAD=0');
    expect(r.stdout).toContain('run 101 finished its install; its follow-up jobs do not hold the queue');
    expect(r.stdout).toContain('DONE= 101');
  });

  it('a run still installing, or whose Apply job waits for a runner, is ahead', () => {
    expect(runScan(`102 in_progress ${now}`, { '102': '1 in_progress' }).stdout).toContain('AHEAD=1');
    expect(runScan(`103 queued ${now}`, { '103': '1 queued' }).stdout).toContain('AHEAD=1');
    expect(runScan(`104 queued ${now}`, { '104': '0 none' }).stdout).toContain('AHEAD=1');
  });

  it('an unreadable job list keeps the run ahead', () => {
    const r = runScan(`105 in_progress ${now}`, {});
    expect(r.stdout).toContain('AHEAD=1');
    expect(r.stdout).toContain('DONE=\n');
  });

  it('a run GitHub never started is still skipped by name', () => {
    const r = runScan(`106 queued ${old}`, { '106': '0 none' });
    expect(r.stdout).toContain('AHEAD=0');
    expect(r.stdout).toContain('with no job; GitHub will never start it, so it is not ahead');
  });

  it('stops at the first run still installing and never rereads a finished one', () => {
    const earlier = [`201 in_progress ${now}`, `202 in_progress ${now}`, `203 in_progress ${now}`].join('\n');
    const r = runScan(earlier, { '201': '1 in_progress', '202': '1 in_progress', '203': '1 in_progress' });
    expect(r.stdout).toContain('AHEAD=1');
    expect(r.calls).toHaveLength(1);

    const again = runScan(`301 queued ${now}\n302 in_progress ${now}`, { '302': '1 in_progress' }, ' 301');
    expect(again.stdout).toContain('AHEAD=1');
    expect(again.calls).toHaveLength(1);
    expect(again.calls[0]).toContain('/runs/302/jobs');
  });
});

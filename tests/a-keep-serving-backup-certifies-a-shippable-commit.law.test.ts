/**
 * LAW: A KEEP-SERVING BACKUP CERTIFIES A COMMIT THE SELECTOR CAN SHIP (2026-12-10).
 * ===========================================================================
 * A keep-serving or wakeup Backup (workflow_dispatch with after_cycle or
 * wakeup_reason and no sha) certified main's head. Engine release
 * prequalification runs only on server, migration and release-control pushes,
 * so a docs or test head has no exact qualification and select-daily-engine.py
 * defers it. On 2026-12-10 run 48499387903 certified docs head a278290de75c
 * while prequalified engine change 4903f71c27c4 waited, and the 04:00 CST
 * cycle had nothing selectable.
 *
 * The step `keep` in backup-engine.yml now picks the newest first-parent
 * commit touching server/, supabase/migrations or a CONTROL_INPUTS path, plans
 * nothing when that commit is the serving build or behind it, and certifies
 * main's head as before when anything is unreadable.
 */
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parse } from 'yaml';

const ROOT = resolve(__dirname, '..');
const WORKFLOW = readFileSync(resolve(ROOT, '.github/workflows/backup-engine.yml'), 'utf8');
type Step = { id?: string; name?: string; if?: string; run?: string; env?: Record<string, string> };
const steps: Step[] = parse(WORKFLOW).jobs.plan.steps;
const keep = steps.find((s) => s.id === 'keep')!;
const plan = steps.find((s) => s.id === 'plan')!;

let dir = '';
const git = (...args: string[]) => {
  const r = spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(r.stderr);
  return r.stdout.trim();
};
const commit = (path: string, body: string, message: string) => {
  mkdirSync(join(dir, path, '..'), { recursive: true });
  writeFileSync(join(dir, path), body);
  git('add', path);
  git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', message);
  return git('rev-parse', 'HEAD');
};
let serving = '';
let engine = '';
let docs = '';

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'keep-serving-target-'));
  git('init', '-q', '-b', 'main');
  commit(
    'scripts/ci/read-engine-prequalification.py',
    readFileSync(resolve(ROOT, 'scripts/ci/read-engine-prequalification.py'), 'utf8'),
    'base'
  );
  serving = commit('server/src/a.ts', 'export const a = 1;\n', 'serving build');
  engine = commit('server/src/engine/HorseMind.ts', 'export const b = 2;\n', 'engine change');
  commit('docs/one.md', 'one\n', 'docs one');
  docs = commit('docs/two.md', 'two\n', 'docs two');
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function runKeep(health: string | null, head = docs) {
  const bin = mkdtempSync(join(tmpdir(), 'keep-bin-'));
  const curl = join(bin, 'curl');
  writeFileSync(
    curl,
    health === null ? '#!/bin/sh\nexit 7\n' : `#!/bin/sh\nprintf '%s' '${health}'\n`
  );
  chmodSync(curl, 0o755);
  const out = join(bin, 'out');
  writeFileSync(out, '');
  const r = spawnSync('bash', ['-c', keep.run!], {
    cwd: dir,
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: `${bin}:${process.env.PATH}`,
      GITHUB_SHA: head,
      GITHUB_OUTPUT: out,
      GITHUB_STEP_SUMMARY: '/dev/null',
      ENGINE_HEALTH_URL: 'https://engine.invalid/health',
    },
  });
  const output = readFileSync(out, 'utf8');
  rmSync(bin, { recursive: true, force: true });
  return { status: r.status, output, stdout: r.stdout + r.stderr };
}

describe('a keep-serving Backup certifies a commit the selector can ship', () => {
  it('runs only for a keep-serving or wakeup dispatch without an explicit sha', () => {
    expect(keep.if).toBe(
      "github.event_name == 'workflow_dispatch' && (inputs.after_cycle != '' || inputs.wakeup_reason != '') && inputs.sha == ''"
    );
    expect(steps.indexOf(keep)).toBeLessThan(steps.indexOf(plan));
  });

  it('steps past a docs head to the newest engine change', () => {
    const r = runKeep(JSON.stringify({ releaseSha: serving }));
    expect(r.status, r.stdout).toBe(0);
    expect(r.output).toBe(`sha=${engine}\n`);
  });

  it('plans nothing when the newest shippable commit is the serving build', () => {
    const r = runKeep(JSON.stringify({ releaseSha: engine }));
    expect(r.status, r.stdout).toBe(0);
    expect(r.output).toBe('nothing=1\n');
  });

  it('still names the shippable commit when the serving build cannot be read', () => {
    const r = runKeep(null);
    expect(r.status, r.stdout).toBe(0);
    expect(r.output).toBe(`sha=${engine}\n`);
  });

  it('the plan certifies that commit under its own controls, or nothing', () => {
    expect(plan.env?.KEEP_SHA).toBe('${{ steps.keep.outputs.sha }}');
    expect(plan.env?.KEEP_NOTHING).toBe('${{ steps.keep.outputs.nothing }}');
    expect(plan.run).toMatch(
      /if \[ "\$\{KEEP_NOTHING:-\}" = 1 \]; then\s+echo "sha=" >> "\$GITHUB_OUTPUT"/
    );
    expect(plan.run).toMatch(/sha="\$KEEP_SHA"\s+retarget_control="\$KEEP_SHA"/);
  });
});

/**
 * A NEWER MONITORING PAYLOAD IS DEPLOYED, NOT REFUSED (2026-12-25).
 *
 * Deploy Monitoring reads main, checks it out and then reads main again. When
 * several pull requests merge in one migration window the second read can find
 * a newer monitoring change; the run then ended red and left the payload to
 * the next run, so a busy window always left a failed deploy behind although
 * nothing was wrong (run 51722301128, 2026-12-25 04:10 UTC).
 *
 * This runs the workflow's own step in a real repository.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { afterEach, describe, expect, it } from 'vitest';

const workflow = parse(
  readFileSync(resolve(__dirname, '../.github/workflows/deploy-monitoring.yml'), 'utf8')
);
const step = workflow.jobs.deploy.steps.find(
  (s: { name?: string }) => s.name === 'Authorize the current Club Arena monitoring payload'
);

const made: string[] = [];
afterEach(() => made.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));

function scene(change: (dir: string, commit: (file: string) => string) => void, event = 'push') {
  const base = mkdtempSync(join(tmpdir(), 'monitoring-authorize-'));
  made.push(base);
  const origin = join(base, 'origin');
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_'))
  ) as Record<string, string>;
  const git = (cwd: string, ...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
      cwd,
      env,
      encoding: 'utf8',
    }).trim();
  mkdirSync(join(origin, 'infra/monitoring'), { recursive: true });
  git(origin, 'init', '-q', '-b', 'main');
  let n = 0;
  const commit = (file: string) => {
    writeFileSync(join(origin, file), String((n += 1)));
    git(origin, 'add', '-A');
    git(origin, 'commit', '-q', '-m', file);
    return git(origin, 'rev-parse', 'HEAD');
  };
  const requested = commit('infra/monitoring/rules.yml');
  const work = join(base, 'work');
  git(base, 'clone', '-q', origin, work);
  git(work, 'checkout', '-q', '--detach', requested);
  change(origin, commit);
  const out = join(base, 'env');
  writeFileSync(out, '');
  const run = spawnSync('bash', ['-e', '-c', step.run], {
    cwd: work,
    encoding: 'utf8',
    env: {
      ...env,
      DEPLOY_CONTROL_SHA: requested,
      GITHUB_EVENT_NAME: event,
      GITHUB_ENV: out,
    },
  });
  return {
    status: run.status,
    text: run.stdout + run.stderr,
    head: git(work, 'rev-parse', 'HEAD'),
    exported: readFileSync(out, 'utf8').trim(),
    requested,
    main: git(origin, 'rev-parse', 'main'),
  };
}

describe('the monitoring deploy authorizes what it will deploy', () => {
  it('takes the newer payload when main moved, and every later step sees that commit', () => {
    const r = scene((_dir, commit) => void commit('infra/monitoring/rules.yml'));
    expect(r.text).toContain('deploying that one');
    expect(r.status).toBe(0);
    expect(r.head).toBe(r.main);
    expect(r.exported).toBe(`DEPLOY_CONTROL_SHA=${r.main}`);
  });

  it('keeps its own commit when main moved without touching the payload', () => {
    const r = scene((_dir, commit) => void commit('other.txt'));
    expect(r.status).toBe(0);
    expect(r.head).toBe(r.requested);
    expect(r.exported).toBe('');
  });

  it('a recovery event named one commit and still refuses another payload', () => {
    const r = scene(
      (_dir, commit) => void commit('infra/monitoring/rules.yml'),
      'repository_dispatch'
    );
    expect(r.status).toBe(1);
    expect(r.head).toBe(r.requested);
  });
});

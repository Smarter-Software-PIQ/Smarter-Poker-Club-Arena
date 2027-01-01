/**
 * A MIGRATION NAME TAKES SECONDS (2026-12-28).
 *
 * scripts/new-migration.mjs asked git about every remote branch, one process each, including the ones this
 * clone never fetched and therefore cannot read. In a fresh clone that was 1,509 processes and 17 minutes,
 * for no answer and no word that there was none. It reads the fetched branches and says how many it did not.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

const work = mkdtempSync(join(tmpdir(), 'migration-name-'));
afterAll(() => rmSync(work, { recursive: true, force: true }));
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')));
const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.test', ...args], {
    cwd,
    env,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  });

describe('a migration name takes seconds', () => {
  it('reads the branches this clone holds, asks nothing of the others and counts them', () => {
    const origin = join(work, 'origin');
    const clone = join(work, 'clone');
    mkdirSync(join(origin, 'scripts'), { recursive: true });
    cpSync(
      resolve(__dirname, '../../scripts/new-migration.mjs'),
      join(origin, 'scripts/new-migration.mjs')
    );
    git(origin, 'init', '-q', '-b', 'main');
    git(origin, 'add', '-A');
    git(origin, 'commit', '-qm', 'main');
    git(origin, 'checkout', '-qb', 'fetched');
    mkdirSync(join(origin, 'supabase/migrations'), { recursive: true });
    writeFileSync(
      join(origin, 'supabase/migrations/20261228000000_chips_hold_still.sql'),
      'SELECT 1;'
    );
    git(origin, 'add', '-A');
    git(origin, 'commit', '-qm', 'another agent');
    git(work, 'clone', '-q', '-b', 'main', origin, clone);
    git(origin, 'branch', 'later-one', 'main');
    git(origin, 'branch', 'later-two', 'main');

    // Every git call is written down, then passed on to the real git.
    const bin = join(work, 'bin');
    const log = join(work, 'calls.log');
    mkdirSync(bin);
    const real = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
    writeFileSync(join(bin, 'git'), `#!/bin/sh\necho "$*" >> "${log}"\nexec "${real}" "$@"\n`, {
      mode: 0o755,
    });

    const run = spawnSync(process.execPath, ['scripts/new-migration.mjs', 'chips hold still'], {
      cwd: clone,
      env: { ...env, PATH: `${bin}:${env.PATH}` },
      encoding: 'utf8',
    });
    expect(run.status, run.stderr).toBe(0);
    expect(run.stderr).toContain('2 remote branch(es) are not fetched here');
    // The fetched branch was read: its name is taken, so this one ends in its time of day.
    expect(run.stdout).toMatch(/_chips_hold_still_\d{6}\.sql/);
    const calls = execFileSync('cat', [log], { encoding: 'utf8' });
    // One process reads every branch (2026-12-31): 1,560 of them took over six minutes one at a time.
    expect(calls.match(/^cat-file --batch-check/gm)).toHaveLength(1);
    expect(calls.match(/^diff-tree --stdin/gm)).toHaveLength(1);
    expect(calls).not.toMatch(/^ls-tree .*origin\/(?!main )/m);
    expect(calls).not.toContain('later-');
  });
});

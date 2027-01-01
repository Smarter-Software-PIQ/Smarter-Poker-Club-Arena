/**
 * LAW: TWO CHATS CANNOT CHANGE THE SAME FILES WITHOUT BEING TOLD (2026-12-26).
 *
 * A branch claim is compared by the words two sessions typed. Files are
 * compared by their bytes. Real repositories, no network.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

const ROOT = resolve(__dirname, '..');
const SCRIPT = join(ROOT, 'scripts/agents/who-else.mjs');
let dir: string;
let mine: string;

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'a',
      GIT_AUTHOR_EMAIL: 'a@example.test',
      GIT_COMMITTER_NAME: 'a',
      GIT_COMMITTER_EMAIL: 'a@example.test',
      GIT_CONFIG_GLOBAL: '/dev/null',
    },
  });

/** A branch from main (or `from`) that writes these files, pushed. */
function branch(name: string, files: Record<string, string>, from = 'origin/main') {
  const other = join(dir, 'other');
  git(other, 'fetch', '-q', 'origin');
  if (from) git(other, 'checkout', '-q', '-B', name, from);
  for (const [path, body] of Object.entries(files)) {
    mkdirSync(dirname(join(other, path)), { recursive: true });
    writeFileSync(join(other, path), body);
  }
  git(other, 'add', '-A');
  git(other, 'commit', '-qm', name);
  git(other, 'push', '-q', '-f', 'origin', `HEAD:${name}`);
}
const ask = (...args: string[]) => {
  const run = spawnSync(process.execPath, [SCRIPT, ...args], { cwd: mine, encoding: 'utf8' });
  return { status: run.status, said: run.stdout };
};

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'who-else-'));
  git(dir, 'init', '-q', '--bare', '-b', 'main', 'origin.git');
  git(dir, 'clone', '-q', 'origin.git', 'other');
  branch('main', { 'server/a.ts': 'a1', 'server/b.ts': 'b1', 'docs/changelog/x.md': '1' }, '');
}, 60_000);
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('who else is in these files', () => {
  it('names a branch of another lane, not my own, not landed work, not the shared files', () => {
    // Its work landed squashed: main holds the same bytes under another commit.
    branch('agent/landed/fix/a', { 'server/a.ts': 'a2' });
    branch('main', { 'server/a.ts': 'a2' });
    branch('agent/other/fix/b', { 'server/b.ts': 'theirs' });
    branch('agent/me/fix/old', { 'server/b.ts': 'mine, earlier' });
    branch('agent/writer/docs/x', { 'docs/changelog/x.md': '2' });
    git(dir, 'clone', '-q', 'origin.git', 'mine');
    mine = join(dir, 'mine');
    git(mine, 'checkout', '-q', '-b', 'agent/me/fix/new');
    writeFileSync(join(mine, 'server/b.ts'), 'mine');
    writeFileSync(join(mine, 'server/a.ts'), 'a3');
    writeFileSync(join(mine, 'docs/changelog/x.md'), '3');
    git(mine, 'commit', '-qam', 'work');

    const push = ask();
    expect(push.status).toBe(0);
    expect(push.said).toContain('agent/other/fix/b');
    expect(push.said).toContain('server/b.ts');
    for (const quiet of ['agent/landed', 'agent/me/', 'agent/writer', 'server/a.ts', 'changelog'])
      expect(push.said).not.toContain(quiet);
  });

  it('answers before any work starts, for a file named by hand', () => {
    expect(ask('server/b.ts').said).toContain('agent/other/fix/b');
    expect(ask('server/a.ts').said).toContain('nobody else');
  });

  it('a branch that only fell behind main is not changing the file', () => {
    branch('agent/slow/feat/c', { 'server/c.ts': 'c' }, 'origin/agent/landed/fix/a~1');
    expect(ask('server/a.ts').said).toContain('nobody else');
    expect(ask('server/c.ts').said).toContain('agent/slow/feat/c');
  });

  it('forgets a branch nobody pushed to for a day', () => {
    expect(ask('--hours', '0', 'server/b.ts').said).toContain('nobody else');
  });

  it('stops the second lane to push the same lines, until its commit names the first', () => {
    const body = (n: number, text: string) =>
      Array.from({ length: 30 }, (_, i) => (i === n ? text : `line ${i}`)).join('\n');
    branch('main', { 'server/d.ts': body(-1, '') });
    branch('agent/first/fix/d', { 'server/d.ts': body(20, 'theirs') });
    git(mine, 'fetch', '-q', 'origin');
    const change = (n: number) => {
      git(mine, 'checkout', '-q', '-B', 'agent/me/fix/d', 'origin/main');
      writeFileSync(join(mine, 'server/d.ts'), body(n, 'mine'));
      git(mine, 'commit', '-qam', 'work');
    };
    change(2); // the same file, other lines: told, not stopped
    expect(ask('--first-push').status).toBe(0);

    change(20);
    expect(ask().status).toBe(0); // a later push of a branch already up is never stopped
    const stopped = ask('--first-push');
    expect(stopped.status).toBe(5);
    expect(stopped.said).toContain('Coordinated-with: agent/first/fix/d');

    git(mine, 'commit', '-q', '--amend', '-m', 'work\n\nCoordinated-with: agent/first/fix/d');
    expect(ask('--first-push').status).toBe(0);

    // Main moved past the other branch's lines: that is its rebase, not our duplicate.
    branch('main', { 'server/d.ts': body(20, 'landed') });
    git(mine, 'fetch', '-q', 'origin');
    change(20);
    expect(ask('--first-push').status).toBe(0);
  }, 30_000);

  it('sees a branch whatever its name begins with, and the same edit made twice (#15357, #15362)', () => {
    const body = (text: string) =>
      [...Array(10).fill('const before = 1;'), text, ...Array(10).fill('const after = 2;')].join(
        '\n'
      );
    branch('main', { 'server/e.ts': body('service.onLogin(userId); // at once') });
    const edit = { 'server/e.ts': body('import(service).then((s) => s.onLogin(userId));') };
    branch('perf/first-load', edit);
    branch('backup/first-load', edit);
    git(mine, 'fetch', '-q', 'origin');
    git(mine, 'checkout', '-q', '-B', 'claude/first-load-weight', 'origin/main');
    writeFileSync(join(mine, 'server/e.ts'), edit['server/e.ts']);
    git(mine, 'commit', '-qam', 'work');
    const stopped = ask('--first-push');
    expect(stopped.status).toBe(5);
    expect(stopped.said).toContain('Coordinated-with: perf/first-load');
    expect(stopped.said).not.toContain('backup/');
    // The fetch prunes: it must never take origin/main with it.
    expect(ask('--first-push').status).toBe(5);
    expect(git(mine, 'rev-parse', 'origin/main')).toHaveLength(41);
  }, 30_000);

  it('says it cannot tell instead of "nobody", and only exit 5 stops a push', () => {
    const nowhere = spawnSync(process.execPath, [SCRIPT, 'x'], { cwd: dir, encoding: 'utf8' });
    expect(nowhere.status).toBe(4);
    expect(nowhere.stdout).toContain('could not tell');
    const hook = readFileSync(join(ROOT, '.husky/pre-push'), 'utf8');
    expect(hook).toMatch(
      /who-else\.mjs" \\\n\s+--branch "\$\{REMOTE_REF#refs\/heads\/\}" .*--first-push\) \|\| \[ \$\? -ne 5 \] \|\| exit 1/
    );
  });
});

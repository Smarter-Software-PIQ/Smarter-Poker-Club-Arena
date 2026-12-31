/**
 * LAW - A TOOL NEVER SWITCHES THE SHARED CLONE OFF main (2026-12-30).
 *
 * ~/Documents/club-arena is every agent's shared clone. On 2026-12-30 a failed
 * `cd` in a host_terminal call left the shell in that tool's default folder,
 * which WAS the shared clone, and the branch switch after it ran there. Git has
 * no hook that refuses a checkout before it rewrites the tree (CLAUDE.md 10.87
 * rule 6), so the command is refused while it is still text, and the terminal
 * no longer starts in the clone.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..');
const HOOK = join(ROOT, 'scripts/agent-hooks/refuse-shared-clone-switch.sh');

let home = '';
let clone = '';
let tree = '';
const env = () => {
  const e: NodeJS.ProcessEnv = { ...process.env, HOME: home };
  for (const k of Object.keys(e)) if (k.startsWith('GIT_')) delete e[k];
  return e;
};
const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.test', ...args], {
    cwd,
    env: env(),
    encoding: 'utf8',
  });
function run(command: string, cwd = clone) {
  const r = spawnSync('bash', [HOOK], {
    input: JSON.stringify({ cwd, tool_input: { command } }),
    env: env(),
    encoding: 'utf8',
  });
  return { status: r.status, stderr: r.stderr };
}

beforeAll(() => {
  home = mkdtempSync(join(tmpdir(), 'shared-clone-switch-'));
  clone = join(home, 'Documents/club-arena');
  tree = join(home, 'tree');
  mkdirSync(clone, { recursive: true });
  git(clone, 'init', '-q', '-b', 'main');
  writeFileSync(join(clone, 'file.txt'), 'x');
  git(clone, 'add', '.');
  git(clone, 'commit', '-q', '-m', 'one');
  git(clone, 'worktree', 'add', '-q', '-b', 'mine', tree);
});
afterAll(() => rmSync(home, { recursive: true, force: true }));

describe('a tool never switches the shared clone off main', () => {
  it.each([
    'git switch -c fix/x',
    'git switch other',
    'git switch --detach main',
    'git checkout -b fix/x origin/main',
    'git checkout other',
    'git checkout --detach',
    'GIT_TRACE=0 git -c a.b=c checkout other',
    'cd src-that-is-not-there; git switch -c fix/x',
    'cd /not/there || true; git switch -c fix/x',
    'git fetch origin && git switch -c fix/x origin/main',
    'bash -lc "git switch -c fix/x"',
    'gh pr checkout 12',
  ])('refuses in the shared clone: %s', (command) => {
    const r = run(command);
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('nothing was run');
  });

  it('follows cd and -C into the shared clone from anywhere', () => {
    expect(run('cd ~/Documents/club-arena && git switch -c fix/x', home).status).toBe(2);
    expect(run('cd "$HOME/Documents/club-arena" && git checkout other', home).status).toBe(2);
    expect(run('git -C ~/Documents/club-arena switch other', tree).status).toBe(2);
  });

  it.each([
    'git switch main',
    'git checkout main',
    'git checkout -- file.txt',
    'git checkout file.txt',
    'git checkout other -- file.txt',
    'git status',
    'git worktree add -b fix/x ../x origin/main',
    'git commit -m "git switch -c x"',
    'echo "git switch -c x"',
    "cat > /tmp/note <<'EOF'\ngit switch -c x\nEOF\n",
    'git log --grep checkout',
  ])('allows in the shared clone: %s', (command) => {
    expect(run(command)).toEqual({ status: 0, stderr: '' });
  });

  it('never speaks in a linked worktree or in any other clone', () => {
    expect(run('git switch -c fix/x', tree).status).toBe(0);
    expect(run(`cd ${tree} && git switch -c fix/x`).status).toBe(0);
    expect(run('git checkout -b fix/x', ROOT).status).toBe(0);
  });

  it('passes a call it cannot read', () => {
    const r = spawnSync('bash', [HOOK], { input: 'switch, not json', env: env() });
    expect(r.status).toBe(0);
  });

  it('is wired as a PreToolUse hook on Bash', () => {
    const settings = JSON.parse(readFileSync(join(ROOT, '.claude/settings.json'), 'utf8'));
    const commands = settings.hooks.PreToolUse.filter((h: { matcher: string }) =>
      h.matcher.split('|').includes('Bash')
    ).flatMap((h: { hooks: { command: string }[] }) => h.hooks.map((x) => x.command));
    expect(commands.join('\n')).toContain('scripts/agent-hooks/refuse-shared-clone-switch.sh');
  });

  it('the Mac terminal starts in the home folder, not in a git checkout', () => {
    const server = readFileSync(
      join(ROOT, 'operations/ops-mac/counselors-mcp-server/index.mjs'),
      'utf8'
    );
    expect(server).toMatch(/^const TERMINAL_DEFAULT_CWD = HOME;$/m);
  });
});

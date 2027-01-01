/**
 * LAW (2026-12-27, owner order): A PUSH RUNS NO TESTS AND WAITS FOR NOTHING.
 *
 * Dan: "A newly added repository hook automatically selected dozens of unrelated tests, and disk I/O
 * made them crawl. That, not the avatar, is causing this delay."
 *
 * Why it broke: .husky/pre-push had grown to 1,827 lines. Every fault that reached main put one more
 * suite in it, then a queue so the suites did not starve each other, then a wait for the Mac's load.
 * Nobody weighed what a push waits for. GitHub has a machine for each of those tests.
 */
import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

const ROOT = resolve(__dirname, '..');
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8');
const code = (path: string) => read(path).replace(/^\s*#.*$/gm, '');
const ZERO = '0'.repeat(40);

/** The real hook in a small repository, with the guards it starts replaced by ones that pass. */
function push(files: Record<string, string>, ref = 'refs/heads/agent/x', dirty = false) {
  const dir = mkdtempSync(join(tmpdir(), 'push-law-'));
  const env = { PATH: process.env.PATH, HOME: dir, GIT_CONFIG_NOSYSTEM: '1' };
  const git = (...args: string[]) =>
    spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
      cwd: dir,
      env,
      encoding: 'utf8',
    }).stdout.trim();
  const put = (path: string, text: string) => {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  };
  try {
    git('init', '-q', '-b', 'main');
    for (const sh of ['guard-bare-flip', 'guard-shared-clone', 'guard-merged-branch'])
      put(`scripts/${sh}.sh`, 'exit 0\n');
    put('scripts/worktree-pressure.sh', 'echo "the disk warning ran" >&2\nexit 1\n');
    put('docs/agent-policy/agent-policy.mjs', '');
    put('scripts/agents/claim-branch.mjs', '');
    put(
      'scripts/ci/resolve-push-main.mjs',
      "import { execFileSync } from 'node:child_process';\nprocess.stdout.write(execFileSync('git', ['rev-parse', 'refs/remotes/origin/main'], { encoding: 'utf8' }));\n"
    );
    put('.husky/pre-push', read('.husky/pre-push'));
    chmodSync(join(dir, '.husky/pre-push'), 0o755);
    git('add', '-A');
    git('commit', '-qm', 'main');
    git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    for (const [path, text] of Object.entries(files)) put(path, text);
    git('add', '-A');
    git('commit', '-qm', 'change');
    if (dirty) put('docs/agent-policy/agent-policy.mjs', '// edited');
    const run = spawnSync('bash', ['.husky/pre-push', 'origin', 'https://example.invalid/x'], {
      cwd: dir,
      env,
      encoding: 'utf8',
      input: `refs/heads/x ${git('rev-parse', 'HEAD')} ${ref} ${ZERO}\n`,
    });
    return { status: run.status, said: run.stdout + run.stderr };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe('a push runs no tests', () => {
  it('the hook starts no test runner, compiler, Python or scan of the tree, and joins no queue', () => {
    expect(code('.husky/pre-push')).not.toMatch(
      /vitest|node --test|\btsc\b|python3|npm |npx |heavy|hq_|first-try|scripts\/ci\/check-/
    );
  });

  it('the push helper waits for no lock, slot, gate or load', () => {
    expect(code('scripts/agent-push.sh')).not.toMatch(
      /hq_acquire|wait-gate|wait-acquire|loadavg|LOAD_WAIT|VITEST_MAX/
    );
  });

  it('an ordinary change is pushed', () => {
    const { status, said } = push({ 'src/a.tsx': 'export const a = 1;\n' });
    expect(said).toContain('GitHub runs what this change can break');
    // The 2026-12-27 rewrite dropped this call and the boot disk fell from 117 to 27 GiB
    // unseen (2027-01-01). It warns; its failure never refuses a push.
    expect(said).toContain('the disk warning ran');
    expect(status).toBe(0);
  });

  it('what would hurt the push itself is still refused, by name', () => {
    const marker = `${'<'.repeat(7)} HEAD\nx\n`;
    expect(push({ 'src/a.ts': marker })).toMatchObject({ status: 1 });
    expect(push({ 'src/a b.ts': marker }).said).toContain('src/a b.ts contains a merge-conflict');
    expect(push({ 'src/a.ts': 'await supabase.auth.getUser();\n' }).status).toBe(1);
    expect(push({ 'src/a.ts': '// supabase.auth.getUser()\n' }).status).toBe(0);
    expect(push({ 'vercel.json': '{"crons": []}' }).status).toBe(1);
    expect(push({ 'src/a.ts': 'x\n' }, 'refs/heads/main').said).toContain(
      'nothing is pushed to main'
    );
    expect(push({ 'src/a.ts': 'x\n' }, 'refs/heads/agent/x', true).status).toBe(1);
  });
});

/**
 * LAW - AN AGENT CANNOT POP THE SHARED STASH (2026-12-18).
 *
 * Every worktree of ~/Documents/club-arena shares one stash list.
 * .husky/reference-transaction refuses a new entry and `stash clear`, but it
 * cannot refuse pop, apply or a drop among several (they act before any ref
 * transaction). On 2026-12-18 two agents popped stash@{0}, the PLO lane's
 * 2026-11-21 work, into their own trees. scripts/agent-hooks/refuse-git-stash.sh
 * is a Claude Code PreToolUse hook (.claude/settings.json, matcher Bash) that
 * refuses any `git stash` but `list` and `show` before git runs.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..');
const HOOK = join(ROOT, 'scripts/agent-hooks/refuse-git-stash.sh');

function exitOf(command: string): number {
  try {
    execFileSync('bash', [HOOK], {
      input: JSON.stringify({ tool_input: { command } }),
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    return 0;
  } catch (e: any) {
    return e.status ?? -1;
  }
}

describe('the stash guard', () => {
  it.each([
    'git stash pop',
    'git stash',
    'git stash apply stash@{0}',
    "git stash drop 'stash@{0}'",
    'git stash push -m wip',
    'git -C ~/Documents/club-arena stash pop',
    'cd x && git status && git stash pop',
    'git --no-pager stash apply',
  ])('refuses %s', (cmd) => {
    expect(exitOf(cmd)).toBe(2);
  });

  it.each([
    'git stash list',
    'git stash show -p stash@{0}',
    'git status',
    'echo "git stash pop"',
    'gitk stash',
    'npm test',
  ])('allows %s', (cmd) => {
    expect(exitOf(cmd)).toBe(0);
  });

  it('a call it cannot read passes (the hook never blocks unrelated tools)', () => {
    expect(execFileSync('bash', [HOOK], { input: 'not json' }).toString()).toBe('');
  });

  it('is wired as a PreToolUse hook on Bash', () => {
    const settings = JSON.parse(readFileSync(join(ROOT, '.claude/settings.json'), 'utf8'));
    const bash = settings.hooks.PreToolUse.filter((h: any) =>
      String(h.matcher).split('|').includes('Bash')
    );
    const commands = bash.flatMap((h: any) => h.hooks.map((x: any) => x.command));
    expect(
      commands.some((c: string) => c.includes('scripts/agent-hooks/refuse-git-stash.sh'))
    ).toBe(true);
  });
});

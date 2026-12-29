import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';

const ROOT = process.cwd();
const PRE_COMMIT = readFileSync(join(ROOT, '.husky/pre-commit'), 'utf8');
const PRE_PUSH = readFileSync(join(ROOT, '.husky/pre-push'), 'utf8');
const AGENT_PUSH = readFileSync(join(ROOT, 'scripts/agent-push.sh'), 'utf8');

describe('local Mac push and pre-commit hardening', () => {
  it('pre-commit passes --no-stash to lint-staged in linked worktrees (.git file) and preserves default stash in primary clones (.git dir)', () => {
    const start = PRE_COMMIT.indexOf('TOP="$(git rev-parse --show-toplevel)"');
    expect(start).toBeGreaterThan(0);
    const snippet = PRE_COMMIT.slice(start);

    const runSnippet = (linkedWorktree: boolean, base = '') => {
      const dir = mkdtempSync(join(tmpdir(), 'ca-precommit-stash-'));
      try {
        const bin = join(dir, 'bin');
        const repo = join(dir, 'repo');
        const argsLog = join(dir, 'ls-args.log');
        mkdirSync(bin, { recursive: true });
        mkdirSync(join(repo, 'node_modules/.bin'), { recursive: true });
        if (linkedWorktree) {
          writeFileSync(join(repo, '.git'), 'gitdir: /tmp/fake-worktree\n');
        } else {
          mkdirSync(join(repo, '.git'), { recursive: true });
        }
        writeFileSync(
          join(bin, 'git'),
          `#!/usr/bin/env bash\nif [ "$1" = rev-parse ] && [ "$2" = --show-toplevel ]; then echo '${repo}'; exit 0; fi\nexit 0\n`
        );
        chmodSync(join(bin, 'git'), 0o755);
        writeFileSync(join(bin, 'node'), `#!/usr/bin/env bash\necho "${base}"\n`);
        chmodSync(join(bin, 'node'), 0o755);
        writeFileSync(
          join(repo, 'node_modules/.bin/lint-staged'),
          `#!/usr/bin/env bash\nset -e\n[ "$GIT_CONFIG_COUNT" = 2 ] && [ "$GIT_CONFIG_KEY_0" = color.ui ] && [ "$GIT_CONFIG_VALUE_0" = false ] || exit 1\n[ "$GIT_CONFIG_KEY_1" = status.showUntrackedFiles ] && [ "$GIT_CONFIG_VALUE_1" = no ] || exit 1\nprintf '%s\\n' "$*" > '${argsLog}'\n`
        );
        chmodSync(join(repo, 'node_modules/.bin/lint-staged'), 0o755);

        const res = spawnSync('sh', ['-e', '-c', snippet], {
          cwd: repo,
          encoding: 'utf8',
          env: {
            ...process.env,
            GIT_CONFIG_COUNT: '1',
            GIT_CONFIG_KEY_0: 'color.ui',
            GIT_CONFIG_VALUE_0: 'false',
            PATH: `${bin}:${process.env.PATH}`,
          },
        });
        expect(res.status, res.stderr).toBe(0);
        return readFileSync(argsLog, 'utf8').trim().replace(repo, '<root>');
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    };

    const config = '--config <root>/package.json';
    expect(runSnippet(true)).toBe(config + ' --no-stash');
    expect(runSnippet(false)).toBe(config);
    expect(runSnippet(true, 'abc')).toBe('--diff abc ' + config + ' --no-stash');
    expect(runSnippet(false, 'abc')).toBe('--diff abc ' + config);
  });
});

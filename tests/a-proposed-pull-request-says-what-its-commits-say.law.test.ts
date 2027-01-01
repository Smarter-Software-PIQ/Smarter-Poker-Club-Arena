/**
 * A PROPOSED PULL REQUEST SAYS WHAT ITS COMMITS SAY (2026-12-26).
 *
 * Agent Open PR opened a pushed branch within seconds under one fixed line, so
 * every branch that touches a sensitive path was refused for a missing "Security
 * review:" section before its author could write it (four in one morning). The
 * description is the commit messages now, and a branch that still needs a review
 * waits for its author first. The workflow's own script is run here.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { evaluate } from '../scripts/ci/check-sensitive-paths-reviewed.mjs';
import {
  NEEDS_REVIEW,
  describe as described,
} from '../scripts/ci/describe-proposed-pull-request.mjs';

const ROOT = resolve(__dirname, '..');
const codeowners = readFileSync(join(ROOT, '.github/CODEOWNERS'), 'utf8');
const SHA = 'a'.repeat(40);
const SENSITIVE = '.github/workflows/ci.yml';
const REVIEW =
  'Security review: only the step name changes; no permission, secret, trigger or runner is touched.';
const commit = (message: string, parents = 1) => ({
  commit: { message },
  parents: Array(parents).fill({}),
});
const branch = (messages: string[], files = [SENSITIVE]) => ({
  ahead_by: messages.length,
  commits: messages.map((m) => commit(m)),
  files: files.map((filename) => ({ filename })),
});

describe('the description', () => {
  it('carries a review written in the commit, and the real check accepts it', () => {
    const { body, code } = described(
      branch([`ci: rename a step\n\nWhy it changed.\n\n${REVIEW}`]),
      SHA,
      codeowners
    );
    expect(code).toBe(0);
    expect(body).toContain('Why it changed.');
    expect(evaluate({ files: [SENSITIVE], body, codeowners }).verdict).toBe('pass');
  });

  it.each([
    ['nothing about it', 'ci: rename a step\n\nWhy it changed.'],
    ['an empty section', 'ci: rename a step\n\nWhy.\n\nSecurity review:'],
    ['a placeholder', 'ci: rename a step\n\nSecurity review: n/a'],
  ])('with %s still needs a review, here and at the real check', (_label, message) => {
    const { body, code } = described(branch([message]), SHA, codeowners);
    expect(code).toBe(NEEDS_REVIEW);
    expect(evaluate({ files: [SENSITIVE], body, codeowners }).verdict).toBe('fail');
  });

  it('a branch that touches nothing sensitive needs none', () => {
    expect(described(branch(['docs: a note'], ['docs/x.md']), SHA, codeowners).code).toBe(0);
  });

  it('several commits each keep their subject; merges and trailers are left out', () => {
    const comparison = {
      ...branch([]),
      commits: [
        commit('feat: one\n\nFirst.\n\nCo-Authored-By: Someone <x@y.z>'),
        commit("Merge branch 'main' into x", 2),
        commit(`fix: two\n\n${REVIEW}`),
      ],
    };
    const { body, code } = described(comparison, SHA, codeowners);
    expect(code).toBe(0);
    expect(body).toContain('**feat: one**');
    expect(body).toContain('**fix: two**');
    expect(body).not.toMatch(/Co-Authored-By|Merge branch/);
  });

  it('says it could not tell when the file list may be cut short or is unreadable', () => {
    const many = Array.from({ length: 300 }, (_, i) => `docs/${i}.md`);
    expect(described(branch(['docs: many'], many), SHA, codeowners).code).toBe(2);
    expect(described(null, SHA, codeowners).code).toBe(2);
    expect(described(branch(['x']), SHA, '').code).toBe(2);
  });
});

describe('the workflow', () => {
  const run = (
    parse(readFileSync(join(ROOT, '.github/workflows/agent-open-pr.yml'), 'utf8')) as any
  ).jobs['open-pr'].steps.find((step: any) => step.run?.includes('gh pr create')).run as string;

  /** `authorAt`: the look at which the author's own pull request is there. */
  function open(message: string, authorAt = Infinity) {
    const box = mkdtempSync(join(tmpdir(), 'propose-'));
    try {
      writeFileSync(join(box, 'compare.json'), JSON.stringify(branch([message])));
      writeFileSync(join(box, 'sleep'), '#!/bin/bash\necho "$1" >> "$BOX/slept"\n', {
        mode: 0o755,
      });
      writeFileSync(
        join(box, 'gh'),
        `#!/bin/bash
all="$*"
while [ $# -gt 0 ]; do [ "$1" = --body-file ] && body="$2"; shift; done
case "$all" in
  "pr create"*) cp "$body" "$BOX/created"; echo https://example.test/pull/1 ;;
  "pr list"*"--state open"*) echo x >> "$BOX/looks"; [ "$(wc -l < "$BOX/looks")" -ge "$AUTHOR_AT" ] && echo 1 || echo 0 ;;
  "pr list"*"--state closed"*) echo ;;
  *"/commits/heads/"*) echo "$SIGNAL_SHA" ;;
  *"/compare/"*) cat "$BOX/compare.json" ;;
  *"/commits/"*) echo "ci: rename a step" ;;
  *) exit 9 ;;
esac
`,
        { mode: 0o755 }
      );
      const result = spawnSync('bash', ['-c', run], {
        cwd: ROOT,
        encoding: 'utf8',
        env: {
          ...process.env,
          PATH: `${box}:${process.env.PATH}`,
          BOX: box,
          AUTHOR_AT: String(authorAt === Infinity ? 9999 : authorAt),
          REPO: 'o/r',
          BRANCH: 'claude/x',
          SIGNAL_SHA: SHA,
          DEFAULT_BRANCH: 'main',
        },
      });
      const read = (name: string) =>
        existsSync(join(box, name)) ? readFileSync(join(box, name), 'utf8') : null;
      return {
        status: result.status,
        created: read('created'),
        waited: (read('slept') ?? '').trim().split('\n').map(Number).slice(1),
      };
    } finally {
      rmSync(box, { recursive: true, force: true });
    }
  }

  it('opens at once with the review from the commit', () => {
    const { status, created, waited } = open(`ci: rename a step\n\n${REVIEW}`);
    expect(status).toBe(0);
    expect(created).toContain(REVIEW);
    expect(waited).toEqual([]);
  });

  it('waits for the author when the review is missing, and then opens nothing', () => {
    const { status, created, waited } = open('ci: rename a step', 5);
    expect(status).toBe(0);
    expect(created).toBeNull();
    expect(waited.length).toBeGreaterThan(0);
  });

  it('still opens it when the author never comes, inside the job limit', () => {
    const { created, waited } = open('ci: rename a step');
    expect(created).toContain('proposal');
    expect(waited.reduce((sum, seconds) => sum + seconds, 0)).toBe(240);
  });
});

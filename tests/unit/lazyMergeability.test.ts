/**
 * LAW: the branch-to-PR chain is native-event driven, not a periodic repair.
 */
import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import YAML from 'yaml';

const read = (path: string) => readFileSync(resolve(__dirname, '../..', path), 'utf8');

describe('event-driven branch proposal and protected merge', () => {
  const signal = read('.github/workflows/agent-branch-proposal.yml');
  const opener = read('.github/workflows/agent-open-pr.yml');
  const autopilot = read('.github/workflows/agent-autopilot.yml');

  it('the branch-authored signal has read-only contents and no secret reference', () => {
    expect(signal).toMatch(/permissions:\s*\n\s*contents:\s*read/);
    expect(signal).not.toMatch(/secrets\.|pull-requests:\s*write|contents:\s*write/);
  });

  it('the trusted opener consumes only a completed signal from this repository', () => {
    expect(opener).toContain("workflows: ['Agent Branch Proposal']");
    expect(opener).toContain('head_repository.full_name == github.repository');
    expect(opener).toContain("conclusion == 'success'");
  });

  it('preview branches are excluded by both producer and privileged consumer', () => {
    expect(signal).toContain("'preview/**'");
    expect(opener).toContain("'preview/'");
  });

  it('native pull-request events replace the old sweep and branch rewrites', () => {
    expect(autopilot).toContain('pull_request_target:');
    expect(autopilot).toContain(
      'github.event.pull_request.head.repo.full_name == github.repository'
    );
    expect(autopilot).not.toMatch(/\bschedule:|update-branch|re-trigger checks/);
    const executable = opener
      .split('\n')
      .filter((line) => !/^\s*#/.test(line))
      .join('\n');
    expect(executable).not.toMatch(/GITHUB_TOKEN_FALLBACK|GH_PAT|\bsweep\b/);
  });

  it('guards against duplicate PR races with a bounded grace re-check and idempotent create handling without closing PRs', () => {
    expect(opener).toContain('sleep 15');
    expect(
      opener.match(/gh pr list --repo "\$REPO" --head "\$BRANCH" --state open/g)?.length
    ).toBeGreaterThanOrEqual(3);
    expect(opener).toContain('A concurrent PR for $BRANCH won the race');
    expect(opener).not.toMatch(/gh\s+pr\s+close/);
  });

  // #14272 was closed at 15:19 on 2026-12-24; this job had waited for a runner
  // since the push and opened the same commit again at 15:25 as #14276.
  describe('a pull request somebody closed is not opened again for the same commit', () => {
    const HEAD = 'a'.repeat(40);
    const OLD = 'b'.repeat(40);
    const script = (YAML.parse(opener) as any).jobs['open-pr'].steps.find((step: any) =>
      step.run?.includes('gh pr create')
    ).run as string;

    function open(closed: { number: number; headRefOid: string }[], head = HEAD) {
      const box = mkdtempSync(join(tmpdir(), 'agent-open-pr-'));
      try {
        writeFileSync(join(box, 'closed.json'), JSON.stringify(closed));
        writeFileSync(join(box, 'sleep'), '#!/bin/bash\n', { mode: 0o755 });
        writeFileSync(
          join(box, 'gh'),
          `#!/bin/bash
all="$*"
while [ $# -gt 0 ]; do [ "$1" = --jq ] && filter="$2"; shift; done
case "$all" in
  "pr create"*) echo created >> "$BOX/created"; echo https://example.test/pull/1 ;;
  "pr list"*"--state open"*) echo 0 ;;
  "pr list"*"--state closed"*) jq -r "$filter" "$BOX/closed.json" ;;
  *"/commits/heads/"*) echo "$HEAD_TEST" ;;
  *"/compare/"*) echo '{"ahead_by":3,"files":[],"commits":[]}' ;;
  *"/commits/"*) echo "fix: a change" ;;
  *) exit 9 ;;
esac
`,
          { mode: 0o755 }
        );
        const run = spawnSync('bash', ['-c', script], {
          cwd: resolve(__dirname, '../..'),
          encoding: 'utf8',
          env: {
            ...process.env,
            PATH: `${box}:${process.env.PATH}`,
            BOX: box,
            HEAD_TEST: head,
            REPO: 'o/r',
            BRANCH: 'claude/x',
            SIGNAL_SHA: HEAD,
            DEFAULT_BRANCH: 'main',
          },
        });
        return { status: run.status, created: existsSync(join(box, 'created')), out: run.stdout };
      } finally {
        rmSync(box, { recursive: true, force: true });
      }
    }

    it('leaves a closed commit closed, and says which pull request decided', () => {
      const result = open([{ number: 14272, headRefOid: HEAD }]);
      expect(result).toMatchObject({ status: 0, created: false });
      expect(result.out).toContain('#14272');
    });

    it('still opens a new branch, and a new commit on a branch whose pull request closed', () => {
      expect(open([])).toMatchObject({ status: 0, created: true });
      expect(open([{ number: 14272, headRefOid: OLD }])).toMatchObject({
        status: 0,
        created: true,
      });
    });

    it('opens nothing when it cannot read the branch', () => {
      expect(open([], '')).toMatchObject({ status: 1, created: false });
    });
  });
});

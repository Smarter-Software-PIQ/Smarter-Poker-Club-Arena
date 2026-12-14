/**
 * AN OPEN PULL REQUEST KEEPS ITS BRANCH PUSHABLE (2026-12-10).
 *
 * scripts/guard-merged-branch.sh sorted the branch's same-repository pull
 * requests by number and judged only the highest. agent/plo-lead17/nlh-hu2 had
 * OPEN #13089 and a duplicate #13090 opened one second later and closed, so a
 * docs-only push to the open PR was refused as "belongs to CLOSED pull request
 * #13090". The guard now judges every PR on the branch: any OPEN one admits the
 * push; a branch whose PRs are all closed or merged is refused exactly as
 * before, named by the newest. Both lookup arms (GraphQL first, REST fallback)
 * are exercised for every case.
 */
import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const GUARD = resolve(__dirname, '../../scripts/guard-merged-branch.sh');
const OWNER = 'Smarter-Software-PIQ';
const BRANCH = 'agent/plo-lead17/nlh-hu2';

type Pr = { number: number; state: 'OPEN' | 'CLOSED' | 'MERGED' };

function graphqlDoc(prs: Pr[]) {
  return JSON.stringify({
    data: {
      repository: {
        databaseId: 1132369872,
        nameWithOwner: `${OWNER}/Smarter-Poker-Club-Arena`,
        owner: { login: OWNER },
        pullRequests: {
          nodes: prs.map((p) => ({
            number: p.number,
            state: p.state,
            mergedAt: p.state === 'MERGED' ? '2026-12-10T12:00:00Z' : null,
            headRepositoryOwner: { login: OWNER },
          })),
        },
      },
    },
  });
}

function restPulls(prs: Pr[]) {
  return JSON.stringify(
    prs.map((p) => ({
      number: p.number,
      state: p.state === 'OPEN' ? 'open' : 'closed',
      merged_at: p.state === 'MERGED' ? '2026-12-10T12:00:00Z' : null,
    }))
  );
}

function runGuard(arm: 'graphql' | 'rest', prs: Pr[]) {
  const box = mkdtempSync(join(tmpdir(), 'guard-open-pr-'));
  try {
    const trace = join(box, 'trace');
    writeFileSync(
      join(box, 'gh'),
      `#!/usr/bin/env bash
printf '%s\\n' "$*" >> "$GUARD_TRACE"
case "$*" in
  *'api graphql'*)
    if [ "$GUARD_ARM" = graphql ]; then printf '%s' "$GUARD_GQL"; exit 0; fi
    exit 1 ;;
  *'/pulls'*) printf '%s' "$GUARD_REST_PRS" ;;
  *) printf '%s' "$GUARD_REST_ID" ;;
esac
`
    );
    chmodSync(join(box, 'gh'), 0o755);
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      PATH: `${box}:${process.env.PATH}`,
      GUARD_TRACE: trace,
      GUARD_ARM: arm,
      GUARD_GQL: graphqlDoc(prs),
      GUARD_REST_PRS: restPulls(prs),
      GUARD_REST_ID: JSON.stringify({
        id: 1132369872,
        full_name: `${OWNER}/Smarter-Poker-Club-Arena`,
        owner: { login: OWNER },
      }),
    };
    // keep the proxy fallback (a real network call) out of a unit test
    for (const k of ['NODE_EXTRA_CA_CERTS', 'HTTPS_PROXY', 'https_proxy']) delete env[k];
    const run = spawnSync(
      'bash',
      [GUARD, BRANCH, 'origin', `git@github.com:${OWNER}/Smarter-Poker-Club-Arena.git`],
      { encoding: 'utf8', timeout: 10000, env }
    );
    return {
      status: run.status,
      output: `${run.stdout}${run.stderr}`,
      trace: existsSync(trace) ? readFileSync(trace, 'utf8') : '',
    };
  } finally {
    rmSync(box, { recursive: true, force: true });
  }
}

describe.each(['graphql', 'rest'] as const)(
  'the merged-branch guard judges every pull request on the branch (%s arm)',
  (arm) => {
    const expectArm = (trace: string) => {
      expect(trace).toContain('api graphql');
      if (arm === 'graphql') expect(trace).not.toContain('/pulls');
      else expect(trace).toContain('/pulls');
    };

    it('admits a branch whose only pull request is open', () => {
      const r = runGuard(arm, [{ number: 13089, state: 'OPEN' }]);
      expect(r.status, r.output).toBe(0);
      expectArm(r.trace);
    });

    it('admits an open pull request with a newer closed duplicate (the #13089 / #13090 case)', () => {
      const r = runGuard(arm, [
        { number: 13090, state: 'CLOSED' },
        { number: 13089, state: 'OPEN' },
      ]);
      expect(r.output).not.toContain('CLOSED pull request #13090');
      expect(r.status, r.output).toBe(0);
      expectArm(r.trace);
    });

    it('admits an open pull request with an older closed duplicate', () => {
      const r = runGuard(arm, [
        { number: 13090, state: 'OPEN' },
        { number: 13089, state: 'CLOSED' },
      ]);
      expect(r.status, r.output).toBe(0);
    });

    it('admits an open pull request whatever merged and closed PRs also name the branch', () => {
      const r = runGuard(arm, [
        { number: 13091, state: 'MERGED' },
        { number: 13090, state: 'CLOSED' },
        { number: 13089, state: 'OPEN' },
      ]);
      expect(r.status, r.output).toBe(0);
    });

    it('refuses a branch whose only pull request is merged', () => {
      const r = runGuard(arm, [{ number: 13089, state: 'MERGED' }]);
      expect(r.status).toBe(1);
      expect(r.output).toContain(`destination '${BRANCH}' belongs to MERGED pull request #13089`);
    });

    it('refuses a branch whose only pull request is closed', () => {
      const r = runGuard(arm, [{ number: 13089, state: 'CLOSED' }]);
      expect(r.status).toBe(1);
      expect(r.output).toContain(`destination '${BRANCH}' belongs to CLOSED pull request #13089`);
    });

    it('refuses a branch whose pull requests are all closed or merged, naming the newest', () => {
      const merged = runGuard(arm, [
        { number: 13089, state: 'CLOSED' },
        { number: 13090, state: 'MERGED' },
      ]);
      expect(merged.status).toBe(1);
      expect(merged.output).toContain('MERGED pull request #13090');
      const closed = runGuard(arm, [
        { number: 13089, state: 'MERGED' },
        { number: 13090, state: 'CLOSED' },
      ]);
      expect(closed.status).toBe(1);
      expect(closed.output).toContain('CLOSED pull request #13090');
    });

    it('admits a branch with no pull request', () => {
      const r = runGuard(arm, []);
      expect(r.status, r.output).toBe(0);
      expectArm(r.trace);
    });
  }
);

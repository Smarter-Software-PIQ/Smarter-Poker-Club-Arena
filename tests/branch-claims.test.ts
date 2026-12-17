/**
 * Branch and feature claims (scripts/agents/claim-branch.mjs, docs/BRANCH-CLAIMS.md).
 *
 * The decision rules, then the real store: a disposable bare repository stands
 * in for origin and two clones stand in for two agent sessions racing.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  MAX_HOURS,
  claimPath,
  decideClaim,
  decideRelease,
  pushWarning,
  readStore,
  writeStore,
} from '../scripts/agents/branch-claims-lib.mjs';

const NOW = new Date('2026-12-17T20:00:00Z');
const at = (h: number) => new Date(NOW.getTime() + h * 3600_000).toISOString();
const claimOf = (o: Record<string, string>) => ({
  branch: 'claude/x',
  feature: 'Feature X',
  holder: 'session-a',
  claimedAt: at(-1),
  renewedAt: at(-1),
  expiresAt: at(3),
  ...o,
});

describe('claim decisions', () => {
  it('a free branch is claimed for four hours by default, never more than eight', () => {
    const d = decideClaim([], { branch: 'claude/x', feature: 'X', holder: 'a' }, NOW);
    expect(d.action).toBe('claim');
    expect(d.claim.expiresAt).toBe(at(4));
    const long = decideClaim([], { branch: 'claude/x', feature: 'X', holder: 'a', hours: 72 }, NOW);
    expect(long.claim.expiresAt).toBe(at(MAX_HOURS));
  });

  it('a second live claim on the same branch by another session is refused and names the holder', () => {
    const d = decideClaim(
      [claimOf({})],
      { branch: 'claude/x', feature: 'Y', holder: 'session-b' },
      NOW
    );
    expect(d).toMatchObject({
      action: 'refuse',
      reason: 'branch_claimed',
      conflict: { holder: 'session-a' },
    });
  });

  it('the same feature on another branch by another session is refused too', () => {
    const d = decideClaim(
      [claimOf({})],
      { branch: 'claude/y', feature: '  feature   x ', holder: 'session-b' },
      NOW
    );
    expect(d).toMatchObject({ action: 'refuse', reason: 'feature_claimed' });
  });

  it('the holder renews its own claim and keeps the original claim time', () => {
    const d = decideClaim(
      [claimOf({})],
      { branch: 'claude/x', feature: 'Feature X', holder: 'session-a', pr: '42' },
      NOW
    );
    expect(d.action).toBe('renew');
    expect(d.claim).toMatchObject({
      claimedAt: at(-1),
      renewedAt: NOW.toISOString(),
      expiresAt: at(4),
      pr: '42',
    });
  });

  it('an expired claim is taken over and the previous claim travels with the new one', () => {
    const old = claimOf({ expiresAt: at(-0.5) });
    const d = decideClaim(
      [old],
      { branch: 'claude/x', feature: 'Feature X', holder: 'session-b' },
      NOW
    );
    expect(d.action).toBe('takeover');
    expect(d.claim.previous).toMatchObject({ holder: 'session-a', expiresAt: at(-0.5) });
  });

  it('only the holder releases a live claim; anyone clears an expired one', () => {
    expect(
      decideRelease([claimOf({})], { branch: 'claude/x', holder: 'session-b' }, NOW).action
    ).toBe('refuse');
    expect(
      decideRelease([claimOf({})], { branch: 'claude/x', holder: 'session-a' }, NOW).action
    ).toBe('release');
    expect(
      decideRelease(
        [claimOf({ expiresAt: at(-1) })],
        { branch: 'claude/x', holder: 'session-b' },
        NOW
      ).action
    ).toBe('release');
  });

  it('a push warning names another session’s live claim and stays quiet for the holder', () => {
    expect(pushWarning([claimOf({})], { branch: 'claude/x', holder: 'session-b' }, NOW)).toContain(
      'session-a'
    );
    expect(pushWarning([claimOf({})], { branch: 'claude/x', holder: 'session-a' }, NOW)).toBeNull();
    expect(
      pushWarning([claimOf({ expiresAt: at(-1) })], { branch: 'claude/x', holder: 'b' }, NOW)
    ).toBeNull();
  });

  it('a branch name with slashes is one file', () => {
    expect(claimPath('claude/a/b')).toBe('claims/claude__a__b.json');
  });
});

describe('the claim store on a real remote', () => {
  const dir = mkdtempSync(join(tmpdir(), 'branch-claims-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const sh = (cwd: string, ...args: string[]) =>
    execFileSync('git', args, {
      cwd,
      encoding: 'utf8',
      env: { ...process.env, GIT_DIR: undefined } as NodeJS.ProcessEnv,
    });
  const origin = join(dir, 'origin.git');
  const a = join(dir, 'a');
  const b = join(dir, 'b');
  sh(dir, 'init', '--quiet', '--bare', origin);
  for (const c of [a, b]) {
    sh(dir, 'init', '--quiet', c);
    sh(c, 'remote', 'add', 'origin', origin);
  }

  it('records a claim, refuses a racing writer on a stale tip, and releases', () => {
    const first = readStore(a);
    expect(first).toEqual({ tip: null, claims: [] });
    const staleForB = readStore(b);

    const d = decideClaim(first.claims, { branch: 'claude/x', feature: 'X', holder: 'a' }, NOW);
    expect(writeStore(a, 'origin', first.tip, 'claude/x', d.claim, 'claim claude/x').ok).toBe(true);

    // b decided against the empty store it read before a's push: its push is not a fast-forward.
    const db = decideClaim(
      staleForB.claims,
      { branch: 'claude/x', feature: 'X', holder: 'b' },
      NOW
    );
    expect(db.action).toBe('claim');
    expect(writeStore(b, 'origin', staleForB.tip, 'claude/x', db.claim, 'claim claude/x')).toEqual({
      ok: false,
      raced: true,
    });

    // Re-read: b now sees a's claim and is refused.
    const fresh = readStore(b);
    expect(fresh.claims).toEqual([expect.objectContaining({ branch: 'claude/x', holder: 'a' })]);
    expect(
      decideClaim(fresh.claims, { branch: 'claude/x', feature: 'X', holder: 'b' }, NOW).action
    ).toBe('refuse');

    // A second branch lands beside the first, then a releases its own.
    const d2 = decideClaim(fresh.claims, { branch: 'claude/y', feature: 'Y', holder: 'b' }, NOW);
    expect(writeStore(b, 'origin', fresh.tip, 'claude/y', d2.claim, 'claim claude/y').ok).toBe(
      true
    );
    const both = readStore(a);
    expect(both.claims.map((c: { branch: string }) => c.branch).sort()).toEqual([
      'claude/x',
      'claude/y',
    ]);
    expect(writeStore(a, 'origin', both.tip, 'claude/x', null, 'release claude/x').ok).toBe(true);
    expect(readStore(a).claims.map((c: { branch: string }) => c.branch)).toEqual(['claude/y']);

    // Nothing is silently deleted: the store's history keeps every claim.
    expect(sh(origin, 'log', '--format=%s', 'agent-claims').trim().split('\n')).toEqual([
      'release claude/x',
      'claim claude/y',
      'claim claude/x',
    ]);
  });

  it('the CLI refuses a second session and exits 3', () => {
    const cli = join(__dirname, '..', 'scripts', 'agents', 'claim-branch.mjs');
    const run = (cwd: string, ...args: string[]) =>
      spawnSync('node', [cli, ...args], {
        cwd,
        encoding: 'utf8',
        env: { ...process.env, AGENT_CLAIM_HOLDER: '' },
      });
    const ok = run(a, 'claim', '--branch', 'claude/z', '--feature', 'Z', '--holder', 'a');
    expect(ok.status).toBe(0);
    expect(ok.stdout).toContain('claim: a holds claude/z');
    const refused = run(b, 'claim', '--branch', 'claude/z', '--feature', 'Other', '--holder', 'b');
    expect(refused.status).toBe(3);
    expect(refused.stdout).toContain('REFUSED (branch_claimed)');
    const warn = run(b, 'check', '--branch', 'claude/z', '--holder', 'b', '--warn-only');
    expect(warn.status).toBe(0);
    expect(warn.stdout).toContain('WARNING: branch claude/z is claimed by a');
    expect(run(a, 'release', '--branch', 'claude/z', '--holder', 'a').status).toBe(0);
    expect(run(b, 'check', '--branch', 'claude/z', '--holder', 'b').status).toBe(0);
  });

  it('the pre-push hook lets a claims-only store push through and hands every other push back intact', () => {
    const hook = readFileSync(join(__dirname, '..', '.husky', 'pre-push'), 'utf8');
    const start = hook.indexOf('# ── A PUSH TO THE CLAIM STORE CARRIES NO CODE');
    const end = hook.indexOf('exec </dev/null\nfi\n', start) + 'exec </dev/null\nfi\n'.length;
    expect(start).toBeGreaterThan(0);
    const block = hook.slice(start, end) + 'echo FELL_THROUGH; cat\n';
    const tip = sh(origin, 'rev-parse', 'agent-claims').trim();
    const zero = '0'.repeat(40);
    const run = (stdin: string) =>
      spawnSync('bash', ['-c', block], { cwd: origin, input: stdin, encoding: 'utf8' });
    const store = run(`refs/heads/agent-claims ${tip} refs/heads/agent-claims ${zero}\n`);
    expect(store.status).toBe(0);
    expect(store.stdout).toContain('claim store push (claims only): OK');
    expect(store.stdout).not.toContain('FELL_THROUGH');
    // The same commit pushed anywhere else, or beside another ref, gets the full hook.
    const elsewhere = `refs/heads/x ${tip} refs/heads/claude/x ${zero}`;
    expect(run(elsewhere + '\n').stdout).toBe(`FELL_THROUGH\n${elsewhere}\n`);
    const mixed = `refs/heads/agent-claims ${tip} refs/heads/agent-claims ${zero}\n${elsewhere}\n`;
    expect(run(mixed).stdout).toBe(`FELL_THROUGH\n${mixed}`);
    expect(run('').stdout).toBe('FELL_THROUGH\n');
    // A commit on the store branch that carries anything but claim files gets the full hook too.
    const blob = execFileSync('git', ['hash-object', '-w', '--stdin'], {
      cwd: origin,
      input: 'x',
      encoding: 'utf8',
    }).trim();
    const tree = execFileSync('git', ['mktree'], {
      cwd: origin,
      input: `100644 blob ${blob}\tsrc.ts\n`,
      encoding: 'utf8',
    }).trim();
    const code = sh(
      origin,
      '-c',
      'user.name=t',
      '-c',
      'user.email=t@t.invalid',
      'commit-tree',
      tree,
      '-p',
      tip,
      '-m',
      'code'
    ).trim();
    const smuggled = `refs/heads/agent-claims ${code} refs/heads/agent-claims ${tip}`;
    expect(run(smuggled + '\n').stdout).toBe(`FELL_THROUGH\n${smuggled}\n`);
  });
});

/**
 * Branch and feature claims: the decision half (pure) and the store half (git).
 *
 * Incidents already have a claim (CLAUDE.md 10.88,
 * smarter_private.fn_claim_reliability_incident): claim before you work, the
 * answer names the holder, a claim expires on its own and a takeover keeps the
 * previous claim on record. This is the same rule for branches and features, so
 * two sessions do not build the same thing on the same branch at the same time.
 *
 * The store is the `agent-claims` branch on origin, a branch with no shared
 * history with main that holds one file per claimed branch:
 * `claims/<branch with / as __>.json`. Every session that can push a branch can
 * claim, with no database access and no credentials beyond git's own. A claim
 * is one commit on the store's tip pushed WITHOUT force, so two sessions racing
 * for the same branch cannot both win: the second push is not a fast-forward,
 * is refused, and is re-decided against the winner's claim. Releasing removes
 * the file in a new commit; the store's history keeps every claim.
 */
import { spawnSync } from 'node:child_process';

export const STORE_BRANCH = 'agent-claims';
export const DEFAULT_HOURS = 4;
export const MAX_HOURS = 8;
const LOCAL_REF = 'refs/agent-claims/store';

export const claimPath = (branch) => `claims/${branch.replace(/\//g, '__')}.json`;

export const isLive = (claim, now) => Date.parse(claim.expiresAt) > now.getTime();

export const normFeature = (f) =>
  String(f ?? '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');

/**
 * Decide a claim request against the current claims.
 * Returns { action: 'claim' | 'renew' | 'takeover' | 'refuse', claim?, conflict?, reason }.
 */
export function decideClaim(claims, req, now = new Date()) {
  const { branch, feature, holder } = req;
  if (!branch || !feature || !holder) throw new Error('branch, feature and holder are required');
  const hours = Math.min(Math.max(Number(req.hours ?? DEFAULT_HOURS), 0.25), MAX_HOURS);
  const existing = claims.find((c) => c.branch === branch);
  const sameFeature = claims.find(
    (c) =>
      c.branch !== branch &&
      c.holder !== holder &&
      isLive(c, now) &&
      normFeature(c.feature) === normFeature(feature)
  );
  if (existing && existing.holder !== holder && isLive(existing, now)) {
    return { action: 'refuse', conflict: existing, reason: 'branch_claimed' };
  }
  if (sameFeature) {
    return { action: 'refuse', conflict: sameFeature, reason: 'feature_claimed' };
  }
  const claim = {
    branch,
    feature,
    holder,
    claimedAt:
      existing && existing.holder === holder && isLive(existing, now)
        ? existing.claimedAt
        : now.toISOString(),
    renewedAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + hours * 3600_000).toISOString(),
    ...(req.pr ? { pr: String(req.pr) } : {}),
    ...(req.note ? { note: String(req.note) } : {}),
  };
  if (!existing) return { action: 'claim', claim, reason: 'free' };
  if (existing.holder === holder && isLive(existing, now)) {
    return { action: 'renew', claim, reason: 'same_holder' };
  }
  // An expired claim, or the holder's own expired claim: taken over, and the
  // previous claim travels with the new one (and stays in the store's history).
  const { previous: _dropped, ...prev } = existing;
  return {
    action: existing.holder === holder ? 'claim' : 'takeover',
    claim: { ...claim, previous: prev },
    reason: 'expired',
  };
}

/** Decide a release: only the holder releases a live claim; anyone may clear an expired one. */
export function decideRelease(claims, { branch, holder }, now = new Date()) {
  const existing = claims.find((c) => c.branch === branch);
  if (!existing) return { action: 'none', reason: 'not_claimed' };
  if (existing.holder === holder || !isLive(existing, now)) {
    return {
      action: 'release',
      claim: existing,
      reason: existing.holder === holder ? 'holder' : 'expired',
    };
  }
  return { action: 'refuse', conflict: existing, reason: 'held_by_another' };
}

/** What a push to `branch` by `holder` should be told (pre-push warning). */
export function pushWarning(claims, { branch, holder }, now = new Date()) {
  const c = claims.find((x) => x.branch === branch && isLive(x, now));
  if (!c || (holder && c.holder === holder)) return null;
  return (
    `branch ${branch} is claimed by ${c.holder} for "${c.feature}" until ${c.expiresAt}` +
    (c.pr ? ` (PR ${c.pr})` : '') +
    (holder ? '' : ' (set AGENT_CLAIM_HOLDER to your session id to skip your own claims)')
  );
}

// ── the store (git) ─────────────────────────────────────────────────────────

function git(cwd, args, opts = {}) {
  const r = spawnSync('git', args, {
    cwd,
    encoding: 'utf8',
    input: opts.input,
    timeout: opts.timeout ?? 30_000,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  });
  return { ok: r.status === 0, out: (r.stdout ?? '').trim(), err: (r.stderr ?? '').trim() };
}

/** Fetch the store. Returns { tip: sha|null, claims } or throws when the remote cannot be read. */
export function readStore(cwd, remote = 'origin', opts = {}) {
  const ls = git(cwd, ['ls-remote', remote, `refs/heads/${STORE_BRANCH}`], opts);
  if (!ls.ok) throw new Error(`cannot read ${remote}: ${ls.err.split('\n').pop()}`);
  const tip = ls.out.split(/\s+/)[0] || null;
  if (!tip) return { tip: null, claims: [] };
  const f = git(
    cwd,
    ['fetch', '--quiet', '--no-tags', remote, `+refs/heads/${STORE_BRANCH}:${LOCAL_REF}`],
    opts
  );
  if (!f.ok) throw new Error(`cannot fetch ${STORE_BRANCH}: ${f.err.split('\n').pop()}`);
  const names = git(cwd, ['ls-tree', '--name-only', `${tip}:claims`]);
  const claims = [];
  if (names.ok && names.out) {
    for (const name of names.out.split('\n')) {
      const blob = git(cwd, ['show', `${tip}:claims/${name}`]);
      try {
        claims.push(JSON.parse(blob.out));
      } catch {
        /* an unreadable file is not a claim */
      }
    }
  }
  return { tip, claims };
}

/**
 * Write one claim file (or remove it with claim = null) on top of `tip` and
 * push without force. Returns { ok: true, sha } or { ok: false, raced: true }
 * when another session moved the store first.
 */
export function writeStore(cwd, remote, tip, branch, claim, message) {
  const entries = [];
  if (tip) {
    const t = git(cwd, ['ls-tree', `${tip}:claims`]);
    if (t.ok && t.out) {
      for (const line of t.out.split('\n')) {
        const name = line.split('\t')[1];
        if (`claims/${name}` !== claimPath(branch)) entries.push(line);
      }
    }
  }
  if (claim) {
    const blob = git(cwd, ['hash-object', '-w', '--stdin'], {
      input: JSON.stringify(claim, null, 2) + '\n',
    });
    if (!blob.ok) throw new Error(blob.err);
    entries.push(`100644 blob ${blob.out}\t${claimPath(branch).slice('claims/'.length)}`);
  }
  const claimsTree = git(cwd, ['mktree'], {
    input: entries.sort().join('\n') + (entries.length ? '\n' : ''),
  });
  if (!claimsTree.ok) throw new Error(claimsTree.err);
  const readme = git(cwd, ['hash-object', '-w', '--stdin'], {
    input:
      'Branch and feature claims. Written only by scripts/agents/claim-branch.mjs; see docs/BRANCH-CLAIMS.md on main.\n',
  });
  const root = git(cwd, ['mktree'], {
    input: `100644 blob ${readme.out}\tREADME.md\n040000 tree ${claimsTree.out}\tclaims\n`,
  });
  if (!root.ok) throw new Error(root.err);
  const commit = git(cwd, [
    '-c',
    'user.name=agent-claims',
    '-c',
    'user.email=agent-claims@noreply.invalid',
    'commit-tree',
    root.out,
    ...(tip ? ['-p', tip] : []),
    '-m',
    message,
  ]);
  if (!commit.ok) throw new Error(commit.err);
  const push = git(cwd, [
    'push',
    '--quiet',
    '--no-verify',
    remote,
    `${commit.out}:refs/heads/${STORE_BRANCH}`,
  ]);
  if (push.ok) return { ok: true, sha: commit.out };
  if (/non-fast-forward|fetch first|rejected|stale info/i.test(push.err))
    return { ok: false, raced: true };
  throw new Error(`push to ${STORE_BRANCH} failed: ${push.err.split('\n').pop()}`);
}

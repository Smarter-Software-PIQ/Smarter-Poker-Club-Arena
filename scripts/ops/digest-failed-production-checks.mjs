#!/usr/bin/env node
/**
 * The "Failed Production Checks" line of the owner's daily Smarter.Poker digest, read from the GitHub API.
 *
 * Contract: docs/ops/digest-failed-production-checks.md. Read-only: GET requests only, no write, no dispatch.
 *
 * For one America/Chicago day (default: the previous one) it lists every production verification job (the
 * Post-Deploy E2E jobs and the scoped proofs that run inside the same workflow) whose attempt ended in failure
 * during that day, with the check name, the revision it verified and the run link, and returns one attention
 * item in the shape fn_sp_digest_attention items already use ({ rule, severity, title, detail }).
 *
 * Three outcomes, never two (CLAUDE.md 10.86): `failed` (an item), `clean` (no item), `unknown` (an item that
 * says the checks could not be read, so "nothing failed" is never inferred from an unreadable API).
 *
 * CLI:
 *   node scripts/ops/digest-failed-production-checks.mjs [--day YYYY-MM-DD] [--repo owner/name] [--via-gh]
 * Token: GH_TOKEN or GITHUB_TOKEN (actions:read). --via-gh reads through the authenticated `gh api` instead.
 * Exit: 0 clean, 1 failures found, 3 could not tell, 64 bad arguments.
 */
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

export const DEFAULT_REPO = 'Smarter-Software-PIQ/Smarter-Poker-Club-Arena';
/** The workflows whose jobs are production verification checks. */
export const PRODUCTION_CHECK_WORKFLOWS = Object.freeze(['post-deploy-e2e.yml']);
/** A run started this long before the day can still finish inside it. */
export const RUN_LOOKBACK_HOURS = 6;
export const RULE = 'production_check_failed';
export const CHICAGO = 'America/Chicago';

const HOUR = 3_600_000;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const SHA_RE = /\b[0-9a-f]{40}\b|\b[0-9a-f]{12}\b/;

/** Minutes Chicago is offset from UTC at instant ms (negative: behind). */
function chicagoOffsetMinutes(ms) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone: CHICAGO,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    })
      .formatToParts(new Date(ms))
      .map((p) => [p.type, p.value])
  );
  const wall = Date.UTC(
    Number(parts.year),
    Number(parts.month) - 1,
    Number(parts.day),
    Number(parts.hour),
    Number(parts.minute),
    Number(parts.second)
  );
  return Math.round((wall - Math.floor(ms / 1000) * 1000) / 60_000);
}

/** The Chicago calendar date of instant ms, YYYY-MM-DD. */
export function chicagoDate(ms) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: CHICAGO,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(ms));
}

/** [start, end) in UTC ms of one Chicago calendar day (23, 24 or 25 hours long). */
export function chicagoDayBounds(day) {
  if (!DAY_RE.test(String(day))) throw new Error(`day must be YYYY-MM-DD, got ${day}`);
  const midnight = (d) => {
    const [y, m, dd] = d.split('-').map(Number);
    const naive = Date.UTC(y, m - 1, dd);
    // Solve local midnight = naive - offset(at that instant); two passes settle it on DST days (the change is at
    // 02:00 local, so midnight keeps the previous offset).
    let ms = naive - chicagoOffsetMinutes(naive) * 60_000;
    ms = naive - chicagoOffsetMinutes(ms) * 60_000;
    return ms;
  };
  const start = midnight(day);
  const next = chicagoDate(start + 30 * HOUR);
  return { day, startMs: start, endMs: midnight(next) };
}

/** The Chicago day before the one containing nowMs. */
export function previousChicagoDay(nowMs) {
  const today = chicagoDayBounds(chicagoDate(nowMs));
  return chicagoDate(today.startMs - HOUR);
}

/** The revision a run verified: the SHA in its title (dispatched proofs name the engine SHA), else head_sha. */
export function runRevision(run) {
  const fromTitle = SHA_RE.exec(String(run?.display_title ?? ''));
  return fromTitle ? fromTitle[0] : String(run?.head_sha ?? '');
}

/**
 * Pure: the runs (each with its jobs) of the production check workflows -> the failures inside [startMs, endMs).
 * A job counts when its conclusion is `failure` and it completed inside the day. Every attempt is read: a failed
 * attempt is a failed production check even when a later attempt of the same run passed.
 */
export function collectFailures(runs, { startMs, endMs }) {
  const out = [];
  for (const run of runs ?? []) {
    for (const job of run.jobs ?? []) {
      if (job?.conclusion !== 'failure') continue;
      const done = Date.parse(job.completed_at ?? '');
      if (!(done >= startMs && done < endMs)) continue;
      const revision = runRevision(run);
      out.push({
        check: String(job.name ?? 'unnamed job'),
        workflow:
          String(
            run.workflowFile ??
              String(run.path ?? '')
                .split('/')
                .pop() ??
              ''
          ) || String(run.name ?? 'workflow'),
        revision,
        revisionShort: revision.slice(0, 12),
        runId: run.id,
        runAttempt: job.run_attempt ?? run.run_attempt ?? 1,
        url: String(job.html_url ?? run.html_url ?? ''),
        completedAt: new Date(done).toISOString(),
      });
    }
  }
  out.sort((a, b) => (a.completedAt < b.completedAt ? -1 : a.completedAt > b.completedAt ? 1 : 0));
  return out;
}

/** One line per failure: check name, revision, run link. */
export function failureLine(f) {
  return `${f.check} (${f.workflow}), revision ${f.revisionShort}, ${f.url}${f.runAttempt > 1 ? ` (attempt ${f.runAttempt})` : ''}`;
}

/**
 * Pure: the attention item for one day, or null when nothing failed.
 * outcome: { status: 'clean' | 'failed' | 'unknown', day, failures?, reason? }
 */
export function attentionItem(outcome) {
  if (!outcome || outcome.status === 'clean') return null;
  if (outcome.status === 'unknown') {
    return {
      rule: RULE,
      severity: 'warning',
      dispatch: false,
      title: `Production checks for ${outcome.day} could not be read (${outcome.reason ?? 'unknown reason'})`,
      detail: { day: outcome.day, status: 'unknown', reason: outcome.reason ?? null, lines: [] },
    };
  }
  const n = outcome.failures.length;
  return {
    rule: RULE,
    severity: 'warning',
    dispatch: false,
    title: `${n} production verification check${n === 1 ? '' : 's'} failed on ${outcome.day}`,
    detail: {
      day: outcome.day,
      status: 'failed',
      count: n,
      failures: outcome.failures,
      lines: outcome.failures.map(failureLine),
    },
  };
}

/** A GET through fetch with a token. Returns { ok, status, json }. */
export function fetchGetter(token, base = 'https://api.github.com') {
  return async (pathAndQuery) => {
    const res = await fetch(`${base}/${pathAndQuery}`, {
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${token}`,
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'smarter-poker-digest',
      },
    });
    let json = null;
    try {
      json = await res.json();
    } catch {
      json = null;
    }
    return { ok: res.ok, status: res.status, json };
  };
}

/** A GET through the authenticated GitHub CLI. */
export function ghGetter() {
  return async (pathAndQuery) => {
    const res = spawnSync('gh', ['api', pathAndQuery], {
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
    });
    if (res.status !== 0) return { ok: false, status: res.status ?? -1, json: null };
    try {
      return { ok: true, status: 200, json: JSON.parse(res.stdout) };
    } catch {
      return { ok: false, status: -1, json: null };
    }
  };
}

/** Read every page of a list endpoint; key is the array's property. Throws on any unreadable page. */
async function readAll(get, path, key) {
  const items = [];
  for (let page = 1; page <= 20; page++) {
    const sep = path.includes('?') ? '&' : '?';
    const res = await get(`${path}${sep}per_page=100&page=${page}`);
    if (!res.ok || !res.json || !Array.isArray(res.json[key])) {
      throw new Error(`GET ${path} page ${page} answered ${res.status}`);
    }
    items.push(...res.json[key]);
    if (res.json[key].length < 100) return items;
  }
  throw new Error(`GET ${path} has more than 20 pages`);
}

/** Read the day from GitHub. Never throws: an unreadable answer is { status: 'unknown', reason }. */
export async function readDay({
  day,
  repo = DEFAULT_REPO,
  get,
  workflows = PRODUCTION_CHECK_WORKFLOWS,
}) {
  const bounds = chicagoDayBounds(day);
  try {
    const from = new Date(bounds.startMs - RUN_LOOKBACK_HOURS * HOUR).toISOString();
    const to = new Date(bounds.endMs).toISOString();
    const runs = [];
    for (const wf of workflows) {
      const list = await readAll(
        get,
        `repos/${repo}/actions/workflows/${wf}/runs?created=${encodeURIComponent(`${from}..${to}`)}`,
        'workflow_runs'
      );
      for (const run of list) {
        const jobs = await readAll(
          get,
          `repos/${repo}/actions/runs/${run.id}/jobs?filter=all`,
          'jobs'
        );
        runs.push({ ...run, workflowFile: wf, jobs });
      }
    }
    const failures = collectFailures(runs, bounds);
    return { status: failures.length ? 'failed' : 'clean', day, failures };
  } catch (err) {
    return { status: 'unknown', day, reason: err instanceof Error ? err.message : String(err) };
  }
}

export function parseArgs(argv) {
  const o = { day: null, repo: DEFAULT_REPO, viaGh: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--day') o.day = argv[++i];
    else if (a === '--repo') o.repo = argv[++i];
    else if (a === '--via-gh') o.viaGh = true;
    else throw new Error(`unknown argument: ${a}`);
  }
  if (o.day !== null && !DAY_RE.test(String(o.day))) throw new Error('--day must be YYYY-MM-DD');
  return o;
}

async function main(argv) {
  let o;
  try {
    o = parseArgs(argv);
  } catch (err) {
    console.error(String(err instanceof Error ? err.message : err));
    return 64;
  }
  const token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN;
  if (!o.viaGh && !token) {
    console.error('no GH_TOKEN or GITHUB_TOKEN; pass --via-gh to read through the GitHub CLI');
    return 64;
  }
  const day = o.day ?? previousChicagoDay(Date.now());
  const outcome = await readDay({
    day,
    repo: o.repo,
    get: o.viaGh ? ghGetter() : fetchGetter(token),
  });
  console.log(JSON.stringify({ outcome: outcome.status, item: attentionItem(outcome) }, null, 2));
  return outcome.status === 'clean' ? 0 : outcome.status === 'failed' ? 1 : 3;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}

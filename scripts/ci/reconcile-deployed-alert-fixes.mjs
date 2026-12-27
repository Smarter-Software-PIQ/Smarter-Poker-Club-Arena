#!/usr/bin/env node
/**
 * Auto-verify `operational_alert_events` on live deploy via `Fixes-Alert:` trailers.
 *
 * Parses `Fixes-Alert: <id>[, <id>...]` trailers from merged commits between
 * the previous live SHA and the new live SHA, verifies git ancestry via
 * `git merge-base --is-ancestor` (never trusts wall-clock order or unmerged
 * commits), and builds/applies idempotent `verified_fixed` updates for
 * `public.operational_alert_events`.
 *
 * Usage:
 *   node scripts/ci/reconcile-deployed-alert-fixes.mjs \
 *     --prev-sha <sha> --new-sha <sha> [--dry-run] [--json]
 */
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const FIXES_ALERT_LINE_RE = /^\s*Fixes-Alert\s*:\s*(.+)$/gim;
const SHA_RE = /^[0-9a-f]{7,40}$/i;
const ALERT_ID_RE = /^#?([0-9]+|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

/**
 * Parse all `Fixes-Alert:` trailer values from a commit message.
 * Supports comma- or whitespace-separated IDs (with optional leading `#`),
 * multiple `Fixes-Alert:` lines, and deduplicates in first-seen order.
 */
export function parseFixesAlertTrailers(commitMessage) {
  if (typeof commitMessage !== 'string' || !commitMessage.trim()) return [];
  const seen = new Set();
  const ids = [];
  FIXES_ALERT_LINE_RE.lastIndex = 0;
  let match;
  while ((match = FIXES_ALERT_LINE_RE.exec(commitMessage)) !== null) {
    const rawTokens = match[1].split(/[,\s]+/).map((t) => t.trim()).filter(Boolean);
    for (const token of rawTokens) {
      const m = ALERT_ID_RE.exec(token);
      if (!m) continue;
      const normalized = m[1];
      if (!seen.has(normalized)) {
        seen.add(normalized);
        ids.push(normalized);
      }
    }
  }
  return ids;
}

/**
 * Extract alert-fix mappings from commit records `{ sha, message }`.
 * Returns an array of `{ alertId, commitShas }` in deterministic order.
 */
export function collectAlertFixesFromLog(commits) {
  const byAlert = new Map();
  for (const commit of commits || []) {
    if (!commit || typeof commit.sha !== 'string' || !SHA_RE.test(commit.sha.trim())) continue;
    const sha = commit.sha.trim().toLowerCase();
    const alertIds = parseFixesAlertTrailers(commit.message);
    for (const alertId of alertIds) {
      if (!byAlert.has(alertId)) byAlert.set(alertId, []);
      const list = byAlert.get(alertId);
      if (!list.includes(sha)) list.push(sha);
    }
  }
  return [...byAlert.entries()].map(([alertId, commitShas]) => ({ alertId, commitShas }));
}

function defaultExecGit(args, { cwd = process.cwd() } = {}) {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 15_000,
  });
}

/**
 * Verify that `commitSha` is a true git ancestor of `liveSha`.
 * Returns `true` iff `git merge-base --is-ancestor <commitSha> <liveSha>` exits 0.
 */
export function verifyLineage(commitSha, liveSha, execGit = defaultExecGit, options = {}) {
  if (!SHA_RE.test(String(commitSha || '')) || !SHA_RE.test(String(liveSha || ''))) {
    return false;
  }
  try {
    execGit(['merge-base', '--is-ancestor', String(commitSha), String(liveSha)], options);
    return true;
  } catch {
    return false;
  }
}

/**
 * Read commits between `prevLiveSha` and `newLiveSha` (or `newLiveSha` alone when
 * `prevLiveSha` is omitted) from git.
 */
export function readCommitsBetween(prevLiveSha, newLiveSha, execGit = defaultExecGit, options = {}) {
  if (!SHA_RE.test(String(newLiveSha || ''))) {
    throw new Error(`invalid newLiveSha: ${newLiveSha}`);
  }
  const range =
    prevLiveSha && SHA_RE.test(String(prevLiveSha))
      ? `${prevLiveSha}..${newLiveSha}`
      : `${newLiveSha}~1..${newLiveSha}`;
  const raw = execGit(['log', '--format=%H%x1f%B%x1e', range], options);
  const commits = [];
  for (const record of String(raw || '').split('\x1e')) {
    const trimmed = record.trim();
    if (!trimmed) continue;
    const sep = trimmed.indexOf('\x1f');
    if (sep === -1) continue;
    const sha = trimmed.slice(0, sep).trim();
    const message = trimmed.slice(sep + 1);
    if (SHA_RE.test(sha)) commits.push({ sha: sha.toLowerCase(), message });
  }
  return commits;
}

/**
 * Build an idempotent verification plan for alerts referenced by commits whose
 * ancestry under `newLiveSha` is proven.
 */
export function buildAlertVerificationPlan({
  prevLiveSha = null,
  newLiveSha,
  commits = [],
  isAncestor = (commitSha, liveSha) => verifyLineage(commitSha, liveSha),
}) {
  if (!SHA_RE.test(String(newLiveSha || ''))) {
    throw new Error(`invalid newLiveSha: ${newLiveSha}`);
  }
  const normalizedNew = String(newLiveSha).toLowerCase();
  const normalizedPrev =
    prevLiveSha && SHA_RE.test(String(prevLiveSha)) ? String(prevLiveSha).toLowerCase() : null;

  const grouped = collectAlertFixesFromLog(commits);
  const updates = [];
  const skippedUnverifiedAncestry = [];

  for (const { alertId, commitShas } of grouped) {
    const verifiedShas = commitShas.filter((sha) => Boolean(isAncestor(sha, normalizedNew)));
    if (verifiedShas.length === 0) {
      skippedUnverifiedAncestry.push({
        alertId,
        commitShas,
        reason: 'commit_not_ancestor_of_live_sha',
      });
      continue;
    }
    updates.push({
      alertId,
      fixedBySha: verifiedShas[0],
      allFixingShas: verifiedShas,
      liveSha: normalizedNew,
      previousLiveSha: normalizedPrev,
      investigationStatus: 'verified_fixed',
    });
  }

  return {
    prevLiveSha: normalizedPrev,
    newLiveSha: normalizedNew,
    updates,
    skippedUnverifiedAncestry,
  };
}

/**
 * Build append-only lookup & resolution-receipt descriptors for `public.operational_alert_events`.
 * Never issues raw UPDATE/DELETE against `operational_alert_events`; instead reads the target
 * alert row and appends a `:resolved` twin through `public.fn_record_operational_alert(...)`.
 */
export function buildAppendOnlyResolvePlans(plan, verifiedAtIso = new Date().toISOString()) {
  return (plan?.updates || []).map((item) => {
    const isNumeric = /^[0-9]+$/.test(item.alertId);
    const metadata = {
      kind: 'deployed_fixes_alert_trailer',
      auto_verified_by: 'reconcile-deployed-alert-fixes',
      resolves_alert_id: item.alertId,
      verified_fixed_at: verifiedAtIso,
      verified_live_sha: item.liveSha,
      previous_live_sha: item.previousLiveSha,
      fixed_by_sha: item.fixedBySha,
      fixing_shas: item.allFixingShas,
    };
    const lookupSql = isNumeric
      ? `SELECT id, source, event_key, alertname, status, severity, investigation_status
           FROM public.operational_alert_events
          WHERE id = $1::bigint
            AND investigation_status IS DISTINCT FROM 'verified_fixed'
            AND investigation_status IS DISTINCT FROM 'historical'
            AND status IS DISTINCT FROM 'resolved'
          LIMIT 1`
      : `SELECT id, source, event_key, alertname, status, severity, investigation_status
           FROM public.operational_alert_events
          WHERE (event_key = $1 OR id::text = $1)
            AND investigation_status IS DISTINCT FROM 'verified_fixed'
            AND investigation_status IS DISTINCT FROM 'historical'
            AND status IS DISTINCT FROM 'resolved'
          ORDER BY id DESC
          LIMIT 1`;
    return {
      alertId: item.alertId,
      lookupSql,
      lookupParams: [item.alertId],
      recordSql:
        'SELECT public.fn_record_operational_alert($1, $2, $3, $4, $5, $6::jsonb) AS id',
      metadata,
    };
  });
}

/**
 * Reconcile alert fixes for a live deploy via append-only `fn_record_operational_alert`.
 * In `dryRun` mode (or when `dbClient` is omitted), returns the plan without mutating DB.
 */
export async function reconcileDeployedAlertFixes({
  prevLiveSha = null,
  newLiveSha,
  cwd = process.cwd(),
  execGit = defaultExecGit,
  dbClient = null,
  dryRun = false,
  verifiedAtIso = new Date().toISOString(),
}) {
  const commits = readCommitsBetween(prevLiveSha, newLiveSha, execGit, { cwd });
  const plan = buildAlertVerificationPlan({
    prevLiveSha,
    newLiveSha,
    commits,
    isAncestor: (commitSha, liveSha) => verifyLineage(commitSha, liveSha, execGit, { cwd }),
  });
  const resolvePlans = buildAppendOnlyResolvePlans(plan, verifiedAtIso);

  if (dryRun || !dbClient) {
    return {
      ...plan,
      dryRun: true,
      applied: [],
      alreadyVerifiedOrMissing: [],
      resolvePlans,
    };
  }

  const applied = [];
  const alreadyVerifiedOrMissing = [];
  for (const entry of resolvePlans) {
    const found = await dbClient.query(entry.lookupSql, entry.lookupParams);
    const row = found?.rows?.[0];
    if (!row || !row.event_key) {
      alreadyVerifiedOrMissing.push(entry.alertId);
      continue;
    }
    const resolvedEventKey = row.event_key.endsWith(':resolved')
      ? row.event_key
      : `${row.event_key}:resolved`;
    const receipt = await dbClient.query(entry.recordSql, [
      row.source || 'deploy-reconciler',
      resolvedEventKey,
      row.alertname || 'DeployedAlertFix',
      'resolved',
      row.severity || 'info',
      JSON.stringify({ ...entry.metadata, original_alert_id: row.id }),
    ]);
    applied.push({
      alertId: entry.alertId,
      resolvedEventKey,
      receiptId: receipt?.rows?.[0]?.id ?? null,
    });
  }

  return {
    ...plan,
    dryRun: false,
    applied,
    alreadyVerifiedOrMissing,
    resolvePlans,
  };
}

export function parseCliArgs(argv) {
  let prevLiveSha = null;
  let newLiveSha = null;
  let dryRun = false;
  let json = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--prev-sha' && argv[i + 1]) {
      prevLiveSha = argv[++i];
    } else if (arg === '--new-sha' && argv[i + 1]) {
      newLiveSha = argv[++i];
    } else if (arg === '--dry-run') {
      dryRun = true;
    } else if (arg === '--json') {
      json = true;
    }
  }
  return { prevLiveSha, newLiveSha, dryRun, json };
}

async function main() {
  const opts = parseCliArgs(process.argv.slice(2));
  if (!opts.newLiveSha) {
    console.error(
      'usage: reconcile-deployed-alert-fixes.mjs --new-sha <sha> [--prev-sha <sha>] [--dry-run] [--json]'
    );
    process.exit(2);
  }
  let dbClient = null;
  if (!opts.dryRun && process.env.DATABASE_URL) {
    let Client;
    try {
      ({ Client } = createRequire(process.cwd() + '/')('pg'));
    } catch {
      ({ Client } = createRequire(import.meta.url)('pg'));
    }
    dbClient = new Client({
      connectionString: process.env.DATABASE_URL,
      ssl: { rejectUnauthorized: false },
    });
    await dbClient.connect();
  }
  try {
    const result = await reconcileDeployedAlertFixes({
      prevLiveSha: opts.prevLiveSha,
      newLiveSha: opts.newLiveSha,
      dryRun: opts.dryRun || !dbClient,
      dbClient,
    });
    if (opts.json) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      console.log(
        `reconcile-deployed-alert-fixes: ${result.updates.length} verified fix(es) for live SHA ${result.newLiveSha.slice(0, 10)}` +
          (result.dryRun ? ' (dry-run)' : ` (${result.applied.length} applied)`)
      );
      for (const u of result.updates) {
        console.log(`  alert ${u.alertId} <- ${u.fixedBySha.slice(0, 10)}`);
      }
      for (const s of result.skippedUnverifiedAncestry) {
        console.log(`  SKIP alert ${s.alertId}: ${s.reason}`);
      }
    }
  } finally {
    if (dbClient) await dbClient.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((err) => {
    console.error(`reconcile-deployed-alert-fixes failed: ${err.message}`);
    process.exit(1);
  });
}

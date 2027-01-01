#!/usr/bin/env node
/**
 * Auto-verify `operational_alert_events` on live deploy via `Fixes-Alert:` trailers.
 *
 * Parses `Fixes-Alert: <id>[, <id>...]` trailers from merged commits between
 * the previous live SHA and the new live SHA, verifies git ancestry via
 * `git merge-base --is-ancestor` (never trusts wall-clock order or unmerged
 * commits), appends `:resolved` receipts via `public.fn_record_operational_alert(...)`,
 * and marks original alert rows `verified_fixed` with `fixing_pr` via the
 * sanctioned `fn_mark_operational_alert_verified_fixed` RPC when installed.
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
const PR_IN_SUBJECT_RE = /\(#([1-9][0-9]*)\)\s*$/m;
const PR_TOKEN_RE = /^pr=(.+)$/i;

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
    const rawTokens = match[1]
      .split(/[,\s]+/)
      .map((t) => t.trim())
      .filter(Boolean);
    for (const token of rawTokens) {
      if (PR_TOKEN_RE.test(token)) continue;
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
 * Extract an explicit `pr=<ref>` token on a `Fixes-Alert:` line or a squash-merge
 * `(#12345)` PR reference from a commit message, or `null` when absent.
 */
export function parseFixingPrFromCommitMessage(commitMessage) {
  if (typeof commitMessage !== 'string' || !commitMessage.trim()) return null;
  FIXES_ALERT_LINE_RE.lastIndex = 0;
  let match;
  while ((match = FIXES_ALERT_LINE_RE.exec(commitMessage)) !== null) {
    const rawTokens = match[1]
      .split(/[,\s]+/)
      .map((t) => t.trim())
      .filter(Boolean);
    for (const token of rawTokens) {
      const pm = PR_TOKEN_RE.exec(token);
      if (pm && pm[1].trim()) return pm[1].trim();
    }
  }
  const firstLine = commitMessage.split(/\r?\n/)[0] || '';
  const subjMatch = PR_IN_SUBJECT_RE.exec(firstLine.trim());
  if (subjMatch) return `#${subjMatch[1]}`;
  return null;
}

/**
 * Extract alert-fix mappings from commit records `{ sha, message }`.
 * Returns an array of `{ alertId, commitShas, fixingPr? }` in deterministic order.
 */
export function collectAlertFixesFromLog(commits) {
  const byAlert = new Map();
  const prBySha = new Map();
  for (const commit of commits || []) {
    if (!commit || typeof commit.sha !== 'string' || !SHA_RE.test(commit.sha.trim())) continue;
    const sha = commit.sha.trim().toLowerCase();
    const parsedPr = parseFixingPrFromCommitMessage(commit.message);
    if (parsedPr && !prBySha.has(sha)) prBySha.set(sha, parsedPr);
    const alertIds = parseFixesAlertTrailers(commit.message);
    for (const alertId of alertIds) {
      if (!byAlert.has(alertId)) byAlert.set(alertId, []);
      const list = byAlert.get(alertId);
      if (!list.includes(sha)) list.push(sha);
    }
  }
  return [...byAlert.entries()].map(([alertId, commitShas]) => {
    const fixingPr = commitShas.map((s) => prBySha.get(s)).find(Boolean) ?? null;
    return fixingPr ? { alertId, commitShas, fixingPr } : { alertId, commitShas };
  });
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
export function readCommitsBetween(
  prevLiveSha,
  newLiveSha,
  execGit = defaultExecGit,
  options = {}
) {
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

  const prBySha = new Map();
  for (const c of commits || []) {
    if (c && typeof c.sha === 'string') {
      const pr = parseFixingPrFromCommitMessage(c.message);
      if (pr) prBySha.set(c.sha.trim().toLowerCase(), pr);
    }
  }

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
    const fixingPr =
      verifiedShas.map((s) => prBySha.get(s)).find(Boolean) ??
      `commit:${verifiedShas[0].slice(0, 12)}`;
    updates.push({
      alertId,
      fixedBySha: verifiedShas[0],
      allFixingShas: verifiedShas,
      fixingPr,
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
 * Build append-only lookup, resolution-receipt, and sanctioned RPC attribution
 * descriptors for `public.operational_alert_events`.
 * Never issues raw UPDATE/DELETE against `operational_alert_events`; instead reads the target
 * alert row, appends a `:resolved` twin through `public.fn_record_operational_alert(...)`,
 * and stamps `verified_fixed` via `public.fn_mark_operational_alert_verified_fixed(...)`.
 */
export function buildAppendOnlyResolvePlans(plan, verifiedAtIso = new Date().toISOString()) {
  return (plan?.updates || []).map((item) => {
    const isNumeric = /^[0-9]+$/.test(item.alertId);
    const fixingPr = item.fixingPr || `commit:${String(item.fixedBySha || '').slice(0, 12)}`;
    const metadata = {
      kind: 'deployed_fixes_alert_trailer',
      auto_verified_by: 'reconcile-deployed-alert-fixes',
      resolves_alert_id: item.alertId,
      fixing_pr: fixingPr,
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
      fixingPr,
      lookupSql,
      lookupParams: [item.alertId],
      recordSql: 'SELECT public.fn_record_operational_alert($1, $2, $3, $4, $5, $6::jsonb) AS id',
      markVerifiedFixedProbeSql:
        "SELECT to_regprocedure('public.fn_mark_operational_alert_verified_fixed(bigint, text, jsonb)') IS NOT NULL AS installed",
      markVerifiedFixedSql:
        'SELECT public.fn_mark_operational_alert_verified_fixed($1::bigint, $2::text, $3::jsonb) AS verified',
      metadata,
    };
  });
}

/**
 * Reconcile alert fixes for a live deploy via append-only `fn_record_operational_alert`
 * plus sanctioned `fn_mark_operational_alert_verified_fixed` attribution when available.
 * In `dryRun` mode (or when neither `dbClient` nor `supabase` is provided), returns the plan without mutating DB.
 */
export async function reconcileDeployedAlertFixes({
  prevLiveSha = null,
  newLiveSha,
  cwd = process.cwd(),
  execGit = defaultExecGit,
  dbClient = null,
  supabase = null,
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

  if (dryRun || (!dbClient && !supabase)) {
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
  let pgMarkRpcInstalled = null;

  for (const entry of resolvePlans) {
    let row = null;
    if (dbClient) {
      const found = await dbClient.query(entry.lookupSql, entry.lookupParams);
      row = found?.rows?.[0] ?? null;
    } else if (supabase && typeof supabase.from === 'function') {
      const isNumeric = /^[0-9]+$/.test(entry.alertId);
      let q = supabase
        .from('operational_alert_events')
        .select('id, source, event_key, alertname, status, severity, investigation_status')
        .neq('status', 'resolved');
      q = isNumeric
        ? q.eq('id', Number(entry.alertId)).limit(1)
        : q.eq('event_key', entry.alertId).order('id', { ascending: false }).limit(1);
      const { data } = await q;
      const candidate = data?.[0] ?? null;
      if (
        candidate &&
        candidate.investigation_status !== 'verified_fixed' &&
        candidate.investigation_status !== 'historical'
      ) {
        row = candidate;
      }
    }

    if (!row || !row.event_key) {
      alreadyVerifiedOrMissing.push(entry.alertId);
      continue;
    }
    const resolvedEventKey = row.event_key.endsWith(':resolved')
      ? row.event_key
      : `${row.event_key}:resolved`;
    const proofMeta = { ...entry.metadata, original_alert_id: row.id };

    let receiptId = null;
    if (dbClient) {
      const receipt = await dbClient.query(entry.recordSql, [
        row.source || 'deploy-reconciler',
        resolvedEventKey,
        row.alertname || 'DeployedAlertFix',
        'resolved',
        row.severity || 'info',
        JSON.stringify(proofMeta),
      ]);
      receiptId = receipt?.rows?.[0]?.id ?? null;
    } else if (supabase && typeof supabase.rpc === 'function') {
      const { data: recData } = await supabase.rpc('fn_record_operational_alert', {
        p_source: row.source || 'deploy-reconciler',
        p_event_key: resolvedEventKey,
        p_alertname: row.alertname || 'DeployedAlertFix',
        p_status: 'resolved',
        p_severity: row.severity || 'info',
        p_payload: proofMeta,
      });
      receiptId = recData ?? null;
    }

    let verifiedFixedMarked = false;
    const attributionProof = { ...proofMeta, resolved_receipt_id: receiptId };
    if (supabase && typeof supabase.rpc === 'function') {
      try {
        const rpcRes = await supabase.rpc('fn_mark_operational_alert_verified_fixed', {
          p_event_id: Number(row.id),
          p_fixing_pr: entry.fixingPr,
          p_proof: attributionProof,
        });
        verifiedFixedMarked = !rpcRes?.error;
      } catch {
        verifiedFixedMarked = false;
      }
    } else if (dbClient) {
      if (pgMarkRpcInstalled === null) {
        try {
          const probe = await dbClient.query(entry.markVerifiedFixedProbeSql);
          pgMarkRpcInstalled =
            probe?.rows?.[0]?.installed === true || probe?.rows?.[0]?.installed === 't';
        } catch {
          pgMarkRpcInstalled = false;
        }
      }
      if (pgMarkRpcInstalled) {
        try {
          await dbClient.query(entry.markVerifiedFixedSql, [
            row.id,
            entry.fixingPr,
            JSON.stringify(attributionProof),
          ]);
          verifiedFixedMarked = true;
        } catch {
          verifiedFixedMarked = false;
        }
      }
    }

    applied.push({
      alertId: entry.alertId,
      resolvedEventKey,
      receiptId,
      fixingPr: entry.fixingPr,
      verifiedFixedMarked,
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
  let supabase = null;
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
  if (!opts.dryRun && process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY) {
    try {
      let createClient;
      try {
        ({ createClient } = createRequire(process.cwd() + '/')('@supabase/supabase-js'));
      } catch {
        ({ createClient } = createRequire(import.meta.url)('@supabase/supabase-js'));
      }
      supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, {
        auth: { persistSession: false, autoRefreshToken: false },
      });
    } catch {
      supabase = null;
    }
  }
  try {
    const result = await reconcileDeployedAlertFixes({
      prevLiveSha: opts.prevLiveSha,
      newLiveSha: opts.newLiveSha,
      dryRun: opts.dryRun || (!dbClient && !supabase),
      dbClient,
      supabase,
    });
    if (opts.json) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      console.log(
        `reconcile-deployed-alert-fixes: ${result.updates.length} verified fix(es) for live SHA ${result.newLiveSha.slice(0, 10)}` +
          (result.dryRun ? ' (dry-run)' : ` (${result.applied.length} applied)`)
      );
      for (const u of result.updates) {
        console.log(`  alert ${u.alertId} <- ${u.fixedBySha.slice(0, 10)} (${u.fixingPr})`);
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

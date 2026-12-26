#!/usr/bin/env node
/**
 * A BACKUP CERTIFICATION REFUSAL REACHES THE ALERTS (2026-12-18).
 *
 * At 4:58 PM CST on 2026-12-18 Backup certification refused the candidate for
 * the 7:00 PM engine cycle (server/standby/standby-trials.sh
 * check_lightning_eviction_invariants). The refusal was a commit status,
 * `backup-engine/certified = failure`, and nothing read it: the cycle was
 * lost and the reason was found afterwards.
 *
 * This reads the newest commits on main, newest first, and the latest
 * `backup-engine/certified` status of each, and decides what the lightning
 * alerts must say (public.fn_lightning_ops_notice, service role):
 *   - every REFUSED candidate (failure) newer than the newest CERTIFIED one is
 *     raised, one critical alert per commit, naming the status description (the
 *     reason) and the run that wrote it;
 *   - a candidate with NO VERDICT (error: the run tested nothing) is raised
 *     only when no candidate was certified in the last three hours, one engine
 *     cycle. Otherwise a certified build is ready and the cycle is not at risk;
 *     it is printed as `unsettled` (2026-12-26, alert 464172);
 *   - when the newest decided candidate is CERTIFIED, every open refusal is
 *     closed (a later candidate can serve the cycle).
 * Pending or missing statuses are not decisions and are skipped.
 *
 *   node scripts/ci/backup-refusal-notice.mjs            (GITHUB_TOKEN, SUPABASE_URL,
 *                                                         SUPABASE_SERVICE_ROLE_KEY)
 *   node scripts/ci/backup-refusal-notice.mjs --dry-run  (prints the decision only)
 *
 * Runbook: docs/runbooks/lightning-prime-time.md#backup_certification
 */
import { pathToFileURL } from 'node:url';

export const CONTEXT = 'backup-engine/certified';
export const COMMITS = 25;
/** One engine cycle: a certificate younger than this can serve the next one. */
export const FRESH_CERTIFICATE_MS = 3 * 60 * 60 * 1000;

/**
 * rows: [{ sha, status: { state, description, target_url, created_at } | null }], newest first.
 * Returns { raise: [{ sha, detail }], unsettled: [{ sha, detail }], pass: sha | null }.
 * An unreadable certificate time is not a fresh certificate, so a no-verdict is raised.
 */
export function decide(rows, now = Date.now()) {
  const undecided = [];
  let certified = null;
  for (const row of rows) {
    const state = row?.status?.state;
    if (!/^[0-9a-f]{40}$/.test(row?.sha ?? '')) continue;
    if (state === 'success') {
      certified = row;
      break;
    }
    if (state === 'failure' || state === 'error') {
      const why = String(row.status.description ?? '').replace(/[\r\n]+/g, ' ').trim() || 'no reason given';
      const where = row.status.target_url ? ` (${row.status.target_url})` : '';
      undecided.push({ state, sha: row.sha, detail: `${state}: ${why}${where}`.slice(0, 500) });
    }
  }
  const fresh = now - Date.parse(certified?.status?.created_at ?? '') < FRESH_CERTIFICATE_MS;
  const pick = (want) => undecided.filter(want).map(({ sha, detail }) => ({ sha, detail }));
  const raise = pick((u) => u.state === 'failure' || !fresh);
  const unsettled = pick((u) => u.state === 'error' && fresh);
  return { raise, unsettled, pass: certified && raise.length === 0 ? certified.sha : null };
}

async function main() {
  const dryRun = process.argv.includes('--dry-run');
  const repo = process.env.GITHUB_REPOSITORY || 'Smarter-Software-PIQ/Smarter-Poker-Club-Arena';
  const gh = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
  if (!gh) throw new Error('GITHUB_TOKEN is required to read commit statuses');
  const api = async (path) => {
    const res = await fetch(`https://api.github.com/repos/${repo}${path}`, {
      headers: { Authorization: `Bearer ${gh}`, Accept: 'application/vnd.github+json' },
    });
    if (!res.ok) throw new Error(`GitHub ${path}: HTTP ${res.status}`);
    return res.json();
  };
  const commits = await api(`/commits?sha=main&per_page=${COMMITS}`);
  const rows = [];
  for (const c of commits) {
    const statuses = await api(`/commits/${c.sha}/statuses?per_page=100`);
    // The API lists newest first: the first entry for the context is its state now.
    const status = statuses.find((s) => s.context === CONTEXT) ?? null;
    rows.push({ sha: c.sha, status });
    if (status?.state === 'success') break;
  }
  const decision = decide(rows);
  console.log(JSON.stringify({ read: rows.length, ...decision }));
  if (dryRun) return;

  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error('SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required');
  const notice = async (body) => {
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      const res = await fetch(`${url.replace(/\/$/, '')}/rest/v1/rpc/fn_lightning_ops_notice`, {
        method: 'POST',
        headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (res.ok) return res.json();
      if (attempt === 3) throw new Error(`fn_lightning_ops_notice: HTTP ${res.status} ${await res.text()}`);
    }
    return null;
  };
  for (const r of decision.raise) {
    const out = await notice({ p_kind: 'backup_certification', p_ref: r.sha, p_state: 'failed', p_detail: r.detail });
    console.log(`REFUSED ${r.sha}: ${r.detail} -> ${JSON.stringify(out)}`);
    console.log(`::error title=Backup certification refused ${r.sha.slice(0, 12)}::${r.detail}`);
  }
  for (const u of decision.unsettled) {
    console.log(`::notice title=Backup certification reached no verdict on ${u.sha.slice(0, 12)}::${u.detail}`);
  }
  if (decision.pass) {
    // Closing is housekeeping: a refusal must reach the alerts (above, loud),
    // a failed close is a warning and the next run tries again.
    try {
      const out = await notice({ p_kind: 'backup_certification', p_ref: decision.pass, p_state: 'passed', p_detail: null });
      console.log(`CERTIFIED ${decision.pass} -> ${JSON.stringify(out)}`);
    } catch (e) {
      console.log(`::warning title=Backup certification notice::could not close open refusals: ${e?.message || e}`);
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => {
    console.error(e?.message || e);
    process.exit(1);
  });
}

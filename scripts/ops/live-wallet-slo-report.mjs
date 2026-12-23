#!/usr/bin/env node
/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  LIVE WALLET CONNECTION & REALTIME RECOVERY SLO REPORTER
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Read-only operational verifier over `client_error_events` and
 * `client_realtime_revivals` (or offline fixture JSON via `--input <path>`).
 *
 * Measures per deployed `app_version` / `ca_sha` (or time window):
 *   1. False-positive Live Wallet critical error toast count (target: 0)
 *   2. Wallet channel join timeout / error count (`club-roster-wallet`,
 *      `member-record`, `global_db_sync`, `profile-account`)
 *   3. Post-wake socket revival rejoin success rate (`rejoined === true`)
 *   4. `p50` / `p95` revival `waited_ms` and `gap_ms`
 *
 * Exit codes under `--gate`:
 *   0 = PASS (all SLO thresholds satisfied)
 *   1 = FAIL (one or more SLO thresholds breached)
 *   2 = INCONCLUSIVE (below `--min-revivals` sample size when specified)
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const DEFAULT_WALLET_SLO_THRESHOLDS = Object.freeze({
  maxFalseLiveWalletToasts: 0,
  maxWalletChannelErrors: 10,
  minRevivalRejoinRate: 0.95,
  maxP95WaitedMs: 5_000,
  minRevivalsForGate: 0,
});

const WALLET_CHANNEL_PATTERN =
  /club-roster-wallet|member-record-wallet|member-record:|club-roster:|global_db_sync|profile-account:|Live Wallet Connection/i;
const FALSE_TOAST_PATTERN =
  /The Live Wallet Connection Could Not Be Established\.|The Live Member Connection Could Not Be Established\./i;

export function percentile(values, p) {
  const nums = values
    .filter((v) => typeof v === 'number' && Number.isFinite(v) && v >= 0)
    .slice()
    .sort((a, b) => a - b);
  if (nums.length === 0) return null;
  const rank = Math.min(nums.length - 1, Math.max(0, Math.ceil((p / 100) * nums.length) - 1));
  return nums[rank];
}

export function evaluateWalletSlo({
  errors = [],
  revivals = [],
  targetSha = null,
  thresholds = DEFAULT_WALLET_SLO_THRESHOLDS,
} = {}) {
  const cfg = { ...DEFAULT_WALLET_SLO_THRESHOLDS, ...thresholds };
  const matchesVersion = (row) => {
    if (!targetSha) return true;
    const ver = String(row?.app_version ?? row?.ca_sha ?? '').trim();
    if (!ver) return false;
    return ver === targetSha || ver.startsWith(targetSha) || targetSha.startsWith(ver);
  };

  const scopedErrors = errors.filter(matchesVersion);
  const scopedRevivals = revivals.filter(matchesVersion);

  let falseToastCount = 0;
  let walletChannelErrorCount = 0;
  for (const row of scopedErrors) {
    const text = `${row?.message ?? ''} ${row?.context ?? ''} ${JSON.stringify(row?.metadata ?? {})}`;
    if (FALSE_TOAST_PATTERN.test(text)) falseToastCount += 1;
    if (WALLET_CHANNEL_PATTERN.test(text)) walletChannelErrorCount += 1;
  }

  const totalRevivals = scopedRevivals.length;
  const rejoinedCount = scopedRevivals.filter((r) => r?.rejoined === true).length;
  const revivalRejoinRate = totalRevivals > 0 ? rejoinedCount / totalRevivals : null;
  const waitedValues = scopedRevivals
    .map((r) => (typeof r?.waited_ms === 'number' ? r.waited_ms : null))
    .filter((v) => v !== null);
  const gapValues = scopedRevivals
    .map((r) => (typeof r?.gap_ms === 'number' ? r.gap_ms : null))
    .filter((v) => v !== null);

  const p50WaitedMs = percentile(waitedValues, 50);
  const p95WaitedMs = percentile(waitedValues, 95);
  const p95GapMs = percentile(gapValues, 95);

  const findings = [];
  if (falseToastCount > cfg.maxFalseLiveWalletToasts) {
    findings.push(
      `false_live_wallet_toasts=${falseToastCount} exceeds max ${cfg.maxFalseLiveWalletToasts}`
    );
  }
  if (walletChannelErrorCount > cfg.maxWalletChannelErrors) {
    findings.push(
      `wallet_channel_errors=${walletChannelErrorCount} exceeds max ${cfg.maxWalletChannelErrors}`
    );
  }
  if (revivalRejoinRate !== null && revivalRejoinRate < cfg.minRevivalRejoinRate) {
    findings.push(
      `revival_rejoin_rate=${revivalRejoinRate.toFixed(4)} below min ${cfg.minRevivalRejoinRate}`
    );
  }
  if (p95WaitedMs !== null && p95WaitedMs > cfg.maxP95WaitedMs) {
    findings.push(`p95_waited_ms=${p95WaitedMs} exceeds max ${cfg.maxP95WaitedMs}`);
  }

  const inconclusive = cfg.minRevivalsForGate > 0 && totalRevivals < cfg.minRevivalsForGate;
  const verdict = findings.length > 0 ? 'FAIL' : inconclusive ? 'INCONCLUSIVE' : 'PASS';

  return {
    verdict,
    targetSha,
    metrics: {
      scopedErrorRows: scopedErrors.length,
      falseToastCount,
      walletChannelErrorCount,
      totalRevivals,
      rejoinedCount,
      revivalRejoinRate,
      p50WaitedMs,
      p95WaitedMs,
      p95GapMs,
    },
    thresholds: cfg,
    findings,
  };
}

function parseArgs(argv) {
  const opts = {
    input: null,
    sha: null,
    sinceHours: 24,
    minRevivals: 0,
    gate: false,
    json: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--input') opts.input = argv[++i] ?? null;
    else if (arg === '--sha') opts.sha = argv[++i] ?? null;
    else if (arg === '--since-hours') opts.sinceHours = Number(argv[++i] ?? '24') || 24;
    else if (arg === '--min-revivals') opts.minRevivals = Number(argv[++i] ?? '0') || 0;
    else if (arg === '--gate') opts.gate = true;
    else if (arg === '--json') opts.json = true;
  }
  return opts;
}

async function fetchFromSupabaseRest(sinceHours) {
  const url = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    throw new Error(
      'Read-only live query requires SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in environment (or pass --input <fixture.json>).'
    );
  }
  const sinceIso = new Date(Date.now() - sinceHours * 3_600_000).toISOString();
  const headers = {
    apikey: key,
    Authorization: `Bearer ${key}`,
    Accept: 'application/json',
  };
  const [errRes, revRes] = await Promise.all([
    fetch(
      `${url}/rest/v1/client_error_events?created_at=gte.${encodeURIComponent(sinceIso)}&select=message,context,metadata,app_version,created_at&limit=2000`,
      { headers }
    ),
    fetch(
      `${url}/rest/v1/client_realtime_revivals?created_at=gte.${encodeURIComponent(sinceIso)}&select=reason,rejoined,gap_ms,waited_ms,route,app_version,created_at&limit=2000`,
      { headers }
    ),
  ]);
  if (!errRes.ok) throw new Error(`client_error_events HTTP ${errRes.status}`);
  if (!revRes.ok) throw new Error(`client_realtime_revivals HTTP ${revRes.status}`);
  return {
    errors: await errRes.json(),
    revivals: await revRes.json(),
  };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const dataset = opts.input
    ? JSON.parse(readFileSync(resolve(process.cwd(), opts.input), 'utf8'))
    : await fetchFromSupabaseRest(opts.sinceHours);

  const report = evaluateWalletSlo({
    errors: Array.isArray(dataset.errors) ? dataset.errors : [],
    revivals: Array.isArray(dataset.revivals) ? dataset.revivals : [],
    targetSha: opts.sha,
    thresholds: {
      ...DEFAULT_WALLET_SLO_THRESHOLDS,
      minRevivalsForGate: opts.minRevivals,
    },
  });

  if (opts.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(
      `[live-wallet-slo] verdict=${report.verdict} sha=${report.targetSha ?? 'ALL'} ` +
        `falseToasts=${report.metrics.falseToastCount} walletErrors=${report.metrics.walletChannelErrorCount} ` +
        `revivals=${report.metrics.totalRevivals} rejoinRate=${report.metrics.revivalRejoinRate ?? 'n/a'} ` +
        `p95WaitedMs=${report.metrics.p95WaitedMs ?? 'n/a'}`
    );
    for (const finding of report.findings) {
      console.error(`  - ${finding}`);
    }
  }

  if (opts.gate) {
    if (report.verdict === 'FAIL') process.exitCode = 1;
    else if (report.verdict === 'INCONCLUSIVE') process.exitCode = 2;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((err) => {
    console.error('[live-wallet-slo]', err instanceof Error ? err.message : String(err));
    process.exitCode = 3;
  });
}

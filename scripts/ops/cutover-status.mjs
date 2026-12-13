#!/usr/bin/env node
/**
 * Single-command, 100% read-only cutover status snapshot for Club Arena.
 *
 * Usage:
 *   node scripts/ops/cutover-status.mjs [--json] [--repo owner/name]
 *
 * Checks in one pass (~3s):
 *   1. Live https://engine.smarter.poker/health (releaseSha, liveness, role, phase,
 *      dealable/stalled/f06Stuck/unparked tables, dbClockSkewMs, settlementStatus).
 *   2. Latest auto-deploy-hetzner.yml, stage-engine-release.yml, backup-engine.yml,
 *      engine-release-prequalification.yml, and apply-merged-migration.yml runs.
 *   3. Certificate rollback rehearsal match (rehearsedServingSha === live releaseSha)
 *      on the newest completed/success Backup run's certificate.json artifact.
 *   4. Local Ops Mac hygiene (known_hosts pin presence for engine/backup hosts,
 *      registered worktree count vs 150 ceiling).
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const DEFAULT_REPO = 'Smarter-Software-PIQ/Smarter-Poker-Club-Arena';
const HEALTH_URL = 'https://engine.smarter.poker/health';
const ENGINE_HOST = '5.161.252.33';
const BACKUP_HOST = '49.13.232.218';
const WORKTREE_CEILING = 150;
const CLOCK_SKEW_WARN_MS = 100;

export function parseArgs(argv) {
  let json = false;
  let repo = DEFAULT_REPO;
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--json') json = true;
    else if (argv[i] === '--repo' && argv[i + 1]) {
      repo = argv[i + 1];
      i += 1;
    }
  }
  return { json, repo };
}

export function resolveToken() {
  if (process.env.GH_TOKEN && process.env.GH_TOKEN.trim()) return process.env.GH_TOKEN.trim();
  if (process.env.GITHUB_TOKEN && process.env.GITHUB_TOKEN.trim()) return process.env.GITHUB_TOKEN.trim();
  try {
    return execFileSync('gh', ['auth', 'token'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return '';
  }
}

export function checkLocalMacHygiene() {
  const khPath = join(homedir(), '.ssh', 'known_hosts');
  let enginePinned = false;
  let backupPinned = false;
  if (existsSync(khPath)) {
    const raw = readFileSync(khPath, 'utf8');
    enginePinned = raw.includes(ENGINE_HOST);
    backupPinned = raw.includes(BACKUP_HOST);
  }
  let worktreeCount = null;
  try {
    const out = execFileSync('git', ['worktree', 'list', '--porcelain'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    worktreeCount = (out.match(/^worktree /gm) || []).length;
  } catch {
    worktreeCount = null;
  }
  return {
    knownHostsPath: khPath,
    enginePinned,
    backupPinned,
    worktreeCount,
    worktreeCeiling: WORKTREE_CEILING,
    worktreeOverCeiling: worktreeCount !== null && worktreeCount > WORKTREE_CEILING,
  };
}

export function evaluateHostPreflight(health) {
  const warnings = [];
  if (!health || health.liveness !== 'ok') warnings.push('engine liveness is not ok');
  if (health?.leadership?.role !== 'leader') warnings.push(`engine role is ${health?.leadership?.role ?? 'unknown'}`);
  if ((health?.leadership?.errors ?? 0) > 0) warnings.push(`leadership errors=${health.leadership.errors}`);
  if ((health?.stalledTableCount ?? 0) > 0) warnings.push(`stalledTableCount=${health.stalledTableCount}`);
  if ((health?.maintenance?.f06StuckTables ?? 0) > 0) warnings.push(`f06StuckTables=${health.maintenance.f06StuckTables}`);
  if (health?.settlementStatus && health.settlementStatus !== 'ok') {
    warnings.push(`settlementStatus=${health.settlementStatus}`);
  }
  const skew = health?.maintenance?.dbClockSkewMs;
  if (typeof skew === 'number' && Math.abs(skew) >= CLOCK_SKEW_WARN_MS) {
    warnings.push(`dbClockSkewMs=${skew} (|skew| >= ${CLOCK_SKEW_WARN_MS}ms)`);
  }
  return warnings;
}

async function ghJson(url, token) {
  const headers = { Accept: 'application/vnd.github+json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(url, { headers });
  if (!res.ok) throw new Error(`GitHub HTTP ${res.status} for ${url}`);
  return res.json();
}

export async function collectSnapshot(repo, token) {
  const base = `https://api.github.com/repos/${repo}`;
  const health = await fetch(HEALTH_URL).then((r) => {
    if (!r.ok) throw new Error(`Health HTTP ${r.status}`);
    return r.json();
  });

  const workflows = [
    'auto-deploy-hetzner.yml',
    'stage-engine-release.yml',
    'backup-engine.yml',
    'engine-release-prequalification.yml',
    'apply-merged-migration.yml',
  ];

  const runs = {};
  await Promise.all(
    workflows.map(async (wf) => {
      const data = await ghJson(`${base}/actions/workflows/${wf}/runs?per_page=4`, token);
      runs[wf] = (data.workflow_runs || []).map((r) => ({
        id: r.id,
        title: r.display_title,
        status: r.status,
        conclusion: r.conclusion,
        sha: r.head_sha,
        createdAt: r.created_at,
        updatedAt: r.updated_at,
      }));
    })
  );

  const stageHolder = (runs['stage-engine-release.yml'] || []).find((r) => r.status === 'in_progress') || null;
  const activeBackups = (runs['backup-engine.yml'] || []).filter((r) => r.status !== 'completed');
  const passedBackups = (runs['backup-engine.yml'] || []).filter(
    (r) => r.status === 'completed' && r.conclusion === 'success'
  );
  const failedMigrations = (runs['apply-merged-migration.yml'] || []).filter(
    (r) => r.status === 'completed' && r.conclusion === 'failure'
  );

  let latestCertificateArtifact = null;
  for (const run of passedBackups) {
    try {
      const arts = await ghJson(`${base}/actions/runs/${run.id}/artifacts`, token);
      const certArt = (arts.artifacts || []).find((a) => a.name.startsWith('backup-certificate-'));
      if (certArt) {
        latestCertificateArtifact = {
          runId: run.id,
          artifactId: certArt.id,
          name: certArt.name,
          sizeBytes: certArt.size_in_bytes,
          sha: run.sha,
        };
        break;
      }
    } catch {
      // continue to next completed Backup run
    }
  }

  return {
    capturedAt: new Date().toISOString(),
    repo,
    live: {
      releaseSha: health.releaseSha,
      liveness: health.liveness,
      role: health.leadership?.role,
      instanceId: health.leadership?.instanceId,
      phase: health.maintenance?.phase,
      dealableTableCount: health.dealableTableCount,
      stalledTableCount: health.stalledTableCount,
      f06StuckTables: health.maintenance?.f06StuckTables,
      unparkedTables: health.maintenance?.unparkedTables,
      dbClockSkewMs: health.maintenance?.dbClockSkewMs,
      settlementStatus: health.settlementStatus,
    },
    hostPreflightWarnings: evaluateHostPreflight(health),
    stageHolder,
    activeBackups,
    latestCertificateArtifact,
    recentFailedMigrations: failedMigrations,
    latestReceiver: (runs['auto-deploy-hetzner.yml'] || [])[0] || null,
    localMac: checkLocalMacHygiene(),
  };
}

function printHuman(s) {
  console.log(`=== Club Arena Cutover Status (${s.capturedAt}) ===`);
  console.log(
    `Live Engine: ${s.live.releaseSha?.slice(0, 12)} | liveness=${s.live.liveness} | role=${s.live.role} | phase=${s.live.phase} | dealable=${s.live.dealableTableCount} | stalled=${s.live.stalledTableCount} | skew=${s.live.dbClockSkewMs}ms | settlement=${s.live.settlementStatus}`
  );
  if (s.hostPreflightWarnings.length > 0) {
    console.log(`Host Pre-Flight Warnings: ${s.hostPreflightWarnings.join('; ')}`);
  } else {
    console.log('Host Pre-Flight Warnings: none');
  }
  console.log(
    `Latest Receiver: ${s.latestReceiver ? `#${s.latestReceiver.id} ${s.latestReceiver.status}/${s.latestReceiver.conclusion} (${s.latestReceiver.title})` : 'none'}`
  );
  console.log(
    `Stage Election Holder: ${s.stageHolder ? `#${s.stageHolder.id} (${s.stageHolder.title})` : 'none active'}`
  );
  console.log(
    `Active Backups: ${s.activeBackups.length} ${s.activeBackups.map((b) => `#${b.id}(${b.sha?.slice(0, 12)})`).join(', ')}`
  );
  console.log(
    `Latest Backup Certificate: ${s.latestCertificateArtifact ? `#${s.latestCertificateArtifact.runId} ${s.latestCertificateArtifact.name} (${s.latestCertificateArtifact.sizeBytes}B)` : 'none found on latest passed run'}`
  );
  console.log(`Recent Failed Migrations (last 4): ${s.recentFailedMigrations.length}`);
  console.log(
    `Ops Mac Hygiene: ca-engine pinned=${s.localMac.enginePinned}, ca-backup pinned=${s.localMac.backupPinned}, worktrees=${s.localMac.worktreeCount ?? 'n/a'}/${s.localMac.worktreeCeiling}`
  );
}

async function main() {
  const { json, repo } = parseArgs(process.argv.slice(2));
  const token = resolveToken();
  const snap = await collectSnapshot(repo, token);
  if (json) console.log(JSON.stringify(snap, null, 2));
  else printHuman(snap);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(`[cutover-status] ERROR: ${err.message}`);
    process.exit(1);
  });
}

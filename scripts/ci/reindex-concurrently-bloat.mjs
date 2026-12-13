#!/usr/bin/env node
// Owner-dispatched, zero-lock B-tree index bloat reclaim runner.
//
// Modes:
//   - measure-only (default): read-only report of index sizes, idx_scan,
//     free disk headroom, freeze/backup state, idle-in-transaction count,
//     and any invalid _ccnew/_ccold orphan indexes.
//   - cleanup-invalid-only: drops only invalid _ccnew/_ccold orphan indexes
//     on allowlisted tables using DROP INDEX CONCURRENTLY IF EXISTS.
//   - reindex-concurrently: rebuilds allowlisted B-tree indexes one at a time
//     using REINDEX INDEX CONCURRENTLY in an autocommit session (never wrapped
//     in a transaction block, never locking tables for a full rewrite).
//
// Exit codes:
//   0: completed (measure-only, cleanup completed, or time/window cap reached
//      after completing at least one rebuild).
//   1: refused before executing any index rebuild (bad config or safety gate).
//   3: runtime/database error during execution (attempts non-blocking cleanup
//      of any newly created invalid _ccnew/_ccold artifact before exiting).

import { appendFileSync, readFileSync } from 'node:fs';
import {
  ALLOWLISTED_TABLES,
  DROP_ORPHAN_BACKOFF_MS,
  DROP_ORPHAN_MAX_ATTEMPTS,
  INVALID_ORPHAN_SUFFIX_RE,
  buildDropInvalidOrphanSql,
  buildReindexConcurrentlySql,
  evaluateDiskHeadroom,
  evaluateTimeWindow,
  formatBytesGiB,
  isRecoverableReindexError,
  parseConfig,
  retryOnLockTimeout,
  sanitizeDatabaseUrl,
} from './reindex-concurrently-bloat-lib.mjs';

const SSL_ROOT = process.env.PGSSLROOTCERT || 'scripts/ci/certificates/supabase-prod-ca-2021.crt';

function writeSummary(markdown) {
  if (!process.env.GITHUB_STEP_SUMMARY) return;
  try {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${markdown}\n`);
  } catch (err) {
    console.warn(`[reindex] WARN: could not append GITHUB_STEP_SUMMARY (${err.message})`);
  }
}

function finish(code, line, summaryExtra = '') {
  console.log(line);
  writeSummary(summaryExtra ? `${line}\n\n${summaryExtra}` : line);
  process.exit(code);
}

const parsedConfig = parseConfig(process.env);
if (!parsedConfig.ok) {
  finish(1, `[reindex] REFUSED: ${parsedConfig.error}`);
}
const config = parsedConfig.config;

const sanitized = sanitizeDatabaseUrl(process.env.DATABASE_URL);
if (!sanitized.ok) {
  finish(1, `[reindex] REFUSED: ${sanitized.error}`);
}

let ca;
try {
  ca = readFileSync(SSL_ROOT, 'utf8');
} catch {
  finish(1, '[reindex] REFUSED: provider CA certificate is unavailable');
}

const { default: pg } = await import('pg');
const client = new pg.Client({
  connectionString: sanitized.connectionString,
  ssl: { rejectUnauthorized: true, ca },
  application_name: 'reindex-concurrently-bloat',
});
client.on('error', (err) => {
  finish(3, `[reindex] UNKNOWN: database transport disconnected (${err.code || err.message})`);
});

async function queryPlatformGates() {
  const { rows } = await client.query(
    'SELECT coalesce(public.fn_platform_frozen(), false) AS frozen, coalesce(smarter_private.fn_ca_backup_export_in_progress(), false) AS backup_busy'
  );
  return {
    frozen: Boolean(rows[0]?.frozen),
    backupBusy: Boolean(rows[0]?.backup_busy),
  };
}

async function queryIdleInTransaction() {
  const { rows } = await client.query(
    `SELECT
       count(*)::int AS idle_in_txn_count,
       coalesce(max(extract(epoch FROM (now() - coalesce(xact_start, state_change))))::int, 0) AS oldest_sec
     FROM pg_stat_activity
     WHERE state = 'idle in transaction'
       AND pid <> pg_backend_pid()
       AND coalesce(xact_start, state_change) < now() - interval '30 seconds'`
  );
  return {
    count: Number(rows[0]?.idle_in_txn_count ?? 0),
    oldestSec: Number(rows[0]?.oldest_sec ?? 0),
  };
}

async function queryFreeDiskHeadroomMetric() {
  const primary = await client.query(
    `SELECT
       sampled_at,
       trunc((sample ->> 'fs_data_avail_b')::numeric)::bigint AS fs_avail_bytes
     FROM smarter_private.infra_metric_samples
     WHERE sample ? 'fs_data_avail_b'
       AND pg_catalog.pg_input_is_valid(sample ->> 'fs_data_avail_b', 'numeric')
     ORDER BY sampled_at DESC
     LIMIT 1`
  );
  if (primary.rows.length > 0) {
    const row = primary.rows[0];
    const primaryCheck = evaluateDiskHeadroom({
      fsAvailBytes: row.fs_avail_bytes,
      sampledAt: row.sampled_at,
      indexBytes: 0,
      minFreeDiskFactor: config.minFreeDiskFactor,
      source: 'smarter_private.infra_metric_samples',
    });
    if (primaryCheck.ok) {
      return {
        sampledAt: row.sampled_at,
        fsAvailBytes: Number(row.fs_avail_bytes),
        source: 'smarter_private.infra_metric_samples',
      };
    }
  }

  const fallback = await client.query(
    `SELECT
       computed_at AS sampled_at,
       round((metrics ->> 'fs_avail_gb_min')::numeric * 1073741824.0)::bigint AS fs_avail_bytes
     FROM smarter_private.infra_metric_days
     WHERE metrics ? 'fs_avail_gb_min'
       AND pg_catalog.pg_input_is_valid(metrics ->> 'fs_avail_gb_min', 'numeric')
     ORDER BY day DESC
     LIMIT 1`
  );
  if (fallback.rows.length > 0) {
    const row = fallback.rows[0];
    return {
      sampledAt: row.sampled_at,
      fsAvailBytes: Number(row.fs_avail_bytes),
      source: 'smarter_private.infra_metric_days',
    };
  }

  if (primary.rows.length > 0) {
    return {
      sampledAt: primary.rows[0].sampled_at,
      fsAvailBytes: Number(primary.rows[0].fs_avail_bytes),
      source: 'smarter_private.infra_metric_samples',
    };
  }
  return {
    sampledAt: null,
    fsAvailBytes: null,
    source: 'smarter_private.infra_metric_samples',
  };
}

async function queryIndexStats(fqIndexList) {
  const { rows } = await client.query(
    `SELECT
       n.nspname AS schema_name,
       t.relname AS table_name,
       c.relname AS index_name,
       pg_relation_size(c.oid)::bigint AS index_bytes,
       coalesce(s.idx_scan, 0)::bigint AS idx_scan,
       i.indisvalid,
       i.indisready
     FROM pg_index i
     JOIN pg_class c ON c.oid = i.indexrelid
     JOIN pg_class t ON t.oid = i.indrelid
     JOIN pg_namespace n ON n.oid = c.relnamespace
     LEFT JOIN pg_stat_user_indexes s ON s.indexrelid = c.oid
     WHERE (n.nspname || '.' || c.relname) = ANY($1::text[])
     ORDER BY pg_relation_size(c.oid) DESC`,
    [fqIndexList]
  );
  return rows.map((r) => ({
    schema: r.schema_name,
    table: r.table_name,
    index: r.index_name,
    fqTable: `${r.schema_name}.${r.table_name}`,
    fqIndex: `${r.schema_name}.${r.index_name}`,
    indexBytes: Number(r.index_bytes),
    idxScan: Number(r.idx_scan),
    indisvalid: Boolean(r.indisvalid),
    indisready: Boolean(r.indisready),
  }));
}

async function queryInvalidOrphans(fqTableList) {
  const { rows } = await client.query(
    `SELECT
       n.nspname AS schema_name,
       t.relname AS table_name,
       c.relname AS index_name,
       pg_relation_size(c.oid)::bigint AS index_bytes,
       i.indisvalid,
       i.indisready
     FROM pg_index i
     JOIN pg_class c ON c.oid = i.indexrelid
     JOIN pg_class t ON t.oid = i.indrelid
     JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE NOT i.indisvalid
       AND (n.nspname || '.' || t.relname) = ANY($1::text[])
       AND c.relname ~ '_cc(new|old)[0-9]*$'
     ORDER BY n.nspname, t.relname, c.relname`,
    [fqTableList]
  );
  return rows.map((r) => ({
    schema: r.schema_name,
    table: r.table_name,
    indexName: r.index_name,
    fqTable: `${r.schema_name}.${r.table_name}`,
    fqIndex: `${r.schema_name}.${r.index_name}`,
    indexBytes: Number(r.index_bytes),
  }));
}

async function queryRelationSizeBytes(fqIndex) {
  const { rows } = await client.query(
    'SELECT pg_relation_size(to_regclass($1))::bigint AS index_bytes',
    [fqIndex]
  );
  const raw = rows[0]?.index_bytes;
  return raw === null || raw === undefined ? null : Number(raw);
}

async function queryTargetIndexState(fqIndex) {
  const { rows } = await client.query(
    `SELECT
       pg_relation_size(c.oid)::bigint AS index_bytes,
       i.indisvalid,
       i.indisready
     FROM pg_index i
     JOIN pg_class c ON c.oid = i.indexrelid
     JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE (n.nspname || '.' || c.relname) = $1
     LIMIT 1`,
    [fqIndex]
  );
  if (rows.length === 0) return null;
  return {
    indexBytes: Number(rows[0].index_bytes),
    indisvalid: Boolean(rows[0].indisvalid),
    indisready: Boolean(rows[0].indisready),
  };
}

async function dropInvalidOrphan(orphan) {
  const sql = buildDropInvalidOrphanSql({
    schema: orphan.schema,
    table: orphan.table,
    indexName: orphan.indexName,
  });
  await client.query('SET statement_timeout = 0');
  await client.query("SET lock_timeout = '5s'");
  try {
    await retryOnLockTimeout(() => client.query(sql), {
      maxAttempts: DROP_ORPHAN_MAX_ATTEMPTS,
      backoffMs: DROP_ORPHAN_BACKOFF_MS,
      onRetry: (attempt, delayMs, err) => {
        console.warn(
          `[reindex] RETRY dropInvalidOrphan ${orphan.fqIndex} (attempt ${attempt}/${DROP_ORPHAN_MAX_ATTEMPTS} hit ${err.code}, waiting ${delayMs}ms)`
        );
      },
    });
  } finally {
    await client.query("SET statement_timeout = '30s'").catch(() => {});
  }
}

await client.connect();
await client.query("SET statement_timeout = '30s'");
await client.query("SET lock_timeout = '5s'");

const startedMs = Date.now();
const deadlineMs = startedMs + config.maxMinutes * 60_000;

try {
  const timeGate = evaluateTimeWindow(new Date());
  const gates = await queryPlatformGates();
  const idleTxn = await queryIdleInTransaction();
  const diskMetric = await queryFreeDiskHeadroomMetric();
  const orphans = await queryInvalidOrphans(ALLOWLISTED_TABLES);

  if (config.mode === 'measure-only') {
    const stats = await queryIndexStats(config.targets.map((t) => t.fqIndex));
    const totalBytes = stats.reduce((acc, s) => acc + s.indexBytes, 0);
    const lines = [
      '### Reindex Concurrently Bloat Report (measure-only)',
      '',
      `- Free disk: \`${formatBytesGiB(diskMetric.fsAvailBytes)}\` (source: \`${diskMetric.source}\`, sampled_at: \`${diskMetric.sampledAt ?? 'missing'}\`)`,
      `- Platform frozen: \`${gates.frozen}\`, backup export in progress: \`${gates.backupBusy}\``,
      `- Idle-in-transaction (>30s): \`${idleTxn.count}\` (oldest: \`${idleTxn.oldestSec}s\`)`,
      `- Time window check: \`${timeGate.forbidden ? `FORBIDDEN (${timeGate.reasons.join('; ')})` : `SAFE (UTC :${String(timeGate.utcMinute).padStart(2, '0')}, Chicago ${timeGate.chicagoTime})`}\``,
      `- Invalid _ccnew/_ccold orphans on allowlisted tables: \`${orphans.length}\``,
      `- Measured allowlisted indexes: \`${stats.length}\` of \`${config.targets.length}\` requested, total \`${formatBytesGiB(totalBytes)}\``,
      '',
      '| Index | Table | Size | idx_scan | Valid | Headroom OK |',
      '| --- | --- | ---: | ---: | --- | --- |',
    ];
    for (const s of stats) {
      const hr = evaluateDiskHeadroom({
        fsAvailBytes: diskMetric.fsAvailBytes,
        sampledAt: diskMetric.sampledAt,
        indexBytes: s.indexBytes,
        minFreeDiskFactor: config.minFreeDiskFactor,
        source: diskMetric.source,
      });
      lines.push(
        `| \`${s.fqIndex}\` | \`${s.fqTable}\` | ${formatBytesGiB(s.indexBytes)} | ${s.idxScan} | ${s.indisvalid} | ${hr.ok ? 'yes' : 'no'} |`
      );
    }
    if (orphans.length > 0) {
      lines.push('', '#### Invalid Orphan Indexes');
      for (const o of orphans) {
        lines.push(`- \`${o.fqIndex}\` on \`${o.fqTable}\` (${formatBytesGiB(o.indexBytes)})`);
      }
    }
    const md = lines.join('\n');
    console.log(md);
    await client.end().catch(() => {});
    finish(
      0,
      `[reindex] MEASURE-ONLY DONE: ${stats.length} index(es), total ${formatBytesGiB(totalBytes)}, free ${formatBytesGiB(diskMetric.fsAvailBytes)}, orphans ${orphans.length}`,
      md
    );
  }

  if (config.mode === 'cleanup-invalid-only') {
    if (gates.frozen || gates.backupBusy) {
      await client.end().catch(() => {});
      finish(
        1,
        `[reindex] REFUSED (cleanup-invalid-only): frozen=${gates.frozen}, backup_busy=${gates.backupBusy}`
      );
    }
    if (timeGate.inChicagoMaintenanceWindow) {
      await client.end().catch(() => {});
      finish(
        1,
        `[reindex] REFUSED (cleanup-invalid-only): America/Chicago ${timeGate.chicagoTime} is inside 03:30-04:15 maintenance window`
      );
    }
    if (idleTxn.count > 0) {
      await client.end().catch(() => {});
      finish(
        1,
        `[reindex] REFUSED (cleanup-invalid-only): ${idleTxn.count} idle-in-transaction session(s) older than 30s (oldest ${idleTxn.oldestSec}s)`
      );
    }
    const scopedOrphans = orphans.filter((o) => config.targetTables.includes(o.fqTable));
    if (scopedOrphans.length === 0) {
      await client.end().catch(() => {});
      finish(0, '[reindex] CLEANUP-INVALID-ONLY DONE: 0 invalid _ccnew/_ccold orphan indexes found');
    }
    const dropped = [];
    for (const orphan of scopedOrphans) {
      console.log(
        `[reindex] Dropping invalid orphan ${orphan.fqIndex} on ${orphan.fqTable} (${formatBytesGiB(orphan.indexBytes)})...`
      );
      await dropInvalidOrphan(orphan);
      dropped.push(orphan);
    }
    const summaryLines = [
      '### Invalid Orphan Index Cleanup',
      '',
      ...dropped.map(
        (o) => `- Dropped \`${o.fqIndex}\` on \`${o.fqTable}\` (${formatBytesGiB(o.indexBytes)})`
      ),
    ];
    await client.end().catch(() => {});
    finish(
      0,
      `[reindex] CLEANUP-INVALID-ONLY DONE: dropped ${dropped.length} invalid orphan index(es)`,
      summaryLines.join('\n')
    );
  }

  // mode === 'reindex-concurrently'
  const measured = await queryIndexStats(config.targets.map((t) => t.fqIndex));
  const statsByFq = new Map(measured.map((row) => [row.fqIndex, row]));

  let orderedTargets = [...config.targets];
  if (config.batchSafe) {
    orderedTargets.sort((a, b) => {
      const sa = statsByFq.get(a.fqIndex)?.indexBytes ?? Number.MAX_SAFE_INTEGER;
      const sb = statsByFq.get(b.fqIndex)?.indexBytes ?? Number.MAX_SAFE_INTEGER;
      return sa - sb;
    });
  }

  const completed = [];
  const skipped = [];
  let stopReason = 'all requested indexes processed';
  let refusedBeforeAnyWork = null;

  const deferRemaining = (startIndex, reason) => {
    for (let j = startIndex; j < orderedTargets.length; j++) {
      skipped.push({ fqIndex: orderedTargets[j].fqIndex, reason });
    }
  };

  for (let i = 0; i < orderedTargets.length; i++) {
    const target = orderedTargets[i];
    if (Date.now() >= deadlineMs) {
      stopReason = `max_minutes (${config.maxMinutes}) reached`;
      deferRemaining(i, stopReason);
      break;
    }

    // Gate 1: Forbidden UTC break (:48..:04) or Chicago maintenance (03:30-04:15) window
    const tw = evaluateTimeWindow(new Date());
    if (tw.forbidden) {
      const reason = `forbidden window (${tw.reasons.join('; ')})`;
      if (completed.length === 0) {
        refusedBeforeAnyWork = reason;
      } else {
        stopReason = reason;
      }
      deferRemaining(i, reason);
      break;
    }

    // Gate 2: Platform freeze and Backup export in progress
    const liveGates = await queryPlatformGates();
    if (liveGates.frozen || liveGates.backupBusy) {
      const reason = `platform gate active (frozen=${liveGates.frozen}, backup_busy=${liveGates.backupBusy})`;
      if (completed.length === 0) {
        refusedBeforeAnyWork = reason;
      } else {
        stopReason = reason;
      }
      deferRemaining(i, reason);
      break;
    }

    // Gate 3: Idle-in-transaction > 30s check
    const liveIdle = await queryIdleInTransaction();
    if (liveIdle.count > 0) {
      const reason = `${liveIdle.count} idle-in-transaction session(s) older than 30s (oldest ${liveIdle.oldestSec}s)`;
      if (completed.length === 0) {
        refusedBeforeAnyWork = reason;
      } else {
        stopReason = reason;
      }
      deferRemaining(i, reason);
      break;
    }

    // Gate 4: Existing invalid _ccnew/_ccold orphan check
    const liveOrphans = await queryInvalidOrphans(ALLOWLISTED_TABLES);
    if (liveOrphans.length > 0) {
      const names = liveOrphans.map((o) => o.fqIndex).join(', ');
      const reason = `existing invalid orphan index(es) present (${names}); run cleanup-invalid-only first`;
      if (completed.length === 0) {
        refusedBeforeAnyWork = reason;
      } else {
        stopReason = reason;
      }
      deferRemaining(i, reason);
      break;
    }

    // Gate 5: Target existence, validity (indisvalid = true), and live size
    const targetState = await queryTargetIndexState(target.fqIndex);
    if (targetState === null) {
      skipped.push({ fqIndex: target.fqIndex, reason: 'index does not exist in catalog' });
      continue;
    }
    if (!targetState.indisvalid) {
      const reason =
        'target index is already invalid (indisvalid = false); inspect or clean up before reindexing';
      console.warn(`[reindex] SKIP ${target.fqIndex}: ${reason}`);
      skipped.push({ fqIndex: target.fqIndex, reason });
      continue;
    }
    const beforeBytes = targetState.indexBytes;

    // Gate 6: Free disk headroom check
    const liveDisk = await queryFreeDiskHeadroomMetric();
    const headroom = evaluateDiskHeadroom({
      fsAvailBytes: liveDisk.fsAvailBytes,
      sampledAt: liveDisk.sampledAt,
      indexBytes: beforeBytes,
      minFreeDiskFactor: config.minFreeDiskFactor,
      source: liveDisk.source,
    });
    if (!headroom.ok) {
      console.log(`[reindex] SKIP ${target.fqIndex}: ${headroom.reason}`);
      skipped.push({ fqIndex: target.fqIndex, reason: headroom.reason });
      continue;
    }

    const sql = buildReindexConcurrentlySql(target);
    const preTableOrphans = new Set(
      (await queryInvalidOrphans([target.fqTable])).map((o) => o.fqIndex)
    );

    console.log(
      `[reindex] START ${target.fqIndex} (before=${formatBytesGiB(beforeBytes)}, free=${formatBytesGiB(headroom.fsAvailBytes)}, required=${formatBytesGiB(headroom.requiredBytes)})`
    );
    const idxStart = Date.now();
    try {
      await client.query('SET statement_timeout = 0');
      await client.query("SET lock_timeout = '5s'");
      await client.query("SET maintenance_work_mem = '512MB'");
      await client.query(sql);
    } catch (err) {
      await client.query("SET statement_timeout = '30s'").catch(() => {});
      console.error(
        `[reindex] ERROR rebuilding ${target.fqIndex}: ${err.code || 'NO_CODE'} ${err.message}`
      );
      let cleanupNote = 'no new invalid _ccnew/_ccold orphan detected';
      let cleanupSucceeded = false;
      let remainingOrphansCount = null;
      try {
        const postTableOrphans = await queryInvalidOrphans([target.fqTable]);
        const newlyCreated = postTableOrphans.filter(
          (o) => !preTableOrphans.has(o.fqIndex) && INVALID_ORPHAN_SUFFIX_RE.test(o.indexName)
        );
        if (newlyCreated.length > 0) {
          const cleaned = [];
          for (const orphan of newlyCreated) {
            await dropInvalidOrphan(orphan);
            cleaned.push(orphan.fqIndex);
          }
          cleanupNote = `cleaned up newly created invalid orphan(s): ${cleaned.join(', ')}`;
          const afterCleanupOrphans = await queryInvalidOrphans([target.fqTable]);
          remainingOrphansCount = afterCleanupOrphans.length;
        } else {
          remainingOrphansCount = postTableOrphans.length;
        }
        if (remainingOrphansCount === 0) {
          cleanupSucceeded = true;
        } else {
          cleanupNote = `${cleanupNote}; ${remainingOrphansCount} invalid orphan(s) still remain on ${target.fqTable}`;
        }
      } catch (cleanupErr) {
        cleanupSucceeded = false;
        cleanupNote = `orphan cleanup FAILED (${cleanupErr.code || 'NO_CODE'}: ${cleanupErr.message}); dispatch cleanup-invalid-only`;
      }
      if (
        cleanupSucceeded &&
        remainingOrphansCount === 0 &&
        orderedTargets.length > 1 &&
        isRecoverableReindexError(err)
      ) {
        const skipReason = `${err.code}: ${err.message} (${cleanupNote})`;
        console.warn(`[reindex] SKIP_AFTER_CLEANUP ${target.fqIndex}: ${skipReason}`);
        skipped.push({ fqIndex: target.fqIndex, reason: skipReason });
        continue;
      }
      await client.end().catch(() => {});
      finish(
        3,
        `[reindex] FAILED on ${target.fqIndex} (${err.code || 'NO_CODE'}: ${err.message}); ${cleanupNote}`
      );
    } finally {
      await client.query("SET statement_timeout = '30s'").catch(() => {});
    }

    const elapsedSec = Math.round(((Date.now() - idxStart) / 1000) * 10) / 10;
    const afterBytes = await queryRelationSizeBytes(target.fqIndex);
    const reclaimedBytes = afterBytes === null ? 0 : beforeBytes - afterBytes;
    completed.push({
      fqIndex: target.fqIndex,
      beforeBytes,
      afterBytes,
      reclaimedBytes,
      elapsedSec,
    });
    console.log(
      `[reindex] DONE ${target.fqIndex} in ${elapsedSec}s: ${formatBytesGiB(beforeBytes)} -> ${formatBytesGiB(afterBytes)} (reclaimed ${formatBytesGiB(reclaimedBytes)})`
    );
  }

  const totalReclaimedBytes = completed.reduce((acc, r) => acc + r.reclaimedBytes, 0);
  const summaryLines = [
    '### Reindex Concurrently Bloat Reclaim Summary',
    '',
    `- Completed: \`${completed.length}\`, Skipped: \`${skipped.length}\`, Total Reclaimed: \`${formatBytesGiB(totalReclaimedBytes)}\` (\`${totalReclaimedBytes}\` bytes)`,
  ];
  if (completed.length > 0) {
    summaryLines.push(
      '',
      '| Index | Before | After | Reclaimed | Duration |',
      '| --- | ---: | ---: | ---: | ---: |',
      ...completed.map(
        (r) =>
          `| \`${r.fqIndex}\` | ${formatBytesGiB(r.beforeBytes)} | ${formatBytesGiB(r.afterBytes)} | ${formatBytesGiB(r.reclaimedBytes)} | ${r.elapsedSec}s |`
      )
    );
  }
  if (skipped.length > 0) {
    summaryLines.push(
      '',
      '#### Skipped / Deferred',
      ...skipped.map((s) => `- \`${s.fqIndex}\`: ${s.reason}`)
    );
  }
  const md = summaryLines.join('\n');

  await client.end().catch(() => {});
  if (refusedBeforeAnyWork) {
    finish(1, `[reindex] REFUSED: ${refusedBeforeAnyWork}`, md);
  }
  if (completed.length === 0 && skipped.length > 0) {
    finish(1, `[reindex] REFUSED: 0 indexes rebuilt (${skipped.length} skipped)`, md);
  }
  finish(
    0,
    `[reindex] DONE (${stopReason}): rebuilt ${completed.length}, skipped ${skipped.length}, reclaimed ${formatBytesGiB(totalReclaimedBytes)} in ${((Date.now() - startedMs) / 60_000).toFixed(1)} min`,
    md
  );
} catch (err) {
  await client.end().catch(() => {});
  finish(3, `[reindex] UNKNOWN: unexpected failure (${err.code || 'NO_CODE'}: ${err.message})`);
}

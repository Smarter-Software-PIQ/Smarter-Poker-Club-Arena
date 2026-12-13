#!/usr/bin/env node
/**
 * Read-only CLI for comparing 7-day before/after database headroom metrics from
 * smarter_private.infra_metric_days and evaluating Supabase 2XL compute
 * readiness (pre-cutover on 4XL) and live 2XL health / XL step-down readiness.
 *
 * Security / safety guarantees:
 * - Strictly read-only: never executes DDL/DML and never embeds or reads credentials.
 * - assertReadOnlySql() enforces SELECT/WITH only, rejects semicolons, and rejects
 *   all mutating SQL keywords.
 * - Offline analysis via --from-json <path> works without any database connection.
 */

import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const METRIC_KEYS = Object.freeze([
  'mem_used_peak_pct',
  'read_iops_peak',
  'connections_peak',
  'swap_used_peak_mb',
  'fs_avail_gb_min',
  'cpu_busy_peak_pct',
]);

export const HEADROOM_2XL_THRESHOLDS = Object.freeze({
  mem_used_peak_pct: 45,
  read_iops_peak: 4800,
  connections_peak: 90,
});

export const HEADROOM_2XL_LIVE_THRESHOLDS = Object.freeze({
  mem_used_peak_pct: 85,
  swap_used_peak_mb: 1024,
  read_iops_peak_default: 4800,
  read_iops_provisioned_ratio: 0.8,
  connections_peak_max: 190,
  connections_max_ratio: 0.5,
});

export const HEADROOM_XL_THRESHOLDS = Object.freeze({
  mem_used_peak_pct: 45,
  swap_used_peak_mb: 256,
  read_iops_peak: 2400,
  connections_peak: 90,
});

export const SMALLER_OR_2XL_COMPUTE_IDS = Object.freeze([
  'ci_2xlarge',
  'ci_xlarge',
  'ci_large',
  'ci_medium',
  'ci_small',
  'ci_micro',
  'ci_nano',
]);

const SMALLER_THAN_2XL_COMPUTE_IDS = new Set([
  'ci_xlarge',
  'ci_large',
  'ci_medium',
  'ci_small',
  'ci_micro',
  'ci_nano',
]);

const MUTATING_SQL_PATTERN = /\b(INSERT|UPDATE|DELETE|DROP|ALTER|TRUNCATE|CREATE|GRANT|REVOKE)\b/i;

const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const STRICT_INT_PATTERN = /^\d+$/;

export function isValidCalendarIsoDate(value) {
  if (typeof value !== 'string' || !ISO_DATE_PATTERN.test(value)) return false;
  const [y, m, d] = value.split('-').map((n) => Number.parseInt(n, 10));
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

/**
 * Enforce that a SQL string is a single read-only SELECT or WITH statement.
 */
export function assertReadOnlySql(sql) {
  if (typeof sql !== 'string') {
    throw new Error('SQL must be a string');
  }
  const trimmed = sql.trim();
  if (!trimmed) {
    throw new Error('SQL must not be empty');
  }
  if (trimmed.includes(';')) {
    throw new Error('Read-only SQL must not contain semicolons');
  }
  const withoutComments = trimmed
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/--[^\n]*/g, ' ')
    .trim();
  if (!/^(SELECT|WITH)\b/i.test(withoutComments)) {
    throw new Error('Read-only SQL must start with SELECT or WITH');
  }
  if (MUTATING_SQL_PATTERN.test(withoutComments)) {
    throw new Error('Read-only SQL must not contain mutating keywords');
  }
  return trimmed;
}

/**
 * Build a strictly read-only SQL query against smarter_private.infra_metric_days.
 */
export function buildInfraMetricDaysQuery(options = {}) {
  const days = options.days ?? 14;
  const splitDate = options.splitDate ?? null;

  if (!Number.isInteger(days) || days < 1 || days > 90) {
    throw new Error(`days must be an integer between 1 and 90 (received ${String(days)})`);
  }
  if (splitDate !== null && !isValidCalendarIsoDate(splitDate)) {
    throw new Error(
      `splitDate must be a valid calendar YYYY-MM-DD (received ${String(splitDate)})`
    );
  }

  const whereClause = splitDate
    ? `WHERE d.day >= DATE '${splitDate}' - INTERVAL '${days} days'\n  AND d.day <= DATE '${splitDate}' + INTERVAL '${days} days'`
    : `WHERE d.day >= (CURRENT_DATE - INTERVAL '${days} days')`;

  const sql = [
    'SELECT',
    '  d.day::text AS day,',
    "  d.metrics ->> 'compute_id' AS compute_id,",
    "  d.metrics ->> 'compute_name' AS compute_name,",
    "  CASE WHEN pg_catalog.pg_input_is_valid(d.metrics ->> 'compute_memory_gb', 'numeric')",
    "       THEN (d.metrics ->> 'compute_memory_gb')::numeric END AS compute_memory_gb,",
    "  CASE WHEN pg_catalog.pg_input_is_valid(d.metrics ->> 'mem_total_gb', 'numeric')",
    "       THEN (d.metrics ->> 'mem_total_gb')::numeric END AS mem_total_gb,",
    "  CASE WHEN pg_catalog.pg_input_is_valid(d.metrics ->> 'iops_provisioned', 'numeric')",
    "       THEN (d.metrics ->> 'iops_provisioned')::numeric END AS iops_provisioned,",
    "  CASE WHEN pg_catalog.pg_input_is_valid(d.metrics ->> 'rw_iops_peak', 'numeric')",
    "       THEN (d.metrics ->> 'rw_iops_peak')::numeric END AS rw_iops_peak,",
    "  CASE WHEN pg_catalog.pg_input_is_valid(d.metrics ->> 'max_connections', 'numeric')",
    "       THEN (d.metrics ->> 'max_connections')::numeric END AS max_connections,",
    "  CASE WHEN pg_catalog.pg_input_is_valid(d.metrics ->> 'mem_used_peak_pct', 'numeric')",
    "       THEN (d.metrics ->> 'mem_used_peak_pct')::numeric END AS mem_used_peak_pct,",
    "  CASE WHEN pg_catalog.pg_input_is_valid(d.metrics ->> 'read_iops_peak', 'numeric')",
    "       THEN (d.metrics ->> 'read_iops_peak')::numeric END AS read_iops_peak,",
    "  CASE WHEN pg_catalog.pg_input_is_valid(d.metrics ->> 'connections_peak', 'numeric')",
    "       THEN (d.metrics ->> 'connections_peak')::numeric END AS connections_peak,",
    "  CASE WHEN pg_catalog.pg_input_is_valid(d.metrics ->> 'swap_used_peak_mb', 'numeric')",
    "       THEN (d.metrics ->> 'swap_used_peak_mb')::numeric END AS swap_used_peak_mb,",
    "  CASE WHEN pg_catalog.pg_input_is_valid(d.metrics ->> 'fs_avail_gb_min', 'numeric')",
    "       THEN (d.metrics ->> 'fs_avail_gb_min')::numeric END AS fs_avail_gb_min,",
    "  CASE WHEN pg_catalog.pg_input_is_valid(d.metrics ->> 'cpu_busy_peak_pct', 'numeric')",
    "       THEN (d.metrics ->> 'cpu_busy_peak_pct')::numeric END AS cpu_busy_peak_pct",
    'FROM smarter_private.infra_metric_days d',
    whereClause,
    'ORDER BY d.day ASC',
  ].join('\n');

  return assertReadOnlySql(sql);
}

function toFiniteNumber(value) {
  if (value === null || value === undefined || value === '') return null;
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}

function toCleanString(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function round2(value) {
  if (value === null || !Number.isFinite(value)) return null;
  return Math.round(value * 100) / 100;
}

function normalizeRow(row) {
  if (!row || typeof row !== 'object') return null;
  const source = row.metrics && typeof row.metrics === 'object' ? { ...row.metrics, ...row } : row;
  const day = typeof source.day === 'string' ? source.day.slice(0, 10) : null;
  if (!day || !ISO_DATE_PATTERN.test(day)) return null;

  const normalized = {
    day,
    compute_id: toCleanString(source.compute_id),
    compute_name: toCleanString(source.compute_name),
    compute_memory_gb: toFiniteNumber(source.compute_memory_gb),
    mem_total_gb: toFiniteNumber(source.mem_total_gb),
    iops_provisioned: toFiniteNumber(source.iops_provisioned),
    rw_iops_peak: toFiniteNumber(source.rw_iops_peak),
    max_connections: toFiniteNumber(source.max_connections),
  };
  for (const key of METRIC_KEYS) {
    normalized[key] = toFiniteNumber(source[key]);
  }
  const effectiveMemGb = normalized.compute_memory_gb ?? normalized.mem_total_gb;
  normalized.mem_used_peak_gb =
    normalized.mem_used_peak_pct !== null && effectiveMemGb !== null
      ? round2((normalized.mem_used_peak_pct / 100) * effectiveMemGb)
      : null;
  return normalized;
}

function summarizeMetric(rows, key) {
  const values = rows.map((row) => row[key]).filter((v) => v !== null && Number.isFinite(v));
  if (values.length === 0) {
    return { count: 0, avg: null, peak: null, min: null };
  }
  const sum = values.reduce((acc, v) => acc + v, 0);
  const peak = Math.max(...values);
  const min = Math.min(...values);
  return {
    count: values.length,
    avg: round2(sum / values.length),
    peak: round2(peak),
    min: round2(min),
  };
}

/**
 * Determine whether a compute tier snapshot represents 2XL (32 GB / 380 conns) or smaller.
 */
export function isTier2xlOrSmaller(tier = {}) {
  if (tier?.on_2xl_or_smaller === true) return true;
  if (tier?.on_2xl_or_smaller === false) return false;
  const computeId = toCleanString(tier?.compute_id);
  if (computeId !== null) {
    return SMALLER_OR_2XL_COMPUTE_IDS.includes(computeId);
  }
  const effectiveMemGb =
    toFiniteNumber(tier?.compute_memory_gb) ?? toFiniteNumber(tier?.mem_total_gb);
  if (effectiveMemGb !== null) {
    return effectiveMemGb <= 36;
  }
  const maxConns = toFiniteNumber(tier?.max_connections);
  if (maxConns !== null) {
    return maxConns <= 400;
  }
  return false;
}

/**
 * Summarize tier metadata and absolute peak memory (GB) for a window of normalized rows.
 */
export function summarizeWindow(rows) {
  if (!Array.isArray(rows) || rows.length === 0) {
    return {
      compute_id: null,
      compute_name: null,
      compute_memory_gb: null,
      mem_total_gb: null,
      iops_provisioned: null,
      rw_iops_peak: null,
      max_connections: null,
      memUsedPeakGb: null,
      on2xlOrSmaller: false,
    };
  }
  const latest = rows[rows.length - 1];
  const lastNonNull = (field) => {
    for (let i = rows.length - 1; i >= 0; i -= 1) {
      if (rows[i][field] !== null && rows[i][field] !== undefined) {
        return rows[i][field];
      }
    }
    return null;
  };
  const compute_id = lastNonNull('compute_id');
  const compute_name = lastNonNull('compute_name');
  const compute_memory_gb = lastNonNull('compute_memory_gb');
  const mem_total_gb = lastNonNull('mem_total_gb');
  const iops_provisioned = lastNonNull('iops_provisioned');
  const max_connections = lastNonNull('max_connections');
  const rw_iops_peak = summarizeMetric(rows, 'rw_iops_peak').peak;
  const memUsedPeakGb = summarizeMetric(rows, 'mem_used_peak_gb').peak;
  const tier = {
    compute_id,
    compute_name,
    compute_memory_gb,
    mem_total_gb,
    iops_provisioned,
    rw_iops_peak,
    max_connections,
    latestDay: latest.day,
  };
  return {
    ...tier,
    memUsedPeakGb,
    on2xlOrSmaller: isTier2xlOrSmaller(tier),
  };
}

/**
 * Evaluate tier-aware 2XL compute gate:
 * - On 4XL or larger (pre-cutover):
 *     mem_used_peak_pct <= 45 && read_iops_peak <= 4800 && connections_peak <= 90.
 * - Already on 2XL or smaller (post-cutover live health):
 *     mem_used_peak_pct <= 85 && swap_used_peak_mb <= 1024 &&
 *     read_iops_peak <= round(iops_provisioned * 0.8) (default 4800) &&
 *     connections_peak <= min(floor(max_connections * 0.5), 190).
 *   Also computes optional next step-down xlReadiness (2XL -> XL, 16 GB).
 */
export function evaluate2xlReadiness(snapshot) {
  const extract = (key) => {
    const raw = snapshot?.[key];
    if (raw && typeof raw === 'object' && 'peak' in raw) {
      return toFiniteNumber(raw.peak);
    }
    return toFiniteNumber(raw);
  };

  const mem = extract('mem_used_peak_pct');
  const readIops = extract('read_iops_peak');
  const connections = extract('connections_peak');
  const swapMb = extract('swap_used_peak_mb');

  const computeId = toCleanString(snapshot?.compute_id);
  const computeName = toCleanString(snapshot?.compute_name);
  const computeMemoryGb =
    toFiniteNumber(snapshot?.compute_memory_gb) ?? toFiniteNumber(snapshot?.mem_total_gb);
  const iopsProvisioned = toFiniteNumber(snapshot?.iops_provisioned);
  const maxConnections = toFiniteNumber(snapshot?.max_connections);
  const on2xlOrSmaller = isTier2xlOrSmaller(snapshot);
  const memUsedPeakGb =
    mem !== null && computeMemoryGb !== null
      ? round2((mem / 100) * computeMemoryGb)
      : toFiniteNumber(snapshot?.memUsedPeakGb);

  if (on2xlOrSmaller) {
    const readIopsLimit =
      iopsProvisioned !== null && iopsProvisioned > 0
        ? Math.round(iopsProvisioned * HEADROOM_2XL_LIVE_THRESHOLDS.read_iops_provisioned_ratio)
        : HEADROOM_2XL_LIVE_THRESHOLDS.read_iops_peak_default;
    const connsLimit =
      maxConnections !== null && maxConnections > 0
        ? Math.min(
            Math.floor(maxConnections * HEADROOM_2XL_LIVE_THRESHOLDS.connections_max_ratio),
            HEADROOM_2XL_LIVE_THRESHOLDS.connections_peak_max
          )
        : HEADROOM_2XL_LIVE_THRESHOLDS.connections_peak_max;
    const memLimit = HEADROOM_2XL_LIVE_THRESHOLDS.mem_used_peak_pct;
    const swapLimit = HEADROOM_2XL_LIVE_THRESHOLDS.swap_used_peak_mb;

    const memoryOk = mem !== null && mem <= memLimit;
    const swapOk = (swapMb ?? 0) <= swapLimit;
    const readIopsOk = readIops !== null && readIops <= readIopsLimit;
    const connectionsOk = connections !== null && connections <= connsLimit;

    const blockers = [];
    if (!memoryOk) {
      blockers.push(
        mem === null
          ? 'mem_used_peak_pct missing'
          : `mem_used_peak_pct ${mem}% exceeds ${memLimit}%`
      );
    }
    if (!swapOk) {
      blockers.push(`swap_used_peak_mb ${swapMb} MB exceeds ${swapLimit} MB`);
    }
    if (!readIopsOk) {
      blockers.push(
        readIops === null
          ? 'read_iops_peak missing'
          : `read_iops_peak ${readIops} exceeds ${readIopsLimit}`
      );
    }
    if (!connectionsOk) {
      blockers.push(
        connections === null
          ? 'connections_peak missing'
          : `connections_peak ${connections} exceeds ${connsLimit}`
      );
    }

    let xlReadiness = null;
    let readyForXlCompute = null;
    const isOn2xlTier =
      !(computeId !== null && SMALLER_THAN_2XL_COMPUTE_IDS.has(computeId)) &&
      (computeMemoryGb === null || computeMemoryGb > 20);

    if (isOn2xlTier) {
      const xlMemOk = mem !== null && mem <= HEADROOM_XL_THRESHOLDS.mem_used_peak_pct;
      const xlSwapOk = (swapMb ?? 0) <= HEADROOM_XL_THRESHOLDS.swap_used_peak_mb;
      const xlReadIopsOk = readIops !== null && readIops <= HEADROOM_XL_THRESHOLDS.read_iops_peak;
      const xlConnsOk =
        connections !== null && connections <= HEADROOM_XL_THRESHOLDS.connections_peak;
      const xlBlockers = [];
      if (!xlMemOk) {
        xlBlockers.push(
          mem === null
            ? 'mem_used_peak_pct missing'
            : `mem_used_peak_pct ${mem}% exceeds ${HEADROOM_XL_THRESHOLDS.mem_used_peak_pct}%`
        );
      }
      if (!xlSwapOk) {
        xlBlockers.push(
          `swap_used_peak_mb ${swapMb} MB exceeds ${HEADROOM_XL_THRESHOLDS.swap_used_peak_mb} MB`
        );
      }
      if (!xlReadIopsOk) {
        xlBlockers.push(
          readIops === null
            ? 'read_iops_peak missing'
            : `read_iops_peak ${readIops} exceeds ${HEADROOM_XL_THRESHOLDS.read_iops_peak}`
        );
      }
      if (!xlConnsOk) {
        xlBlockers.push(
          connections === null
            ? 'connections_peak missing'
            : `connections_peak ${connections} exceeds ${HEADROOM_XL_THRESHOLDS.connections_peak}`
        );
      }
      readyForXlCompute =
        mem !== null && readIops !== null && connections !== null
          ? xlMemOk && xlSwapOk && xlReadIopsOk && xlConnsOk
          : null;
      xlReadiness = {
        readyForXlCompute,
        thresholds: { ...HEADROOM_XL_THRESHOLDS },
        checks: {
          memory: xlMemOk,
          swap: xlSwapOk,
          readIops: xlReadIopsOk,
          connections: xlConnsOk,
        },
        blockers: xlBlockers,
      };
    }

    return {
      readyFor2xlCompute: memoryOk && swapOk && readIopsOk && connectionsOk,
      on2xlOrSmaller: true,
      mode: '2xl_live_health',
      computeId,
      computeName,
      computeMemoryGb,
      memUsedPeakGb,
      thresholds: {
        mem_used_peak_pct: memLimit,
        swap_used_peak_mb: swapLimit,
        read_iops_peak: readIopsLimit,
        connections_peak: connsLimit,
      },
      observed: {
        mem_used_peak_pct: mem,
        swap_used_peak_mb: swapMb,
        read_iops_peak: readIops,
        connections_peak: connections,
        mem_used_peak_gb: memUsedPeakGb,
      },
      checks: {
        memory: memoryOk,
        swap: swapOk,
        readIops: readIopsOk,
        connections: connectionsOk,
      },
      blockers,
      readyForXlCompute,
      xlReadiness,
    };
  }

  const memoryOk = mem !== null && mem <= HEADROOM_2XL_THRESHOLDS.mem_used_peak_pct;
  const readIopsOk = readIops !== null && readIops <= HEADROOM_2XL_THRESHOLDS.read_iops_peak;
  const connectionsOk =
    connections !== null && connections <= HEADROOM_2XL_THRESHOLDS.connections_peak;

  const blockers = [];
  if (!memoryOk) {
    blockers.push(
      mem === null
        ? 'mem_used_peak_pct missing'
        : `mem_used_peak_pct ${mem}% exceeds ${HEADROOM_2XL_THRESHOLDS.mem_used_peak_pct}%`
    );
  }
  if (!readIopsOk) {
    blockers.push(
      readIops === null
        ? 'read_iops_peak missing'
        : `read_iops_peak ${readIops} exceeds ${HEADROOM_2XL_THRESHOLDS.read_iops_peak}`
    );
  }
  if (!connectionsOk) {
    blockers.push(
      connections === null
        ? 'connections_peak missing'
        : `connections_peak ${connections} exceeds ${HEADROOM_2XL_THRESHOLDS.connections_peak}`
    );
  }

  return {
    readyFor2xlCompute: memoryOk && readIopsOk && connectionsOk,
    on2xlOrSmaller: false,
    mode: '4xl_to_2xl_readiness',
    computeId,
    computeName,
    computeMemoryGb,
    memUsedPeakGb,
    thresholds: { ...HEADROOM_2XL_THRESHOLDS },
    observed: {
      mem_used_peak_pct: mem,
      read_iops_peak: readIops,
      connections_peak: connections,
      mem_used_peak_gb: memUsedPeakGb,
    },
    checks: {
      memory: memoryOk,
      readIops: readIopsOk,
      connections: connectionsOk,
    },
    blockers,
    readyForXlCompute: null,
    xlReadiness: null,
  };
}

/**
 * Compute before vs after averages, peaks, and deltas across daily headroom rows.
 */
export function computeHeadroomDelta(rows, options = {}) {
  if (!Array.isArray(rows)) {
    throw new Error('rows must be an array');
  }
  const windowDays = options.windowDays ?? 7;
  if (!Number.isInteger(windowDays) || windowDays < 1 || windowDays > 60) {
    throw new Error(
      `windowDays must be an integer between 1 and 60 (received ${String(windowDays)})`
    );
  }

  const dedupedByDay = new Map();
  for (const row of rows.map(normalizeRow).filter((r) => r !== null)) {
    dedupedByDay.set(row.day, row);
  }
  const normalized = Array.from(dedupedByDay.values()).sort((a, b) => a.day.localeCompare(b.day));

  const explicitSplitDate = options.splitDate ?? null;
  let splitDate = explicitSplitDate;
  if (splitDate !== null && !isValidCalendarIsoDate(splitDate)) {
    throw new Error(
      `splitDate must be a valid calendar YYYY-MM-DD (received ${String(splitDate)})`
    );
  }

  let beforeRows;
  let afterRows;
  if (splitDate) {
    beforeRows = normalized.filter((r) => r.day < splitDate).slice(-windowDays);
    afterRows = normalized.filter((r) => r.day >= splitDate).slice(0, windowDays);
  } else if (normalized.length > 0) {
    const mid = Math.floor(normalized.length / 2);
    splitDate = normalized[mid].day;
    beforeRows = normalized.slice(0, mid).slice(-windowDays);
    afterRows = normalized.slice(mid).slice(0, windowDays);
  } else {
    beforeRows = [];
    afterRows = [];
  }

  const metrics = {};
  for (const key of METRIC_KEYS) {
    const before = summarizeMetric(beforeRows, key);
    const after = summarizeMetric(afterRows, key);
    metrics[key] = {
      before,
      after,
      delta: {
        avg: before.avg !== null && after.avg !== null ? round2(after.avg - before.avg) : null,
        peak: before.peak !== null && after.peak !== null ? round2(after.peak - before.peak) : null,
        min: before.min !== null && after.min !== null ? round2(after.min - before.min) : null,
      },
    };
  }

  const beforeWindow = summarizeWindow(beforeRows);
  const afterWindow = summarizeWindow(afterRows);
  const targetWindow = afterRows.length > 0 ? afterWindow : beforeWindow;

  let readiness;
  if (explicitSplitDate && afterRows.length === 0) {
    readiness = {
      readyFor2xlCompute: false,
      on2xlOrSmaller: beforeWindow.on2xlOrSmaller,
      mode: beforeWindow.on2xlOrSmaller ? '2xl_live_health' : '4xl_to_2xl_readiness',
      computeId: beforeWindow.compute_id,
      computeName: beforeWindow.compute_name,
      computeMemoryGb: beforeWindow.compute_memory_gb ?? beforeWindow.mem_total_gb,
      memUsedPeakGb: null,
      readyForXlCompute: null,
      xlReadiness: null,
      blockers: [`no post-split days recorded on or after ${explicitSplitDate}`],
    };
  } else {
    const readinessTarget =
      afterRows.length > 0
        ? {
            mem_used_peak_pct: metrics.mem_used_peak_pct.after.peak,
            read_iops_peak: metrics.read_iops_peak.after.peak,
            connections_peak: metrics.connections_peak.after.peak,
            swap_used_peak_mb: metrics.swap_used_peak_mb.after.peak,
            compute_id: afterWindow.compute_id,
            compute_name: afterWindow.compute_name,
            compute_memory_gb: afterWindow.compute_memory_gb,
            mem_total_gb: afterWindow.mem_total_gb,
            iops_provisioned: afterWindow.iops_provisioned,
            max_connections: afterWindow.max_connections,
            memUsedPeakGb: afterWindow.memUsedPeakGb,
          }
        : {
            mem_used_peak_pct: metrics.mem_used_peak_pct.before.peak,
            read_iops_peak: metrics.read_iops_peak.before.peak,
            connections_peak: metrics.connections_peak.before.peak,
            swap_used_peak_mb: metrics.swap_used_peak_mb.before.peak,
            compute_id: beforeWindow.compute_id,
            compute_name: beforeWindow.compute_name,
            compute_memory_gb: beforeWindow.compute_memory_gb,
            mem_total_gb: beforeWindow.mem_total_gb,
            iops_provisioned: beforeWindow.iops_provisioned,
            max_connections: beforeWindow.max_connections,
            memUsedPeakGb: beforeWindow.memUsedPeakGb,
          };
    readiness = evaluate2xlReadiness(readinessTarget);
  }

  return {
    splitDate,
    windowDays,
    beforeDays: beforeRows.map((r) => r.day),
    afterDays: afterRows.map((r) => r.day),
    tier: targetWindow,
    windows: {
      before: beforeWindow,
      after: afterWindow,
    },
    metrics,
    readiness,
    readyFor2xlCompute: readiness.readyFor2xlCompute,
    readyForXlCompute: readiness.readyForXlCompute ?? null,
    xlReadiness: readiness.xlReadiness ?? null,
  };
}

/**
 * Parse CLI arguments cleanly.
 */
export function parseArgs(argv) {
  const args = {
    sql: false,
    fromJson: null,
    splitDate: null,
    windowDays: 7,
    days: 14,
    json: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '--sql') {
      args.sql = true;
    } else if (token === '--json') {
      args.json = true;
    } else if (token === '--help' || token === '-h') {
      args.help = true;
    } else if (token === '--from-json') {
      const next = argv[i + 1];
      if (!next || next.startsWith('-')) {
        throw new Error('--from-json requires a file path');
      }
      args.fromJson = next;
      i += 1;
    } else if (token === '--split-date') {
      const next = argv[i + 1];
      if (!next || !isValidCalendarIsoDate(next)) {
        throw new Error('--split-date requires a valid calendar YYYY-MM-DD');
      }
      args.splitDate = next;
      i += 1;
    } else if (token === '--window-days') {
      const raw = argv[i + 1] ?? '';
      const next = STRICT_INT_PATTERN.test(raw) ? Number.parseInt(raw, 10) : NaN;
      if (!Number.isInteger(next) || next < 1 || next > 60) {
        throw new Error('--window-days requires an integer between 1 and 60');
      }
      args.windowDays = next;
      i += 1;
    } else if (token === '--days') {
      const raw = argv[i + 1] ?? '';
      const next = STRICT_INT_PATTERN.test(raw) ? Number.parseInt(raw, 10) : NaN;
      if (!Number.isInteger(next) || next < 1 || next > 90) {
        throw new Error('--days requires an integer between 1 and 90');
      }
      args.days = next;
      i += 1;
    } else {
      throw new Error(`Unknown argument: ${token}`);
    }
  }

  return args;
}

function formatHelp() {
  return [
    'Usage: node scripts/ops/db-2xl-headroom-delta.mjs [options]',
    '',
    'Read-only tier-aware 2XL compute headroom delta evaluator for smarter_private.infra_metric_days.',
    '',
    'Options:',
    '  --sql                      Print the read-only SQL query for smarter_private.infra_metric_days',
    '  --from-json <path>         Compute before/after 7-day deltas from exported JSON rows',
    '  --split-date <YYYY-MM-DD>  Boundary date separating before (< date) and after (>= date)',
    '  --window-days <n>          Max days per before/after window (default: 7)',
    '  --days <n>                 Lookback days for --sql query (default: 14)',
    '  --json                     Emit machine-readable JSON output',
    '  --help, -h                 Show this help message',
  ].join('\n');
}

function formatTextReport(result) {
  const tierLabel = result.tier?.compute_name ?? result.tier?.compute_id ?? 'unknown';
  const lines = [
    `2XL Headroom Delta Report (splitDate=${result.splitDate ?? 'none'}, windowDays=${result.windowDays}, tier=${tierLabel}, mode=${result.readiness?.mode ?? 'unknown'})`,
    `Before days (${result.beforeDays.length}): ${result.beforeDays.join(', ') || 'none'}`,
    `After days  (${result.afterDays.length}): ${result.afterDays.join(', ') || 'none'}`,
    '',
    'Metric                  Before Avg   After Avg    Delta Avg    Before Worst After Worst  Delta Worst',
    '----------------------------------------------------------------------------------------------------',
  ];

  const fmt = (v) => (v === null || v === undefined ? 'n/a' : String(v)).padStart(10);
  for (const key of METRIC_KEYS) {
    const m = result.metrics[key];
    const isLowerWorse = key === 'fs_avail_gb_min';
    const bWorst = isLowerWorse ? m.before.min : m.before.peak;
    const aWorst = isLowerWorse ? m.after.min : m.after.peak;
    const dWorst = isLowerWorse ? m.delta.min : m.delta.peak;
    lines.push(
      `${key.padEnd(22)}  ${fmt(m.before.avg)}  ${fmt(m.after.avg)}  ${fmt(m.delta.avg)}  ${fmt(bWorst)}  ${fmt(aWorst)}  ${fmt(dWorst)}`
    );
  }

  lines.push('');
  if (result.readiness?.memUsedPeakGb !== null && result.readiness?.memUsedPeakGb !== undefined) {
    lines.push(`memUsedPeakGb: ${result.readiness.memUsedPeakGb} GB`);
  }
  lines.push(`readyFor2xlCompute: ${result.readyFor2xlCompute ? 'PASS' : 'HOLD'}`);
  if (result.readyForXlCompute !== null && result.readyForXlCompute !== undefined) {
    lines.push(`readyForXlCompute: ${result.readyForXlCompute ? 'PASS' : 'HOLD'}`);
  }
  if (result.readiness.blockers.length > 0) {
    lines.push(`Blockers: ${result.readiness.blockers.join('; ')}`);
  }
  return lines.join('\n');
}

function main() {
  try {
    const args = parseArgs(process.argv.slice(2));
    if (args.help || (!args.sql && !args.fromJson)) {
      console.log(formatHelp());
      process.exit(0);
    }

    if (args.sql) {
      const sql = buildInfraMetricDaysQuery({
        days: args.days,
        splitDate: args.splitDate,
      });
      if (args.json) {
        console.log(JSON.stringify({ sql }, null, 2));
      } else {
        console.log(sql);
      }
      process.exit(0);
    }

    if (args.fromJson) {
      const raw = JSON.parse(readFileSync(args.fromJson, 'utf8'));
      const rows = Array.isArray(raw) ? raw : Array.isArray(raw?.rows) ? raw.rows : null;
      if (!rows) {
        throw new Error('JSON input must be an array of daily rows or an object with a rows array');
      }
      const result = computeHeadroomDelta(rows, {
        splitDate: args.splitDate,
        windowDays: args.windowDays,
      });
      if (args.json) {
        console.log(JSON.stringify(result, null, 2));
      } else {
        console.log(formatTextReport(result));
      }
      process.exit(0);
    }
  } catch (error) {
    console.error(
      `[db-2xl-headroom-delta] ${error instanceof Error ? error.message : String(error)}`
    );
    process.exit(1);
  }
}

const isMain =
  typeof process.argv[1] === 'string' && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMain) {
  main();
}

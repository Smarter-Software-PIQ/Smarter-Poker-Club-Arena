#!/usr/bin/env node
/**
 * Read-only CLI for comparing 7-day before/after database headroom metrics from
 * smarter_private.infra_metric_days and evaluating Supabase 2XL compute readiness.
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

function round2(value) {
  if (value === null || !Number.isFinite(value)) return null;
  return Math.round(value * 100) / 100;
}

function normalizeRow(row) {
  if (!row || typeof row !== 'object') return null;
  const source = row.metrics && typeof row.metrics === 'object' ? { ...row.metrics, ...row } : row;
  const day = typeof source.day === 'string' ? source.day.slice(0, 10) : null;
  if (!day || !ISO_DATE_PATTERN.test(day)) return null;

  const normalized = { day };
  for (const key of METRIC_KEYS) {
    normalized[key] = toFiniteNumber(source[key]);
  }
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
 * Evaluate whether observed peak metrics satisfy the Supabase 2XL compute gate:
 * mem_used_peak_pct <= 45 && read_iops_peak <= 4800 && connections_peak <= 90.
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
    thresholds: { ...HEADROOM_2XL_THRESHOLDS },
    observed: {
      mem_used_peak_pct: mem,
      read_iops_peak: readIops,
      connections_peak: connections,
    },
    checks: {
      memory: memoryOk,
      readIops: readIopsOk,
      connections: connectionsOk,
    },
    blockers,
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

  let readiness;
  if (explicitSplitDate && afterRows.length === 0) {
    readiness = {
      readyFor2xlCompute: false,
      blockers: [`no post-split days recorded on or after ${explicitSplitDate}`],
    };
  } else {
    const readinessTarget =
      afterRows.length > 0
        ? {
            mem_used_peak_pct: metrics.mem_used_peak_pct.after.peak,
            read_iops_peak: metrics.read_iops_peak.after.peak,
            connections_peak: metrics.connections_peak.after.peak,
          }
        : {
            mem_used_peak_pct: metrics.mem_used_peak_pct.before.peak,
            read_iops_peak: metrics.read_iops_peak.before.peak,
            connections_peak: metrics.connections_peak.before.peak,
          };
    readiness = evaluate2xlReadiness(readinessTarget);
  }

  return {
    splitDate,
    windowDays,
    beforeDays: beforeRows.map((r) => r.day),
    afterDays: afterRows.map((r) => r.day),
    metrics,
    readiness,
    readyFor2xlCompute: readiness.readyFor2xlCompute,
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
    'Read-only 2XL compute headroom delta evaluator for smarter_private.infra_metric_days.',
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
  const lines = [
    `2XL Headroom Delta Report (splitDate=${result.splitDate ?? 'none'}, windowDays=${result.windowDays})`,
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
  lines.push(`readyFor2xlCompute: ${result.readyFor2xlCompute ? 'PASS' : 'HOLD'}`);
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

// Pure validation, allowlist, safety-gate, and SQL builder helpers for
// scripts/ci/reindex-concurrently-bloat.mjs.
//
// Security and safety invariants:
// - Only hardcoded allowlisted schema.index_name entries can ever be targeted.
// - Every schema, table, and index identifier must match /^[a-z_][a-z0-9_]*$/.
// - Never builds non-concurrent index rebuilds or table-rewriting lock commands.
// - Enforces break (:48..:04 UTC) and daily maintenance (03:30-04:15 America/Chicago)
//   windows before starting any index rebuild.
// - Enforces fresh (<24h) free-disk headroom >= minFreeDiskFactor * indexBytes.

export const VALID_MODES = Object.freeze([
  'measure-only',
  'reindex-concurrently',
  'cleanup-invalid-only',
]);

export const IDENT_RE = /^[a-z_][a-z0-9_]*$/;
export const INVALID_ORPHAN_SUFFIX_RE = /_cc(?:new|old)[0-9]*$/;
export const STRICT_INT_RE = /^\d+$/;
export const STRICT_NUMBER_RE = /^\d+(?:\.\d+)?$/;

export const MAX_MINUTES_MIN = 1;
export const MAX_MINUTES_MAX = 180;
export const DEFAULT_MAX_MINUTES = 45;

export const MIN_FREE_DISK_FACTOR_MIN = 2;
export const MIN_FREE_DISK_FACTOR_MAX = 5;
export const DEFAULT_MIN_FREE_DISK_FACTOR = 2;

export const MAX_METRIC_AGE_MS = 24 * 60 * 60 * 1000;
export const MAX_FUTURE_SKEW_MS = 10 * 60 * 1000;
export const BYTES_PER_GIB = 1024 * 1024 * 1024;
export const DROP_ORPHAN_MAX_ATTEMPTS = 3;
export const DROP_ORPHAN_BACKOFF_MS = Object.freeze([2000, 4000]);

const RAW_ALLOWLIST = [
  // public.ca_hand_facts
  ['public', 'ca_hand_facts', 'ca_hand_facts_observer_context_cover'],
  ['public', 'ca_hand_facts', 'ca_hand_facts_club_user_roster_idx'],
  ['public', 'ca_hand_facts', 'idx_ca_hand_facts_user_time'],
  ['public', 'ca_hand_facts', 'ca_hand_facts_pkey'],
  ['public', 'ca_hand_facts', 'ca_hand_facts_cash_member_time_cover'],
  ['public', 'ca_hand_facts', 'ca_hand_facts_played_at_idx'],
  ['public', 'ca_hand_facts', 'ca_hand_facts_cash_member_time_idx'],
  ['public', 'ca_hand_facts', 'idx_ca_hand_facts_user_pos'],
  ['public', 'ca_hand_facts', 'idx_ca_hand_facts_user_class'],
  ['public', 'ca_hand_facts', 'idx_ca_hand_facts_runout_time_cover'],
  // public.daily_challenge_progress_events
  ['public', 'daily_challenge_progress_events', 'daily_challenge_progress_events_pkey'],
  ['public', 'daily_challenge_progress_events', 'idx_daily_challenge_progress_events_created_at'],
  // public.horse_adaptive_observation_journal
  ['public', 'horse_adaptive_observation_journal', 'horse_adaptive_journal_scope_window'],
  ['public', 'horse_adaptive_observation_journal', 'horse_adaptive_journal_metadata_cover'],
  ['public', 'horse_adaptive_observation_journal', 'horse_adaptive_journal_retention'],
  ['public', 'horse_adaptive_observation_journal', 'horse_adaptive_observation_journal_pkey'],
  // public.ca_settlements
  ['public', 'ca_settlements', 'ca_settlements_settlement_type_external_ref_key'],
  ['public', 'ca_settlements', 'idx_ca_settlements_table_hand'],
  ['public', 'ca_settlements', 'ca_settlements_pkey'],
  ['public', 'ca_settlements', 'idx_ca_settlements_updated_at'],
  // public.ca_hand_fact_projection_receipts
  ['public', 'ca_hand_fact_projection_receipts', 'ca_hand_fact_projection_receipts_pkey'],
  [
    'public',
    'ca_hand_fact_projection_receipts',
    'ca_hand_fact_projection_receipts_projected_at_idx',
  ],
  // public.cash_cluster_events
  ['public', 'cash_cluster_events', 'cash_cluster_events_by_game'],
  ['public', 'cash_cluster_events', 'cash_cluster_events_pkey'],
  // smarter_private.horse_adaptive_statistics
  ['smarter_private', 'horse_adaptive_statistics', 'horse_adaptive_statistics_pkey'],
  ['smarter_private', 'horse_adaptive_statistics', 'horse_adaptive_statistics_scope'],
  ['smarter_private', 'horse_adaptive_statistics', 'horse_adaptive_statistics_age'],
  // smarter_private.horse_adaptive_batch_hand_membership
  [
    'smarter_private',
    'horse_adaptive_batch_hand_membership',
    'horse_adaptive_batch_hand_membership_pkey',
  ],
  [
    'smarter_private',
    'horse_adaptive_batch_hand_membership',
    'horse_adaptive_membership_batch_cover',
  ],
  // public.hand_history (Phase 15 hot-gameplay heavily bloated >= 100 MB indexes)
  ['public', 'hand_history', 'idx_hand_history_time_identity'],
  ['public', 'hand_history', 'idx_hand_history_created'],
  ['public', 'hand_history', 'idx_hand_history_table_created_id'],
  ['public', 'hand_history', 'idx_hand_history_hand_number_lookup'],
  ['public', 'hand_history', 'uq_hand_history_global_hand_number'],
  ['public', 'hand_history', 'idx_hand_history_players_gin'],
  ['public', 'hand_history', 'idx_hand_history_table_handnum'],
  ['public', 'hand_history', 'idx_hand_history_tournament_created'],
  ['public', 'hand_history', 'hand_history_pkey'],
  ['public', 'hand_history', 'idx_hand_history_table_created'],
  ['public', 'hand_history', 'idx_hand_history_horse_legacy_context'],
  ['public', 'hand_history', 'idx_hand_history_cash_rake_unbanked'],
  // public.hand_atomic_commits (Phase 15 hot-gameplay heavily bloated >= 100 MB indexes)
  ['public', 'hand_atomic_commits', 'hand_atomic_commits_hand_number_key'],
  ['public', 'hand_atomic_commits', 'hand_atomic_commits_pkey'],
  ['public', 'hand_atomic_commits', 'hand_atomic_commits_hand_id_key'],
  ['public', 'hand_atomic_commits', 'idx_hand_atomic_commit_identity'],
  ['public', 'hand_atomic_commits', 'idx_hand_atomic_commits_hand_id_committed_cover'],
  ['public', 'hand_atomic_commits', 'horse_accepted_window_time'],
  // public.hand_state_snapshots (Phase 15 hot-gameplay heavily bloated >= 100 MB indexes)
  ['public', 'hand_state_snapshots', 'idx_hand_state_snapshots_created_at'],
  ['public', 'hand_state_snapshots', 'idx_hand_state_snapshots_table_hand'],
  ['public', 'hand_state_snapshots', 'hand_state_snapshots_pkey'],
  ['public', 'hand_state_snapshots', 'idx_hand_state_snapshots_retention_cover'],
  ['public', 'hand_state_snapshots', 'idx_hand_state_snapshots_table_complete'],
];

export const ALLOWLISTED_INDEXES = Object.freeze(
  RAW_ALLOWLIST.map(([schema, table, index]) => {
    if (!IDENT_RE.test(schema) || !IDENT_RE.test(table) || !IDENT_RE.test(index)) {
      throw new Error(`Invalid allowlist identifier: ${schema}.${table}.${index}`);
    }
    return Object.freeze({
      schema,
      table,
      index,
      fqTable: `${schema}.${table}`,
      fqIndex: `${schema}.${index}`,
    });
  })
);

export const ALLOWLISTED_INDEX_MAP = new Map(
  ALLOWLISTED_INDEXES.map((entry) => [entry.fqIndex, entry])
);

export const ALLOWLISTED_TABLES = Object.freeze(
  Array.from(new Set(ALLOWLISTED_INDEXES.map((entry) => entry.fqTable)))
);

export const ALLOWLISTED_TABLE_SET = new Set(ALLOWLISTED_TABLES);

export function assertSafeIdentifier(value, label = 'identifier') {
  if (typeof value !== 'string' || !IDENT_RE.test(value)) {
    throw new Error(`Unsafe SQL ${label}: ${String(value)}`);
  }
  return value;
}

export function quoteIdent(value, label = 'identifier') {
  return `"${assertSafeIdentifier(value, label)}"`;
}

export function resolveRequestedIndexes(mode, rawIndexes = '') {
  if (!VALID_MODES.includes(mode)) {
    return {
      ok: false,
      error: `mode must be one of ${VALID_MODES.join(', ')} (received "${String(mode)}")`,
    };
  }
  const trimmed = String(rawIndexes ?? '').trim();
  if (!trimmed) {
    if (mode === 'reindex-concurrently') {
      return {
        ok: false,
        error:
          'indexes is required in reindex-concurrently mode; pass comma-separated allowlisted schema.index_name entries or "batch-safe"',
      };
    }
    return {
      ok: true,
      batchSafe: false,
      targets: [...ALLOWLISTED_INDEXES],
    };
  }
  if (trimmed === 'batch-safe') {
    return {
      ok: true,
      batchSafe: true,
      targets: [...ALLOWLISTED_INDEXES],
    };
  }

  const parts = trimmed.split(',');
  const seen = new Set();
  const targets = [];
  for (const rawPart of parts) {
    const token = rawPart.trim();
    if (!token) {
      return {
        ok: false,
        error: 'indexes contains an empty entry (remove leading, trailing, or duplicate commas)',
      };
    }
    const segments = token.split('.');
    if (segments.length !== 2) {
      return {
        ok: false,
        error: `index "${token}" must be qualified as schema.index_name`,
      };
    }
    const [schema, index] = segments;
    if (!IDENT_RE.test(schema) || !IDENT_RE.test(index)) {
      return {
        ok: false,
        error: `index "${token}" contains forbidden characters outside /^[a-z_][a-z0-9_]*$/`,
      };
    }
    const fq = `${schema}.${index}`;
    const entry = ALLOWLISTED_INDEX_MAP.get(fq);
    if (!entry) {
      return {
        ok: false,
        error: `index "${fq}" is not in the hardcoded allowlist`,
      };
    }
    if (!seen.has(fq)) {
      seen.add(fq);
      targets.push(entry);
    }
  }

  if (targets.length === 0) {
    return { ok: false, error: 'no valid allowlisted indexes selected' };
  }
  return { ok: true, batchSafe: false, targets };
}

export function parseConfig(env = {}) {
  const modeRaw = String(env.MODE ?? '').trim();
  const mode = modeRaw || 'measure-only';
  if (!VALID_MODES.includes(mode)) {
    return {
      ok: false,
      error: `mode must be one of ${VALID_MODES.join(', ')} (received "${mode}")`,
    };
  }

  const maxMinutesRaw = String(env.MAX_MINUTES ?? '').trim();
  const maxMinutesStr = maxMinutesRaw || String(DEFAULT_MAX_MINUTES);
  if (!STRICT_INT_RE.test(maxMinutesStr)) {
    return {
      ok: false,
      error: `max_minutes must be an integer from ${MAX_MINUTES_MIN} to ${MAX_MINUTES_MAX} (received "${maxMinutesStr}")`,
    };
  }
  const maxMinutes = Number.parseInt(maxMinutesStr, 10);
  if (
    !Number.isInteger(maxMinutes) ||
    maxMinutes < MAX_MINUTES_MIN ||
    maxMinutes > MAX_MINUTES_MAX
  ) {
    return {
      ok: false,
      error: `max_minutes must be an integer from ${MAX_MINUTES_MIN} to ${MAX_MINUTES_MAX} (received "${maxMinutesStr}")`,
    };
  }

  const factorRaw = String(env.MIN_FREE_DISK_FACTOR ?? '').trim();
  const factorStr = factorRaw || String(DEFAULT_MIN_FREE_DISK_FACTOR);
  if (!STRICT_NUMBER_RE.test(factorStr)) {
    return {
      ok: false,
      error: `min_free_disk_factor must be a number from ${MIN_FREE_DISK_FACTOR_MIN} to ${MIN_FREE_DISK_FACTOR_MAX} (received "${factorStr}")`,
    };
  }
  const minFreeDiskFactor = Number(factorStr);
  if (
    !Number.isFinite(minFreeDiskFactor) ||
    minFreeDiskFactor < MIN_FREE_DISK_FACTOR_MIN ||
    minFreeDiskFactor > MIN_FREE_DISK_FACTOR_MAX
  ) {
    return {
      ok: false,
      error: `min_free_disk_factor must be a number from ${MIN_FREE_DISK_FACTOR_MIN} to ${MIN_FREE_DISK_FACTOR_MAX} (received "${factorStr}")`,
    };
  }

  const resolved = resolveRequestedIndexes(mode, env.INDEXES ?? '');
  if (!resolved.ok) {
    return { ok: false, error: resolved.error };
  }

  return {
    ok: true,
    config: {
      mode,
      maxMinutes,
      minFreeDiskFactor,
      batchSafe: resolved.batchSafe,
      targets: resolved.targets,
      targetTables: Array.from(new Set(resolved.targets.map((t) => t.fqTable))),
    },
  };
}

export function sanitizeDatabaseUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    return { ok: false, error: 'DATABASE_URL is not configured' };
  }
  let parsed;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return { ok: false, error: 'database connection syntax is invalid' };
  }
  if (!['postgres:', 'postgresql:'].includes(parsed.protocol)) {
    return { ok: false, error: 'database protocol must be postgres: or postgresql:' };
  }
  for (const key of ['sslmode', 'ssl', 'sslrootcert']) {
    parsed.searchParams.delete(key);
  }
  return { ok: true, connectionString: parsed.toString() };
}

const CHICAGO_TIME_FMT = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/Chicago',
  hour12: false,
  hour: '2-digit',
  minute: '2-digit',
});

export function chicagoClockParts(date = new Date()) {
  const d = date instanceof Date ? date : new Date(date);
  if (!Number.isFinite(d.getTime())) {
    throw new Error('Invalid date provided to chicagoClockParts');
  }
  const parts = CHICAGO_TIME_FMT.formatToParts(d);
  let hour = Number.parseInt(parts.find((p) => p.type === 'hour')?.value ?? 'NaN', 10);
  const minute = Number.parseInt(parts.find((p) => p.type === 'minute')?.value ?? 'NaN', 10);
  if (hour === 24) hour = 0;
  if (!Number.isInteger(hour) || !Number.isInteger(minute)) {
    throw new Error('Could not resolve America/Chicago clock parts');
  }
  return {
    hour,
    minute,
    totalMinutes: hour * 60 + minute,
    formatted: `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`,
  };
}

/**
 * Evaluate whether a timestamp falls inside a forbidden window for starting a
 * new REINDEX INDEX CONCURRENTLY:
 * 1. UTC minute :48..:04 (guards hourly :55-:00 tournament breaks and :00 transitions)
 * 2. America/Chicago local time 03:30-04:15 (daily engine maintenance cutover window)
 */
export function evaluateTimeWindow(date = new Date()) {
  const d = date instanceof Date ? date : new Date(date);
  if (!Number.isFinite(d.getTime())) {
    throw new Error('Invalid date provided to evaluateTimeWindow');
  }
  const utcMinute = d.getUTCMinutes();
  const chicago = chicagoClockParts(d);
  const reasons = [];
  const inUtcBreakGuard = utcMinute >= 48 || utcMinute <= 4;
  const inChicagoMaintenanceWindow = chicago.totalMinutes >= 210 && chicago.totalMinutes <= 255;

  if (inUtcBreakGuard) {
    reasons.push(`UTC minute :${String(utcMinute).padStart(2, '0')} is inside :48..:04 break guard`);
  }
  if (inChicagoMaintenanceWindow) {
    reasons.push(`America/Chicago ${chicago.formatted} is inside 03:30-04:15 maintenance window`);
  }

  return {
    forbidden: reasons.length > 0,
    inUtcBreakGuard,
    inChicagoMaintenanceWindow,
    reasons,
    utcMinute,
    chicagoTime: chicago.formatted,
  };
}

export function isInsideForbiddenWindow(date = new Date()) {
  return evaluateTimeWindow(date).forbidden;
}

function toFiniteNum(value) {
  if (value === null || value === undefined || value === '') return NaN;
  if (typeof value === 'bigint') return Number(value);
  return Number(value);
}

export function evaluateDiskHeadroom({
  fsAvailBytes,
  sampledAt,
  indexBytes,
  minFreeDiskFactor = DEFAULT_MIN_FREE_DISK_FACTOR,
  now = new Date(),
  maxAgeMs = MAX_METRIC_AGE_MS,
  source = 'smarter_private.infra_metric_samples',
}) {
  const nowDate = now instanceof Date ? now : new Date(now);
  const avail = toFiniteNum(fsAvailBytes);
  const idx = toFiniteNum(indexBytes);
  const factor = toFiniteNum(minFreeDiskFactor);

  if (!Number.isFinite(factor) || factor < MIN_FREE_DISK_FACTOR_MIN || factor > MIN_FREE_DISK_FACTOR_MAX) {
    return {
      ok: false,
      reason: `invalid min_free_disk_factor (${String(minFreeDiskFactor)})`,
      fsAvailBytes: null,
      requiredBytes: null,
      indexBytes: Number.isFinite(idx) ? idx : null,
      ageMinutes: null,
      source,
    };
  }
  if (!Number.isFinite(idx) || idx < 0) {
    return {
      ok: false,
      reason: `invalid target index size (${String(indexBytes)})`,
      fsAvailBytes: null,
      requiredBytes: null,
      indexBytes: null,
      ageMinutes: null,
      source,
    };
  }
  if (!Number.isFinite(avail) || avail <= 0) {
    return {
      ok: false,
      reason: 'free disk metric fs_avail_bytes is missing or non-positive',
      fsAvailBytes: null,
      requiredBytes: Math.ceil(factor * idx),
      indexBytes: idx,
      ageMinutes: null,
      source,
    };
  }

  const sampledDate = sampledAt instanceof Date ? sampledAt : new Date(sampledAt);
  if (!sampledAt || !Number.isFinite(sampledDate.getTime())) {
    return {
      ok: false,
      reason: 'free disk metric timestamp sampled_at is missing or invalid',
      fsAvailBytes: avail,
      requiredBytes: Math.ceil(factor * idx),
      indexBytes: idx,
      ageMinutes: null,
      source,
    };
  }

  const ageMs = nowDate.getTime() - sampledDate.getTime();
  const ageMinutes = Math.round((ageMs / 60_000) * 10) / 10;
  if (ageMs > maxAgeMs) {
    return {
      ok: false,
      reason: `free disk metric is stale (${ageMinutes} min old; limit ${Math.round(maxAgeMs / 60_000)} min)`,
      fsAvailBytes: avail,
      requiredBytes: Math.ceil(factor * idx),
      indexBytes: idx,
      ageMinutes,
      source,
    };
  }
  if (ageMs < -MAX_FUTURE_SKEW_MS) {
    return {
      ok: false,
      reason: `free disk metric timestamp is unexpectedly in the future (${ageMinutes} min)`,
      fsAvailBytes: avail,
      requiredBytes: Math.ceil(factor * idx),
      indexBytes: idx,
      ageMinutes,
      source,
    };
  }

  const requiredBytes = Math.ceil(factor * idx);
  if (avail < requiredBytes) {
    return {
      ok: false,
      reason: `insufficient free disk headroom: ${formatBytesGiB(avail)} available < ${formatBytesGiB(requiredBytes)} required (${factor}x ${formatBytesGiB(idx)})`,
      fsAvailBytes: avail,
      requiredBytes,
      indexBytes: idx,
      ageMinutes,
      source,
    };
  }

  return {
    ok: true,
    reason: null,
    fsAvailBytes: avail,
    requiredBytes,
    indexBytes: idx,
    ageMinutes,
    source,
  };
}

export function buildReindexConcurrentlySql(entry) {
  if (!entry || typeof entry !== 'object') {
    throw new Error('Target entry must be an object');
  }
  const fq = `${entry.schema}.${entry.index}`;
  const canonical = ALLOWLISTED_INDEX_MAP.get(fq);
  if (!canonical || canonical.table !== entry.table) {
    throw new Error(`Refused non-allowlisted index for reindex: ${fq}`);
  }
  return `REINDEX INDEX CONCURRENTLY ${quoteIdent(canonical.schema, 'schema')}.${quoteIdent(canonical.index, 'index')}`;
}

export function buildDropInvalidOrphanSql({ schema, table, indexName }) {
  assertSafeIdentifier(schema, 'schema');
  assertSafeIdentifier(table, 'table');
  assertSafeIdentifier(indexName, 'indexName');
  const fqTable = `${schema}.${table}`;
  if (!ALLOWLISTED_TABLE_SET.has(fqTable)) {
    throw new Error(`Refused orphan cleanup on non-allowlisted table: ${fqTable}`);
  }
  if (!INVALID_ORPHAN_SUFFIX_RE.test(indexName)) {
    throw new Error(`Refused dropping non-orphan index without _ccnew/_ccold suffix: ${schema}.${indexName}`);
  }
  return `DROP INDEX CONCURRENTLY IF EXISTS ${quoteIdent(schema, 'schema')}.${quoteIdent(indexName, 'indexName')}`;
}

export function isRecoverableReindexError(err) {
  const code = err && typeof err === 'object' ? err.code : undefined;
  return code === '55P03' || code === '57014';
}

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function retryOnLockTimeout(
  fn,
  {
    maxAttempts = DROP_ORPHAN_MAX_ATTEMPTS,
    backoffMs = DROP_ORPHAN_BACKOFF_MS,
    sleepFn = defaultSleep,
    onRetry,
  } = {}
) {
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await fn(attempt);
    } catch (err) {
      const code = err && typeof err === 'object' ? err.code : undefined;
      if (code !== '55P03' || attempt >= maxAttempts) {
        throw err;
      }
      const delayMs = backoffMs[Math.min(attempt - 1, backoffMs.length - 1)] ?? 2000;
      if (typeof onRetry === 'function') {
        onRetry(attempt, delayMs, err);
      }
      await sleepFn(delayMs);
    }
  }
}

export function formatBytesGiB(bytes) {
  const n = toFiniteNum(bytes);
  if (!Number.isFinite(n)) return 'n/a';
  const sign = n < 0 ? '-' : '';
  const abs = Math.abs(n);
  if (abs >= BYTES_PER_GIB) {
    return `${sign}${(abs / BYTES_PER_GIB).toFixed(2)} GiB`;
  }
  if (abs >= 1024 * 1024) {
    return `${sign}${(abs / (1024 * 1024)).toFixed(1)} MiB`;
  }
  if (abs >= 1024) {
    return `${sign}${(abs / 1024).toFixed(1)} KiB`;
  }
  return `${sign}${Math.round(abs)} B`;
}

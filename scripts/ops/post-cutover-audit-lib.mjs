import { existsSync } from 'node:fs';
import path from 'node:path';
import { MIN_N as EXPLOIT_MIN_DECISIONS } from './horse-exploit-report-lib.mjs';
import {
  SWITCH_STATE_FILE,
  buildSwitchStateSnapshotSql,
  formatSwitchStateSnapshot,
  snapshotFromRows,
} from './horse-option-switch-lib.mjs';

export const DEFAULT_HEALTH_URL = 'https://engine.smarter.poker/health';
export const DEFAULT_COMPARE_HOURS = 1;
export const DEFAULT_MAX_REGISTRY_AGE_SEC = 300;
export const STARVATION_MIN_SAMPLES = 100;
export const STARVATION_ALERT_PCT = 1.0;

const HEX_SHA_RE = /^[0-9a-f]{7,40}$/i;
const MUTATING_SQL_RE =
  /\b(INSERT|UPDATE|DELETE|DROP|ALTER|TRUNCATE|CREATE|GRANT|REVOKE|COPY|CALL|MERGE|REPLACE)\b/i;

export function validateHexSha(raw, label = 'sha') {
  if (typeof raw !== 'string') {
    throw new Error(`Invalid ${label}: expected hex SHA string`);
  }
  const trimmed = raw.trim().toLowerCase();
  if (!HEX_SHA_RE.test(trimmed)) {
    throw new Error(`Invalid ${label} "${raw}": must be 7-40 hexadecimal characters`);
  }
  return trimmed;
}

export function validateCompareHours(raw) {
  const value = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(value) || value <= 0 || value > 168) {
    throw new Error(`Invalid --compare-hours "${raw}": must be a number in (0, 168]`);
  }
  return value;
}

export function assertReadOnlySql(sql) {
  if (typeof sql !== 'string' || !sql.trim()) {
    throw new Error('SQL query must be a non-empty string');
  }
  const trimmed = sql.trim();
  if (!/^(SELECT|WITH)\b/i.test(trimmed)) {
    throw new Error('Refusing non-SELECT SQL in read-only audit');
  }
  // Strip single-quoted literals before checking for mutating tokens or semicolons.
  const withoutStrings = trimmed.replace(/'(?:''|[^'])*'/g, "''");
  if (withoutStrings.includes(';')) {
    throw new Error('Refusing multi-statement SQL in read-only audit');
  }
  if (MUTATING_SQL_RE.test(withoutStrings)) {
    throw new Error('Refusing mutating SQL keyword in read-only audit');
  }
  return trimmed;
}

export function parseCliArgs(argv) {
  const args = Array.isArray(argv) ? argv : [];
  const expectShas = [];
  let compareHours = DEFAULT_COMPARE_HOURS;
  let healthUrl = DEFAULT_HEALTH_URL;
  let maxRegistryAgeSec = DEFAULT_MAX_REGISTRY_AGE_SEC;
  let supabaseWorkdir = null;
  let dbUrlEnv = null;
  let json = false;
  let strictLatency = false;
  let exploitSplitAt = null;
  let strictExploit = false;
  let strictRecords = false;
  let help = false;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--help' || arg === '-h') {
      help = true;
    } else if (arg === '--json') {
      json = true;
    } else if (arg === '--strict-latency') {
      strictLatency = true;
    } else if (arg === '--strict-exploit') {
      strictExploit = true;
    } else if (arg === '--strict-records') {
      strictRecords = true;
    } else if (arg === '--exploit-split-at') {
      const next = args[++i];
      if (!next)
        throw new Error('--exploit-split-at requires an ISO instant such as 2026-11-24T04:00:00Z');
      exploitSplitAt = validateExploitSplitAt(next);
    } else if (arg.startsWith('--exploit-split-at=')) {
      exploitSplitAt = validateExploitSplitAt(arg.slice('--exploit-split-at='.length));
    } else if (arg === '--expect-sha') {
      const next = args[++i];
      if (!next) throw new Error('--expect-sha requires a commit SHA argument');
      expectShas.push(validateHexSha(next, '--expect-sha'));
    } else if (arg.startsWith('--expect-sha=')) {
      expectShas.push(validateHexSha(arg.slice('--expect-sha='.length), '--expect-sha'));
    } else if (arg === '--compare-hours') {
      const next = args[++i];
      if (next === undefined) throw new Error('--compare-hours requires a numeric argument');
      compareHours = validateCompareHours(next);
    } else if (arg.startsWith('--compare-hours=')) {
      compareHours = validateCompareHours(arg.slice('--compare-hours='.length));
    } else if (arg === '--health-url') {
      const next = args[++i];
      if (!next) throw new Error('--health-url requires a URL argument');
      healthUrl = next;
    } else if (arg.startsWith('--health-url=')) {
      healthUrl = arg.slice('--health-url='.length);
    } else if (arg === '--max-registry-age-sec') {
      const next = Number(args[++i]);
      if (!Number.isFinite(next) || next <= 0) {
        throw new Error('--max-registry-age-sec must be a positive number');
      }
      maxRegistryAgeSec = next;
    } else if (arg.startsWith('--max-registry-age-sec=')) {
      const next = Number(arg.slice('--max-registry-age-sec='.length));
      if (!Number.isFinite(next) || next <= 0) {
        throw new Error('--max-registry-age-sec must be a positive number');
      }
      maxRegistryAgeSec = next;
    } else if (arg === '--db-url-env') {
      const next = args[++i];
      if (!next || !/^[A-Z_][A-Z0-9_]*$/.test(next)) {
        throw new Error(
          '--db-url-env requires the NAME of an environment variable holding a database URL'
        );
      }
      dbUrlEnv = next;
    } else if (arg === '--supabase-workdir') {
      const next = args[++i];
      if (!next) throw new Error('--supabase-workdir requires a path argument');
      supabaseWorkdir = next;
    } else if (arg.startsWith('--supabase-workdir=')) {
      supabaseWorkdir = arg.slice('--supabase-workdir='.length);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  return {
    expectShas,
    compareHours,
    healthUrl,
    maxRegistryAgeSec,
    supabaseWorkdir,
    dbUrlEnv,
    json,
    strictLatency,
    exploitSplitAt,
    strictExploit,
    strictRecords,
    help,
  };
}

/** Hours of hands before the split that the optional Horse exploit report compares against. */
export const EXPLOIT_BEFORE_HOURS = 24;

/**
 * The BEFORE window is history: once the split has happened it can never gain a hand. A decisive cell that is
 * short there (2026-12-16: 22 of the 50 PLO5 tournament heads-up river decisions in the 24 h before the cutover)
 * was short for ever, and every re-run said "run again at +3 h". When the 24 h BEFORE window is short, the audit
 * reads it once more over this many hours instead, so the comparison has a baseline that can fill.
 */
export const EXPLOIT_BEFORE_MAX_HOURS = 7 * 24;

/**
 * The AFTER window grows only while the audit is re-run, and the cutover after the next one replaces the build it
 * judges. It is read up to this many hours after the split; from then on it is closed, and a cell still short is
 * the final outcome "insufficient sample by <split + this>", never an open-ended "too few, run again".
 */
export const EXPLOIT_AFTER_DEADLINE_HOURS = 24;

/** The decisions a decisive cell needs in each window (the exploit report's MIN_N). Never lowered to get a verdict. */
export { EXPLOIT_MIN_DECISIONS };

/** One instant as ISO UTC plus its America/Chicago wall time, the way the owner reads times. */
export function chicagoStamp(ms) {
  const iso = new Date(ms).toISOString();
  const local = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Chicago',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
    timeZoneName: 'short',
  }).format(new Date(ms));
  return `${iso} (${local})`;
}

/** The exploit windows for one split: BEFORE (24 h, or EXPLOIT_BEFORE_MAX_HOURS when widened) and AFTER (to now, capped). */
export function exploitWindows(splitMs, nowMs, { widened = false } = {}) {
  const deadlineMs = splitMs + EXPLOIT_AFTER_DEADLINE_HOURS * 3_600_000;
  const beforeHours = widened ? EXPLOIT_BEFORE_MAX_HOURS : EXPLOIT_BEFORE_HOURS;
  return {
    splitAt: new Date(splitMs).toISOString(),
    since: new Date(splitMs - beforeHours * 3_600_000).toISOString(),
    until: new Date(Math.min(nowMs, deadlineMs)).toISOString(),
    deadline: new Date(deadlineMs).toISOString(),
    closed: nowMs >= deadlineMs,
    beforeHours,
  };
}

/** An ISO instant with an explicit zone (the exploit report refuses anything else). */
export function validateExploitSplitAt(raw) {
  const text = String(raw ?? '').trim();
  if (
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,6})?)?(Z|[+-]\d{2}:?\d{2})$/.test(text) ||
    !Number.isFinite(Date.parse(text))
  ) {
    throw new Error(
      '--exploit-split-at must be an ISO instant with a zone, such as 2026-11-24T04:00:00Z'
    );
  }
  return text;
}

/**
 * Optional step 7: scripts/ops/horse-exploit-report.mjs --split-at <cutover> --gate, read-only.
 * Non-blocking by default: a finding (exit 1) is a warning, too few hands (exit 2) and a failed
 * read are `unknown`. With --strict-exploit a finding or a failed read fails the audit; too few
 * hands stays `unknown` (it is no answer either way).
 */
export function evaluateExploitReport(
  result,
  {
    strict = false,
    splitAt,
    since,
    until,
    deadline = null,
    closed = false,
    beforeHours = null,
  } = {}
) {
  const exitCode = result?.exitCode ?? null;
  const gateLine = result?.gateLine ?? null;
  const thin = Array.isArray(result?.thin) ? result.thin : [];
  const details = {
    splitAt,
    since,
    until,
    deadline,
    beforeHours,
    exitCode,
    gateLine,
    thin,
    findings: result?.findings ?? [],
    outcome: null,
    outcomeLine: null,
  };
  const base = { name: 'horse_exploit_report', failures: [], warnings: [], details };
  const finish = (status, outcome, outcomeLine, list = []) => {
    details.outcome = outcome;
    details.outcomeLine = outcomeLine;
    if (status === 'fail') return { ...base, status, failures: list };
    return { ...base, status, warnings: list };
  };
  if (exitCode === 0) return finish('pass', 'pass', 'OUTCOME: pass');
  if (exitCode === 1) {
    const msg = `the Horse exploit gate fired after ${splitAt} (a shown-air regression or a large theoretical jump at the change): rollback trigger (${gateLine ?? 'see the report'})`;
    return finish(
      strict ? 'fail' : 'warn',
      'finding',
      `OUTCOME: finding (${strict ? 'fail' : 'warning'})`,
      [msg]
    );
  }
  if (exitCode === 2) {
    // Three distinct answers, never one open-ended "too few" (CLAUDE.md 10.86 rule 1). The 50 needed stays 50.
    const short = thin.length
      ? thin
          .slice(0, 6)
          .map(
            (t) =>
              `${t.game} ${t.mode} heads-up ${t.street} ${t.window === 1 ? 'before' : 'after'} ${t.n}/${t.needed ?? EXPLOIT_MIN_DECISIONS}`
          )
          .join('; ') + (thin.length > 6 ? '; ...' : '')
      : (gateLine ?? 'exit 2');
    const by = deadline ? chicagoStamp(Date.parse(deadline)) : null;
    if (closed && by) {
      return finish('warn', 'insufficient_sample', `OUTCOME: insufficient sample by ${by}`, [
        `insufficient sample by ${by}: the windows closed short of ${EXPLOIT_MIN_DECISIONS} decisions per decisive cell (${short}); no verdict for the change at ${splitAt}`,
      ]);
    }
    return finish(
      'unknown',
      'pending',
      `OUTCOME: pending, complete by ${by ?? 'unknown deadline'}`,
      [
        `too few Horse decisions so far to judge the change at ${splitAt} (${short}); the after window closes ${by ?? 'at an unknown time'}, then the outcome is final`,
      ]
    );
  }
  const msg = `horse-exploit-report did not answer (exit ${exitCode ?? 'none'}${result?.error ? `: ${result.error}` : ''})`;
  return finish(
    strict ? 'fail' : 'unknown',
    'unread',
    'OUTCOME: could not tell (the report did not answer)',
    [msg]
  );
}

/**
 * Check: the committed switch snapshot (docs/horse-option-switch-state.json in this checkout) holds the rows
 * production holds. A write made through a private wrapper opens no records PR, so the snapshot went stale
 * three times on 2026-11-24..26 (audits #197/#198, #199/#200) and was only noticed when someone happened to run
 * `horse-option-switch.mjs records --dry-run`. The audit already reads the switch table after every cutover, so
 * it says so here. A row in shadow is a watch in progress and is reported as such. Drift never fails the audit
 * unless --strict-records: the engine is not affected by it, the records are.
 */
export function evaluateSwitchRecords({ committedText, liveRows, strict = false } = {}) {
  const base = { name: 'switch_records', failures: [], warnings: [] };
  let committed;
  try {
    committed = JSON.parse(String(committedText ?? ''));
  } catch {
    committed = null;
  }
  if (!committed || typeof committed !== 'object' || !committed.rows) {
    return {
      ...base,
      status: 'unknown',
      warnings: [`${SWITCH_STATE_FILE} could not be read in this checkout`],
      details: null,
    };
  }
  const live = snapshotFromRows(liveRows, null);
  const strip = (s) => formatSwitchStateSnapshot({ ...s, asOfUtc: null });
  const differing = [];
  for (const option of new Set([...Object.keys(committed.rows), ...Object.keys(live.rows)])) {
    const c = committed.rows[option]?.state ?? 'default';
    const l = live.rows[option]?.state ?? 'default';
    if (c !== l) differing.push({ option, committed: c, live: l });
  }
  differing.sort((x, y) => x.option.localeCompare(y.option));
  const inShadow = Object.entries(live.rows)
    .filter(([, r]) => r.state === 'shadow' || r.state === 'on_shadow')
    .map(([option]) => option)
    .sort();
  const details = {
    committedAuditMax: committed.auditMax ?? null,
    liveAuditMax: live.auditMax,
    differing,
    inShadow,
  };
  if (strip(committed) === strip(live)) return { ...base, status: 'pass', details };
  const msg =
    `${SWITCH_STATE_FILE} holds audit max ${details.committedAuditMax ?? '?'}, production ${details.liveAuditMax ?? '?'}` +
    (differing.length > 0
      ? `; rows differ: ${differing.map((d) => `${d.option} ${d.committed} -> ${d.live}`).join(', ')}`
      : '; the states agree, an audit id or time differs') +
    (inShadow.length > 0
      ? ` (${inShadow.join(', ')} in shadow: a watch in progress, record it when it settles)`
      : '') +
    '. Run: node scripts/ops/horse-option-switch.mjs records';
  return strict
    ? { ...base, status: 'fail', failures: [msg], details }
    : { ...base, status: 'warn', warnings: [msg], details };
}

export const STORED_TRAILS_FILE = 'docs/horse-later-rule-stored-trails.json';
export const STORED_TRAILS_MAX_AGE_DAYS = 14;

/**
 * Pure. The stored trails that the order-of-prices law checks its verdicts against must be recent: a rule added or
 * changed since they were counted is not checked by data. The age is asked here and not in a law, because a law that
 * reads the clock turns every branch red on one day.
 */
export function evaluateStoredTrailsAge(text, nowMs) {
  const base = { name: 'horse_stored_trails_age', failures: [], warnings: [] };
  let to = Number.NaN;
  try {
    to = Date.parse(JSON.parse(String(text ?? '')).to);
  } catch {
    /* unreadable: said below */
  }
  if (!Number.isFinite(to))
    return {
      ...base,
      status: 'fail',
      failures: [`${STORED_TRAILS_FILE} is missing or holds no end date`],
      details: null,
    };
  const ageDays = Math.floor((nowMs - to) / 86_400_000);
  const details = { to: new Date(to).toISOString(), ageDays };
  if (ageDays <= STORED_TRAILS_MAX_AGE_DAYS) return { ...base, status: 'pass', details };
  return {
    ...base,
    status: 'fail',
    failures: [
      `${STORED_TRAILS_FILE} ends ${ageDays} days ago (limit ${STORED_TRAILS_MAX_AGE_DAYS}). Count newer records: node scripts/ops/horse-later-rule-trails.mjs`,
    ],
    details,
  };
}

/**
 * Pure. One read-only audit query as psql runs it against a database URL: the rows come back as one JSON array,
 * the shape `supabase db query -o json` gives. The inner query is checked by assertReadOnlySql first, and the
 * caller runs it with default_transaction_read_only=on, so a URL with write rights still cannot write.
 */
export function buildPsqlJsonSql(sql) {
  const inner = assertReadOnlySql(sql).trim();
  return assertReadOnlySql(`SELECT coalesce(json_agg(q), '[]'::json) FROM (${inner}) q`);
}

export function resolveLinkedSupabaseWorkdir({
  cwd = process.cwd(),
  gitCommonDirRunner,
  pathExists = existsSync,
} = {}) {
  const localRef = path.join(cwd, 'supabase', '.temp', 'project-ref');
  if (pathExists(localRef)) {
    return cwd;
  }
  if (typeof gitCommonDirRunner === 'function') {
    const rawCommon = String(gitCommonDirRunner(cwd) ?? '').trim();
    if (rawCommon) {
      const resolvedCommon = path.isAbsolute(rawCommon) ? rawCommon : path.resolve(cwd, rawCommon);
      const primaryCheckout = path.dirname(resolvedCommon);
      if (pathExists(path.join(primaryCheckout, 'supabase', '.temp', 'project-ref'))) {
        return primaryCheckout;
      }
      return primaryCheckout;
    }
  }
  return cwd;
}

export function parseSupabaseJsonOutput(raw) {
  const text = String(raw ?? '').trim();
  if (!text) {
    throw new Error('Supabase query returned empty output');
  }
  const tryParse = (candidate) => {
    try {
      return JSON.parse(candidate);
    } catch {
      return undefined;
    }
  };

  let parsed = tryParse(text);
  if (parsed === undefined) {
    // Supabase CLI occasionally writes notices around JSON; recover outermost array/object.
    const firstBracket = text.indexOf('[');
    const lastBracket = text.lastIndexOf(']');
    if (firstBracket >= 0 && lastBracket > firstBracket) {
      parsed = tryParse(text.slice(firstBracket, lastBracket + 1));
    }
  }
  if (parsed === undefined) {
    const firstBrace = text.indexOf('{');
    const lastBrace = text.lastIndexOf('}');
    if (firstBrace >= 0 && lastBrace > firstBrace) {
      parsed = tryParse(text.slice(firstBrace, lastBrace + 1));
    }
  }
  if (parsed === undefined) {
    throw new Error(`Failed to parse Supabase JSON output: ${text.slice(0, 200)}`);
  }
  if (Array.isArray(parsed)) return parsed;
  if (parsed && Array.isArray(parsed.rows)) return parsed.rows;
  if (parsed && Array.isArray(parsed.data)) return parsed.data;
  if (parsed && typeof parsed === 'object') return [parsed];
  throw new Error('Unexpected JSON shape from Supabase query output');
}

export function buildServingRegistrySql() {
  return assertReadOnlySql(`
SELECT
  release_sha,
  registry_digest,
  first_seen_at,
  seen_at,
  EXTRACT(EPOCH FROM (now() - seen_at))::double precision AS age_sec
FROM public.ca_horse_option_registry_serving
ORDER BY seen_at DESC
LIMIT 5
`);
}

export function buildResetTrapsSql() {
  return assertReadOnlySql(`
SELECT
  option,
  state,
  updated_by,
  updated_at,
  public.fn_ca_horse_option_registry_refusal(option, state) AS refusal
FROM public.ca_horse_style_switch
ORDER BY option ASC
`);
}

/**
 * Pure. The instant after which an alarm is this audit's to report, as a validated ISO string, or null.
 *
 * AN ALARM IS REPORTED ONCE, NOT ALL DAY (2026-12-13). public.horse_brain_telemetry counts each alarm per UTC day,
 * with updated_at the time of its last fire. On 2026-12-13 Supabase restarted the database at 04:29 Chicago (a fast
 * shutdown, about three minutes down); the engine could not read its option switches 16 times and said so. That is
 * the alarm working. But every receipt for the rest of the day (07:00, 10:00, 13:00) counted the same 16 fires and
 * read OVERALL FAIL for releases that went live after it, so a reader learned to ignore the line. A receipt now
 * reports the alarms whose last fire is after the previous receipt on the cutover log: each fire is reported by the
 * first receipt after it, and only that one. With no previous receipt it reads the whole window as before.
 */
export function validateAlarmsSince(since) {
  if (since === null || since === undefined || since === '') return null;
  const text = String(since);
  if (
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/.test(text) ||
    Number.isNaN(Date.parse(text))
  )
    throw new Error(
      `alarmsSince must be an ISO UTC instant such as 2026-12-13T13:30:01Z, got ${text}`
    );
  return new Date(Date.parse(text)).toISOString();
}

/**
 * COUNTERS THAT MUST READ 0 ONCE THEIR REPAIR IS ON (2026-12-28, PLO/NLH lane worker gate3). Each counts a fault the
 * Horse brain can see itself make; while its options are off the count is the size of the fault, once ALL of them are on
 * any later fire is the fault coming back. opponent_read_price_changed_by_later_rule_seen is NOT here: its keepers cover one
 * rule, and HorseStepOrder.ts still lists open and unexamined rules it rightly counts. The audit reads the switch rows, so nobody has to remember to arm a line.
 */
export const MUST_READ_ZERO_ONCE_ON = Object.freeze([
  Object.freeze({
    feature: 'opponent_read_credible_but_withheld_seen',
    options: Object.freeze(['opponentReadIsNotWithheldOnAHandCount']),
  }),
]);

/** Pure. The SQL test of the list above for a row `t` of horse_brain_telemetry: its last fire is after every switch-on. */
function mustReadZeroSql() {
  return MUST_READ_ZERO_ONCE_ON.map(
    ({ feature, options }) => `(
    t.feature = '${feature}'
    AND (
      SELECT count(*) = ${options.length} AND max(s.updated_at) < t.updated_at
      FROM public.ca_horse_style_switch s
      WHERE s.state = 'on' AND s.option IN (${options.map((o) => `'${o}'`).join(', ')})
    )
  )`
  ).join('\n  OR ');
}

export function buildConfigAlarmsSql(compareHours, alarmsSince = null) {
  const hours = validateCompareHours(compareHours);
  const secs = Math.max(1, Math.round(hours * 3600));
  const since = validateAlarmsSince(alarmsSince);
  if (since)
    return assertReadOnlySql(`
SELECT
  day::text AS day,
  feature,
  fires,
  updated_at
FROM public.horse_brain_telemetry t
WHERE (feature LIKE 'option_switch_config_%' OR ${mustReadZeroSql()})
  AND fires > 0
  AND updated_at > '${since}'::timestamptz
ORDER BY updated_at DESC, feature ASC
LIMIT 50
`);
  return assertReadOnlySql(`
SELECT
  day::text AS day,
  feature,
  fires,
  updated_at
FROM public.horse_brain_telemetry t
WHERE (feature LIKE 'option_switch_config_%' OR ${mustReadZeroSql()})
  AND fires > 0
  AND (
    updated_at >= now() - make_interval(secs => ${secs})
    OR day >= (now() AT TIME ZONE 'UTC')::date
  )
ORDER BY updated_at DESC, feature ASC
LIMIT 50
`);
}

export function buildFlushReceiptLatencySql(releaseSha, compareHours) {
  const hours = validateCompareHours(compareHours);
  const secs = Math.max(1, Math.round(hours * 3600));
  const releaseFilter = releaseSha
    ? `AND r.source_release = '${validateHexSha(releaseSha, 'releaseSha')}'`
    : '';
  return assertReadOnlySql(`
WITH expanded AS (
  SELECT
    elem->>'scope' AS scope,
    (elem->>'samples')::bigint AS samples,
    (elem->>'totalMs')::double precision AS total_ms,
    (elem->>'maxMs')::double precision AS max_ms,
    COALESCE((elem->'buckets'->>8)::bigint, 0) + COALESCE((elem->'buckets'->>9)::bigint, 0) AS over100
  FROM public.horse_brain_flush_receipts r,
       LATERAL jsonb_array_elements(r.latency) elem
  WHERE r.collected_at >= now() - make_interval(secs => ${secs})
    ${releaseFilter}
    AND jsonb_typeof(r.latency) = 'array'
)
SELECT
  scope,
  sum(samples)::bigint AS samples,
  (sum(total_ms) / NULLIF(sum(samples), 0))::double precision AS avg_ms,
  max(max_ms)::double precision AS max_ms,
  sum(over100)::bigint AS over100
FROM expanded
GROUP BY scope
ORDER BY sum(over100) DESC, sum(samples) DESC
LIMIT 40
`);
}

export function buildDailyDecisionLatencySql() {
  return assertReadOnlySql(`
SELECT
  scope,
  samples::bigint AS samples,
  (total_ms / NULLIF(samples, 0))::double precision AS avg_ms,
  max_ms::double precision AS max_ms,
  (COALESCE(buckets[9], 0) + COALESCE(buckets[10], 0))::bigint AS over100
FROM public.horse_decision_latency
WHERE day >= (now() AT TIME ZONE 'UTC')::date
ORDER BY (COALESCE(buckets[9], 0) + COALESCE(buckets[10], 0)) DESC, samples DESC
LIMIT 40
`);
}

export function shaMatches(candidate, target) {
  if (typeof candidate !== 'string' || typeof target !== 'string') return false;
  const a = candidate.trim().toLowerCase();
  const b = target.trim().toLowerCase();
  if (!a || !b) return false;
  return a === b || a.startsWith(b) || b.startsWith(a);
}

export function evaluateLiveHealth(health, httpStatus = 200, { strictLatency = false } = {}) {
  const failures = [];
  const warnings = [];
  if (httpStatus !== 200) {
    failures.push(`HTTP status ${httpStatus} (expected 200)`);
  }
  if (!health || typeof health !== 'object' || Array.isArray(health)) {
    return {
      name: 'live_health',
      status: 'fail',
      releaseSha: null,
      failures: [...failures, 'health body is not a JSON object'],
      warnings,
      details: null,
    };
  }

  const rawSha =
    typeof health.releaseSha === 'string' ? health.releaseSha.trim().toLowerCase() : '';
  const releaseSha = HEX_SHA_RE.test(rawSha) ? rawSha : null;
  if (!releaseSha) {
    failures.push(`releaseSha missing or invalid (${String(health.releaseSha)})`);
  }
  if (health.liveness !== 'ok') {
    failures.push(`liveness=${String(health.liveness)} (expected ok)`);
  }
  if (health.settlementStatus !== 'ok') {
    failures.push(`settlementStatus=${String(health.settlementStatus)} (expected ok)`);
  }
  if (health.stalledTableCount !== 0) {
    failures.push(`stalledTableCount=${String(health.stalledTableCount)} (expected 0)`);
  }
  const maintenancePhase = health.maintenance?.phase ?? null;
  if (maintenancePhase !== 'idle') {
    failures.push(`maintenance.phase=${String(maintenancePhase)} (expected idle)`);
  }

  const resumeWaves =
    health.maintenance && 'resumeWaves' in health.maintenance
      ? health.maintenance.resumeWaves
      : (health.resumeWaves ?? null);
  let resumeWavesComplete = true;
  if (resumeWaves !== null && resumeWaves !== undefined) {
    if (typeof resumeWaves !== 'object' || Array.isArray(resumeWaves)) {
      resumeWavesComplete = false;
      failures.push('resumeWaves is malformed');
    } else {
      const total = Number(resumeWaves.total);
      const done = Number(resumeWaves.done);
      const finishedAt = resumeWaves.finishedAt ?? null;
      const tables = resumeWaves.tables != null ? Number(resumeWaves.tables) : null;
      const tablesResumed =
        resumeWaves.tablesResumed != null ? Number(resumeWaves.tablesResumed) : null;
      if (!Number.isFinite(total) || !Number.isFinite(done) || done < total) {
        resumeWavesComplete = false;
        failures.push(`resumeWaves incomplete (done=${done}/${total})`);
      }
      if (total > 0 && finishedAt === null) {
        resumeWavesComplete = false;
        failures.push('resumeWaves.finishedAt is null while total > 0');
      }
      if (
        tables !== null &&
        tablesResumed !== null &&
        Number.isFinite(tables) &&
        Number.isFinite(tablesResumed) &&
        tablesResumed < tables
      ) {
        resumeWavesComplete = false;
        failures.push(`resumeWaves tablesResumed=${tablesResumed}/${tables}`);
      }
    }
  }

  const lhd =
    health.liveHorseDecision &&
    typeof health.liveHorseDecision === 'object' &&
    !Array.isArray(health.liveHorseDecision)
      ? health.liveHorseDecision
      : null;
  let liveHorseDecisionDetails = null;
  if (lhd) {
    const phase = lhd.phase ?? null;
    const recoverableRequestErrors =
      typeof lhd.recoverableRequestErrors === 'number' &&
      Number.isFinite(lhd.recoverableRequestErrors)
        ? lhd.recoverableRequestErrors
        : null;
    const lastRecoverableRequestError =
      typeof lhd.lastRecoverableRequestError === 'string' && lhd.lastRecoverableRequestError.trim()
        ? lhd.lastRecoverableRequestError.trim()
        : null;
    const expiredJobs =
      typeof lhd.expiredJobs === 'number' && Number.isFinite(lhd.expiredJobs)
        ? lhd.expiredJobs
        : null;

    if (phase !== null && phase !== 'ready') {
      failures.push(`liveHorseDecision.phase=${String(phase)} (expected ready)`);
    }
    if (recoverableRequestErrors !== null && recoverableRequestErrors > 0) {
      const errDetail = lastRecoverableRequestError
        ? ` (lastRecoverableRequestError=${lastRecoverableRequestError})`
        : '';
      failures.push(
        `liveHorseDecision.recoverableRequestErrors=${recoverableRequestErrors}${errDetail}`
      );
    }
    if (expiredJobs !== null && expiredJobs > 0) {
      warnings.push(`liveHorseDecision.expiredJobs=${expiredJobs}`);
    }

    liveHorseDecisionDetails = {
      phase,
      recoverableRequestErrors,
      lastRecoverableRequestError,
      expiredJobs,
    };
  }

  const liveHealthLatency = health.horseDecisionLatency ?? null;
  if (liveHealthLatency && liveHealthLatency.starvationAlert === true) {
    const latencyMsg =
      `live /health horseDecisionLatency.starvationAlert=true` +
      ` (>100ms=${liveHealthLatency.over100msCount ?? '?'}/${liveHealthLatency.totalDecisions ?? '?'},` +
      ` ${liveHealthLatency.over100msPct ?? '?'}%, max=${liveHealthLatency.maxMs ?? '?'}ms` +
      `${liveHealthLatency.topHotNode ? `, topHotNode=${liveHealthLatency.topHotNode}` : ''})`;
    warnings.push(latencyMsg);
    if (strictLatency) {
      failures.push(latencyMsg);
    }
  }

  const rawGap =
    health.nextHandGap &&
    typeof health.nextHandGap === 'object' &&
    !Array.isArray(health.nextHandGap)
      ? health.nextHandGap
      : null;
  let nextHandGapDetails = null;
  if (rawGap) {
    const samples = Number(rawGap.samples ?? 0);
    const restMs = Number(rawGap.restMs);
    const slackMs = Number(rawGap.slackMs);
    const p50Ms = rawGap.p50Ms != null ? Number(rawGap.p50Ms) : null;
    const p90Ms = rawGap.p90Ms != null ? Number(rawGap.p90Ms) : null;
    const maxMs = rawGap.maxMs != null ? Number(rawGap.maxMs) : null;
    const over = Number(rawGap.over ?? 0);
    const overPct =
      Number.isFinite(samples) && samples > 0 && Number.isFinite(over)
        ? Number(((over / samples) * 100).toFixed(2))
        : 0;
    const budgetMs = Number.isFinite(restMs) && Number.isFinite(slackMs) ? restMs + slackMs : null;
    nextHandGapDetails = {
      samples: Number.isFinite(samples) ? samples : 0,
      restMs: Number.isFinite(restMs) ? restMs : null,
      slackMs: Number.isFinite(slackMs) ? slackMs : null,
      budgetMs,
      p50Ms: p50Ms !== null && Number.isFinite(p50Ms) ? p50Ms : null,
      p90Ms: p90Ms !== null && Number.isFinite(p90Ms) ? p90Ms : null,
      maxMs: maxMs !== null && Number.isFinite(maxMs) ? maxMs : null,
      over: Number.isFinite(over) ? over : 0,
      overPct,
    };
    if (nextHandGapDetails.samples >= 20) {
      if (
        nextHandGapDetails.p90Ms !== null &&
        nextHandGapDetails.budgetMs !== null &&
        nextHandGapDetails.p90Ms > nextHandGapDetails.budgetMs
      ) {
        const msg =
          `live /health nextHandGap p90=${nextHandGapDetails.p90Ms}ms exceeds budget ${nextHandGapDetails.budgetMs}ms` +
          ` (samples=${nextHandGapDetails.samples}, over=${nextHandGapDetails.over}, max=${nextHandGapDetails.maxMs ?? '?'}ms)`;
        warnings.push(msg);
        if (strictLatency) failures.push(msg);
      }
      if (nextHandGapDetails.overPct > 5) {
        const msg =
          `live /health nextHandGap over-budget rate ${nextHandGapDetails.overPct}% exceeds 5%` +
          ` (${nextHandGapDetails.over}/${nextHandGapDetails.samples}, p90=${nextHandGapDetails.p90Ms ?? '?'}ms)`;
        warnings.push(msg);
        if (strictLatency) failures.push(msg);
      }
    }
  }

  const rawBulkhead =
    health.eventDbBulkhead &&
    typeof health.eventDbBulkhead === 'object' &&
    !Array.isArray(health.eventDbBulkhead)
      ? health.eventDbBulkhead
      : null;
  let eventDbBulkheadDetails = null;
  if (rawBulkhead) {
    const events = Array.isArray(rawBulkhead.events) ? rawBulkhead.events : [];
    const parkTimeoutsTotal = Number(rawBulkhead.parkTimeoutsTotal ?? 0);
    const refusedFullTotal = Number(rawBulkhead.refusedFullTotal ?? 0);
    const parkedTotal = Number(rawBulkhead.parkedTotal ?? 0);
    const totalInFlight = Number(rawBulkhead.totalInFlight ?? 0);
    let throttledEvents = 0;
    let idleThrottledEvents = 0;
    // The full per-event bound is the engine's own (a fraction of the PostgREST pool since 2026-12-13);
    // 24 is only the bound of engines that do not report it.
    const reportedMax = Number(rawBulkhead.maxPerEvent);
    const fullBound = Number.isFinite(reportedMax) && reportedMax > 0 ? reportedMax : 24;
    for (const ev of events) {
      const limit = Number(ev?.limit);
      if (Number.isFinite(limit) && limit < fullBound) {
        throttledEvents++;
        if (
          Number(ev?.inFlight ?? 0) === 0 &&
          Number(ev?.cooling ?? 0) === 0 &&
          Number(ev?.parked ?? 0) === 0
        ) {
          idleThrottledEvents++;
        }
      }
    }
    eventDbBulkheadDetails = {
      open: Boolean(rawBulkhead.open),
      totalInFlight: Number.isFinite(totalInFlight) ? totalInFlight : 0,
      parkedTotal: Number.isFinite(parkedTotal) ? parkedTotal : 0,
      parkTimeoutsTotal: Number.isFinite(parkTimeoutsTotal) ? parkTimeoutsTotal : 0,
      refusedFullTotal: Number.isFinite(refusedFullTotal) ? refusedFullTotal : 0,
      throttledEvents,
      idleThrottledEvents,
    };
    if (eventDbBulkheadDetails.parkTimeoutsTotal > 0) {
      const msg = `live /health eventDbBulkhead.parkTimeoutsTotal=${eventDbBulkheadDetails.parkTimeoutsTotal} (expected 0)`;
      warnings.push(msg);
      if (strictLatency) failures.push(msg);
    }
    if (eventDbBulkheadDetails.refusedFullTotal > 0) {
      const msg = `live /health eventDbBulkhead.refusedFullTotal=${eventDbBulkheadDetails.refusedFullTotal} (expected 0)`;
      warnings.push(msg);
      if (strictLatency) failures.push(msg);
    }
    if (eventDbBulkheadDetails.idleThrottledEvents > 0) {
      const msg =
        `live /health eventDbBulkhead has ${eventDbBulkheadDetails.idleThrottledEvents} idle throttled event(s)` +
        ` (throttled=${eventDbBulkheadDetails.throttledEvents}, parkedTotal=${eventDbBulkheadDetails.parkedTotal})`;
      warnings.push(msg);
      if (strictLatency) failures.push(msg);
    }
  }

  return {
    name: 'live_health',
    status: failures.length === 0 ? 'pass' : 'fail',
    releaseSha,
    failures,
    warnings,
    details: {
      httpStatus,
      releaseSha,
      liveness: health.liveness ?? null,
      settlementStatus: health.settlementStatus ?? null,
      stalledTableCount: health.stalledTableCount ?? null,
      maintenancePhase,
      resumeWaves,
      resumeWavesComplete,
      liveHorseDecision: liveHorseDecisionDetails,
      liveHealthLatency,
      nextHandGap: nextHandGapDetails,
      eventDbBulkhead: eventDbBulkheadDetails,
    },
  };
}

export function evaluateServingRegistry(
  rows,
  liveReleaseSha,
  maxAgeSec = DEFAULT_MAX_REGISTRY_AGE_SEC
) {
  const list = Array.isArray(rows) ? rows : [];
  const latest = list[0] ?? null;
  if (!liveReleaseSha) {
    return {
      name: 'serving_registry_freshness',
      status: 'fail',
      failures: ['cannot verify serving registry without a valid live releaseSha'],
      details: { liveReleaseSha: null, maxAgeSec, matchedRow: null, latestRow: latest },
    };
  }
  const matched =
    list.find(
      (r) =>
        String(r?.release_sha ?? '')
          .trim()
          .toLowerCase() === liveReleaseSha
    ) ??
    list.find((r) => shaMatches(r?.release_sha, liveReleaseSha)) ??
    null;

  const failures = [];
  if (!matched) {
    failures.push(
      `no row in ca_horse_option_registry_serving matches live releaseSha ${liveReleaseSha}` +
        (latest?.release_sha ? ` (latest serving is ${latest.release_sha})` : '')
    );
  } else {
    const ageSec = Number(matched.age_sec);
    if (!Number.isFinite(ageSec)) {
      failures.push(`serving registry age_sec is non-finite (${String(matched.age_sec)})`);
    } else if (ageSec < -60) {
      failures.push(`serving registry seen_at is in the future (${ageSec.toFixed(1)}s)`);
    } else if (ageSec > maxAgeSec) {
      failures.push(
        `serving registry for ${matched.release_sha} is stale (${ageSec.toFixed(1)}s > ${maxAgeSec}s)`
      );
    }
  }

  return {
    name: 'serving_registry_freshness',
    status: failures.length === 0 ? 'pass' : 'fail',
    failures,
    details: {
      liveReleaseSha,
      maxAgeSec,
      matchedRow: matched
        ? {
            releaseSha: matched.release_sha,
            registryDigest: matched.registry_digest ?? null,
            seenAt: matched.seen_at ?? null,
            ageSec: Number.isFinite(Number(matched.age_sec)) ? Number(matched.age_sec) : null,
          }
        : null,
      latestRow: latest
        ? {
            releaseSha: latest.release_sha,
            seenAt: latest.seen_at ?? null,
            ageSec: Number.isFinite(Number(latest.age_sec)) ? Number(latest.age_sec) : null,
          }
        : null,
    },
  };
}

export function evaluateResetTraps(rows) {
  const list = Array.isArray(rows) ? rows : [];
  const offendingRows = list
    .filter((row) => row && row.refusal !== null && row.refusal !== undefined)
    .map((row) => ({
      option: String(row.option ?? ''),
      state: String(row.state ?? ''),
      refusal: String(row.refusal),
      updatedBy: row.updated_by ?? null,
      updatedAt: row.updated_at ?? null,
    }));

  const failures =
    offendingRows.length > 0
      ? [
          `${offendingRows.length} reset trap(s) detected in ca_horse_style_switch: ` +
            offendingRows.map((r) => `${r.option}=${r.state} (${r.refusal})`).join(', '),
        ]
      : [];

  return {
    name: 'zero_reset_traps',
    status: failures.length === 0 ? 'pass' : 'fail',
    failures,
    details: {
      totalRows: list.length,
      offendingCount: offendingRows.length,
      offendingRows,
    },
  };
}

export function evaluateConfigAlarms(rows, compareHours, alarmsSince = null) {
  const list = Array.isArray(rows) ? rows : [];
  const alarms = list
    .filter((row) => row && Number(row.fires) > 0)
    .map((row) => ({
      day: row.day ?? null,
      feature: String(row.feature ?? ''),
      fires: Number(row.fires),
      updatedAt: row.updated_at ?? null,
    }));

  const tail = alarmsSince
    ? ` (last fire after the previous receipt, ${validateAlarmsSince(alarmsSince)})`
    : '';
  const listed = (some) =>
    some.map((a) => `${a.feature}=${a.fires} (${a.day ?? 'unknown'})`).join(', ') + tail;
  const back = new Set(MUST_READ_ZERO_ONCE_ON.map((m) => m.feature));
  const returned = alarms.filter((a) => back.has(a.feature));
  const config = alarms.filter((a) => !back.has(a.feature));
  const failures = [
    ...(config.length > 0
      ? [`${config.length} option_switch_config_* alarm(s) found: ${listed(config)}`]
      : []),
    ...(returned.length > 0
      ? [
          `${returned.length} counter(s) that must read 0 with their repair on fired again (docs/horse-root-causes.d, by option name): ${listed(returned)}`,
        ]
      : []),
  ];

  return {
    name: 'zero_config_alarms',
    status: failures.length === 0 ? 'pass' : 'fail',
    failures,
    details: {
      compareHours,
      alarmsSince: validateAlarmsSince(alarmsSince),
      alarmCount: alarms.length,
      alarms,
    },
  };
}

export function evaluateCommitAncestry(expectShas, releaseSha, isAncestorFn) {
  if (!Array.isArray(expectShas) || expectShas.length === 0) {
    return {
      name: 'commit_ancestry',
      status: 'pass',
      failures: [],
      details: {
        releaseSha: releaseSha ?? null,
        checkedCount: 0,
        results: [],
        note: 'no --expect-sha supplied',
      },
    };
  }
  if (!releaseSha) {
    return {
      name: 'commit_ancestry',
      status: 'fail',
      failures: ['cannot verify commit ancestry without a valid live releaseSha'],
      details: {
        releaseSha: null,
        checkedCount: expectShas.length,
        results: expectShas.map((sha) => ({
          sha,
          isAncestor: false,
          reason: 'missing_release_sha',
        })),
      },
    };
  }

  const results = [];
  const failures = [];
  for (const sha of expectShas) {
    const verdict = isAncestorFn(sha, releaseSha);
    const ok = Boolean(verdict && verdict.ok);
    results.push({
      sha,
      isAncestor: ok,
      reason: ok ? null : (verdict?.reason ?? 'not_ancestor'),
    });
    if (!ok) {
      failures.push(
        `commit ${sha} is NOT an ancestor of live releaseSha ${releaseSha}` +
          (verdict?.reason ? ` (${verdict.reason})` : '')
      );
    }
  }

  return {
    name: 'commit_ancestry',
    status: failures.length === 0 ? 'pass' : 'fail',
    failures,
    details: {
      releaseSha,
      checkedCount: expectShas.length,
      results,
    },
  };
}

function roundNum(val, decimals = 2) {
  const n = Number(val);
  if (!Number.isFinite(n)) return null;
  const factor = 10 ** decimals;
  return Math.round(n * factor) / factor;
}

export function summarizeLatencyRows(rows, { source, compareHours, strictLatency = false }) {
  const list = Array.isArray(rows) ? rows : [];
  if (list.length === 0) {
    return {
      name: 'latency_summary',
      status: 'unknown',
      failures: [],
      warnings: [],
      details: {
        source,
        compareHours,
        reason: 'no_latency_rows_in_window',
        starvationAlert: false,
        alertedScopes: [],
        topHotNode: null,
        scopes: [],
      },
    };
  }

  const scopes = list
    .filter((r) => r && typeof r.scope === 'string' && r.scope.trim() !== '')
    .map((r) => {
      const samples = Number(r.samples) || 0;
      const over100msCount = Number(r.over100) || 0;
      const over100msPct =
        samples > 0 ? Math.round((over100msCount / samples) * 100_000) / 1000 : 0;
      const starvationAlert =
        samples >= STARVATION_MIN_SAMPLES && over100msCount * 100 > samples * STARVATION_ALERT_PCT;
      return {
        scope: r.scope,
        samples,
        avgMs: roundNum(r.avg_ms, 2),
        maxMs: roundNum(r.max_ms, 2),
        over100msCount,
        over100msPct,
        starvationAlert,
      };
    });

  const hotNodes = scopes
    .filter((s) => s.scope.startsWith('phase15_node_') && s.over100msCount > 0)
    .sort((a, b) => b.over100msCount - a.over100msCount || (b.maxMs ?? 0) - (a.maxMs ?? 0));
  const topHotNode = hotNodes[0]?.scope ?? null;

  const alertedScopes = scopes
    .filter((s) => !s.scope.startsWith('phase15_node_') && s.starvationAlert)
    .map((s) => ({
      scope: s.scope,
      samples: s.samples,
      over100msCount: s.over100msCount,
      over100msPct: s.over100msPct,
      maxMs: s.maxMs,
    }));

  const starvationAlert = alertedScopes.length > 0;
  const warnings = starvationAlert
    ? [
        `>100 ms starvation threshold (>1.0% with >=100 samples) exceeded in: ` +
          alertedScopes
            .map(
              (a) =>
                `${a.scope} (${a.over100msPct}% = ${a.over100msCount}/${a.samples}, max ${a.maxMs}ms)`
            )
            .join(', ') +
          (topHotNode ? `; topHotNode=${topHotNode}` : ''),
      ]
    : [];

  const status = starvationAlert ? (strictLatency ? 'fail' : 'warn') : 'pass';
  return {
    name: 'latency_summary',
    status,
    failures: strictLatency && starvationAlert ? [...warnings] : [],
    warnings,
    details: {
      source,
      compareHours,
      starvationAlert,
      alertedScopes,
      topHotNode,
      scopes: scopes.slice(0, 15),
    },
  };
}

function isMissingSchemaError(err) {
  const msg = String(err?.message ?? err ?? '');
  return /\b(42P01|42703)\b/i.test(msg) || /does not exist/i.test(msg);
}

/**
 * The engine's own scheduled break (a two-minute last hand, then the countdown) runs every cycle, a
 * keep-serving cycle included. A sweep that started inside it read `last_hand` as a fault
 * (2026-12-27 00:59 CST). While the engine reports one of these phases, wait for it to end, re-reading
 * every 15 s for at most 8 minutes, then judge the last reading. A break that does not end inside that
 * still fails, so a stuck break is still reported.
 */
export const SCHEDULED_BREAK_PHASES = Object.freeze(['last_hand', 'counting_down']);
export const SCHEDULED_BREAK_WAIT_MS = 8 * 60_000;
export const SCHEDULED_BREAK_POLL_MS = 15_000;

export function isScheduledBreakPhase(body) {
  const phase = body && typeof body === 'object' ? body.maintenance?.phase : null;
  return SCHEDULED_BREAK_PHASES.includes(phase);
}

export async function readHealthAfterScheduledBreak(deps, healthUrl) {
  const now = () => (deps.now ? deps.now() : Date.now());
  const sleep = deps.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  const deadline = now() + SCHEDULED_BREAK_WAIT_MS;
  let res = await deps.fetchHealth(healthUrl);
  while (res.status === 200 && isScheduledBreakPhase(res.body) && now() < deadline) {
    await sleep(Math.min(SCHEDULED_BREAK_POLL_MS, Math.max(0, deadline - now())));
    res = await deps.fetchHealth(healthUrl);
  }
  return res;
}

export async function runPostCutoverAudit(options, deps) {
  const {
    expectShas = [],
    compareHours = DEFAULT_COMPARE_HOURS,
    healthUrl = DEFAULT_HEALTH_URL,
    maxRegistryAgeSec = DEFAULT_MAX_REGISTRY_AGE_SEC,
    strictLatency = false,
    exploitSplitAt = null,
    strictExploit = false,
    strictRecords = false,
    alarmsSince = null,
  } = options;
  validateCompareHours(compareHours);
  validateAlarmsSince(alarmsSince);
  const validatedExpectShas = expectShas.map((s) => validateHexSha(s, 'expectSha'));

  const auditedAt = (deps.now ? new Date(deps.now()) : new Date()).toISOString();

  // 1. Live /health check
  let liveHealthCheck;
  try {
    const res = await readHealthAfterScheduledBreak(deps, healthUrl);
    liveHealthCheck = evaluateLiveHealth(res.body, res.status, { strictLatency });
  } catch (err) {
    liveHealthCheck = {
      name: 'live_health',
      status: 'fail',
      releaseSha: null,
      failures: [
        `failed to fetch ${healthUrl}: ${err instanceof Error ? err.message : String(err)}`,
      ],
      details: null,
    };
  }
  const releaseSha = liveHealthCheck.releaseSha;

  const queryDb = async (sql) => {
    const safeSql = assertReadOnlySql(sql);
    return deps.querySupabase(safeSql);
  };

  // 2. Serving registry freshness
  let servingCheck;
  try {
    const rows = await queryDb(buildServingRegistrySql());
    servingCheck = evaluateServingRegistry(rows, releaseSha, maxRegistryAgeSec);
  } catch (err) {
    servingCheck = {
      name: 'serving_registry_freshness',
      status: 'fail',
      failures: [
        `failed to query ca_horse_option_registry_serving: ${err instanceof Error ? err.message : String(err)}`,
      ],
      details: null,
    };
  }

  // 3. Zero reset traps across ALL rows of ca_horse_style_switch
  let resetTrapsCheck;
  try {
    const rows = await queryDb(buildResetTrapsSql());
    resetTrapsCheck = evaluateResetTraps(rows);
  } catch (err) {
    resetTrapsCheck = {
      name: 'zero_reset_traps',
      status: 'fail',
      failures: [
        `failed to query ca_horse_style_switch reset traps: ${err instanceof Error ? err.message : String(err)}`,
      ],
      details: null,
    };
  }

  // 4. Zero config alarms in horse_brain_telemetry
  let configAlarmsCheck;
  try {
    const rows = await queryDb(buildConfigAlarmsSql(compareHours, alarmsSince));
    configAlarmsCheck = evaluateConfigAlarms(rows, compareHours, alarmsSince);
  } catch (err) {
    configAlarmsCheck = {
      name: 'zero_config_alarms',
      status: 'fail',
      failures: [
        `failed to query horse_brain_telemetry config alarms: ${err instanceof Error ? err.message : String(err)}`,
      ],
      details: null,
    };
  }

  // 5. Commit ancestry proof
  const ancestryCheck = evaluateCommitAncestry(validatedExpectShas, releaseSha, deps.isGitAncestor);

  // 6. Recent latency summary (gracefully degrades to explicit `unknown`, never fabricates)
  let latencyCheck;
  try {
    let rows = [];
    let source = 'horse_brain_flush_receipts';
    try {
      rows = await queryDb(buildFlushReceiptLatencySql(releaseSha, compareHours));
      if ((!Array.isArray(rows) || rows.length === 0) && releaseSha) {
        rows = await queryDb(buildFlushReceiptLatencySql(null, compareHours));
        source = 'horse_brain_flush_receipts_all_releases';
      }
    } catch (receiptErr) {
      if (!isMissingSchemaError(receiptErr)) {
        // Still attempt horse_decision_latency fallback before declaring unknown
      }
      rows = [];
    }

    if (!Array.isArray(rows) || rows.length === 0) {
      try {
        rows = await queryDb(buildDailyDecisionLatencySql());
        source = 'horse_decision_latency';
      } catch (dailyErr) {
        latencyCheck = {
          name: 'latency_summary',
          status: 'unknown',
          failures: [],
          warnings: [],
          details: {
            source: 'unavailable',
            compareHours,
            reason: isMissingSchemaError(dailyErr)
              ? 'latency_table_or_column_missing'
              : `latency_query_error: ${dailyErr instanceof Error ? dailyErr.message : String(dailyErr)}`,
            starvationAlert: false,
            alertedScopes: [],
            topHotNode: null,
            scopes: [],
          },
        };
      }
    }

    if (!latencyCheck) {
      latencyCheck = summarizeLatencyRows(rows, { source, compareHours, strictLatency });
    }
  } catch (err) {
    latencyCheck = {
      name: 'latency_summary',
      status: 'unknown',
      failures: [],
      warnings: [],
      details: {
        source: 'unavailable',
        compareHours,
        reason: `latency_query_error: ${err instanceof Error ? err.message : String(err)}`,
        starvationAlert: false,
        alertedScopes: [],
        topHotNode: null,
        scopes: [],
      },
    };
  }

  const checks = [
    liveHealthCheck,
    servingCheck,
    resetTrapsCheck,
    configAlarmsCheck,
    ancestryCheck,
    latencyCheck,
  ];

  // 7. Optional: Horse exploit report across the cutover (read-only, non-blocking unless strict)
  if (exploitSplitAt) {
    const splitMs = Date.parse(validateExploitSplitAt(exploitSplitAt));
    const nowMs = deps.now ? deps.now() : Date.now();
    let window = exploitWindows(splitMs, nowMs);
    const run = async (w) => {
      try {
        return await deps.runExploitReport({ splitAt: w.splitAt, since: w.since, until: w.until });
      } catch (err) {
        return { exitCode: null, error: err instanceof Error ? err.message : String(err) };
      }
    };
    let result;
    if (!(nowMs > splitMs)) {
      result = { exitCode: null, error: 'the split instant is not in the past' };
    } else if (typeof deps.runExploitReport !== 'function') {
      result = { exitCode: null, error: 'no exploit report runner' };
    } else {
      result = await run(window);
      // A short BEFORE window can never fill by waiting: read it once more over EXPLOIT_BEFORE_MAX_HOURS.
      if (result?.exitCode === 2 && (result.thin ?? []).some((t) => t.window === 1)) {
        const wide = exploitWindows(splitMs, nowMs, { widened: true });
        const second = await run(wide);
        if (second && second.exitCode !== null && second.exitCode !== undefined) {
          window = wide;
          result = second;
        }
      }
    }
    const { splitAt, since, until, deadline, closed, beforeHours } = window;
    checks.push(
      evaluateExploitReport(result, {
        strict: strictExploit,
        splitAt,
        since,
        until,
        deadline,
        closed,
        beforeHours,
      })
    );
  }
  // 8. The committed switch records against the live rows (only when the caller can read the committed file;
  // read-only, a warning unless strict)
  if (typeof deps.readCommittedSwitchState === 'function') {
    let recordsCheck;
    try {
      const committedText = deps.readCommittedSwitchState();
      const liveRows = await queryDb(buildSwitchStateSnapshotSql().trim().replace(/;$/, ''));
      recordsCheck = evaluateSwitchRecords({ committedText, liveRows, strict: strictRecords });
    } catch (err) {
      recordsCheck = {
        name: 'switch_records',
        status: 'unknown',
        failures: [],
        warnings: [
          `the switch records could not be compared: ${err instanceof Error ? err.message : String(err)}`,
        ],
        details: null,
      };
    }
    checks.push(recordsCheck);
  }
  // 9. The age of the stored trails behind the order-of-prices law (only when the caller can read the committed file)
  if (typeof deps.readStoredTrails === 'function') {
    let text = null;
    try {
      text = deps.readStoredTrails();
    } catch {
      text = null;
    }
    checks.push(evaluateStoredTrailsAge(text, Date.parse(auditedAt)));
  }
  const failedChecks = checks.filter((c) => c.status === 'fail');
  const overallStatus = failedChecks.length === 0 ? 'PASS' : 'FAIL';

  return {
    auditedAt,
    healthUrl,
    releaseSha,
    compareHours,
    overallStatus,
    passed: overallStatus === 'PASS',
    checks,
  };
}

export function formatAuditReportText(report) {
  const lines = [];
  lines.push(`=== Post-Cutover Audit (${report.auditedAt}) ===`);
  lines.push(`Target: ${report.healthUrl} | Live SHA: ${report.releaseSha ?? 'unknown'}`);
  lines.push('');

  for (const check of report.checks) {
    const tag = String(check.status ?? 'unknown')
      .toUpperCase()
      .padEnd(7);
    lines.push(`[${tag}] ${check.name}`);
    if (check.name === 'live_health' && check.details) {
      const d = check.details;
      const rw =
        d.resumeWaves == null
          ? 'none'
          : `${d.resumeWaves.done}/${d.resumeWaves.total} (tables ${d.resumeWaves.tablesResumed ?? '?'}/${d.resumeWaves.tables ?? '?'})`;
      lines.push(
        `          liveness=${d.liveness} settlement=${d.settlementStatus} stalled=${d.stalledTableCount} maintenance=${d.maintenancePhase} resumeWaves=${rw}`
      );
      if (d.liveHorseDecision) {
        const lhd = d.liveHorseDecision;
        lines.push(
          `          liveHorseDecision: phase=${lhd.phase ?? 'n/a'} recoverableRequestErrors=${lhd.recoverableRequestErrors ?? 'n/a'} expiredJobs=${lhd.expiredJobs ?? 'n/a'}${lhd.lastRecoverableRequestError ? ` lastError=${lhd.lastRecoverableRequestError}` : ''}`
        );
      }
      if (d.liveHealthLatency) {
        const hl = d.liveHealthLatency;
        lines.push(
          `          live /health 5m latency: total=${hl.totalDecisions} >100ms=${hl.over100msCount} (${hl.over100msPct}%) max=${hl.maxMs}ms topHotNode=${hl.topHotNode ?? 'none'} starvationAlert=${hl.starvationAlert}`
        );
      }
      if (d.nextHandGap) {
        const g = d.nextHandGap;
        lines.push(
          `          live /health nextHandGap: samples=${g.samples} p50=${g.p50Ms ?? '?'}ms p90=${g.p90Ms ?? '?'}ms max=${g.maxMs ?? '?'}ms over=${g.over} (${g.overPct}%) budget=${g.budgetMs ?? '?'}ms`
        );
      }
      if (d.eventDbBulkhead) {
        const b = d.eventDbBulkhead;
        lines.push(
          `          live /health eventDbBulkhead: inFlight=${b.totalInFlight} parkedTotal=${b.parkedTotal} timeouts=${b.parkTimeoutsTotal} refused=${b.refusedFullTotal} throttled=${b.throttledEvents} (idle=${b.idleThrottledEvents})`
        );
      }
    } else if (check.name === 'serving_registry_freshness' && check.details?.matchedRow) {
      const m = check.details.matchedRow;
      lines.push(
        `          release=${m.releaseSha} age=${m.ageSec != null ? `${m.ageSec.toFixed(1)}s` : 'unknown'} (limit <=${check.details.maxAgeSec}s) seen_at=${m.seenAt}`
      );
    } else if (check.name === 'zero_reset_traps' && check.details) {
      lines.push(
        `          rows=${check.details.totalRows} offending=${check.details.offendingCount}`
      );
    } else if (check.name === 'zero_config_alarms' && check.details) {
      lines.push(
        `          alarms=${check.details.alarmCount} (window=${check.details.compareHours}h + UTC today)`
      );
    } else if (check.name === 'commit_ancestry' && check.details) {
      if (check.details.checkedCount === 0) {
        lines.push(`          ${check.details.note}`);
      } else {
        for (const r of check.details.results) {
          lines.push(
            `          ${r.sha} -> ${r.isAncestor ? 'ANCESTOR' : `NOT ANCESTOR (${r.reason ?? 'unknown'})`}`
          );
        }
      }
    } else if (check.name === 'horse_exploit_report' && check.details) {
      const d = check.details;
      lines.push(
        `          split=${d.splitAt} window=${d.since}..${d.until} exit=${d.exitCode ?? 'none'}${d.gateLine ? ` ${d.gateLine}` : ''}`
      );
      if (d.outcomeLine) lines.push(`          ${d.outcomeLine}`);
      for (const f of (d.findings ?? []).slice(0, 3)) lines.push(`          - ${f}`);
    } else if (check.name === 'latency_summary' && check.details) {
      const d = check.details;
      if (check.status === 'unknown') {
        lines.push(`          status=unknown source=${d.source} reason=${d.reason ?? 'unknown'}`);
      } else {
        lines.push(
          `          source=${d.source} window=${d.compareHours}h starvationAlert=${d.starvationAlert} topHotNode=${d.topHotNode ?? 'none'}`
        );
        for (const s of (d.scopes ?? []).slice(0, 6)) {
          lines.push(
            `          - ${s.scope}: samples=${s.samples} avg=${s.avgMs}ms max=${s.maxMs}ms >100ms=${s.over100msCount} (${s.over100msPct}%)${s.starvationAlert ? ' [ALERT]' : ''}`
          );
        }
      }
    }
    for (const f of check.failures ?? []) {
      lines.push(`          FAIL: ${f}`);
    }
    for (const w of check.warnings ?? []) {
      lines.push(`          WARN: ${w}`);
    }
  }

  lines.push('');
  lines.push(`OVERALL: ${report.overallStatus}`);
  return lines.join('\n');
}

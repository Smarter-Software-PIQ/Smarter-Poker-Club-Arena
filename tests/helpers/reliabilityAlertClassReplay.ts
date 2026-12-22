/**
 * The Reliability Controller's alert classification, replayed from the
 * migration corpus with PostgreSQL `reliability_classify` semantics (ILIKE,
 * ordered by priority then id), and every alert the repo can emit.
 *
 * Shared by tests/every-emitted-alert-has-a-reliability-class.law.test.ts
 * (every alert has a class) and tests/every-alert-has-one-owning-lane.law.test.ts
 * (every class, so every alert, has exactly one owning lane). Moved here
 * unchanged on 2026-12-17 so both laws read the same replay.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { migrationCorpus } from './migrationCorpus';

export const ROOT = resolve(__dirname, '..', '..');
export const MONITORING_DIR = join(ROOT, 'infra', 'monitoring');
export const SIBLING_ALERT_CLASS_MIGRATIONS_DIR = join(
  ROOT,
  'docs',
  'reliability-controller',
  'sibling-migrations'
);

export function reliabilityAlertClassCorpus(): Array<{ name: string; sql: string }> {
  const byName = new Map<string, { name: string; sql: string }>();
  for (const mig of migrationCorpus()) {
    byName.set(mig.name, mig);
  }
  if (existsSync(SIBLING_ALERT_CLASS_MIGRATIONS_DIR)) {
    for (const file of readdirSync(SIBLING_ALERT_CLASS_MIGRATIONS_DIR).sort()) {
      if (!file.endsWith('.sql') || byName.has(file)) continue;
      byName.set(file, {
        name: file,
        sql: readFileSync(join(SIBLING_ALERT_CLASS_MIGRATIONS_DIR, file), 'utf8'),
      });
    }
  }
  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export interface ClassRule {
  id: number;
  priority: number;
  source_pattern: string;
  alertname_pattern: string;
  severity_pattern: string;
  job_pattern: string;
  incident_class: string;
  default_severity: string;
  escalate_immediately: boolean;
  is_incident: boolean;
}

export function ilikeMatch(value: string, pattern: string): boolean {
  const escaped = pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const regexStr = '^' + escaped.replace(/%/g, '.*').replace(/_/g, '.') + '$';
  return new RegExp(regexStr, 'is').test(value);
}

export function stripSqlComments(sql: string): string {
  let out = '';
  let inSingle = false;
  let i = 0;
  while (i < sql.length) {
    if (!inSingle && sql[i] === '-' && sql[i + 1] === '-') {
      while (i < sql.length && sql[i] !== '\n') i++;
      continue;
    }
    if (!inSingle && sql[i] === '/' && sql[i + 1] === '*') {
      i += 2;
      while (i < sql.length && !(sql[i] === '*' && sql[i + 1] === '/')) i++;
      i += 2;
      continue;
    }
    if (sql[i] === "'") {
      out += "'";
      i++;
      if (inSingle && sql[i] === "'") {
        out += "'";
        i++;
        continue;
      }
      inSingle = !inSingle;
      continue;
    }
    out += sql[i++];
  }
  return out;
}

/** Parse SQL single-quoted string literal, boolean, number, or null from a tuple. */
export function splitSqlArgs(tupleBody: string): string[] {
  const args: string[] = [];
  let cur = '';
  let inSingle = false;
  let depth = 0;
  for (let i = 0; i < tupleBody.length; i++) {
    const ch = tupleBody[i];
    if (inSingle) {
      cur += ch;
      if (ch === "'") {
        if (tupleBody[i + 1] === "'") {
          cur += "'";
          i++;
        } else {
          inSingle = false;
        }
      }
      continue;
    }
    if (ch === "'") {
      inSingle = true;
      cur += ch;
    } else if (ch === '(') {
      depth++;
      cur += ch;
    } else if (ch === ')') {
      depth--;
      cur += ch;
    } else if (ch === ',' && depth === 0) {
      args.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  if (cur.trim().length > 0) args.push(cur.trim());
  return args;
}

export function unquoteSql(token: string): string {
  const trimmed = token.trim();
  if (trimmed.startsWith("'") && trimmed.endsWith("'")) {
    return trimmed.slice(1, -1).replace(/''/g, "'");
  }
  return trimmed;
}

export function parseBool(token: string): boolean {
  return token.trim().toLowerCase() === 'true';
}

export function parseTuplesFromValues(valuesSql: string): string[][] {
  const tuples: string[][] = [];
  let i = 0;
  let inSingle = false;
  while (i < valuesSql.length) {
    const ch = valuesSql[i];
    if (inSingle) {
      if (ch === "'") {
        if (valuesSql[i + 1] === "'") i++;
        else inSingle = false;
      }
      i++;
      continue;
    }
    if (ch === "'") {
      inSingle = true;
      i++;
      continue;
    }
    if (ch === '(') {
      let depth = 1;
      const start = i + 1;
      i++;
      let innerSingle = false;
      while (i < valuesSql.length && depth > 0) {
        const c = valuesSql[i];
        if (innerSingle) {
          if (c === "'") {
            if (valuesSql[i + 1] === "'") i++;
            else innerSingle = false;
          }
        } else if (c === "'") {
          innerSingle = true;
        } else if (c === '(') {
          depth++;
        } else if (c === ')') {
          depth--;
        }
        i++;
      }
      const body = valuesSql.slice(start, i - 1);
      tuples.push(splitSqlArgs(body));
      continue;
    }
    i++;
  }
  return tuples;
}

export function splitStatements(sql: string): string[] {
  const stmts: string[] = [];
  let cur = '';
  let inSingle = false;
  let dollarTag: string | null = null;
  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i];
    if (dollarTag !== null) {
      if (sql.startsWith(dollarTag, i)) {
        cur += dollarTag;
        i += dollarTag.length - 1;
        dollarTag = null;
      } else {
        cur += ch;
      }
      continue;
    }
    if (inSingle) {
      cur += ch;
      if (ch === "'") {
        if (sql[i + 1] === "'") {
          cur += "'";
          i++;
        } else {
          inSingle = false;
        }
      }
      continue;
    }
    if (ch === '$') {
      const dm = sql.slice(i).match(/^\$([A-Za-z0-9_]*)\$/);
      if (dm) {
        dollarTag = dm[0];
        cur += dollarTag;
        i += dollarTag.length - 1;
        continue;
      }
    }
    cur += ch;
    if (ch === "'") {
      inSingle = true;
    } else if (ch === ';') {
      stmts.push(cur.trim());
      cur = '';
    }
  }
  if (cur.trim()) stmts.push(cur.trim());

  const expanded: string[] = [];
  for (const stmt of stmts) {
    const doBlock = stmt.match(/^\s*DO\b(?:\s+LANGUAGE\s+\w+)?\s*(\$[A-Za-z0-9_]*\$)([\s\S]*)\1/i);
    if (doBlock && doBlock[2].includes('reliability_alert_classes')) {
      const unwrapped = doBlock[2]
        .replace(/^\s*(?:DECLARE[\s\S]*?)?\bBEGIN\b/i, '')
        .replace(/\bEND\s*;?\s*$/i, '')
        .replace(/\bIF\b[^;]*?\bTHEN\b/gi, '')
        .replace(/\bEND\s+IF\s*;/gi, '');
      expanded.push(...splitStatements(unwrapped));
    } else {
      expanded.push(stmt);
    }
  }
  return expanded;
}

export function replayReliabilityAlertClasses(stopBeforeVersion?: string): ClassRule[] {
  const rules: ClassRule[] = [];
  let nextId = 1;

  const upsert = (row: Omit<ClassRule, 'id'>, onConflictUpdate: boolean) => {
    const existing = rules.find(
      (r) =>
        r.source_pattern === row.source_pattern &&
        r.alertname_pattern === row.alertname_pattern &&
        r.severity_pattern === row.severity_pattern &&
        r.job_pattern === row.job_pattern
    );
    if (existing) {
      if (onConflictUpdate) {
        existing.priority = row.priority;
        existing.incident_class = row.incident_class;
        existing.default_severity = row.default_severity;
        existing.escalate_immediately = row.escalate_immediately;
        existing.is_incident = row.is_incident;
      }
      return;
    }
    rules.push({ id: nextId++, ...row });
  };

  for (const mig of reliabilityAlertClassCorpus()) {
    const ver = mig.name.slice(0, 14);
    if (stopBeforeVersion && ver >= stopBeforeVersion) break;
    if (!mig.sql.includes('reliability_alert_classes')) continue;

    const clean = stripSqlComments(mig.sql);
    for (const stmt of splitStatements(clean)) {
      if (!stmt.includes('reliability_alert_classes')) continue;

      // 1. INSERT INTO smarter_private.reliability_alert_classes (...) VALUES (...) [ON CONFLICT ...]
      const insValues = stmt.match(
        /INSERT\s+INTO\s+smarter_private\.reliability_alert_classes(?:\s+AS\s+\w+)?\s*\(([^)]+)\)\s*VALUES\s*([\s\S]+?)(?:ON\s+CONFLICT\b([\s\S]*))?;?$/i
      );
      if (insValues) {
        const cols = insValues[1].split(',').map((c) => c.trim().toLowerCase());
        const hasUpdate = /\bDO\s+UPDATE\b/i.test(insValues[3] ?? '');
        for (const args of parseTuplesFromValues(insValues[2])) {
          const get = (name: string, fallback: string) => {
            const idx = cols.indexOf(name);
            return idx >= 0 && args[idx] !== undefined ? args[idx] : fallback;
          };
          upsert(
            {
              priority: Number(get('priority', '1000')),
              source_pattern: unquoteSql(get('source_pattern', "'%'")),
              alertname_pattern: unquoteSql(get('alertname_pattern', "'%'")),
              severity_pattern: unquoteSql(get('severity_pattern', "'%'")),
              job_pattern: unquoteSql(get('job_pattern', "'%'")),
              incident_class: unquoteSql(get('incident_class', "'unclassified'")),
              default_severity: unquoteSql(get('default_severity', "'warning'")),
              escalate_immediately: parseBool(get('escalate_immediately', 'false')),
              is_incident: parseBool(get('is_incident', 'true')),
            },
            hasUpdate
          );
        }
        continue;
      }

      // 2a. INSERT INTO smarter_private.reliability_alert_classes (...) SELECT ... FROM (VALUES (...)) AS alias(cols) [WHERE NOT EXISTS ...]
      const insSelectValues = stmt.match(
        /INSERT\s+INTO\s+smarter_private\.reliability_alert_classes(?:\s+AS\s+\w+)?\s*\(([^)]+)\)\s*SELECT\s+([\s\S]+?)\s+FROM\s*\(\s*VALUES\s*([\s\S]+?)\)\s*(?:AS\s+)?(\w+)\s*\(([^)]+)\)/i
      );
      if (insSelectValues) {
        const cols = insSelectValues[1].split(',').map((c) => c.trim().toLowerCase());
        const selectExprs = splitSqlArgs(insSelectValues[2]);
        const alias = insSelectValues[4].trim().toLowerCase();
        const aliasCols = insSelectValues[5].split(',').map((c) => c.trim().toLowerCase());
        const hasUpdate = /\bON\s+CONFLICT\b[\s\S]*?\bDO\s+UPDATE\b/i.test(stmt);
        for (const valTuple of parseTuplesFromValues(insSelectValues[3])) {
          const resolvedArgs = selectExprs.map((expr) => {
            const trimmed = expr.trim();
            const refMatch = trimmed.match(new RegExp(`^(?:${alias}\\.)?([a-z0-9_]+)$`, 'i'));
            if (refMatch) {
              const aIdx = aliasCols.indexOf(refMatch[1].toLowerCase());
              if (aIdx >= 0 && valTuple[aIdx] !== undefined) return valTuple[aIdx];
            }
            return trimmed;
          });
          const get = (name: string, fallback: string) => {
            const idx = cols.indexOf(name);
            return idx >= 0 && resolvedArgs[idx] !== undefined ? resolvedArgs[idx] : fallback;
          };
          upsert(
            {
              priority: Number(get('priority', '1000')),
              source_pattern: unquoteSql(get('source_pattern', "'%'")),
              alertname_pattern: unquoteSql(get('alertname_pattern', "'%'")),
              severity_pattern: unquoteSql(get('severity_pattern', "'%'")),
              job_pattern: unquoteSql(get('job_pattern', "'%'")),
              incident_class: unquoteSql(get('incident_class', "'unclassified'")),
              default_severity: unquoteSql(get('default_severity', "'warning'")),
              escalate_immediately: parseBool(get('escalate_immediately', 'false')),
              is_incident: parseBool(get('is_incident', 'true')),
            },
            hasUpdate
          );
        }
        continue;
      }

      // 2b. INSERT INTO smarter_private.reliability_alert_classes (...) SELECT ... WHERE NOT EXISTS (...)
      const insSelect = stmt.match(
        /INSERT\s+INTO\s+smarter_private\.reliability_alert_classes(?:\s+AS\s+\w+)?\s*\(([^)]+)\)\s*SELECT\s+([\s\S]+?)\s+WHERE\s+NOT\s+EXISTS\b/i
      );
      if (insSelect) {
        const cols = insSelect[1].split(',').map((c) => c.trim().toLowerCase());
        const args = splitSqlArgs(insSelect[2]);
        const get = (name: string, fallback: string) => {
          const idx = cols.indexOf(name);
          return idx >= 0 && args[idx] !== undefined ? args[idx] : fallback;
        };
        upsert(
          {
            priority: Number(get('priority', '1000')),
            source_pattern: unquoteSql(get('source_pattern', "'%'")),
            alertname_pattern: unquoteSql(get('alertname_pattern', "'%'")),
            severity_pattern: unquoteSql(get('severity_pattern', "'%'")),
            job_pattern: unquoteSql(get('job_pattern', "'%'")),
            incident_class: unquoteSql(get('incident_class', "'unclassified'")),
            default_severity: unquoteSql(get('default_severity', "'warning'")),
            escalate_immediately: parseBool(get('escalate_immediately', 'false')),
            is_incident: parseBool(get('is_incident', 'true')),
          },
          false
        );
        continue;
      }

      // 3. UPDATE smarter_private.reliability_alert_classes SET ... WHERE ...
      const upd = stmt.match(
        /UPDATE\s+smarter_private\.reliability_alert_classes\s+SET\s+([\s\S]+?)\s+WHERE\s+([\s\S]+?);?$/i
      );
      if (upd) {
        const setClause = upd[1];
        const whereClause = upd[2];
        const whereEq = (col: string): string | undefined => {
          const m = whereClause.match(new RegExp(`\\b${col}\\s*=\\s*'((?:''|[^'])*)'`, 'i'));
          return m ? m[1].replace(/''/g, "'") : undefined;
        };
        const wSrc = whereEq('source_pattern');
        const wAlert = whereEq('alertname_pattern');
        const wSev = whereEq('severity_pattern');
        const wJob = whereEq('job_pattern');
        const setEq = (col: string): string | undefined => {
          const m = setClause.match(new RegExp(`\\b${col}\\s*=\\s*'((?:''|[^'])*)'`, 'i'));
          return m ? m[1].replace(/''/g, "'") : undefined;
        };
        const setBool = (col: string): boolean | undefined => {
          const m = setClause.match(new RegExp(`\\b${col}\\s*=\\s*(true|false)\\b`, 'i'));
          return m ? m[1].toLowerCase() === 'true' : undefined;
        };
        const setNum = (col: string): number | undefined => {
          const m = setClause.match(new RegExp(`\\b${col}\\s*=\\s*(\\d+)\\b`, 'i'));
          return m ? Number(m[1]) : undefined;
        };

        for (const r of rules) {
          if (wSrc !== undefined && r.source_pattern !== wSrc) continue;
          if (wAlert !== undefined && r.alertname_pattern !== wAlert) continue;
          if (wSev !== undefined && r.severity_pattern !== wSev) continue;
          if (wJob !== undefined && r.job_pattern !== wJob) continue;
          const nSrc = setEq('source_pattern');
          const nAlert = setEq('alertname_pattern');
          const nJob = setEq('job_pattern');
          const nClass = setEq('incident_class');
          const nDefSev = setEq('default_severity');
          const nEsc = setBool('escalate_immediately');
          const nInc = setBool('is_incident');
          const nPrio = setNum('priority');
          if (nSrc !== undefined) r.source_pattern = nSrc;
          if (nAlert !== undefined) r.alertname_pattern = nAlert;
          if (nJob !== undefined) r.job_pattern = nJob;
          if (nClass !== undefined) r.incident_class = nClass;
          if (nDefSev !== undefined) r.default_severity = nDefSev;
          if (nEsc !== undefined) r.escalate_immediately = nEsc;
          if (nInc !== undefined) r.is_incident = nInc;
          if (nPrio !== undefined) r.priority = nPrio;
        }
        continue;
      }

      // 4. DELETE FROM smarter_private.reliability_alert_classes WHERE ...
      const del = stmt.match(
        /DELETE\s+FROM\s+smarter_private\.reliability_alert_classes\s+WHERE\s+([\s\S]+?);?$/i
      );
      if (del) {
        const whereClause = del[1];
        const whereEq = (col: string): string | undefined => {
          const m = whereClause.match(new RegExp(`\\b${col}\\s*=\\s*'((?:''|[^'])*)'`, 'i'));
          return m ? m[1].replace(/''/g, "'") : undefined;
        };
        const wSrc = whereEq('source_pattern');
        const wAlert = whereEq('alertname_pattern');
        const wSev = whereEq('severity_pattern');
        const wJob = whereEq('job_pattern');
        const wClass = whereEq('incident_class');
        if (
          wSrc !== undefined ||
          wAlert !== undefined ||
          wSev !== undefined ||
          wJob !== undefined ||
          wClass !== undefined
        ) {
          for (let idx = rules.length - 1; idx >= 0; idx--) {
            const r = rules[idx];
            if (wSrc !== undefined && r.source_pattern !== wSrc) continue;
            if (wAlert !== undefined && r.alertname_pattern !== wAlert) continue;
            if (wSev !== undefined && r.severity_pattern !== wSev) continue;
            if (wJob !== undefined && r.job_pattern !== wJob) continue;
            if (wClass !== undefined && r.incident_class !== wClass) continue;
            rules.splice(idx, 1);
          }
        }
      }
    }
  }

  return rules;
}

export function classify(
  rules: ClassRule[],
  source: string,
  alertname: string,
  severity = 'warning',
  resolved = false,
  job?: string
): ClassRule | undefined {
  const matches = rules.filter(
    (c) =>
      ilikeMatch(source, c.source_pattern) &&
      ilikeMatch(alertname, c.alertname_pattern) &&
      (resolved ? c.is_incident : ilikeMatch(severity.toLowerCase(), c.severity_pattern)) &&
      (job === undefined ? c.job_pattern === '%' : ilikeMatch(job, c.job_pattern))
  );
  matches.sort((a, b) => a.priority - b.priority || a.id - b.id);
  return matches[0];
}

export function prometheusAlertsInRepo(): Array<{ file: string; alertname: string }> {
  const out: Array<{ file: string; alertname: string }> = [];
  for (const file of readdirSync(MONITORING_DIR).sort()) {
    if (!file.endsWith('.yml') || file.includes('QUARANTINED')) continue;
    const text = readFileSync(join(MONITORING_DIR, file), 'utf8');
    for (const m of text.matchAll(/^\s*-\s+alert:\s+(\S+)/gm)) {
      out.push({ file, alertname: m[1] });
    }
  }
  return out;
}

export function digestAndCriticalScanAlertsInRepo(): Array<{ source: string; alertname: string }> {
  const corpus = migrationCorpus();
  const latestDef = (fnName: string): string => {
    const match = corpus
      .filter((m) =>
        new RegExp(`CREATE\\s+OR\\s+REPLACE\\s+FUNCTION\\s+public\\.${fnName}\\b`, 'i').test(m.sql)
      )
      .at(-1);
    if (!match) throw new Error(`Missing definition for public.${fnName} in migration corpus`);
    return match.sql;
  };

  const digestSql = latestDef('fn_sp_digest_attention');
  const digestRules = new Set<string>(['not_delivered']);
  for (const m of digestSql.matchAll(/'rule'\s*,\s*'([a-z0-9_]+)'/g)) {
    digestRules.add(m[1]);
  }

  const criticalSql = latestDef('fn_sp_critical_scan');
  const criticalFnBody =
    criticalSql.match(
      /CREATE\s+OR\s+REPLACE\s+FUNCTION\s+public\.fn_sp_critical_scan[\s\S]*?AS\s+\$([^$]*)\$[\s\S]*?\$\1\$/i
    )?.[0] ?? criticalSql;
  const criticalRules = new Set<string>(['midway_free_buy_missing', 'stuck_tournament']);
  for (const m of criticalFnBody.matchAll(/'rule'\s*,\s*'([a-z0-9_]+)'/g)) {
    criticalRules.add(m[1]);
  }
  for (const m of criticalFnBody.matchAll(/VALUES\s*\(\s*'([a-z0-9_]+)'\s*,/gi)) {
    criticalRules.add(m[1]);
  }

  return [
    ...[...digestRules]
      .sort()
      .map((r) => ({ source: 'sp-daily-digest', alertname: `DailyDigest.${r}` })),
    ...[...criticalRules]
      .sort()
      .map((r) => ({ source: 'sp-critical-pager', alertname: `CriticalPage.${r}` })),
  ];
}

export function serverEngineAlertsInRepo(): string[] {
  const names = new Set<string>();
  const files = execFileSync(
    'git',
    ['grep', '-l', '-E', 'setAlert\\(|alertname\\s*[:=]', '--', 'server/src'],
    { cwd: ROOT, encoding: 'utf8' }
  )
    .split('\n')
    .map((f) => f.trim())
    .filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'));
  for (const rel of files) {
    const text = readFileSync(join(ROOT, rel), 'utf8');
    for (const m of text.matchAll(/setAlert\(\s*['"]([A-Za-z0-9_.:-]+)['"]/g)) {
      names.add(m[1]);
    }
    for (const m of text.matchAll(/alertname\s*[:=]\s*['"]([A-Za-z0-9_.:-]+)['"]/g)) {
      names.add(m[1]);
    }
  }
  return [...names].sort();
}

export const CLUB_ARENA_WATCH_ALERTS: Array<{
  source: string;
  alertname: string;
  severity?: string;
}> = [
  { source: 'rakeback-settler-read-horizon', alertname: 'rakeback_settler_read_horizon_held' },
  { source: 'host-heartbeat', alertname: 'HostDiskNearlyFull' },
  { source: 'host-heartbeat', alertname: 'HostHeartbeatMissing', severity: 'critical' },
  {
    source: 'cash-pot-conservation-measurement',
    alertname: 'CashPotConservation:pot_drift',
    severity: 'critical',
  },
  {
    source: 'cash-pot-conservation-measurement',
    alertname: 'CashPotConservationCheckFailed',
    severity: 'critical',
  },
  { source: 'bug-report-routing', alertname: 'Bug Report Not Delivered To Owner Messenger' },
  { source: 'cutover-readiness-watch', alertname: 'CutoverReadinessAtRisk', severity: 'critical' },
  { source: 'horse-exposure-watch', alertname: 'PersonBeatsHorsesBeyondTwoSE' },
  { source: 'financial-alerts-backfill', alertname: 'fn_horse_daily_audit_watchdog' },
  { source: 'financial-alerts-backfill', alertname: 'fn_gto_v31_round_stall_check' },
  { source: 'financial-alerts-backfill', alertname: 'fn_ca_daily_bonus_claim.budget_anomaly' },
  { source: 'worldhub.push-health', alertname: 'PushZombieSubscriptions' },
  { source: 'worldhub.push-health', alertname: 'OwnerAccountDeviceNotConfirmingPush' },
  {
    source: 'owner-operational-notifications',
    alertname: 'financial_attestation:🟢 Midway burn-in gate is GREEN',
  },
  {
    source: 'owner-operational-notifications',
    alertname: 'financial_attestation:📋 Chip integrity: attention needed',
  },
  { source: 'alertmanager', alertname: 'EventDbBulkheadSaturated' },
  { source: 'alertmanager', alertname: 'EventDbBulkheadOpen' },
  { source: 'money-tripwire', alertname: 'MoneyTripwireAccountCredit' },
  { source: 'money-tripwire', alertname: 'MoneyTripwireFanIn' },
  { source: 'money-tripwire', alertname: 'MoneyTripwirePlatformOutflow' },
  { source: 'money-tripwire', alertname: 'MoneyTripwireReplay' },
  { source: 'ledger-fingerprint', alertname: 'LedgerFingerprintMismatch' },
];

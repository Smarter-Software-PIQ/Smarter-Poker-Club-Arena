/**
 * LAW: A SLOW BUY-IN, HORSE FUNDING OR CASH-OUT RAISES AN ALERT WITH ITS CAUSE.
 *
 * From 2026-12-13 a buy-in (atomic_table_buyin) averaged 2.2 s and some took
 * almost 30 s, and a cash-out (fn_cashout_seat_occupancy) averaged 1.7 s with
 * the same tail. Nothing alerted: the one histogram that saw those calls,
 * poker_db_rpc_duration_ms, folds them into wallet_seat / rpc_other with ten
 * other functions and stops at 5,000 ms. It surfaced only because a slow
 * cash-out delayed the next deal.
 *
 * Pinned here:
 *   1. every engine attempt of a seat function is timed by operation in
 *      poker_seat_operation_duration_ms (always-on registry, so /metrics
 *      exposes it without ENGINE_METRICS);
 *   2. the histogram has bucket edges AT the alert bounds, so the p95 and the
 *      near-timeout rules compare against an exact edge;
 *   3. infra/monitoring/alert-rules.yml reads it with those same bounds, in
 *      two causes (seat_function, database_wide) and a near-timeout rule, and
 *      the hand-path discriminator is the same constant;
 *   4. every alert has an owner, a runbook that exists, a promtool fixture,
 *      and a classification row, so it reaches the Reliability Controller as
 *      table_liveness, not unclassified.
 */
import { describe, expect, it } from 'vitest';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  alwaysOnRegistry,
  classifySeatOperation,
  HAND_PATH_SLOW_P95_MS,
  recordDbRpcAttempt,
  SEAT_OPERATION_BUCKETS_MS,
  SEAT_OPERATION_NEAR_TIMEOUT_MS,
  SEAT_OPERATION_P95_BOUND_MS,
  SEAT_OPERATION_RPCS,
  SEAT_OPERATIONS,
  seatOperationDurationMs,
} from './engineInstruments.js';

const ROOT = join(__dirname, '..', '..', '..');
const RULES = join(ROOT, 'infra/monitoring/alert-rules.yml');
const OWNERS = join(ROOT, 'infra/monitoring/alert-owners.json');
const FIXTURE = join(ROOT, 'tests/monitoring/seat-operation-latency.test.yml');
const PROMTOOL_RUNNER = join(ROOT, 'scripts/ci/test-fleet-throughput.sh');
const MIGRATIONS = join(ROOT, 'supabase/migrations');
const ALERTS = ['SeatOperationSlowP95', 'SeatOperationNearTimeout'] as const;

interface Rule {
  alert?: string;
  expr?: string;
  for?: string;
  labels?: Record<string, string>;
  annotations?: Record<string, string>;
}

/**
 * The engine package carries no YAML parser (its build type-checks this file
 * with server/node_modules only), so the rule file is read with a small
 * indentation reader that knows the one shape alert-rules.yml uses: a list
 * item per rule, scalar keys, block scalars (| and >) and one level of maps
 * (labels, annotations).
 */
type Node = string | { [key: string]: Node };

function indentOf(line: string): number {
  return line.length - line.trimStart().length;
}

function unquote(v: string): string {
  const t = v.trim();
  return /^'.*'$|^".*"$/.test(t) ? t.slice(1, -1).replace(/''/g, "'") : t;
}

function readMap(lines: string[], start: number, indent: number): [Record<string, Node>, number] {
  const out: Record<string, Node> = {};
  let i = start;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim() || line.trimStart().startsWith('#')) {
      i++;
      continue;
    }
    if (indentOf(line) < indent) break;
    const m = /^\s*([A-Za-z_][\w-]*):\s*(.*)$/.exec(line);
    if (!m || indentOf(line) !== indent) break;
    const [, key, rest] = m;
    i++;
    if (rest === '|' || rest === '>' || rest === '|-' || rest === '>-') {
      const body: string[] = [];
      while (i < lines.length && (!lines[i].trim() || indentOf(lines[i]) > indent)) body.push(lines[i++]);
      while (body.length && !body[body.length - 1].trim()) body.pop();
      const cut = Math.min(...body.filter((l) => l.trim()).map(indentOf));
      out[key] = body.map((l) => l.slice(cut)).join('\n');
    } else if (rest === '') {
      const next = lines.slice(i).find((l) => l.trim() && !l.trimStart().startsWith('#'));
      const [child, after] = readMap(lines, i, next ? indentOf(next) : indent + 2);
      out[key] = child;
      i = after;
    } else {
      out[key] = unquote(rest);
    }
  }
  return [out, i];
}

function seatRules(): Rule[] {
  const lines = readFileSync(RULES, 'utf8').split('\n');
  const rules: Rule[] = [];
  lines.forEach((line, i) => {
    const m = /^(\s*)- alert:\s*(\S+)\s*$/.exec(line);
    if (!m || !ALERTS.includes(m[2] as never)) return;
    const indent = m[1].length + 2;
    const [rest] = readMap(lines, i + 1, indent);
    rules.push({ alert: m[2], ...(rest as Omit<Rule, 'alert'>) });
  });
  return rules;
}

function countOf(operation: string): number {
  const s = seatOperationDurationMs.snapshot().find((x) => x.labels.operation === operation);
  return s?.count ?? 0;
}

describe('a slow seat operation raises an alert with its cause', () => {
  it('times every engine attempt of each seat function under its operation', () => {
    expect(new Set(Object.values(SEAT_OPERATION_RPCS))).toEqual(new Set(SEAT_OPERATIONS));
    for (const [rpc, operation] of Object.entries(SEAT_OPERATION_RPCS)) {
      const url = `https://x.supabase.co/rest/v1/rpc/${rpc}`;
      expect(classifySeatOperation(url)).toBe(operation);
      expect(classifySeatOperation(new URL(`${url}?select=*`))).toBe(operation);
      const before = countOf(operation);
      recordDbRpcAttempt(url, 4321);
      expect(countOf(operation)).toBe(before + 1);
    }
    // Neither a look-alike nor a table read is a seat operation.
    expect(classifySeatOperation('https://x.supabase.co/rest/v1/rpc/atomic_table_buyin_preview')).toBeNull();
    expect(classifySeatOperation('https://x.supabase.co/rest/v1/table_seats?select=*')).toBeNull();
    expect(classifySeatOperation('https://x.supabase.co/rest/v1/rpc/fn_f06_begin_hand')).toBeNull();
  });

  it('is exposed by the always-on registry with edges at the alert bounds', () => {
    const text = alwaysOnRegistry.renderPrometheus();
    expect(text).toContain('# TYPE poker_seat_operation_duration_ms histogram');
    expect(text).toMatch(/poker_seat_operation_duration_ms_bucket\{le="3000",operation="buy_in"\} \d+/);
    expect(SEAT_OPERATION_BUCKETS_MS).toContain(SEAT_OPERATION_P95_BOUND_MS);
    expect(SEAT_OPERATION_BUCKETS_MS).toContain(SEAT_OPERATION_NEAR_TIMEOUT_MS);
    // A finite edge above each bound: a p95 in the +Inf bucket would read as
    // the highest finite edge and could never exceed a bound at that edge.
    expect(Math.max(...SEAT_OPERATION_BUCKETS_MS)).toBeGreaterThan(SEAT_OPERATION_NEAR_TIMEOUT_MS);
    // The Dec 13-16 tail (calls near the 30 s statement timeout) is resolved.
    expect(Math.max(...SEAT_OPERATION_BUCKETS_MS)).toBeGreaterThanOrEqual(30000);
  });

  it('the rules read the histogram at the same bounds, and name the cause', () => {
    const rules = seatRules();
    const slow = rules.filter((r) => r.alert === 'SeatOperationSlowP95');
    const tail = rules.filter((r) => r.alert === 'SeatOperationNearTimeout');
    expect(slow).toHaveLength(2);
    expect(tail).toHaveLength(1);
    expect(new Set(slow.map((r) => r.labels?.cause))).toEqual(new Set(['seat_function', 'database_wide']));

    const handQuantile =
      /histogram_quantile\(0\.95, sum by \(le\) \(rate\(poker_db_rpc_duration_ms_bucket\{rpc_group=~"f06_lifecycle\|hand_commit"\}\[5m\]\)\)\) > (\d+)/;
    for (const r of slow) {
      const expr = r.expr ?? '';
      expect(expr).toContain(
        `histogram_quantile(0.95, sum by (operation, le) (rate(poker_seat_operation_duration_ms_bucket[5m]))) > ${SEAT_OPERATION_P95_BOUND_MS}`
      );
      expect(expr).toMatch(/increase\(poker_seat_operation_duration_ms_count\[5m\]\)\) >= 3/);
      expect(Number(handQuantile.exec(expr)?.[1])).toBe(HAND_PATH_SLOW_P95_MS);
      // seat_function excludes a slow hand path; database_wide requires it.
      expect(expr).toMatch(r.labels?.cause === 'seat_function' ? /\bunless on \(\)/ : /\)\s*and on \(\)\s*\(/);
      expect(r.for).toBe('5m');
      expect(r.labels?.severity).toBe('warning');
      expect(r.annotations?.summary).toContain('{{ $labels.operation }}');
    }
    expect(tail[0].expr).toContain(`poker_seat_operation_duration_ms_bucket{le="${SEAT_OPERATION_NEAR_TIMEOUT_MS}"}`);

    for (const r of rules) {
      const runbook = r.annotations?.runbook ?? '';
      expect(runbook, `${r.alert} names a runbook`).not.toBe('');
      expect(existsSync(join(ROOT, runbook)), `${runbook} exists`).toBe(true);
    }
  });

  it('every seat alert has an owner, a promtool fixture that runs in CI, and a class', () => {
    const owners = JSON.parse(readFileSync(OWNERS, 'utf8')).alerts as Record<string, { incidentClass: string }>;
    const fixture = readFileSync(FIXTURE, 'utf8');
    expect(readFileSync(PROMTOOL_RUNNER, 'utf8')).toContain('seat-operation-latency.test.yml');
    const migrations = readdirSync(MIGRATIONS)
      .filter((f) => f.endsWith('.sql'))
      .map((f) => readFileSync(join(MIGRATIONS, f), 'utf8'));
    for (const name of ALERTS) {
      expect(owners[name]?.incidentClass, `${name} has an owner entry`).toBe('table_liveness');
      expect(fixture).toContain(`alertname: ${name}`);
      expect(
        migrations.some(
          (sql) =>
            sql.includes('smarter_private.reliability_alert_classes') &&
            sql.includes(`'${name}'`) &&
            sql.includes("'table_liveness'")
        ),
        `${name} is classified table_liveness by a migration`
      ).toBe(true);
    }
    // Both causes and the near-timeout are exercised by the fixture.
    expect(fixture).toContain('cause: seat_function');
    expect(fixture).toContain('cause: database_wide');
    expect(fixture).toContain('cause: seat_function_tail');
  });
});

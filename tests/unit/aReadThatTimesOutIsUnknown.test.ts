// tests/unit/aReadThatTimesOutIsUnknown.test.ts
// A READ THAT TIMES OUT HAS NO ANSWER (2026-12-17, harden21; scripts/ops/read-only-query-lib.mjs).
//
// Under evening load the Horse option shadow watch's flush-receipt reads over a multi-day window ran past the
// fixed 60 s `supabase db query` limit ("spawnSync supabase ETIMEDOUT", three of three full-window reads on
// Dec 17) and the watch printed "VERDICT=DIRTY reasons=watch_failed": the word that means the option misbehaved.
// The shadow-read report died with "Fatal error" and no verdict (fixed 45 s). These laws:
//  1. the read timeout is longer for read-only statements but always bounded;
//  2. the long reads are paged by day, and the paged report is the same as one whole-window read;
//  3. a timeout or failed read is VERDICT=UNKNOWN (exit 3) with its reason, never DIRTY, in the library and in the
//     real command line (a fake `supabase` that hangs past a 1 s bound);
//  4. no source path prints DIRTY for a failure of the watch itself.
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  READ_TIMEOUT_LONG_MS,
  READ_TIMEOUT_MAX_MS,
  READ_TIMEOUT_MIN_MS,
  boundedReadTimeoutMs,
  dayPages,
  readFailure,
  unknownVerdictLine,
} from '../../scripts/ops/read-only-query-lib.mjs';
import { mergeWatchPages } from '../../scripts/ops/horse-option-shadow-watch-lib.mjs';
import { runWatch } from '../../scripts/ops/horse-option-shadow-watch.mjs';

const ROOT = path.resolve(__dirname, '../..');
const HOLDEM = 'holdemValueAndCallsArePriced';
const SINCE = '2026-12-10T22:32:37Z';
const METRICS_ZERO =
  'process_start_time_seconds 1796745642\npoker_horse_decision_fallbacks_total{reason="expired"} 0\n';
const timeoutError = () =>
  Object.assign(new Error('spawnSync supabase ETIMEDOUT'), { code: 'ETIMEDOUT' });

describe('1. a read-only statement may wait longer, never without a bound', () => {
  it('defaults to the long read, honours a request inside the bound, clamps outside it', () => {
    expect(boundedReadTimeoutMs(undefined, {})).toBe(READ_TIMEOUT_LONG_MS);
    expect(boundedReadTimeoutMs(60_000, {})).toBe(60_000);
    expect(boundedReadTimeoutMs(undefined, { HORSE_READ_TIMEOUT_MS: '1000' })).toBe(1_000);
    expect(boundedReadTimeoutMs(5, {})).toBe(READ_TIMEOUT_MIN_MS);
    expect(boundedReadTimeoutMs(10 ** 9, {})).toBe(READ_TIMEOUT_MAX_MS);
    expect(boundedReadTimeoutMs(undefined, { HORSE_READ_TIMEOUT_MS: 'x' })).toBe(
      READ_TIMEOUT_LONG_MS
    );
    expect(READ_TIMEOUT_MAX_MS).toBeLessThanOrEqual(300_000);
  });
  it('the watch, the switch CLI and the shadow-read report all take their timeout from the bound', () => {
    const sw = readFileSync(path.join(ROOT, 'scripts/ops/horse-option-switch.mjs'), 'utf8');
    expect(sw).toContain('timeout: boundedReadTimeoutMs(timeoutMs),');
    expect(sw).not.toMatch(/timeout: 60_000,/);
    const watch = readFileSync(
      path.join(ROOT, 'scripts/ops/horse-option-shadow-watch.mjs'),
      'utf8'
    );
    expect(watch).toContain('defaultQueryDb(sql, { timeoutMs: boundedReadTimeoutMs() })');
    const report = readFileSync(path.join(ROOT, 'scripts/ops/shadow-read-report.mjs'), 'utf8');
    expect(report).toContain('timeout: boundedReadTimeoutMs(),');
    expect(report).not.toMatch(/timeout: 45_000/);
  });
});

/** Synthetic flush receipts, one row per hour for 7.5 days, and a fake database that aggregates the SQL's window. */
const start = Date.parse(SINCE);
const receipts = Array.from({ length: 180 }, (_, h) => ({
  at: start + h * 3_600_000 + 60_000,
  fires: [
    { feature: `option_shadow_${HOLDEM}_same_seen`, fires: 7 + (h % 3) },
    { feature: `option_shadow_${HOLDEM}_changed_seen`, fires: h % 5 === 0 ? 1 : 0 },
  ],
  latency: [
    {
      scope: `option_shadow_${HOLDEM}`,
      samples: 4,
      totalMs: 40 + h,
      maxMs: 20 + (h % 50),
      b: h % 10,
    },
  ],
}));
const windowOf = (sql: string) => {
  const since = /r\.collected_at >= '([^']+)'/.exec(sql)![1];
  const until = /r\.collected_at < '([^']+)'/.exec(sql)?.[1];
  return [Date.parse(since), until ? Date.parse(until) : Infinity] as const;
};
function fakeDb(sql: string): Record<string, unknown>[] {
  if (sql.includes('ca_horse_style_switch'))
    return [{ option: HOLDEM, state: 'shadow', updated_at: SINCE }];
  if (sql.includes('horse_error_log') || sql.includes("e->>'feature' ~ ")) return [];
  if (sql.includes('count(DISTINCT') && !sql.includes('r.fires'))
    return [{ workers: '4', receipts: String(receipts.length), first_at: SINCE, last_at: SINCE }];
  const [a, b] = windowOf(sql);
  const inWin = receipts.filter((r) => r.at >= a && r.at < b);
  if (sql.includes('r.fires')) {
    const m = new Map<string, number>();
    for (const r of inWin)
      for (const f of r.fires) m.set(f.feature, (m.get(f.feature) ?? 0) + f.fires);
    return [...m.entries()].map(([feature, fires]) => ({ feature, fires: String(fires) }));
  }
  if (sql.includes('r.latency')) {
    if (inWin.length === 0) return [];
    const row: Record<string, number | string> = {
      scope: `option_shadow_${HOLDEM}`,
      samples: 0,
      total_ms: 0,
      max_ms: 0,
    };
    for (let i = 0; i < 10; i++) row[`b${i}`] = 0;
    for (const r of inWin)
      for (const l of r.latency) {
        row.samples = Number(row.samples) + l.samples;
        row.total_ms = Number(row.total_ms) + l.totalMs;
        row.max_ms = Math.max(Number(row.max_ms), l.maxMs);
        row[`b${l.b}`] = Number(row[`b${l.b}`]) + l.samples;
      }
    return [row];
  }
  return [];
}

describe('2. the long reads are paged by day, and the paged report equals one whole-window read', () => {
  it('day pages cover the window exactly, in order, none longer than a day', () => {
    const until = start + 7.5 * 86_400_000;
    const pages = dayPages(SINCE, until);
    expect(pages).toHaveLength(8);
    expect(pages[0].since).toBe(new Date(start).toISOString());
    expect(pages.at(-1)!.until).toBe(new Date(until).toISOString());
    for (let i = 1; i < pages.length; i++) expect(pages[i].since).toBe(pages[i - 1].until);
    expect(dayPages(SINCE, start)).toEqual([]);
  });

  it('the watch pages a 7.5-day window into 8 days per jsonb read and reports exactly what one read would', async () => {
    const until = start + 7.5 * 86_400_000;
    const sent: string[] = [];
    const out: string[] = [];
    const paged = await runWatch([HOLDEM, '--since', SINCE, '--json'], {
      queryDb: (sql: string) => (sent.push(sql), fakeDb(sql)),
      fetchMetricsText: async () => METRICS_ZERO,
      now: () => until,
      stdout: (s: string) => out.push(s),
    });
    const firesReads = sent.filter((q) => q.includes('AS fires FROM horse_brain_flush_receipts'));
    const latencyReads = sent.filter((q) => q.includes('r.latency'));
    expect(firesReads).toHaveLength(8);
    expect(latencyReads).toHaveLength(8);
    for (const q of [...firesReads, ...latencyReads]) expect(q).toMatch(/r\.collected_at < '/);
    // the same evaluation from one whole-window read (the fake aggregates whatever window it is asked)
    const whole = mergeWatchPages([
      {
        fires: fakeDb(firesReads[0].replace(/ AND r\.collected_at < '[^']+'::timestamptz/, '')),
        latency: fakeDb(latencyReads[0].replace(/ AND r\.collected_at < '[^']+'::timestamptz/, '')),
      },
    ]);
    const merged = mergeWatchPages(
      firesReads.map((q, i) => ({ fires: fakeDb(q), latency: fakeDb(latencyReads[i]) }))
    );
    expect(merged).toEqual(whole);
    expect(paged.report.verdict).not.toBe('UNKNOWN');
  });
});

describe('3. a read that fails or times out is UNKNOWN, exit 3, never DIRTY', () => {
  it('classifies the failure', () => {
    expect(readFailure(timeoutError())).toEqual({
      verdict: 'UNKNOWN',
      reason: 'read_timeout',
      detail: 'spawnSync supabase ETIMEDOUT',
    });
    expect(
      readFailure(new Error('ERROR: canceling statement due to statement timeout')).reason
    ).toBe('read_timeout');
    expect(readFailure(new Error('Supabase query failed: connection refused')).reason).toBe(
      'read_failed'
    );
    expect(unknownVerdictLine(readFailure(timeoutError()))).toBe(
      'VERDICT=UNKNOWN reasons=read_timeout detail=spawnSync supabase ETIMEDOUT'
    );
  });

  it('the watch: a timed-out page is UNKNOWN with the reason, exit 3; a failed read likewise', async () => {
    for (const [err, reason] of [
      [timeoutError(), 'read_timeout'],
      [new Error('Supabase query failed: connection refused'), 'read_failed'],
    ] as const) {
      const out: string[] = [];
      let n = 0;
      const r = await runWatch([HOLDEM, '--since', SINCE], {
        queryDb: (sql: string) => {
          if (sql.includes('r.fires') && ++n === 3) throw err; // the third day's page
          return fakeDb(sql);
        },
        fetchMetricsText: async () => METRICS_ZERO,
        now: () => start + 7.5 * 86_400_000,
        stdout: (s: string) => out.push(s),
      });
      expect(r.exitCode).toBe(3);
      expect(r.report.verdict).toBe('UNKNOWN');
      expect(out.at(-1)).toMatch(new RegExp(`^VERDICT=UNKNOWN reasons=${reason} detail=`));
      expect(out.join('\n')).not.toMatch(/DIRTY/);
    }
  });

  it('the real command lines: a `supabase` that hangs past the bound gives VERDICT=UNKNOWN reasons=read_timeout, exit 3', () => {
    const bin = mkdtempSync(path.join(tmpdir(), 'fake-supabase-'));
    const fake = path.join(bin, 'supabase');
    writeFileSync(fake, '#!/bin/sh\nsleep 20\n');
    chmodSync(fake, 0o755);
    const env = {
      ...process.env,
      PATH: `${bin}:${process.env.PATH}`,
      HORSE_READ_TIMEOUT_MS: '1000',
    };
    try {
      const watch = spawnSync(
        process.execPath,
        [path.join(ROOT, 'scripts/ops/horse-option-shadow-watch.mjs'), HOLDEM, '--since', SINCE],
        { cwd: ROOT, env, encoding: 'utf8', timeout: 60_000 }
      );
      expect(watch.status, watch.stderr).toBe(3);
      expect(watch.stdout).toMatch(/^VERDICT=UNKNOWN reasons=read_timeout /m);
      expect(`${watch.stdout}${watch.stderr}`).not.toMatch(/DIRTY/);
      const report = spawnSync(
        process.execPath,
        [path.join(ROOT, 'scripts/ops/shadow-read-report.mjs'), HOLDEM, '--skip-health'],
        { cwd: ROOT, env, encoding: 'utf8', timeout: 60_000 }
      );
      expect(report.status, report.stderr).toBe(3);
      expect(report.stdout).toMatch(/^VERDICT=UNKNOWN reasons=read_timeout /m);
    } finally {
      rmSync(bin, { recursive: true, force: true });
    }
  }, 90_000);
});

describe('4. no path prints DIRTY for a failure of the watch itself', () => {
  it('the watch has no failure branch that says DIRTY', () => {
    const watch = readFileSync(
      path.join(ROOT, 'scripts/ops/horse-option-shadow-watch.mjs'),
      'utf8'
    );
    expect(watch).not.toMatch(/VERDICT=DIRTY/);
    expect(watch).not.toMatch(/watch_failed/);
    expect(watch.match(/unknownVerdictLine\(failure\)/g)).toHaveLength(2);
  });
});

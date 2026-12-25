/**
 * LAW: Backup engine certification judges soak latency regressions before
 * issuing a certificate (Wave 7B, 2026-12-16).
 *
 * 1. `cmd_certify()` samples `/health` latency fields from the already-fetched
 *    soak payload (0 extra HTTP calls) into a JSONL sample file and attaches
 *    additive `latencyRegressionCheck` to the certificate JSON before printing.
 * 2. `judge_soak_latency_regression` skips the initial 120s warmup, requires
 *    >= 10 hands per mode to judge mode p95, and fails closed (`verdict='fail'`)
 *    on missing, empty, corrupted, or unsettled sample files.
 * 3. Hard-fail gates (default `STANDBY_LATENCY_GATE_MODE=enforce`, supports
 *    `advisory`): median settled cash p95 > 2500 ms, tournament p95 > 3000 ms,
 *    sustained eventLoop p99 > 150 ms across >= 3 consecutive samples, or any
 *    `eventDbBulkhead` park timeout / full-queue refusal.
 * 4. Advisory warnings fire on cash p95 > 1800 ms, tournament p95 > 2200 ms,
 *    and eventLoop p99 > 80 ms without failing the certificate.
 * 5. Only `server/standby/standby-engine.sh` is modified (zero `CONTROL_INPUTS`
 *    changes; `tests/a-release-control-change-merges-only-after-a-cycle.law.test.ts`).
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..');
const STANDBY_PATH = join(ROOT, 'server/standby/standby-engine.sh');
const standby = readFileSync(STANDBY_PATH, 'utf8');

const SOAK = 900;
const T0 = 1764130000;

interface LatencySample {
  t: number;
  cash?: {
    samples: number;
    p50Ms?: number;
    p90Ms?: number;
    p95Ms: number | null;
    maxMs?: number;
    over?: number;
  } | null;
  tournament?: {
    samples: number;
    p50Ms?: number;
    p90Ms?: number;
    p95Ms: number | null;
    maxMs?: number;
    over?: number;
  } | null;
  slowest?: Record<string, unknown> | null;
  eventLoop?: {
    p99Ms: number | null;
    maxMs?: number | null;
    recentP99Ms?: number | null;
    recentMaxMs?: number | null;
  };
  eventDbBulkhead?: { refusedFull: number; parkTimeouts: number };
  backgroundDbBulkhead?: { parkTimeoutsTotal: number; refusedFullTotal: number };
}

function makeHealthySeries(
  overrides?: (sec: number, idx: number) => Partial<LatencySample>
): LatencySample[] {
  const out: LatencySample[] = [];
  for (let sec = 0, idx = 0; sec <= SOAK; sec += 15, idx += 1) {
    const base: LatencySample = {
      t: T0 + sec,
      cash: { samples: 40, p50Ms: 1100, p90Ms: 1300, p95Ms: 1450, maxMs: 1650, over: 0 },
      tournament: { samples: 25, p50Ms: 1300, p90Ms: 1550, p95Ms: 1700, maxMs: 1900, over: 0 },
      slowest: null,
      eventLoop: { p99Ms: 24, maxMs: 55, recentP99Ms: 18, recentMaxMs: 40 },
      eventDbBulkhead: { refusedFull: 0, parkTimeouts: 0 },
      backgroundDbBulkhead: { parkTimeoutsTotal: 0, refusedFullTotal: 0 },
    };
    out.push({ ...base, ...(overrides ? overrides(sec, idx) : {}) });
  }
  return out;
}

function runJudge(lines: string[], mode = 'enforce', soak = SOAK) {
  const dir = mkdtempSync(join(tmpdir(), 'soak-latency-'));
  const file = join(dir, 'latency_samples.jsonl');
  try {
    writeFileSync(file, lines.join('\n') + (lines.length ? '\n' : ''));
    const script = `
set -Eeuo pipefail
source ${JSON.stringify(STANDBY_PATH)}
judge_soak_latency_regression ${soak} ${JSON.stringify(file)} ${JSON.stringify(mode)}
`;
    const r = spawnSync('bash', ['-c', script], { encoding: 'utf8' });
    return { rc: r.status, check: JSON.parse(r.stdout), stderr: r.stderr };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function judgeSamples(samples: LatencySample[], mode = 'enforce', soak = SOAK) {
  return runJudge(
    samples.map((s) => JSON.stringify(s)),
    mode,
    soak
  );
}

describe('cmd_certify wiring and syntax for latency regression gate', () => {
  const certify = standby.slice(standby.indexOf('cmd_certify() {'));

  it('passes bash -n syntax check', () => {
    const r = spawnSync('bash', ['-n', STANDBY_PATH], { encoding: 'utf8' });
    expect(r.status, r.stderr).toBe(0);
  });

  it('samples from the already-fetched /health payload with zero extra HTTP calls inside the soak loop', () => {
    const loop = certify.slice(
      certify.indexOf('while [ "$(date +%s)" -lt "$end" ]; do'),
      certify.indexOf('soak_completed=1')
    );
    expect(loop).toContain('extract_soak_latency_sample');
    expect(loop).toContain('>> "$latency_samples"');
    // Only the existing single h=$(health) call per iteration.
    expect(loop.match(/\bhealth\b/g)?.length).toBeGreaterThanOrEqual(1);
    expect(loop.match(/\$\(health\)/g)).toHaveLength(1);
  });

  it('judges latency regression, records distinct breach/unreadable reasons, and attaches latencyRegressionCheck before printing doc', () => {
    const call = certify.indexOf(
      'latency_regression_check=$(judge_soak_latency_regression "$soak" "$latency_samples" "${STANDBY_LATENCY_GATE_MODE:-enforce}") || lr_rc=$?'
    );
    expect(call).toBeGreaterThan(certify.indexOf('soak_completed=1'));
    expect(certify).toContain("record 'latency_regression_exceeded'");
    expect(certify).toContain("record 'latency_regression_unreadable'");
    const attach = certify.indexOf('"latencyRegressionCheck": json.loads(sys.argv[14])');
    const print = certify.indexOf('print(json.dumps(doc))');
    expect(attach).toBeGreaterThan(0);
    expect(attach).toBeLessThan(print);
  });

  it('extract_soak_latency_sample reads /health JSON fields and marks malformed input as parseError', () => {
    const healthPayload = {
      nextHandGap: {
        byMode: {
          cash: { samples: 12, p50Ms: 1000, p90Ms: 1200, p95Ms: 1350, maxMs: 1500, over: 0 },
          tournament: { samples: 15, p50Ms: 1200, p90Ms: 1500, p95Ms: 1700, maxMs: 1900, over: 0 },
        },
        slowest: [{ tableId: 't1', mode: 'cash', gapMs: 1500 }],
      },
      eventLoop: { p99Ms: 32, maxMs: 90, recentWindow: { p99Ms: 19, maxMs: 41 } },
      eventDbBulkhead: { refusedFullTotal: 0, parkTimeoutsTotal: 0 },
      backgroundDbBulkhead: { parkTimeoutsTotal: 0, refusedFullTotal: 0 },
    };
    const script = `
set -Eeuo pipefail
source ${JSON.stringify(STANDBY_PATH)}
extract_soak_latency_sample ${T0}
`;
    const ok = spawnSync('bash', ['-c', script], {
      input: JSON.stringify(healthPayload),
      encoding: 'utf8',
    });
    expect(ok.status, ok.stderr).toBe(0);
    expect(JSON.parse(ok.stdout)).toEqual({
      t: T0,
      cash: { samples: 12, p50Ms: 1000, p90Ms: 1200, p95Ms: 1350, maxMs: 1500, over: 0 },
      tournament: { samples: 15, p50Ms: 1200, p90Ms: 1500, p95Ms: 1700, maxMs: 1900, over: 0 },
      slowest: { tableId: 't1', mode: 'cash', gapMs: 1500 },
      eventLoop: { p99Ms: 32, maxMs: 90, recentP99Ms: 19, recentMaxMs: 41 },
      eventDbBulkhead: { refusedFull: 0, parkTimeouts: 0 },
      backgroundDbBulkhead: { parkTimeoutsTotal: 0, refusedFullTotal: 0 },
    });

    const bad = spawnSync('bash', ['-c', script], { input: 'not-json', encoding: 'utf8' });
    expect(bad.status).toBe(0);
    expect(JSON.parse(bad.stdout)).toEqual({ t: T0, parseError: true });
  });
});

describe('judge_soak_latency_regression verdicts', () => {
  it('passes a healthy soak and ignores initial 120s warmup spikes', () => {
    const r = judgeSamples(
      makeHealthySeries((sec) =>
        sec < 120
          ? {
              cash: { samples: 50, p95Ms: 6500 },
              tournament: { samples: 50, p95Ms: 7500 },
              eventLoop: { p99Ms: 400, recentP99Ms: 400 },
              eventDbBulkhead: { refusedFull: 0, parkTimeouts: 0 },
            }
          : {}
      )
    );
    expect(r.rc, r.stderr).toBe(0);
    expect(r.check.verdict).toBe('pass');
    expect(r.check.status).toBe('pass');
    expect(r.check.warmupSkipped).toBe(8);
    expect(r.check.failures).toEqual([]);
    expect(r.check.warnings).toEqual([]);
  });

  it('requires >= 10 hands in a mode before judging that mode p95', () => {
    const r = judgeSamples(
      makeHealthySeries(() => ({
        cash: { samples: 9, p95Ms: 9000 },
        tournament: { samples: 5, p95Ms: 9000 },
      }))
    );
    expect(r.rc).toBe(0);
    expect(r.check.verdict).toBe('pass');
    expect(r.check.metrics.cashP95MedianMs).toBeNull();
    expect(r.check.metrics.tournamentP95MedianMs).toBeNull();
  });

  it('hard-fails on settled cash p95 > 2500ms, tournament p95 > 3000ms, sustained eventLoop p99 > 150ms, and eventDbBulkhead drops', () => {
    const cashFail = judgeSamples(
      makeHealthySeries(() => ({ cash: { samples: 30, p95Ms: 2650 } }))
    );
    expect(cashFail.rc).toBe(1);
    expect(cashFail.check.verdict).toBe('fail');
    expect(cashFail.check.failures[0]).toContain('cash_p95_exceeded');

    const tourneyFail = judgeSamples(
      makeHealthySeries(() => ({ tournament: { samples: 20, p95Ms: 3200 } }))
    );
    expect(tourneyFail.rc).toBe(1);
    expect(tourneyFail.check.verdict).toBe('fail');
    expect(tourneyFail.check.failures[0]).toContain('tournament_p95_exceeded');

    // 2 consecutive eventLoop spikes > 150ms do NOT fail; 3 consecutive DO fail.
    const elTwoSpikes = judgeSamples(
      makeHealthySeries((sec) =>
        sec === 300 || sec === 315 ? { eventLoop: { p99Ms: 190, recentP99Ms: 190 } } : {}
      )
    );
    expect(elTwoSpikes.rc).toBe(0);
    expect(elTwoSpikes.check.verdict).toBe('pass');

    const elThreeSpikes = judgeSamples(
      makeHealthySeries((sec) =>
        sec === 300 || sec === 315 || sec === 330
          ? { eventLoop: { p99Ms: 190, recentP99Ms: 190 } }
          : {}
      )
    );
    expect(elThreeSpikes.rc).toBe(1);
    expect(elThreeSpikes.check.verdict).toBe('fail');
    expect(elThreeSpikes.check.failures[0]).toContain('event_loop_p99_sustained');

    const parkTimeoutFail = judgeSamples(
      makeHealthySeries((sec) =>
        sec >= 600 ? { eventDbBulkhead: { parkTimeouts: 1, refusedFull: 0 } } : {}
      )
    );
    expect(parkTimeoutFail.rc).toBe(1);
    expect(parkTimeoutFail.check.verdict).toBe('fail');
    expect(parkTimeoutFail.check.failures).toContain('event_db_bulkhead_park_timeouts:1');

    const refusedFullFail = judgeSamples(
      makeHealthySeries((sec) =>
        sec >= 600 ? { eventDbBulkhead: { parkTimeouts: 0, refusedFull: 2 } } : {}
      )
    );
    expect(refusedFullFail.rc).toBe(1);
    expect(refusedFullFail.check.verdict).toBe('fail');
    expect(refusedFullFail.check.failures).toContain('event_db_bulkhead_refused_full:2');
  });

  it('emits advisory warnings without failing, and supports advisory mode override', () => {
    const warn = judgeSamples(
      makeHealthySeries(() => ({
        cash: { samples: 30, p95Ms: 1950 },
        tournament: { samples: 25, p95Ms: 2400 },
        eventLoop: { p99Ms: 95, recentP99Ms: 95 },
      }))
    );
    expect(warn.rc).toBe(0);
    expect(warn.check.verdict).toBe('pass');
    expect(warn.check.warnings).toEqual([
      'cash_p95_elevated:1950.0ms>1800ms',
      'tournament_p95_elevated:2400.0ms>2200ms',
      'event_loop_p99_elevated:95.0ms>80ms',
    ]);

    const advisory = judgeSamples(
      makeHealthySeries(() => ({ cash: { samples: 30, p95Ms: 2900 } })),
      'advisory'
    );
    expect(advisory.rc).toBe(0);
    expect(advisory.check.verdict).toBe('pass');
    expect(advisory.check.status).toBe('advisory_fail');
    expect(advisory.check.wouldFail).toBe(true);
    expect(advisory.check.failures[0]).toContain('cash_p95_exceeded');
  });

  it('fails closed (verdict=fail, rc=2) when sample file is missing, empty, corrupted, or has no settled samples', () => {
    const missingScript = `set -Eeuo pipefail; source ${JSON.stringify(STANDBY_PATH)}; judge_soak_latency_regression 900 /nonexistent/latency.jsonl`;
    const missing = spawnSync('bash', ['-c', missingScript], { encoding: 'utf8' });
    expect(missing.status).toBe(2);
    expect(JSON.parse(missing.stdout)).toMatchObject({
      status: 'unreadable',
      verdict: 'fail',
      reason: 'samples_file_unreadable',
    });

    const empty = runJudge([]);
    expect(empty.rc).toBe(2);
    expect(empty.check).toMatchObject({ status: 'unreadable', verdict: 'fail' });

    const corrupted = runJudge([
      '{bad json',
      'still bad',
      JSON.stringify({ t: T0, parseError: true }),
    ]);
    expect(corrupted.rc).toBe(2);
    expect(corrupted.check).toMatchObject({
      status: 'unreadable',
      verdict: 'fail',
      reason: 'samples_corrupted',
    });

    const warmupOnly = judgeSamples(makeHealthySeries().slice(0, 5));
    expect(warmupOnly.rc).toBe(2);
    expect(warmupOnly.check).toMatchObject({
      status: 'unreadable',
      verdict: 'fail',
      reason: 'no_settled_samples',
    });
  });
});

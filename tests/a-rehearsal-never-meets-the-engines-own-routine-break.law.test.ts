/**
 * A REHEARSAL NEVER MEETS THE ENGINE'S OWN ROUTINE BREAK (2026-12-18).
 *
 * Backup run 50415063175 refused 75d6c3a9eaf (#13695) at 7:00 PM CST with
 * `swap_rehearsal_failed_from_7f6294f9a3e3`, cause `frozen_seat_capture_failed`,
 * reason `frozen_seat_boundary:active_freeze_row_unavailable`. The rehearsal
 * engine on the Backup host runs with the real clock, so it keeps the routine
 * three-hourly schedule: it called its own 7 PM CST last hand at 00:58Z, and the
 * forward swap asked for its "Deployment Recovery" break at 01:00:00Z. The seat
 * capture read the routine row (phase last_hand, no startedAt) and refused a
 * healthy build. It was never production's row: the Backup host holds no
 * production credential.
 *
 * These cases run the real shell functions of server/standby against command
 * doubles, with the exact row of that run.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = resolve(__dirname, '..');
const ENGINE = join(ROOT, 'server/standby/standby-engine.sh');
const TRIALS = join(ROOT, 'server/standby/standby-trials.sh');
const FROM = '7f6294f9a3e399c04f5173c9c0c19db3056cd7a6';
const TO = '75d6c3a9eaf51ff4960a85ac59103c76750d05cf';

// 2026-12-19T00:58:00Z, the routine announcement of the 7 PM CST cycle.
const ANNOUNCED_MS = Date.UTC(2026, 11, 19, 0, 58, 0);
const at = (iso: string) => Math.floor(Date.parse(iso) / 1000);

const ROW = {
  activeReleaseAt: null,
  announcedAt: '2026-12-19T00:58:00+00:00',
  count: 74,
  declaredBy: '7f6294f9',
  evidenceKind: 'active',
  fingerprint: '6132d2c465b77450cb808df6521018bf',
  frozen: true,
  observationStartedAt: '2026-12-19T01:00:00.010215+00:00',
  observedAt: '2026-12-19T01:00:00.018145+00:00',
  phase: 'last_hand',
  reason: 'Scheduled Engine Maintenance',
  releaseAt: null,
  startedAt: null,
  tailComplete: null,
  tailContractVersion: null,
  tailRequiredSteps: null,
  token: 'e8fc7ead-8553-487e-8e3b-fa0266f68785',
};
const verdictLine = (row: Record<string, unknown> = ROW, reason = 'frozen_seat_capture_failed') =>
  JSON.stringify({
    trial: 'swap',
    verdict: 'fail',
    at: '2026-12-19T01:00:00Z',
    reason,
    rejectedSeatObservation: {
      observation: row,
      reason: 'frozen_seat_boundary:active_freeze_row_unavailable',
    },
  });

function shell(body: string, files: Record<string, string> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'routine-break-'));
  mkdirSync(join(dir, 'logs'));
  try {
    for (const [name, text] of Object.entries(files)) {
      writeFileSync(join(dir, name), text);
    }
    return spawnSync(
      'bash',
      [
        '-c',
        'source "$1"; source "$2"; STATE_DIR="$3"; LOG_DIR="$3/logs"; cd "$3"; ' + body,
        'routine-break-law',
        ENGINE,
        TRIALS,
        dir,
      ],
      { encoding: 'utf8', timeout: 20000 }
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const health = (maintenance: unknown) => JSON.stringify({ liveness: 'ok', maintenance });
const idle = (nextAnnouncementAt: unknown) => ({
  active: false,
  phase: 'idle',
  schedule: { frequency: 'three-hourly', durationMs: 300000, nextAnnouncementAt },
});

describe('the trial reads the engine schedule before it asks for its break', () => {
  const ask = (h: string, now: number, budget = 900) => {
    const r = spawnSync(
      'bash',
      [
        '-c',
        'source "$1"; source "$2"; routine_break_wait_seconds "$3" "$4" "$5"',
        'x',
        ENGINE,
        TRIALS,
        h,
        String(now),
        String(budget),
      ],
      { encoding: 'utf8', timeout: 20000 }
    );
    expect(r.status, r.stderr).toBe(0);
    return r.stdout.trim();
  };

  it('run 50415063175: at 01:00:00Z the routine break was running, so the trial waits', () => {
    const running = health({
      active: true,
      phase: 'last_hand',
      schedule: idle(ANNOUNCED_MS + 3 * 3600_000).schedule,
    });
    expect(ask(running, at('2026-12-19T01:00:00Z'))).toBe('30');
  });

  it('a routine announcement due inside the budget is waited out to its end', () => {
    // 8 minutes before the 00:58Z announcement: wait until 00:58 + 10 min.
    expect(ask(health(idle(ANNOUNCED_MS)), at('2026-12-19T00:50:00Z'))).toBe(String(8 * 60 + 600));
    // Exactly one second inside the budget still waits.
    expect(ask(health(idle(ANNOUNCED_MS)), at('2026-12-19T00:58:00Z') - 899)).toBe(
      String(899 + 600)
    );
  });

  it('a routine announcement beyond the budget waits for nothing', () => {
    expect(ask(health(idle(ANNOUNCED_MS)), at('2026-12-19T00:58:00Z') - 900)).toBe('0');
    expect(ask(health(idle(ANNOUNCED_MS + 3 * 3600_000)), at('2026-12-19T01:10:00Z'))).toBe('0');
  });

  it('an unreadable schedule is "unknown", never a wait and never a go-ahead invented from nothing', () => {
    expect(ask('', 1)).toBe('unknown');
    expect(ask('{not json', 1)).toBe('unknown');
    expect(ask(health(null), 1)).toBe('unknown');
    expect(ask(health({ active: 'yes' }), 1)).toBe('unknown');
    expect(ask(health(idle(null)), 1)).toBe('unknown');
    expect(ask(health(idle('1766105880000')), 1)).toBe('unknown');
    expect(ask(health({ active: false }), 1)).toBe('unknown');
  });
});

describe('the wait is bounded and ends when the break is over', () => {
  const waitWith = (answers: string[], deadlineOffset: number) =>
    shell(
      `
      printf '%s\\n' ${answers.map((a) => `'${a}'`).join(' ')} > answers
      echo 0 > n
      health() { local n; n=$(( $(cat n) + 1 )); echo "$n" > n; sed -n "\${n}p" answers; }
      sleep() { echo "sleep $1" >> sleeps; }
      log() { echo "log $*" >> sleeps; }
      wait_clear_of_routine_break 900 $(( $(date +%s) + ${deadlineOffset} ))
      echo "reads=$(cat n)"; cat sleeps 2>/dev/null || true`
    );

  it('waits while the routine break runs, then goes once the next one is hours away', () => {
    const running = health({ active: true, phase: 'counting_down' });
    const after = health(idle(Date.now() + 3 * 3600_000));
    const r = waitWith([running, running, after], 1800);
    expect(r.status, r.stderr).toBe(0);
    const lines = r.stdout.trim().split('\n');
    expect(lines[0]).toBe('reads=3');
    expect(lines.filter((l) => l.startsWith('sleep '))).toEqual(['sleep 30', 'sleep 30']);
  });

  it('never sleeps more than a minute between reads', () => {
    const soon = health(idle(Date.now() + 120_000));
    const after = health(idle(Date.now() + 3 * 3600_000));
    const r = waitWith([soon, after], 1800);
    expect(r.stdout).toContain('sleep 60');
  });

  it('goes ahead at the deadline and says so', () => {
    const running = health({ active: true, phase: 'counting_down' });
    const r = waitWith([running, running, running], -1);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain('reads=1');
    expect(r.stdout).toContain('still due inside this trial');
    expect(r.stdout).not.toContain('sleep ');
  });

  it('an unreadable engine waits for nothing, exactly as before', () => {
    const r = waitWith(['', ''], 1800);
    expect(r.stdout).toContain('reads=1');
    expect(r.stdout).not.toContain('sleep ');
  });

  it('both trials that ask for a break wait first, and the swap reports how long', () => {
    const trials = readFileSync(TRIALS, 'utf8');
    const swap = trials.slice(
      trials.indexOf('trial_swap() {'),
      trials.indexOf('trial_table_kill() {')
    );
    expect(swap.indexOf('wait_clear_of_routine_break 900')).toBeGreaterThan(-1);
    expect(swap.indexOf('wait_clear_of_routine_break 900')).toBeLessThan(
      swap.indexOf('start_player_witness "$from"')
    );
    expect(swap.indexOf('wait_clear_of_routine_break 900')).toBeLessThan(
      swap.indexOf('request_break')
    );
    expect(swap).toContain('secondsRoutineBreakWait');
    const brk = trials.slice(trials.indexOf('trial_break() {'));
    expect(brk.indexOf('wait_clear_of_routine_break 900')).toBeGreaterThan(-1);
    expect(brk.indexOf('wait_clear_of_routine_break 900')).toBeLessThan(
      brk.indexOf('request_break')
    );
    // The seat boundary itself is unchanged: only counting_down is a capture.
    expect(trials).toContain(
      "require(current['evidenceKind'] == 'active' and current['phase'] == 'counting_down', 'active_freeze_row_unavailable')"
    );
  });
});

describe('a meeting with the routine break is rehearsed once more; nothing else is', () => {
  const collided = (line: string, conns = 'null') =>
    shell(
      `printf '%s' '${line}' > out; SWAP_PEAK_DB_CONNECTIONS='${conns}'; rehearsal_collided_with_routine_break "$(cat out)" && echo yes || echo no`
    ).stdout.trim();

  it("run 50415063175's exact verdict is a meeting with the routine break", () => {
    expect(collided(verdictLine())).toBe('yes');
  });

  it.each([
    [
      "the trial's own Deployment Recovery break",
      verdictLine({ ...ROW, reason: 'Deployment Recovery' }),
    ],
    ['a row that was not frozen', verdictLine({ ...ROW, frozen: false })],
    ['a certified tail', verdictLine({ ...ROW, evidenceKind: 'certified_tail' })],
    ['a thawing phase', verdictLine({ ...ROW, phase: 'resuming' })],
    ['another cause', verdictLine(ROW, 'frozen_seat_boundary_failed')],
    ['no verdict line at all', 'boot failed'],
  ])('is not a meeting when it is %s', (_name, line) => {
    expect(collided(line)).toBe('no');
  });

  it('a database connection breach is a real failure', () => {
    expect(collided(verdictLine(), '{"status":"fail"}')).toBe('no');
  });

  const once = (line: string, requested = 0, captured = 0) =>
    shell(`
      printf '%s' '${line}' > out
      log() { :; }
      certified_player_swap() { echo "swap $1 $2" >> calls; echo '{"trial":"swap","verdict":"pass"}'; }
      docker() { echo "docker $*" >> calls; }
      wait_clear_of_routine_break() { echo "wait $1" >> calls; ROUTINE_BREAK_WAITED=0; }
      request_break() { echo "break" >> calls; return ${requested}; }
      capture_frozen_seats() { echo "park $2" >> calls; return ${captured}; }
      rc=0; rehearse_once_more forward ${FROM} ${TO} out || rc=$?
      echo "rc=$rc"; cat calls 2>/dev/null || true`);

  // Run 51256224468: stopped while dealing, the candidate missed its shutdown
  // deadline and was refused for it after both directions had passed.
  const seatLeft =
    '{"trial":"swap","verdict":"fail","reason":"witness_seat_left","swapItself":"pass","reasons":""}';
  it.each([
    ['met the routine break', verdictLine()],
    ['only lost its witness', seatLeft],
  ])('one that %s parks every hand inside a break before the engine is stopped', (_n, line) => {
    const r = once(line);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout.trim().split('\n')).toEqual([
      'rc=0',
      'wait 900',
      'break',
      'park drained',
      'docker stop -t 60 club-arena-engine-standby',
      `swap ${FROM} ${TO}`,
    ]);
  });

  it('a break that is refused or never parks still stops the engine, exactly as before', () => {
    for (const [requested, captured, asked] of [
      [1, 0, ['break']],
      [0, 1, ['break', 'park drained']],
    ] as const) {
      expect(once(seatLeft, requested, captured).stdout.trim().split('\n')).toEqual([
        'rc=0',
        'wait 900',
        ...asked,
        'docker stop -t 60 club-arena-engine-standby',
        `swap ${FROM} ${TO}`,
      ]);
    }
  });

  it('any other cause gets no extra attempt', () => {
    const r = once(verdictLine({ ...ROW, reason: 'Deployment Recovery' }));
    expect(r.stdout.trim()).toBe('rc=1');
  });

  it('both rehearsal directions use the single dispatcher, so a direction never gets two extra attempts', () => {
    const engine = readFileSync(ENGINE, 'utf8');
    expect(engine).toContain(
      'elif rehearse_once_more rollback "$sha" "$serving" "$swap_out"; then'
    );
    expect(engine).toContain('elif rehearse_once_more forward "$serving" "$sha" "$swap_out"; then');
    expect(engine).not.toMatch(/elif rehearse_once_more_with_a_new_witness (rollback|forward)/);
    expect(engine).not.toMatch(
      /elif rehearse_once_more_after_the_routine_break (rollback|forward)/
    );
  });
});

// Runs 50989327320, 51059097911 and 51146029378 each read the trial's own
// break 120.01 to 120.02 s after its announcement: frozen by the clock, not yet
// counting_down by the engine. Each refused the build.
describe("a capture between the freeze and the engine's countdown waits for the countdown", () => {
  const starting = {
    ...ROW,
    announcedAt: '2026-12-22T07:20:16.021+00:00',
    observationStartedAt: '2026-12-22T07:22:16.034504+00:00',
    observedAt: '2026-12-22T07:22:16.039455+00:00',
    reason: 'Deployment Recovery',
    token: '93a9b351-f6d1-4dc4-9c64-480fbe92b2d1',
  };
  const counting = {
    ...starting,
    observationStartedAt: '2026-12-22T07:22:17.034504+00:00',
    observedAt: '2026-12-22T07:22:17.039455+00:00',
    phase: 'counting_down',
    startedAt: '2026-12-22T07:22:16.1+00:00',
    releaseAt: '2026-12-22T07:27:16.1+00:00',
  };
  const capture = (rows: unknown[]) =>
    shell(
      `clock=1000; echo 0 > n
      date() { echo "$clock"; }
      sleep() { clock=$((clock + 1)); }
      frozen_seat_snapshot() {
        local n; n=$(($(cat n) + 1)); [ ! -f "row$n" ] || echo "$n" > n
        cat "row$(cat n)"
      }
      rc=0; capture_frozen_seats 1010 || rc=$?
      echo "rc=$rc"; echo "\${FROZEN_SEATS:-none}"; echo "$FROZEN_SEATS_REJECTION"`,
      Object.fromEntries(rows.map((row, i) => [`row${i + 1}`, JSON.stringify(row)]))
    );

  it('takes the boundary from the countdown row, not from the row before it', () => {
    const r = capture([starting, starting, counting]);
    const [rc, seats] = r.stdout.trim().split('\n');
    expect(rc, r.stderr).toBe('rc=0');
    expect(JSON.parse(seats)).toEqual(counting);
  });

  it('an engine that never starts its countdown is refused at the deadline, by name', () => {
    const [rc, seats, rejection] = capture([starting]).stdout.trim().split('\n');
    expect([rc, seats]).toEqual(['rc=1', 'none']);
    expect(JSON.parse(rejection).reason).toBe('freeze_never_started_counting_down');
  });

  it.each([
    ['the routine break', { ...starting, reason: ROW.reason }],
    ['a row with no owner token', { ...starting, token: null }],
    ['a half-written countdown', { ...starting, startedAt: counting.startedAt }],
    ['another phase', { ...starting, phase: 'resuming' }],
  ])('%s is still refused at once', (_name, row) => {
    const [rc, , rejection] = capture([row, counting]).stdout.trim().split('\n');
    expect(rc).toBe('rc=1');
    expect(JSON.parse(rejection).reason).toMatch(/^frozen_seat_boundary:/);
  });

  it('is never accepted once a boundary is held', () => {
    const r = shell(
      `frozen_seat_state '${JSON.stringify(starting)}' '${JSON.stringify(counting)}' poll`
    );
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain('active_freeze_row_unavailable');
  });
});

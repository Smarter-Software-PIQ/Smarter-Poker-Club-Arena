/**
 * A FROZEN TOURNAMENT PAGES, WITH ITS NAME, INSIDE FIVE MINUTES
 * (owner order, 2026-12-30: "THIS CAN NEVER EVER EVER HAPPEN AGAIN").
 *
 * 20:45 to 21:25 Chicago on 2026-12-30 the Nightly 35K (8dc7e413, 83 tables,
 * 669 players) was handed to a successor generation by its own stall watchdog
 * about nine times in 40 minutes, its database lane sat throttled with over
 * 200 calls parked while the database answered in about 100 ms, and busted
 * players waited up to 25 minutes to be recorded out. Nothing paged for it:
 *
 *   - each hand-off was a reportError line, and reportError is console output;
 *   - every bulkhead rule was a warning with no tournament in it;
 *   - the bust wait clock lived in the manager each hand-off replaced;
 *   - MttPlayStopped and fn_ca_tournament_dark_while_running need an event
 *     that deals nothing, and a few tables dealt between restarts.
 *
 * This law keeps the whole chain: the engine counts the three facts outside
 * any manager and publishes them with the tournament's id only while it is in
 * trouble; three critical rules read them at the bounds written here; each
 * rule has an owner, a runbook, a promtool fixture that CI runs, and the break
 * guard; and GameServer still feeds the counters at every watchdog door.
 *
 * Registry: docs/laws.d/server-src-observability-aFrozenTournamentPagesWithItsName.md
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  EventDatabaseBulkhead,
  EVENT_DB_STARVED_CLEAR_MS,
  type EventDbPermit,
} from '../services/supabase/eventDatabaseBulkhead.js';
import {
  HANDOFF_WINDOW_MS,
  SUCCESSOR_CLEAN_CONFIRM_MS,
  TROUBLE_SERIES_CAP,
  TournamentFreezeSignals,
  UNOBSERVED_FORGET_MS,
  UNWITNESSED_SILENCE_MS,
} from './tournamentFreezeSignals.js';

const ROOT = join(__dirname, '..', '..', '..');
const read = (path: string): string => readFileSync(join(ROOT, path), 'utf8');
const T = '8dc7e413-de2f-40fe-be2b-8e819e709e5a';
const MIN = 60_000;
const value = (lines: string[], series: string): number | undefined => {
  const line = lines.find((l) => l.startsWith(`${series} `));
  return line === undefined ? undefined : Number(line.slice(series.length + 1));
};

describe('the engine counts a restart loop outside the manager it restarts', () => {
  it('two watchdog hand-offs inside ten minutes are one named series reading 2', () => {
    const signals = new TournamentFreezeSignals();
    const t0 = 1_000_000;
    signals.noteWatchdogHandoff(T, 'stalled_bust_stage', t0);
    expect(
      value(
        signals.prometheusLines(t0),
        `poker_tournament_watchdog_handoffs_10m{tournament_id="${T}"}`
      )
    ).toBe(1);
    expect(value(signals.prometheusLines(t0), 'poker_tournament_restart_loop_tournaments')).toBe(0);
    signals.noteWatchdogHandoff(T, 'manager_rebuilt', t0 + 4 * MIN);
    const lines = signals.prometheusLines(t0 + 4 * MIN);
    expect(value(lines, `poker_tournament_watchdog_handoffs_10m{tournament_id="${T}"}`)).toBe(2);
    expect(value(lines, 'poker_tournament_restart_loop_tournaments')).toBe(1);
    expect(
      value(lines, 'poker_tournament_watchdog_handoffs_total{reason="stalled_bust_stage"}')
    ).toBe(1);
    expect(value(lines, 'poker_tournament_watchdog_handoffs_total{reason="manager_rebuilt"}')).toBe(
      1
    );
  });

  it('a hand-off older than the window is not part of a loop, and its series ends', () => {
    const signals = new TournamentFreezeSignals();
    signals.noteWatchdogHandoff(T, 'stuck_table', 0);
    signals.noteWatchdogHandoff(T, 'stuck_table', HANDOFF_WINDOW_MS + 1);
    expect(signals.handoffsInWindow(T, HANDOFF_WINDOW_MS + 1)).toBe(1);
    const later = signals.prometheusLines(2 * HANDOFF_WINDOW_MS + 2);
    expect(later.some((l) => l.includes('tournament_id='))).toBe(false);
    // The totals stay, so a rule that reads them never reads nothing.
    expect(value(later, 'poker_tournament_watchdog_handoffs_total{reason="stuck_table"}')).toBe(2);
  });

  it('a healthy fleet publishes no per-tournament series, and trouble is capped', () => {
    const signals = new TournamentFreezeSignals();
    const healthy = signals.prometheusLines(0);
    expect(healthy.some((l) => l.includes('tournament_id='))).toBe(false);
    expect(value(healthy, 'poker_tournament_restart_loop_tournaments')).toBe(0);
    expect(value(healthy, 'poker_tournament_unrecorded_bust_oldest_seconds')).toBe(0);
    for (let i = 0; i < TROUBLE_SERIES_CAP + 15; i++)
      signals.noteWatchdogHandoff(`event-${i}`, 'stuck_table', 0);
    expect(
      signals
        .prometheusLines(1)
        .filter((l) => l.startsWith('poker_tournament_watchdog_handoffs_10m{'))
    ).toHaveLength(TROUBLE_SERIES_CAP);
  });
});

describe('the bust wait survives the hand-off that used to erase it', () => {
  const first = {};
  const successor = {};
  const waiting = (ms: number) => ({ msBustWaiting: ms, msSweepInFlight: ms });

  it('a successor that finds busts still waiting continues the first clock', () => {
    const signals = new TournamentFreezeSignals();
    signals.observeBustStage(T, first, waiting(2 * MIN), false, 10 * MIN);
    // Handed on; the successor starts its own clock from zero three minutes later.
    signals.observeBustStage(T, successor, waiting(5_000), false, 13 * MIN);
    expect(signals.unrecordedBustMs(T, 13 * MIN)).toBe(5 * MIN);
    expect(
      value(
        signals.prometheusLines(13 * MIN),
        `poker_tournament_unrecorded_bust_seconds{tournament_id="${T}"}`
      )
    ).toBe(300);
    expect(
      value(signals.prometheusLines(13 * MIN), 'poker_tournament_unrecorded_bust_oldest_seconds')
    ).toBe(300);
  });

  it('a successor whose sweep has run a minute cannot vouch that the busts are gone', () => {
    const signals = new TournamentFreezeSignals();
    signals.observeBustStage(T, first, waiting(2 * MIN), false, 10 * MIN);
    for (let at = 11 * MIN; at <= 16 * MIN; at += 15_000)
      signals.observeBustStage(
        T,
        successor,
        { msBustWaiting: 0, msSweepInFlight: 90_000 },
        false,
        at
      );
    expect(signals.unrecordedBustMs(T, 16 * MIN)).toBe(8 * MIN);
  });

  it('a recorded bust ends the wait: at once for the reporter, after a confirmed clean stage for a successor', () => {
    const cured = new TournamentFreezeSignals();
    cured.observeBustStage(T, first, waiting(90_000), false, 10 * MIN);
    cured.observeBustStage(T, first, null, false, 10 * MIN + 15_000);
    expect(cured.unrecordedBustMs(T, 10 * MIN + 15_000)).toBe(0);

    const handed = new TournamentFreezeSignals();
    handed.observeBustStage(T, first, waiting(2 * MIN), false, 10 * MIN);
    handed.observeBustStage(T, successor, null, false, 12 * MIN);
    expect(handed.unrecordedBustMs(T, 12 * MIN)).toBe(4 * MIN);
    handed.observeBustStage(T, successor, null, false, 12 * MIN + SUCCESSOR_CLEAN_CONFIRM_MS);
    expect(handed.unrecordedBustMs(T, 12 * MIN + SUCCESSOR_CLEAN_CONFIRM_MS)).toBe(0);

    // The reporter recorded one bust of several: its clock moved, so the wait restarts there.
    const progress = new TournamentFreezeSignals();
    progress.observeBustStage(T, first, waiting(3 * MIN), false, 10 * MIN);
    progress.observeBustStage(T, first, waiting(2_000), false, 10 * MIN + 15_000);
    expect(progress.unrecordedBustMs(T, 10 * MIN + 15_000)).toBe(2_000);
  });

  it('a break holds the wait still, so the synchronized :55 break never pages', () => {
    const signals = new TournamentFreezeSignals();
    signals.observeBustStage(T, first, waiting(MIN), false, 54 * MIN);
    for (let at = 54 * MIN + 15_000; at <= 60 * MIN; at += 15_000)
      signals.observeBustStage(T, first, waiting(at - 53 * MIN), true, at);
    expect(signals.unrecordedBustMs(T, 60 * MIN)).toBe(MIN);
  });
});

/**
 * A FINISHED TOURNAMENT IS NEVER PAGED AS FROZEN (owner order, 2026-12-31).
 *
 * 01:49 to 02:05 Chicago on 2026-12-31 three heads-up Sit & Gos (PLO4 Heads-Up 2
 * f632cb4e, NLH Heads-Up 1 Turbo 4d2e30b9 and 5d96876c) each finished and paid
 * in full within two seconds of their last bust. One watchdog pass read each
 * manager inside those two seconds and opened a bust wait; the manager left
 * with its finished event, nothing ended the wait, and
 * TournamentBustsNotRecorded paged "frozen" five minutes after each had ended.
 */
describe('a finished tournament has no bust waiting and is never paged as frozen', () => {
  const manager = {};
  const successor = {};
  const SNG = 'f632cb4e-1d5c-420e-8308-436310d219f2';
  const series = `poker_tournament_unrecorded_bust_seconds{tournament_id="${SNG}"}`;
  const OLDEST = 'poker_tournament_unrecorded_bust_oldest_seconds';
  const perEvent = (lines: string[]) =>
    lines.filter((l) => l.startsWith('poker_tournament_unrecorded_bust_seconds{'));

  it('the 2026-12-31 page: a wait opened two seconds before the finish is never published once the manager is gone', () => {
    const signals = new TournamentFreezeSignals();
    // The one pass that caught the final bust mid-recording; no manager reports again.
    signals.observeBustStage(SNG, manager, { msBustWaiting: 1_500, msSweepInFlight: 0 }, false, 0);
    for (let at = 15_000; at <= UNOBSERVED_FORGET_MS + MIN; at += 15_000) {
      const lines = signals.prometheusLines(at);
      // Past the silence bound nothing is published at any scrape; before it the wait is under a minute.
      expect(perEvent(lines), `scrape at ${at} ms`).toEqual([]);
      if (at >= UNWITNESSED_SILENCE_MS) expect(value(lines, OLDEST), `oldest at ${at} ms`).toBe(0);
    }
    // 240 seconds held for a minute is the page: at five and six minutes there is no series to hold.
    expect(signals.witnessedUnrecordedBustMs(SNG, 5 * MIN)).toBe(0);
    expect(signals.witnessedUnrecordedBustMs(SNG, 6 * MIN)).toBe(0);
  });

  it('a committed finish ends the wait at once, with the hand-off count', () => {
    const signals = new TournamentFreezeSignals();
    signals.observeBustStage(
      SNG,
      manager,
      { msBustWaiting: 3 * MIN, msSweepInFlight: 0 },
      false,
      10 * MIN
    );
    signals.noteWatchdogHandoff(SNG, 'stalled_bust_stage', 10 * MIN);
    expect(value(signals.prometheusLines(10 * MIN), series)).toBe(180);
    signals.forget(SNG);
    const after = signals.prometheusLines(10 * MIN + 1);
    expect(value(after, series)).toBeUndefined();
    expect(value(after, OLDEST)).toBe(0);
    expect(signals.handoffsInWindow(SNG, 10 * MIN + 1)).toBe(0);
  });

  it('a real stall still pages: a live manager reporting keeps the series, and a successor continues the clock through the silence', () => {
    const signals = new TournamentFreezeSignals();
    for (let at = 0; at <= 5 * MIN; at += 5_000)
      signals.observeBustStage(
        SNG,
        manager,
        { msBustWaiting: MIN + at, msSweepInFlight: 0 },
        false,
        at
      );
    expect(value(signals.prometheusLines(5 * MIN), series)).toBe(360);
    // Handed on: two minutes with no manager, withheld, not erased.
    expect(value(signals.prometheusLines(7 * MIN), series)).toBeUndefined();
    signals.observeBustStage(
      SNG,
      successor,
      { msBustWaiting: 2_000, msSweepInFlight: 2_000 },
      false,
      7 * MIN
    );
    expect(value(signals.prometheusLines(7 * MIN), series)).toBe(480);
  });

  it('the manager ends its own bust clock where the finish commits, and GameServer forgets a finished event before it observes it', () => {
    const eliminations = read('server/src/tournament/TournamentManagerEliminations.ts');
    const commits = eliminations.split('this.committedFinishReceipt = receipt;').length - 1;
    expect(commits).toBeGreaterThanOrEqual(2);
    // Every place the finish receipt is committed also ends the bust clock.
    expect(
      eliminations.split('this.noteFinishCommitted();\n    this.committedFinishReceipt = receipt;')
        .length - 1
    ).toBe(commits);
    expect(eliminations).toMatch(
      /private noteFinishCommitted\(\): void \{\s*this\.finishCommitted = true;\s*this\.bustAwaitingSinceMs = 0;\s*this\.knockoutWaits\?\.clear\(\);\s*\}/
    );
    // The latch is never cleared: nothing assigns it false after its declaration.
    expect(eliminations.split('this.finishCommitted = ').length - 1).toBe(1);
    const server = read('server/src/GameServer.ts');
    expect(server).toMatch(
      /if \(manager\.hasCommittedFinish\?\.\(\) === true\) tournamentFreezeSignals\.forget\(tournamentId\);\s*else if \(manager\.isRunning\?\.\(\) !== false\)\s*tournamentFreezeSignals\.observeBustStage\(/
    );
    // The published number is the witnessed one, for the named series and the oldest alike.
    const source = read('server/src/observability/tournamentFreezeSignals.ts');
    expect(source).toContain('this.witnessedUnrecordedBustMs(id, now)');
    expect(source).not.toContain('Math.max(0, now - wait.since)] as const');
  });
});

describe('a database lane throttled with calls parked is timed and named', () => {
  it('publishes the starved time with the tournament id, survives one clear scrape, and ends when the lane recovers', async () => {
    let now = 0;
    const bulkhead = new EventDatabaseBulkhead({
      maxPerEvent: 4,
      minPerEvent: 2,
      maxAllEvents: 8,
      now: () => now,
      log: () => {},
    });
    const held = [0, 1, 2, 3].map(() => bulkhead.acquire(T) as EventDbPermit);
    // Two slow answers on a busy lane: the bound is lowered.
    bulkhead.release(held[0]!, 'congested');
    bulkhead.release(held[1]!, 'congested');
    expect(bulkhead.snapshot().events[0]!.limit).toBeLessThan(4);
    const parked = [0, 1, 2].map(() => {
      const p = bulkhead.acquire(T) as Promise<EventDbPermit>;
      p.catch(() => {});
      return p;
    });
    expect(bulkhead.snapshot().events[0]!.parked).toBeGreaterThan(0);

    const series = `poker_event_db_bulkhead_lane_starved_seconds{tournament_id="${T}"}`;
    expect(value(bulkhead.toPrometheusLines(), series)).toBeUndefined();
    expect(
      value(bulkhead.toPrometheusLines(), 'poker_event_db_bulkhead_lane_starved_oldest_seconds')
    ).toBe(0);
    now = 3 * MIN;
    const starved = bulkhead.toPrometheusLines();
    expect(value(starved, series)).toBe(180);
    expect(value(starved, 'poker_event_db_bulkhead_lane_starved_oldest_seconds')).toBe(180);
    expect(parked).toHaveLength(3);
    expect(EVENT_DB_STARVED_CLEAR_MS).toBe(30_000);
  });

  it('a healthy bulkhead publishes no per-tournament series', () => {
    const bulkhead = new EventDatabaseBulkhead({ now: () => 0, log: () => {} });
    const permit = bulkhead.acquire(T) as EventDbPermit;
    const lines = bulkhead.toPrometheusLines();
    expect(lines.some((l) => l.includes('tournament_id='))).toBe(false);
    expect(value(lines, 'poker_event_db_bulkhead_lane_starved_oldest_seconds')).toBe(0);
    bulkhead.release(permit, 'ok');
  });
});

describe('three critical rules read those series, and nothing can drop them quietly', () => {
  const rules = read('infra/monitoring/tournament-rules.yml');
  const block = (alert: string): string => {
    const start = rules.indexOf(`- alert: ${alert}\n`);
    expect(start, `${alert} is missing from tournament-rules.yml`).toBeGreaterThan(-1);
    const next = rules.indexOf('\n      - alert: ', start + 1);
    return rules.slice(start, next === -1 ? undefined : next);
  };
  const BREAK_GUARD = 'unless on() max_over_time(poker_maintenance_break_active[6m]) == 1';
  const PAGES = [
    'TournamentRestartLoop',
    'TournamentDatabaseLaneStarved',
    'TournamentBustsNotRecorded',
  ];

  it('each is critical, belongs to tournaments, names the event, carries the break guard and a runbook', () => {
    for (const alert of PAGES) {
      const text = block(alert);
      expect(text, alert).toMatch(/severity: critical/);
      expect(text, alert).toMatch(/component: tournament/);
      expect(text, alert).toContain('{{ $labels.tournament_id }}');
      expect(text, alert).toContain(BREAK_GUARD);
      expect(text, alert).toContain("runbook: 'docs/runbooks/tournament-frozen.md'");
      expect(text, alert).toMatch(/keep_firing_for: 10m/);
    }
    expect(existsSync(join(ROOT, 'docs/runbooks/tournament-frozen.md'))).toBe(true);
  });

  it('each fires inside five minutes: the bounds are the ones written here', () => {
    const loop = block('TournamentRestartLoop');
    expect(loop).toContain('(poker_tournament_watchdog_handoffs_10m >= 2)');
    expect(loop).not.toMatch(/^\s+for:/m);
    const lane = block('TournamentDatabaseLaneStarved');
    expect(lane).toContain('poker_event_db_bulkhead_lane_starved_seconds >= 180');
    expect(lane).toContain('and on() poker_event_db_bulkhead_transit_floor_ms >= 0');
    expect(lane).not.toMatch(/^\s+for:/m);
    const busts = block('TournamentBustsNotRecorded');
    expect(busts).toContain('(poker_tournament_unrecorded_bust_seconds >= 240)');
    expect(busts).toMatch(/^\s+for: 1m$/m);
  });

  it('a starved lane with no database measurement is recorded as a warning, never the page', () => {
    const silent = block('TournamentDatabaseLaneStarvedDatabaseSilent');
    expect(silent).toMatch(/severity: warning/);
    expect(silent).toContain('and on() poker_event_db_bulkhead_transit_floor_ms < 0');
  });

  it('every rule has an owner, and the promtool fixture is one CI runs', () => {
    const owners = JSON.parse(read('infra/monitoring/alert-owners.json')) as {
      alerts: Record<string, { incidentClass?: string }>;
    };
    for (const alert of [...PAGES, 'TournamentDatabaseLaneStarvedDatabaseSilent'])
      expect(owners.alerts[alert]?.incidentClass, alert).toBe('tournament_lifecycle');
    const fixture = read('tests/monitoring/tournament-frozen.test.yml');
    for (const alert of PAGES) expect(fixture).toContain(`alertname: ${alert}`);
    expect(fixture).toContain("- series: 'poker_maintenance_break_active'\n        values: '1x80'");
    expect(read('scripts/ci/test-slo-stall-duration.sh')).toContain('tournament-frozen.test.yml');
  });

  it('GameServer feeds the counters at every watchdog door and publishes them on /metrics', () => {
    const server = read('server/src/GameServer.ts');
    expect(server).toContain('...tournamentFreezeSignals.prometheusLines(),');
    expect(server).toContain(
      "tournamentFreezeSignals.noteWatchdogHandoff(tournamentId, 'stuck_table', now);"
    );
    expect(server).toContain(
      "tournamentFreezeSignals.noteWatchdogHandoff(tournamentId, 'stalled_bust_stage', now);"
    );
    expect(server).toContain(
      "tournamentFreezeSignals.noteWatchdogHandoff(tournamentId, 'manager_rebuilt', nowMs);"
    );
    expect(server).toMatch(
      /tournamentFreezeSignals\.observeBustStage\(\s*tournamentId,\s*manager,/
    );
    // Every reportError that announces a watchdog hand-off is followed by its count.
    for (const key of [
      'GameServer.stuck_tournament_successor_drain_requested',
      'GameServer.stalled_elimination_successor_drain_requested',
    ]) {
      const at = server.indexOf(`'${key}'`);
      expect(at, key).toBeGreaterThan(-1);
      // The count comes before the next report, so it belongs to this hand-off.
      const counted = server.indexOf('tournamentFreezeSignals.noteWatchdogHandoff(', at);
      const nextReport = server.indexOf('reportError(', at);
      expect(counted, key).toBeGreaterThan(at);
      expect(nextReport === -1 || counted < nextReport, key).toBe(true);
    }
    // The pause the bust clock honours is the break and the maintenance freeze.
    expect(server).toContain('isMaintenanceFrozen() || manager.isOnBreak?.() === true');
  });
});

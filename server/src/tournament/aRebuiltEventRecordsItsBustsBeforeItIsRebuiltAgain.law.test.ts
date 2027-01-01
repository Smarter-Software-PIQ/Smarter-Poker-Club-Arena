import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { GameServer } from '../GameServer.js';
import { raiseFinancialAlert } from '../services/financialAlerts.js';

/*
 * Nightly 35K 8dc7e413, 2026-12-31: 83 tables, rebuilt every four to five minutes from
 * 03:05Z. Each new manager needed about four minutes to reach the bust stage, and two
 * minutes of a waiting bust handed the event on again, so no bust was ever recorded.
 */
vi.mock('../services/financialAlerts.js', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  raiseFinancialAlert: vi.fn(async () => undefined),
}));

const EVENT = '8dc7e413-de2f-40fe-be2b-8e819e709e5a';
const MIN = 60_000;
const T0 = Date.UTC(2026, 11, 31, 3, 5, 52);
/** The rebuilt manager's first pass over the busts, measured on 2026-12-31. */
const FIRST_BUST_PASS_MS = 4 * MIN + 41_000;

let now = T0;
beforeEach(() => {
  now = T0;
  vi.spyOn(Date, 'now').mockImplementation(() => now);
  vi.mocked(raiseFinancialAlert).mockClear();
});
afterEach(() => vi.restoreAllMocks());

function generation(name: string, startedAt: number, firstPassAfterMs: number) {
  const m = {
    name,
    recordedAt: 0,
    getTableIds: () => [],
    getTablesFailingAdmission: () => [],
    getTournamentLeaseGeneration: () => name,
    getLastBustRecordedAtMs: () => m.recordedAt,
    getStalledEliminationSweep: () => {
      if (now - startedAt >= firstPassAfterMs) m.recordedAt = startedAt + firstPassAfterMs;
      if (m.recordedAt > 0) return null;
      return { msInFlight: 0, msBustWaiting: now - startedAt, stage: 1, step: null, msInStep: 0 };
    },
    requestSuccessorForStalledEliminationSweep: vi.fn(() => true),
  };
  return m;
}

/** Runs the pass every five seconds; a hand-off is answered by a fresh generation. */
function play(minutes: number, firstPassAfterMs: number) {
  const server = Object.create(GameServer.prototype) as any;
  server.tableEngines = new Map();
  const generations = [generation('g0', T0, Infinity)];
  server.tournamentEngines = new Map([[EVENT, generations[0]]]);
  const handedOnAt: number[] = [];
  for (; now < T0 + minutes * MIN; now += 5_000) {
    const live = generations[generations.length - 1]!;
    server.escalateStuckTournamentTables(now);
    if (live.requestSuccessorForStalledEliminationSweep.mock.calls.length > 0) {
      handedOnAt.push(now - T0);
      const next = generation(`g${generations.length}`, now, firstPassAfterMs);
      generations.push(next);
      server.tournamentEngines.set(EVENT, next);
    }
  }
  return { handedOnAt, live: generations[generations.length - 1]! };
}

describe('a rebuilt event records its busts before it is rebuilt again', () => {
  it('replays the Nightly 35K: one hand-off, then the successor records the busts', () => {
    const { handedOnAt, live } = play(30, FIRST_BUST_PASS_MS);
    expect(handedOnAt).toEqual([2 * MIN]);
    expect(live.recordedAt).toBeGreaterThan(0);
  });

  it('a successor that never records one is still handed on, at the ten-minute ceiling', () => {
    const { handedOnAt } = play(25, Infinity);
    expect(handedOnAt).toEqual([2 * MIN, 12 * MIN, 22 * MIN]);
  });

  it('raises one critical alert when the first hand-off did not help', () => {
    play(25, Infinity);
    expect(raiseFinancialAlert).toHaveBeenCalledTimes(1);
    expect(vi.mocked(raiseFinancialAlert).mock.calls[0]).toEqual(
      expect.arrayContaining([
        'critical',
        'GameServer.tournament_repeated_recovery_refused',
        `tournament-repeated-recovery:${EVENT}`,
        EVENT,
      ])
    );
  });

  it('a bust the successor recorded makes its next stall a new one, at two minutes', () => {
    const server = Object.create(GameServer.prototype) as any;
    server.tableEngines = new Map();
    server.stalledSweepUncuredHandoffs = new Map([[EVENT, { atMs: T0, generation: 'old' }]]);
    const m = generation('new', T0, Infinity) as any;
    m.getLastBustRecordedAtMs = () => T0 + 3 * MIN;
    now = T0 + 6 * MIN;
    m.getStalledEliminationSweep = () => ({
      msInFlight: 0,
      msBustWaiting: 2 * MIN,
      stage: 1,
      step: null,
      msInStep: 0,
    });
    server.tournamentEngines = new Map([[EVENT, m]]);
    server.escalateStuckTournamentTables(now);
    expect(m.requestSuccessorForStalledEliminationSweep).toHaveBeenCalledTimes(1);
  });

  it('a bust the retired manager recorded while draining does not count for its successor', () => {
    const server = Object.create(GameServer.prototype) as any;
    server.tableEngines = new Map();
    server.stalledSweepUncuredHandoffs = new Map([[EVENT, { atMs: T0, generation: 'old' }]]);
    const draining = generation('old', T0, Infinity) as any;
    draining.getLastBustRecordedAtMs = () => T0 + 10_000;
    draining.getStalledEliminationSweep = () => null;
    server.tournamentEngines = new Map([[EVENT, draining]]);
    server.escalateStuckTournamentTables(T0 + 20_000);
    expect(server.stalledSweepUncuredHandoffs.has(EVENT)).toBe(true);
  });

  it('the bust stage stamps every bust it records, and a pass that recorded nobody stamps nothing', () => {
    const source = readFileSync(
      new URL('./TournamentManagerEliminations.ts', import.meta.url),
      'utf8'
    );
    const at = source.indexOf('const noteBustResolved = (userId: string): void => {');
    expect(at).toBeGreaterThan(0);
    expect(source.slice(at, source.indexOf('};', at))).toContain(
      'this.lastBustRecordedAtMs = Date.now();'
    );
    expect(source.split('this.lastBustRecordedAtMs =')).toHaveLength(2);
  });
});

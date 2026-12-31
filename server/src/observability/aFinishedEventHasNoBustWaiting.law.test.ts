/**
 * A FINISHED EVENT HAS NO BUST WAITING TO BE RECORDED (2026-12-31).
 *
 * Between 07:54 and 08:05 UTC TournamentBustsNotRecorded fired critical for
 * four heads-up events and told the owner "Tournament Is Frozen". All four had
 * already ended: each loser was recorded within 0.1 s of the last hand and each
 * winner was paid within three seconds. The bust clock is kept outside the
 * manager so a hand-off cannot erase it, and only a later watchdog pass could
 * end it. A finished event's manager is gone before that pass, so a bust seen
 * waiting for one second counted on for up to 15 minutes. forget() existed for
 * exactly this and nothing called it.
 *
 * Registry: docs/laws.d/server-src-observability-aFinishedEventHasNoBustWaiting.md
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GameServer } from '../GameServer.js';
import { eventDatabaseBulkhead } from '../services/supabase/eventDatabaseBulkhead.js';
import { TournamentManagerBase } from '../tournament/TournamentManagerBase.js';
import { tournamentFreezeSignals } from './tournamentFreezeSignals.js';

vi.mock('../services/errorReporter.js', () => ({ reportError: vi.fn() }));
vi.mock('../services/financialAlerts.js', () => ({ raiseFinancialAlert: vi.fn(async () => {}) }));

const EVENT = '4d2e30b9-1944-4640-976d-af39b555534d';
const T0 = Date.UTC(2026, 11, 31, 7, 49, 16);
const MIN = 60_000;
/** TournamentBustsNotRecorded reads >= 240 s, held for one minute. */
const PAGE_AT = 5 * MIN;

/** The real manager methods, one second after the hand that decided the event. */
function manager() {
  const m = Object.create(TournamentManagerBase.prototype) as any;
  m.running = true;
  m.tournamentId = EVENT;
  m.tableEngines = new Map();
  m.isProcessingEliminations = false;
  m.eliminationSweepStartedAt = 0;
  m.bustAwaitingSinceMs = T0 - 1_000;
  m.blindClockTerminalCommitted = false;
  m.isOnBreak = () => false;
  m.getTableIds = () => [];
  m.getTablesFailingAdmission = () => [];
  m.getSuccessorDrainHeldAtAPark = () => null;
  m.getLastBustRecordedAtMs = () => 0;
  return m;
}

function server(m: unknown) {
  const s = Object.create(GameServer.prototype) as any;
  s.tableEngines = new Map();
  s.tournamentEngines = new Map([[EVENT, m]]);
  s.tournamentOwnedTables = new Set();
  return s;
}

const publishedSeries = (now: number): string[] =>
  tournamentFreezeSignals.prometheusLines(now).filter((l) => l.includes(EVENT));

beforeEach(() => {
  tournamentFreezeSignals.forget(EVENT);
  vi.spyOn(eventDatabaseBulkhead, 'parkedFor').mockReturnValue(0);
});
afterEach(() => {
  tournamentFreezeSignals.forget(EVENT);
  vi.restoreAllMocks();
});

describe('a finished event has no bust waiting', () => {
  it('the committed ending stops the clock even when no later pass sees the manager', () => {
    const m = manager();
    const s = server(m);
    s.escalateStuckTournamentTables(T0);
    expect(tournamentFreezeSignals.unrecordedBustMs(EVENT, T0)).toBe(1_000);

    m.retireBlindClockAfterCommittedTerminal();
    s.tournamentEngines.delete(EVENT);
    s.escalateStuckTournamentTables(T0 + PAGE_AT);

    expect(tournamentFreezeSignals.unrecordedBustMs(EVENT, T0 + PAGE_AT)).toBe(0);
    expect(publishedSeries(T0 + PAGE_AT)).toEqual([]);
  });

  it('a pass during table cleanup does not start the clock again', () => {
    const m = manager();
    const s = server(m);
    s.escalateStuckTournamentTables(T0);
    m.retireBlindClockAfterCommittedTerminal();
    // The manager still holds the last bust's clock while it closes tables.
    expect(m.getStalledEliminationSweep(T0 + 15_000).msBustWaiting).toBe(16_000);
    s.escalateStuckTournamentTables(T0 + 15_000);
    s.tournamentEngines.delete(EVENT);
    expect(publishedSeries(T0 + PAGE_AT)).toEqual([]);
  });

  it('an event that has not finished still pages when its manager is gone', () => {
    const s = server(manager());
    s.escalateStuckTournamentTables(T0);
    s.tournamentEngines.delete(EVENT);
    s.escalateStuckTournamentTables(T0 + PAGE_AT);
    expect(publishedSeries(T0 + PAGE_AT)).toEqual([
      `poker_tournament_unrecorded_bust_seconds{tournament_id="${EVENT}"} 301`,
    ]);
  });
});

/**
 * A SATELLITE SETTLEMENT REFUSED BY A TABLE BREAK FINISHES THE BREAK, AND A
 * BREAK THAT MOVES NOBODY SAYS WHY (2026-09-28).
 *
 * `fn_settle_satellite_qualifiers` writes the qualifiers' seats and
 * registrations, and `f06_source_guard` refuses those writes
 * (`F06_SOURCE_EXCLUDED`) while a table break is open on one of the event's
 * tables. Only the elimination sweep's balance stage finishes a break. The
 * qualifier check answered that refusal with 'pending', which resets the
 * sweep cursor, so the balance stage was never reached again: the settlement
 * waited for the break and the break waited for the settlement, every table
 * parked for the qualifier boundary. Production 2026-09-28: satellites
 * b165b22f, 0e1d340e and e8cc6c78, every remaining player qualifying, frozen
 * 11 to 15 hours.
 *
 * The same day, three begun breaks (fae96c1e in 6a18ddaa, 0d1ff042 in
 * 2dbd67a7, b7c61dda in 0e1d340e) held active attempts that were never
 * dispatched, and the log said nothing, because every guard in
 * `dispatchTournamentBreakMembers` answered a bare `return`.
 *
 * See docs/changelog/2026-09-28-a-qualifier-refused-by-a-break-finishes-the-break.md.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

const rpc = vi.hoisted(() => ({
  read: vi.fn(),
  settle: vi.fn(),
  report: vi.fn(),
}));
vi.mock('./satelliteQualifierRpc.js', () => ({
  readSatelliteQualifierState: rpc.read,
  requestSatelliteQualifierReceipt: rpc.settle,
}));
vi.mock('../services/errorReporter.js', () => ({
  reportError: rpc.report,
  describeError: (value: unknown) => String(value),
}));

import { readFileSync } from 'node:fs';
import { TournamentManager } from './TournamentManager.js';
import { isTableBreakExclusion } from './TournamentManagerEliminations.js';
import { SatelliteTerminalPrepareBusyError } from './terminalDurableRequest.js';
import { SatelliteSettlementRefusedError } from './satelliteSettlementRpc.js';
import { supabase } from '../services/supabase.js';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const EVENT = id(1);
const TABLE = id(3);
const BREAK = id(2);
const QUALIFYING = {
  state: 'qualifying',
  fullTicketCount: 7,
  qualifierIds: [id(11), id(12), id(13), id(14), id(15), id(16)],
};

function manager(generation = id(9)) {
  const m: any = new TournamentManager(EVENT, {} as any, generation, performance.now() + 60000);
  m.running = true;
  m.eliminationSweepDeadlineAt = 0;
  m.requestUrgentEliminationSweepAfter = vi.fn();
  return m;
}

/** A cohort satellite whose one table is parked at the qualifier boundary. */
function qualifyingSatellite() {
  const m = manager();
  const engine = {
    isRunning: () => true,
    parkForTerminalCloseout: vi.fn(async () => true),
    releaseTerminalCloseoutPause: vi.fn(),
  };
  m.isCohortSatellite = () => true;
  m.isRunning = () => true;
  m.eliminationMutationAllowed = () => true;
  m.tableEngines.set(TABLE, engine);
  m.satelliteQualifierEngines.set(TABLE, engine);
  m.gameServer.getTableEngine = () => engine;
  m.satelliteQualifierBoundaryPending = true;
  m.satelliteQualifierBoundaryGeneration = 4;
  const query: any = {
    select: () => query,
    eq: () => query,
    in: () => query,
    order: () => query,
    limit: () => query,
    gt: () => query,
    then: (resolve: any, reject: any) =>
      Promise.resolve({ data: [{ id: TABLE }], error: null }).then(resolve, reject),
  };
  vi.spyOn(supabase, 'from').mockReturnValue(query);
  rpc.read.mockResolvedValue(QUALIFYING);
  return { m, engine };
}

const begun = (): any => ({
  ok: true,
  reason: null,
  break_id: BREAK,
  tournament_id: EVENT,
  source_table_id: TABLE,
  lifecycle: '1',
  state: 'begun',
  revision: '3',
  custody_id: null,
  custody_generation: null,
  terminal_handoff_required: false,
  members: [
    {
      user_id: id(11),
      source_seat_id: id(111),
      source_seat_number: 1,
      occupancy_id: id(211),
      request_id: id(311),
      destination_table_id: id(8),
      destination_seat_number: 2,
      original_destination_table_id: id(8),
      original_destination_seat_number: 2,
      active_request_id: id(311),
      winner_request_id: null,
      winning_receipt: null,
      attempt_revision: 1,
    },
  ],
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  rpc.read.mockReset();
  rpc.settle.mockReset();
  rpc.report.mockReset();
});

describe('a qualifier settlement refused by a table break finishes the break', () => {
  it('the refusal is recognised by its code, and only by its code', () => {
    expect(isTableBreakExclusion(new SatelliteSettlementRefusedError('F06_SOURCE_EXCLUDED'))).toBe(
      true
    );
    expect(isTableBreakExclusion(new Error('refused: F06_SOURCE_EXCLUDED (55000)'))).toBe(true);
    expect(isTableBreakExclusion(new SatelliteSettlementRefusedError('F06_SOURCE_NOT_EXACT'))).toBe(
      false
    );
    expect(isTableBreakExclusion('F06_SOURCE_EXCLUDED')).toBe(false);
  });

  it.each(['park_requested', 'begun'])(
    'parks but never pays through a %s source',
    async (state) => {
      const { m, engine } = qualifyingSatellite();
      m.rememberTournamentBreak({ ...begun(), state });
      const receipt = { qualifierIds: QUALIFYING.qualifierIds };
      rpc.settle.mockResolvedValue(receipt);
      m.cleanupCommittedSatelliteQualifiers = vi.fn();
      for (let pass = 0; pass < 2; pass++) {
        expect(await m.checkSatelliteQualifierCompletion()).toBe('continue');
        expect(m.satelliteQualifierBoundaryPending).toBe(true);
        expect(engine.parkForTerminalCloseout).toHaveBeenCalledWith(0);
        expect(engine.releaseTerminalCloseoutPause).not.toHaveBeenCalled();
        expect(m.requestUrgentEliminationSweepAfter).toHaveBeenCalled();
        expect(rpc.settle).not.toHaveBeenCalled();
      }
      m.rememberTournamentBreak({ ...begun(), state: 'acknowledged' });
      expect(await m.checkSatelliteQualifierCompletion()).toBe('complete');
      expect(rpc.settle).toHaveBeenCalledTimes(1);
      expect(m.cleanupCommittedSatelliteQualifiers).toHaveBeenCalledWith(receipt);
    }
  );

  it('a stale break cannot silence the settlement door indefinitely', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-20T03:04:17.677Z'));
    const { m } = qualifyingSatellite();
    m.rememberTournamentBreak(begun());
    rpc.settle.mockRejectedValue(
      new SatelliteSettlementRefusedError('F06_SOURCE_EXCLUDED (55000)')
    );
    expect(await m.checkSatelliteQualifierCompletion()).toBe('continue');
    vi.setSystemTime(Date.now() + TournamentManager.SATELLITE_CONTENTION_GRACE_MS);
    expect(await m.checkSatelliteQualifierCompletion()).toBe('continue');
    expect(rpc.settle).toHaveBeenCalledTimes(1);
    expect(m.satelliteQualifierBoundaryPending).toBe(true);
  });

  it('F06_SOURCE_EXCLUDED lets the sweep go on to the balance stage, keeps every table parked, and asks again', async () => {
    const { m, engine } = qualifyingSatellite();
    rpc.settle.mockRejectedValue(new SatelliteSettlementRefusedError('F06_SOURCE_EXCLUDED'));
    const answer = await m.checkSatelliteQualifierCompletion();
    expect(answer).toBe('continue');
    // The boundary is still held: no dealer may deal while qualifiers are open.
    expect(m.satelliteQualifierBoundaryPending).toBe(true);
    expect(engine.releaseTerminalCloseoutPause).not.toHaveBeenCalled();
    expect(m.tournamentFinished).toBe(false);
    expect(m.requestUrgentEliminationSweepAfter).toHaveBeenCalled();
    // The refusal names its event.
    expect(rpc.report).toHaveBeenCalledWith(
      expect.any(SatelliteSettlementRefusedError),
      'Tournament.satellite_qualifiers_refused',
      expect.objectContaining({ tournamentId: EVENT, qualifierCount: 6 })
    );
  });

  it.each(['first read', 'parked read', 'settlement'] as const)(
    'a handoff during the %s leaves the bubble and receipt with the successor',
    async (phase) => {
      const { m, engine } = qualifyingSatellite();
      const successor = manager(id(10));
      const receipt = { qualifierIds: QUALIFYING.qualifierIds };
      const retire = () => {
        m.running = false;
        return { state: 'completed', receipt };
      };
      delete m.isRunning; // Use the real retired-manager authority check for this case.
      m.cleanupCommittedSatelliteQualifiers = vi.fn();
      successor.isCohortSatellite = () => true;
      successor.eliminationMutationAllowed = () => true;
      successor.cleanupCommittedSatelliteQualifiers = vi.fn().mockResolvedValue(true);
      const previousHand = vi.fn();
      const dealer = Object.assign(engine, {
        onHandComplete: previousHand,
        onPauseReady: vi.fn(),
        onRestartRequired: vi.fn(),
      });
      m.wireEliminationWake(dealer);
      if (phase === 'first read') rpc.read.mockImplementationOnce(retire);
      if (phase === 'parked read')
        rpc.read.mockResolvedValueOnce(QUALIFYING).mockImplementationOnce(retire);
      if (phase === 'settlement') rpc.settle.mockImplementationOnce(() => retire().receipt);
      expect(await m.checkSatelliteQualifierCompletion()).toBe('pending');
      const generation = m.satelliteQualifierBoundaryGeneration;
      const reportBust = previousHand.mock.calls[0][0];
      reportBust(TABLE, [{ userId: id(20), stack: 0 }]);
      reportBust(TABLE, [{ userId: id(20), stack: 0 }]);
      expect(m.satelliteQualifierBoundaryGeneration).toBe(generation);
      expect(m.cleanupCommittedSatelliteQualifiers).not.toHaveBeenCalled();
      rpc.read.mockResolvedValueOnce({ state: 'completed', receipt });
      expect(await successor.checkSatelliteQualifierCompletion()).toBe('complete');
      expect(successor.cleanupCommittedSatelliteQualifiers).toHaveBeenCalledWith(receipt);
      expect(rpc.settle).toHaveBeenCalledTimes(phase === 'settlement' ? 1 : 0);
      expect(engine.releaseTerminalCloseoutPause).not.toHaveBeenCalled();
    }
  );

  it('re-arms an unsent busy cohort on its original held boundary', async () => {
    const { m, engine } = qualifyingSatellite();
    rpc.settle.mockRejectedValue(new SatelliteTerminalPrepareBusyError());
    expect(await m.checkSatelliteQualifierCompletion()).toBe('pending');
    expect(m.satelliteQualifierBoundaryPending).toBe(true);
    expect(engine.releaseTerminalCloseoutPause).not.toHaveBeenCalled();
    expect(m.tournamentFinished).toBe(false);
    expect(m.requestUrgentEliminationSweepAfter).toHaveBeenCalled();
  });

  it('re-arms an unsent one-winner satellite without stopping its owning manager', async () => {
    const m = manager();
    m.tournamentCache = { variant: 'satellite' };
    m.processSatelliteAwards = vi.fn().mockRejectedValue(new SatelliteTerminalPrepareBusyError());
    m.fenceUnknownTerminalOutcome = vi.fn();
    await m.finishTournament(id(11));
    expect(m.processSatelliteAwards).toHaveBeenCalledTimes(1);
    expect(m.fenceUnknownTerminalOutcome).not.toHaveBeenCalled();
    expect(m.tournamentFinished).toBe(false);
    expect(m.requestUrgentEliminationSweepAfter).toHaveBeenCalled();
  });

  it('every other refusal keeps its old answer', async () => {
    const { m, engine } = qualifyingSatellite();
    rpc.settle.mockRejectedValue(
      new SatelliteSettlementRefusedError('satellite qualifier set changed')
    );
    expect(await m.checkSatelliteQualifierCompletion()).toBe('pending');
    expect(m.satelliteQualifierBoundaryPending).toBe(true);
    expect(engine.releaseTerminalCloseoutPause).not.toHaveBeenCalled();
    expect(m.tournamentFinished).toBe(false);
  });

  it("'continue' is the answer the sweep turns into the balance stage, not a cursor reset", () => {
    const source = readFileSync(
      new URL('./TournamentManagerEliminations.ts', import.meta.url),
      'utf8'
    );
    const finish = source.slice(
      source.indexOf('const satelliteFinish = await this.checkSatelliteQualifierCompletion();'),
      source.indexOf('// Check remaining players AFTER all eliminations processed')
    );
    expect(finish).toMatch(
      /if \(satelliteFinish === 'continue'(?: && !this\.lastSatelliteQualifierEntryOpen)?\) \{\s*if \(completedStage\(3\)\) return;\s*break finishStage;/
    );
    const balance = source.indexOf('balanceStage: {');
    expect(balance).toBeGreaterThan(source.indexOf('finishStage: {'));
    const balanceEnd = source.indexOf('// The old five-second manager interval', balance);
    expect(balanceEnd).toBeGreaterThan(balance);
    expect(source.slice(balance, balanceEnd)).toContain('await this.checkTableBalance()');
  });
});

describe('a begun break that moves nobody says why', () => {
  it('an unresolved seat move names itself once per change', async () => {
    const m = manager();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    m.pendingTournamentSeatMoveOutcomes.set(id(400), { input: { sourceTableId: id(7) } });
    await m.dispatchTournamentBreakMembers(begun());
    await m.dispatchTournamentBreakMembers(begun());
    const lines = warn.mock.calls.map((call) => String(call[0]));
    expect(lines.filter((l) => l.includes('members not dispatched'))).toEqual([
      `[Tournament:${EVENT.slice(0, 8)}] Break ${BREAK.slice(0, 8)} members not dispatched: seat_move_outcome_pending:1`,
    ]);
    expect(m.lastBreakDispatchRefusal(BREAK)).toBe('seat_move_outcome_pending:1');
  });

  it('a source with no engine names itself', async () => {
    const m = manager();
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await m.dispatchTournamentBreakMembers(begun());
    expect(m.lastBreakDispatchRefusal(BREAK)).toBe('source_engine_absent');
  });

  it('a source boundary that could not be claimed names itself', async () => {
    const m = manager();
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const engine = {};
    m.eliminationMutationAllowed = () => true;
    m.tableEngines.set(TABLE, engine);
    m.gameServer.ownsTournamentTableEngine = () => true;
    m.claimTournamentMoveBoundary = vi.fn(async () => null);
    await m.dispatchTournamentBreakMembers(begun());
    expect(m.claimTournamentMoveBoundary).toHaveBeenCalledTimes(1);
    expect(m.lastBreakDispatchRefusal(BREAK)).toBe('source_boundary_unclaimed');
  });

  it('an acknowledged break forgets its dispatch refusal', async () => {
    const m = manager();
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await m.dispatchTournamentBreakMembers(begun());
    expect(m.lastBreakDispatchRefusal(BREAK)).toBe('source_engine_absent');
    m.rememberTournamentBreak({ ...begun(), state: 'acknowledged' });
    expect(m.lastBreakDispatchRefusal(BREAK)).toBeNull();
  });
});

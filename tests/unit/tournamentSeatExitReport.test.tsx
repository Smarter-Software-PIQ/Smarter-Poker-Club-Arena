import React from 'react';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { sliceStatement } from '../helpers/sourceWindow';
import { describe, it, expect, vi, afterEach, beforeAll } from 'vitest';
import { render, screen, act, fireEvent } from '@testing-library/react';
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom';
import TournamentRankingHost from '../../src/components/tournament/TournamentRankingHost';
import { isUnrankedTournamentCancellation } from '../../src/services/tournamentCancellationExit';
import { reportRemovedTournamentSeats } from '../../src/services/tournamentSeatExitReport';
import {
  clearSessionSummary,
  peekSessionSummary,
  publishSessionSummary,
} from '../../src/services/pendingSessionSummary';

beforeAll(async () => {
  await import('../../src/components/tournament/TournamentRankingCard');
});

const mocks = vi.hoisted(() => ({ read: vi.fn(), rows: [] as any[] }));
vi.mock('../../src/services/tournamentResult', () => ({ fetchTournamentResult: mocks.read }));
vi.mock('../../src/lib/authUtils', () => ({ readLocalSession: () => ({ userId: 'hero' }) }));
vi.mock('../../src/lib/supabase', () => {
  const b: any = {
    select: () => b,
    eq: () => b,
    maybeSingle: async () => ({ data: null, error: null }),
    in: async () => ({ data: mocks.rows, error: null }),
  };
  return { supabase: { from: () => b, rpc: async () => ({ data: null, error: null }) } };
});
const row = {
  id: 'old-table',
  tournament_id: 'nightly',
  name: 'Nightly',
  club_id: 'club',
  union_id: null,
  arena: { id: 'club', asset: 'chips', is_platform: false, union_id: null },
};
const result = {
  tournamentId: 'nightly',
  name: 'Nightly',
  entryStatus: 'eliminated',
  finishPlace: 353,
  entrants: 375,
  prize: 0,
  bountyWinnings: 0,
  knockouts: 0,
  rebuys: 1,
  addOns: 1,
  buyInAmount: 35,
};
function Navigation() {
  const navigate = useNavigate();
  const location = useLocation();
  return (
    <>
      <span>{location.pathname}</span>
      <button onClick={() => navigate('/clubs/club/lobby')}>Land In Lobby</button>
    </>
  );
}
afterEach(() => {
  act(() => {
    for (let i = 0; i < 6; i++) clearSessionSummary();
  });
  vi.clearAllMocks();
});

describe('closed tournament seats deliver their reports before prune', () => {
  it.each(['mtt', 'spin', 'sng'])(
    'delivers a durable %s finish through the real host and lobby navigation',
    async (format) => {
      const tournamentId = 'finished-' + format;
      mocks.rows = [{ ...row, tournament_id: tournamentId }];
      mocks.read.mockResolvedValue({
        ...result,
        tournamentId,
        userId: 'hero',
        formatKind: format,
        isSpin: format === 'spin',
        ...(format === 'sng' ? { finishPlace: 3, entrants: 6, prize: 0 } : {}),
      });
      render(
        <MemoryRouter initialEntries={['/tables']}>
          <Navigation />
          <TournamentRankingHost />
        </MemoryRouter>
      );
      let retained: Set<string>;
      await act(async () => {
        retained = await reportRemovedTournamentSeats(['old-table'], 'hero', () => true);
      });
      expect(retained!.size).toBe(0);
      const published = peekSessionSummary();
      expect(published?.handStatsTarget).toEqual({
        tableId: 'old-table',
        userId: 'hero',
        asOf: published?.sessionEnd,
      });
      expect(Number.isFinite(published?.handStatsTarget?.asOf)).toBe(true);
      const card = await screen.findByRole('dialog', { name: /tournament ranking/i });
      expect(card.textContent).toContain(format === 'sng' ? '3rd' : '353');
      expect(card.textContent).toContain('Buy-In35');
      expect(card.textContent).toContain('Rebuys1');
      expect(card.textContent).toContain('Add Ons1');
      // /tables was an intermediate route. Landing must not acknowledge the card.
      fireEvent.click(screen.getByText('Land In Lobby'));
      expect(screen.getByRole('dialog', { name: /tournament ranking/i })).toBeTruthy();
      if (format === 'sng') {
        fireEvent.click(screen.getByRole('button', { name: /play again/i }));
        expect(await screen.findByText('/tournaments')).toBeTruthy();
        expect(peekSessionSummary()).toBeNull();
      }
    }
  );
  // A Spin loss was left out of this until December 30: its card died with the tab.
  it.each([
    ['sng', undefined],
    ['sng', { ...result, formatKind: 'unknown' }],
    ['spin', undefined],
    ['spin', { ...result, formatKind: 'unknown' }],
  ])(
    'keeps the confirmed %s card when the tab closes during the exit delay, without late navigation (%#)',
    async (kind, partial) => {
      const page = readFileSync('src/pages/TablePage.tsx', 'utf8');
      const exit = ts.transpileModule(sliceStatement(page, 'const goToLobbyWithResult ='), {
        compilerOptions: { target: ts.ScriptTarget.ES2022 },
      }).outputText;
      const navigate = vi.fn();
      const finish = new Function(
        'publishSessionSummary',
        'navigate',
        'isUnrankedTournamentCancellation',
        'owner',
        'enrichment',
        'place',
        'kind',
        `
      let isMounted=true, exitStarted=false, cancellationExitStarted=false, flushReplayableLoss=null;
      const terminalCompletionWitnessed=true, terminalCelebrationStarted=true;
      const table={tournament_id:'manual-sng'}, tableId='closed', userId='hero';
      const readLocalSession=()=>({userId:owner}), loadedReplayKind=kind, loadedFinishedReportReady=false;
      const loadedTournamentStatus='RUNNING', durableCancellationResult=null, committedSatelliteQualification=null;
      const noop=()=>{}, setTournamentAutoRebuy=noop, setTournamentAutoAddOn=noop, setRebuyData=noop, setAddOnPeriod=noop;
      const fetchTournamentResult=()=>undefined, awaitTournamentResultEnrichment=async()=>enrichment;
      const tournamentExitTimerRef={current:null};
      const flushWinnerExitRef={current:null};
      const tableState={arenaAsset:'chips'},tableStateRef={current:{tableName:'Six Seat SNG'}};
      const zero={current:0}, sessionStartRef=zero,handsPlayedRef=zero,handsWonRef=zero,totalRebuysRef=zero,
        biggestPotRef=zero,peakStackRef=zero,totalBuyInRef=zero,heroSeatRef=zero;
      const setTableState=navigate,masterBus={emit:navigate},playerStatusService={clearPlayingAt:navigate},embeddedTableId='closed';
      ${exit}
      goToLobbyWithResult(place,0,2500);
      isMounted=false;
      clearTimeout(tournamentExitTimerRef.current);
      flushReplayableLoss?.();
    `
      );
      render(
        <MemoryRouter>
          <TournamentRankingHost />
        </MemoryRouter>
      );
      const publish = vi.fn(publishSessionSummary);
      const close = (owner: string, enrichment?: unknown, place = 3) =>
        act(async () =>
          finish(
            publish,
            navigate,
            isUnrankedTournamentCancellation,
            owner,
            enrichment,
            place,
            kind
          )
        );
      await close('another-user');
      await close('hero', { tournamentStatus: 'CANCELLED', finishPlace: null });
      await close('hero', undefined, 0);
      expect(publish).not.toHaveBeenCalled();
      await close('hero', partial);
      expect(publish).toHaveBeenCalledOnce();
      expect(peekSessionSummary()?.tournament?.finishPlace).toBe(3);
      expect(peekSessionSummary()?.tournament?.formatKind).toBe(kind);
      expect(await screen.findByText('Would You Like To Play Again?')).toBeVisible();
      expect(await screen.findByRole('button', { name: /play again/i })).toBeTruthy();
      expect(navigate).not.toHaveBeenCalled();
      expect(page).toMatch(/isMounted = false;\s*flushReplayableLoss\?\.\(\);/);
    }
  );
  it('releases an administratively cancelled null-rank seat without inventing a report', async () => {
    mocks.rows = [row];
    mocks.read.mockResolvedValue({ ...result, tournamentStatus: 'CANCELLED', finishPlace: null });
    expect((await reportRemovedTournamentSeats(['old-table'], 'hero', () => true)).size).toBe(0);
    expect(peekSessionSummary()).toBeNull();
  });
  it('retains a cancelled tab while the same event still has a live-seat witness', async () => {
    mocks.rows = [row];
    mocks.read.mockResolvedValue({ ...result, tournamentStatus: 'CANCELLED', finishPlace: null });
    expect([
      ...(await reportRemovedTournamentSeats(
        ['old-table'],
        'hero',
        () => true,
        new Set(['nightly'])
      )),
    ]).toEqual(['old-table']);
    expect(peekSessionSummary()).toBeNull();
  });
  it('preserves an earned ranking when the remaining event is later cancelled', async () => {
    mocks.rows = [row];
    mocks.read.mockResolvedValue({ ...result, tournamentStatus: 'CANCELLED' });
    await act(async () => {
      expect((await reportRemovedTournamentSeats(['old-table'], 'hero', () => true)).size).toBe(0);
    });
    expect(peekSessionSummary()?.tournament?.finishPlace).toBe(353);
  });
  it('preserves a settled satellite qualification when the event is cancelled', async () => {
    mocks.rows = [row];
    const satelliteQualification = { targetId: 'target', deliveryKind: 'ticket', amount: 100 };
    mocks.read.mockResolvedValue({
      ...result,
      tournamentStatus: 'CANCELLED',
      entryStatus: 'winner',
      finishPlace: null,
      satelliteQualification,
    });
    await act(async () => {
      expect((await reportRemovedTournamentSeats(['old-table'], 'hero', () => true)).size).toBe(0);
    });
    expect(peekSessionSummary()?.tournament?.satelliteQualification).toEqual(
      satelliteQualification
    );
  });
  it('does not report a balancer move or a rebought entrant as a finish', async () => {
    mocks.rows = [row];
    mocks.read.mockResolvedValue({ ...result, entryStatus: 'playing', finishPlace: null });
    expect(
      (await reportRemovedTournamentSeats(['old-table'], 'hero', () => true, new Set(['nightly'])))
        .size
    ).toBe(0);
    expect(peekSessionSummary()).toBeNull();
  });
  it('keeps a Spin tab alive when seat release precedes the elimination commit', async () => {
    mocks.rows = [row];
    mocks.read.mockResolvedValue({ ...result, entryStatus: 'playing', finishPlace: null });
    expect([...(await reportRemovedTournamentSeats(['old-table'], 'hero', () => true))]).toEqual([
      'old-table',
    ]);
    expect(peekSessionSummary()).toBeNull();
    // The same explicit seat reconciliation can finish once its commit lands.
    mocks.read.mockResolvedValue({ ...result, isSpin: true, finishPlace: 3, entrants: 3 });
    render(
      <MemoryRouter>
        <TournamentRankingHost />
      </MemoryRouter>
    );
    await act(async () => {
      expect((await reportRemovedTournamentSeats(['old-table'], 'hero', () => true)).size).toBe(0);
    });
    const card = await screen.findByRole('dialog', { name: /tournament ranking/i });
    expect(card.textContent).toContain('3rd');
    expect(screen.getByRole('button', { name: /game lobby/i })).toBeTruthy();
  });
  it('retains an omitted table rather than treating an unreadable row as a cash exit', async () => {
    mocks.rows = [];
    expect([...(await reportRemovedTournamentSeats(['old-table'], 'hero', () => true))]).toEqual([
      'old-table',
    ]);
    expect(peekSessionSummary()).toBeNull();
  });
  it('retains the table when the finish is unreadable instead of silently pruning it', async () => {
    mocks.rows = [row];
    mocks.read.mockResolvedValue({ ...result, entryStatus: undefined, finishPlace: null });
    expect([...(await reportRemovedTournamentSeats(['old-table'], 'hero', () => true))]).toEqual([
      'old-table',
    ]);
    expect(peekSessionSummary()).toBeNull();
  });
  it("abandons a stale account or rebuild response without publishing another person's report", async () => {
    mocks.rows = [row];
    mocks.read.mockResolvedValue(result);
    await reportRemovedTournamentSeats(['old-table'], 'hero', () => false);
    expect(peekSessionSummary()).toBeNull();
    expect(mocks.read).not.toHaveBeenCalled();
  });
});

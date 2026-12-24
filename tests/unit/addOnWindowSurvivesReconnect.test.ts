import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { tournamentAddOnEntryBoundaryPassed } from '../../src/utils/tournamentAddOnBoundary';
import { liftFunction } from '../helpers/liftFunction';

const tablePage = readFileSync(join(process.cwd(), 'src/pages/TablePage.tsx'), 'utf8');
const tournamentService = readFileSync(
  join(process.cwd(), 'src/services/TournamentService.ts'),
  'utf8'
);

describe('an open add-on window survives client reconnects', () => {
  it('loads the durable add-on contract with the tournament bootstrap row', () => {
    expect(tablePage).toMatch(
      /\.from\('tournaments'\)[\s\S]*?\.select\([\s\S]*?addon_period_triggered[\s\S]*?addon_period_started_at[\s\S]*?addon_period_ends_at[\s\S]*?prize_pool_finalized/
    );
  });

  it('uses one quote and absolute-deadline presenter for bootstrap and Realtime', () => {
    expect(tablePage).toContain('const presentAddOnOffer = async');
    expect(tablePage).toMatch(
      /const presentPersistedAddOnOffer = async[\s\S]*?const now = serverNow\(\);[\s\S]*?addon_period_triggered === true[\s\S]*?startsAt <= now[\s\S]*?endsAt > now[\s\S]*?presentAddOnOffer\(\{[\s\S]*?endsAt: tournamentRow\?\.addon_period_ends_at/
    );
    expect(tablePage).toMatch(
      /void presentPersistedAddOnOffer\([\s\S]*?tournData as Record<string, unknown>/
    );
    expect(tablePage).toMatch(
      /data\?\.type === 'ADDON_PERIOD_START'[\s\S]*?refreshPersistedAddOnOffer\(/
    );
    expect(tablePage).not.toMatch(
      /resolvedEndMs\s*=\s*Number\.isFinite\(broadcastEndMs\)[\s\S]*?Date\.now\(\)\s*\+/
    );
  });

  /* THE REAL PRESENTERS RUN (2026-12-24). These searched for the conditions in
     order across thousands of lines; a condition that was written but no longer
     decided anything still matched. */
  const NOW = Date.parse('2026-12-24T20:00:00Z');
  const at = (seconds: number) => new Date(NOW + seconds * 1000).toISOString();
  const OPEN = {
    status: 'RUNNING',
    current_level: 7,
    late_reg_levels: 6,
    add_on_available: true,
    addon_period_triggered: true,
    addon_period_started_at: at(-5),
    addon_period_ends_at: at(55),
    addon_cost: 10,
    addon_chips: 20000,
    prize_pool_finalized: false,
  };
  const offer = async (
    row: Record<string, unknown>,
    reads: { player?: unknown; seat?: unknown; failed?: 'player' | 'seat' } = {},
    during?: (epoch: { current: number }) => void
  ) => {
    const player = 'player' in reads ? reads.player : { status: 'playing', add_on: false };
    const seat = 'seat' in reads ? reads.seat : { seat_number: 3 };
    let shown: Record<string, unknown> = { active: false };
    const epoch = { current: 0 };
    const getChipPurchaseQuote = vi.fn(async () => ({ baseCost: 10, chips: 20000, fee: 9 }));
    const from = (table: string) => {
      const isPlayer = table === 'tournament_players';
      const chain: Record<string, unknown> = {
        maybeSingle: async () => {
          during?.(epoch);
          return {
            data: isPlayer ? player : seat,
            error: reads.failed === (isPlayer ? 'player' : 'seat') ? new Error('refused') : null,
          };
        },
      };
      for (const step of ['select', 'eq', 'is']) chain[step] = () => chain;
      return chain;
    };
    const scope: Record<string, unknown> = {
      addOnPurchasePendingRef: { current: false },
      addOnOfferRetiredRef: { current: false },
      addOnPresentationEpochRef: epoch,
      isMounted: true,
      setAddOnPeriod: (next: unknown) => {
        shown = typeof next === 'function' ? next(shown) : (next as typeof shown);
      },
      serverNow: () => NOW,
      tournamentAddOnEntryBoundaryPassed,
      isFreerollTournamentLike: () => false,
      userId: 'user-1',
      tableId: 'table-1',
      table: { tournament_id: 'tournament-1' },
      readTableFundingBalance: async () => ({ balance: 500 }),
      supabase: { from },
      tournamentService: { getChipPurchaseQuote },
      reportError: () => undefined,
    };
    const page = 'src/pages/TablePage.tsx';
    scope.presentAddOnOffer = liftFunction(page, 'presentAddOnOffer', scope);
    const result = await liftFunction<(r: unknown) => Promise<{ opened: boolean }>>(
      page,
      'presentPersistedAddOnOffer',
      scope
    )(row);
    return { opened: result.opened, shown, getChipPurchaseQuote };
  };

  it('opens while the saved window is open, with the saved price, chips and deadline', async () => {
    const { opened, shown } = await offer(OPEN);
    expect(opened).toBe(true);
    expect(shown).toMatchObject({
      active: true,
      addOnCost: 10,
      addOnChips: 20000,
      endsAtMs: NOW + 55_000,
      timeRemaining: 55,
      walletBalance: 500,
    });
  });

  it.each([
    ['has ended', { addon_period_ends_at: at(-1) }],
    ['has not started', { addon_period_started_at: at(5) }],
    ['was never triggered', { addon_period_triggered: false }],
    ['closed with the prize pool', { prize_pool_finalized: true }],
    ['is still in late entry', { current_level: 3 }],
    ['is on an event with no add-on', { add_on_available: false }],
  ])('stays shut when the window %s', async (_why, change) => {
    const { opened, shown } = await offer({ ...OPEN, ...change });
    expect(opened).toBe(false);
    expect(shown.active).toBe(false);
  });

  it('never turns an explicit zero add-on fee into a surcharge fallback', async () => {
    const { shown, getChipPurchaseQuote } = await offer(OPEN);
    expect(shown.addOnFee).toBe(0);
    expect(getChipPurchaseQuote).not.toHaveBeenCalled();
  });

  it.each([
    ['already took the add-on', { player: { status: 'playing', add_on: true } }],
    ['is out', { player: { status: 'eliminated', add_on: false } }],
    ['only watches', { player: null }],
    ['has no live seat', { seat: null }],
    ['could not be checked', { failed: 'player' as const }],
    ['has a seat that could not be checked', { failed: 'seat' as const }],
  ])('is never offered to a player who %s', async (_why, reads) => {
    const { opened, shown } = await offer(OPEN, reads);
    expect(opened).toBe(false);
    expect(shown.active).toBe(false);
  });

  it('a slow eligibility read cannot reopen an offer that was retired meanwhile', async () => {
    const { opened, shown } = await offer(OPEN, {}, (epoch) => (epoch.current += 1));
    expect(opened).toBe(false);
    expect(shown.active).toBe(false);
  });

  it('does not let stale bootstrap work regress or reopen a newer offer', () => {
    expect(tablePage).toContain('const addOnPresentationEpochRef = useRef(0)');
    expect(tablePage).toMatch(
      /const presentationEpoch = \+\+addOnPresentationEpochRef\.current[\s\S]*?presentationEpoch !== addOnPresentationEpochRef\.current/
    );
    expect(tablePage).toMatch(
      /data\?\.type === 'ADDON_PERIOD_END'[\s\S]*?addOnPresentationEpochRef\.current \+= 1;[\s\S]*?active: false/
    );
    expect(tablePage).toMatch(
      /processAddOn\([\s\S]*?addOnPresentationEpochRef\.current \+= 1;[\s\S]*?active: false/
    );
    expect(tablePage).toMatch(
      /onAddOnDecline=\{\(\) => \{[\s\S]*?addOnPresentationEpochRef\.current \+= 1;[\s\S]*?active: false/
    );
  });

  it('re-reads the durable window after maintenance thaw and engine reconnect', () => {
    expect(tablePage).toMatch(
      /const refreshPersistedAddOnOfferRef = useRef<\s*\(\(\) => Promise<\{ opened: boolean; reason\?: string \}>\) \| null\s*>\(null\)/
    );
    expect(tablePage).toMatch(
      /const refreshPersistedAddOnOffer = async[\s\S]*?\.from\('tournaments'\)[\s\S]*?addon_period_ends_at[\s\S]*?presentPersistedAddOnOffer/
    );
    expect(tablePage).toMatch(
      /engineWsStatus !== 'connected'[\s\S]*?refreshPersistedAddOnOfferRef\.current\?\.\(\)/
    );
    expect(tablePage).toMatch(
      /evt\.type === 'MAINTENANCE_BREAK_ENDED'[\s\S]*?refreshPersistedAddOnOfferRef\.current\?\.\(\)/
    );
  });

  it('requires the completed late-entry boundary even for pre-seated Free Buy players', () => {
    expect(tablePage).toMatch(
      /const now = serverNow\(\);[\s\S]*?tournamentAddOnEntryBoundaryPassed\(tournamentRow, now\)/
    );
    expect(tournamentService).toMatch(
      /async canAddOn\([\s\S]*?tournamentAddOnEntryBoundaryPassed\(/
    );
  });
});

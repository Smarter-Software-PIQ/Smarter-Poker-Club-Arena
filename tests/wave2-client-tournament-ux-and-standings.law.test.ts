import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { selectBoundaryHoldBanner } from '../src/utils/boundaryHoldBanner';

const ROOT = join(__dirname, '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');

describe('Wave 2A client tournament UX and standings burst hardening', () => {
  it('supports opt-in per-listener leading+trailing burst pacing with urgent lifecycle bypass in tournamentStandingsUpdates.ts', () => {
    const src = read('src/services/tournamentStandingsUpdates.ts');
    expect(src).toContain('export interface SubscribeTournamentStandingsOptions');
    expect(src).toContain('export const DEFAULT_URGENT_STANDINGS_EVENTS');
    expect(src).toContain('minIntervalMs?: number');
    expect(src).toContain('urgentEvents?: readonly string[]');
    expect(src).toContain('trailingTimer');
    expect(src).toContain("if (status === 'connected') scheduleFlush(undefined, true)");
    expect(src).toContain('if (!document.hidden) scheduleFlush(undefined, true)');
  });

  it('paces all 11 secondary tournament standings readers so multi-table hand bursts do not fan out PostgREST storms', () => {
    const pacedCallers = [
      'src/hooks/useTournamentAddOnBreak.ts',
      'src/components/tournament/details/useSatelliteAwardPlan.ts',
      'src/pages/tournament/TournamentDetails.tsx',
      'src/hooks/useTournamentEntries.ts',
      'src/components/tournament/TournamentInfoPanel.tsx',
      'src/components/tournament/details/RewardsTab.tsx',
      'src/hooks/useTournamentPrizeFunding.ts',
      'src/hooks/useMysteryBountyPoolSoFar.ts',
      'src/components/table/TournamentHourVpip.tsx',
      'src/components/table/TournamentBreakScreen.tsx',
      'src/components/table/PlayerFollowSubscription.tsx',
    ];
    for (const rel of pacedCallers) {
      const src = read(rel);
      expect(src, `${rel} must pass minIntervalMs to subscribeTournamentStandings`).toMatch(
        /subscribeTournamentStandings\([\s\S]*?minIntervalMs:\s*\d[\d_]*/
      );
    }
  });

  it('pre-warms destination tables via warmTable on tournament seat-move paths in MultiTablePage and TablePage', () => {
    const mtp = read('src/pages/MultiTablePage.tsx');
    expect(mtp).toMatch(/import\s*\{\s*warmTable\s*\}\s*from\s*'\.\.\/services\/tableWarmup'/);
    expect(mtp).toContain('for (const dest of movedDestinations) warmTable(dest);');
    expect(mtp).toContain('warmTable(newId);');
    expect(mtp).toContain('warmTable(e.tableId);');
    expect(mtp).toContain('warmTable(updates.movedToTableId);');

    const tp = read('src/pages/TablePage.tsx');
    expect(tp).toMatch(
      /import\s*\{[^}]*\bwarmTable\b[^}]*\}\s*from\s*'\.\.\/services\/tableWarmup'/
    );
    expect(tp).toContain('warmTable(destination);');
    expect(tp).toContain('if (update.movedToTableId) warmTable(update.movedToTableId);');
  });

  it('guards boundaryHoldBanner against active breaks/maintenance, recovers handForHand via TournamentHudSnapshot, and supports final_table_deal + solo balancing', () => {
    expect(
      selectBoundaryHoldBanner({
        isTournament: true,
        isHandInProgress: false,
        handForHand: true,
        pauseOwners: ['hand_for_hand'],
        breakActive: true,
      })
    ).toBeNull();
    expect(
      selectBoundaryHoldBanner({
        isTournament: true,
        isHandInProgress: false,
        pauseOwners: ['hand_for_hand', 'maintenance'],
      })
    ).toBeNull();
    expect(
      selectBoundaryHoldBanner({
        isTournament: true,
        isHandInProgress: false,
        pauseOwners: ['final_table_deal'],
      })
    ).toMatchObject({ kind: 'final_table_deal' });
    expect(
      selectBoundaryHoldBanner({
        isTournament: true,
        isHandInProgress: false,
        awaitingBalance: true,
      })
    ).toMatchObject({ kind: 'awaiting_balance' });

    const hud = read('src/components/tournament/TournamentHUD.tsx');
    expect(hud).toContain('handForHand?: boolean;');
    expect(hud).toContain('handForHand: handForHand === true,');

    const tp = read('src/pages/TablePage.tsx');
    expect(tp).toContain('dockForThisTournament?.handForHand === true');
    expect(tp).toContain('breakActive,');
    expect(tp).toContain('awaitingBalance,');
  });
});

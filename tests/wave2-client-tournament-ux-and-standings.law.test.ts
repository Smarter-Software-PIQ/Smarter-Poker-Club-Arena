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
    expect(src).not.toContain('presentationSnapshot: true');
    expect(src).toContain("eventType === 'tournament_presentation'");
    expect(src).toContain("masterBus.subscribe('TOURNAMENT_BREAK'");
    expect(src).toContain("masterBus.subscribe('TOURNAMENT_BREAK_END'");
    expect(src).toContain("masterBus.subscribe('TOURNAMENT_UPDATED'");
  });

  it('paces all 12 secondary tournament standings readers so multi-table hand bursts do not fan out PostgREST storms', () => {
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
      'src/services/satelliteBustWatch.ts',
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
    expect(mtp).toContain('warmTable(dest, { replacingTableId: fromId })');
    expect(mtp).toContain('if (!tablesRef.current.some((t) => t.id === newId)) warmTable(newId);');
    expect(mtp).toContain(
      'if (!tablesRef.current.some((t) => t.id === e.tableId)) warmTable(e.tableId);'
    );
    expect(mtp).toContain(
      'if (!tablesRef.current.some((t) => t.id === destination.id)) warmTable(destination.id);'
    );
    expect(mtp).toContain('warmTable(updates.movedToTableId, { replacingTableId: tableId });');

    const tp = read('src/pages/TablePage.tsx');
    expect(tp).toMatch(
      /import\s*\{[^}]*\bwarmTable\b[^}]*\}\s*from\s*'\.\.\/services\/tableWarmup'/
    );
    expect(tp).toContain('warmTable(destination, { replacingTableId: tableId });');
    expect(tp).toContain('warmTable(d.to_table_id);');
    expect(tp).toContain('warmTable(update.movedToTableId, { replacingTableId: tableId });');

    // Wave 3A: follow, auto-seat, registration, details, and rematch/play-again paths pre-warm too.
    expect(read('src/components/table/PlayerFollowSubscription.tsx')).toContain(
      'warmTable(table.id);'
    );
    expect(read('src/components/tournament/TournamentAutoSeat.tsx')).toContain(
      'warmTable(tableId);'
    );
    expect(read('src/hooks/useTournamentRegistration.ts')).toContain('warmTable(seatTableId);');
    expect(read('src/pages/tournament/TournamentDetails.tsx')).toContain(
      'warmTable(myEntry.table_id);'
    );
    const rankingHost = read('src/components/tournament/TournamentRankingHost.tsx');
    expect(rankingHost).toContain("import('../../services/tableWarmup')");
    expect(rankingHost).not.toContain("from '../../services/tableWarmup'");
    expect(rankingHost).toContain('warmTable(answer.tableId)');
    expect(rankingHost).toContain('warmTable(liveTable)');
  });

  it('guards boundaryHoldBanner against active breaks/maintenance/add-on, recovers tri-state handForHand via TournamentHudSnapshot, wires AbortControllers, and removes duplicate visibility listeners', () => {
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
    // The solo `awaiting_balance` banner and the `tournament_move` banner were
    // removed by owner ruling on 2026-12-22: a seat move is never announced as
    // a wait (tests/a-seat-move-is-never-announced-as-a-wait.law.test.ts).
    expect(
      selectBoundaryHoldBanner({
        isTournament: true,
        isHandInProgress: false,
        pauseOwners: ['tournament_move'],
      })
    ).toBeNull();

    const hud = read('src/components/tournament/TournamentHUD.tsx');
    expect(hud).toContain('handForHand?: boolean | null;');
    expect(hud).toContain('handForHand: handForHand ?? null,');
    expect(hud).toContain("isRunning: row.status === 'RUNNING',");
    expect(hud).toContain('this.fieldRead?.abort();');

    const tp = read('src/pages/TablePage.tsx');
    expect(tp).toContain('resolveHandForHandState(');
    expect(tp).toContain('maintenanceBreak.active');
    expect(tp).toContain('addOnPeriod.active');
    expect(tp).toContain('addOnBreakNotice');
    expect(tp).toContain('breakActive,');

    const infoPanel = read('src/components/tournament/TournamentInfoPanel.tsx');
    expect(infoPanel).toContain('owner.controller.signal');
    expect(infoPanel).not.toContain("addEventListener('visibilitychange'");

    const entriesHook = read('src/hooks/useTournamentEntries.ts');
    expect(entriesHook).toContain('controller.signal');
    expect(entriesHook).not.toContain("addEventListener('visibilitychange'");

    const details = read('src/pages/tournament/TournamentDetails.tsx');
    expect(details).toContain('owner.controller.abort();');
    expect(details).toContain('owner.controller.signal');
  });
});

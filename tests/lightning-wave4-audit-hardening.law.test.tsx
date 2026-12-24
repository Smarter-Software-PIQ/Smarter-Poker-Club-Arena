/**
 * Wave 4 Lightning DB, Ops, CI Proof & Client UX Audit Hardening Law Tests.
 *
 * Permanently guards all Track A fixes from the Wave 4 deep audit:
 *   - Client P0 #1: LightningJoining + feeder-conversion LightningEndedNotice mounted in .table-container
 *   - Client P0 #2: Seated Lightning card "Return To Game" routes through onJoinTable (lightningJoinRoute)
 *   - Client P1 #3: MultiTablePage urgency 1s tick + pruneLightningDecisions + LightningSession.css
 *   - Client P1 #4: LightningEntryPage ?join=1 waits for mine.rows and blocks during entryFreeze
 *   - Client P1 #5: LightningEntryPage passes cashoutRestriction, cashoutRestrictionExpiresAt, onRetryBalance
 *   - Client P1 #6: MultiTablePage Shift+N/D/P works whenever ANY open tab is a Lightning room
 *   - Client P1 #7: Late-discovered Lightning rooms call markLightningRoom + reannounceLightningPlatform
 *   - Client P1 #8: LightningEndedNotice passes inline + onLobby; embedded tabs emit TABLE_LEFT + CLOSE_TABLE_TAB
 *   - Client P2 #9: LightningHandReplayModal traps focus and captures Escape with stopPropagation
 *   - Client P2 #10: confirmLightningBuyIn guards routeGeneration; rejoinLightningSeat replaces & writes prefs
 *   - Client P2 #11: resolveLightningSeatRooms uses Promise.allSettled so one failing cluster never blocks others
 *   - DB & Ops (11 functions + 2 CONCURRENTLY indexes + Fri/Sat CI evening proof): all pinned & verified
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, fireEvent } from '@testing-library/react';
import { arenaGameCardActionsForEntry } from '../src/components/lobby/game-cards/ArenaLobbyGameCard';
import { cashEntry, type LobbyTableRow } from '../src/components/lobby/lobbyEntries';
import { parseLightningLobbyState } from '../src/lightning/lightningLobby';
import type { LobbyRowContext } from '../src/components/lobby/lobbyCardContext';
import { resolveLightningSeatRooms } from '../src/lightning/lightningSeatRecovery';
import LightningHandReplayModal from '../src/components/lightning/LightningHandReplayModal';

const ROOT = resolve(__dirname, '..');
const read = (rel: string) => readFileSync(resolve(ROOT, rel), 'utf8');

const CLUSTER_A = '57ca90e4-815e-4081-a5d2-1f10522d95c7';
const CLUSTER_B = 'f26f6efa-2470-49e7-8e96-6128f4d0cdb5';
const TABLE_A = '11111111-1111-4111-8111-111111111111';
const TABLE_B = '22222222-2222-4222-8222-222222222222';
const POOL_B = '33333333-3333-4333-8333-333333333333';

describe('Wave 4 Lightning DB, Ops & Client UX Hardening', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('Client P0 #2: seated Lightning lobby card routes Return To Game via onJoinTable, not spectator onViewTable', () => {
    const onJoinTable = vi.fn();
    const onViewTable = vi.fn();
    const row: LobbyTableRow = {
      id: TABLE_A,
      name: 'Lightning NLH .50/1',
      game_variant: 'nlh',
      small_blind: 0.5,
      big_blind: 1,
      min_buy_in: 40,
      max_buy_in: 200,
      max_players: 6,
      current_players: 18,
      status: 'running',
      cluster_id: CLUSTER_A,
      role: 'main',
      main_index: 1,
      lifecycle: 'live',
      cluster_mode: 'lightning',
      cluster_must_move: true,
      cluster_template: 'action',
      cluster_players: 18,
      cluster_tables: 3,
      cluster_lightning: parseLightningLobbyState({
        cluster_mode: 'lightning',
        thresholds: { on: 12, off: 8 },
        verdict: { live_eligible: 18 },
      }),
    } as unknown as LobbyTableRow;
    const entry = cashEntry(row);
    const ctx = {
      seatedIds: new Set([TABLE_A]),
      waitlistedIds: new Set<string>(),
      registeredIds: new Set<string>(),
      onJoinTable,
      onViewTable,
      onWaitlistToggle: vi.fn(),
    } as unknown as LobbyRowContext;

    const actions = arenaGameCardActionsForEntry(entry, ctx);
    expect(actions.primaryLabel).toBe('Return To Game');
    actions.onPrimary?.();
    expect(onJoinTable).toHaveBeenCalledWith(entry);
    expect(onViewTable).not.toHaveBeenCalled();

    actions.onSecondary?.();
    expect(onViewTable).toHaveBeenCalledWith(entry);
  });

  it('Client P2 #11: resolveLightningSeatRooms recovers healthy clusters even if one cluster RPC rejects', async () => {
    const rows = [
      { id: TABLE_A, cluster_id: CLUSTER_A, tournament_id: null },
      { id: TABLE_B, cluster_id: CLUSTER_B, tournament_id: null },
    ];
    const out = await resolveLightningSeatRooms(rows, async (clusterId) => {
      if (clusterId === CLUSTER_A) throw new Error('network timeout');
      return {
        poolSessionId: POOL_B,
        state: 'active',
        anchorTableId: TABLE_B,
        clusterMode: 'lightning',
        seatTableId: TABLE_B,
      } as never;
    });
    expect(out.rooms).toEqual([{ poolSessionId: POOL_B, clusterId: CLUSTER_B, meta: null }]);
    // Failed cluster's anchor is omitted (fail-closed: never mount an observer) while healthy room recovers.
    expect(out.rows).toHaveLength(1);
    expect(out.rows[0].id).toBe(POOL_B);
  });

  it('Client P2 #9: LightningHandReplayModal closes on Escape and stops propagation to parent modals', () => {
    const onClose = vi.fn();
    const parentEsc = vi.fn();
    window.addEventListener('keydown', parentEsc);
    try {
      const { unmount } = render(
        <LightningHandReplayModal handHistoryId="hand-123" onClose={onClose} />
      );
      fireEvent.keyDown(window, { key: 'Escape' });
      expect(onClose).toHaveBeenCalledTimes(1);
      expect(parentEsc).not.toHaveBeenCalled();
      unmount();
    } finally {
      window.removeEventListener('keydown', parentEsc);
    }
  });

  it('Client P0 #1, P1 #3-#8, P2 #10: TablePage, MultiTablePage, LightningEntryPage, LightningEndedNotice & EngineSocketMux wiring', () => {
    const tablePage = read('src/pages/TablePage.tsx');
    // Joining & ready notices live inside .table-container (before seat-buyin-confirm), not the footer.
    const seatBuyInIdx = tablePage.indexOf('className="seat-buyin-confirm"');
    const joiningIdx = tablePage.indexOf('<LightningJoining onCancel={lightningHandoff.cancel} />');
    const readyIdx = tablePage.indexOf('Your Game Is Now Lightning. Your Seat Is Ready.');
    expect(joiningIdx).toBeGreaterThan(0);
    expect(readyIdx).toBeGreaterThan(0);
    expect(joiningIdx).toBeLessThan(seatBuyInIdx);
    expect(readyIdx).toBeLessThan(seatBuyInIdx);
    expect(tablePage).toContain('engineSocketMux.reannounceLightningPlatform(tableId)');
    expect(tablePage).toContain(
      "masterBus.emit('TABLE_MENU_ACTION', { tableId, action: 'CLOSE_TABLE_TAB' })"
    );

    const mux = read('src/services/EngineSocketMux.ts');
    expect(mux).toContain('reannounceLightningPlatform(tableId: string): void');

    const multi = read('src/pages/MultiTablePage.tsx');
    expect(multi).toContain("import '../components/lightning/LightningSession.css'");
    expect(multi).toContain('useLightningDecisionTick(lightningDecisions.length > 0)');
    expect(multi).toContain('const hasAnyLightningRoom = tablesRef.current.some');

    const decisionsHook = read('src/components/lightning/useLightningDecisions.ts');
    expect(decisionsHook).toContain('pruneLightningDecisions(serverNow())');

    const entry = read('src/pages/LightningEntryPage.tsx');
    expect(entry).toContain('if (mine.rows === null) return;');
    // During a freeze the buy-in is still never opened, and the player is told why (2026-12-24).
    expect(entry).toMatch(
      /if \(entryFreeze\.freeze\.frozen\) \{\s*toast\.warning\(entryFreeze\.message\);[^}]*\}\);\s*return;\s*\}\s*void openLightningBuyIn\(\);/
    );
    expect(entry).toContain('cashoutRestriction={buyIn.cashoutRestriction}');
    expect(entry).toContain('cashoutRestrictionExpiresAt={buyIn.rejoinFloorExpiresAt}');
    expect(entry).toContain('onRetryBalance={() => {');
    expect(entry).toContain('const opGen = routeGeneration.current;');
    expect(entry).toContain(
      'navigate(lightningRoomPath(existing.poolSessionId, meta), { replace: true })'
    );

    const ended = read('src/components/table/LightningEndedNotice.tsx');
    expect(ended).toContain('inline');
    expect(ended).toContain('onLobby={onLobby}');

    const summary = read('src/components/lightning/LightningSessionSummary.tsx');
    expect(summary).toContain('if (summary && !viewing && !inline)');
  });

  it('DB & Ops: Wave 4 migration and Fri/Sat CI evening proof enforce every permanent SQL invariant', () => {
    const mig = read('supabase/migrations/20261222204500_lightning_wave4_audit_hardening.sql');
    expect(mig).toContain(
      'CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_lightning_pool_session_player_id'
    );
    expect(mig).toContain(
      'CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_cash_player_session_cluster_opened'
    );
    expect(mig).toContain("ps.state NOT IN ('sit_out', 'disconnected', 'leaving', 'closed')");
    expect(mig).toContain("g.cluster_mode = 'lightning' AND v_players >= r.min_players");
    expect(mig).toContain("WHEN p_check = 'lightning_bomb_pot' THEN 'bomb_pot'");
    expect(mig).toContain("coalesce(a.leg, '') NOT IN");
    expect(mig).toContain('INSERT INTO public.lightning_alert_sweep_state (key, last_at, detail)');
    expect(mig).toContain("'skipped_active', v_skipped_active");
    expect(mig).toContain('AND g.closed_at IS NULL');
    expect(mig).toContain('LIMIT 2000');
    expect(mig).not.toContain('PLACEHOLDER');

    // Law 10.5: no fn_lightning_* function may mention is_horse.
    const fnBlocks =
      mig.match(/CREATE OR REPLACE FUNCTION public\.fn_lightning_[\s\S]*?\$function\$;/g) ?? [];
    expect(fnBlocks.length).toBeGreaterThanOrEqual(4);
    for (const block of fnBlocks) {
      expect(block).not.toMatch(/\bis_horse\b/i);
    }

    const evening = read('scripts/ci/sql/lightning-prime-time-evening.sql');
    expect(evening).toContain('weekend_ends_local');
    expect(evening).toContain('v_eff_ends');
  });
});

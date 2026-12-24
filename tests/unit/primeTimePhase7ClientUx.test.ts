import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createRafBatcher } from '../../src/utils/rafBatch';
import {
  MYSTERY_BOUNTY_HOLD_MAX_MS as CLIENT_MYSTERY_BOUNTY_HOLD_MAX_MS,
  RULE_HOLD_MAX_MS as CLIENT_RULE_HOLD_MAX_MS,
  owedBetweenHandsMs as clientOwedBetweenHandsMs,
} from '../../src/config/handCompletionSpec';

const ROOT = join(__dirname, '../..');
const readRepo = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');

describe('Prime-Time Phase 7 client UX resilience & spec parity', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('1. coalesces same-frame schedule() bursts in createRafBatcher, falls back immediately when hidden or without rAF, and cancels cleanly', () => {
    const callbacks: FrameRequestCallback[] = [];
    const cancelled: number[] = [];
    vi.stubGlobal(
      'requestAnimationFrame',
      vi.fn((cb: FrameRequestCallback) => {
        callbacks.push(cb);
        return callbacks.length;
      })
    );
    vi.stubGlobal(
      'cancelAnimationFrame',
      vi.fn((id: number) => {
        cancelled.push(id);
      })
    );
    vi.stubGlobal('document', { hidden: false });

    let flushes = 0;
    const batcher = createRafBatcher(() => {
      flushes += 1;
    });

    // Multiple schedules in one frame allocate 1 rAF and flush once.
    batcher.schedule();
    batcher.schedule();
    batcher.schedule();
    expect(batcher.isPending()).toBe(true);
    expect(callbacks).toHaveLength(1);
    expect(flushes).toBe(0);

    callbacks[0]!(16.7);
    expect(flushes).toBe(1);
    expect(batcher.isPending()).toBe(false);

    // Unmount cancellation aborts pending frame without invoking flush.
    batcher.schedule();
    expect(batcher.isPending()).toBe(true);
    batcher.cancel();
    expect(batcher.isPending()).toBe(false);
    expect(cancelled).toContain(2);
    callbacks[1]!(33.4);
    expect(flushes).toBe(1);

    // Hidden tab bypasses throttled rAF and flushes synchronously.
    vi.stubGlobal('document', { hidden: true });
    batcher.schedule();
    expect(flushes).toBe(2);
    expect(batcher.isPending()).toBe(false);

    // Missing rAF environment flushes synchronously.
    vi.stubGlobal('requestAnimationFrame', undefined);
    vi.stubGlobal('document', { hidden: false });
    batcher.schedule();
    expect(flushes).toBe(3);
  });

  it('2. wires optimistic pending states and synchronous double-tap locks across TablePage, TournamentBreakScreen, RebuyModal, and TournamentPage while preserving TournamentPurchaseIntent', () => {
    const tablePage = readRepo('src/pages/TablePage.tsx');
    expect(tablePage).toContain('const rebuyOpeningRef = useRef(false);');
    expect(tablePage).toContain('const [rebuyOpening, setRebuyOpening] = useState(false);');
    expect(tablePage).toContain('const addOnOpeningRef = useRef(false);');
    expect(tablePage).toContain('const [addOnOpening, setAddOnOpening] = useState(false);');
    expect(tablePage).toContain('addOnOpening={addOnOpening}');
    expect(tablePage).toContain('rebuyOpening={rebuyOpening}');

    const modalsLayer = readRepo('src/components/table/TableModalsLayer.tsx');
    expect(modalsLayer).toContain('isAddOnSubmitting={Boolean(addOnOpening || rebuyProcessing)}');

    const breakScreen = readRepo('src/components/table/TournamentBreakScreen.tsx');
    expect(breakScreen).toContain('isAddOnSubmitting?: boolean;');
    expect(breakScreen).toContain('const addOnClickLockRef = useRef(false);');
    expect(breakScreen).toContain("'Opening Add-On...'");

    const rebuyModal = readRepo('src/components/table/RebuyModal.tsx');
    expect(rebuyModal).toContain('const submittingRef = React.useRef(false);');
    expect(rebuyModal).toContain(
      'const [optimisticSubmitting, setOptimisticSubmitting] = React.useState(false);'
    );
    expect(rebuyModal).toContain(
      'if (!canConfirm || effectiveProcessing || submittingRef.current) return;'
    );

    const tournamentPage = readRepo('src/pages/TournamentPage.tsx');
    expect(tournamentPage).toContain(
      "const [processingKind, setProcessingKind] = useState<'rebuy' | 'addon' | null>(null);"
    );
    expect(tournamentPage).toContain("'Registering...'");
    expect(tournamentPage).toContain("'Unregistering...'");
    expect(tournamentPage).toContain("'Starting...'");

    // TournamentPurchaseIntent idempotency wiring remains untouched.
    const tournamentService = readRepo('src/services/TournamentService.ts');
    expect(tournamentService).toContain('withTournamentPurchaseIntent(');
  });

  it('3. wires rafBatch into cross-feed tournamentStandingsUpdates, useTableTournament, and MultiTablePage without coalescing discrete gameplay commits in useEngineTableState', () => {
    const standings = readRepo('src/services/tournamentStandingsUpdates.ts');
    expect(standings).toContain("import { createRafBatcher } from '../utils/rafBatch';");
    expect(standings).toContain('enqueueCrossFeedStandingsFlush');
    expect(standings).toContain('dequeueCrossFeedStandingsFlush');

    const tableTourney = readRepo('src/hooks/useTableTournament.ts');
    expect(tableTourney).toContain("import { createRafBatcher } from '../utils/rafBatch';");
    expect(tableTourney).toContain('breakBatcherRef.current?.cancel()');

    const multiTable = readRepo('src/pages/MultiTablePage.tsx');
    expect(multiTable).toContain("import { createRafBatcher } from '../utils/rafBatch';");
    expect(multiTable).toContain('tabMetadataBatcherRef.current?.cancel()');
    expect(multiTable).toContain('const isUrgentTabTransition =');

    const engineState = readRepo('src/hooks/useEngineTableState.ts');
    expect(engineState).not.toContain('rafBatch');
  });

  it('4. keeps client and server handCompletionSpec.ts 100% byte-for-byte identical and caps mystery_bounty_hold at MYSTERY_BOUNTY_HOLD_MAX_MS = 15000', () => {
    const clientSpec = readRepo('src/config/handCompletionSpec.ts');
    const serverSpec = readRepo('server/src/config/handCompletionSpec.ts');
    expect(clientSpec).toBe(serverSpec);
    expect(CLIENT_MYSTERY_BOUNTY_HOLD_MAX_MS).toBe(15000);
    expect(CLIENT_RULE_HOLD_MAX_MS).toBe(60000);

    const baseOwed = clientOwedBetweenHandsMs({
      wentToShowdown: false,
      ruleHoldMs: 0,
    });
    const mysteryOwed = clientOwedBetweenHandsMs({
      wentToShowdown: false,
      ruleHoldMs: 45000,
      ruleHoldKind: 'mystery_bounty_hold',
    });
    const breakOwed = clientOwedBetweenHandsMs({
      wentToShowdown: false,
      ruleHoldMs: 45000,
      ruleHoldKind: 'scheduled_break',
    });
    expect(mysteryOwed - baseOwed).toBe(15000);
    expect(breakOwed - baseOwed).toBe(45000);
  });
});

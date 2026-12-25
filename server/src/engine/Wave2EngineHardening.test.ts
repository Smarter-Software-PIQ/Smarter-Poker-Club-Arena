import { afterEach, describe, expect, it, vi } from 'vitest';
import { TableStateHub } from '../transport/TableStateHub.js';
import { SeatAliasBook } from '../transport/SeatAliasBook.js';
import {
  alwaysOnRegistry,
  observeNextHandGapMetrics,
  refreshNextHandGapGauges,
} from '../observability/engineInstruments.js';
import { NextHandGapRecorder } from './NextHandGap.js';
import { ServerTableEngineBase } from './ServerTableEngineBase.js';

function makeSub(id: string, userId: string, outbox: string[]) {
  return {
    id,
    userId,
    readyState: 1,
    bufferedAmount: 0,
    send(data: string) {
      outbox.push(data);
    },
    close() {},
  } as any;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Wave 2B behavioral hardening: TableStateHub, SeatAliasBook, and mode-split gap metrics', () => {
  it('resyncSnapshotPayload splices fresh server_time_ms without re-running JSON.stringify', () => {
    const hub = new TableStateHub();
    const tableId = '11111111-1111-4111-8111-111111111111';
    const baseTime = 1_765_781_000_000;
    const snap = {
      table_id: tableId,
      stage: 'preflop',
      hand_number: 42,
      pot: 100,
      server_time_ms: baseTime,
      seats: [],
    } as any;

    const sent1: string[] = [];
    hub.subscribe(tableId, makeSub('s1', 'u1', sent1));
    hub.publish(tableId, snap);

    // Prime the cached JSON once via initial resync at baseTime + 500
    vi.spyOn(Date, 'now').mockReturnValue(baseTime + 500);
    const sent2: string[] = [];
    hub.subscribe(tableId, makeSub('s2', 'u2', sent2));
    expect(JSON.parse(sent2[0]).state.server_time_ms).toBe(baseTime + 500);

    // Subsequent resync/subscribe at baseTime + 2500 must splice without calling JSON.stringify
    const stringifySpy = vi.spyOn(JSON, 'stringify');
    vi.spyOn(Date, 'now').mockReturnValue(baseTime + 2500);
    const sent3: string[] = [];
    hub.subscribe(tableId, makeSub('s3', 'u3', sent3));

    expect(stringifySpy).not.toHaveBeenCalled();
    const parsed3 = JSON.parse(sent3[0]);
    expect(parsed3.type).toBe('SNAPSHOT');
    expect(parsed3.state.server_time_ms).toBe(baseTime + 2500);
    expect(parsed3.state.hand_number).toBe(42);
  });

  it('sendToUser serializes anonymous table private payloads only once', () => {
    const hub = new TableStateHub();
    const tableId = '22222222-2222-4222-8222-222222222222';
    const userId = '33333333-3333-4333-8333-333333333333';
    const otherId = '44444444-4444-4444-8444-444444444444';
    hub.declareAnonymous(tableId, true);

    const received: string[] = [];
    hub.subscribe(tableId, makeSub('sub-anon', userId, received));

    const stringifySpy = vi.spyOn(JSON, 'stringify');
    hub.sendToUser(tableId, userId, {
      type: 'hole_cards',
      user_id: userId,
      player_id: otherId,
      username: 'RealName',
      seat: 2,
    });

    expect(stringifySpy).toHaveBeenCalledTimes(1);
    expect(received).toHaveLength(1);
    expect(received[0]).toContain(userId);
    expect(received[0]).not.toContain(otherId);
    expect(received[0]).not.toContain('RealName');
  });

  it('SeatAliasBook 2-slot cache serves alternating snapshot and delta frames without thrashing', () => {
    const book = new SeatAliasBook();
    const u1 = '55555555-5555-4555-8555-555555555555';
    book.register(u1);

    const frameA = JSON.stringify({ type: 'SNAPSHOT', user_id: u1 });
    const frameB = JSON.stringify({ type: 'DELTA', user_id: u1 });

    const outA1 = book.publicText(frameA);
    const outB1 = book.publicText(frameB);

    const replaceSpy = vi.spyOn(String.prototype, 'replace');
    expect(book.publicText(frameA)).toBe(outA1);
    expect(book.publicText(frameB)).toBe(outB1);
    expect(replaceSpy).not.toHaveBeenCalled();
  });

  it('publishes mode-split next-hand gap histograms and rolling gauges to alwaysOnRegistry', () => {
    const rec = new NextHandGapRecorder(1500);
    const now = Date.UTC(2026, 11, 15, 7, 0, 0);
    const cashSample = {
      tableId: 't-cash',
      mode: 'cash' as const,
      gapMs: 1620,
      phases: { await_post_hand_tasks: 120, next_hand_rest: 1500 },
      rebuyPaused: false,
      at: now,
    };
    const tournSample = {
      tableId: 't-mtt',
      mode: 'tournament' as const,
      gapMs: 2850,
      phases: { await_post_hand_tasks: 1350, next_hand_rest: 1500 },
      rebuyPaused: false,
      at: now,
    };
    rec.record(cashSample);
    rec.record(tournSample);
    observeNextHandGapMetrics(cashSample);
    observeNextHandGapMetrics(tournSample);
    refreshNextHandGapGauges(rec.snapshot(now));

    const prom = alwaysOnRegistry.renderPrometheus();
    expect(prom).toContain('poker_next_hand_gap_ms_count{mode="cash"}');
    expect(prom).toContain('poker_next_hand_gap_ms_count{mode="tournament"}');
    expect(prom).toContain('poker_next_hand_gap_p95_ms{mode="cash"} 1620');
    expect(prom).toContain('poker_next_hand_gap_p95_ms{mode="tournament"} 2850');
    expect(prom).toContain('poker_next_hand_gap_over_count{mode="tournament"} 1');
  });

  it('notifyPauseOwnersSnapshot never publishes an empty boot-freeze snapshot before the seat roster is loaded', () => {
    const broadcast = vi.fn().mockResolvedValue(undefined);
    const engine = Object.create(ServerTableEngineBase.prototype) as any;
    engine.hasLoadedSeatRoster = false;
    engine.seatedPlayers = [];
    engine.handController = null;
    engine.tableInfo = { id: 't-boot' };
    engine.hub = { publish: vi.fn(), publishLazy: vi.fn() };
    engine.broadcastCurrentState = broadcast;

    // Boot under maintenance freeze before loadSeatedPlayers() -> must stay silent
    engine.notifyPauseOwnersSnapshot();
    expect(broadcast).not.toHaveBeenCalled();

    // Once adoptSeatRoster has loaded the roster (even if legitimately empty or populated), publish runs
    engine.hasLoadedSeatRoster = true;
    engine.notifyPauseOwnersSnapshot();
    expect(broadcast).toHaveBeenCalledTimes(1);
  });
});

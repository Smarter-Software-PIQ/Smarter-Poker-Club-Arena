import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ADD_ON_LATE_TAIL_FINAL_COUPLE,
  ADD_ON_LATE_TAIL_FINAL_ZONE_MS,
  ADD_ON_LATE_TAIL_MAX_COUNT,
  ADD_ON_LATE_TAIL_MIN_COUNT,
  ADD_ON_LATE_TAIL_SAFETY_MARGIN_MS,
  ADD_ON_LATE_TAIL_WINDOW_MS,
  planOrganicAddOnTail,
} from './addOnTailPacing.js';
import { TournamentManagerBase } from './TournamentManagerBase.js';
import { tournamentAddOnBreakSlowTotal } from '../observability/engineInstruments.js';
import type { GameServer } from '../GameServer.js';
import { supabase } from '../services/supabase.js';
import { setMaintenanceFrozen } from '../maintenance/freezeState.js';

const makeHorses = (count: number) =>
  Array.from({ length: count }, (_, i) => ({
    id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
  }));

describe('planOrganicAddOnTail', () => {
  it('holds back 10-15 horses for the final 30s on a 213-horse 60s break, with a final couple before close', () => {
    const startMs = Date.parse('2026-12-27T20:00:00.000Z');
    const endMs = startMs + 60_000;
    const horses = makeHorses(213);
    const plan = planOrganicAddOnTail(
      horses,
      '00000000-0000-4000-8000-000000002510',
      endMs,
      startMs
    );

    expect(plan.mainWave.length + plan.lateTail.length).toBe(213);
    expect(plan.lateTail.length).toBeGreaterThanOrEqual(ADD_ON_LATE_TAIL_MIN_COUNT);
    expect(plan.lateTail.length).toBeLessThanOrEqual(ADD_ON_LATE_TAIL_MAX_COUNT);

    // Every horse preserved exactly once.
    const allIds = [
      ...plan.mainWave.map((h) => h.id),
      ...plan.lateTail.map((slot) => slot.horse.id),
    ].sort();
    expect(allIds).toEqual(horses.map((h) => h.id).sort());

    // Sorted non-decreasing and strictly inside [endMs - 30s, endMs - 2s].
    for (let i = 0; i < plan.lateTail.length; i++) {
      const t = plan.lateTail[i].fireAtMs;
      expect(t).toBeGreaterThanOrEqual(endMs - ADD_ON_LATE_TAIL_WINDOW_MS);
      expect(t).toBeLessThanOrEqual(endMs - ADD_ON_LATE_TAIL_SAFETY_MARGIN_MS);
      if (i > 0) expect(t).toBeGreaterThanOrEqual(plan.lateTail[i - 1].fireAtMs);
    }

    // At least two horses land in the final 2-7 seconds ("a couple before time runs out").
    const inFinalZone = plan.lateTail.filter(
      (slot) =>
        slot.fireAtMs >= endMs - ADD_ON_LATE_TAIL_FINAL_ZONE_MS &&
        slot.fireAtMs <= endMs - ADD_ON_LATE_TAIL_SAFETY_MARGIN_MS
    );
    expect(inFinalZone.length).toBeGreaterThanOrEqual(ADD_ON_LATE_TAIL_FINAL_COUPLE);
  });

  it('targets the final 30s of a 90-second break as well', () => {
    const startMs = Date.parse('2026-12-27T20:00:00.000Z');
    const endMs = startMs + 90_000;
    const plan = planOrganicAddOnTail(
      makeHorses(300),
      '00000000-0000-4000-8000-000000009000',
      endMs,
      startMs
    );
    expect(plan.lateTail.length).toBeGreaterThanOrEqual(ADD_ON_LATE_TAIL_MIN_COUNT);
    expect(plan.lateTail[0].fireAtMs).toBeGreaterThanOrEqual(startMs + 60_000);
    expect(plan.lateTail.at(-1)!.fireAtMs).toBeLessThanOrEqual(startMs + 88_000);
    expect(plan.lateTail.at(-1)!.fireAtMs).toBeGreaterThanOrEqual(startMs + 83_000);
  });

  it('varies the tail size deterministically across tournaments in [10, 15]', () => {
    const startMs = Date.parse('2026-12-27T20:00:00.000Z');
    const endMs = startMs + 60_000;
    const horses = makeHorses(100);
    const counts = new Set<number>();
    for (let i = 0; i < 40; i++) {
      const tid = `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`;
      const a = planOrganicAddOnTail(horses, tid, endMs, startMs);
      const b = planOrganicAddOnTail(horses, tid, endMs, startMs);
      expect(a).toEqual(b);
      counts.add(a.lateTail.length);
    }
    expect(Math.min(...counts)).toBe(ADD_ON_LATE_TAIL_MIN_COUNT);
    expect(Math.max(...counts)).toBe(ADD_ON_LATE_TAIL_MAX_COUNT);
  });

  it('caps small fields at half the field and leaves 0-1 horse or expired windows unpaced', () => {
    const startMs = Date.parse('2026-12-27T20:00:00.000Z');
    const endMs = startMs + 60_000;
    expect(planOrganicAddOnTail(makeHorses(0), 't1', endMs, startMs).lateTail).toHaveLength(0);
    expect(planOrganicAddOnTail(makeHorses(1), 't1', endMs, startMs).lateTail).toHaveLength(0);
    expect(planOrganicAddOnTail(makeHorses(4), 't1', endMs, startMs).lateTail).toHaveLength(2);
    expect(planOrganicAddOnTail(makeHorses(10), 't1', endMs, startMs).lateTail).toHaveLength(5);
    expect(
      planOrganicAddOnTail(makeHorses(50), 't1', startMs + 1_500, startMs).lateTail
    ).toHaveLength(0);
    expect(planOrganicAddOnTail(makeHorses(50), 't1', Number.NaN, startMs).lateTail).toHaveLength(
      0
    );
  });
});

class OrganicHarness extends TournamentManagerBase {
  private readonly batchMode: boolean;
  constructor(tournamentId: string, windowMs: number, batchMode: boolean) {
    super(tournamentId, {} as GameServer);
    this.batchMode = batchMode;
    (this as any).lifecycleEpoch.begin();
    this.running = true;
    this.addOnPeriodTriggered = true;
    (this as any).addOnBreakActive = true;
    this.tournamentCache = {
      add_on_available: true,
      addon_from_start: false,
      addon_break_minutes: 1,
      addon_period_ends_at: new Date(Date.now() + windowMs).toISOString(),
    } as any;
  }
  protected override useBatchHorseAddOns(): boolean {
    return this.batchMode;
  }
  protected override useOrganicAddOnTailPacing(): boolean {
    return true;
  }
  protected override async broadcast(): Promise<boolean> {
    return true;
  }
  protected override startEliminationChecker(): void {}
  protected override async recalculateEliminatedPrizes(): Promise<boolean> {
    return true;
  }
  protected override requestUrgentEliminationSweepAfter(): void {}
  async offer() {
    this.eliminationSweepDeadlineAt = Date.now() + 5_000;
    await this.tryTournamentAddOns();
    return this.lastAddOnOfferPass;
  }
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(Date.parse('2026-12-27T20:00:00.000Z'));
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  setMaintenanceFrozen(false);
});

function mockFieldAndPurchases(count: number, perHorseMs: number, batchMode: boolean) {
  const horses = makeHorses(count);
  const ids = horses.map((h) => h.id);
  const receipts = new Set<string>();
  const purchaseTimes: Array<{ id: string; atMs: number; batchSize: number }> = [];
  const orderedIds: string[] = [];

  vi.spyOn(supabase, 'from').mockImplementation((table: string) => {
    let batch = ids;
    let cursor: string | null = null;
    const c: any = {
      select: () => c,
      eq: () => c,
      order: () => c,
      limit: () => c,
      gt: (column: string, value: string) => {
        if (column === 'id') cursor = value;
        return c;
      },
      is: () => c,
      in: (_column: string, values: string[]) => {
        if (table === 'profiles') batch = values;
        return c;
      },
      then: (resolve: any) => {
        const rows =
          table === 'tournament_players'
            ? ids.map((user_id) => ({ id: user_id, user_id, add_on: receipts.has(user_id) }))
            : table === 'tables'
              ? [{ id: 'table-1' }]
              : table === 'table_seats'
                ? ids.map((user_id) => ({ id: user_id, user_id }))
                : batch.map((id) => ({ id }));
        return Promise.resolve({
          error: null,
          data: rows.filter((r) => cursor === null || r.id > cursor),
        }).then(resolve);
      },
    };
    return c;
  });

  let lane = Promise.resolve();
  vi.spyOn(supabase, 'rpc').mockImplementation((async (name: string, args: any) => {
    if (name === 'fn_ca_ready_tournament_addon_fees') {
      return { data: { ok: true, ready: 0, cursor: null, done: true }, error: null } as any;
    }
    if (name === 'fn_ca_order_tournament_horse_addons') {
      orderedIds.push(...args.p_user_ids);
      return { data: { ok: true, ordered: args.p_user_ids.length }, error: null } as any;
    }
    if (batchMode && name === 'fn_process_tournament_horse_addons_batch') {
      const slice: string[] = args.p_horse_ids;
      const mine = lane.then(
        () => new Promise<void>((done) => setTimeout(done, perHorseMs * slice.length))
      );
      lane = mine;
      await mine;
      const now = Date.now();
      const results = slice.map((horse_id) => {
        expect(receipts.has(horse_id)).toBe(false);
        receipts.add(horse_id);
        purchaseTimes.push({ id: horse_id, atMs: now, batchSize: slice.length });
        return { horse_id, ok: true, success: true, result: { success: true } };
      });
      return { data: { ok: true, results }, error: null } as any;
    }
    if (name === 'process_tournament_rebuy') {
      await new Promise<void>((done) => setTimeout(done, perHorseMs));
      const id: string = args.p_user_id;
      expect(receipts.has(id)).toBe(false);
      receipts.add(id);
      purchaseTimes.push({ id, atMs: Date.now(), batchSize: 1 });
      return { data: { success: true }, error: null } as any;
    }
    throw new Error(`unexpected rpc ${name}`);
  }) as any);

  return { ids, receipts, purchaseTimes, orderedIds };
}

describe('TournamentManagerBase organic late-tail add-on integration', () => {
  it('serves 213 eligible horses in a 60s break with the last 10-15 dripping across the final 30s and no false slow alarm', async () => {
    vi.useFakeTimers();
    const began = Date.parse('2026-12-27T20:00:00.000Z');
    vi.setSystemTime(began);
    const tid = '00000000-0000-4000-8000-000000002510';
    // 267 seated horses at 80% participation => 213 add-ons (exact 25-chip 10K scenario).
    const f = mockFieldAndPurchases(267, 100, true);
    const m = new OrganicHarness(tid, 60_000, true);
    const slowBefore = Number(
      (await (tournamentAddOnBreakSlowTotal as any).get()).values?.[0]?.value ??
        (tournamentAddOnBreakSlowTotal as any).get()
    );

    const pass = m.offer();
    await vi.runAllTimersAsync();
    const result = await pass;

    const expectedEligible = f.orderedIds.length;
    expect(expectedEligible).toBeGreaterThanOrEqual(210);
    expect(expectedEligible).toBeLessThanOrEqual(215);
    expect(result).toEqual({ offered: expectedEligible, more: false });
    expect(f.receipts.size).toBe(expectedEligible);
    // All eligible horses (main wave + late tail) were ordered up front in time.
    expect(new Set(f.orderedIds).size).toBe(expectedEligible);

    const last30s = f.purchaseTimes.filter((p) => p.atMs >= began + 30_000);
    const last7s = f.purchaseTimes.filter(
      (p) => p.atMs >= began + 53_000 && p.atMs <= began + 59_500
    );
    expect(last30s.length).toBeGreaterThanOrEqual(ADD_ON_LATE_TAIL_MIN_COUNT);
    expect(last30s.length).toBeLessThanOrEqual(ADD_ON_LATE_TAIL_MAX_COUNT);
    expect(last30s.every((p) => p.batchSize === 1)).toBe(true);
    expect(last7s.length).toBeGreaterThanOrEqual(ADD_ON_LATE_TAIL_FINAL_COUPLE);

    const slowAfter = Number(
      (await (tournamentAddOnBreakSlowTotal as any).get()).values?.[0]?.value ??
        (tournamentAddOnBreakSlowTotal as any).get()
    );
    expect(slowAfter - slowBefore).toBe(0);
  });

  it('still reports a genuinely slow break when active database work exceeds the slow share', async () => {
    vi.useFakeTimers();
    const began = Date.parse('2026-12-27T20:00:00.000Z');
    vi.setSystemTime(began);
    // 625 seated horses at 80% participation => 500 eligible => 50s active work > 70% of 60s.
    const f = mockFieldAndPurchases(625, 100, true);
    const m = new OrganicHarness('00000000-0000-4000-8000-000000005000', 60_000, true);
    const slowBefore = Number(
      (await (tournamentAddOnBreakSlowTotal as any).get()).values?.[0]?.value ??
        (tournamentAddOnBreakSlowTotal as any).get()
    );

    const pass = m.offer();
    await vi.runAllTimersAsync();
    await pass;

    expect(f.receipts.size).toBe(500);
    const slowAfter = Number(
      (await (tournamentAddOnBreakSlowTotal as any).get()).values?.[0]?.value ??
        (tournamentAddOnBreakSlowTotal as any).get()
    );
    expect(slowAfter - slowBefore).toBe(1);
  });

  it('stops cleanly during late-tail sleep when maintenance freeze activates', async () => {
    vi.useFakeTimers();
    const began = Date.parse('2026-12-27T20:00:00.000Z');
    vi.setSystemTime(began);
    const f = mockFieldAndPurchases(60, 50, true);
    const m = new OrganicHarness('00000000-0000-4000-8000-000000000060', 60_000, true);

    const pass = m.offer();
    // Main wave (~35 horses x 50ms = ~1.8s) finishes well before t = 15s; freeze at t = 15s during tail wait.
    setTimeout(() => setMaintenanceFrozen(true), 15_000);
    await vi.runAllTimersAsync();
    await pass;

    const totalEligible = f.orderedIds.length;
    expect(f.receipts.size).toBeGreaterThanOrEqual(totalEligible - ADD_ON_LATE_TAIL_MAX_COUNT);
    expect(f.receipts.size).toBeLessThan(totalEligible);
    expect(Date.now()).toBeLessThan(began + 16_000);
  });

  it('drips the late tail in single-RPC fallback mode too', async () => {
    vi.useFakeTimers();
    const began = Date.parse('2026-12-27T20:00:00.000Z');
    vi.setSystemTime(began);
    const f = mockFieldAndPurchases(50, 50, false);
    const m = new OrganicHarness('00000000-0000-4000-8000-000000000040', 60_000, false);

    const pass = m.offer();
    await vi.runAllTimersAsync();
    const result = await pass;

    expect(result).toEqual({ offered: 40, more: false });
    expect(f.receipts.size).toBe(40);
    const last30s = f.purchaseTimes.filter((p) => p.atMs >= began + 30_000);
    expect(last30s.length).toBeGreaterThanOrEqual(ADD_ON_LATE_TAIL_MIN_COUNT);
    expect(last30s.length).toBeLessThanOrEqual(ADD_ON_LATE_TAIL_MAX_COUNT);
  });
});

describe('regression guards: production organic late-tail wiring', () => {
  const manager = readFileSync(join(process.cwd(), 'src/tournament/TournamentManager.ts'), 'utf8');
  const base = readFileSync(join(process.cwd(), 'src/tournament/TournamentManagerBase.ts'), 'utf8');

  it('production TournamentManager enables useOrganicAddOnTailPacing()', () => {
    expect(manager).toMatch(
      /protected override useOrganicAddOnTailPacing\(\): boolean \{\s*return true;\s*\}/
    );
  });

  it('orders the full cohort before splitting off the late tail and excludes paced wait from slow-break alerts', () => {
    const orderIdx = base.indexOf('this.orderAddOns(horseRows.map((h) => h.id))');
    const planIdx = base.indexOf('planOrganicAddOnTail(');
    expect(orderIdx).toBeGreaterThan(0);
    expect(planIdx).toBeGreaterThan(orderIdx);
    expect(base).toContain('Date.now() - offeredAt - served.pacedWaitMs');
  });
});

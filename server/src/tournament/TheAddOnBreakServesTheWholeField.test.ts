/**
 * The add-on break serves the whole field (2026-10-26).
 *
 * Measured on the first 60-second break after every funded horse was told to
 * add on: Sunrise Bounty, 104 of 186 seated horses bought before the deadline,
 * every reply a success. Twelve purchases at a time, four in flight, then a
 * ~4.5 s wait for the next admission. While the break holds the tables, the
 * remaining field is offered in one pass through a bounded pool instead.
 */
import { afterEach, expect, it, vi } from 'vitest';
import { TournamentManagerBase, addOnHorsesOutOfTime } from './TournamentManagerBase.js';
import {
  tournamentAddOnBreakSlowTotal,
  tournamentAddOnBreakUnservedTotal,
} from '../observability/engineInstruments.js';
import { ELIMINATION_SWEEP_STUCK_MS } from './eliminationLock.js';
import type { GameServer } from '../GameServer.js';
import { supabase } from '../services/supabase.js';
import { eventDatabaseBulkhead } from '../services/supabase/eventDatabaseBulkhead.js';
import { setMaintenanceFrozen } from '../maintenance/freezeState.js';
import { horsesTakingAddOn } from '../services/FreeBuy.js';

// These cases measure how fast a willing field is served, so `count` horses are
// all willing: the share is lifted to 1. The draw itself has its own law
// (onlyEightyPercentOfHorsesAddOn).
const share = vi.hoisted(() => ({ everyoneWilling: false }));
vi.mock('../services/FreeBuy.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../services/FreeBuy.js')>();
  return {
    ...real,
    horseAddOnRateFor: (row: Parameters<typeof real.horseAddOnRateFor>[0]) =>
      share.everyoneWilling ? 1 : real.horseAddOnRateFor(row),
  };
});

const eventId = '00000000-0000-4000-8000-000000000188';

class Harness extends TournamentManagerBase {
  constructor(windowMs: number, held: 'addon_break' | 'synchronized_break' | 'none') {
    super(eventId, {} as GameServer);
    (this as any).lifecycleEpoch.begin();
    this.running = true;
    this.addOnPeriodTriggered = true;
    (this as any).addOnBreakActive = held === 'addon_break';
    (this as any).onBreak = held === 'synchronized_break';
    this.tournamentCache = {
      add_on_available: true,
      addon_from_start: false,
      addon_break_minutes: 1,
      addon_period_ends_at: new Date(Date.now() + windowMs).toISOString(),
    } as any;
  }
  protected override async broadcast(): Promise<boolean> {
    return true;
  }
  protected override startEliminationChecker(): void {}
  protected override async recalculateEliminatedPrizes(): Promise<boolean> {
    return true;
  }
  protected override requestUrgentEliminationSweepAfter(): void {}
  stopForTest() {
    this.running = false;
  }
  abortForTest() {
    const controller = new AbortController();
    controller.abort();
    this.eliminationSweepSignal = controller.signal;
  }
  async offer(budgetMs = 5000) {
    // The ordinary five-second admission budget: the held-field pass must not
    // be cut short by it.
    this.eliminationSweepDeadlineAt = Date.now() + budgetMs;
    await this.tryTournamentAddOns();
    return this.lastAddOnOfferPass;
  }
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  setMaintenanceFrozen(false);
});

function field(
  count: number,
  rpcMs = 300,
  readMs = 0,
  serialized = false,
  everyoneWilling = true,
  failPage?: string
) {
  // Keep the original throughput load: count means this many willing horses,
  // independent of the participation rate. The mixed-field test covers declines.
  share.everyoneWilling = everyoneWilling;
  const ids = Array.from(
    { length: count },
    (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`
  );
  const receipts = new Set<string>();
  const load = { inFlight: 0, max: 0, calls: 0, reads: 0 };
  let databaseTail = Promise.resolve();
  vi.spyOn(supabase, 'from').mockImplementation((table: string) => {
    let batch = ids;
    let cursor: string | null = null;
    let pageSize = 1000;
    const tableIds = Array.from(
      { length: Math.ceil(ids.length / 9) },
      (_, i) => `table-${String(i).padStart(6, '0')}`
    );
    let selectedTables = tableIds;
    const c: any = {
      select: () => c,
      eq: () => c,
      order: () => c,
      limit: (value: number) => {
        pageSize = value;
        return c;
      },
      gt: (column: string, value: string) => {
        if (column === 'id') cursor = value;
        return c;
      },
      is: () => c,
      in: (_column: string, values: string[]) => {
        if (table === 'profiles') batch = values;
        if (table === 'table_seats') selectedTables = values;
        return c;
      },
      then: async (resolve: any) => {
        load.reads++;
        if (cursor && table === failPage)
          return resolve({ data: null, error: { message: 'later page unavailable' } });
        if (readMs) await new Promise((done) => setTimeout(done, readMs));
        const rows =
          table === 'tournament_players'
            ? ids.map((user_id) => ({ id: user_id, user_id, add_on: receipts.has(user_id) }))
            : table === 'tables'
              ? tableIds.map((id) => ({ id }))
              : table === 'table_seats'
                ? ids
                    .filter((_, i) => selectedTables.includes(tableIds[Math.floor(i / 9)]))
                    .map((user_id) => ({ id: user_id, user_id }))
                : batch.map((id) => ({ id }));
        return Promise.resolve({
          error: null,
          data: rows
            .filter((row) => cursor === null || row.id > cursor)
            .sort((a, b) => a.id.localeCompare(b.id))
            .slice(0, Math.min(pageSize, 1000)),
        }).then(resolve);
      },
    };
    return c;
  });
  vi.spyOn(supabase, 'rpc').mockImplementation((async (_name: string, args: any) => {
    load.calls++;
    load.inFlight++;
    load.max = Math.max(load.max, load.inFlight);
    const purchase = () => new Promise<void>((resolve) => setTimeout(resolve, rpcMs));
    if (serialized) {
      databaseTail = databaseTail.then(purchase);
      await databaseTail;
    } else await purchase();
    load.inFlight--;
    expect(receipts.has(args.p_user_id)).toBe(false);
    receipts.add(args.p_user_id);
    return { data: { success: true }, error: null } as any;
  }) as any);
  return { ids, receipts, load };
}

it('offers a 186-horse field in one pass inside the 60-second add-on break', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-10-26T13:48:55Z'));
  const began = Date.now();
  const f = field(186);
  const m = new Harness(60_000, 'addon_break');
  const pass = m.offer();
  await vi.runAllTimersAsync();
  const result = await pass;
  expect(f.receipts.size).toBe(186);
  expect(f.load.calls).toBe(186);
  expect(f.load.max).toBe(TournamentManagerBase.ADD_ON_BREAK_CONCURRENCY);
  // In-flight arithmetic follows ADD_ON_BREAK_CONCURRENCY (this mock does not
  // serialize, unlike production).
  const passes = Math.ceil(186 / TournamentManagerBase.ADD_ON_BREAK_CONCURRENCY);
  expect(Date.now() - began).toBeLessThanOrEqual(passes * 300 + 1_000);
  expect(Date.now() - began).toBeLessThan(60_000);
  expect(result).toEqual({ offered: 186, more: false });
});

it('serves the field the same way inside a :55 break the add-on opened in', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-10-26T13:56:00Z'));
  const f = field(120);
  const m = new Harness(240_000, 'synchronized_break');
  const pass = m.offer();
  await vi.runAllTimersAsync();
  await pass;
  expect(f.receipts.size).toBe(120);
});

it('stops at the persisted deadline and keeps the rest pending', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-10-26T13:48:55Z'));
  const f = field(400);
  const m = new Harness(3_000, 'addon_break');
  const pass = m.offer();
  await vi.runAllTimersAsync();
  const result = await pass;
  expect(f.receipts.size).toBeGreaterThan(0);
  expect(f.receipts.size).toBeLessThan(400);
  // Requests already in flight at the deadline finish; no new one starts.
  expect(f.load.calls).toBeLessThanOrEqual(
    Math.ceil(3_000 / 300) * TournamentManagerBase.ADD_ON_BREAK_CONCURRENCY
  );
  expect(result.more).toBe(true);
});

it('caps a captured large-field operation at the existing sweep lifetime', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-10-26T13:48:55Z'));
  const f = field(2400, 400);
  const m = new Harness(600_000, 'addon_break');
  const began = Date.now();
  const first = m.offer();
  await vi.runAllTimersAsync();
  const result = await first;
  expect(Date.now() - began).toBeLessThan(ELIMINATION_SWEEP_STUCK_MS + 1_000);
  expect(result.more).toBe(true);
  // 60 s at ADD_ON_BREAK_CONCURRENCY in flight and 400 ms each.
  const firstPass = (60_000 / 400) * TournamentManagerBase.ADD_ON_BREAK_CONCURRENCY;
  expect(f.receipts.size).toBe(firstPass);
  for (let i = 0; i < Math.ceil(2400 / firstPass) - 1; i++) {
    const next = m.offer();
    await vi.runAllTimersAsync();
    await next;
  }
  expect(f.receipts.size).toBe(2400);
  expect(f.load.calls).toBe(2400);
});

it('a longer configured break is served in one pass, not cut at 60 seconds', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-23T02:53:00Z'));
  const f = field(1600, 400);
  const m = new Harness(90_000, 'addon_break');
  (m as any).addOnBreakDurationMs = () => 90_000;
  const pass = m.offer();
  await vi.runAllTimersAsync();
  await pass;
  const perSecond = TournamentManagerBase.ADD_ON_BREAK_CONCURRENCY / 0.4;
  expect(f.receipts.size).toBeGreaterThan(60 * perSecond);
  expect(f.receipts.size).toBe(1600);
});

it('refuses every purchase while play is running', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-10-26T13:30:00Z'));
  const f = field(100);
  const m = new Harness(600_000, 'none');
  const pass = m.offer();
  await vi.runAllTimersAsync();
  await pass;
  expect(f.load.max).toBe(0);
  expect(f.receipts.size).toBe(0);
});

it('the freeze stops the pool before its next request', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-10-26T13:48:55Z'));
  const f = field(100);
  const m = new Harness(60_000, 'addon_break');
  const pass = m.offer();
  await vi.advanceTimersByTimeAsync(0);
  expect(f.load.calls).toBe(TournamentManagerBase.ADD_ON_BREAK_CONCURRENCY);
  setMaintenanceFrozen(true);
  await vi.runAllTimersAsync();
  await pass;
  expect(f.load.calls).toBe(TournamentManagerBase.ADD_ON_BREAK_CONCURRENCY);
});

it('serves a held field when eligibility reads outlast the ordinary work budget', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-10-26T13:48:55Z'));
  const f = field(186, 300, 1_600);
  const m = new Harness(60_000, 'addon_break');
  const pass = m.offer();
  await vi.runAllTimersAsync();
  await pass;
  expect(f.receipts.size).toBe(186);
  expect(f.load.calls).toBe(186);
});

it.each(['stop', 'abort', 'freeze', 'offer_deadline', 'pass_deadline'] as const)(
  'never starts purchases when %s ends a slow held-field snapshot',
  async (reason) => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-10-26T13:48:55Z'));
    const f = field(186, 300, reason === 'pass_deadline' ? 6_000 : 1_600);
    const m = new Harness(reason === 'offer_deadline' ? 3_000 : 60_000, 'addon_break');
    if (reason === 'stop') setTimeout(() => m.stopForTest(), 3_000);
    if (reason === 'abort') setTimeout(() => m.abortForTest(), 3_000);
    if (reason === 'freeze') setTimeout(() => setMaintenanceFrozen(true), 3_000);
    const pass = m.offer();
    await vi.runAllTimersAsync();
    await pass;
    expect(f.load.calls).toBe(0);
    expect(f.receipts.size).toBe(0);
  }
);

it('serves a held field even if its ordinary budget was already spent', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-10-26T13:48:55Z'));
  const f = field(186);
  const m = new Harness(60_000, 'addon_break');
  const pass = m.offer(-1);
  await vi.runAllTimersAsync();
  await pass;
  expect(f.receipts.size).toBe(186);
});

it('still yields slow eligibility reads while the field is playing', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-10-26T13:48:55Z'));
  const f = field(186, 300, 1_600);
  const m = new Harness(60_000, 'none');
  const pass = m.offer();
  await vi.runAllTimersAsync();
  await pass;
  expect(f.load.calls).toBe(0);
});

it('keeps 124 serialized canonical purchases on the captured owner until complete', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-10-27T02:30:42.886Z'));
  const f = field(124, 250, 800, true);
  const m = new Harness(60_000, 'addon_break');
  const began = Date.now();
  const pass = m.offer();
  await vi.runAllTimersAsync();
  const result = await pass;
  expect(f.receipts.size).toBe(124);
  expect(f.load.calls).toBe(124);
  expect(f.load.reads).toBe(4);
  expect(f.load.max).toBe(TournamentManagerBase.ADD_ON_BREAK_CONCURRENCY);
  expect(result).toEqual({ offered: 124, more: false });
  expect(Date.now() - began).toBeLessThan(60_000);
});

it.each(['stop', 'abort', 'freeze'] as const)(
  '%s still ends a captured purchase pool after the preparation budget',
  async (reason) => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-10-27T02:30:42.886Z'));
    const f = field(124, 250, 800, true);
    const m = new Harness(60_000, 'addon_break');
    setTimeout(() => {
      if (reason === 'stop') m.stopForTest();
      if (reason === 'abort') m.abortForTest();
      if (reason === 'freeze') setMaintenanceFrozen(true);
    }, 22_000);
    const pass = m.offer();
    await vi.runAllTimersAsync();
    await pass;
    expect(f.load.calls).toBeGreaterThan(0);
    expect(f.load.calls).toBeLessThan(124);
    expect(f.load.reads).toBe(4);
  }
);

it('reuses an ambiguous purchase identity without duplicating its committed receipt', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-10-27T02:30:42.886Z'));
  const f = field(1);
  const m = new Harness(60_000, 'addon_break');
  const rpc = vi.mocked(supabase.rpc);
  let committed = false;
  const keys: string[] = [];
  rpc.mockImplementation((async (_name: string, args: any) => {
    keys.push(`${args.p_tournament_id}:${args.p_rebuy_type}:${args.p_user_id}`);
    if (!committed) {
      committed = true;
      throw new Error('reply lost after commit');
    }
    return { data: { success: true, idempotent: true }, error: null } as any;
  }) as any);
  const first = m.offer();
  await vi.runAllTimersAsync();
  expect(await first).toEqual({ offered: 0, more: true });
  const second = m.offer();
  await vi.runAllTimersAsync();
  expect(await second).toEqual({ offered: 1, more: false });
  expect(keys).toHaveLength(2);
  expect(new Set(keys).size).toBe(1);
  expect(f.load.reads).toBe(8);
});

it('offers the drawn 80% of the seated horses once, never the rest, and never repeats a purchase on another offer', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-10-27T02:30:42.886Z'));
  const f = field(500, 10, 0, false, false);
  const expected = horsesTakingAddOn(f.ids, eventId).sort();
  expect(expected).toHaveLength(400);
  const m = new Harness(60_000, 'addon_break');
  for (let offer = 0; offer < 2; offer++) {
    const pass = m.offer();
    await vi.runAllTimersAsync();
    await pass;
    expect([...f.receipts].sort()).toEqual(expected);
    expect(f.load.calls).toBe(expected.length);
  }
});

/* CAPACITY (measured 2026-12-14). process_tournament_rebuy holds the event's
   tournaments row FOR NO KEY UPDATE from before the money step to commit, so one
   event's add-ons are made one at a time. Production, November 28 - December
   13, 596 events: 6.75 to 10.6 purchases a second; the Nightly 35K served 497
   in 56.5 s. The largest paid field had 652 Horses seated at the break. Modelled
   at the measured median (about 8.5 a second, 118 ms per purchase on the row),
   the 60-second break cannot serve 652 from the engine side: more requests in
   flight only queue on the row. The misses are an alarm, never a charge. */
function serializedDeadlineDatabase(f: ReturnType<typeof field>, windowMs: number, holdMs: number) {
  let tail = Promise.resolve();
  // The row is never idle while purchases queue, so turn k starts k * holdMs
  // into the window.
  let turn = 0;
  vi.mocked(supabase.rpc).mockImplementation((async (_name: string, args: any) => {
    f.load.calls++;
    f.load.inFlight++;
    f.load.max = Math.max(f.load.max, f.load.inFlight);
    let refused = false;
    tail = tail.then(async () => {
      // The row is taken first; the period is checked under it.
      if (turn++ * holdMs >= windowMs) {
        refused = true;
        return;
      }
      await new Promise<void>((resolve) => setTimeout(resolve, holdMs));
      f.receipts.add(args.p_user_id);
    });
    await tail;
    f.load.inFlight--;
    if (refused)
      return {
        data: null,
        error: { message: 'Add-On Period Is Closed Or The Prize Pool Is Already Finalized' },
      } as any;
    return { data: { success: true }, error: null } as any;
  }) as any);
}

it('at the measured database pace a 652-horse field overruns the 60-second break, and the miss is an alarm', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-13T02:53:14.371Z'));
  const f = field(652, 0);
  const m = new Harness(60_000, 'addon_break');
  serializedDeadlineDatabase(f, 60_000, 118);
  const before = tournamentAddOnBreakUnservedTotal.get();
  const pass = m.offer();
  await vi.runAllTimersAsync();
  await pass;
  // About 508 purchases fit (60 s / 118 ms); the rest never reach the money.
  expect(f.receipts.size).toBeGreaterThan(480);
  expect(f.receipts.size).toBeLessThan(530);
  expect(f.load.max).toBe(TournamentManagerBase.ADD_ON_BREAK_CONCURRENCY);
  expect(tournamentAddOnBreakUnservedTotal.get() - before).toBe(652 - f.receipts.size);
});

it('a field that fits the break raises no alarm', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-13T02:53:14.371Z'));
  const f = field(400, 0);
  const m = new Harness(60_000, 'addon_break');
  serializedDeadlineDatabase(f, 60_000, 118);
  const before = tournamentAddOnBreakUnservedTotal.get();
  const pass = m.offer();
  await vi.runAllTimersAsync();
  await pass;
  expect(f.receipts.size).toBe(400);
  expect(tournamentAddOnBreakUnservedTotal.get() - before).toBe(0);
});

/* THE MEASURED SHAPE OF ONE ADD-ON PURCHASE (lane lead-21, December 17, 2026).

   The December 14 model in this place ("about 130 ms outside the event's lock,
   about 130 ms inside: three in flight serve as many as eight", 454 against
   459) was never measured, and the live breaks disproved it. These are the
   production timings, read from tournament_participant_funding_receipts (the
   transaction's start and the receipt's own clock) and the gateway's request
   log:

   QUIET DATABASE. Morning Free Buy, December 14 09:33 Chicago, eight in
   flight: 280 purchases in 31.9 s, one every 114 ms, the lock never idle (278
   of 280 commits had a purchase already waiting). Morning Free Buy, December
   16 09:33, three in flight: the same 112 ms per purchase whenever one was
   waiting, but 78 of 274 commits found none, one purchase every 128 ms: 13%
   of the lock's time lost. The time a purchase spends outside the lock that
   reproduces both in this model: about 240 ms.

   BUSY DATABASE. Nightly 35K, December 16 20:53, three in flight: 222 ms per
   purchase with one waiting (deciles below; 108 ms on December 12 before the
   database was halved), one every 237 ms overall, 245 of 679 Horses served.
   Outside the lock, by the same fit: about 440 ms.

   So eight keeps the lock busy where three did not, and on the busy database
   neither serves the field: the lock's own pace, about 60 s / 222 ms, is the
   ceiling whatever the engine sends. */
const QUIET_DATABASE = {
  // Commit-to-commit gaps with a purchase waiting, 5th to 95th percentile.
  holdMs: [88, 93, 97, 100, 102, 105, 108, 113, 127, 148],
  outsideMs: 240,
};
const BUSY_DATABASE = {
  holdMs: [151, 169, 179, 191, 203, 212, 223, 234, 259, 344],
  outsideMs: 440,
};

async function measuredBreakRun(
  concurrency: number,
  timings: { holdMs: number[]; outsideMs: number },
  horses: number
) {
  vi.restoreAllMocks();
  const saved = TournamentManagerBase.ADD_ON_BREAK_CONCURRENCY;
  (TournamentManagerBase as any).ADD_ON_BREAK_CONCURRENCY = concurrency;
  try {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-17T02:53:00.000Z'));
    const windowMs = 60_000;
    // The period's own deadline, on the same fake clock as every hold.
    let closed = false;
    setTimeout(() => (closed = true), windowMs);
    const f = field(horses, 0);
    let tail: Promise<void> = Promise.resolve();
    let queued = 0;
    let holding = false;
    let turn = 0;
    let heldMsSoFar = 0;
    // The event's lock: one holder, arrival order, the period checked under it.
    const enterLock = async (): Promise<{ ahead: number; waitedMs: number; open: boolean }> => {
      const heldMsAtArrival = heldMsSoFar;
      const ahead = queued + (holding ? 1 : 0);
      queued++;
      const previous = tail;
      let release!: () => void;
      tail = new Promise<void>((done) => (release = done));
      await previous;
      queued--;
      // Every hold that ended while this one queued, the holder's in full.
      const waitedMs = heldMsSoFar - heldMsAtArrival;
      if (closed) {
        release();
        return { ahead, waitedMs, open: false };
      }
      holding = true;
      // Every decile once in ten purchases, in a fixed scattered order.
      const holdMs = timings.holdMs[(turn++ * 7) % timings.holdMs.length];
      await new Promise<void>((done) => setTimeout(done, holdMs));
      heldMsSoFar += holdMs;
      holding = false;
      release();
      return { ahead, waitedMs, open: true };
    };
    const people: Array<{ ahead: number; waitedMs: number }> = [];
    let horseCalls = 0;
    vi.mocked(supabase.rpc).mockImplementation((async (_name: string, args: any) => {
      const callNumber = ++horseCalls;
      f.load.inFlight++;
      f.load.max = Math.max(f.load.max, f.load.inFlight);
      await new Promise<void>((done) => setTimeout(done, timings.outsideMs / 2));
      // A person's add-on arrives mid-break from the browser, at the same lock.
      if (callNumber % 50 === 0) void enterLock().then((seen) => people.push(seen));
      const turnTaken = await enterLock();
      if (turnTaken.open) f.receipts.add(args.p_user_id);
      await new Promise<void>((done) => setTimeout(done, timings.outsideMs / 2));
      f.load.inFlight--;
      if (!turnTaken.open)
        return {
          data: null,
          error: { message: 'Add-On Period Is Closed Or The Prize Pool Is Already Finalized' },
        } as any;
      return { data: { success: true }, error: null } as any;
    }) as any);
    const m = new Harness(windowMs, 'addon_break');
    const before = tournamentAddOnBreakUnservedTotal.get();
    const pass = m.offer();
    await vi.runAllTimersAsync();
    await pass;
    const meanHoldMs = timings.holdMs.reduce((sum, ms) => sum + ms, 0) / timings.holdMs.length;
    return {
      served: f.receipts.size,
      max: f.load.max,
      lockPace: windowMs / meanHoldMs,
      alarmed: tournamentAddOnBreakUnservedTotal.get() - before,
      people: people.length,
      worstPersonAhead: Math.max(...people.map((p) => p.ahead)),
      worstPersonWaitMs: Math.max(...people.map((p) => p.waitedMs)),
    };
  } finally {
    (TournamentManagerBase as any).ADD_ON_BREAK_CONCURRENCY = saved;
  }
}

it('at the measured purchase times the shipped pool keeps the lock busy, and three does not', async () => {
  const shipped = await measuredBreakRun(
    TournamentManagerBase.ADD_ON_BREAK_CONCURRENCY,
    QUIET_DATABASE,
    700
  );
  const three = await measuredBreakRun(3, QUIET_DATABASE, 700);
  // The pool in force serves at the lock's own pace (measured at eight on
  // December 14: one purchase per 114 ms against 111 ms with one waiting).
  expect(shipped.served).toBeGreaterThanOrEqual(Math.floor(shipped.lockPace * 0.97));
  // Three in flight reproduce what was measured live on December 16: about a
  // tenth of the lock's time idle (7.84 a second against 8.74).
  expect(three.max).toBe(3);
  expect(three.served / three.lockPace).toBeGreaterThan(0.84);
  expect(three.served / three.lockPace).toBeLessThan(0.92);
  expect(shipped.served).toBeGreaterThan(three.served * 1.08);
});

it('on the busy database the lock, not the pool, is the ceiling: the Nightly field is not served and the miss is an alarm', async () => {
  const shipped = await measuredBreakRun(
    TournamentManagerBase.ADD_ON_BREAK_CONCURRENCY,
    BUSY_DATABASE,
    679
  );
  const three = await measuredBreakRun(3, BUSY_DATABASE, 679);
  // Three in flight: the live result of December 16 (245 in 57.8 s is 254 a
  // minute), within a few purchases.
  expect(three.served).toBeGreaterThan(240);
  expect(three.served).toBeLessThan(268);
  // The pool in force regains the idle share and nothing more: about
  // 60 s / 217 ms. Four hundred Horses are still unserved, and counted.
  expect(shipped.served).toBeGreaterThanOrEqual(three.served);
  expect(shipped.served).toBeGreaterThanOrEqual(Math.floor(shipped.lockPace * 0.97));
  expect(shipped.served).toBeLessThanOrEqual(Math.ceil(shipped.lockPace) + 1);
  expect(shipped.served).toBeLessThan(300);
  expect(shipped.alarmed).toBe(679 - shipped.served);
});

it('a person waits behind the purchases in flight at most, never behind the field', async () => {
  const run = await measuredBreakRun(
    TournamentManagerBase.ADD_ON_BREAK_CONCURRENCY,
    BUSY_DATABASE,
    679
  );
  expect(run.max).toBe(TournamentManagerBase.ADD_ON_BREAK_CONCURRENCY);
  expect(run.people).toBeGreaterThanOrEqual(5);
  expect(run.worstPersonAhead).toBeLessThanOrEqual(TournamentManagerBase.ADD_ON_BREAK_CONCURRENCY);
  // Even at the slowest measured purchase (344 ms) for every one ahead.
  expect(run.worstPersonWaitMs).toBeLessThanOrEqual(
    TournamentManagerBase.ADD_ON_BREAK_CONCURRENCY * 344
  );
});

it('declares the held field to the database bulkhead for the purchase pass, and releases it', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-17T02:53:00.000Z'));
  const release = vi.fn();
  const hold = vi.spyOn(eventDatabaseBulkhead, 'holdFieldForAddOnBreak').mockReturnValue(release);
  const f = field(40, 100);
  const m = new Harness(60_000, 'addon_break');
  const pass = m.offer();
  await vi.advanceTimersByTimeAsync(50);
  expect(hold).toHaveBeenCalledWith(eventId);
  expect(release).not.toHaveBeenCalled();
  await vi.runAllTimersAsync();
  await pass;
  expect(f.receipts.size).toBe(40);
  expect(release).toHaveBeenCalledTimes(1);
});

it('counts only the horses the break ran out of time for, not refusals the rule makes', () => {
  const declined = new Map<string, number>([
    ['Insufficient club chips: need 110, have 50', 3],
    ['No Live Seat For This addon - Aborting So No Charge Is Made', 2],
    ['Add-On Period Is Closed Or The Prize Pool Is Already Finalized', 4],
  ]);
  // 100 eligible: 80 bought, 9 answered with a refusal, 11 never sent.
  expect(addOnHorsesOutOfTime(100, { completed: 80, declined })).toBe(11 + 4);
  expect(addOnHorsesOutOfTime(89, { completed: 80, declined: new Map() })).toBe(9);
  expect(
    addOnHorsesOutOfTime(5, {
      completed: 0,
      declined: new Map([['Insufficient club chips: need 110, have 50', 5]]),
    })
  ).toBe(0);
});

it.each([1000, 1001, 1801, 9001])(
  'offers all %s willing players across roster, table and seat pages',
  async (count) => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-10-26T13:48:55Z'));
    const f = field(count, 0);
    const m = new Harness(60_000, 'addon_break');
    const pending = m.offer();
    await vi.runAllTimersAsync();
    const result = await pending;
    expect(f.receipts.size).toBe(count);
    expect(f.load.calls).toBe(count);
    expect([...f.receipts].sort()).toEqual(f.ids.slice().sort());
    expect(result).toEqual({ offered: count, more: false });
  }
);

it.each(['tournament_players', 'tables', 'table_seats'])(
  'does not buy from an incomplete %s snapshot',
  async (table) => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-10-26T13:48:55Z'));
    const f = field(table === 'tables' ? 9001 : 1801, 0, 0, false, true, table);
    const m = new Harness(60_000, 'addon_break');
    const pending = m.offer();
    await vi.runAllTimersAsync();
    await pending;
    expect(f.load.calls).toBe(0);
    expect(f.receipts.size).toBe(0);
  }
);

// The field's promo fees are readied beside the purchases; it sells nothing.
const feesReady = { data: { ok: true, ready: 0, cursor: null, done: true }, error: null } as any;

const noOrders = { data: { ok: false, reason: 'addon_period_not_open' }, error: null } as any;

class BatchHarness extends Harness {
  protected override useBatchHorseAddOns(): boolean {
    return true;
  }
}

// 2026-12-24: six batches in a row hit the 8 s limit and undid what they had
// bought, so 48 s of a 90 s break served nobody. The database now returns early
// with what it bought (20261224145557); the rest must be asked for at once.
it('asks again at once for the horses a batch did not reach, and never twice for one it served', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-24T14:46:04Z'));
  const f = field(30);
  let calls = 0;
  vi.spyOn(supabase, 'rpc').mockImplementation((async (name: string, args: any) => {
    if (name === 'fn_ca_ready_tournament_addon_fees') return feesReady;
    if (name === 'fn_ca_order_tournament_horse_addons') return noOrders;
    expect(name).toBe('fn_process_tournament_horse_addons_batch');
    calls++;
    await new Promise((done) => setTimeout(done, 4_000));
    // The database orders by paying club, so what it reached is not a prefix.
    const reached = [...args.p_horse_ids].reverse().slice(0, 5);
    const results = reached.map((horse_id: string) => {
      expect(f.receipts.has(horse_id)).toBe(false);
      f.receipts.add(horse_id);
      return { horse_id, ok: true, success: true, result: { success: true } };
    });
    return { data: { ok: true, taken: 5, completed: 5, results }, error: null } as any;
  }) as any);
  const m = new BatchHarness(90_000, 'addon_break');
  const pass = m.offer();
  await vi.runAllTimersAsync();
  const result = await pass;
  expect(f.receipts.size).toBe(30);
  // Two batches share the queue, so its last few horses can be split in two.
  expect(calls).toBe(7);
  expect(result).toEqual({ offered: 30, more: false });
});

it('moves on when a batch answers with nobody, instead of asking the same horses forever', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-24T14:46:04Z'));
  field(24);
  let calls = 0;
  vi.spyOn(supabase, 'rpc').mockImplementation((async (name: string) => {
    if (name === 'fn_ca_ready_tournament_addon_fees') return feesReady;
    if (name === 'fn_ca_order_tournament_horse_addons') return noOrders;
    calls++;
    await new Promise((done) => setTimeout(done, 100));
    return { data: { ok: true, taken: 0, completed: 0, results: [] }, error: null } as any;
  }) as any);
  const m = new BatchHarness(90_000, 'addon_break');
  const pass = m.offer();
  await vi.runAllTimersAsync();
  await pass;
  expect(calls).toBe(2);
});

/**
 * The database as it is: one purchase of the event at a time, 100 ms each, with
 * a round trip around every call and nothing at all done while a reply travels.
 */
function laneDatabase(
  receipts: Set<string>,
  purchaseMs: number,
  tripMs: number,
  takesOrders = false
) {
  let lane = Promise.resolve();
  const seen = { inFlight: 0, max: 0, readied: [] as any[], ordered: [] as string[] };
  const wait = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));
  vi.spyOn(supabase, 'rpc').mockImplementation((async (name: string, args: any) => {
    if (name === 'fn_ca_ready_tournament_addon_fees') {
      seen.readied.push(args);
      return feesReady;
    }
    if (name === 'fn_ca_order_tournament_horse_addons') {
      if (!takesOrders) return noOrders;
      seen.ordered.push(...args.p_user_ids);
      return { data: { ok: true, ordered: args.p_user_ids.length }, error: null } as any;
    }
    expect(name).toBe('fn_process_tournament_horse_addons_batch');
    seen.max = Math.max(seen.max, ++seen.inFlight);
    await wait(tripMs / 2);
    const mine = lane.then(() => wait(purchaseMs * args.p_horse_ids.length));
    lane = mine;
    await mine;
    const results = args.p_horse_ids.map((horse_id: string) => {
      expect(receipts.has(horse_id)).toBe(false);
      receipts.add(horse_id);
      return { horse_id, ok: true, success: true, result: { success: true } };
    });
    await wait(tripMs / 2);
    seen.inFlight--;
    return { data: { ok: true, results }, error: null } as any;
  }) as any);
  return seen;
}

// 2026-12-25: 20 of the 88 seconds of the Nightly 35K's break passed between
// batches, with the event's lane idle while one reply came back and the next
// request went out. One batch now always waits at the lane.
it('the lane never waits for the engine: a field takes its purchases, not its round trips', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-25T02:53:00Z'));
  const began = Date.now();
  const f = field(621);
  const db = laneDatabase(f.receipts, 100, 400);
  const m = new BatchHarness(90_000, 'addon_break');
  (m as any).addOnBreakDurationMs = () => 90_000;
  const pass = m.offer();
  await vi.runAllTimersAsync();
  expect(await pass).toEqual({ offered: 621, more: false });
  expect(f.receipts.size).toBe(621);
  expect(db.max).toBe(TournamentManagerBase.BATCH_HORSE_ADD_ON_IN_FLIGHT);
  // 62.1 s of purchases. One batch at a time added 52 round trips: 82.9 s.
  expect(Date.now() - began).toBeLessThan(63_000);
});

it('a refused batch is asked again in halves while the other goes on, and nobody is bought twice', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-25T02:53:00Z'));
  const f = field(60);
  laneDatabase(f.receipts, 100, 100);
  const good = supabase.rpc as any;
  const answer = good.getMockImplementation();
  let refused = 0;
  good.mockImplementation(async (name: string, args: any) => {
    if (args.p_horse_ids?.length === 12 && refused++ === 1) {
      return { data: null, error: { code: '57014', message: 'statement timeout' } };
    }
    return answer(name, args);
  });
  const m = new BatchHarness(90_000, 'addon_break');
  const pass = m.offer();
  await vi.runAllTimersAsync();
  expect(await pass).toEqual({ offered: 60, more: false });
  expect(f.receipts.size).toBe(60);
});

// 2026-12-31: batches of one event sell side by side, each at its own tables, so a half can also come back without a
// horse whose table the other batch holds. It is asked for next, not written off until a later pass.
it('a half of a refused batch that leaves horses out has them asked for again', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-25T02:53:00Z'));
  const f = field(24);
  laneDatabase(f.receipts, 100, 100);
  const good = supabase.rpc as any;
  const answer = good.getMockImplementation();
  let refused = false;
  let short = 0;
  good.mockImplementation(async (name: string, args: any) => {
    if (args.p_horse_ids?.length === 12 && !refused) {
      refused = true;
      return { data: null, error: { code: '55P03', message: 'lock timeout' } };
    }
    if (args.p_horse_ids?.length === 6 && short++ < 2) {
      return answer(name, { ...args, p_horse_ids: args.p_horse_ids.slice(0, 4) });
    }
    return answer(name, args);
  });
  const m = new BatchHarness(90_000, 'addon_break');
  const pass = m.offer();
  await vi.runAllTimersAsync();
  expect(await pass).toEqual({ offered: 24, more: false });
  expect(short).toBeGreaterThanOrEqual(2);
  expect(f.receipts.size).toBe(24);
});

it('a database without the batch door sells every add-on one at a time', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-25T02:53:00Z'));
  const f = field(60, 10);
  const single = (supabase.rpc as any).getMockImplementation();
  (supabase.rpc as any).mockImplementation(async (name: string, args: any) =>
    name === 'process_tournament_rebuy'
      ? single(name, args)
      : { data: null, error: { code: 'PGRST202', message: `Could not find the function ${name}` } }
  );
  const m = new BatchHarness(90_000, 'addon_break');
  const pass = m.offer();
  await vi.runAllTimersAsync();
  expect(await pass).toEqual({ offered: 60, more: false });
  expect(f.receipts.size).toBe(60);
});

it('readies the promo fees of the field once, in parts, and follows a part that ran out of time', async () => {
  const asked: any[] = [];
  vi.spyOn(supabase, 'rpc').mockImplementation((async (name: string, args: any) => {
    expect(name).toBe('fn_ca_ready_tournament_addon_fees');
    asked.push(args);
    const more = args.p_part === 1 && args.p_after === null;
    return { data: { ok: true, done: !more, cursor: more ? 'player-9' : null }, error: null };
  }) as any);
  const m = new BatchHarness(90_000, 'none') as any;
  m.readyAddOnFees();
  m.readyAddOnFees();
  await m.addOnFeesReady;
  expect(asked.map((a) => [a.p_part, a.p_parts, a.p_after]).sort()).toEqual([
    [0, 3, null],
    [1, 3, null],
    [1, 3, 'player-9'],
    [2, 3, null],
  ]);
  expect(asked.every((a) => a.p_tournament_id === eventId)).toBe(true);
});

it('starts readying the fees while the last hands are still being played, before any offer', async () => {
  const m = new BatchHarness(90_000, 'none') as any;
  const names: string[] = [];
  vi.spyOn(supabase, 'rpc').mockImplementation((async (name: string) => {
    names.push(name);
    return feesReady;
  }) as any);
  m.addOnPeriodTriggered = false;
  m.tournamentEntryWindowClosed = true;
  m.holdLevelClockForAddOnDrain = () => {};
  m.areAllTablesParked = () => false;
  await m.triggerAddOnPeriod();
  await m.addOnFeesReady;
  expect(m.addOnPeriodTriggered).toBe(false);
  expect(names).toEqual(Array(3).fill('fn_ca_ready_tournament_addon_fees'));
});

// 2026-12-25: on December 24 the break ended with 113 Horses still in line. A
// Horse recorded while the break is open is served, and the tables and the pool
// wait for it.
it('serves every Horse ordered in time, holds the tables and the pool for them, then lets go', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-25T02:53:00Z'));
  const endMs = Date.now() + 10_000;
  const f = field(240);
  const db = laneDatabase(f.receipts, 100, 100, true);
  const m = new BatchHarness(10_000, 'addon_break') as any;
  const heldUntil: number[] = [];
  m.tableEngines = new Map([
    ['t', { holdDealingUntil: (ms: number) => heldUntil.push(ms), resumeDealing: () => {} }],
  ]);
  m.finalizeAfterAddOn = vi.fn();
  const missed = tournamentAddOnBreakUnservedTotal.get();
  const pass = m.offer();
  await vi.advanceTimersByTimeAsync(10_050);
  expect(f.receipts.size).toBeLessThan(240);
  await m.finishAddOnBreak();
  await m.drivePersistedAddOnDeadline(false);
  expect(m.addOnBreakActive).toBe(true);
  expect(heldUntil.at(-1)).toBeGreaterThan(Date.now());
  expect(m.finalizeAfterAddOn).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(20_000);
  expect(await pass).toEqual({ offered: 240, more: false });
  expect(new Set(db.ordered)).toEqual(new Set(f.ids));
  expect(tournamentAddOnBreakUnservedTotal.get()).toEqual(missed);
  expect(m.addOnOrdersAreOpen()).toBe(false);
  expect(Date.now()).toBeGreaterThan(endMs);
});

it('stops waiting for orders before the database does, however slow the line is', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-25T02:53:00Z'));
  const f = field(600);
  laneDatabase(f.receipts, 1_000, 100, true);
  const m = new BatchHarness(10_000, 'addon_break') as any;
  const pass = m.offer();
  await vi.advanceTimersByTimeAsync(10_000 + TournamentManagerBase.ADD_ON_ORDER_GRACE_MS);
  expect(m.addOnOrdersAreOpen()).toBe(false);
  await vi.runAllTimersAsync();
  await pass;
  expect(f.receipts.size).toBeLessThan(600);
  expect(TournamentManagerBase.ADD_ON_ORDER_GRACE_MS).toBeLessThan(60_000);
});

it('a database that takes no orders ends the offer at the deadline, as before', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-25T02:53:00Z'));
  const f = field(240);
  laneDatabase(f.receipts, 100, 100);
  const m = new BatchHarness(10_000, 'addon_break') as any;
  const pass = m.offer();
  await vi.advanceTimersByTimeAsync(10_000);
  expect(m.addOnOrdersAreOpen()).toBe(false);
  await vi.runAllTimersAsync();
  expect((await pass).more).toBe(true);
  // The batches already sent finish; no other starts.
  expect(f.receipts.size).toBeLessThanOrEqual(
    100 +
      TournamentManagerBase.BATCH_HORSE_ADD_ON_IN_FLIGHT *
        TournamentManagerBase.BATCH_HORSE_ADD_ON_CHUNK_SIZE
  );
});

it.each([
  [80, 0],
  [500, 1],
])('a field of %i in a 60 s break is reported slow %i times', async (count, slow) => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-25T02:53:00Z'));
  const f = field(count);
  laneDatabase(f.receipts, 100, 100, true);
  const total = async () =>
    (await (tournamentAddOnBreakSlowTotal as any).get()).values?.[0]?.value ??
    (tournamentAddOnBreakSlowTotal as any).get();
  const before = await total();
  const m = new BatchHarness(60_000, 'addon_break');
  const pass = m.offer();
  await vi.runAllTimersAsync();
  await pass;
  expect(f.receipts.size).toBe(count);
  expect(Number(await total()) - Number(before)).toBe(slow);
});

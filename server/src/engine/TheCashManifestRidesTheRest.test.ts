/**
 * THE CASH PARTICIPANT MANIFEST RIDES THE REST (Dan 2026-11-05: "AS SOON AS
 * ONE CASH GAME HAND FINISHES AT A TABLE, THE NEXT HAND NEEDS TO START WITHIN
 * 2 SECONDS").
 *
 * Production 2026-11-09 00:56-01:04 UTC, 174 cash transitions on 25 tables:
 * fn_cash_capture_hand_manifest committed a median 151 ms after the 1,800 ms
 * rest ended and the hand started a median 132 ms after that. The round trip
 * was sent only after the rest. It is now sent under the rest, and the deal
 * uses its answer only for the identical roster, stacks, number and lease.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
const { rpc } = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock('../services/supabase/client.js', () => ({
  supabase: {
    rpc,
    from: () => {
      throw new Error('Unexpected database write');
    },
  },
  maintenanceSupabase: {},
}));
vi.mock('../services/errorReporter.js', () => ({ reportError: vi.fn() }));
import { ServerTableEngine } from './ServerTableEngine.js';
import { HAND_COMPLETION } from '../config/handCompletionSpec.js';

const engines: any[] = [];
const table = '20000000-0000-4000-8000-000000000009';
const generation = '70000000-0000-4000-8000-000000000009';
const manifest = '60000000-0000-4000-8000-000000000009';
const SRC = readFileSync(new URL('./ServerTableEngineDealing.ts', import.meta.url), 'utf8');

beforeEach(() => {
  rpc.mockReset();
});
afterEach(() => {
  for (const engine of engines.splice(0)) {
    engine.running = false;
    (ServerTableEngine as any).releaseCurrentEngine(engine.tableId, engine);
    engine.preciseTimer.dispose();
    engine.engineTelemetry.dispose();
  }
});

function fixture() {
  const engine = new ServerTableEngine(table) as any;
  engines.push(engine);
  expect(engine.claimProcessOwnership()).toBe(true);
  engine.running = true;
  engine.tableInfo = {
    id: table,
    club_id: 'club',
    game_variant: 'nlh',
    game_type: 'cash',
    tournament_id: null,
    max_players: 6,
    small_blind: 1,
    big_blind: 2,
    ante: 0,
    ante_enabled: false,
  };
  const seats = [1, 2, 3].map((seat) => ({
    seat_number: seat,
    user_id: `30000000-0000-4000-8000-00000000000${seat}`,
    username: `Player ${seat}`,
    stack: 100,
    is_horse: seat > 1,
    seat_id: `40000000-0000-4000-8000-00000000000${seat}`,
    occupancy_id: `50000000-0000-4000-8000-00000000000${seat}`,
    seat_joined_at: '2026-09-17T22:00:00.123456+00:00',
  }));
  engine.seatedPlayers = seats;
  engine.preparedHandNumberValue = { n: 1000020, at: Date.now(), epoch: engine.f06AllocationEpoch };
  engine.allocateGlobalHandNumber = vi.fn().mockResolvedValue(1000021);
  engine.getEngineLeaseAuthority = () => ({ verified: true, generation, scope: 'cash' });
  engine.hasCurrentEngineLeaseAuthority = vi.fn(() => true);
  engine.bombPotSchedPersistedJson = 'null';
  engine.eventShadowEnabled = false;
  engine.hub = { emitEvent: vi.fn() };
  engine.refreshRakeConfig = async () => {};
  const prepared = new Error('controller prepared; stop before hand start');
  engine.fetchTimeBankExtras = vi.fn(async () => {
    throw prepared;
  });
  return { engine, seats, prepared };
}

describe('the cash participant manifest is captured under the rest', () => {
  it('is sent from the dealing loop before the seat-move notice and the rest end', () => {
    const prepare = SRC.indexOf('this.prepareCashHandManifest(activePlayers);');
    const notice = SRC.indexOf("'announce_seat_moves',");
    const rest = SRC.indexOf('await this.awaitNextHandRest();');
    expect(prepare).toBeGreaterThan(-1);
    expect(prepare).toBeLessThan(notice);
    const refresh = SRC.indexOf('await this.refreshChangedCashManifest(activePlayers);');
    expect(notice).toBeLessThan(refresh);
    expect(refresh).toBeLessThan(rest);
    // The deal consumes it; there is no second unconditional capture.
    expect(SRC.match(/await this\.takePreparedCashHandManifest\(/g)).toHaveLength(1);
  });

  it('a prepared manifest that has answered costs the deal no round trip', async () => {
    const { engine, seats, prepared } = fixture();
    let answer!: (v: unknown) => void;
    rpc.mockImplementationOnce(
      () => new Promise((resolve) => (answer = resolve)) // still in flight under the rest
    );
    engine.prepareCashHandManifest(seats);
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(rpc.mock.calls[0][1]).toMatchObject({
      p_hand_number: 1000020,
      p_lease_generation: generation,
    });
    answer({ data: { version: 1, manifest_id: manifest }, error: null });
    await expect(engine.dealHand(seats)).rejects.toBe(prepared);
    expect(rpc).toHaveBeenCalledTimes(1);
    for (const seat of seats)
      expect(engine.currentHandSeatGenerations.get(seat.user_id)).toMatchObject({
        funding_manifest_id: manifest,
        occupancy_id: seat.occupancy_id,
        funding_stack_before: 100,
      });
  });

  it('a roster that changed after the request deals on a fresh number with its own manifest', async () => {
    const { engine, seats, prepared } = fixture();
    rpc.mockResolvedValue({ data: { version: 1, manifest_id: manifest }, error: null });
    engine.prepareCashHandManifest(seats);
    const changed = seats.map((s, i) => (i === 0 ? { ...s, stack: 150 } : s));
    engine.seatedPlayers = changed;
    await expect(engine.dealHand(changed)).rejects.toBe(prepared);
    // The number whose request no longer matches is never dealt.
    expect(rpc.mock.calls.map(([, r]) => r.p_hand_number)).toEqual([1000020, 1000021]);
    expect(rpc.mock.calls[1][1].p_participants[0].stack_before).toBe(150);
    expect(engine.allocateGlobalHandNumber).toHaveBeenCalledTimes(1);
  });

  it('a prepared request that failed is asked again inline, exactly as before', async () => {
    const { engine, seats, prepared } = fixture();
    rpc
      .mockResolvedValueOnce({ data: null, error: { message: 'response lost' } })
      .mockResolvedValueOnce({ data: null, error: { message: 'response lost' } })
      .mockResolvedValueOnce({ data: null, error: { message: 'response lost' } })
      .mockResolvedValue({ data: { version: 1, manifest_id: manifest }, error: null });
    engine.prepareCashHandManifest(seats);
    await expect(engine.dealHand(seats)).rejects.toBe(prepared);
    expect(new Set(rpc.mock.calls.map(([, r]) => r.p_hand_number))).toEqual(new Set([1000020]));
    expect(engine.currentHandSeatGenerations.get(seats[0].user_id)).toMatchObject({
      funding_manifest_id: manifest,
    });
  });

  it('keeps an unchanged request and skips speculation on a short roster or expired rest', async () => {
    const { engine, seats } = fixture();
    rpc.mockResolvedValue({ data: { version: 1, manifest_id: manifest }, error: null });
    engine.armNextHandRest(1500);
    engine.prepareCashHandManifest(seats);
    await engine.refreshChangedCashManifest(seats);
    engine.seatedPlayers = seats.slice(2);
    await engine.refreshChangedCashManifest(seats);
    engine.seatedPlayers = seats.slice(1);
    engine.nextHandNotBeforeMs = 0;
    await engine.refreshChangedCashManifest(seats);
    expect(engine.allocateGlobalHandNumber).not.toHaveBeenCalled();
    expect(rpc).toHaveBeenCalledTimes(1);
  });

  it('never sends a replacement after losing authority during allocation', async () => {
    const { engine, seats } = fixture();
    rpc.mockResolvedValue({ data: { version: 1, manifest_id: manifest }, error: null });
    engine.armNextHandRest(1500);
    engine.prepareCashHandManifest(seats);
    engine.seatedPlayers = seats.slice(1);
    engine.allocateGlobalHandNumber.mockImplementation(async () => {
      engine.running = false;
      return 1000021;
    });
    await engine.refreshChangedCashManifest(seats);
    expect(engine.allocateGlobalHandNumber).toHaveBeenCalledTimes(1);
    expect(rpc).toHaveBeenCalledTimes(1);
  });

  it('revalidates after a second change and never attaches the replacement to a different roster', async () => {
    const { engine, seats, prepared } = fixture();
    rpc.mockResolvedValue({ data: { version: 1, manifest_id: manifest }, error: null });
    engine.allocateGlobalHandNumber.mockResolvedValueOnce(1000021).mockResolvedValueOnce(1000022);
    engine.armNextHandRest(1500);
    engine.prepareCashHandManifest(seats);
    engine.seatedPlayers = seats.slice(1);
    await engine.refreshChangedCashManifest(seats);
    expect(rpc).toHaveBeenCalledTimes(2);
    engine.seatedPlayers = seats.slice(0, 2);
    await expect(engine.dealHand(seats)).rejects.toBe(prepared);
    expect(rpc.mock.calls.map(([, r]) => r.p_hand_number)).toEqual([1000020, 1000021, 1000022]);
    expect(engine.currentHandSeatGenerations.has(seats[2].user_id)).toBe(false);
    expect(engine.currentHandSeatGenerations.has(seats[0].user_id)).toBe(true);
  });

  it('a tournament table prepares nothing', () => {
    const { engine, seats } = fixture();
    engine.tableInfo.tournament_id = '80000000-0000-4000-8000-000000000009';
    engine.prepareCashHandManifest(seats);
    expect(rpc).not.toHaveBeenCalled();
  });
});

describe('the 1500 ms Rabbit Hunt rest (owner order 2026-11-09)', () => {
  afterEach(() => vi.useRealTimers());

  it('the next hand waits the whole 1500 ms rest and the manifest round trip overlaps it', async () => {
    expect(HAND_COMPLETION.NEXT_HAND_REST_MS).toBe(1500);
    expect(HAND_COMPLETION.RABBIT_HUNT_WINDOW_MS).toBe(HAND_COMPLETION.NEXT_HAND_REST_MS);
    const { engine, seats, prepared } = fixture();
    vi.useFakeTimers({
      now: Date.UTC(2026, 11, 11, 18, 0, 0),
      toFake: ['setTimeout', 'clearTimeout', 'Date'],
    });
    const armedAt = Date.now();
    let answeredAt = -1;
    rpc.mockImplementationOnce(
      () =>
        new Promise((resolve) =>
          setTimeout(() => {
            answeredAt = Date.now();
            resolve({ data: { version: 1, manifest_id: manifest }, error: null });
          }, 300)
        )
    );
    engine.armNextHandRest(HAND_COMPLETION.NEXT_HAND_REST_MS);
    engine.prepareCashHandManifest(seats);
    // Sent at the start of the rest, not after it.
    expect(rpc).toHaveBeenCalledTimes(1);
    let rested = false;
    const rest = engine.awaitNextHandRest().then(() => {
      rested = true;
    });
    await vi.advanceTimersByTimeAsync(HAND_COMPLETION.NEXT_HAND_REST_MS - 1);
    // The round trip answered inside the rest; the deal has not started.
    expect(answeredAt - armedAt).toBe(300);
    expect(rested).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await rest;
    expect(rested).toBe(true);
    expect(Date.now() - armedAt).toBe(1500);
    vi.useRealTimers();
    // The deal uses the answer captured under the rest: no round trip after it.
    await expect(engine.dealHand(seats)).rejects.toBe(prepared);
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(engine.currentHandSeatGenerations.get(seats[0].user_id)).toMatchObject({
      funding_manifest_id: manifest,
    });
  });
  it('replaces the departed must-move seat under the original deadline, even with a late first reply', async () => {
    vi.useFakeTimers({
      now: Date.UTC(2026, 11, 21, 16, 9, 44),
      toFake: ['Date', 'setTimeout', 'clearTimeout'],
    });
    const { engine, seats, prepared } = fixture();
    const start = Date.now();
    const replacement = '60000000-0000-4000-8000-000000000010';
    const requests: number[] = [];
    rpc.mockImplementation((_name, params) => {
      requests.push(Date.now() - start);
      const first = params.p_hand_number === 1000020;
      return new Promise((resolve) =>
        setTimeout(
          () =>
            resolve({
              data: { version: 1, manifest_id: first ? manifest : replacement },
              error: null,
            }),
          first ? 1100 : 138
        )
      );
    });
    engine.allocateGlobalHandNumber.mockImplementation(
      () => new Promise((resolve) => setTimeout(() => resolve(1000021), 117))
    );
    engine.armNextHandRest(1500);
    engine.prepareCashHandManifest(seats);
    await vi.advanceTimersByTimeAsync(560);
    // The notice just executed a must-move. dealHand still receives the original roster.
    engine.seatedPlayers = seats.slice(1);
    const run = async () => {
      await engine.refreshChangedCashManifest(seats);
      await engine.awaitNextHandRest();
      await expect(engine.dealHand(seats)).rejects.toBe(prepared);
      return Date.now() - start;
    };
    const completion = run();
    await vi.advanceTimersByTimeAsync(1800);
    expect(await completion).toBe(1500);
    expect(requests).toEqual([0, 677]);
    expect(engine.allocateGlobalHandNumber).toHaveBeenCalledTimes(1);
    expect(rpc.mock.calls[1][1].p_participants.map((p: any) => p.occupancy_id)).toEqual(
      seats.slice(1).map((p) => p.occupancy_id)
    );
    expect(engine.currentHandSeatGenerations.has(seats[0].user_id)).toBe(false);
    for (const seat of seats.slice(1))
      expect(engine.currentHandSeatGenerations.get(seat.user_id).funding_manifest_id).toBe(
        replacement
      );
  });
  it.each([false, true])(
    'a direct stack credit during sleep wakes preparation without dealing early (receipt replay %s)',
    async (replay) => {
      vi.useFakeTimers({
        now: Date.UTC(2026, 11, 21, 16, 33, 22),
        toFake: ['Date', 'setTimeout', 'clearTimeout'],
      });
      const { engine, seats, prepared } = fixture();
      const start = Date.now();
      seats[0].stack = 19.95;
      engine.readCashAddonReceipt = vi.fn(async () =>
        replay ? { appliedToSeat: true, stack: 20, pending: 0, amount: 0.05, queued: false } : null
      );
      engine.getMaxBuyIn = () => 20;
      engine.broadcastCurrentState = vi.fn().mockResolvedValue(undefined);
      engine.chipContinuity = { evaluate: vi.fn().mockResolvedValue(undefined) };
      const captures: number[][] = [];
      rpc.mockImplementation((name, params) => {
        if (name === 'atomic_table_addon') return Promise.resolve({ data: 1, error: null });
        captures.push([
          Date.now() - start,
          params.p_hand_number,
          params.p_participants[0].stack_before,
        ]);
        return new Promise((resolve) =>
          setTimeout(
            () => resolve({ data: { version: 1, manifest_id: manifest }, error: null }),
            170
          )
        );
      });
      engine.allocateGlobalHandNumber.mockImplementation(
        () => new Promise((resolve) => setTimeout(() => resolve(1000021), 101))
      );
      engine.armNextHandRest(1500);
      engine.prepareCashHandManifest(seats);
      const completion = engine.awaitNextHandRest().then(async () => {
        await expect(engine.dealHand(seats)).rejects.toBe(prepared);
        return Date.now() - start;
      });
      await vi.advanceTimersByTimeAsync(600);
      await expect(
        engine.addChips(seats[0].user_id, 0.05, 'credit-under-rest')
      ).resolves.toMatchObject({ success: true, applied: 0.05 });
      await vi.advanceTimersByTimeAsync(1250);
      expect(await completion).toBe(1500);
      expect(captures).toEqual([
        [0, 1000020, 19.95],
        [701, 1000021, 20],
      ]);
      expect(rpc.mock.calls.filter(([name]) => name === 'atomic_table_addon')).toHaveLength(
        replay ? 0 : 1
      );
      expect(engine.currentHandSeatGenerations.get(seats[0].user_id).funding_stack_before).toBe(20);
    }
  );
});

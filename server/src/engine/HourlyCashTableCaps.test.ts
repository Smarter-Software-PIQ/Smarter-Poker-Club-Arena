import { afterEach, describe, expect, it, vi } from 'vitest';
import { ServerTableEngine } from './ServerTableEngine.js';
import * as hourly from '../services/supabase/cashHourlyTables.js';
import * as freeze from '../maintenance/freezeState.js';
const id = '11111111-1111-4111-8111-111111111111';
const engines: any[] = [];
afterEach(() => {
  for (const e of engines.splice(0)) e.preciseTimer.dispose();
  vi.restoreAllMocks();
});
function engine() {
  const e = new ServerTableEngine(id) as any;
  engines.push(e);
  e.running = true;
  e.lifecycleCanMutate = () => true;
  e.isBetweenHands = () => true;
  e.isTournamentTable = () => false;
  e.getEngineLeaseAuthority = () => ({ scope: 'cash', verified: true, generation: id });
  e.acquireSeatBoundary = vi.fn(async () => vi.fn());
  e.releaseDepartedSeats = vi.fn();
  e.broadcastCurrentState = vi.fn();
  e.hub = { emitEvent: vi.fn() };
  e.stop = vi.fn(() => new Promise(() => {}));
  vi.spyOn(freeze, 'isMaintenanceFrozen').mockReturnValue(false);
  // A database without fn_cash_hourly_table_withdraw, unless a case says otherwise.
  vi.spyOn(hourly, 'withdrawHourlyCashClose').mockResolvedValue(null);
  return e;
}
describe('hourly cash closure uses the original hand boundary', () => {
  it.each(['tournament', 'live hand', 'settlement', 'maintenance', 'unverified owner'])(
    'never submits a closure during %s',
    async (condition) => {
      const e = engine();
      if (condition === 'tournament') e.isTournamentTable = () => true;
      if (condition === 'live hand') e.isBetweenHands = () => false;
      if (condition === 'settlement') e.postHandTasksPromise = Promise.resolve();
      if (condition === 'maintenance') vi.mocked(freeze.isMaintenanceFrozen).mockReturnValue(true);
      if (condition === 'unverified owner')
        e.getEngineLeaseAuthority = () => ({ scope: 'cash', verified: false });
      const close = vi.spyOn(hourly, 'closeHourlyCashTable');
      expect(await e.passHourlyCashBoundary()).toBe(false);
      expect(close).not.toHaveBeenCalled();
    }
  );
  it('continues human games and tables waiting on the gradual-close cadence', async () => {
    const e = engine();
    vi.spyOn(hourly, 'closeHourlyCashTable').mockResolvedValue({
      closed: false,
      reason: 'within_cap_or_human',
    });
    expect(await e.passHourlyCashBoundary()).toBe(false);
    expect(e.stop).not.toHaveBeenCalled();
  });
  it('retains the same operation after a lost response and never deals ahead', async () => {
    const e = engine();
    const close = vi
      .spyOn(hourly, 'closeHourlyCashTable')
      .mockRejectedValueOnce(new Error('transport timeout'))
      .mockResolvedValueOnce({ closed: false, reason: 'within_cap_or_human' });
    expect(await e.passHourlyCashBoundary()).toBe(true);
    expect(await e.passHourlyCashBoundary()).toBe(false);
    expect(close.mock.calls[0][1]).toBe(close.mock.calls[1][1]);
    expect(e.hourlyCashOperationId).toBe(null);
  });
  it('waits for a live Lightning hand without removing seats', async () => {
    const e = engine();
    vi.spyOn(hourly, 'closeHourlyCashTable').mockRejectedValue(
      new Error('LIGHTNING_HAND_IN_PROGRESS')
    );
    expect(await e.passHourlyCashBoundary()).toBe(false);
    expect(e.releaseDepartedSeats).not.toHaveBeenCalled();
    expect(e.stop).not.toHaveBeenCalled();
  });
  it('deals on when the database refuses a cash-out row, and asks again under a new id', async () => {
    // Production, 2026-12-31: one Horse's promo unlock was refused, so each attempt to
    // close its table answered 23514 and paused the table for three seconds.
    const e = engine();
    const close = vi.spyOn(hourly, 'closeHourlyCashTable').mockRejectedValue(
      Object.assign(new Error('violates check constraint "ca_promo_unlock_is_paid_for"'), {
        code: '23514',
      })
    );
    expect(await e.passHourlyCashBoundary()).toBe(false);
    expect(e.hourlyCashOperationId).toBe(null);
    expect(await e.passHourlyCashBoundary()).toBe(false);
    expect(close.mock.calls[0][1]).not.toBe(close.mock.calls[1][1]);
    expect(e.releaseDepartedSeats).not.toHaveBeenCalled();
    expect(e.stop).not.toHaveBeenCalled();
  });
  it('drops an operation of unknown outcome once a refusal proves it never committed', async () => {
    const e = engine();
    vi.spyOn(hourly, 'closeHourlyCashTable')
      .mockRejectedValueOnce(new Error('transport timeout'))
      .mockRejectedValueOnce(Object.assign(new Error('refused'), { code: '23514' }));
    expect(await e.passHourlyCashBoundary()).toBe(true);
    expect(await e.passHourlyCashBoundary()).toBe(false);
    expect(e.hourlyCashOperationId).toBe(null);
  });
  it.each(['08006', '40003', '57P01', 'PGRST000', undefined])(
    'still never deals ahead of an answer that proves nothing (%s)',
    async (code) => {
      const e = engine();
      vi.spyOn(hourly, 'closeHourlyCashTable').mockRejectedValue(
        Object.assign(new Error('no answer'), { code })
      );
      expect(await e.passHourlyCashBoundary()).toBe(true);
      expect(e.hourlyCashOperationId).not.toBe(null);
    }
  );
  it.each(['P0001', '57014', '55000', '40001', '40P01', '22003', 'P0404'])(
    'deals on after any refusal that rolled the whole close back (%s)',
    async (code) => {
      // 57014 held a table on 2026-12-29: a statement timeout undoes everything too.
      const e = engine();
      vi.spyOn(hourly, 'closeHourlyCashTable').mockRejectedValue(
        Object.assign(new Error('refused'), { code })
      );
      expect(await e.passHourlyCashBoundary()).toBe(false);
      expect(e.hourlyCashOperationId).toBe(null);
    }
  );
  it.each(['42501', '28000', '58030', 'XX000', 'ERROR', ''])(
    'never deals on an answer that leaves ownership or the commit in doubt (%s)',
    async (code) => {
      const e = engine();
      vi.spyOn(hourly, 'closeHourlyCashTable').mockRejectedValue(
        Object.assign(new Error('in doubt'), { code })
      );
      expect(await e.passHourlyCashBoundary()).toBe(true);
      expect(e.hourlyCashOperationId).not.toBe(null);
    }
  );
  it.each(['57014', '55P03', '40P01', '40001', '22023', '53300'])(
    'keeps holding after an unanswered attempt when the retry is refused with %s',
    async (code) => {
      // The retry can fail while it waits for the first request, which may still commit.
      const e = engine();
      const close = vi
        .spyOn(hourly, 'closeHourlyCashTable')
        .mockRejectedValueOnce(new Error('transport timeout'))
        .mockRejectedValueOnce(Object.assign(new Error('lost the wait'), { code }))
        .mockResolvedValueOnce({ closed: false, reason: 'within_cap_or_human' });
      expect(await e.passHourlyCashBoundary()).toBe(true);
      expect(await e.passHourlyCashBoundary()).toBe(true);
      expect(e.hourlyCashUnconfirmed).toBe(2);
      // The answer that settles it comes back under the same operation id.
      expect(await e.passHourlyCashBoundary()).toBe(false);
      expect(new Set(close.mock.calls.map((c) => c[1])).size).toBe(1);
      expect(e.hourlyCashOperationId).toBe(null);
    }
  );
  it.each([
    ['23514', 'violates check constraint'],
    ['P0001', 'cash_hourly_departure_unconfirmed'],
    ['55000', 'refused'],
    ['22023', 'CASHOUT_STALE_OCCUPANCY'],
    ['55P03', 'LIGHTNING_HAND_IN_PROGRESS: seat'],
  ])(
    'deals on after an unanswered attempt when %s was raised past the operation lock',
    async (code, message) => {
      const e = engine();
      vi.spyOn(hourly, 'closeHourlyCashTable')
        .mockRejectedValueOnce(new Error('transport timeout'))
        .mockRejectedValueOnce(Object.assign(new Error(message), { code }));
      expect(await e.passHourlyCashBoundary()).toBe(true);
      expect(await e.passHourlyCashBoundary()).toBe(false);
      expect(e.hourlyCashOperationId).toBe(null);
      expect(e.hourlyCashUnconfirmed).toBe(0);
    }
  );
  describe('an unanswered close is settled by withdrawing its id', () => {
    const lost = () => new Error('transport timeout');
    const paid = {
      closed: true as const,
      departures: [{ user_id: id, occupancy_id: id, seat_number: 2 }],
    };
    function doubt(answer: () => Promise<unknown>) {
      const e = engine();
      const close = vi.spyOn(hourly, 'closeHourlyCashTable').mockRejectedValueOnce(lost());
      const withdraw = vi
        .spyOn(hourly, 'withdrawHourlyCashClose')
        .mockImplementation(answer as never);
      return { e, close, withdraw };
    }

    it('deals once the id is withdrawn, and never asks the close again under it', async () => {
      const { e, close, withdraw } = doubt(async () => ({
        closed: false,
        reason: 'operation_withdrawn',
      }));
      expect(await e.passHourlyCashBoundary()).toBe(true);
      expect(withdraw).not.toHaveBeenCalled();
      expect(await e.passHourlyCashBoundary()).toBe(false);
      expect(withdraw.mock.calls).toEqual([[id, close.mock.calls[0][1]]]);
      expect(close).toHaveBeenCalledOnce();
      expect([e.hourlyCashOperationId, e.hourlyCashUnconfirmed]).toEqual([null, 0]);
      // The next close is a new operation, once the table has had its rest.
      e.hourlyCashRestUntil = 0;
      close.mockResolvedValueOnce({ closed: false, reason: 'within_cap_or_human' });
      expect(await e.passHourlyCashBoundary()).toBe(false);
      expect(close.mock.calls[1][1]).not.toBe(close.mock.calls[0][1]);
    });

    it('empties the seats and stops when the first request had paid them', async () => {
      const { e } = doubt(async () => paid);
      expect(await e.passHourlyCashBoundary()).toBe(true);
      expect(await e.passHourlyCashBoundary()).toBe(true);
      expect(e.releaseDepartedSeats).toHaveBeenCalledWith([{ userId: id, occupancyId: id }]);
      expect(e.stop).toHaveBeenCalledOnce();
    });

    it.each(['57014', '55P03', '40P01', '23505', 'P0001', '55000', '42501', '08006', undefined])(
      'keeps holding while the withdrawal itself is not confirmed (%s)',
      async (code) => {
        const { e, close, withdraw } = doubt(async () => {
          throw Object.assign(new Error('not confirmed'), { code });
        });
        expect(await e.passHourlyCashBoundary()).toBe(true);
        expect(await e.passHourlyCashBoundary()).toBe(true);
        expect(await e.passHourlyCashBoundary()).toBe(true);
        expect(withdraw.mock.calls.map((c) => c[1])).toEqual(Array(2).fill(close.mock.calls[0][1]));
        expect(close).toHaveBeenCalledOnce();
      }
    );

    it('asks the close again, as before, while the database has no such function', async () => {
      const { e, close } = doubt(async () => null);
      close.mockResolvedValueOnce({ closed: false, reason: 'within_cap_or_human' });
      expect(await e.passHourlyCashBoundary()).toBe(true);
      expect(await e.passHourlyCashBoundary()).toBe(false);
      expect(close.mock.calls[0][1]).toBe(close.mock.calls[1][1]);
    });

    it('lets a table with a person at it deal on the pass after the answer was lost', async () => {
      const { e, close } = doubt(async () => ({ closed: false, reason: 'operation_withdrawn' }));
      // The close would time out for ever; it is never asked again.
      close.mockRejectedValue(Object.assign(new Error('timeout'), { code: '57014' }));
      const waits: number[] = [];
      e.sleep = async (ms: number) => void waits.push(ms);
      e.refreshOperatorFloor = async () => {};
      expect(await e.passOperatorFloorBoundary()).toBe(true);
      await e.waitAtOperatorFloorBoundary();
      e.humansSeated = () => 1;
      e.seatedPlayers = [{ user_id: id }];
      expect(await e.passOperatorFloorBoundary()).toBe(false);
      expect(waits).toEqual([250]);
    });
  });

  it('asks again in a quarter of a second when an answer is missing, and never calls it an operator hold', async () => {
    const e = engine();
    const phases: string[] = [];
    const waits: number[] = [];
    e.setLoopPhase = (phase: string) => phases.push(phase);
    e.sleep = async (ms: number) => void waits.push(ms);
    e.refreshOperatorFloor = async () => {};
    vi.spyOn(hourly, 'closeHourlyCashTable').mockRejectedValue(new Error('transport timeout'));
    for (let i = 0; i < 6; i++) {
      expect(await e.passOperatorFloorBoundary()).toBe(true);
      await e.waitAtOperatorFloorBoundary();
    }
    expect(new Set(phases)).toEqual(new Set(['hourly_cash_close_unconfirmed']));
    expect(waits).toEqual([250, 500, 1000, 2000, 3000, 3000]);
    // The wait is a delay nobody asked for, so the engine's own gap metric counts it.
    const idle = (ServerTableEngine as any).IDLE_LOOP_PHASES as Set<string>;
    expect(idle.has('hourly_cash_close_unconfirmed')).toBe(false);
    expect(idle.has('operator_floor_hold')).toBe(true);
  });
  describe('a pause never lets a table deal past an unanswered close', () => {
    const pauses: Array<[string, (e: any) => void]> = [
      ['a live hand', (e) => (e.isBetweenHands = () => false)],
      ['an engine that may not write', (e) => (e.lifecycleCanMutate = () => false)],
      ['the maintenance freeze', () => vi.mocked(freeze.isMaintenanceFrozen).mockReturnValue(true)],
      ['a settlement', (e) => (e.postHandTasksPromise = Promise.resolve())],
      ['the weekly payout pause', (e) => e.weeklyPayoutPauseOwners.add('payout')],
      ['the maintenance pause', (e) => (e.maintenancePaused = true)],
      ['no lease', (e) => (e.getEngineLeaseAuthority = () => null)],
      [
        'an unverified lease',
        (e) => (e.getEngineLeaseAuthority = () => ({ scope: 'cash', verified: false })),
      ],
      [
        'a lease of another scope',
        (e) => (e.getEngineLeaseAuthority = () => ({ scope: 'tournament', verified: true })),
      ],
    ];
    async function inDoubt() {
      const e = engine();
      const close = vi
        .spyOn(hourly, 'closeHourlyCashTable')
        .mockRejectedValue(new Error('transport timeout'));
      expect(await e.passHourlyCashBoundary()).toBe(true);
      close.mockClear();
      return { e, close };
    }
    it.each(pauses)('%s, before the seats are fenced', async (_name, pause) => {
      const { e, close } = await inDoubt();
      const operation = e.hourlyCashOperationId;
      pause(e);
      expect(await e.passHourlyCashBoundary()).toBe(true);
      expect(close).not.toHaveBeenCalled();
      expect([e.hourlyCashOperationId, e.hourlyCashUnconfirmed]).toEqual([operation, 1]);
    });
    it.each(pauses.slice(0, 3))('%s, once the seats are fenced', async (_name, pause) => {
      const { e, close } = await inDoubt();
      const release = vi.fn();
      e.acquireSeatBoundary = async () => (pause(e), release);
      expect(await e.passHourlyCashBoundary()).toBe(true);
      expect(close).not.toHaveBeenCalled();
      expect(release).toHaveBeenCalledOnce();
    });
    it.each(pauses.slice(0, 3))('%s holds nothing without a doubt', async (_name, pause) => {
      const e = engine();
      e.acquireSeatBoundary = async () => (pause(e), vi.fn());
      expect(await e.passHourlyCashBoundary()).toBe(false);
      expect(await e.passHourlyCashBoundary()).toBe(false);
    });
  });

  it.each(['withdrawn', 'cancelled by the time limit'])(
    'rests a minute after a close that was too slow (%s), then asks under a new id',
    async (how) => {
      vi.useFakeTimers({ toFake: ['Date'], now: 1_000_000 });
      try {
        const e = engine();
        const slow = Object.assign(new Error('canceling statement'), { code: '57014' });
        const close = vi
          .spyOn(hourly, 'closeHourlyCashTable')
          .mockRejectedValueOnce(how === 'withdrawn' ? new Error('transport timeout') : slow)
          .mockResolvedValue({ closed: false, reason: 'within_cap_or_human' });
        if (how === 'withdrawn') {
          vi.mocked(hourly.withdrawHourlyCashClose).mockResolvedValue({
            closed: false,
            reason: 'operation_withdrawn',
          });
          expect(await e.passHourlyCashBoundary()).toBe(true);
        }
        expect(await e.passHourlyCashBoundary()).toBe(false);
        vi.setSystemTime(Date.now() + 59_999);
        expect(await e.passHourlyCashBoundary()).toBe(false);
        expect(close).toHaveBeenCalledOnce();
        vi.setSystemTime(Date.now() + 1);
        expect(await e.passHourlyCashBoundary()).toBe(false);
        expect(close).toHaveBeenCalledTimes(2);
        expect(close.mock.calls[1][1]).not.toBe(close.mock.calls[0][1]);
        // An ordinary answer needs no rest.
        expect(await e.passHourlyCashBoundary()).toBe(false);
        expect(close).toHaveBeenCalledTimes(3);
      } finally {
        vi.useRealTimers();
      }
    }
  );

  it('is seen as stalled when one close stays unanswered for longer than a minute', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: 1_000_000 });
    try {
      const e = engine();
      const tick = (ms: number) => vi.setSystemTime(Date.now() + ms);
      e.sleep = async (ms: number) => tick(ms);
      e.refreshOperatorFloor = async () => {};
      const close = vi
        .spyOn(hourly, 'closeHourlyCashTable')
        .mockRejectedValue(new Error('transport timeout'));
      const hold = async (ms: number) => {
        for (const until = Date.now() + ms; Date.now() < until; ) {
          expect(await e.passOperatorFloorBoundary()).toBe(true);
          await e.waitAtOperatorFloorBoundary();
        }
      };
      await hold(55_000);
      expect(e.msSinceProgress()).toBeLessThanOrEqual(3_000);
      // GameServer calls a table stalled at 120 s without progress and rebuilds it at 180 s.
      await hold(190_000);
      expect(e.msSinceProgress()).toBeGreaterThan(180_000);
      // An answer ends that doubt, and the next one has its own minute.
      close.mockResolvedValueOnce({ closed: false, reason: 'within_cap_or_human' });
      expect(await e.passOperatorFloorBoundary()).toBe(false);
      await hold(30_000);
      expect(e.msSinceProgress()).toBeLessThanOrEqual(3_000);
    } finally {
      vi.useRealTimers();
    }
  });
  it('still polls a real operator hold every three seconds, under its own name', async () => {
    const e = engine();
    const phases: string[] = [];
    const waits: number[] = [];
    e.setLoopPhase = (phase: string) => phases.push(phase);
    e.sleep = async (ms: number) => void waits.push(ms);
    e.refreshOperatorFloor = async () => {
      e.operatorFloorPaused = true;
    };
    const close = vi.spyOn(hourly, 'closeHourlyCashTable');
    expect(await e.passOperatorFloorBoundary()).toBe(true);
    await e.waitAtOperatorFloorBoundary();
    expect([phases, waits]).toEqual([['operator_floor_hold'], [3000]]);
    expect(close).not.toHaveBeenCalled();
  });
  it('announces committed occupancies and stops without awaiting its own loop', async () => {
    const e = engine();
    vi.spyOn(hourly, 'closeHourlyCashTable').mockResolvedValue({
      closed: true,
      departures: [
        {
          ok: true,
          stack: 100,
          credited: true,
          seat_number: 2,
          occupancy_id: id,
          user_id: id,
          table_id: id,
          idempotency_key: 'cashout:occupancy:' + id,
          tournament_table: false,
        },
      ],
    });
    expect(await e.passHourlyCashBoundary()).toBe(true);
    expect(e.releaseDepartedSeats).toHaveBeenCalledWith([{ userId: id, occupancyId: id }]);
    expect(e.hub.emitEvent).toHaveBeenCalledWith(
      id,
      expect.objectContaining({ type: 'seat_left', mid_hand: false })
    );
    expect(e.stop).toHaveBeenCalledOnce();
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_REQUEST_DEADLINE_MS } from '../../src/utils/requestDeadline';

const { rpc, emit, signals, reportError } = vi.hoisted(() => ({
  reportError: vi.fn(),
  rpc: vi.fn(),
  emit: vi.fn(),
  signals: [] as AbortSignal[],
}));
vi.mock('../../src/lib/supabase', () => ({
  getAuthUser: async () => ({ data: { user: { id: 'player' } }, error: null }),
  supabase: {
    rpc: (...args: unknown[]) => {
      const result = Promise.resolve(rpc(...args));
      return Object.assign(result, {
        abortSignal: (signal: AbortSignal) => {
          signals.push(signal);
          return result;
        },
      });
    },
  },
}));
vi.mock('../../src/core/MasterBus', () => ({
  masterBus: { emit, subscribe: vi.fn(() => vi.fn()) },
}));
vi.mock('../../src/utils/errorReporter', () => ({ reportError }));
import { tournamentService } from '../../src/services/TournamentService';

beforeEach(() => {
  vi.useFakeTimers();
  rpc.mockReset();
  emit.mockClear();
  reportError.mockClear();
  signals.length = 0;
  localStorage.clear();
  sessionStorage.clear();
  vi.stubGlobal('navigator', { locks: { request: (_key: string, fn: () => unknown) => fn() } });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function receipt(kind: string, request?: Record<string, unknown>) {
  return {
    data:
      kind === 'unregister' || kind === 'seat'
        ? {
            ok: true,
            request_id: request?.p_request_id,
            registration_id: 'registration',
            refunded_chips: 10,
            returned_ticket_value: 0,
            wallet_chips_from_satellite_entitlements: 0,
          }
        : {
            success: true,
            new_stack: 1000,
            rebuy_type: kind,
            atomic_tournament_chip_purchase: 'v1',
            seated: true,
            table_id: 'table',
            seat_number: 1,
          },
    error: null,
  };
}
function call(kind: string, id: string) {
  if (kind === 'unregister') return tournamentService.unregisterPlayer(id, 'player');
  if (kind === 'seat') return tournamentService.leaveTournamentSeatAndRefund(id, 'player');
  return kind === 'addon'
    ? tournamentService.processAddOn(id, 'player')
    : tournamentService.processRebuy(id, 'player', 'original-prompt');
}
function tournament(kind: string, id: string) {
  return {
    id,
    starting_chips: 1000,
    rebuy_chips: 1000,
    addon_chips: 1000,
    buy_in_amount: 10,
    rebuy_cost: 10,
    addon_cost: 10,
    is_reentry: kind === 'reentry',
    is_rebuy: kind !== 'reentry',
  } as never;
}

describe('tournament financial requests preserve their identity after a hung response', () => {
  it.each(['rebuy', 'addon'] as const)(
    'does not submit a changed automatic %s quote',
    async (kind) => {
      const id = 'auto-price-changed-' + kind;
      vi.spyOn(tournamentService, 'getTournament').mockResolvedValue(tournament(kind, id));
      const action =
        kind === 'rebuy'
          ? tournamentService.processRebuy(id, 'player', 'automatic-offer', 9)
          : tournamentService.processAddOn(id, 'player', 9);
      await expect(action).rejects.toThrow(/price changed|not submitted/i);
      expect(rpc).not.toHaveBeenCalled();
    }
  );

  it.each(['rebuy', 'reentry', 'addon', 'unregister', 'seat'])(
    '%s releases the control, retains uncertainty, and ignores its late reply',
    async (kind) => {
      const id = 'hung-' + kind;
      vi.spyOn(tournamentService, 'getTournament').mockResolvedValue(tournament(kind, id));
      vi.spyOn(tournamentService, 'getCurrentLevelState').mockReturnValue({
        levelIndex: 3,
      } as never);
      const late: Array<() => void> = [];
      rpc.mockImplementation(
        (_name, request) =>
          new Promise((resolve) => {
            late.push(() => resolve(receipt(kind, request)));
          })
      );
      let outcome: unknown = 'pending';
      const first = call(kind, id).then(
        (value) => {
          outcome = value;
        },
        (error) => {
          outcome = error;
        }
      );
      try {
        await vi.advanceTimersByTimeAsync(DEFAULT_REQUEST_DEADLINE_MS * 2 + 1);
        expect(outcome).toBeInstanceOf(Error);
        expect(emit).not.toHaveBeenCalled();
        const original = rpc.mock.calls[0][1];
        expect(signals.length).toBeGreaterThan(0);
        expect(signals.every((signal) => signal.aborted)).toBe(true);
        vi.mocked(tournamentService.getTournament).mockRejectedValue(
          new Error('Read Must Not Repeat')
        );
        rpc.mockImplementationOnce((_name, request) => receipt(kind, request));
        await call(kind, id);
        expect(
          rpc.mock.calls.every((args) => JSON.stringify(args[1]) === JSON.stringify(original))
        ).toBe(true);
        const expectedEmits = kind === 'unregister' ? 2 : 1;
        expect(emit).toHaveBeenCalledTimes(expectedEmits);
        late.forEach((resolve) => resolve());
        await vi.advanceTimersByTimeAsync(0);
        expect(emit).toHaveBeenCalledTimes(expectedEmits);
      } finally {
        late.forEach((resolve) => resolve());
        await vi.advanceTimersByTimeAsync(0);
        await first;
      }
    }
  );
});

describe('a tournament purchase whose answer is late is asked about before anybody is told it failed', () => {
  const buy = async (kind: 'rebuy' | 'reentry' | 'addon', id: string) => {
    vi.spyOn(tournamentService, 'getTournament').mockResolvedValue(tournament(kind, id));
    vi.spyOn(tournamentService, 'getCurrentLevelState').mockReturnValue({ levelIndex: 3 } as never);
    const outcome = call(kind, id).then(
      (value) => value,
      (error) => error
    );
    await vi.advanceTimersByTimeAsync(DEFAULT_REQUEST_DEADLINE_MS + 1);
    return outcome;
  };

  it.each(['rebuy', 'reentry', 'addon'] as const)(
    '%s returns the purchase already made, once, with nothing reported',
    async (kind) => {
      rpc
        .mockImplementationOnce(() => new Promise(() => {}))
        .mockImplementationOnce((_name, request) => receipt(kind, request));
      const expected =
        kind === 'addon'
          ? { success: true, newStack: 1000 }
          : { success: true, newStack: 1000, tableId: 'table', seatNumber: 1 };
      expect(await buy(kind, 'late-answer-' + kind)).toEqual(expected);
      expect(rpc).toHaveBeenCalledTimes(2);
      expect(rpc.mock.calls[1]).toEqual(rpc.mock.calls[0]);
      expect(emit).toHaveBeenCalledTimes(1);
      expect(reportError).not.toHaveBeenCalled();
    }
  );

  it.each(['rebuy', 'reentry', 'addon'] as const)(
    '%s takes a refusal as the answer and does not ask again',
    async (kind) => {
      rpc.mockResolvedValue({
        data: null,
        error: { code: '55000', message: 'Purchase Period Is Closed' },
      });
      expect(await buy(kind, 'refused-' + kind)).toMatchObject({ code: '55000' });
      expect(rpc).toHaveBeenCalledTimes(1);
      expect(reportError).toHaveBeenCalledTimes(1);
    }
  );
});

describe('purchase payload preparation has a bounded read', () => {
  it.each(['rebuy', 'reentry', 'addon'])(
    '%s never submits after a late preparation read',
    async (kind) => {
      const id = 'read-' + kind;
      let finishRead!: (value: never) => void;
      const read = vi.spyOn(tournamentService, 'getTournament').mockImplementation(
        () =>
          new Promise((resolve) => {
            finishRead = resolve;
          })
      );
      vi.spyOn(tournamentService, 'getCurrentLevelState').mockReturnValue({
        levelIndex: 3,
      } as never);
      let outcome: unknown = 'pending';
      const first = call(kind, id).then(
        (value) => {
          outcome = value;
        },
        (error) => {
          outcome = error;
        }
      );
      try {
        await vi.advanceTimersByTimeAsync(DEFAULT_REQUEST_DEADLINE_MS + 1);
        expect(outcome).toMatchObject({ name: 'TournamentPurchaseNotSubmittedError' });
        expect(rpc).not.toHaveBeenCalled();
        expect(localStorage.length).toBe(0);
        expect(read.mock.calls[0][1]?.signal?.aborted).toBe(true);
        finishRead(tournament(kind, id));
        await first;
        await vi.advanceTimersByTimeAsync(0);
        expect(rpc).not.toHaveBeenCalled();
        read.mockResolvedValue(tournament(kind, id));
        rpc.mockResolvedValue(receipt(kind));
        await call(kind, id);
        expect(rpc).toHaveBeenCalledTimes(1);
        expect(emit).toHaveBeenCalledTimes(1);
      } finally {
        finishRead(tournament(kind, id));
        await vi.advanceTimersByTimeAsync(0);
        await first;
      }
    }
  );
});

describe('idempotency and refusal-stop contract across all tournament money RPCs', () => {
  it.each(['unregister', 'seat'] as const)(
    '%s stops immediately on a DB error.code refusal without retrying',
    async (kind) => {
      rpc.mockResolvedValue({
        data: null,
        error: { code: '55000', message: 'Tournament already started' },
      });
      await expect(call(kind, 'db-refusal-' + kind)).rejects.toThrow(
        /Could Not Confirm Tournament Unregistration/i
      );
      expect(rpc).toHaveBeenCalledTimes(1);
      expect(reportError).toHaveBeenCalledTimes(1);
    }
  );

  it.each(['unregister', 'seat'] as const)(
    '%s replays once with the exact same p_request_id when unanswered',
    async (kind) => {
      rpc
        .mockImplementationOnce(() => new Promise(() => {}))
        .mockImplementationOnce((_name, request) => receipt(kind, request));
      const pending = call(kind, 'unanswered-' + kind);
      await vi.advanceTimersByTimeAsync(DEFAULT_REQUEST_DEADLINE_MS + 1);
      const res = await pending;
      expect(res).toMatchObject({ refundedChips: 10 });
      expect(rpc).toHaveBeenCalledTimes(2);
      expect(rpc.mock.calls[1]).toEqual(rpc.mock.calls[0]);
      expect(rpc.mock.calls[0][1]).toHaveProperty('p_request_id');
      expect(reportError).not.toHaveBeenCalled();
    }
  );

  it('registerPlayer stops immediately on a DB error.code refusal without retrying', async () => {
    vi.spyOn(tournamentService, 'getTournament').mockResolvedValue({
      id: 'reg-refused',
      club_id: 'club-1',
      status: 'REGISTERING',
      buy_in_amount: 10,
      buy_in_fee: 1,
      is_private: false,
    } as never);
    rpc.mockResolvedValue({
      data: null,
      error: { code: 'P0001', message: 'Insufficient balance' },
    });
    await expect(tournamentService.registerPlayer('reg-refused', 'player', 'Hero')).rejects.toThrow(
      /Could Not Confirm Tournament Registration/i
    );
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(rpc.mock.calls[0][0]).toBe('fn_register_for_tournament_request');
    expect(rpc.mock.calls[0][1]).toHaveProperty('p_request_id');
  });

  it('registerPlayer replays once with the exact same p_request_id on an unanswered transport drop', async () => {
    vi.spyOn(tournamentService, 'getTournament').mockResolvedValue({
      id: 'reg-unanswered',
      club_id: 'club-1',
      status: 'REGISTERING',
      buy_in_amount: 10,
      buy_in_fee: 1,
      is_private: false,
    } as never);
    rpc.mockRejectedValueOnce(new Error('Failed to fetch')).mockResolvedValueOnce({
      data: null,
      error: { code: 'P0001', message: 'already_registered' },
    });
    await expect(
      tournamentService.registerPlayer('reg-unanswered', 'player', 'Hero')
    ).rejects.toThrow(/Could Not Confirm Tournament Registration/i);
    expect(rpc).toHaveBeenCalledTimes(2);
    expect(rpc.mock.calls[1][0]).toBe('fn_register_for_tournament_request');
    expect(rpc.mock.calls[1][1]).toEqual(rpc.mock.calls[0][1]);
  });
});

describe('promo-funded tournament refusals', () => {
  const message =
    'Promo Chips Can Enter Events Up To 50 Chips Until Their Fees Are Paid. Your Own Chips Do Not Cover This Entry.';
  it.each(['addon', 'rebuy', 'reentry', 'registration'])(
    'distinguishes a refused %s from a lost reply',
    async (kind) => {
      const id = 'capped-' + kind;
      vi.spyOn(tournamentService, 'getTournament').mockResolvedValue({
        ...(tournament(kind, id) as object),
        club_id: 'club-1',
        status: 'REGISTERING',
        buy_in_amount: 100,
        buy_in_fee: 0,
        addon_cost: 100,
        rebuy_cost: 100,
      } as never);
      rpc.mockResolvedValue({
        data: null,
        error: { code: 'P0001', hint: 'promo_only_entry_cap', message },
      });
      await expect(
        kind === 'registration'
          ? tournamentService.registerPlayer(id, 'player', 'Hero')
          : call(kind, id)
      ).rejects.toMatchObject({
        name: 'TournamentPromoRefusal',
        message: expect.stringContaining('No Chips Were Charged'),
      });
      expect(rpc).toHaveBeenCalledTimes(1);
      expect(emit).not.toHaveBeenCalledWith('BALANCE_UPDATED', expect.anything());
      expect(reportError).not.toHaveBeenCalledWith(
        expect.anything(),
        expect.stringMatching(/unconfirmed/),
        expect.anything()
      );
      if (kind !== 'registration') {
        expect(localStorage.length).toBe(0);
        expect(sessionStorage.length).toBe(0);
      }
    }
  );
  it('does not describe a finalized add-on as still to come after the clock is cleared', async () => {
    vi.spyOn(tournamentService, 'getTournament').mockResolvedValue({
      add_on_available: true,
      prize_pool_finalized: true,
      status: 'RUNNING',
    } as never);
    expect(await tournamentService.canAddOn('closed')).toEqual({
      allowed: false,
      reason: 'Add-On Period Has Ended',
    });
  });
});

describe('an add-on the database refuses says why (2026-12-27)', () => {
  const offer = (id: string) =>
    vi.spyOn(tournamentService, 'getTournament').mockResolvedValue({
      ...(tournament('addon', id) as object),
      addon_cost: 100,
    } as never);
  const refused = (message: string, code = 'P0001') => ({ data: null, error: { code, message } });

  it.each([
    ['Insufficient club chips: need 1100.00, have 25.50', /Costs 1,100 Chips And You Have 25\.5\./],
    ['Add-on already taken', /^You Already Have The Add-On/],
    ['No Live Seat For This addon - Aborting So No Charge Is Made', /^You Need A Seat/],
    ['Add-on requires exactly one locked live tournament seat', /^You Need A Seat/],
    ['Add-On Period Is Closed Or The Prize Pool Is Already Finalized', /Period Has Ended/],
  ])('%s', async (raw, shown) => {
    offer('plain-refusal');
    rpc.mockResolvedValue(refused(raw));
    await expect(call('addon', 'plain-refusal')).rejects.toMatchObject({
      name: 'TournamentPromoRefusal',
      message: expect.stringMatching(shown),
    });
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(emit).not.toHaveBeenCalledWith('BALANCE_UPDATED', expect.anything());
    // Nothing is left to retry: the next tap asks at the current price.
    expect(localStorage.length + sessionStorage.length).toBe(0);
  });

  it.each([
    ['55P03', 'TOURNAMENT_PURCHASE_PLAYER_BUSY: retry this same purchase request'],
    ['57014', 'canceling statement due to statement timeout'],
    ['P0404', 'atomic add-on seat/roster proof is not exact'],
  ])('%s proves nothing and stays unconfirmed', async (code, raw) => {
    offer('no-proof');
    rpc.mockResolvedValue(refused(raw, code));
    await expect(call('addon', 'no-proof')).rejects.not.toMatchObject({
      name: 'TournamentPromoRefusal',
    });
    expect(localStorage.length).toBe(1);
  });

  it('still counts a person who asked in time and was told the period had closed', async () => {
    vi.spyOn(tournamentService, 'getTournament').mockResolvedValue({
      ...(tournament('addon', 'late-line') as object),
      addon_period_ends_at: new Date(Date.now() + 5_000).toISOString(),
    } as never);
    rpc.mockResolvedValue(
      refused('Add-On Period Is Closed Or The Prize Pool Is Already Finalized')
    );
    await expect(call('addon', 'late-line')).rejects.toThrow(/Period Has Ended/);
    expect(reportError).toHaveBeenCalledWith(
      expect.anything(),
      'TournamentService.Addon_RPC_outcome_unconfirmed',
      expect.objectContaining({ code: 'ADDON_NOT_SERVED' })
    );
  });

  it('never says "No Chips Were Charged" while an earlier request is unanswered', async () => {
    offer('unanswered');
    rpc
      .mockRejectedValueOnce(new Error('Failed to fetch'))
      .mockResolvedValue(refused('Insufficient club chips: need 100, have 0'));
    // The same tap asks again, then the player taps again: the first may still commit.
    for (let tap = 0; tap < 2; tap++) {
      await expect(call('addon', 'unanswered')).rejects.not.toMatchObject({
        name: 'TournamentPromoRefusal',
      });
      expect(localStorage.length).toBe(1);
    }
    expect(rpc).toHaveBeenCalledTimes(3);
  });
});

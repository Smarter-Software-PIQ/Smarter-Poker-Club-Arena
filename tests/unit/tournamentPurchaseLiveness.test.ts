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
import { __resetServerClock, recordServerTime } from '../../src/utils/serverClock';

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

describe('a rebuy or re-entry the database refuses says why (2026-12-27)', () => {
  const refused = (message: string, code = '55000') => ({ data: null, error: { code, message } });
  const offer = (kind: string, id: string) =>
    vi.spyOn(tournamentService, 'getTournament').mockResolvedValue(tournament(kind, id));

  it.each([
    ['Rebuy or re-entry decision window has closed', /^Your Time To Buy Back In Has Run Out/],
    ['Rebuy period is closed: late_registration_closed', /No Longer Taking Rebuys/],
    ['Tournament is not accepting rebuys or re-entries', /No Longer Taking Rebuys/],
    ['Rebuy limit reached (5 of 5)', /^You Have Used Every Rebuy/],
    ['Re-entry limit reached (2 of 2)', /^You Have Used Every Rebuy/],
    ['Rebuys are not offered in this tournament', /Does Not Offer Rebuys/],
    ['Stack too high for a rebuy', /After Your Chips Are Gone/],
    ['Only the exact unpaid zero-stack entry may rebuy', /After Your Chips Are Gone/],
    [
      'Finishing Place Already Paid - A Rebuy Cannot Resurrect A Settled Result',
      /Already Been Paid/,
    ],
    [
      'Insufficient club chips: need 35, have 6.18',
      /^This Buy-Back Costs 35 Chips And You Have 6\.18/,
    ],
  ])('%s', async (raw, shown) => {
    for (const kind of ['rebuy', 'reentry']) {
      rpc.mockReset();
      offer(kind, 'plain-' + kind);
      rpc.mockResolvedValue(refused(raw));
      await expect(call(kind, 'plain-' + kind)).rejects.toMatchObject({
        name: 'TournamentPromoRefusal',
        message: expect.stringMatching(shown),
      });
      expect(rpc).toHaveBeenCalledTimes(1);
      expect(localStorage.length + sessionStorage.length).toBe(0);
    }
    expect(reportError).not.toHaveBeenCalled();
  });

  it.each([
    'TOURNAMENT_PURCHASE_PLAYER_BUSY: retry this same purchase request',
    'Bounty Settlement Pending - Rebuy Or Re-Entry Cannot Replace This Entry Generation Yet',
    'exact knockout generation did not close with its purchase',
  ])('%s proves nothing and stays unconfirmed', async (raw) => {
    offer('rebuy', 'no-proof');
    rpc.mockResolvedValue(refused(raw));
    await expect(call('rebuy', 'no-proof')).rejects.not.toMatchObject({
      name: 'TournamentPromoRefusal',
    });
    expect(localStorage.length).toBe(1);
    expect(reportError).toHaveBeenCalled();
  });

  it('never says "No Chips Were Charged" while an earlier request is unanswered', async () => {
    offer('rebuy', 'unanswered-rebuy');
    rpc
      .mockRejectedValueOnce(new Error('Failed to fetch'))
      .mockResolvedValue(refused('Rebuy or re-entry decision window has closed'));
    for (let tap = 0; tap < 2; tap++)
      await expect(call('rebuy', 'unanswered-rebuy')).rejects.not.toMatchObject({
        name: 'TournamentPromoRefusal',
      });
    expect(rpc).toHaveBeenCalledTimes(3);
  });
});

/* The words are matched against sentences that live in SQL. If somebody rewords
   one there, the player is back to "Not Confirmed" and nothing else notices. */
describe('every refusal a player can meet is still worded the way the page reads it', () => {
  it('finds each one in the newest definition of the purchase functions', async () => {
    const { readdirSync, readFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const { tournamentPurchaseRefusal } =
      await import('../../src/services/TournamentPurchaseIntent');
    const folder = join(__dirname, '../../supabase/migrations');
    const files = readdirSync(folder)
      .filter((file) => file.endsWith('.sql'))
      .sort()
      .reverse();
    const newest = (name: string) => {
      const start = new RegExp(`CREATE OR REPLACE FUNCTION public\\.${name}\\s*\\(`, 'i');
      for (const file of files) {
        const sql = readFileSync(join(folder, file), 'utf8');
        const at = sql.search(start);
        if (at >= 0) return sql.slice(at);
      }
      throw new Error(`no definition of ${name}`);
    };
    const sql =
      newest('process_tournament_rebuy') +
      newest('fn_ca_process_tournament_chip_purchase_money_v1');
    const raised = [...sql.matchAll(/RAISE EXCEPTION\s+'((?:[^']|'')*)'/g)].map((match) =>
      match[1].replace(/''/g, "'")
    );
    const spoken = (kind: 'rebuy' | 'addon', said: string) => {
      const line = raised.find((text) => text.startsWith(said));
      expect(line, `the database no longer says "${said}"`).toBeDefined();
      let n = 0;
      const filled = line!
        .replace('No Live Seat For This %', `No Live Seat For This ${kind}`)
        .replace(/%/g, () => String(++n));
      expect(
        tournamentPurchaseRefusal({ code: '55000', message: filled }, kind),
        said
      ).not.toBeNull();
    };
    for (const said of [
      'Add-on already taken',
      'Add-On Period Is Closed',
      'Only one live positive tournament entry',
      'Add-on requires exactly one locked live',
      'No Live Seat For This',
      'Add-ons are not offered',
      'Insufficient club chips',
    ])
      spoken('addon', said);
    for (const said of [
      'Rebuy or re-entry decision window has closed',
      'Rebuy period is closed',
      'Tournament is not accepting rebuys',
      'Rebuy limit reached',
      'Re-entry limit reached',
      'Rebuys are not offered',
      'Re-entries are not offered',
      'Stack too high for a rebuy',
      'Only the exact unpaid zero-stack entry',
      'Finishing Place Already Paid',
      'Bubble Protection Already Paid',
      'Insufficient club chips',
    ])
      spoken('rebuy', said);
  });
});

describe('the add-on on the screen is bought with one request (3 Chip Turbo, 2027-01-01)', () => {
  const offer = { chips: 1000, endsAtMs: Date.parse('2027-01-02T05:07:40.977Z') };

  it('sends the purchase at once, never a read first', async () => {
    const read = vi.spyOn(tournamentService, 'getTournament');
    rpc.mockResolvedValue(receipt('addon'));
    await tournamentService.processAddOn('one-request', 'player', 10, offer);
    expect(read).not.toHaveBeenCalled();
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(rpc.mock.calls[0]).toEqual([
      'process_tournament_rebuy',
      expect.objectContaining({
        p_tournament_id: 'one-request',
        p_rebuy_type: 'addon',
        p_cost: 10,
        p_chips: 1000,
        p_client_token: null,
      }),
    ]);
  });

  it('a page without the offer still reads the event', async () => {
    const read = vi
      .spyOn(tournamentService, 'getTournament')
      .mockResolvedValue(tournament('addon', 'no-offer'));
    vi.spyOn(tournamentService, 'getCurrentLevelState').mockReturnValue({ levelIndex: 3 } as never);
    rpc.mockResolvedValue(receipt('addon'));
    await tournamentService.processAddOn('no-offer', 'player', 10);
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('a price the database no longer charges is refused in words, and nothing stays pending', async () => {
    rpc.mockResolvedValue({
      data: null,
      error: { code: 'P0001', message: 'Price mismatch: client quoted 10, server computed 12' },
    });
    await expect(
      tournamentService.processAddOn('price-moved', 'player', 10, offer)
    ).rejects.toThrow('The Add-On Price Has Changed. No Chips Were Charged.');
    expect(localStorage.length).toBe(0);
  });

  it('times the tap on the server clock, not the phone clock', async () => {
    const closed = {
      data: null,
      error: {
        code: '55000',
        message: 'Add-On Period Is Closed Or The Prize Pool Is Already Finalized',
      },
    };
    rpc.mockResolvedValue(closed);
    // The phone runs 20 seconds behind; the server is already 10 seconds past the end.
    vi.setSystemTime(offer.endsAtMs - 10_000);
    recordServerTime(offer.endsAtMs + 10_000);
    await expect(tournamentService.processAddOn('late-tap', 'player', 10, offer)).rejects.toThrow(
      /Add-On Period Has Ended/
    );
    expect(reportError).not.toHaveBeenCalled();
    __resetServerClock();
    vi.setSystemTime(offer.endsAtMs - 1_000);
    await expect(
      tournamentService.processAddOn('in-time-tap', 'player', 10, offer)
    ).rejects.toThrow(/Add-On Period Has Ended/);
    expect(reportError).toHaveBeenCalledWith(
      expect.anything(),
      'TournamentService.Addon_RPC_outcome_unconfirmed',
      expect.objectContaining({ code: 'ADDON_NOT_SERVED' })
    );
  });
});

import { describe, expect, it, vi } from 'vitest';
import {
  HORSE_GAME,
  HORSE_HANDS,
  HORSE_LIMITS,
  WORST_HAND_BB,
  horseBooks,
  horsesRefusal,
  putHorsesAway,
  runHorsesCase,
  runLimit,
  smallCaller,
  worstLent,
} from '../../scripts/ci/standalone-club-horses-case.mjs';

/**
 * The live proof that an owner's Horses come, play and go home whole (owner order, 2027-01-01). A small club answers
 * here the way the database does, and each fault below is one the case must name.
 */
const CLUB = 'club';
const TABLE = 'table';
interface Faults {
  nobodyComes?: boolean;
  overLimit?: boolean;
  chipLost?: number;
  staysOn?: boolean;
  staysMember?: boolean;
  handsNever?: boolean;
  notInstalled?: boolean;
  lostBefore?: number;
}

function club(faults: Faults = {}) {
  const c = {
    on: false,
    bank: 1000,
    wallet: 8,
    open: false,
    me: false,
    horse: false,
    horseWas: false,
    hands: 0,
    lent: 0,
    result: 0,
    limit: 0,
    closed: [] as string[],
    legs: [] as { category: string; amount: number; created_at: string }[],
  };
  const stand = () => {
    if (!c.horse || faults.staysOn) return;
    c.horse = false;
    const back = c.lent - 0.05 - (faults.chipLost ?? 0);
    c.bank += back;
    c.result = -0.05;
    c.legs.push({ category: 'club_bank_claim', amount: back, created_at: '2' });
    c.lent = 0;
  };
  const state = () => ({
    success: true,
    available: true,
    enabled: c.on,
    max_chips: c.limit,
    playing: c.horse ? 1 : 0,
    chips_out: c.lent,
    at_risk: c.lent + (faults.lostBefore ?? 0),
    ...(faults.lostBefore === undefined ? {} : { lost_7_days: faults.lostBefore }),
    result: c.result,
    bank: c.bank,
  });
  const rpc = vi.fn(async (_token: string, fn: string, args: Record<string, unknown>) => {
    if (fn === 'fn_club_horses_state')
      return faults.notInstalled
        ? { status: 404, body: { code: 'PGRST202' } }
        : { status: 200, body: state() };
    if (fn === 'fn_club_horses_set') {
      c.on = args.p_enabled as boolean;
      c.limit = Number(args.p_max_chips);
      if (!c.on) stand();
      return { status: 200, body: state() };
    }
    if (fn === 'fn_cash_game_create') {
      c.open = true;
      return { status: 200, body: { table_id: TABLE } };
    }
    if (fn === 'atomic_table_buyin') {
      c.me = true;
      c.wallet -= 5;
      return { status: 200, body: {} };
    }
    throw Error(fn);
  });
  const svc = vi.fn(async (path: string) => {
    if (path.startsWith('tables?')) return [{ min_buy_in: 5, max_buy_in: 20 }];
    if (path.startsWith('table_seats?')) {
      if (c.me && c.on && !c.horse && !faults.nobodyComes) {
        c.horse = c.horseWas = true;
        c.lent = faults.overLimit ? 40 : 20;
        c.bank -= c.lent;
        c.legs.push({ category: 'horse_funding', amount: c.lent, created_at: '1' });
      }
      return [
        ...(c.me ? [{ user_id: 'u-a', seat_number: 1, occupancy_id: 'o' }] : []),
        ...(c.horse ? [{ user_id: 'u-h', seat_number: 2, occupancy_id: 'p' }] : []),
      ];
    }
    if (path.startsWith('hand_history?')) {
      if (c.horse && !faults.handsNever) c.hands += 1;
      return Array.from({ length: c.hands }, () => ({ rake_amount: 0, bbj_amount: 0 }));
    }
    if (path.startsWith('chip_ledger?'))
      return c.legs.filter((leg) => path.includes(`category=eq.${leg.category}`));
    if (path.includes('user_id=not.in.(u-o,u-a)'))
      return c.horseWas
        ? [
            {
              user_id: 'u-h',
              chip_balance: 0,
              membership_lifecycle_status: c.horse || faults.staysMember ? 'active' : 'departed',
            },
          ]
        : [];
    return [{ chip_balance: c.wallet }];
  });
  const steps: { name: string; ok: boolean; detail?: unknown }[] = [];
  const step = (name: string, ok: boolean, detail?: unknown) => steps.push({ name, ok, detail });
  const stop = vi.fn();
  const play = vi.fn((_game: unknown) => ({ check: () => {}, stop, hands: [] }));
  const run = () =>
    runHorsesCase({
      clubId: CLUB,
      players: { owner: { token: 'owner', userId: 'u-o' }, A: { token: 'a', userId: 'u-a' } },
      svc,
      rpc,
      engine: vi.fn(async () => {
        c.me = false;
        c.wallet += 5.05;
        return { status: 200, body: { success: true } };
      }),
      patch: {},
      play,
      part: async (name: string, body: () => Promise<void>) => {
        try {
          await body();
        } catch (error) {
          step(name, false, String(error));
        }
      },
      step,
      one: async (path: string) => (await svc(path))[0],
      until: async (what: string, read: () => Promise<unknown>) => {
        for (let i = 0; i < 6; i += 1) {
          const value = await read();
          if (value) return value;
        }
        throw Error(`timed out waiting for ${what}`);
      },
      closeGame: async (_kind: string, id: string) => void c.closed.push(id),
    });
  return {
    c,
    run,
    steps,
    rpc,
    stop,
    play,
    failed: () => steps.filter((s) => !s.ok).map((s) => s.name),
  };
}

describe('the live proof of Horses in a club outside a union', () => {
  it('passes when one comes, plays and brings every chip home, and puts everything away', async () => {
    const t = club();
    expect(await t.run()).toBeNull();
    expect(t.failed()).toEqual([]);
    expect(t.steps).toHaveLength(8);
    expect(t.c).toMatchObject({ on: false, horse: false, me: false, closed: [TABLE] });
    expect(t.stop).toHaveBeenCalled();
  });

  it('is never stopped by what its own earlier runs lost: the limit is what it needs on top of that', async () => {
    const t = club({ lostBefore: 41.35 });
    await t.run();
    expect(t.failed()).toEqual([]);
    expect(t.c.limit).toBe(HORSE_LIMITS.chips + 41.35);
    // Before the seven-day count is installed the limit is the run's own.
    expect(runLimit({ max_chips: 30 })).toBe(HORSE_LIMITS.chips);
    // And more out than the run asked for is still a failure, however large the limit.
    const over = club({ lostBefore: 41.35, overLimit: true });
    await over.run();
    expect(over.failed()).toContain('horses: the limit was never passed');
  });

  it('is not tried, and says so, before the doors are installed', async () => {
    const t = club({ notInstalled: true });
    expect(await t.run()).toContain('not installed yet');
    expect(t.steps).toEqual([]);
  });

  it.each<[string, Faults, string]>([
    ['nobody comes', { nobodyComes: true }, 'horses'],
    ['no hand is dealt', { handsNever: true }, 'horses'],
    ['the limit is passed', { overLimit: true }, 'horses: the limit was never passed'],
    [
      'a chip is missing',
      { chipLost: 1 },
      'horses: every chip is back in the club bank or retired as rake, and no Horse is still a member',
    ],
    [
      'a Horse is still a member',
      { staysMember: true },
      'horses: every chip is back in the club bank or retired as rake, and no Horse is still a member',
    ],
    [
      'one never leaves',
      { staysOn: true },
      'horses: the owner turned them off and every one went home',
    ],
  ])(
    'fails when %s, and still turns Horses off and closes the game',
    async (_what, fault, named) => {
      const t = club(fault);
      await t.run();
      expect(t.failed()).toContain(named);
      expect(t.c.on).toBe(false);
      expect(t.c.closed).toEqual([TABLE]);
    }
  );
});

it('reads the ledger for the worst moment, not the end', () => {
  const leg = (category: string, amount: number) => ({ category, amount });
  expect(
    worstLent([
      leg('horse_funding', 20),
      leg('horse_funding', 10),
      leg('club_bank_claim', 30),
      leg('horse_funding', 5),
    ])
  ).toBe(3000);
});

it("the owner's figure must be the bank's own change", () => {
  const books = {
    bankBefore: 100,
    walletBefore: 8,
    walletAfter: 9,
    hands: [{ rake_amount: 0.5, bbj_amount: 0 }],
    horseWallets: [],
  };
  expect(horseBooks({ ...books, state: { bank: 98.5, result: -1.5 } }).ok).toBe(true);
  expect(horseBooks({ ...books, state: { bank: 98.5, result: 0 } }).ok).toBe(false);
  expect(horseBooks({ ...books, state: { bank: 98.4, result: -1.6 } }).ok).toBe(false);
});

it('a club that is not offered Horses is a reason, not a pass', () => {
  expect(horsesRefusal({ status: 200, body: { success: true, available: false } })).toContain(
    'not offered'
  );
  expect(horsesRefusal({ status: 200, body: { success: true, available: true } })).toBeNull();
});

it('a run that died with Horses on is put away before the club is emptied', async () => {
  const t = club();
  t.c.on = t.c.horse = true;
  t.c.lent = 20;
  const note = vi.fn();
  const away = { rpc: t.rpc, ownerToken: 'owner', clubId: CLUB, note, sleep: async () => {} };
  expect(await putHorsesAway(away)).toBe(true);
  expect(t.c).toMatchObject({ on: false, horse: false });
  expect(note).toHaveBeenCalledWith(
    'Horses are off and every one went home',
    true,
    expect.anything()
  );
  const before = club({ notInstalled: true });
  expect(await putHorsesAway({ ...away, rpc: before.rpc })).toBe(true);
});

describe('the player cannot be played out of its chair', () => {
  const answers = smallCaller(HORSE_GAME.bb);
  const facing = (current_bet: unknown, bet: unknown = 0) =>
    answers(
      {
        current_bet,
        players: [
          { user_id: 'u-h', bet: current_bet },
          { user_id: 'u-a', bet },
        ],
      },
      'u-a'
    );

  it('folds to the bet that emptied it, calls a big blind and checks when it owes nothing', () => {
    expect(facing(5.65)[0]).toBe('fold');
    expect(facing(0.44)[0]).toBe('fold');
    expect(facing(0.11)[0]).toBe('fold');
    expect(facing(0.3, 0.2)[0]).toBe('call');
    expect(facing(0.1, 0.05)[0]).toBe('call');
    expect(facing(0.1, 0.1)).toEqual(['check']);
    expect(facing(0)).toEqual(['check']);
  });

  it('never sends a check while it owes, because the engine reads that as a call', () => {
    for (let owes = 1; owes <= 2000; owes += 1) expect(facing(owes / 100)).not.toContain('check');
  });

  it('folds a hand it is not in', () => {
    expect(answers({ current_bet: 0.1, players: [] }, 'u-a')).toEqual(['fold']);
    expect(answers({ current_bet: 0.1 }, 'u-a')).toEqual(['fold']);
  });

  it('keeps chips through every hand the case needs, and twice over, whatever it is dealt and whatever is bet', () => {
    // The dearest hand there is: whoever plays it bets exactly one big blind more at every chance and always wins.
    for (const blind of [HORSE_GAME.sb, HORSE_GAME.bb]) {
      let lost = 0;
      for (let street = 0; street < 4; street += 1) {
        let mine = street ? 0 : blind;
        let bet = street ? 0 : HORSE_GAME.bb;
        const answer = () => facing(bet, mine)[0];
        if (answer() === 'call') mine = bet; // completes the small blind
        bet = Number((bet + HORSE_GAME.bb).toFixed(2));
        expect(answer()).toBe('call');
        mine = bet;
        lost += mine;
      }
      expect(lost).toBeCloseTo(WORST_HAND_BB * HORSE_GAME.bb, 5);
    }
    const buyIn = 50 * HORSE_GAME.bb; // the least a player may sit down with at this table
    expect(2 * HORSE_HANDS * WORST_HAND_BB * HORSE_GAME.bb).toBeLessThan(buyIn);
  });

  it('is the player the case plays, and a hand without rake balances', async () => {
    const run = club();
    await run.run();
    expect(run.failed()).toEqual([]);
    const { actions } = run.play.mock.calls[0][0] as { actions: typeof answers };
    expect(actions({ current_bet: 5.65, players: [{ user_id: 'u-a', bet: 0 }] }, 'u-a')).toEqual([
      'fold',
    ]);
    const books = {
      bankBefore: 1000,
      walletBefore: 8,
      state: { bank: 1000.15, result: 0.15 },
      walletAfter: 7.85,
    };
    expect(
      horseBooks({ ...books, hands: [{ rake_amount: 0, bbj_amount: 0 }], horseWallets: [] }).ok
    ).toBe(true);
  });
});

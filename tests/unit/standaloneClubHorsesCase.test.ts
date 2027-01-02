import { describe, expect, it, vi } from 'vitest';
import {
  HORSE_GAME,
  HORSE_HANDS,
  HORSE_LIMITS,
  horseBooks,
  horsesRefusal,
  putHorsesAway,
  runHorsesCase,
  runLimit,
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
  neverRefused?: boolean;
  noSecond?: boolean;
  neverGivesWay?: boolean;
  givesWayToNobody?: boolean;
}
/** The table's largest buy-in, which is what a Horse brings. */
const MOST = 20;

function club(faults: Faults = {}) {
  const c = {
    on: false,
    bank: 1000,
    wallets: { 'u-a': 8, 'u-b': 8 } as Record<string, number>,
    open: false,
    people: [] as string[],
    horses: [] as string[],
    were: [] as string[],
    hands: 0,
    lent: 0,
    result: 0,
    limit: 0,
    closed: [] as string[],
    legs: [] as { category: string; amount: number; created_at: string }[],
  };
  let clock = 0;
  let gaveWay = false;
  const leg = (category: string, amount: number) =>
    c.legs.push({ category, amount, created_at: String((clock += 1)).padStart(4, '0') });
  const comes = () => {
    const id = `u-h${c.were.length + 1}`;
    const amount = faults.overLimit ? 2 * MOST : MOST;
    c.horses.push(id);
    c.were.push(id);
    c.lent += amount;
    c.bank -= amount;
    leg('horse_funding', amount);
  };
  const goes = (lost = 0.05 + (faults.chipLost ?? 0)) => {
    c.horses.pop();
    const back = (faults.overLimit ? 2 * MOST : MOST) - lost;
    c.bank += back;
    c.result -= 0.05;
    leg('club_bank_claim', back);
    c.lent -= back + lost;
  };
  // A bank that lends past the limit would also be one whose own count is wrong.
  const atRisk = () =>
    (faults.overLimit ? c.horses.length * MOST : c.lent) + (faults.lostBefore ?? 0);
  const refused = () =>
    c.on && c.horses.length === 1 && c.hands >= HORSE_HANDS && atRisk() + MOST > c.limit;
  const state = () => ({
    success: true,
    available: true,
    enabled: c.on,
    max_chips: c.limit,
    playing: c.horses.length,
    chips_out: c.lent,
    at_risk: atRisk(),
    ...(faults.lostBefore === undefined ? {} : { lost_7_days: faults.lostBefore }),
    result: c.result,
    bank: c.bank,
    waiting_for: refused() && !faults.neverRefused ? 'limit' : null,
  });
  const rpc = vi.fn(async (_token: string, fn: string, args: Record<string, unknown>) => {
    if (fn === 'fn_club_horses_state')
      return faults.notInstalled
        ? { status: 404, body: { code: 'PGRST202' } }
        : { status: 200, body: state() };
    if (fn === 'fn_club_horses_set') {
      c.on = args.p_enabled as boolean;
      c.limit = Number(args.p_max_chips);
      if (!c.on && !faults.staysOn) while (c.horses.length) goes();
      return { status: 200, body: state() };
    }
    if (fn === 'fn_cash_game_create') {
      c.open = true;
      return { status: 200, body: { table_id: TABLE } };
    }
    if (fn === 'atomic_table_buyin') {
      const who = args.p_user_id as string;
      c.people.push(who);
      c.wallets[who] -= 5;
      return { status: 200, body: {} };
    }
    throw Error(fn);
  });
  /** The floor looks: one comes if the limit lets it, and one goes when a person needs the last chair. */
  const floor = () => {
    if (!c.on || !c.people.length || faults.nobodyComes || gaveWay) return;
    if (c.people.length + c.horses.length >= 4) {
      if (faults.neverGivesWay) return;
      goes(0.05);
      gaveWay = true;
      if (faults.givesWayToNobody) c.people.pop();
    } else if (
      !c.horses.length ||
      (!refused() && c.people.length === 1 && c.hands >= HORSE_HANDS)
    ) {
      if (c.horses.length === HORSE_LIMITS.horses) return;
      if (c.horses.length && (faults.neverRefused || faults.noSecond)) return;
      comes();
    }
  };
  const svc = vi.fn(async (path: string) => {
    if (path.startsWith('tables?'))
      return [{ min_buy_in: 5, max_buy_in: MOST, max_players: HORSE_GAME.seats }];
    if (path.startsWith('table_seats?')) {
      floor();
      return [...c.people, ...c.horses].map((user_id, n) => ({
        user_id,
        seat_number: n + 1,
        occupancy_id: `o-${user_id}`,
      }));
    }
    if (path.startsWith('hand_history?')) {
      if (c.horses.length && !faults.handsNever) c.hands += 1;
      return Array.from({ length: c.hands }, () => ({ rake_amount: 0, bbj_amount: 0 }));
    }
    if (path.startsWith('chip_ledger?'))
      return c.legs.filter((row) => path.includes(`category=eq.${row.category}`));
    if (path.includes('user_id=not.in.(u-o,u-a,u-b)'))
      return c.were.map((user_id) => ({
        user_id,
        chip_balance: 0,
        membership_lifecycle_status:
          c.horses.includes(user_id) || faults.staysMember ? 'active' : 'departed',
      }));
    return [{ chip_balance: c.wallets[/user_id=eq\.([^&]+)/.exec(path)![1]] }];
  });
  const steps: { name: string; ok: boolean; detail?: unknown }[] = [];
  const step = (name: string, ok: boolean, detail?: unknown) => steps.push({ name, ok, detail });
  const stop = vi.fn();
  const run = () =>
    runHorsesCase({
      clubId: CLUB,
      players: {
        owner: { token: 'owner', userId: 'u-o' },
        A: { token: 'u-a', userId: 'u-a' },
        B: { token: 'u-b', userId: 'u-b' },
      },
      svc,
      rpc,
      engine: vi.fn(async (token: string) => {
        c.people = c.people.filter((who) => who !== token);
        // Each Horse lost 0.05 to the first player, and nobody else a chip.
        c.wallets[token] += 5 + (token === 'u-a' ? c.were.length * 0.05 : 0);
        return { status: 200, body: { success: true } };
      }),
      patch: {},
      play: vi.fn(() => ({ check: () => {}, stop, hands: [] })),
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
  return { c, run, steps, rpc, stop, failed: () => steps.filter((s) => !s.ok).map((s) => s.name) };
}

describe('the live proof of Horses in a club outside a union', () => {
  it('passes when two come, one gives way to a player, every chip comes home, and everything is put away', async () => {
    const t = club();
    expect(await t.run()).toBeNull();
    expect(t.failed()).toEqual([]);
    expect(t.steps).toHaveLength(13);
    expect(t.c).toMatchObject({ on: false, horses: [], people: [], closed: [TABLE] });
    expect(t.c.were).toHaveLength(2);
    expect(t.stop).toHaveBeenCalled();
  });

  it('is never stopped by what its own earlier runs lost: the limit is what it needs on top of that', async () => {
    const t = club({ lostBefore: 41.35 });
    await t.run();
    expect(t.failed()).toEqual([]);
    expect(
      t.rpc.mock.calls
        .filter(([, fn, args]) => fn === 'fn_club_horses_set' && args.p_enabled)
        .map(([, , args]) => args.p_max_chips)
    ).toEqual([MOST * HORSE_LIMITS.one + 41.35, MOST * HORSE_LIMITS.both + 41.35]);
    // Before the seven-day count is installed the limit is the run's own.
    expect(runLimit({ max_chips: 30 }, 25)).toBe(25);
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
    ['the limit never refuses anybody', { neverRefused: true }, 'horses'],
    ['a second Horse never comes', { noSecond: true }, 'horses'],
    ['no Horse gives its chair up', { neverGivesWay: true }, 'horses'],
    [
      'a player loses the chair instead',
      { givesWayToNobody: true },
      'horses: one gave its chair up, and both players are still in theirs',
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
  t.c.on = true;
  t.c.horses = ['u-h1'];
  t.c.lent = 20;
  const note = vi.fn();
  const away = { rpc: t.rpc, ownerToken: 'owner', clubId: CLUB, note, sleep: async () => {} };
  expect(await putHorsesAway(away)).toBe(true);
  expect(t.c).toMatchObject({ on: false, horses: [] });
  expect(note).toHaveBeenCalledWith(
    'Horses are off and every one went home',
    true,
    expect.anything()
  );
  const before = club({ notInstalled: true });
  expect(await putHorsesAway({ ...away, rpc: before.rpc })).toBe(true);
});

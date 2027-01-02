import { describe, expect, it, vi } from 'vitest';
import {
  horseEventsRefusal,
  horseSitAndGo,
  runHorseEventsCase,
} from '../../scripts/ci/standalone-club-horse-events-case.mjs';

/**
 * The live proof that borrowed Horses play a Sit & Go and go home whole (owner order, 2027-01-02). A small club answers here
 * the way the database does, and each fault below is one the case must name.
 */
interface Faults {
  nobodyComes?: boolean;
  cannotLeave?: boolean;
  doorShut?: boolean;
  noTable?: boolean;
  neverStarts?: boolean;
  neverEnds?: boolean;
  horseWins?: boolean;
  prizeTwice?: boolean;
  prizeLost?: boolean;
  staysAfterOff?: boolean;
  playerLosesPlace?: boolean;
  entryKept?: boolean;
  notRefunded?: boolean;
  staysMember?: boolean;
  overLimit?: boolean;
  notInstalled?: boolean;
  notOffered?: boolean;
  lostBefore?: number;
}
interface Event {
  status: string;
  inside: string[];
  entrants: { user_id: string; position: number | null; prize: number | null }[];
}
const pay = (n: number) => Math.round(n * 100) / 100;

function club(faults: Faults = {}) {
  const c = {
    on: false,
    events: false,
    max: 0,
    limit: 0,
    bank: 500,
    result: 0,
    wallets: { 'u-a': 5, 'u-b': 5, 'u-c': 5 } as Record<string, number>,
    games: {} as Record<string, Event>,
    out: [] as { horse: string; game: string }[],
    were: [] as string[],
    closed: [] as string[],
  };
  let looks = 0;
  const unstarted = (id: string) => c.games[id].status === 'REGISTERING';
  const home = (horse: string, back: number) => {
    c.out = c.out.filter((row) => row.horse !== horse);
    c.bank = pay(c.bank + back);
    c.result = pay(c.result + back - 1);
  };
  /** The engine looks: one Horse where a person waits, and a full game starts. */
  const floor = () => {
    looks += 1;
    for (const [id, game] of Object.entries(c.games)) {
      if (!unstarted(id)) continue;
      if (game.inside.length === 3 && !faults.neverStarts) game.status = 'RUNNING';
      if (!c.on || !c.events || faults.nobodyComes || !game.inside.length) continue;
      if (c.out.length >= c.max || game.inside.length >= 3 || looks % 2) continue;
      const horse = `u-h${c.were.length + 1}`;
      c.were.push(horse);
      c.out.push({ horse, game: id });
      game.inside.push(horse);
      c.bank = pay(c.bank - 1);
    }
  };
  const state = () => ({
    success: true,
    ...(faults.notInstalled ? {} : { events_available: !faults.notOffered }),
    enabled: c.on,
    events_enabled: c.on && c.events,
    max_chips: c.limit,
    playing: c.out.length,
    chips_out: c.out.length,
    at_risk: c.out.length * (faults.overLimit ? 50 : 1) + (faults.lostBefore ?? 0),
    lost_7_days: faults.lostBefore ?? 0,
    events_waiting: c.out.filter((row) => unstarted(row.game)).length,
    bank: c.bank,
    result: c.result,
  });
  const ok = (body: unknown) => ({ status: 200, body });
  const rpc = vi.fn(async (token: string, fn: string, args: Record<string, unknown>) => {
    if (fn === 'fn_club_horses_state') return ok(state());
    if (fn === 'fn_club_horses_set') {
      c.on = args.p_enabled as boolean;
      if (c.on) {
        c.max = Number(args.p_max_horses);
        c.limit = Number(args.p_max_chips);
      } else if (!faults.staysAfterOff)
        for (const row of c.out.filter((one) => unstarted(one.game))) {
          const game = c.games[row.game];
          game.inside = game.inside.filter((who) => who !== row.horse);
          if (faults.playerLosesPlace) game.inside = [];
          home(row.horse, faults.entryKept ? 0 : 1);
        }
      return ok(state());
    }
    if (fn === 'fn_club_horses_set_events') {
      c.events = args.p_enabled as boolean;
      return ok(state());
    }
    if (fn === 'fn_register_for_tournament_request') {
      if (faults.doorShut) return ok({ ok: false, reason: 'registration_closed' });
      c.games[String(args.p_tournament_id)].inside.push(token);
      c.wallets[token] -= 1;
      return ok({ ok: true });
    }
    if (fn === 'fn_unregister_from_tournament') {
      const game = c.games[String(args.p_tournament_id)];
      if (faults.cannotLeave || !game.inside.includes(token)) return ok({ ok: false });
      game.inside = game.inside.filter((who) => who !== token);
      if (!faults.notRefunded) c.wallets[token] += 1;
      return ok({ ok: true });
    }
    if (fn === 'fn_execute_managed_game_command') return close(String(args.p_game_id));
    throw Error(fn);
  });
  /** As on production: an owner may not close a game somebody is registered for (run 53332217293). */
  const close = (id: string) => {
    if (c.games[id].inside.length) return ok({ ok: false, reason: 'players_registered' });
    c.closed.push(id);
    c.games[id].status = 'CANCELLED';
    return ok({ ok: true });
  };
  const finish = (game: Event) => {
    const horse = game.inside.find((who) => who.startsWith('u-h'))!;
    const winner = faults.horseWins ? horse : 'u-a';
    const prize = faults.prizeLost ? 0 : 2.7;
    game.entrants = game.inside.map((user_id, n) => ({
      user_id,
      position: user_id === winner ? 1 : n + 2,
      prize: user_id === winner ? 2.7 : 0,
    }));
    game.status = 'COMPLETED';
    if (winner !== horse)
      c.wallets[winner] = pay(c.wallets[winner] + prize * (faults.prizeTwice ? 2 : 1));
    home(horse, winner === horse ? prize * (faults.prizeTwice ? 2 : 1) : 0);
  };
  let polls = 0;
  const svc = vi.fn(async (path: string) => {
    const id = /(?:tournament_id|\?id)=eq\.([^&]+)/.exec(path)?.[1] ?? '';
    // A Sit & Go for three has no table until the engine starts it (run 53322280670 asked for one at once).
    if (path.startsWith('tables?'))
      return unstarted(id) || faults.noTable ? [] : [{ id: `t-${id}` }];
    if (path.startsWith('tournament_players?')) {
      if (!path.includes('status=in')) return c.games[id].entrants;
      floor();
      return c.games[id].inside.map((user_id) => ({ user_id }));
    }
    if (path.startsWith('managed_game_contract_versions?')) return [{ version: 1 }];
    if (path.startsWith('tournament_escrow?'))
      return [{ prize_balance: 0, bounty_balance: 0, fee_balance: 0 }];
    if (path.startsWith('tournaments?')) {
      floor();
      const game = c.games[id];
      if (path.includes('ended_at') && game.status === 'RUNNING' && !faults.neverEnds)
        if ((polls += 1) > 2) finish(game);
      return [{ status: game.status, prize_pool: 2.7, total_rake: 0.3, ended_at: 'then' }];
    }
    if (path.includes('not.in.'))
      return c.were.map((user_id) => ({
        user_id,
        chip_balance: 0,
        membership_lifecycle_status: faults.staysMember ? 'active' : 'departed',
      }));
    return [{ chip_balance: c.wallets[/user_id=eq\.([^&]+)/.exec(path)![1]] }];
  });
  const steps: { name: string; ok: boolean; detail?: unknown }[] = [];
  const step = (name: string, good: boolean, detail?: unknown) =>
    void steps.push({ name, ok: good, detail });
  const stop = vi.fn();
  const play = vi.fn((_game: unknown) => ({ check: () => {}, stop, hands: [1] }));
  const created: Record<string, unknown>[] = [];
  const run = () =>
    runHorseEventsCase({
      clubId: 'club',
      players: {
        owner: { token: 'owner', userId: 'u-o' },
        A: { token: 'u-a', userId: 'u-a' },
        B: { token: 'u-b', userId: 'u-b' },
        C: { token: 'u-c', userId: 'u-c' },
      },
      svc,
      rpc,
      engine: vi.fn(),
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
        for (let i = 0; i < 8; i += 1) {
          const value = await read();
          if (value) return value;
        }
        throw Error(`timed out waiting for ${what}`);
      },
      createEvent: async (_name: string, config: Record<string, unknown>) => {
        const id = `e${created.push(config)}`;
        c.games[id] = { status: 'REGISTERING', inside: [], entrants: [] };
        return id;
      },
      closeGame: async (_kind: string, id: string) => close(id),
    });
  return {
    c,
    run,
    steps,
    rpc,
    stop,
    play,
    created,
    failed: () => steps.filter((s) => !s.ok).map((s) => s.name),
  };
}

const PAID = 'Horses in events: it paid the whole prize once, to whoever won';
const OFF =
  'Horses in events: the owner turned them off, it went home with its entry, and its player kept the place';
const RESULT =
  "Horses in events: the owner's result is what the bank gained or lost, and no Horse is still a member";

describe('the live proof of borrowed Horses in a Sit & Go', () => {
  it.each([
    ['a player wins', {}, 499],
    ['the Horse wins', { horseWins: true }, 501.7],
  ])('passes when %s, and leaves nothing on or open', async (_what, faults, bank) => {
    const t = club(faults);
    expect(await t.run()).toBeNull();
    expect(t.failed()).toEqual([]);
    expect(t.steps).toHaveLength(10);
    expect(t.c).toMatchObject({ on: false, events: false, out: [], closed: ['e2'], bank });
    expect(t.c.were).toHaveLength(2);
    expect(t.stop).toHaveBeenCalled();
    expect(t.play).toHaveBeenCalledWith(expect.objectContaining({ tableId: 't-e1' }));
    expect(t.created.map((config) => [config.type, config.maxPlayers, config.minPlayers])).toEqual([
      ['sng', 3, 3],
      ['sng', 3, 3],
    ]);
  });

  it.each<[string, Faults, string]>([
    ['a player cannot register', { doorShut: true }, 'Horses in events'],
    ['the started game never has a table', { noTable: true }, 'Horses in events'],
    ['nobody comes', { nobodyComes: true }, 'Horses in events'],
    ['the full game never starts', { neverStarts: true }, 'Horses in events'],
    ['the game never ends', { neverEnds: true }, 'Horses in events'],
    ['the prize is paid twice', { prizeTwice: true }, PAID],
    ['the prize of a Horse is paid twice', { horseWins: true, prizeTwice: true }, PAID],
    ['the prize of a Horse never reaches the bank', { horseWins: true, prizeLost: true }, PAID],
    ['a Horse stays in the game after off', { staysAfterOff: true }, OFF],
    ['the player loses the place with it', { playerLosesPlace: true }, OFF],
    ['its entry does not come back', { entryKept: true }, OFF],
    [
      'the player is not paid back',
      { notRefunded: true },
      'Horses in events: its player left the game that never filled and was paid back',
    ],
    ['a Horse is still a member', { staysMember: true }, RESULT],
    ['the limit is passed', { overLimit: true }, 'Horses in events: the limit was never passed'],
  ])('fails when %s, and still turns Horses off', async (_what, fault, named) => {
    const t = club(fault);
    await t.run();
    expect(t.failed()).toContain(named);
    expect(t.c).toMatchObject({ on: false, events: false });
    // Nobody can close a game a Horse will not leave; the clean-up tries again and names it.
    const left = Object.values(t.c.games).filter((game) => game.status === 'REGISTERING');
    expect(left.map((game) => game.inside)).toEqual(fault.staysAfterOff ? [['u-h2']] : []);
  });

  it('fails when its player cannot leave, and still turns Horses off', async () => {
    const t = club({ cannotLeave: true });
    await t.run();
    expect(t.failed()).toEqual([
      'Horses in events: its player left the game that never filled and was paid back',
      'Horses in events: the owner closed the empty game',
    ]);
    expect(t.c).toMatchObject({ on: false, events: false });
  });

  it('asks for two entries on top of what the last seven days lost', async () => {
    const t = club({ lostBefore: 41.35 });
    await t.run();
    expect(t.failed()).toEqual([]);
    expect(t.c.limit).toBe(43.35);
  });

  it('is not tried, and says so, before it is installed or offered', async () => {
    for (const [faults, why] of [
      [{ notInstalled: true }, 'not installed yet'],
      [{ notOffered: true }, 'not offered'],
    ] as const) {
      const t = club(faults);
      expect(await t.run()).toContain(why);
      expect(t.steps).toEqual([]);
    }
    expect(horseEventsRefusal({ status: 500, body: null })).toContain('could not be read');
    expect(horseSitAndGo('x').payoutStructure).toEqual([{ place: 1, percentage: 100 }]);
  });
});

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { allHome, ANN, CLUB, club, TABLE, type Club } from '../helpers/clubHorsesDb';

/**
 * AN ENGINE UPDATE UNDER SEATED BORROWED HORSES (owner order, 2027-01-02). The engine that lent a chair is not the one that
 * ends it: an update drains and freezes, the old process stops, and a new one starts knowing only what the database holds.
 * This runs the engine's own leave sweep and its own rebuy, as shipped, over PostgreSQL with production's own bodies. A new
 * engine is the same modules loaded afresh, so nothing the old one remembered is there.
 */
const database = vi.hoisted(() => ({
  current: null as null | { engine: (sql: string) => string },
  /** The next answer is lost on the way back, after the database has committed. */
  loseNextAnswer: false,
  asked: [] as string[],
}));
const quoted = (value: unknown) =>
  value === null || value === undefined ? 'NULL' : `'${String(value).replace(/'/g, "''")}'`;

vi.mock('../../server/src/services/supabase/client.js', () => {
  const ask = (sql: string) => {
    try {
      return { data: JSON.parse(database.current!.engine(sql) || 'null'), error: null };
    } catch (error) {
      const said = String((error as { stderr?: string }).stderr ?? error);
      return {
        data: null,
        error: { message: /ERROR:\s+([^\n]*)/.exec(said)?.[1] ?? said, code: 'P0001' },
      };
    }
  };
  const supabase = {
    rpc: async (name: string, args: Record<string, unknown>) => {
      database.asked.push(name);
      const list = Object.entries(args).map(([key, value]) => `${key} => ${quoted(value)}`);
      const answer = ask(
        `SELECT to_jsonb(x) FROM (SELECT public.${name}(${list.join(', ')}) AS x) y;`
      );
      if (database.loseNextAnswer) {
        database.loseNextAnswer = false;
        return { data: null, error: { message: 'fetch failed', code: '' } };
      }
      return answer;
    },
    from: (table: string) => {
      const where: string[] = [];
      let columns = '*';
      const query = {
        select: (list: string) => ((columns = list), query),
        eq: (column: string, value: unknown) => (where.push(`${column} = ${quoted(value)}`), query),
        is: (column: string) => (where.push(`${column} IS NULL`), query),
        then: (done: (answer: unknown) => unknown) =>
          done(
            ask(
              `SELECT coalesce(jsonb_agg(to_jsonb(r)), '[]') FROM (SELECT ${columns} FROM public.${table} WHERE ${where.join(' AND ')}) r;`
            )
          ),
      };
      return query;
    },
  };
  return { supabase, maintenanceSupabase: supabase };
});
vi.mock('../../server/src/services/errorReporter.js', () => ({ reportError: vi.fn() }));

/** A process that has just started. */
const newEngine = async () => {
  vi.resetModules();
  const seats = await import('../../server/src/services/supabase/seats.js');
  const wallets = await import('../../server/src/services/supabase/wallets.js');
  return {
    handEnds: () => seats.processLeavePending(TABLE, CLUB),
    rebuy: (horse: string, hand: number) => wallets.autoRebuyHorse(TABLE, horse, 200, CLUB, hand),
  };
};
const freeze = (c: Club, on: boolean) => c.engine(`UPDATE public.the_break SET frozen = ${on};`);

beforeEach(() => {
  database.loseNextAnswer = false;
  database.asked = [];
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'log').mockImplementation(() => {});
});

const playing = () => {
  const c = club();
  database.current = c;
  const chips = c.chips();
  c.set(true, 3, 2000);
  c.sit(ANN, 1);
  c.arrive();
  c.arrive();
  const horses = c.seated();
  expect(horses).toHaveLength(2);
  return { c, chips, horses };
};

describe('an engine update under borrowed Horses', () => {
  it('a visit goes on: same chairs, same loans, nobody lent twice, and it ends through the new engine', async () => {
    const { c, chips, horses } = playing();
    await newEngine();
    c.wins(horses[0], ANN, 30); // the last hand of the old engine, committed
    freeze(c, true);
    expect(c.arrive()).toMatchObject({ seated: [], held: true });
    const before = c.state();
    freeze(c, false);
    const next = await newEngine();
    expect(await next.handEnds()).toEqual([]); // nobody asked to leave
    expect(c.seated()).toEqual(horses);
    expect(c.state()).toEqual(before);
    expect(c.state()).toMatchObject({ playing: 2, chips_out: 400, result: 30 });
    c.set(false);
    expect(await next.handEnds()).toHaveLength(2);
    expect(c.state()).toMatchObject({ playing: 0, result: 30, bank: 10030 });
    allHome(c, chips);
  });

  it('turned off, and the engine stopped before it could finish: the new one brings them home', async () => {
    const { c, chips } = playing();
    await newEngine();
    c.set(false);
    expect(c.leaving()).toBe(2);
    freeze(c, true);
    const next = await newEngine();
    expect(await next.handEnds()).toEqual([]); // on the break nothing moves
    expect(c.state()).toMatchObject({ playing: 2, chips_out: 400 });
    freeze(c, false);
    expect(await next.handEnds()).toHaveLength(2);
    allHome(c, chips);
  });

  it('turned off while no engine was running at all: the request waits in the database', async () => {
    const { c, chips } = playing();
    freeze(c, true);
    c.set(false); // the owner does not know there is an update
    expect(c.state()).toMatchObject({ enabled: false });
    freeze(c, false);
    c.arrive(); // the new engine's floor asks the chairs the break did not let it mark
    expect(c.leaving()).toBe(2);
    expect(await (await newEngine()).handEnds()).toHaveLength(2);
    allHome(c, chips);
  });

  it('the cash-out committed and its answer was lost with the old engine: it is not paid twice', async () => {
    const { c, chips, horses } = playing();
    const old = await newEngine();
    c.engine(
      `SELECT public.fn_request_seat_departure(user_id, table_id, seat_number, occupancy_id, 'voluntary') FROM public.table_seats WHERE user_id = '${horses[0]}' AND left_at IS NULL;`
    );
    database.loseNextAnswer = true;
    await old.handEnds();
    expect(c.seated()).toEqual([horses[1]]);
    expect(c.state()).toMatchObject({ playing: 1, chips_out: 200, bank: 9800 });
    expect(await (await newEngine()).handEnds()).toEqual([]);
    expect(c.state()).toMatchObject({ playing: 1, bank: 9800 });
    c.set(false);
    await (await newEngine()).handEnds();
    allHome(c, chips);
  });

  it('a rebuy the old engine sent is not paid again when the new one asks for the same bust', async () => {
    const { c, chips, horses } = playing();
    const old = await newEngine();
    c.wins(ANN, horses[0], 200);
    database.loseNextAnswer = true; // paid, and the old engine never heard
    expect(await old.rebuy(horses[0], 77)).toEqual({ status: 'funded', stack: 200 });
    expect(await (await newEngine()).rebuy(horses[0], 77)).toEqual({
      status: 'funded',
      stack: 200,
    });
    expect(database.asked.filter((name) => name === 'fn_horse_fund_from_treasury')).toHaveLength(3);
    expect(c.state()).toMatchObject({ chips_out: 600, bank: 9400, result: -200 });
    c.set(false);
    await (await newEngine()).handEnds();
    allHome(c, chips);
  });

  it('a broke Horse its owner will not pay again is declined, which is what makes the engine stand it up', async () => {
    const { c, chips, horses } = playing();
    c.set(true, 3, 450);
    c.wins(ANN, horses[0], 200);
    const engine = await newEngine();
    expect(await engine.rebuy(horses[0], 78)).toEqual({ status: 'declined' });
    c.leave(horses[0]);
    expect(c.state()).toMatchObject({ playing: 1, chips_out: 200, result: -200, bank: 9600 });
    c.set(false);
    await engine.handEnds();
    allHome(c, chips);
  });
});

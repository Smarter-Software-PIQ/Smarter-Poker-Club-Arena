/**
 * MONEY HAS ITS OWN WAY IN (2026-12-26, moneyLane.ts).
 *
 * A hand save or a purchase that names its receipt goes over the engine's own
 * warm connections; the gateway is the second way in. Neither the answer nor
 * the number of charges may depend on the way taken.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  MONEY_LANE_OPERATIONS,
  askTheMoneyLane,
  gatewayStatusOf,
  registerMoneyLane,
  type MoneyLaneAnswer,
} from './moneyLane.js';
import { HAND_SAVE_DOORS, KEYED_WRITE_DOORS } from './lateReplyAskAgain.js';
import {
  F06_LANE_POOL_MAX,
  LIGHTNING_LANE_POOL_MAX,
  MONEY_LANE_POOL_MAX,
  MONEY_LANE_SQL,
  createF06LaneSession,
  createMoneyLaneSession,
  type LightningLaneClient,
  type LightningLanePool,
} from '../lightningLaneSession.js';

const url = (fn: string) => `https://example.supabase.co/rest/v1/rpc/${fn}`;
const BUYIN = JSON.stringify({ p_user_id: 'u', p_idempotency_key: 'k' });

afterEach(() => {
  registerMoneyLane(null);
  vi.unstubAllGlobals();
});

const migration = () => {
  const dir = '../supabase/migrations';
  const name = readdirSync(dir)
    .filter((f) => f.includes('own_database_lane'))
    .sort()
    .at(-1)!;
  return readFileSync(`${dir}/${name}`, 'utf8');
};

/** A pool whose wrapper answers as told. */
function fakePool(answer: (values: unknown[]) => unknown) {
  const sent: string[] = [];
  let released: Array<boolean | undefined> = [];
  const pool: LightningLanePool = {
    on: () => pool,
    end: async () => undefined,
    connect: async (): Promise<LightningLaneClient> => {
      let aborted = false;
      return {
        release: (destroy) => void released.push(destroy),
        query: async (text, values) => {
          sent.push(text);
          if (text.includes('to_regprocedure')) return { rows: [{ ok: true }] };
          if (text === MONEY_LANE_SQL || text.includes('fn_engine_f06_lane')) {
            try {
              return { rows: [{ result: answer(values ?? []) }] };
            } catch (error) {
              aborted = true;
              throw error;
            }
          }
          return { rows: [], command: aborted ? 'ROLLBACK' : 'COMMIT' };
        },
      };
    },
  };
  return { pool, sent, released: () => released, forget: () => (released = []) };
}
const refusal = (code: string, message: string, more: Record<string, string> = {}) =>
  Object.assign(new Error(message), { code, ...more });
const deps = (pool: LightningLanePool) => ({
  readUrl: async () => 'postgresql://engine_lightning_lane:x@db.example.internal:5432/postgres',
  openPool: () => pool,
  actorHeaders: () => ({ 'x-smarter-data-actor': 'service', 'x-smarter-data-protocol': '1' }),
  probeRetryMs: 0,
  log: () => undefined,
});

describe('which requests take the lane', () => {
  it('exactly the ones a copy of which is answered from a receipt', () => {
    expect(Object.keys(MONEY_LANE_OPERATIONS).sort()).toEqual(
      [...HAND_SAVE_DOORS.keys(), ...KEYED_WRITE_DOORS.keys()].sort()
    );
  });

  it('the database knows each by the name the engine sends', () => {
    const sql = migration();
    for (const [fn, operation] of Object.entries(MONEY_LANE_OPERATIONS)) {
      expect(sql).toMatch(new RegExp(`WHEN '${operation}' THEN\\s+v_fn := '${fn}'`));
      expect(sql).toMatch(
        new RegExp(`WHEN '${operation}' THEN\\s+(RETURN|PERFORM) public\\.${fn}\\(`)
      );
    }
    expect(sql).toContain('smarter_private.fn_smarter_data_api_pre_request()');
  });

  it('three lanes fit the connections the login may open', () => {
    expect(LIGHTNING_LANE_POOL_MAX + F06_LANE_POOL_MAX + MONEY_LANE_POOL_MAX).toBeLessThanOrEqual(
      24
    );
  });
});

describe('the answer does not say which way it came', () => {
  const via = async (answer: MoneyLaneAnswer, fn = 'process_tournament_rebuy') => {
    registerMoneyLane(async () => answer);
    return askTheMoneyLane(url(fn), BUYIN);
  };

  it('data is a 200 with the same body; a function that returns nothing is a 204', async () => {
    const answer = await via({ sent: true, known: true, data: { success: true }, refusal: null });
    expect(answer!.status).toBe(200);
    expect(await answer!.json()).toEqual({ success: true });
    const empty = await via(
      { sent: true, known: true, data: null, refusal: null },
      'atomic_table_buyin'
    );
    expect(empty!.status).toBe(204);
    expect(await empty!.text()).toBe('');
  });

  it('a refusal keeps its code, words, detail and hint, and the gateway status', async () => {
    const said = { code: 'P0001', message: 'NIT_GAME: no', details: 'd', hint: 'h' };
    const answer = await via({ sent: true, known: true, data: null, refusal: said });
    expect(answer!.status).toBe(400);
    expect(await answer!.json()).toEqual(said);
    expect(
      [
        '42501',
        '23505',
        '55P03',
        '55000',
        '57014',
        '40P01',
        '53300',
        '22023',
        'P0404',
        'PT401',
      ].map(gatewayStatusOf)
    ).toEqual([403, 409, 500, 500, 500, 500, 503, 400, 500, 401]);
  });

  it('the gateway is asked when nothing was sent or nobody knows', async () => {
    expect(await via({ sent: false })).toBeNull();
    expect(await via({ sent: true, known: false })).toBeNull();
    registerMoneyLane(null);
    expect(await askTheMoneyLane(url('atomic_table_buyin'), BUYIN)).toBeNull();
    expect(await askTheMoneyLane(url('fn_nit_status'), '{}')).toBeNull();
  });
});

describe('the session', () => {
  it('sends a durable transaction with the gateway lock wait and hands back the data', async () => {
    const f = fakePool(() => ({ success: true }));
    const session = createMoneyLaneSession(deps(f.pool));
    expect(await session.start()).toBe(true);
    f.sent.length = 0;
    expect(await session.ask('process_tournament_rebuy', { p_client_token: 'k' })).toEqual({
      sent: true,
      known: true,
      data: { success: true },
      refusal: null,
    });
    expect(f.sent[0]).toMatch(
      /^BEGIN; SET LOCAL synchronous_commit = on;.*lock_timeout = '8000ms'$/
    );
    expect(f.sent.at(-1)).toBe('COMMIT');
    await session.stop();
  });

  it("the game's own refusals are answers and never close the lane", async () => {
    let next: Error = refusal(
      '42501',
      'TOURNAMENT_MANAGER_FENCED: lease generation is no longer current'
    );
    const f = fakePool(() => {
      throw next;
    });
    const session = createMoneyLaneSession(deps(f.pool));
    await session.start();
    for (const error of [
      next,
      refusal('42501', 'Cannot buy in for another user'),
      refusal('42883', 'function public.fn_gone() does not exist'),
      refusal('P0001', 'Player already seated at this table', { hint: 'h', detail: 'd' }),
    ]) {
      next = error;
      expect(await session.ask('atomic_table_buyin', {})).toMatchObject({
        sent: true,
        known: true,
        refusal: { code: (error as { code?: string }).code, message: error.message },
      });
    }
    expect(session.snapshot()).toMatchObject({ ready: true, disabled: false, rolledBack: 4 });
    await session.stop();
  });

  it("the wrapper's own refusal closes the lane and the gateway is asked", async () => {
    const f = fakePool(() => {
      throw refusal('22023', 'MONEY_LANE_ARGS_INVALID');
    });
    const session = createMoneyLaneSession(deps(f.pool));
    await session.start();
    expect(await session.ask('atomic_table_buyin', {})).toEqual({ sent: false });
    expect(session.snapshot().disabled).toBe(true);
    await session.stop();
  });

  it('a lost connection is "nobody knows", and that connection is thrown away', async () => {
    const f = fakePool(() => {
      throw new Error('Connection terminated unexpectedly');
    });
    const session = createMoneyLaneSession(deps(f.pool));
    await session.start();
    f.forget();
    expect(await session.ask('atomic_table_buyin', {})).toEqual({ sent: true, known: false });
    expect(f.released()).toEqual([true]);
    expect(session.snapshot().disabled).toBe(false);
    await session.stop();
  });

  it('a replaced manager no longer closes the F06 lane either', async () => {
    const f = fakePool(() => {
      throw refusal('42501', 'TOURNAMENT_MANAGER_FENCED: lease generation is no longer current');
    });
    const session = createF06LaneSession(deps(f.pool));
    expect(await session.start()).toBe(true);
    expect((await session.call('fn_f06_begin_hand', {}))?.error?.code).toBe('F06_LANE_ROLLED_BACK');
    expect(session.snapshot()).toMatchObject({ ready: true, disabled: false });
    await session.stop();
  });
});

describe('inside the one database client', () => {
  const rpc = async (
    lane: MoneyLaneAnswer | Promise<MoneyLaneAnswer>,
    args: Record<string, unknown> = { p_idempotency_key: 'k' }
  ) => {
    vi.resetModules();
    const { supabase } = await import('./client.js');
    const { registerMoneyLane: register } = await import('./moneyLane.js');
    const ask = vi.fn(async () => lane);
    register(ask);
    const gateway = vi.fn(async (..._: unknown[]) => new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', gateway);
    const result = await supabase.rpc('atomic_table_buyin', args);
    register(null);
    return { result, ask, gateway };
  };

  it('an answer from the lane never touches the gateway', async () => {
    const ok = await rpc({ sent: true, known: true, data: null, refusal: null });
    expect(ok.result.error).toBeNull();
    expect(ok.gateway).not.toHaveBeenCalled();
    const said = { code: 'P0001', message: 'TABLE_CAP_REACHED', details: null, hint: 'h' };
    const no = await rpc({ sent: true, known: true, data: null, refusal: said });
    expect(no.result.error).toMatchObject(said);
    expect(no.gateway).not.toHaveBeenCalled();
  });

  it('an unknown outcome is asked of the gateway once, with the same receipt', async () => {
    const { result, ask, gateway } = await rpc({ sent: true, known: false });
    expect(result.error).toBeNull();
    expect(ask).toHaveBeenCalledTimes(1);
    expect(gateway).toHaveBeenCalledTimes(1);
    expect(String((gateway.mock.calls[0]![1] as { body?: string }).body)).toContain('"k"');
  });

  it('a purchase without its receipt never takes the lane', async () => {
    const { ask, gateway } = await rpc({ sent: false }, { p_user_id: 'u' });
    expect(ask).not.toHaveBeenCalled();
    expect(gateway).toHaveBeenCalledTimes(1);
  });

  it('while the lane is silent the late copy goes through the gateway', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance', 'Date'] });
    vi.setSystemTime(new Date('2026-12-26T18:00:00Z'));
    try {
      const pending = rpc(new Promise<MoneyLaneAnswer>(() => undefined));
      await vi.waitFor(async () => {
        await vi.advanceTimersByTimeAsync(1_000);
        expect(vi.mocked(fetch)).toHaveBeenCalledTimes(1);
      });
      const { result, ask } = await pending;
      expect(result.error).toBeNull();
      expect(ask).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

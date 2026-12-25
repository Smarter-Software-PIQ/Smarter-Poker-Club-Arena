// LAW: the engine asks the F06 lane only for operations its database wrapper serves, by the wrapper's own names.
// Registry: docs/laws.d/server-src-services-theF06LaneSpeaksTheWrappersNames.md
//
// 2026-12-25 01:10:36Z. The first four tournament hands after a break called the lane together with full function names
// ('fn_f06_begin_hand'); the wrapper knows 'begin_hand'. All four were refused with F06_LANE_OPERATION_INVALID. The
// engine learned the short name from the first refusal and treated the second as a broken wrapper: it closed the lane, so
// every tournament hand went back to the shared pool until the next restart. The engine's test and the migration's test
// each held a list of names, and nothing compared them.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  createF06LaneSession,
  F06_LANE_OPERATIONS,
  isF06LaneFunction,
  type F06LanePool,
} from './lightningLaneSession.js';

const MIGRATIONS = join(__dirname, '../../../supabase/migrations');
const DEFINES = 'CREATE OR REPLACE FUNCTION smarter_private.fn_engine_f06_lane(';

/** operation -> function, as the newest migration that defines the wrapper maps them. */
function wrapperOperations(): Map<string, string> {
  const newest = readdirSync(MIGRATIONS)
    .filter((name) => name.endsWith('.sql'))
    .sort()
    .reverse()
    .find((name) => readFileSync(join(MIGRATIONS, name), 'utf8').includes(DEFINES));
  const sql = readFileSync(join(MIGRATIONS, newest!), 'utf8');
  const body = sql.slice(sql.indexOf(DEFINES));
  const names = body.slice(body.indexOf('CASE p_operation'), body.indexOf('allowed :='));
  return new Map([...names.matchAll(/WHEN '(\w+)'\s+THEN '(\w+)'/g)].map((m) => [m[1], m[2]]));
}

describe('the F06 lane speaks the names of its database wrapper', () => {
  it('every operation the engine sends is served by the wrapper, as the same function', () => {
    const served = wrapperOperations();
    expect(served.size).toBeGreaterThanOrEqual(9);
    for (const [fn, operation] of Object.entries(F06_LANE_OPERATIONS)) {
      expect(served.get(operation), `${fn} is sent as ${operation}`).toBe(fn);
    }
  });

  it('a function the wrapper does not serve never reaches the lane', () => {
    expect(isF06LaneFunction('fn_f06_claim_hand_continuation')).toBe(false);
  });

  it('eight first calls at one release all succeed and the lane stays open', async () => {
    const served = wrapperOperations();
    const pool: F06LanePool = {
      on: () => pool,
      end: async () => undefined,
      connect: async () => {
        let aborted = false;
        return {
          on: () => undefined,
          release: () => undefined,
          query: async (sql: string, values?: unknown[]) => {
            if (sql.includes('to_regprocedure')) return { rows: [{ ok: true }] };
            if (sql.includes('fn_engine_f06_lane') && !served.has(String(values?.[0]))) {
              aborted = true;
              throw Object.assign(new Error('F06_LANE_OPERATION_INVALID'), { code: '22023' });
            }
            return { rows: [{ result: { ok: true } }], command: aborted ? 'ROLLBACK' : 'COMMIT' };
          },
        } as never;
      },
    };
    const session = createF06LaneSession({
      readUrl: async () => 'postgresql://engine_lightning_lane:x@db.example.internal:5432/postgres',
      openPool: () => pool,
      actorHeaders: () => ({}),
      probeRetryMs: 0,
      log: () => undefined,
    });
    expect(await session.start()).toBe(true);
    const answers = await Promise.all(
      Array.from({ length: 8 }, () => session.call('fn_f06_begin_hand', {}))
    );
    expect(answers).toEqual(Array(8).fill({ data: { ok: true }, error: null }));
    expect(session.snapshot()).toMatchObject({ ready: true, disabled: false });
    await session.stop();
  });
});

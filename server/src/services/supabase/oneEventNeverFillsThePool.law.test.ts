/**
 * ONE EVENT NEVER FILLS THE POOL (incident "Unintended Delay Between Hands", 2026-12-13).
 *
 * 20:44-20:55 Chicago, Prime Time Free Buy (43 tables, horses rebuying at 90%): tournament fold hands
 * waited p95 +1,369 ms over the 250 ms budget on every tournament at once. Read from the database and
 * edge logs, not guessed: every engine call slowed by the same ~150 ms (edge p50 110 -> 260 ms, even a
 * one-row read of `tables`), PostgREST in flight rose 14 -> 36 against a pool of 40, and the waits
 * logged were rebuys queued 6-15 s on the event's exclusive rebuy lane and on its tournament row.
 *
 * The line that let one event's queue become every event's wait: the event bulkhead was sized in
 * absolute numbers against db_pool = 100 (24 per event, 60 for all events). The 2XL cutover of
 * 2026-12-13 put db_pool back to 40 and nothing moved with it, so one event could hold the whole pool.
 * The same events on the five days before ran about 300 over-budget tournament hands a day; that
 * evening 676. This law keeps the limits tied to the pool that is actually live.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import {
  ALL_EVENTS_DB_MAX_IN_FLIGHT,
  DB_POOL_SIZE,
  EVENT_DB_MAX_IN_FLIGHT,
  EVENT_DB_MIN_IN_FLIGHT,
} from './eventDatabaseBulkhead.js';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
const read = (path: string) => readFileSync(join(REPO, path), 'utf8');

describe('the bulkhead is sized to the pool production actually runs', () => {
  it('DB_POOL_SIZE is the db_pool the compute runbook says is live', () => {
    const runbook = read('docs/ops/2XL-AND-CCX33-CUTOVER-RUNBOOK.md');
    const stated = [...runbook.matchAll(/db_pool\s*=\s*(\d+)/g)].map((m) => Number(m[1]));
    expect(
      stated.length,
      'the runbook no longer names db_pool; name it, and size the bulkhead to it'
    ).toBeGreaterThan(0);
    // A pool change must move this file in the same commit, or one event can take the whole pool again.
    for (const pool of stated) expect(DB_POOL_SIZE).toBe(pool);
  });

  it("every limit is a fraction of the pool, with 40% of it out of every tournament's reach", () => {
    const src = read('server/src/services/supabase/eventDatabaseBulkhead.ts');
    expect(src).toMatch(/EVENT_DB_MAX_IN_FLIGHT = Math\.floor\(DB_POOL_SIZE \* 0\.\d+\)/);
    expect(src).toMatch(/ALL_EVENTS_DB_MAX_IN_FLIGHT = Math\.floor\(DB_POOL_SIZE \* 0\.\d+\)/);
    expect(DB_POOL_SIZE - ALL_EVENTS_DB_MAX_IN_FLIGHT).toBeGreaterThanOrEqual(
      Math.ceil(DB_POOL_SIZE * 0.4)
    );
    expect(EVENT_DB_MAX_IN_FLIGHT).toBeLessThanOrEqual(Math.floor(DB_POOL_SIZE * 0.4));
    expect(EVENT_DB_MIN_IN_FLIGHT).toBeLessThanOrEqual(EVENT_DB_MAX_IN_FLIGHT);
  });

  it('between-hands settlement barrier steps and prepared gap-balance board reads run under high bulkhead priority (2026-12-14)', () => {
    const manager = read('server/src/tournament/TournamentManager.ts');
    const prepIdx = manager.indexOf('private prepareBoundaryBalancePlan(): void');
    expect(prepIdx).toBeGreaterThan(-1);
    const prepBody = manager.slice(prepIdx, prepIdx + 1200);
    expect(prepBody).toContain("runWithEventDbPriority('high'");

    const settlement = read('server/src/engine/ServerTableEngineSettlement.ts');
    expect(settlement).toContain('STEP_BULKHEAD_NORMAL');
    expect(settlement).toContain("runWithEventDbPriority('high', () => fn(attempt))");
  });
});

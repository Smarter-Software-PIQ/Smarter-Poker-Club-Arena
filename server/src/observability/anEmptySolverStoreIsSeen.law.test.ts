/**
 * LAW: A HORSE WORKER THAT DECIDES WITHOUT ITS PUSH/FOLD CHARTS IS SEEN (huopen3 for lead-28, 2026-12-28).
 * The boot load that fails four times resolves without throwing, the worker says READY with 0 charts, and workers that all
 * failed do not differ from each other, so the pool boots. Nothing scraped that. This holds the number that says so: the
 * fewest rows of any READY worker, published on every metrics pass, and the alert that reads it.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createAdaptiveRefreshLoop } from '../services/AdaptiveRefreshLoop.js';
import { SOLVER_ROWS_UNKNOWN, fewestSolverStoreRows } from './horseSolverStoreRows.js';

const w = (phase: string, charts?: number, postflop = 7747) => ({
  phase,
  solverStores: charts === undefined ? null : { charts, postflop },
});
const src = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8');

describe('LAW: an empty solver store is seen', () => {
  it('why it can happen: a boot load that fails every attempt resolves, it does not throw', async () => {
    let attempts = 0;
    const loop = createAdaptiveRefreshLoop({
      load: async () => {
        attempts++;
        return { ok: false, count: 0 };
      },
      refreshMs: 3_600_000,
      retryMs: 30_000,
      maxRetryMs: 300_000,
    });
    await expect(loop.runBoot({ sleep: async () => {} })).resolves.toEqual({ ok: false, count: 0 });
    expect(attempts).toBe(4);
  });

  it('the fewest rows of any READY worker; a worker that is not ready is not read as empty', () => {
    const pool = (...workers: ReturnType<typeof w>[]) =>
      fewestSolverStoreRows({ ...workers[0], phase: 'ready', workers });
    expect(pool(w('ready', 240), w('ready', 240))).toEqual({ charts: 240, postflop: 7747 });
    expect(pool(w('ready', 0), w('ready', 0)).charts).toBe(0);
    expect(pool(w('ready', 240), w('ready', 0)).charts).toBe(0);
    expect(pool(w('ready', 240, 0)).postflop).toBe(0);
    expect(pool(w('ready', 240), w('starting', 0)).charts).toBe(240);
    expect(pool(w('starting'), w('starting')).charts).toBe(SOLVER_ROWS_UNKNOWN);
    // a single worker without a pool list
    expect(fewestSolverStoreRows(w('ready', 0)).charts).toBe(0);
    expect(fewestSolverStoreRows(w('failed', 0)).charts).toBe(SOLVER_ROWS_UNKNOWN);
  });

  it('the engine publishes it for both stores and the alert reads it', () => {
    const server = src('../GameServer.ts');
    expect(server).toContain('const solverRows = fewestSolverStoreRows(worker);');
    for (const store of ['charts', 'postflop'])
      expect(server).toContain(
        `horseSolverStoreRows.set(solverRows.${store}, { store: '${store}' });`
      );
    const rules = src('../../../infra/monitoring/alert-rules.yml');
    expect(rules).toContain('expr: min by (store) (poker_horse_solver_store_rows) == 0');
  });
});

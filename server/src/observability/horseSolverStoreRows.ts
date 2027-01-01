/**
 * THE FEWEST SOLVER ROWS ANY READY HORSE WORKER DECIDES WITH (2026-12-28, huopen3).
 *
 * A decision worker loads the push/fold charts and the open-node store before it says READY, with four attempts. When
 * every attempt fails it still says READY, with 0 rows: the pool refuses workers that differ from each other, and workers
 * that all failed do not differ. The Horses then answer first in at 15 big blinds or less, and in the big blind facing a
 * small-blind all-in, by the older rules instead of the chart. The loader retries, reports an error and prints a line;
 * /health shows the count; nothing scraped it. This is the number the alert HorseBrainSolverStoreEmpty reads.
 */
interface Stores {
  charts: number;
  postflop: number;
}
export interface SolverStoreWorker {
  phase: string;
  solverStores: Stores | null;
  workers?: ReadonlyArray<{ phase: string; solverStores: Stores | null }>;
}
/** -1: no ready worker has said what it holds (HorseDecisionWorkerDown owns that state). */
export const SOLVER_ROWS_UNKNOWN = -1;

export function fewestSolverStoreRows(worker: SolverStoreWorker): Stores {
  const all = worker.workers && worker.workers.length > 0 ? worker.workers : [worker];
  const held = all.flatMap((w) => (w.phase === 'ready' && w.solverStores ? [w.solverStores] : []));
  const fewest = (key: keyof Stores): number =>
    held.length === 0 ? SOLVER_ROWS_UNKNOWN : Math.min(...held.map((s) => s[key]));
  return { charts: fewest('charts'), postflop: fewest('postflop') };
}

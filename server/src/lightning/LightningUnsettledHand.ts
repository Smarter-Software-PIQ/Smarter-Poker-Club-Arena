/**
 * A FINISHED LIGHTNING HAND THAT COULD NOT SETTLE KEEPS ITS RESULT (2026-12-25, migration 20261225163623).
 *
 * On December 23 and 24 refused settlements voided sixteen finished hands. Every bet went back, and for four of them
 * nothing said who had won: the result existed only in this process. When a settlement is refused or its answer never
 * comes, the same request is handed to `fn_lightning_keep_unsettled_hand`, which stores it privately (the hand row can
 * hold cards; no role reads it back) and pays nobody. The database answers `settled` for a hand that did commit.
 *
 * Never awaited by the hand: it can hold nobody at a table. It runs in the background database lane and is tried for
 * about twenty minutes, because the fault that refused the settlement is often a database this process cannot reach.
 */
import { runInBackgroundDbLane } from '../services/supabase/backgroundDatabaseBulkhead.js';
import { supabase } from '../services/supabase/client.js';
import { learnHandedOffHand } from '../services/supabase/handMemoryDomainReadback.js';
import { reportError } from '../services/errorReporter.js';
import type { LightningSettleArgs } from './LightningHandBackend.js';

/** What `fn_lightning_settle_hand` is asked, without the lease: the part that says how the hand ended. */
export function lightningSettleRequest(
  a: Omit<LightningSettleArgs, 'leaseInstance' | 'leaseGeneration'>
) {
  return {
    p_results: a.results.map((r) => ({
      player_id: r.playerId,
      stack_after: r.stackAfter,
      contributed: r.contributed,
      won: r.won,
      fold_type: r.foldType,
      showed: r.showed,
    })),
    p_rake: a.rake,
    p_bbj: a.bbj,
    p_hand_row: a.handRow,
  };
}

/** Waits before each attempt. */
export const KEEP_UNSETTLED_WAITS_MS = [0, 2_000, 10_000, 30_000, 120_000, 300_000, 600_000];

export interface KeepUnsettledDeps {
  rpc: (
    fn: string,
    args: Record<string, unknown>
  ) => PromiseLike<{ data: unknown; error: unknown }>;
  sleep: (ms: number) => Promise<void>;
  report: (error: Error, context: string) => void;
  /** The hand settled and its answer never reached the host, which is where a settled hand is learned. */
  learn: (handId: string) => void;
}

const live: KeepUnsettledDeps = {
  rpc: (fn, args) => supabase.rpc(fn, args),
  sleep: (ms) =>
    new Promise((resolve) => {
      const timer = setTimeout(resolve, ms);
      timer.unref?.();
    }),
  report: (error, context) => reportError(error, context),
  learn: (handId) => learnHandedOffHand(handId, 'lightning'),
};

/** True once the database has the result, or says the hand settled after all. Never throws. */
export async function keepUnsettledLightningHand(
  a: Omit<LightningSettleArgs, 'leaseInstance' | 'leaseGeneration'>,
  outcome: string,
  deps: KeepUnsettledDeps = live
): Promise<boolean> {
  const args = {
    p_hand_id: a.handId,
    p_request_id: a.requestId,
    p_host_table_id: a.hostTableId,
    p_outcome: outcome.slice(0, 300),
    p_request: lightningSettleRequest(a),
  };
  let last = 'unknown';
  for (const wait of KEEP_UNSETTLED_WAITS_MS) {
    if (wait > 0) await deps.sleep(wait);
    try {
      const { data, error } = await runInBackgroundDbLane('lightning_unsettled_hand', async () =>
        deps.rpc('fn_lightning_keep_unsettled_hand', args)
      );
      const row = data as { ok?: unknown; reason?: unknown } | null;
      if (!error && row?.ok === true) {
        if (row.reason === 'settled') deps.learn(a.handId);
        return true;
      }
      last = error
        ? String((error as { code?: unknown }).code ?? 'transport')
        : String(row?.reason ?? 'refused');
      if (!error) break; // a definite refusal answers the same next time
    } catch {
      last = 'threw';
    }
  }
  // Names the hand, never what is in it.
  deps.report(
    new Error(`the result of unsettled Lightning hand ${a.handId} was not kept (${last})`),
    'lightning.unsettledHand'
  );
  return false;
}

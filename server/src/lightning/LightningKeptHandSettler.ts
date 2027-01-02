/**
 * A FINISHED LIGHTNING HAND SETTLES FROM ITS KEPT RESULT (2026-12-28, migration 20261228144703).
 *
 * A hand that ended while the platform was frozen, or as this engine lost its table, keeps its settlement request
 * (LightningUnsettledHand). The cluster pass names the ones still unsettled (`lightning_reaped.kept_due`) and holds back
 * their void; each is settled here, in a transaction of its own, by the door that sends the kept request again under the
 * lease that is live on its host table now. The same hand twice is one settlement: the database answers the receipt.
 *
 * Nothing is scheduled and nothing is retried here: a hand that cannot settle yet is named again by the next pass, and
 * the database ends the wait. Never awaited by the pass, never throws.
 *
 * The host never had an answer for such a hand, so the lifetime profiles and the player HUD are given it here.
 */
import { reportError } from '../services/errorReporter.js';
import { runInBackgroundDbLane } from '../services/supabase/backgroundDatabaseBulkhead.js';
import { learnHandedOffHand } from '../services/supabase/handMemoryDomainReadback.js';

export const settleKeptHandRpcName = 'fn_lightning_settle_kept_hand';

type Rpc = (
  fn: string,
  args: Record<string, unknown>
) => PromiseLike<{ data: unknown; error: unknown }>;

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const settling = new Set<string>();

/** The hand ids a cluster pass asks to have settled. */
export function keptHandsDue(pass: unknown): string[] {
  const due = (pass as { lightning_reaped?: { kept_due?: unknown } } | null)?.lightning_reaped
    ?.kept_due;
  return Array.isArray(due)
    ? due.filter((id): id is string => typeof id === 'string' && UUID.test(id))
    : [];
}

/** Ask once for each hand named, one after another. Returns the hands that settled. */
export async function settleKeptLightningHands(
  pass: unknown,
  rpc: Rpc,
  log: (line: string) => void = (line) => console.warn(line),
  learn: (handId: string) => void = (handId) => learnHandedOffHand(handId, 'lightning')
): Promise<string[]> {
  const settled: string[] = [];
  for (const handId of keptHandsDue(pass)) {
    if (settling.has(handId)) continue;
    settling.add(handId);
    try {
      const { data, error } = await runInBackgroundDbLane('lightning_kept_hand', async () =>
        rpc(settleKeptHandRpcName, { p_hand_id: handId })
      );
      const out = data as {
        ok?: unknown;
        again?: unknown;
        reason?: unknown;
        hand_history_id?: unknown;
      } | null;
      if (error) {
        log(`[LightningKeptHand] ${handId} not answered; the next pass names it again`);
      } else if (out?.ok === true) {
        settled.push(handId);
        // The stored row has the hand's own id only when its stats facts were complete
        // (fn_lightning_settle_hand); the answer names the row either way.
        learn(typeof out.hand_history_id === 'string' ? out.hand_history_id : handId);
        log(`[LightningKeptHand] ${handId} settled from its kept result`);
      } else if (out?.again !== true) {
        reportError(
          new Error(`kept Lightning hand ${handId} cannot settle (${String(out?.reason ?? '?')})`),
          'lightning.keptHand'
        );
      }
    } catch (err) {
      reportError(err, 'lightning.keptHand');
    } finally {
      settling.delete(handId);
    }
  }
  return settled;
}

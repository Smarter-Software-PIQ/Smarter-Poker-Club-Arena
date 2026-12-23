/**
 * WHO HAS THE VIP TABLE FEATURES, AS THE DATABASE ANSWERS IT (2026-12-23).
 *
 * public.fn_vip_entitlement(player) says lifetime, vip, trial, pass or none, when it ends and what it includes
 * (migration 20261223065216). The charges are decided from it, so the engine asks the same function in place of its
 * own test of profiles.is_vip, which knew nothing of the free first week or of a pass.
 *
 * NEVER IN THE WAY OF A HAND.
 *   - `readVipEntitlement` is a bounded read for a route a player asked for (a previous-hand rabbit hunt, the HUD).
 *     Its caller falls back to the profile row when it fails, which is what decided before.
 *   - Reconnect protection needs an answer in the middle of a hand, so it never reads. `heldReconnectUntil` is a map
 *     lookup. `warmReconnectEntitlement` fills the map behind the roster read: it returns at once, starts at most
 *     WARM_IN_FLIGHT_MAX reads outside the table's own database lane, and swallows every failure. Until an answer is
 *     held the player has what the profile row gives, exactly as before.
 */
import { supabase } from './supabase/client.js';
import { bindToProcessRoot } from './supabase/dataActorContext.js';
import { reportError } from './errorReporter.js';

export const VIP_ENTITLEMENT_TIMEOUT_MS = 1_000;
/** a held answer is asked again after this long */
export const WARM_REFRESH_MS = 2 * 60_000;
/** after a failed read, how long before the same player is asked for again */
export const WARM_RETRY_MS = 30_000;
export const WARM_IN_FLIGHT_MAX = 4;
export const WARM_PLAYERS_MAX = 5_000;
const REPORT_EVERY_MS = 10 * 60_000;

export type VipEngineFeature = 'rabbit_hunt' | 'player_hud' | 'offline_protection';

export interface VipEntitlementAnswer {
  /** epoch ms; null when it does not end */
  endsAtMs: number | null;
  features: Readonly<Record<string, unknown>>;
}

/** The answer for one player, or null for a player the database does not know. Rejects when it cannot be read. */
export async function readVipEntitlement(
  userId: string,
  signal?: AbortSignal,
  timeoutMs = VIP_ENTITLEMENT_TIMEOUT_MS
): Promise<VipEntitlementAnswer | null> {
  const timeout = AbortSignal.timeout(timeoutMs);
  const { data, error } = await supabase
    .rpc('fn_vip_entitlement', { p_user_id: userId })
    .abortSignal(signal ? AbortSignal.any([signal, timeout]) : timeout);
  if (error) throw new Error(`fn_vip_entitlement failed: ${error.message}`);
  if (!Array.isArray(data)) throw new Error('fn_vip_entitlement answered without rows');
  const row = data[0] as { ends_at?: string | null; features?: unknown } | undefined;
  if (!row) return null;
  const endsAtMs = row.ends_at == null ? null : Date.parse(row.ends_at);
  if (!row.features || typeof row.features !== 'object' || Number.isNaN(endsAtMs))
    throw new Error('fn_vip_entitlement answered in an unknown shape');
  return { endsAtMs, features: row.features as Record<string, unknown> };
}

/** Pure: is this feature included at `now`. An answer past its own end includes nothing. */
export function vipEntitlementIncludes(
  answer: VipEntitlementAnswer | null,
  feature: VipEngineFeature,
  now = Date.now()
): boolean {
  if (!answer || (answer.endsAtMs !== null && answer.endsAtMs <= now)) return false;
  return answer.features[feature] === true;
}

interface HeldReconnect {
  /** protected until this moment (epoch ms; Infinity: no end); 0: not included, or never read */
  until: number;
  /** when to ask again */
  askAt: number;
}

const held = new Map<string, HeldReconnect>();
const asking = new Set<string>();
let reportedAt = Number.NEGATIVE_INFINITY;

/** Until when the last held answer gives this player VIP reconnect protection; 0 when it does not. Never reads. */
export function heldReconnectUntil(userId: string): number {
  return held.get(userId)?.until ?? 0;
}

const askInBackground = bindToProcessRoot((userId: string): void => {
  void readVipEntitlement(userId)
    .then((answer) => {
      const until = vipEntitlementIncludes(answer, 'offline_protection')
        ? (answer!.endsAtMs ?? Number.POSITIVE_INFINITY)
        : 0;
      held.delete(userId);
      held.set(userId, { until, askAt: Date.now() + WARM_REFRESH_MS });
      while (held.size > WARM_PLAYERS_MAX) held.delete(held.keys().next().value as string);
    })
    .catch((err: unknown) => {
      // The last good answer stands until its own end; only the next ask moves.
      held.set(userId, {
        until: held.get(userId)?.until ?? 0,
        askAt: Date.now() + WARM_RETRY_MS,
      });
      if (Date.now() - reportedAt < REPORT_EVERY_MS) return;
      reportedAt = Date.now();
      reportError(err, 'VipEntitlement.reconnect_warm_failed');
    })
    .finally(() => asking.delete(userId));
});

/**
 * Ask, in the background, for each of these players whose answer is missing or old. Returns immediately and never
 * throws. Anyone past WARM_IN_FLIGHT_MAX is asked for by a later roster read.
 */
export function warmReconnectEntitlement(userIds: readonly string[]): void {
  const now = Date.now();
  for (const userId of userIds) {
    if (asking.size >= WARM_IN_FLIGHT_MAX) return;
    if (asking.has(userId) || (held.get(userId)?.askAt ?? 0) > now) continue;
    asking.add(userId);
    try {
      askInBackground(userId);
    } catch {
      asking.delete(userId);
    }
  }
}

/** Test seam: forget every held answer. */
export function __resetVipEntitlementForTests(): void {
  held.clear();
  asking.clear();
  reportedAt = Number.NEGATIVE_INFINITY;
}

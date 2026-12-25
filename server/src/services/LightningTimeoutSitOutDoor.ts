/**
 * ═══════════════════════════════════════════════════════════════════════════
 *  LIGHTNING CONSECUTIVE-TIMEOUT AUTO-SIT-OUT DOOR (leader-owned)
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * Anchor-seat sit-out door behind LightningConsecutiveTimeouts. Mirrors
 * LightningPoolVpipDoor.ts so no file under src/lightning/ touches seats or
 * RPCs directly (ALightningHandsCardsAndMoneyStayWithTheirOwners).
 *
 * Routes through the anchor engine's own `sitOut(userId, true)` so:
 *   - `fn_cash_seat_sitout` persists `is_sitting_out = true` durably;
 *   - owed hands and blind-off obligations remain intact;
 *   - the anchor engine's standard sit-out clock handles subsequent removal;
 *   - humans and Horses are treated identically (CLAUDE.md 10.5).
 */
import { isMaintenanceFrozen } from '../maintenance/freezeState.js';
import { reportError } from './errorReporter.js';
import { lightningAnchorSeat, type LightningAnchorSeat } from './supabase/lightningAnchor.js';
import {
  onLightningTimeoutSitOut,
  type LightningTimeoutSitOutOutcome,
  type LightningTimeoutSitOutRequest,
} from '../lightning/LightningConsecutiveTimeouts.js';

export interface LightningTimeoutAnchorEngine {
  sitOutAndWait?(
    userId: string,
    sittingOut: boolean,
    proof?: { completedLightningOccupancyId?: string; requestedByClient?: boolean }
  ): Promise<{ success: boolean; error?: string; code?: string }>;
  sitOut(
    userId: string,
    sittingOut: boolean,
    proof?: { completedLightningOccupancyId?: string; requestedByClient?: boolean }
  ): { success: boolean; error?: string; code?: string };
}

export interface LightningTimeoutSitOutDoorDeps {
  getEngine: (tableId: string) => LightningTimeoutAnchorEngine | null | undefined;
  readAnchorSeat?: (poolSessionId: string, userId: string) => Promise<LightningAnchorSeat | null>;
  emitRoomEvent?: (roomId: string, payload: Record<string, unknown>) => void;
  frozen?: () => boolean;
  now?: () => number;
}

export async function executeLightningTimeoutSitOut(
  req: LightningTimeoutSitOutRequest,
  deps: LightningTimeoutSitOutDoorDeps
): Promise<LightningTimeoutSitOutOutcome> {
  const frozen = deps.frozen ?? isMaintenanceFrozen;
  if (frozen()) return 'deferred';

  const readAnchor =
    deps.readAnchorSeat ??
    ((poolSessionId: string, userId: string) =>
      lightningAnchorSeat(poolSessionId, userId, { requireOpen: true }));

  let anchor: LightningAnchorSeat | null = null;
  try {
    anchor = await readAnchor(req.poolSessionId, req.playerId);
  } catch (err) {
    reportError(err, 'LightningTimeoutSitOutDoor.anchorRead', {
      clusterId: req.clusterId,
      poolSessionId: req.poolSessionId,
      playerId: req.playerId,
    });
    return 'failed';
  }
  if (!anchor || anchor.clusterId !== req.clusterId) return 'not_seated';

  const engine = deps.getEngine(anchor.anchorTableId);
  if (!engine?.sitOut) return 'deferred';

  try {
    // Wave 3 fix: parked Lightning anchor tables never deal physical hands, so
    // direct Lightning entrants are never in engine.dealtInUserIds. Passing the
    // verified anchor occupancy proof satisfies ServerTableEngineSeating's
    // completedLightningHand gate instead of failing with SITOUT_HAND_REQUIRED.
    const proof = anchor.occupancyId
      ? { completedLightningOccupancyId: anchor.occupancyId }
      : undefined;
    const result = engine.sitOutAndWait
      ? await (proof
          ? engine.sitOutAndWait(req.playerId, true, proof)
          : engine.sitOutAndWait(req.playerId, true))
      : proof
        ? engine.sitOut(req.playerId, true, proof)
        : engine.sitOut(req.playerId, true);
    if (!result?.success) return 'failed';
    try {
      deps.emitRoomEvent?.(req.poolSessionId, {
        type: 'auto_sitout',
        table_id: req.poolSessionId,
        seat: anchor.seatNumber,
        user_id: req.playerId,
        reason: 'consecutive_timeouts',
        consecutive_timeouts: req.consecutiveTimeouts,
        timestamp: (deps.now ?? Date.now)(),
      });
    } catch {
      /* room event delivery never reverses an accepted sit-out */
    }
    console.log(
      `[LightningAutoSitOut] sat out ${req.playerId.slice(0, 8)} in cluster ${req.clusterId.slice(0, 8)} ` +
        `(anchor ${anchor.anchorTableId.slice(0, 8)}) after ${req.consecutiveTimeouts} consecutive timeouts`
    );
    return 'sat_out';
  } catch (err) {
    reportError(err, 'LightningTimeoutSitOutDoor.sitOut', {
      clusterId: req.clusterId,
      poolSessionId: req.poolSessionId,
      playerId: req.playerId,
      anchorTableId: anchor.anchorTableId,
    });
    return 'failed';
  }
}

export function startLightningTimeoutSitOutDoor(
  getEngine: (tableId: string) => LightningTimeoutAnchorEngine | null | undefined,
  emitRoomEvent?: (roomId: string, payload: Record<string, unknown>) => void
): void {
  onLightningTimeoutSitOut((req) =>
    executeLightningTimeoutSitOut(req, { getEngine, emitRoomEvent })
  );
}

export function stopLightningTimeoutSitOutDoor(): void {
  onLightningTimeoutSitOut(null);
}

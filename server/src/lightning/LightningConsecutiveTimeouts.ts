/**
 * ═══════════════════════════════════════════════════════════════════════════
 *  LIGHTNING CONNECTED-AFK CONSECUTIVE TIMEOUT AUTO-SIT-OUT (2026-12-21)
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * Root cause: LightningHandHost creates a fresh DisconnectEngine per hand
 * (`lightning:<hand_id>`) and disposes it when the hand ends. Consequently,
 * `DisconnectEngine.recordConnectedTimeout` reset to 1 on every single hand
 * and never reached its consecutive-timeout sit-out threshold across hands.
 * A connected-but-AFK player in a Lightning pool could time out every hand
 * indefinitely (burning turn clocks and stalling tables), while keeping the
 * pool falsely flagged as human-occupied during taper.
 *
 * Fix: track consecutive forced timeouts per `poolSessionId` across hands in a
 * bounded in-memory tracker. Any voluntary action (`player`, `pre_action`, or
 * `horse_policy`) resets the streak to 0. Reaching
 * `LIGHTNING_CONSECUTIVE_TIMEOUTS_SITOUT` (3) invokes the registered anchor
 * sit-out door (`services/LightningTimeoutSitOutDoor.ts`) between hands.
 *
 * HORSES ARE PLAYERS (CLAUDE.md 10.5): applies identically to every player
 * seated in a Lightning pool without reading horse identity.
 * ALightningHandsCardsAndMoneyStayWithTheirOwners: pure tracker; zero DB,
 * zero seat/wallet writes here.
 */

export const LIGHTNING_CONSECUTIVE_TIMEOUTS_SITOUT = 3;
export const LIGHTNING_TIMEOUT_TRACKER_MAX_SESSIONS = 20_000;
export const LIGHTNING_TIMEOUT_SITOUT_STALE_MS = 30_000;
export const LIGHTNING_TIMEOUT_SITOUT_COOLDOWN_MS = 60_000;

export interface LightningTimeoutSitOutRequest {
  clusterId: string;
  poolSessionId: string;
  playerId: string;
  consecutiveTimeouts: number;
}

export type LightningTimeoutSitOutOutcome = 'sat_out' | 'deferred' | 'not_seated' | 'failed';

export type LightningTimeoutSitOutHandler = (
  req: LightningTimeoutSitOutRequest
) => Promise<LightningTimeoutSitOutOutcome> | LightningTimeoutSitOutOutcome;

interface SessionTimeoutState {
  clusterId: string;
  playerId: string;
  consecutiveTimeouts: number;
  askToken: number;
  askedAtMs: number | null;
  cooldownUntilMs: number | null;
  satOut: boolean;
}

let globalHandler: LightningTimeoutSitOutHandler | null = null;

/** Leader-owned registration (server/src/index.ts). */
export function onLightningTimeoutSitOut(fn: LightningTimeoutSitOutHandler | null): void {
  globalHandler = fn;
}

export class LightningConsecutiveTimeouts {
  private readonly sessions = new Map<string, SessionTimeoutState>();
  private nextToken = 0;

  constructor(
    private readonly getHandler: () => LightningTimeoutSitOutHandler | null = () => globalHandler
  ) {}

  /** Record a voluntary action on this pool sitting; resets the timeout streak
   *  and invalidates any in-flight async sit-out ask so a late callback cannot
   *  mark the player satOut after they resumed acting. */
  recordVoluntaryAction(poolSessionId: string | null | undefined): void {
    if (!poolSessionId) return;
    const existing = this.sessions.get(poolSessionId);
    if (!existing) return;
    existing.consecutiveTimeouts = 0;
    existing.satOut = false;
    existing.cooldownUntilMs = null;
    existing.askedAtMs = null;
    existing.askToken = ++this.nextToken;
  }

  /**
   * Record one forced turn timeout on this pool sitting.
   * Returns `{ consecutiveTimeouts, triggered }` where `triggered` is true when
   * this timeout dispatched a sit-out ask through the registered door.
   */
  recordTimeout(input: {
    clusterId: string;
    poolSessionId: string | null | undefined;
    playerId: string;
    nowMs?: number;
  }): { consecutiveTimeouts: number; triggered: boolean } {
    const { clusterId, poolSessionId, playerId } = input;
    if (!poolSessionId) return { consecutiveTimeouts: 0, triggered: false };
    const nowMs = input.nowMs ?? Date.now();
    let state = this.sessions.get(poolSessionId);
    if (!state) {
      if (this.sessions.size >= LIGHTNING_TIMEOUT_TRACKER_MAX_SESSIONS) {
        const oldest = this.sessions.keys().next().value;
        if (oldest !== undefined) this.sessions.delete(oldest);
      }
      state = {
        clusterId,
        playerId,
        consecutiveTimeouts: 0,
        askToken: 0,
        askedAtMs: null,
        cooldownUntilMs: null,
        satOut: false,
      };
      this.sessions.set(poolSessionId, state);
    }
    state.clusterId = clusterId;
    state.playerId = playerId;
    state.consecutiveTimeouts += 1;

    if (state.consecutiveTimeouts < LIGHTNING_CONSECUTIVE_TIMEOUTS_SITOUT) {
      return { consecutiveTimeouts: state.consecutiveTimeouts, triggered: false };
    }
    if (state.satOut) {
      return { consecutiveTimeouts: state.consecutiveTimeouts, triggered: false };
    }
    if (state.cooldownUntilMs !== null && nowMs < state.cooldownUntilMs) {
      return { consecutiveTimeouts: state.consecutiveTimeouts, triggered: false };
    }
    if (state.askedAtMs !== null && nowMs - state.askedAtMs < LIGHTNING_TIMEOUT_SITOUT_STALE_MS) {
      return { consecutiveTimeouts: state.consecutiveTimeouts, triggered: false };
    }

    const handler = this.getHandler();
    if (!handler) {
      return { consecutiveTimeouts: state.consecutiveTimeouts, triggered: false };
    }

    const token = ++this.nextToken;
    state.askToken = token;
    state.askedAtMs = nowMs;
    const req: LightningTimeoutSitOutRequest = {
      clusterId,
      poolSessionId,
      playerId,
      consecutiveTimeouts: state.consecutiveTimeouts,
    };

    const finish = (outcome: LightningTimeoutSitOutOutcome): void => {
      if (state!.askToken !== token || state!.askedAtMs === null) return;
      state!.askedAtMs = null;
      if (outcome === 'sat_out' || outcome === 'not_seated') {
        state!.satOut = true;
      } else {
        state!.cooldownUntilMs = nowMs + LIGHTNING_TIMEOUT_SITOUT_COOLDOWN_MS;
      }
    };

    try {
      Promise.resolve(handler(req))
        .then(finish)
        .catch(() => finish('failed'));
    } catch {
      finish('failed');
    }
    return { consecutiveTimeouts: state.consecutiveTimeouts, triggered: true };
  }

  /** Read the current consecutive timeout count for diagnostics and tests. */
  streakFor(poolSessionId: string): number {
    return this.sessions.get(poolSessionId)?.consecutiveTimeouts ?? 0;
  }

  /** Clear state when a Lightning room closes. */
  resetSession(poolSessionId: string): void {
    this.sessions.delete(poolSessionId);
  }

  /**
   * Reset a player's consecutive-timeout streak when they explicitly sit back in
   * ("I'm Back" via `POST /sitout` with `sitOut: false`), so the tracker does not
   * stay permanently latched `satOut = true` across a sit-back-in without an action.
   */
  resetPlayer(clusterId: string | null | undefined, playerId: string): void {
    if (!playerId) return;
    for (const [key, state] of this.sessions) {
      if (state.playerId !== playerId) continue;
      if (clusterId && state.clusterId !== clusterId) continue;
      this.sessions.delete(key);
    }
  }

  /** Clear all tracked sessions for a cluster (e.g. switch-off or restart). */
  resetCluster(clusterId: string): void {
    for (const [key, state] of this.sessions) {
      if (state.clusterId === clusterId) this.sessions.delete(key);
    }
  }

  /** Tests only. */
  resetAll(): void {
    this.sessions.clear();
  }
}

export const lightningConsecutiveTimeouts = new LightningConsecutiveTimeouts();

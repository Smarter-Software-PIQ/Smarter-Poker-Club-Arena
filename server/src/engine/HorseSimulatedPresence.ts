/**
 * Authentic presentation-only disconnect simulation for AI Horse profiles on
 * tournament and cash tables.
 *
 * Owner direction (2026-12-27):
 * - During tournament breaks, 30% of seated AI horse profiles disconnect for a
 *   short amount of time and then reconnect, matching how real humans step away
 *   or background their phones during breaks.
 * - Occasionally during tournament and cash-game play, a horse may disconnect
 *   for 10–15 seconds and then reconnect — NEVER while dealt in / live in a
 *   hand, ONLY after they have folded.
 *
 * Isolation guarantee:
 * - Purely presentation-layer (`is_disconnected` on published snapshots).
 * - NEVER mutates DisconnectEngine, never triggers auto-fold/auto-check,
 *   timeout streaks, forced sit-out, abandoned-seat eviction, or any chip/money
 *   or hand-state invariant.
 * - Every simulated disconnect is cleared immediately when a new hand starts
 *   (so a horse is never shown disconnected when dealt in), when a break ends,
 *   when the horse leaves the table, or when the table engine stops.
 */

export interface HorseSimulatedPresenceConfig {
  /** Fraction of seated AI horses that disconnect during a tournament break. */
  breakDisconnectProbability: number;
  /** Earliest offset into the break before a chosen horse disconnects (ms). */
  breakStartDelayMinMs: number;
  /** Latest offset into the break before a chosen horse disconnects (ms). */
  breakStartDelayMaxMs: number;
  /** Minimum simulated disconnect duration during a break (ms). */
  breakDurationMinMs: number;
  /** Maximum simulated disconnect duration during a break (ms). */
  breakDurationMaxMs: number;
  /** Probability per AI horse fold during tournament play to trigger a brief disconnect. */
  midHandFoldDisconnectProbability: number;
  /** Minimum delay after folding before showing disconnected (ms). */
  midHandFoldDelayMinMs: number;
  /** Maximum delay after folding before showing disconnected (ms). */
  midHandFoldDelayMaxMs: number;
  /** Minimum mid-hand disconnect duration after folding (ms). Owner spec: 10–15s. */
  midHandDurationMinMs: number;
  /** Maximum mid-hand disconnect duration after folding (ms). Owner spec: 10–15s. */
  midHandDurationMaxMs: number;
  /** Minimum cooldown between mid-hand simulated disconnects for the same horse (ms). */
  midHandPerHorseCooldownMs: number;
  /** Maximum simultaneous mid-hand simulated disconnects at one table. */
  midHandMaxConcurrent: number;
}

export const DEFAULT_HORSE_SIMULATED_PRESENCE_CONFIG: Readonly<HorseSimulatedPresenceConfig> = {
  breakDisconnectProbability: 0.3,
  breakStartDelayMinMs: 3_000,
  breakStartDelayMaxMs: 35_000,
  breakDurationMinMs: 25_000,
  breakDurationMaxMs: 90_000,
  midHandFoldDisconnectProbability: 0.035,
  midHandFoldDelayMinMs: 1_200,
  midHandFoldDelayMaxMs: 2_800,
  midHandDurationMinMs: 10_000,
  midHandDurationMaxMs: 15_000,
  midHandPerHorseCooldownMs: 180_000,
  midHandMaxConcurrent: 2,
};

export interface HorseSimulatedPresenceDeps {
  /** Called whenever the set of visually disconnected horse IDs changes. */
  onPresenceChanged: () => void;
  /** Optional RNG override for deterministic unit tests (returns [0, 1)). */
  random?: () => number;
  /** Optional wall-clock override for deterministic unit tests. */
  now?: () => number;
  /** Optional config overrides. */
  config?: Partial<HorseSimulatedPresenceConfig>;
}

interface PendingTimers {
  startTimer?: ReturnType<typeof setTimeout>;
  endTimer?: ReturnType<typeof setTimeout>;
  kind: 'break' | 'fold';
  handNumber?: number;
}

export class HorseSimulatedPresence {
  private readonly cfg: HorseSimulatedPresenceConfig;
  private readonly onPresenceChanged: () => void;
  private readonly random: () => number;
  private readonly now: () => number;

  private readonly disconnected = new Set<string>();
  private readonly timers = new Map<string, PendingTimers>();
  private readonly lastFoldDisconnectAtMs = new Map<string, number>();

  private breakActive = false;
  private currentHandNumber = 0;
  private stopped = false;

  constructor(deps: HorseSimulatedPresenceDeps) {
    this.cfg = {
      ...DEFAULT_HORSE_SIMULATED_PRESENCE_CONFIG,
      ...deps.config,
    };
    this.onPresenceChanged = deps.onPresenceChanged;
    this.random = deps.random ?? Math.random;
    this.now = deps.now ?? Date.now;
  }

  /** True if this horse is currently in a simulated visual disconnect window. */
  public isDisconnected(userId: string): boolean {
    return this.disconnected.has(userId);
  }

  /** Snapshot of currently simulated-disconnected horse IDs (diagnostics/tests). */
  public getDisconnectedUserIds(): string[] {
    return Array.from(this.disconnected);
  }

  public isBreakActive(): boolean {
    return this.breakActive;
  }

  /**
   * Called when a tournament table parks on a break (synchronized :55 break or
   * add-on break) with no active hand in flight.
   *
   * Evaluates each eligible AI horse independently at 30% probability,
   * staggering their disconnect start and reconnecting them after a short
   * interval (and always before/at break end).
   */
  public onBreakStarted(horseUserIds: readonly string[], breakRemainingMs?: number | null): void {
    if (this.stopped || this.breakActive) return;
    this.breakActive = true;
    // Clear any lingering mid-hand fold timers before scheduling break waves.
    this.clearAllTimersAndState(false);

    const uniqueHorses = Array.from(new Set(horseUserIds.filter((id) => Boolean(id))));
    if (uniqueHorses.length === 0) return;

    // If we know the remaining break length (e.g. 60s add-on break or 300s :55
    // break), keep start delay + duration comfortably inside the break window
    // so horses disconnect and come back before cards resume.
    const usableWindowMs =
      typeof breakRemainingMs === 'number' &&
      Number.isFinite(breakRemainingMs) &&
      breakRemainingMs > 0
        ? Math.max(0, breakRemainingMs - 5_000)
        : null;

    if (usableWindowMs !== null && usableWindowMs < 6_000) {
      return;
    }

    for (const userId of uniqueHorses) {
      if (this.random() >= this.cfg.breakDisconnectProbability) continue;

      let startDelayMs = this.randomInt(
        this.cfg.breakStartDelayMinMs,
        this.cfg.breakStartDelayMaxMs
      );
      let durationMs = this.randomInt(this.cfg.breakDurationMinMs, this.cfg.breakDurationMaxMs);

      if (usableWindowMs !== null) {
        const maxStart = Math.max(1_000, Math.floor(usableWindowMs * 0.35));
        startDelayMs = Math.min(startDelayMs, maxStart);
        const remainingAfterStart = Math.max(4_000, usableWindowMs - startDelayMs);
        durationMs = Math.min(durationMs, remainingAfterStart);
      }

      const entry: PendingTimers = { kind: 'break' };
      entry.startTimer = setTimeout(() => {
        entry.startTimer = undefined;
        if (this.stopped || !this.breakActive) {
          this.timers.delete(userId);
          return;
        }
        this.setDisconnected(userId, true);
        entry.endTimer = setTimeout(() => {
          entry.endTimer = undefined;
          this.timers.delete(userId);
          this.setDisconnected(userId, false);
        }, durationMs);
        entry.endTimer.unref?.();
      }, startDelayMs);
      entry.startTimer.unref?.();
      this.timers.set(userId, entry);
    }
  }

  /**
   * Called when the tournament break ends or dealing resumes. Immediately
   * reconnects all break-disconnected horses and cancels pending break timers.
   */
  public onBreakEnded(): void {
    if (!this.breakActive && this.disconnected.size === 0 && this.timers.size === 0) return;
    this.breakActive = false;
    this.clearAllTimersAndState(true);
  }

  /**
   * Called at the start of every new hand (HAND_START).
   *
   * HARD INVARIANT: A horse is NEVER disconnected when dealt in. Any active or
   * pending simulated disconnect is immediately cleared before/at deal.
   */
  public onHandStarted(handNumber: number): void {
    this.currentHandNumber = handNumber;
    this.breakActive = false;
    this.clearAllTimersAndState(true);
  }

  /**
   * Called when a seated AI horse folds during an active tournament hand.
   *
   * Occasionally schedules a brief 10–15 second simulated disconnect after a
   * short natural delay, provided the horse is still folded in the same hand
   * (confirmed via `isStillFoldedInHand`).
   */
  public onHorseFolded(
    userId: string,
    handNumber: number,
    isStillFoldedInHand: () => boolean
  ): void {
    if (this.stopped || this.breakActive || !userId) return;
    if (handNumber !== this.currentHandNumber) return;
    if (this.disconnected.has(userId) || this.timers.has(userId)) return;

    // Cap simultaneous mid-hand simulated disconnects at one table so the table
    // never looks like an outage.
    const activeMidHandCount = this.countActiveOrPendingKind('fold');
    if (activeMidHandCount >= this.cfg.midHandMaxConcurrent) return;

    const nowMs = this.now();
    const lastAt = this.lastFoldDisconnectAtMs.get(userId);
    if (lastAt !== undefined && nowMs - lastAt < this.cfg.midHandPerHorseCooldownMs) {
      return;
    }

    if (this.random() >= this.cfg.midHandFoldDisconnectProbability) return;

    const startDelayMs = this.randomInt(
      this.cfg.midHandFoldDelayMinMs,
      this.cfg.midHandFoldDelayMaxMs
    );
    const durationMs = this.randomInt(this.cfg.midHandDurationMinMs, this.cfg.midHandDurationMaxMs);

    const entry: PendingTimers = { kind: 'fold', handNumber };
    entry.startTimer = setTimeout(() => {
      entry.startTimer = undefined;
      // Re-verify invariants: still running, not on break, still the same hand,
      // and the horse is still folded (never dealt in to a new hand!).
      if (
        this.stopped ||
        this.breakActive ||
        this.currentHandNumber !== handNumber ||
        !isStillFoldedInHand()
      ) {
        this.timers.delete(userId);
        return;
      }
      this.lastFoldDisconnectAtMs.set(userId, this.now());
      this.setDisconnected(userId, true);
      entry.endTimer = setTimeout(() => {
        entry.endTimer = undefined;
        this.timers.delete(userId);
        this.setDisconnected(userId, false);
      }, durationMs);
      entry.endTimer.unref?.();
    }, startDelayMs);
    entry.startTimer.unref?.();
    this.timers.set(userId, entry);
  }

  /** Clear simulated disconnect state for a single player (seat left / busted / moved). */
  public clearPlayer(userId: string): void {
    const entry = this.timers.get(userId);
    if (entry) {
      if (entry.startTimer) clearTimeout(entry.startTimer);
      if (entry.endTimer) clearTimeout(entry.endTimer);
      this.timers.delete(userId);
    }
    this.setDisconnected(userId, false);
  }

  /** Permanently stop and release all timers when the table engine shuts down. */
  public stop(): void {
    this.stopped = true;
    this.breakActive = false;
    this.clearAllTimersAndState(false);
  }

  private countActiveOrPendingKind(kind: 'break' | 'fold'): number {
    let count = 0;
    for (const entry of this.timers.values()) {
      if (entry.kind === kind) count++;
    }
    return count;
  }

  private setDisconnected(userId: string, next: boolean): void {
    const had = this.disconnected.has(userId);
    if (had === next) return;
    if (next) this.disconnected.add(userId);
    else this.disconnected.delete(userId);
    if (!this.stopped) {
      this.onPresenceChanged();
    }
  }

  private clearAllTimersAndState(notify: boolean): void {
    for (const entry of this.timers.values()) {
      if (entry.startTimer) clearTimeout(entry.startTimer);
      if (entry.endTimer) clearTimeout(entry.endTimer);
    }
    this.timers.clear();
    const hadAny = this.disconnected.size > 0;
    this.disconnected.clear();
    if (notify && hadAny && !this.stopped) {
      this.onPresenceChanged();
    }
  }

  private randomInt(min: number, max: number): number {
    const lo = Math.ceil(Math.min(min, max));
    const hi = Math.floor(Math.max(min, max));
    if (hi <= lo) return lo;
    return lo + Math.floor(this.random() * (hi - lo + 1));
  }
}

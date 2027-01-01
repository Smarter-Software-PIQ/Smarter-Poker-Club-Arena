/**
 * Authentic presentation-only disconnect simulation for AI Horse profiles on
 * tournament and cash tables.
 *
 * Owner direction (2026-12-27):
 * - During tournament breaks, 30% of seated AI horse profiles disconnect for a
 *   short amount of time and then reconnect, with realistic multi-pattern break
 *   curves (quick app-switchers, coffee/bathroom step-aways, and last-second
 *   returners who pop back in 5–15s before cards resume).
 * - Mid-break late-registration arrivals are evaluated against the remaining
 *   break window as they take their seats.
 * - Occasionally during tournament and cash-game play, a horse may disconnect
 *   for 10–15 seconds and then reconnect — NEVER while dealt in / live in a
 *   hand, ONLY after they have folded (and only when at least 2 players remain
 *   active in the hand so the hand is not already ending).
 * - On idle / waiting cash tables (no active hand), a seated horse may
 *   occasionally blip disconnected for 15–40s and reconnect (cleared instantly
 *   at HAND_START).
 * - On tournament table-balance moves, ~10% of arriving horses show a brief
 *   2–5s reconnect blip before the next hand deals (cleared at HAND_START).
 * - Individual horses have a deterministic persona tier (casual / regular /
 *   grinder) weighting their disconnect frequency while preserving the exact
 *   30% fleet-wide break average and ~3.5% post-fold average.
 *
 * Isolation guarantee:
 * - Purely presentation-layer (`is_disconnected` on published snapshots).
 * - NEVER mutates DisconnectEngine, never triggers auto-fold/auto-check,
 *   timeout streaks, forced sit-out, abandoned-seat eviction, or any chip/money
 *   or hand-state invariant.
 * - Every simulated disconnect is cleared immediately when a new hand starts
 *   (so a horse is never shown disconnected when dealt in), when a break ends,
 *   when the horse leaves/busts/moves, or when the table engine stops.
 */

export type HorsePresenceTier = 'casual' | 'regular' | 'grinder';

export interface HorseSimulatedPresenceConfig {
  /** Fleet-average fraction of seated AI horses that disconnect during a tournament break. */
  breakDisconnectProbability: number;
  /** Quick app-switcher share of break-disconnected horses (20–45s mid-break). */
  breakQuickShare: number;
  /** Coffee/bathroom step-away share of break-disconnected horses (120–210s). */
  breakMediumShare: number;
  /** Minimum / maximum duration for quick break disconnects (ms). */
  breakQuickDurationMinMs: number;
  breakQuickDurationMaxMs: number;
  /** Minimum / maximum duration for coffee/bathroom break disconnects (ms). */
  breakMediumDurationMinMs: number;
  breakMediumDurationMaxMs: number;
  /** Last-second returners reconnect this many ms before break ends. */
  breakReturnBeforeEndMinMs: number;
  breakReturnBeforeEndMaxMs: number;
  /** Fallback break start delay bounds when break length is unknown (ms). */
  breakStartDelayMinMs: number;
  breakStartDelayMaxMs: number;
  /** Fallback break duration bounds when break length is unknown (ms). */
  breakDurationMinMs: number;
  breakDurationMaxMs: number;
  /** Fleet-average probability per AI horse fold to trigger a brief disconnect. */
  midHandFoldDisconnectProbability: number;
  /** Minimum / maximum delay after folding before showing disconnected (ms). */
  midHandFoldDelayMinMs: number;
  midHandFoldDelayMaxMs: number;
  /** Minimum / maximum mid-hand disconnect duration after folding (ms). Owner spec: 10–15s. */
  midHandDurationMinMs: number;
  midHandDurationMaxMs: number;
  /** Minimum cooldown between mid-hand simulated disconnects for the same horse (ms). */
  midHandPerHorseCooldownMs: number;
  /** Maximum simultaneous mid-hand simulated disconnects at one table. */
  midHandMaxConcurrent: number;
  /** Probability per idle cash-table check for a seated horse to briefly disconnect. */
  cashIdleDisconnectProbability: number;
  /** Interval between idle cash-table presence checks (ms). */
  cashIdleCheckIntervalMs: number;
  /** Minimum / maximum duration for idle cash-table disconnects (ms). */
  cashIdleDurationMinMs: number;
  cashIdleDurationMaxMs: number;
  /** Minimum cooldown between idle cash-table disconnects for the same horse (ms). */
  cashIdlePerHorseCooldownMs: number;
  /** Probability of a brief 2–5s reconnect blip after a tournament table-balance move. */
  tournamentMoveBlipProbability: number;
  /** Minimum / maximum duration of a table-move reconnect blip (ms). */
  tournamentMoveBlipMinMs: number;
  tournamentMoveBlipMaxMs: number;
}

export const DEFAULT_HORSE_SIMULATED_PRESENCE_CONFIG: Readonly<HorseSimulatedPresenceConfig> = {
  breakDisconnectProbability: 0.3,
  breakQuickShare: 0.4,
  breakMediumShare: 0.4,
  breakQuickDurationMinMs: 20_000,
  breakQuickDurationMaxMs: 45_000,
  breakMediumDurationMinMs: 120_000,
  breakMediumDurationMaxMs: 210_000,
  breakReturnBeforeEndMinMs: 5_000,
  breakReturnBeforeEndMaxMs: 15_000,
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
  cashIdleDisconnectProbability: 0.08,
  cashIdleCheckIntervalMs: 25_000,
  cashIdleDurationMinMs: 15_000,
  cashIdleDurationMaxMs: 40_000,
  cashIdlePerHorseCooldownMs: 240_000,
  tournamentMoveBlipProbability: 0.1,
  tournamentMoveBlipMinMs: 2_000,
  tournamentMoveBlipMaxMs: 5_000,
};

export interface HorseSimulatedPresenceStats {
  breakDisconnects: number;
  foldDisconnects: number;
  idleDisconnects: number;
  moveDisconnects: number;
  activeCount: number;
}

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

type SimulatedKind = 'break' | 'fold' | 'idle' | 'move';

interface PendingTimers {
  startTimer?: ReturnType<typeof setTimeout>;
  endTimer?: ReturnType<typeof setTimeout>;
  kind: SimulatedKind;
  handNumber?: number;
  /** For break timers: planned wall-clock reconnect instant so syncBreakHorses can clamp to a newly stamped break_ends_at_ms. */
  plannedEndAtMs?: number;
  /** For break timers: desired lead time before break end (5–15s for returners, 5s floor otherwise). */
  breakEndLeadMs?: number;
}

/**
 * Deterministic persona tier for a horse userId (zero RNG draws, consistent
 * across an entire session). Multipliers (1.27 / 1.00 / 0.73) average to 1.00
 * so fleet-wide break and post-fold rates stay anchored to config targets.
 */
export function horsePresenceTierForUser(userId: string): {
  tier: HorsePresenceTier;
  multiplier: number;
} {
  let acc = 2166136261;
  for (let i = 0; i < userId.length; i += 1) {
    acc ^= userId.charCodeAt(i);
    acc = Math.imul(acc, 16777619) >>> 0;
  }
  const bucket = acc % 3;
  if (bucket === 0) return { tier: 'casual', multiplier: 1.27 };
  if (bucket === 1) return { tier: 'regular', multiplier: 1.0 };
  return { tier: 'grinder', multiplier: 0.73 };
}

export class HorseSimulatedPresence {
  private readonly cfg: HorseSimulatedPresenceConfig;
  private readonly onPresenceChanged: () => void;
  private readonly random: () => number;
  private readonly now: () => number;

  private readonly disconnected = new Set<string>();
  private readonly timers = new Map<string, PendingTimers>();
  private readonly evaluatedThisBreak = new Set<string>();
  private readonly lastFoldDisconnectAtMs = new Map<string, number>();
  private readonly lastIdleDisconnectAtMs = new Map<string, number>();

  private cashIdleTimer: ReturnType<typeof setTimeout> | null = null;
  private cashIdleHorseIds: string[] = [];

  private breakActive = false;
  private currentHandNumber = 0;
  private stopped = false;

  private stats: Omit<HorseSimulatedPresenceStats, 'activeCount'> = {
    breakDisconnects: 0,
    foldDisconnects: 0,
    idleDisconnects: 0,
    moveDisconnects: 0,
  };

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

  /** Read-only observability counters for post-cutover verification. */
  public getStats(): HorseSimulatedPresenceStats {
    return {
      ...this.stats,
      activeCount: this.disconnected.size,
    };
  }

  /**
   * Called when a tournament table parks on a break (synchronized :55 break or
   * add-on break) with no active hand in flight.
   *
   * Evaluates each eligible AI horse independently at persona-weighted ~30%
   * probability across three realistic break patterns (quick app-switcher,
   * coffee/bathroom step-away, and last-second returner).
   */
  public onBreakStarted(horseUserIds: readonly string[], breakRemainingMs?: number | null): void {
    if (this.stopped || this.breakActive) return;
    this.breakActive = true;
    this.stopCashIdleLoop();
    this.evaluatedThisBreak.clear();
    // Clear any lingering mid-hand / idle / move timers before scheduling break waves.
    this.clearAllTimersAndState(false);

    this.evaluateBreakHorses(horseUserIds, breakRemainingMs);
  }

  /**
   * Re-syncs the seated horse roster during an active break:
   * - Newly arrived horses (e.g. late registration during break) receive the
   *   same ~30% break-disconnect roll bounded by remaining break time.
   * - Horses that left the table during break are cleared immediately.
   */
  public syncBreakHorses(horseUserIds: readonly string[], breakRemainingMs?: number | null): void {
    if (this.stopped || !this.breakActive) return;
    const currentSet = new Set(horseUserIds.filter((id) => Boolean(id)));
    for (const userId of Array.from(this.timers.keys())) {
      if (!currentSet.has(userId)) this.clearPlayer(userId);
    }
    for (const userId of Array.from(this.disconnected)) {
      if (!currentSet.has(userId)) this.clearPlayer(userId);
    }
    // If an exact break countdown just landed (e.g. after early-parked tables
    // waited for the last hand elsewhere), clamp any active break timer that
    // would overshoot the true break end so horses reconnect before 0:00.
    if (
      typeof breakRemainingMs === 'number' &&
      Number.isFinite(breakRemainingMs) &&
      breakRemainingMs > 0
    ) {
      const nowMs = this.now();
      for (const [userId, entry] of this.timers.entries()) {
        if (entry.kind !== 'break' || !entry.endTimer) continue;
        const leadMs = entry.breakEndLeadMs ?? 5_000;
        const maxEndAtMs = nowMs + Math.max(1_000, breakRemainingMs - leadMs);
        if (entry.plannedEndAtMs !== undefined && entry.plannedEndAtMs > maxEndAtMs) {
          clearTimeout(entry.endTimer);
          const clampedDelayMs = Math.max(1_000, maxEndAtMs - nowMs);
          entry.plannedEndAtMs = nowMs + clampedDelayMs;
          entry.endTimer = setTimeout(() => {
            entry.endTimer = undefined;
            this.timers.delete(userId);
            this.setDisconnected(userId, false);
          }, clampedDelayMs);
          entry.endTimer.unref?.();
        }
      }
    }
    this.evaluateBreakHorses(horseUserIds, breakRemainingMs);
  }

  /**
   * Called when the tournament break ends or dealing resumes. Immediately
   * reconnects all break-disconnected horses and cancels pending break timers.
   */
  public onBreakEnded(): void {
    if (
      !this.breakActive &&
      this.disconnected.size === 0 &&
      this.timers.size === 0 &&
      this.evaluatedThisBreak.size === 0
    ) {
      return;
    }
    this.breakActive = false;
    this.evaluatedThisBreak.clear();
    this.clearAllTimersAndState(true);
  }

  /**
   * Called at the start of every new hand (HAND_START).
   *
   * HARD INVARIANT: A horse is NEVER disconnected when dealt in. Any active or
   * pending simulated disconnect (break, post-fold, idle, or table-move) is
   * immediately cleared before/at deal.
   */
  public onHandStarted(handNumber: number): void {
    this.currentHandNumber = handNumber;
    this.breakActive = false;
    this.evaluatedThisBreak.clear();
    this.stopCashIdleLoop();
    this.clearAllTimersAndState(true);
  }

  /**
   * Called when a seated AI horse folds during an active tournament or cash hand.
   *
   * Occasionally schedules a brief 10–15 second simulated disconnect after a
   * short natural delay, provided:
   * - at least 2 players remain active (non-folded) in the hand, and
   * - the horse is still folded in the same hand when the delay fires.
   */
  public onHorseFolded(
    userId: string,
    handNumber: number,
    isStillFoldedInHand: () => boolean,
    activeNonFoldedPlayers = 2
  ): void {
    if (this.stopped || this.breakActive || !userId) return;
    if (handNumber !== this.currentHandNumber) return;
    // Skip when the fold ends the hand (heads-up / last opponent folded).
    if (activeNonFoldedPlayers < 2) return;
    if (this.disconnected.has(userId) || this.timers.has(userId)) return;

    const activeMidHandCount = this.countActiveOrPendingKind('fold');
    if (activeMidHandCount >= this.cfg.midHandMaxConcurrent) return;

    const nowMs = this.now();
    const lastAt = this.lastFoldDisconnectAtMs.get(userId);
    if (lastAt !== undefined && nowMs - lastAt < this.cfg.midHandPerHorseCooldownMs) {
      return;
    }

    const { multiplier } = horsePresenceTierForUser(userId);
    const effectiveProb = Math.min(1, this.cfg.midHandFoldDisconnectProbability * multiplier);
    if (this.random() >= effectiveProb) return;

    const startDelayMs = this.randomInt(
      this.cfg.midHandFoldDelayMinMs,
      this.cfg.midHandFoldDelayMaxMs
    );
    const durationMs = this.randomInt(this.cfg.midHandDurationMinMs, this.cfg.midHandDurationMaxMs);

    const entry: PendingTimers = { kind: 'fold', handNumber };
    entry.startTimer = setTimeout(() => {
      entry.startTimer = undefined;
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
      this.stats.foldDisconnects += 1;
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

  /**
   * Called when an AI horse arrives at a tournament table via table-balance
   * move while no hand is being dealt to them. ~10% show a brief 2–5s
   * reconnect blip (cleared immediately if HAND_START fires first).
   */
  public onHorseSeatedAfterMove(userId: string): void {
    if (this.stopped || this.breakActive || !userId) return;
    if (this.disconnected.has(userId) || this.timers.has(userId)) return;
    if (this.random() >= this.cfg.tournamentMoveBlipProbability) return;

    const durationMs = this.randomInt(
      this.cfg.tournamentMoveBlipMinMs,
      this.cfg.tournamentMoveBlipMaxMs
    );
    const entry: PendingTimers = { kind: 'move' };
    this.stats.moveDisconnects += 1;
    this.setDisconnected(userId, true);
    entry.endTimer = setTimeout(() => {
      entry.endTimer = undefined;
      this.timers.delete(userId);
      this.setDisconnected(userId, false);
    }, durationMs);
    entry.endTimer.unref?.();
    this.timers.set(userId, entry);
  }

  /**
   * Called when a cash table is idle (waiting for players / no hand in flight).
   * Periodically rolls seated AI horses for a brief 15–40s disconnect that
   * clears immediately when a hand starts dealing.
   */
  public onCashTableIdle(horseUserIds: readonly string[]): void {
    if (this.stopped || this.breakActive) return;
    const unique = Array.from(new Set(horseUserIds.filter((id) => Boolean(id))));
    this.cashIdleHorseIds = unique;
    if (unique.length === 0) {
      this.stopCashIdleLoop();
      return;
    }
    if (this.cashIdleTimer) return;
    this.scheduleNextCashIdleCheck();
  }

  /** Clear simulated disconnect state for a single player (seat left / busted / moved). */
  public clearPlayer(userId: string): void {
    const entry = this.timers.get(userId);
    if (entry) {
      if (entry.startTimer) clearTimeout(entry.startTimer);
      if (entry.endTimer) clearTimeout(entry.endTimer);
      this.timers.delete(userId);
    }
    if (this.cashIdleHorseIds.length > 0) {
      const nextIdle = this.cashIdleHorseIds.filter((id) => id !== userId);
      this.cashIdleHorseIds = nextIdle;
      if (nextIdle.length === 0) this.stopCashIdleLoop();
    }
    this.setDisconnected(userId, false);
  }

  /** Permanently stop and release all timers when the table engine shuts down. */
  public stop(): void {
    this.stopped = true;
    this.breakActive = false;
    this.evaluatedThisBreak.clear();
    this.stopCashIdleLoop();
    this.clearAllTimersAndState(false);
  }

  private evaluateBreakHorses(
    horseUserIds: readonly string[],
    breakRemainingMs?: number | null
  ): void {
    const uniqueHorses = Array.from(new Set(horseUserIds.filter((id) => Boolean(id))));
    if (uniqueHorses.length === 0) return;

    const hasKnownRemaining =
      typeof breakRemainingMs === 'number' &&
      Number.isFinite(breakRemainingMs) &&
      breakRemainingMs > 0;
    const usableWindowMs = hasKnownRemaining ? Math.max(0, breakRemainingMs - 5_000) : null;
    if (usableWindowMs !== null && usableWindowMs < 6_000) return;

    for (const userId of uniqueHorses) {
      if (this.evaluatedThisBreak.has(userId)) continue;
      this.evaluatedThisBreak.add(userId);

      const { multiplier } = horsePresenceTierForUser(userId);
      const effectiveProb = Math.min(1, this.cfg.breakDisconnectProbability * multiplier);
      if (this.random() >= effectiveProb) continue;

      const { startDelayMs, durationMs, breakEndLeadMs } = this.pickBreakTiming(
        hasKnownRemaining ? breakRemainingMs : null,
        usableWindowMs
      );

      const entry: PendingTimers = { kind: 'break', breakEndLeadMs };
      entry.startTimer = setTimeout(() => {
        entry.startTimer = undefined;
        if (this.stopped || !this.breakActive) {
          this.timers.delete(userId);
          return;
        }
        this.stats.breakDisconnects += 1;
        this.setDisconnected(userId, true);
        entry.plannedEndAtMs = this.now() + durationMs;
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

  private pickBreakTiming(
    breakRemainingMs: number | null,
    usableWindowMs: number | null
  ): { startDelayMs: number; durationMs: number; breakEndLeadMs: number } {
    const patternRoll = this.random();

    // Unknown or short (<60s) break: use bounded short disconnect window.
    if (breakRemainingMs === null || usableWindowMs === null || breakRemainingMs < 60_000) {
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
      return { startDelayMs, durationMs, breakEndLeadMs: 5_000 };
    }

    if (patternRoll < this.cfg.breakQuickShare) {
      // Pattern 1: Quick app-switcher (20–45s mid-break).
      const maxStart = Math.max(5_000, Math.min(90_000, Math.floor(usableWindowMs * 0.5)));
      const startDelayMs = this.randomInt(Math.min(10_000, maxStart), maxStart);
      const rawDuration = this.randomInt(
        this.cfg.breakQuickDurationMinMs,
        this.cfg.breakQuickDurationMaxMs
      );
      const durationMs = Math.min(rawDuration, Math.max(4_000, usableWindowMs - startDelayMs));
      return { startDelayMs, durationMs, breakEndLeadMs: 5_000 };
    }

    if (patternRoll < this.cfg.breakQuickShare + this.cfg.breakMediumShare) {
      // Pattern 2: Coffee / bathroom step-away (2–3.5 min, finishes before break end).
      const maxStart = Math.max(3_000, Math.min(20_000, Math.floor(usableWindowMs * 0.15)));
      const startDelayMs = this.randomInt(3_000, maxStart);
      const rawDuration = this.randomInt(
        this.cfg.breakMediumDurationMinMs,
        this.cfg.breakMediumDurationMaxMs
      );
      const maxAllowed = Math.max(10_000, breakRemainingMs - startDelayMs - 8_000);
      const durationMs = Math.min(rawDuration, maxAllowed);
      return { startDelayMs, durationMs, breakEndLeadMs: 8_000 };
    }

    // Pattern 3: Last-second returner (reconnects 5–15s before break ends).
    const maxStart = Math.max(5_000, Math.min(40_000, Math.floor(breakRemainingMs * 0.2)));
    const startDelayMs = this.randomInt(5_000, maxStart);
    const returnLeadMs = this.randomInt(
      this.cfg.breakReturnBeforeEndMinMs,
      this.cfg.breakReturnBeforeEndMaxMs
    );
    const durationMs = Math.max(10_000, breakRemainingMs - startDelayMs - returnLeadMs);
    return { startDelayMs, durationMs, breakEndLeadMs: returnLeadMs };
  }

  private scheduleNextCashIdleCheck(): void {
    if (this.stopped || this.breakActive || this.cashIdleHorseIds.length === 0) return;
    this.cashIdleTimer = setTimeout(() => {
      this.cashIdleTimer = null;
      if (this.stopped || this.breakActive || this.cashIdleHorseIds.length === 0) return;
      this.runCashIdleCheck();
      this.scheduleNextCashIdleCheck();
    }, this.cfg.cashIdleCheckIntervalMs);
    this.cashIdleTimer.unref?.();
  }

  private runCashIdleCheck(): void {
    const nowMs = this.now();
    for (const userId of this.cashIdleHorseIds) {
      if (this.disconnected.has(userId) || this.timers.has(userId)) continue;
      if (this.countActiveOrPendingKind('idle') >= this.cfg.midHandMaxConcurrent) break;

      const lastAt = this.lastIdleDisconnectAtMs.get(userId);
      if (lastAt !== undefined && nowMs - lastAt < this.cfg.cashIdlePerHorseCooldownMs) {
        continue;
      }

      const { multiplier } = horsePresenceTierForUser(userId);
      const effectiveProb = Math.min(1, this.cfg.cashIdleDisconnectProbability * multiplier);
      if (this.random() >= effectiveProb) continue;

      const durationMs = this.randomInt(
        this.cfg.cashIdleDurationMinMs,
        this.cfg.cashIdleDurationMaxMs
      );
      this.lastIdleDisconnectAtMs.set(userId, nowMs);
      this.stats.idleDisconnects += 1;
      this.setDisconnected(userId, true);
      const entry: PendingTimers = { kind: 'idle' };
      entry.endTimer = setTimeout(() => {
        entry.endTimer = undefined;
        this.timers.delete(userId);
        this.setDisconnected(userId, false);
      }, durationMs);
      entry.endTimer.unref?.();
      this.timers.set(userId, entry);
    }
  }

  private stopCashIdleLoop(): void {
    if (this.cashIdleTimer) {
      clearTimeout(this.cashIdleTimer);
      this.cashIdleTimer = null;
    }
    this.cashIdleHorseIds = [];
  }

  private countActiveOrPendingKind(kind: SimulatedKind): number {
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

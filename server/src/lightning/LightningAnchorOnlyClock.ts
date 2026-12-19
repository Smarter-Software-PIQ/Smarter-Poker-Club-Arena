/**
 * ═══════════════════════════════════════════════════════════════════════════
 *  A PLAYER SEEN ONLY AT THEIR ANCHOR IS ON A CLOCK (2026-12-18)
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * WHAT HAPPENED. On 2026-12-17 a person seated in a MUST MOVE cash game was
 * converted into the Lightning pool at 20:59:36 Chicago. Their browser stayed
 * on the ANCHOR table socket and never opened the Lightning room. Since
 * 2026-10-26 such a player is withheld from every deal (LightningPresence:
 * "present in the room"), and the presence door refused to report them
 * disconnected for as long as the anchor socket was live. The two rules
 * together had no upper bound: the pool slot sat open for 46 minutes and 0
 * hands, until the anchor socket itself dropped at 21:42:52 and the database
 * reaper exited the session three minutes later ('disconnect_expired'). On
 * 2026-12-11 another person sat 0 hands for about two hours the same way.
 *
 * THE RULE. The owner's rule is that a player may be away for at most five
 * minutes before being removed (DisconnectEngine.SITOUT_MAX_MS). "Connected
 * at the anchor, not on the device that plays the Lightning seat, no live
 * room socket" is being away from the Lightning game. So that state is timed:
 * once it has lasted LIGHTNING_ANCHOR_ONLY_GRACE_MS without a break the
 * engine reports the player `disconnected` through the SAME presence reporter
 * a closing room socket uses, and the database reaper then applies its
 * ordinary `disconnect_timeout_ms` and exits the session through its existing
 * path. Grace plus timeout is the five-minute rule. A player who opens their
 * room is un-stamped by the ordinary room-socket `reconnected` transition.
 *
 * THIS FILE IS ONLY THE CLOCK. It is pure: no socket, no database, no seat.
 * It never decides who is anchor-only (LightningPresence.snapshot().anchorOnly
 * and the registry's room sockets do, from positive observations only) and it
 * never reports anything (LightningRegistry does). It answers one question:
 * has this player's one continuous anchor-only stretch lasted the grace, and
 * has that stretch not been reported yet.
 *
 * WHAT MAKES A STRETCH CONTINUOUS.
 *   - `observe` is called each time the player is positively seen anchor-only.
 *   - `clear` is called the moment they are seen as anything else (a room
 *     socket, no longer connected anywhere, quarantined, a seat that is on
 *     another clock, a Cluster that is not Lightning here). The next
 *     observation starts a new stretch from zero.
 *   - An entry nobody has observed for a whole grace is not continuous either
 *     (a platform freeze, an engine that stopped passing, a Cluster that left
 *     Lightning): the next observation starts over. A deadline is thawed, not
 *     burned (CLAUDE.md 13 rule 4), and the answer to "could not watch" is
 *     always more time, never less.
 *
 * ONE REPORT PER STRETCH. `markReported` spends the stretch. It is due again
 * only when:
 *   - the stretch ended and a new one lasted a full grace again; or
 *   - the database un-stamped the player (`clear`, called for every
 *     `reconnected` this process reports and for every `reconnected` outcome
 *     the database confirms) while they are still anchor-only: the clock
 *     restarts from the next observation rather than staying silently spent,
 *     so a reconnect that raced the anchor-only observation cannot leave the
 *     player unbounded again; or
 *   - the report was never confirmed by the database (`confirm`) and another
 *     full grace has passed. The presence reporter drops a failed batch's
 *     disconnect entries by design (LightningPresenceReporter header), so one
 *     lost RPC must not turn the bound back into no bound. The driver only
 *     reports a player whose open pool session the database still shows
 *     unstamped, so a confirmation that was merely not heard repeats nothing.
 *
 * IN MEMORY, PER PROCESS, NEVER PERSISTED. An engine restart starts every
 * clock over: more time for the player, never less.
 *
 * HORSES ARE PLAYERS (CLAUDE.md 10.5). Nothing here knows who a player is.
 */
import { DisconnectEngine } from '../engine/DisconnectEngine.js';

/**
 * `disconnect_timeout_ms` as fn_lightning_config answers it when a Cluster
 * sets nothing (migration 20261008050805, Lightning Phase 9: default 180000,
 * and the value production runs). The engine is not told a Cluster's own
 * value (LightningConfig carries no disconnect timeout), so the grace below is
 * derived from this default. The law test
 * aConvertedPlayerWhoNeverOpensLightningKeepsTheFiveMinuteClock reads the
 * migrations and fails if the SQL default moves without this constant.
 */
export const LIGHTNING_DEFAULT_DISCONNECT_TIMEOUT_MS = 180_000;

/**
 * How long a player may be anchor-only before the reaper's clock is started:
 * what is left of the five-minute away rule once the reaper's own timeout is
 * taken out. Never negative: a timeout at or past five minutes stamps at once.
 */
export function lightningAnchorOnlyGraceMs(
  disconnectTimeoutMs: number = LIGHTNING_DEFAULT_DISCONNECT_TIMEOUT_MS
): number {
  const timeout =
    Number.isFinite(disconnectTimeoutMs) && disconnectTimeoutMs >= 0
      ? disconnectTimeoutMs
      : LIGHTNING_DEFAULT_DISCONNECT_TIMEOUT_MS;
  return Math.max(0, DisconnectEngine.SITOUT_MAX_MS - timeout);
}

/** Derived, not chosen: 300000 - 180000 = 120000 ms (stamped at 2 minutes, reaped at 5). */
export const LIGHTNING_ANCHOR_ONLY_GRACE_MS = lightningAnchorOnlyGraceMs();

interface AnchorOnlyStretch {
  /** When this continuous stretch was first observed. */
  sinceMs: number;
  /** The latest observation of it. */
  lastSeenMs: number;
  /** When this stretch was reported disconnected, or null. */
  reportedAtMs: number | null;
  /** The database confirmed that report stamped the session. */
  confirmed: boolean;
}

export class LightningAnchorOnlyClock {
  private readonly stretches = new Map<string, AnchorOnlyStretch>();
  private readonly graceMs: number;
  /**
   * A stretch nobody has observed for this long was not watched, so it is not
   * continuous: the grace itself, or (when the grace is zero because the
   * reaper's timeout already covers the whole rule) the away rule.
   */
  private readonly unwatchedAfterMs: number;

  constructor(
    graceMs: number = LIGHTNING_ANCHOR_ONLY_GRACE_MS,
    private readonly now: () => number = Date.now
  ) {
    this.graceMs = Number.isFinite(graceMs) && graceMs > 0 ? Math.floor(graceMs) : 0;
    this.unwatchedAfterMs = this.graceMs > 0 ? this.graceMs : DisconnectEngine.SITOUT_MAX_MS;
  }

  get grace(): number {
    return this.graceMs;
  }

  /** Stretches being timed (memory bound checks and tests). */
  get size(): number {
    return this.stretches.size;
  }

  private static key(clusterId: string, playerId: string): string {
    return `${clusterId}:${playerId}`;
  }

  /** Not observed for a whole grace: the stretch was not watched, so it is not continuous. */
  private stale(stretch: AnchorOnlyStretch, nowMs: number): boolean {
    return nowMs - stretch.lastSeenMs >= this.unwatchedAfterMs;
  }

  /**
   * The player is positively seen anchor-only right now. Starts the stretch,
   * or continues it. Answers whether a report is due (see `due`).
   */
  observe(clusterId: string, playerId: string): boolean {
    const key = LightningAnchorOnlyClock.key(clusterId, playerId);
    const nowMs = this.now();
    const stretch = this.stretches.get(key);
    // A clock that stepped backwards cannot measure the stretch: start over.
    if (!stretch || this.stale(stretch, nowMs) || nowMs < stretch.lastSeenMs) {
      this.stretches.set(key, {
        sinceMs: nowMs,
        lastSeenMs: nowMs,
        reportedAtMs: null,
        confirmed: false,
      });
    } else {
      stretch.lastSeenMs = nowMs;
    }
    return this.due(clusterId, playerId);
  }

  /**
   * Has the current stretch lasted the grace without having been reported?
   * (Or: reported, never confirmed, and a further full grace has passed.)
   * Never true for a player with no stretch, or one that went unwatched.
   */
  due(clusterId: string, playerId: string): boolean {
    const stretch = this.stretches.get(LightningAnchorOnlyClock.key(clusterId, playerId));
    if (!stretch) return false;
    const nowMs = this.now();
    if (this.stale(stretch, nowMs)) return false;
    if (nowMs - stretch.sinceMs < this.graceMs) return false;
    if (stretch.reportedAtMs === null) return true;
    return !stretch.confirmed && nowMs - stretch.reportedAtMs >= this.graceMs;
  }

  /** The stretch was reported disconnected: it is spent. */
  markReported(clusterId: string, playerId: string): void {
    const stretch = this.stretches.get(LightningAnchorOnlyClock.key(clusterId, playerId));
    if (!stretch) return;
    stretch.reportedAtMs = this.now();
    stretch.confirmed = false;
  }

  /** The database confirmed the stamp: an unheard report is never repeated. */
  confirm(clusterId: string, playerId: string): void {
    const stretch = this.stretches.get(LightningAnchorOnlyClock.key(clusterId, playerId));
    if (stretch && stretch.reportedAtMs !== null) stretch.confirmed = true;
  }

  /** The player is something other than anchor-only: the stretch is over. */
  clear(clusterId: string, playerId: string): void {
    this.stretches.delete(LightningAnchorOnlyClock.key(clusterId, playerId));
  }

  /** Every clock starts over (a platform freeze was observed). */
  restart(): void {
    this.stretches.clear();
  }

  /** Forget stretches nobody has observed for a whole grace (memory bound). */
  prune(): void {
    const nowMs = this.now();
    for (const [key, stretch] of this.stretches) {
      if (this.stale(stretch, nowMs)) this.stretches.delete(key);
    }
  }
}

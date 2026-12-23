/**
 * ═══════════════════════════════════════════════════════════════════════════
 *  THE ENGINE IS A HORSE'S INPUT DEVICE, AND IT CAN SAY SO (2026-10-24)
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * The presence door (`fn_lightning_presence_report`) is told two things: a
 * player's last input device went away (disconnected) and a player's input
 * device came back (reconnected). A person's input device is their browser,
 * so their room socket says both (LightningRegistry.connect / disconnect).
 * A horse's input device is its anchor engine (CLAUDE.md 10.5 item 2): the
 * engine heartbeats the seat and HorseLogic chooses its actions. Until this
 * file the engine had no way to say "it is here", so a horse stamped
 * disconnected (a batch at an engine restart, 2026-10-24 15:49:46 UTC) could
 * never be un-stamped and the reaper exited four heartbeating horses
 * 'disconnect_expired' at 15:52:50.
 *
 * This is the one narrow port the anchor engine reports through. GameServer
 * wires it to LightningRegistry.engineInputDeviceLive, which refuses a seat
 * the horse account's own client controls and otherwise reports
 * `reconnected` through the SAME reporter a returning room socket uses: the
 * same batching, the same bounded retry, the same SQL door. Nothing here
 * reads or writes a seat (src/lightning never touches one).
 */
import { isUuid } from './LightningRpc.js';

/**
 * The anchor engine's live heartbeat for a horse it drives, whose open pool
 * session (`poolSessionId`, the player's room) carries a disconnect stamp.
 * Answers whether a reconnect was reported.
 */
export type LightningEngineInputDeviceSink = (
  clusterId: string,
  playerId: string,
  poolSessionId: string
) => boolean;

let sink: LightningEngineInputDeviceSink | null = null;

/** Boot wiring (GameServer); null unwires (shutdown, tests). */
export function setLightningEngineInputDeviceSink(
  next: LightningEngineInputDeviceSink | null
): void {
  sink = next;
}

/** The anchor engine's report. Never throws; unwired or refused answers false. */
export function reportLightningEngineInputDeviceLive(
  clusterId: string,
  playerId: string,
  poolSessionId: string
): boolean {
  if (!sink || !isUuid(clusterId) || !isUuid(playerId) || !isUuid(poolSessionId)) return false;
  try {
    return sink(clusterId, playerId, poolSessionId) === true;
  } catch {
    return false;
  }
}

/**
 * Narrow port for a parked anchor engine to check whether a player holds any
 * live socket anywhere in this process (Lightning room OR any anchor engine)
 * and, if not, report them `disconnected` through the SAME presence reporter
 * a closing room socket uses (2026-12-12).
 *
 * Fail-closed when unwired or throwing: `isLightningPlayerConnectedAnywhere`
 * answers `true` (so an unwired or failing process never queries the pool or
 * stamps anybody away) and `reportLightningAnchorPlayerAbsent` answers `false`.
 * Nothing here reads or writes a seat (`src/lightning` never touches one).
 */
export interface LightningAnchorAbsenceSink {
  isConnectedAnywhere(clusterId: string, playerId: string): boolean;
  reportAbsent(clusterId: string, playerId: string): boolean;
  /**
   * Optional cluster-coalesced read of unstamped open pool sessions
   * (`disconnected_at IS NULL`). When wired, parked anchor sweeps share one
   * DB read per Cluster window and skip players already confirmed stamped.
   */
  unstampedPoolSessions?(clusterId: string, playerIds: string[]): Promise<Map<string, string>>;
  /**
   * CONNECTED ONLY AT THE ANCHOR IS BOUNDED (2026-12-18). The parked anchor's
   * look at one seated player it sees connected: the registry decides whether
   * they are anchor-only (LightningRegistry.isPlayerAnchorOnly), keeps the
   * grace clock (LightningAnchorOnlyClock) and answers whether a report is
   * due. Optional: an unwired port times nobody.
   */
  observeAnchorOnly?(clusterId: string, playerId: string): boolean;
  /** The stretch is over (see LightningRegistry.clearAnchorOnlyPlayer). */
  clearAnchorOnly?(clusterId: string, playerId: string, onlyIfNoLongerAnchorOnly: boolean): void;
  /** A platform freeze was observed: every anchor-only clock starts over. */
  restartAnchorOnlyClocks?(): void;
  /** Report a due anchor-only player `disconnected`; answers whether it did. */
  reportAnchorOnlyOverdue?(clusterId: string, playerId: string): boolean;
}

let absenceSink: LightningAnchorAbsenceSink | null = null;

/** Boot wiring (GameServer); null unwires (shutdown, tests). */
export function setLightningAnchorAbsenceSink(next: LightningAnchorAbsenceSink | null): void {
  absenceSink = next;
}

/** Fail-closed: unwired, bad id, or throwing sink answers true (connected). */
export function isLightningPlayerConnectedAnywhere(clusterId: string, playerId: string): boolean {
  if (!absenceSink || !isUuid(clusterId) || !isUuid(playerId)) return true;
  try {
    return absenceSink.isConnectedAnywhere(clusterId, playerId) !== false;
  } catch {
    return true;
  }
}

/** Reports absence through the presence reporter. Never throws; fail-closed false. */
export function reportLightningAnchorPlayerAbsent(clusterId: string, playerId: string): boolean {
  if (!absenceSink || !isUuid(clusterId) || !isUuid(playerId)) return false;
  try {
    return absenceSink.reportAbsent(clusterId, playerId) === true;
  } catch {
    return false;
  }
}

/**
 * Returns a cluster-coalesced lookup promise when wired on the absence sink,
 * or `null` when callers should fall back to the direct reader.
 */
export function readCoalescedUnstampedLightningPoolSessions(
  clusterId: string,
  playerIds: string[]
): Promise<Map<string, string>> | null {
  if (!absenceSink?.unstampedPoolSessions || !isUuid(clusterId)) return null;
  return absenceSink.unstampedPoolSessions(clusterId, playerIds);
}

/**
 * The parked anchor sees this seated player connected here. Answers whether
 * their anchor-only stretch has lasted the grace and is due a report.
 * Fail-closed: unwired, bad id, or a throwing sink answers false (nobody due).
 */
export function observeLightningAnchorOnlyPlayer(clusterId: string, playerId: string): boolean {
  if (!absenceSink?.observeAnchorOnly || !isUuid(clusterId) || !isUuid(playerId)) return false;
  try {
    return absenceSink.observeAnchorOnly(clusterId, playerId) === true;
  } catch {
    return false;
  }
}

/**
 * The anchor-only stretch of this player is over. With
 * `onlyIfNoLongerAnchorOnly`, only when no anchor engine sees them anchor-only
 * any more (an anchor that does not itself see the player connected asks this
 * way). Never throws.
 */
export function clearLightningAnchorOnlyPlayer(
  clusterId: string,
  playerId: string,
  onlyIfNoLongerAnchorOnly = false
): void {
  if (!absenceSink?.clearAnchorOnly || !isUuid(clusterId) || !isUuid(playerId)) return;
  try {
    absenceSink.clearAnchorOnly(clusterId, playerId, onlyIfNoLongerAnchorOnly);
  } catch {
    /* a port must never take a parked pass down */
  }
}

/** A platform freeze was observed: every anchor-only clock starts over. Never throws. */
export function restartLightningAnchorOnlyClocks(): void {
  try {
    absenceSink?.restartAnchorOnlyClocks?.();
  } catch {
    /* a port must never take a parked pass down */
  }
}

/** Reports a due anchor-only player through the presence reporter. Fail-closed false. */
export function reportLightningAnchorOnlyPlayerOverdue(
  clusterId: string,
  playerId: string
): boolean {
  if (!absenceSink?.reportAnchorOnlyOverdue || !isUuid(clusterId) || !isUuid(playerId))
    return false;
  try {
    return absenceSink.reportAnchorOnlyOverdue(clusterId, playerId) === true;
  } catch {
    return false;
  }
}

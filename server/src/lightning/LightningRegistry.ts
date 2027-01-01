import {
  flushOpponentHudPlayers,
  warmOpponentRecordPlayers,
} from '../services/OpponentHudStore.js';
import type { LightningObserverProjection } from './LightningObserverProjection.js';
/**
 * ═══════════════════════════════════════════════════════════════════════════
 *  WHERE THIS PROCESS'S LIGHTNING HANDS LIVE (Lightning Phase 6, 2026-09-27)
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * Two maps and a door:
 *
 *   - every LightningHandHost this process is dealing, by instance id, and
 *     by the ROOM (pool_session_id) of each player still shown its hand - the
 *     room a client subscribes to and posts actions against. An instance id
 *     never leaves this file towards a client;
 *   - every room a caller was admitted to through fn_lightning_hand_view_access
 *     (the room is the caller's own pool session), with its live socket count,
 *     which is the presence the matcher's p_disconnected feed reads for
 *     players who watch Lightning from their room rather than an anchor table;
 *   - the door: `authorize` for a WebSocket SUBSCRIBE to a pool_session_id,
 *     `actionEngineFor` for POST /action against one.
 *
 * LightningHosting ties the worker to it: it builds a host for each formed
 * hand, registers it, wakes the worker when a player is freed, and on
 * leadership or worker loss abandons every hand that has not reached
 * settlement (the instance is voided; no chip has moved).
 */
import { supabase } from '../services/supabase/client.js';
import { lightningBlindOffPlayers } from '../services/supabase/cashSessions.js';
import { lightningUnstampedPoolSessions } from '../services/supabase/lightningAnchor.js';
import type { TableConnectionAccess } from '../services/TableConnectionAccess.js';
import {
  LightningPresence,
  type LightningDevicePlatform,
  type PresenceSource,
  type PresenceTableReport,
} from './LightningPresence.js';
import type {
  LightningPresenceReport,
  LightningPresenceReportOutcome,
} from './LightningPresenceReporter.js';
import { isUuid } from './LightningRpc.js';
import { LightningSeatProxy } from './LightningSeatProxy.js';
import { LightningAnchorOnlyClock } from './LightningAnchorOnlyClock.js';
import {
  LightningHandHost,
  LightningTimeBankLedger,
  type LightningFormedHand,
  type LightningHandHostDeps,
  type LightningHub,
  type LightningLease,
} from './LightningHandHost.js';
import { lightningPoolVpipJudge, type LightningPoolVpipJudge } from './LightningPoolVpipJudge.js';
import { lightningConsecutiveTimeouts } from './LightningConsecutiveTimeouts.js';
import type { LightningHandBackend } from './LightningHandBackend.js';
import type { LightningAutoRebuyReport } from './LightningAutoRebuy.js';
import type { LightningConfig } from './LightningConfig.js';
import { lightningMetrics, type LightningMetrics } from './LightningMetrics.js';
import {
  findCollusionConflicts,
  type LightningSeatIdentityMeta,
} from './LightningCollusionConstraint.js';

interface RoomInfo {
  userId: string;
  clusterId: string | null;
  sockets: number;
  /** The device class the room's latest socket reported (Lightning Phase 8). */
  platform?: LightningDevicePlatform | null;
  /** Transport public IP & device fingerprint for live player-agnostic collusion audit (cleared on last disconnect). */
  clientIp?: string | null;
  deviceFingerprint?: string | null;
  /**
   * The room owner's own client claimed the seat in this socket session (a
   * RENDER_ACK, an action, a pre-action or a time bank request through the
   * room). Cleared when the last socket closes. See isClientControlling.
   */
  clientClaimed?: boolean;
  /**
   * Counts the room's socket sessions: +1 each time its first socket arrives
   * (0 -> 1). A first frame remembers the session it was sent into, so an ack
   * from a later session is a resume, not a render (2026-10-23).
   */
  socketSession?: number;
  /**
   * True when the room's single live socket sent an explicit `POST /away`
   * beacon (`pagehide` / tab hidden) and has not yet resumed (`RESYNC`,
   * `RENDER_ACK`, client action/claim, or a new socket `connect`). Keeps RAM
   * presence symmetric with DB `disconnected_at` without relying on passive
   * background `PONG`.
   */
  away?: boolean;
  /**
   * Monotonic per-room presence/resume epoch incremented on `connect()`,
   * `disconnect()` (when the last socket closes), `renderAck()`,
   * `noteClientClaim()`, and `notifyRoomResumed()`. Fences async
   * `notifyRoomAway()` across `await this.roomOwner(roomId)` so a slow lookup
   * resolving after resume/reconnect never re-stamps `away` / `disconnected`.
   */
  awayGen?: number;
  /**
   * Latest client visibility sequence number confirmed on foreground resume
   * (`RESYNC`). Any `POST /away` with `visibilitySeq <= lastResumeSeq` is
   * rejected as stale even if HTTP auth delayed it behind the WS `RESYNC`.
   */
  lastResumeSeq?: number;
  /**
   * Latest client visibility sequence accepted on `POST /away`. Prevents an
   * out-of-order delayed `RESYNC` with an older sequence from clearing a newer
   * away transition.
   */
  lastAwaySeq?: number;
  /**
   * Server epoch ms of the latest foreground resume (`notifyRoomResumed` /
   * `connect`). Any `POST /away` received before this timestamp
   * (`requestReceivedAtMs < lastResumedAtMs`) is rejected as stale.
   */
  lastResumedAtMs?: number;
}

/**
 * LIGHTNING PHASE 8: ONE PLAYER, SEVERAL HANDS, ONE QUEUE OF DECISIONS.
 *
 * A player in several Clusters can owe a decision in more than one hand at
 * once. Each owed decision is announced to EVERY Lightning room the player
 * has open here (a private USER_EVENT), so whichever room they are looking
 * at can list it, and retracted the moment it is no longer owed (acted,
 * folded, timed out, the hand ended). Every clock value is the engine's:
 * `deadline_at` is this process's epoch ms and `time_remaining_ms` is
 * computed here at send time. The client orders by them and offers a tap;
 * it never moves the view by itself (CLAUDE.md 10.6).
 */
export type LightningDecisionUrgency = 'normal' | 'high' | 'critical';

/** At or under this, a decision is critical; at or under the next, high. */
export const LIGHTNING_DECISION_CRITICAL_MS = 5_000;
export const LIGHTNING_DECISION_HIGH_MS = 10_000;

export function lightningDecisionUrgency(remainingMs: number): LightningDecisionUrgency {
  if (remainingMs <= LIGHTNING_DECISION_CRITICAL_MS) return 'critical';
  if (remainingMs <= LIGHTNING_DECISION_HIGH_MS) return 'high';
  return 'normal';
}

/** One owed decision, as the host announces it. */
export interface LightningDecision {
  poolSessionId: string;
  handId: string;
  street: string;
  /** Engine epoch ms the decision's clock runs out (time bank included once it is burning). */
  deadlineAt: number;
}

/** How a frame reaches one player's sockets in one room (TableStateHub.sendToUser). */
export type LightningUserEventSink = (
  roomId: string,
  userId: string,
  payload: Record<string, unknown>
) => number;

export interface LightningRegistryDeps {
  /** fn_lightning_hand_view_access(p_pool_session_id, p_user_id). */
  viewAccess?(roomId: string, userId: string): Promise<boolean>;
  /** Close every socket on a room (EngineWebSocketServer.closeRoom); wired at boot. */
  closeRoom?(roomId: string, reason: string): void;
  /** The pool session's owner and Cluster (presence attribution). */
  roomOwner?(roomId: string): Promise<{ playerId: string; clusterId: string } | null>;
  /** `cash_games.cluster_mode` of a Cluster: why a room ended, for its close reason. */
  clusterMode?(clusterId: string): Promise<string | null>;
  /**
   * LIGHTNING PHASE 9: told on TRANSITIONS ONLY - a player's last socket in
   * their room dropped, or their first returned - so the database can keep
   * `disconnected_at` and reap an expired disconnect. Null (the default)
   * reports nothing; the boot wiring passes the real reporter.
   */
  presenceReport?: LightningPresenceReport | null;
  /**
   * The ANCHOR engines' presence reports (never the rooms'). A room's last
   * socket closing is an absence only if no anchor engine here still reports
   * the player CONNECTED: a horse's input device is its anchor engine's
   * heartbeat, so a browser that opened a horse's room and closed again
   * leaves a player who is still there (run 39315415767: the witness closed at
   * 20:05:12, the room reported a disconnect at 20:05:14 and the reaper exited
   * a heartbeating horse at 20:08:17). The same rule as matching and the boot
   * pass: connected anywhere wins, unknown is never proof of presence. Null
   * (the default) keeps the room as the only witness.
   *
   * BOUNDED SINCE 2026-12-18: an anchor socket that is NOT the device playing
   * the Lightning seat (a person's anchor-table socket) keeps the reaper's
   * clock off only for the anchor-only grace (LightningAnchorOnlyClock); after
   * that the player is reported disconnected like any other absence.
   */
  anchorPresence?: PresenceSource | null;
  /**
   * The anchor-only grace clock (one is made when absent; tests inject one
   * with their own grace and clock). In memory, per process, never persisted.
   */
  anchorOnlyClock?: LightningAnchorOnlyClock;
  /** Engine clock (injected for tests). */
  now?: () => number;
  /** LIGHTNING PHASE 12: where hand_to_first_render goes (the process metrics otherwise). */
  metrics?: LightningMetrics;
  /** Lightning pool VPIP judge whose session sample is cleared when an ended room closes. */
  vpipJudge?: Pick<LightningPoolVpipJudge, 'resetSession'>;
  /**
   * Cluster-scoped reader for open unstamped pool sessions (defaults to
   * `lightningUnstampedPoolSessions`). Injected for unit tests.
   */
  readUnstampedSessions?: (clusterId: string, playerIds?: string[]) => Promise<Map<string, string>>;
}

/** LIGHTNING PHASE 12: a first hand frame waiting for its room's RENDER_ACK. */
interface PendingRender {
  handId: string;
  userId: string;
  clusterId: string | null;
  sentAtMs: number;
  /**
   * The room's socket session when the first frame went out, or null when no
   * socket of the owner's was there to receive it (2026-10-23).
   */
  socketSession: number | null;
}

/** Why a RENDER_ACK closed a first frame without a hand_to_first_render sample. */
export type LightningRenderResume = 'before_subscribe' | 'resubscribed' | 'hidden';

/** A first frame unacknowledged this long is no sample (the room was not watching). */
export const LIGHTNING_RENDER_ACK_TTL_MS = 60_000;
/** Most first frames awaiting an ack at once (one per room; memory bound). */
export const LIGHTNING_RENDER_PENDING_MAX = 20_000;
/** Coalescing window for cluster-wide unstamped pool session reads (matches anchor sweep cadence). */
export const LIGHTNING_UNSTAMPED_COALESCE_TTL_MS = 15_000;
/** Bounded memory TTL for player IDs confirmed stamped disconnected by `fn_lightning_presence_report`. */
export const LIGHTNING_STAMPED_REMEMBER_TTL_MS = 60_000;

/** The close reason of a room whose player left (or was cashed out of) the pool. */
export const LIGHTNING_SESSION_ENDED_REASON = 'Your Lightning Session Has Ended';
/**
 * The close reason of a room whose Cluster went back to MUST MOVE (Lightning
 * Phase 7): the pool is gone, and the player's seat is at their own table.
 */
export const LIGHTNING_HAS_ENDED_REASON = 'Lightning Has Ended';

export async function lightningClusterMode(clusterId: string): Promise<string | null> {
  const { data, error } = await supabase
    .from('cash_games')
    .select('cluster_mode')
    .eq('id', clusterId)
    .maybeSingle();
  if (error) throw new Error(`cash_games cluster_mode read failed: ${error.message}`);
  const mode = (data as { cluster_mode?: unknown } | null)?.cluster_mode;
  return typeof mode === 'string' ? mode : null;
}

const REFUSED: TableConnectionAccess = {
  allowed: false,
  reason: 'table_not_found',
  clubId: null,
  banned: false,
  ipRestricted: false,
};

export async function lightningHandViewAccess(roomId: string, userId: string): Promise<boolean> {
  const { data, error } = await supabase.rpc('fn_lightning_hand_view_access', {
    p_pool_session_id: roomId,
    p_user_id: userId,
  });
  if (error) throw new Error(`fn_lightning_hand_view_access failed: ${error.message}`);
  return data === true;
}

export async function lightningRoomOwner(
  roomId: string
): Promise<{ playerId: string; clusterId: string } | null> {
  const { data } = await supabase
    .from('lightning_pool_session')
    .select('player_id, cluster_id')
    .eq('id', roomId)
    .maybeSingle();
  const row = data as { player_id?: unknown; cluster_id?: unknown } | null;
  return row && isUuid(row.player_id) && isUuid(row.cluster_id)
    ? { playerId: row.player_id, clusterId: row.cluster_id }
    : null;
}

export class LightningRegistry {
  private readonly hosts = new Map<string, LightningHandHost>();
  private readonly hostByRoom = new Map<string, LightningHandHost>();
  private readonly rooms = new Map<string, RoomInfo>();
  private readonly proxies = new Map<string, LightningSeatProxy>();
  private readonly viewAccess: (roomId: string, userId: string) => Promise<boolean>;
  private readonly roomOwner: (
    roomId: string
  ) => Promise<{ playerId: string; clusterId: string } | null>;
  private closeRoom: ((roomId: string, reason: string) => void) | null;
  private pruneRoomSink: ((roomId: string) => void) | null = null;
  private timeBankEvictor: ((clusterId: string, userId: string) => void) | null = null;
  private readonly presenceReport: LightningPresenceReport | null;
  private readonly anchorPresence: LightningPresence | null;
  private sweeping: Promise<number> | null = null;
  private readonly clusterMode: (clusterId: string) => Promise<string | null>;
  /** userId -> handId -> the decision owed there (Lightning Phase 8). */
  private readonly decisions = new Map<string, Map<string, LightningDecision>>();
  private userEventSink: LightningUserEventSink | null = null;
  private readonly clock: () => number;
  /** LIGHTNING PHASE 12: room -> the first frame of its current hand, until acked. */
  private readonly renderPending = new Map<string, PendingRender>();
  private readonly metrics: LightningMetrics;
  /** LIGHTNING PHASE 12: a room's first socket arrived (admission wake). */
  private arrivalListener: ((clusterId: string) => void) | null = null;
  /** LIGHTNING PHASE 13: Cluster -> what its rooms are told about its hold. */
  private readonly clusterStatuses = new Map<string, 'ending' | 'paused'>();
  private readonly vpipJudge: Pick<LightningPoolVpipJudge, 'resetSession'>;
  /**
   * Cluster-scoped players confirmed stamped `disconnected_at` by
   * `fn_lightning_presence_report` (clusterId -> playerId -> stampedAtMs).
   * Cleared immediately on reconnect, room re-entry, session close, or new
   * disconnect transition, and bounded by LIGHTNING_STAMPED_REMEMBER_TTL_MS.
   */
  private readonly stampedDisconnected = new Map<string, Map<string, number>>();
  /** Cluster-scoped in-flight dedupe & bounded TTL cache for unstamped pool session reads. */
  private readonly unstampedInFlight = new Map<string, Promise<Map<string, string>>>();
  private readonly unstampedCache = new Map<
    string,
    { atMs: number; sessions: Map<string, string> }
  >();
  private readonly unstampedInvalidationGen = new Map<string, number>();
  private readonly readUnstampedSessions: (
    clusterId: string,
    playerIds?: string[]
  ) => Promise<Map<string, string>>;
  /** How long each player has been connected only at their anchor (2026-12-18). */
  private readonly anchorOnlyClock: LightningAnchorOnlyClock;

  constructor(deps: LightningRegistryDeps = {}) {
    this.viewAccess = deps.viewAccess ?? lightningHandViewAccess;
    this.roomOwner = deps.roomOwner ?? lightningRoomOwner;
    this.clusterMode = deps.clusterMode ?? lightningClusterMode;
    this.closeRoom = deps.closeRoom ?? null;
    this.presenceReport = deps.presenceReport ?? null;
    this.anchorPresence = deps.anchorPresence ? new LightningPresence(deps.anchorPresence) : null;
    this.clock = deps.now ?? Date.now;
    this.metrics = deps.metrics ?? lightningMetrics;
    this.vpipJudge = deps.vpipJudge ?? lightningPoolVpipJudge;
    this.readUnstampedSessions = deps.readUnstampedSessions ?? lightningUnstampedPoolSessions;
    this.anchorOnlyClock =
      deps.anchorOnlyClock ?? new LightningAnchorOnlyClock(undefined, () => this.clock());
    this.presenceReport?.setOnReported?.((outcome) => this.notePresenceReportOutcome(outcome));
  }

  /**
   * Boot wiring (Lightning Phase 12): told when a room's FIRST socket arrives
   * with a known Cluster - a player joining, or back - so that Cluster's
   * worker runs its next pass soon instead of a pass interval later.
   */
  setArrivalListener(listener: ((clusterId: string) => void) | null): void {
    this.arrivalListener = listener;
  }

  // ─── LIGHTNING PHASE 12: HAND CREATION -> FIRST CLIENT RENDER ───────────

  /**
   * A host sent this room its hand's first frame at `atMs` (engine clock).
   * One entry per room: the next hand in the room replaces an unacked one.
   */
  noteFirstFrame(roomId: string, userId: string, handId: string, atMs: number): void {
    if (!isUuid(roomId) || !isUuid(handId)) return;
    this.renderPending.delete(roomId);
    const info = this.rooms.get(roomId);
    this.renderPending.set(roomId, {
      handId,
      userId,
      clusterId: info?.clusterId ?? this.hostByRoom.get(roomId)?.clusterId ?? null,
      sentAtMs: atMs,
      socketSession:
        info && info.userId === userId && info.sockets > 0 ? (info.socketSession ?? 0) : null,
    });
    if (this.renderPending.size > LIGHTNING_RENDER_PENDING_MAX) {
      for (const [room, p] of this.renderPending) {
        if (
          this.renderPending.size <= LIGHTNING_RENDER_PENDING_MAX &&
          atMs - p.sentAtMs < LIGHTNING_RENDER_ACK_TTL_MS
        )
          break;
        this.renderPending.delete(room);
      }
    }
  }

  /**
   * The room's socket says it rendered this hand (RENDER_ACK). Only the
   * room's owner can close it, only once, only for the hand that room was
   * sent, and only inside the TTL. The leg is the ENGINE's clock from the
   * first frame to now: the client's timestamps are never used. The frame
   * carries a hand id and nothing else of the hand.
   *
   * RESUME, NOT RENDER (2026-10-23). The leg measures a hand reaching a screen
   * that was already watching. A first frame sent while the room had no socket
   * of its owner's (the page was still loading, or away), acked from a later
   * socket session, or painted only once a hidden tab came back (`resumed`,
   * the client's own flag) is closed as a resume: it still claims the seat,
   * it is counted, and it is not a hand_to_first_render sample. Measured: the
   * pilot breaches of 2026-10-23 (13067, 30634, 51597, 15774, 3130, 20537 ms)
   * were each a workload's first ack after its page load, for a hand formed
   * 3 to 52 s before the page's socket subscribed.
   */
  renderAck(roomId: string, userId: string, handId: unknown, resumed = false): boolean {
    // The owner's client rendering its hand is a control claim, whatever the
    // latency leg below makes of it.
    this.noteClientClaim(roomId, userId);
    const p = this.renderPending.get(roomId);
    if (!p || typeof handId !== 'string' || p.handId !== handId || p.userId !== userId)
      return false;
    this.renderPending.delete(roomId);
    const ms = this.clock() - p.sentAtMs;
    if (ms < 0 || ms > LIGHTNING_RENDER_ACK_TTL_MS) return false;
    const now = this.rooms.get(roomId)?.socketSession ?? 0;
    const resume: LightningRenderResume | null =
      p.socketSession === null
        ? 'before_subscribe'
        : p.socketSession !== now
          ? 'resubscribed'
          : resumed === true
            ? 'hidden'
            : null;
    if (resume) {
      this.metrics.recordRenderResume(resume);
      return false;
    }
    this.metrics.observeLatency('hand_to_first_render', ms, p.clusterId);
    return true;
  }

  /** First frames still waiting for an ack (memory bound checks). */
  get pendingRenderAcks(): number {
    return this.renderPending.size;
  }

  /** Rooms and hosts held (memory bound checks). */
  get sizes(): {
    rooms: number;
    hosts: number;
    hostByRoom: number;
    proxies: number;
    decisions: number;
  } {
    return {
      rooms: this.rooms.size,
      hosts: this.hosts.size,
      hostByRoom: this.hostByRoom.size,
      proxies: this.proxies.size,
      decisions: this.decisions.size,
    };
  }

  /** Boot wiring: how a private frame reaches a player's sockets in a room. */
  setUserEventSink(sink: LightningUserEventSink): void {
    this.userEventSink = sink;
  }

  /** Boot wiring: the transport that can close a room's sockets. */
  setRoomCloser(close: (roomId: string, reason: string) => void): void {
    this.closeRoom = close;
  }

  /** Boot wiring: reclaim TableStateHub state when a Lightning room is pruned/closed. */
  setRoomPruner(prune: ((roomId: string) => void) | null): void {
    this.pruneRoomSink = prune;
  }

  /** Boot wiring: evict a player's per-cluster time bank entry once their pool session ends. */
  setTimeBankEvictor(evict: ((clusterId: string, userId: string) => void) | null): void {
    this.timeBankEvictor = evict;
  }

  // ─── HOSTS ──────────────────────────────────────────────────────────────

  register(host: LightningHandHost): void {
    this.hosts.set(host.instanceId, host);
    for (const playerId of host.participantIds()) {
      const room = host.roomOf(playerId);
      if (!room) continue;
      this.hostByRoom.set(room, host);
      const info = this.rooms.get(room);
      if (info) info.clusterId = info.clusterId ?? host.clusterId;
      else this.rooms.set(room, { userId: playerId, clusterId: host.clusterId, sockets: 0 });
      this.clearStampedPlayer(host.clusterId, playerId);
    }
  }

  unregister(host: LightningHandHost): void {
    if (this.hosts.get(host.instanceId) === host) this.hosts.delete(host.instanceId);
    for (const [room, h] of [...this.hostByRoom]) {
      if (h !== host) continue;
      this.hostByRoom.delete(room);
      this.pruneRoom(room);
      // A room still holding sockets and not moving to a new hand may be a
      // pool session that just ended: ask, and close it if so.
      if (this.rooms.get(room)?.sockets) void this.checkEndedRoom(room).catch(() => undefined);
    }
  }

  /** A freed player's room now belongs to no hand of this host. */
  releaseRoom(host: LightningHandHost, playerId: string): void {
    const room = host.roomOf(playerId);
    if (room && this.hostByRoom.get(room) === host) {
      this.hostByRoom.delete(room);
      this.pruneRoom(room);
    }
  }

  hasInstance(instanceId: string): boolean {
    return this.hosts.has(instanceId);
  }

  hostForRoom(roomId: string): LightningHandHost | undefined {
    return this.hostByRoom.get(roomId);
  }

  hostsOf(clusterId: string): LightningHandHost[] {
    return [...this.hosts.values()].filter((h) => h.clusterId === clusterId);
  }

  activeHosts(): number {
    return this.hosts.size;
  }

  /**
   * Read-only identification of horses seated with chips in live Lightning
   * hands currently registered on this process (CLAUDE.md 10.5: counts,
   * decides nothing, zero side effects, never throws). Keyed by active room
   * (`poolSessionId`) so a fast-folded horse finishing one host and entering
   * another is never counted twice.
   */
  seatedHorseEntries(): Array<{ clusterId: string; playerId: string; poolSessionId: string }> {
    const out: Array<{ clusterId: string; playerId: string; poolSessionId: string }> = [];
    const seenRooms = new Set<string>();
    for (const [roomId, host] of this.hostByRoom) {
      if (seenRooms.has(roomId)) continue;
      try {
        for (const p of host.seatedHorseParticipants()) {
          if (p.poolSessionId !== roomId) continue;
          seenRooms.add(roomId);
          out.push({ clusterId: host.clusterId, playerId: p.playerId, poolSessionId: roomId });
          break;
        }
      } catch {
        /* one host's bad state never hides the rest of the pool */
      }
    }
    return out;
  }

  // ─── ROOMS ──────────────────────────────────────────────────────────────

  /** A pool_session_id this process knows: a live hand, or an admitted caller. */
  isRoom(roomId: string): boolean {
    return this.rooms.has(roomId) || this.hostByRoom.has(roomId);
  }

  /**
   * The connection verdict for a pool_session_id. Called only after the
   * physical table check answered table_not_found, so no real table pays for
   * it. Fails closed: a check that cannot run is check_failed (the client
   * retries), and anything but the owner is table_not_found.
   */
  async authorize(roomId: string, userId: string): Promise<TableConnectionAccess> {
    if (!isUuid(roomId) || !isUuid(userId)) return REFUSED;
    // FIRST-HAND PATH (Lightning Phase 12): a room this process has not seen
    // asks the access door and the owner row together - one round trip, not
    // two. The owner row is attribution only and is used only when admitted.
    const ownerP = this.rooms.has(roomId) ? null : this.roomOwner(roomId);
    ownerP?.catch(() => undefined);
    let ok: boolean;
    try {
      ok = await this.viewAccess(roomId, userId);
    } catch {
      return { ...REFUSED, reason: 'check_failed' };
    }
    if (!ok) {
      // An ended pool session is no room any more: refused as not found, the
      // answer the client treats as 4404, and forgotten here.
      if (!this.hostByRoom.has(roomId)) {
        const endedOwner = this.rooms.get(roomId)?.userId;
        this.rooms.delete(roomId);
        this.proxies.delete(roomId);
        if (endedOwner) flushOpponentHudPlayers([endedOwner]);
      }
      return REFUSED;
    }
    if (!this.rooms.has(roomId)) {
      let clusterId: string | null = null;
      try {
        const owner = await (ownerP ?? this.roomOwner(roomId));
        if (owner && owner.playerId === userId) clusterId = owner.clusterId;
      } catch {
        /* presence attribution only; the hand host fills it in on its first hand */
      }
      if (!this.rooms.has(roomId)) this.rooms.set(roomId, { userId, clusterId, sockets: 0 });
    }
    this.clearStampedPlayer(this.rooms.get(roomId)?.clusterId ?? null, userId);
    // THE ONE OPPONENT RECORD (opponentRecordIsOnePerPlayer): his record loads when he enters the pool, before his
    // first Lightning hand is formed (nothing while the option is off).
    warmOpponentRecordPlayers([userId], 'lightning');
    // Its own pool session: a seated player's view, of their own room.
    return { allowed: true, reason: 'seated', clubId: null, banned: false, ipRestricted: false };
  }

  connect(
    roomId: string,
    userId: string,
    platform: LightningDevicePlatform | null = null,
    meta?: { clientIp?: string | null; deviceFingerprint?: string | null }
  ): void {
    const info = this.rooms.get(roomId);
    if (!info || info.userId !== userId) return;
    const controlledBefore = this.isClientControlling(userId, roomId);
    const wasAway = info.away === true;
    info.awayGen = (info.awayGen ?? 0) + 1;
    info.lastResumedAtMs = Math.max(info.lastResumedAtMs ?? 0, this.clock());
    info.away = false;
    info.sockets++;
    if (info.sockets === 1) {
      info.socketSession = (info.socketSession ?? 0) + 1;
      // Reset per-tab visibility sequence watermarks for the fresh socket
      // session (page reload / tab reopen starts a new client seq at 1), while
      // keeping monotonic lastResumedAtMs to fence pre-reload HTTP POST /away.
      info.lastResumeSeq = undefined;
      info.lastAwaySeq = undefined;
    }
    if (platform) info.platform = platform;
    if (meta?.clientIp !== undefined) info.clientIp = meta.clientIp;
    if (meta?.deviceFingerprint !== undefined) info.deviceFingerprint = meta.deviceFingerprint;
    this.hostByRoom.get(roomId)?.notePresence(userId, true);
    if (!controlledBefore && this.isClientControlling(userId, roomId))
      this.hostByRoom.get(roomId)?.noteClientControl(userId);
    // FIRST socket back (or returning from explicit `POST /away`): a transition,
    // told once (Lightning Phase 9). A second non-away socket in the same room
    // changes nothing the database should hear.
    if ((info.sockets === 1 || wasAway) && info.clusterId) {
      this.clearStampedPlayer(info.clusterId, userId);
      this.reportPresence('reconnected', info.clusterId, userId);
      // LIGHTNING PHASE 12: a player arrived in the pool - admission wake.
      try {
        this.arrivalListener?.(info.clusterId);
      } catch {
        /* a listener must never take the registry down */
      }
    } else if ((info.sockets === 1 || wasAway) && !info.clusterId) {
      this.clearStampedPlayer(null, userId);
      this.learnRoomCluster(roomId, info);
    }
  }

  /**
   * A ROOM WITH A SOCKET ALWAYS LEARNS ITS CLUSTER (2026-10-26). Matching now
   * counts a player present only through their room (LightningPresence:
   * "present in the room"), and a room reports presence only once its Cluster
   * is known. `authorize` learns it from the owner row; when that one read
   * failed, the room used to learn it from its first hand - which a player
   * withheld for want of presence would never be dealt. So a socket arriving
   * in such a room asks again, once per socket session, and the arrival is
   * then reported exactly as a socket arriving in a known room is.
   */
  private learnRoomCluster(roomId: string, info: RoomInfo): void {
    const session = info.socketSession;
    let owner: Promise<{ playerId: string; clusterId: string } | null>;
    try {
      owner = this.roomOwner(roomId);
    } catch {
      return;
    }
    void owner
      .then((o) => {
        if (this.rooms.get(roomId) !== info || info.clusterId || info.socketSession !== session)
          return;
        if (!o || o.playerId !== info.userId || !isUuid(o.clusterId)) return;
        info.clusterId = o.clusterId;
        if (info.sockets === 0 || info.away === true) return;
        this.clearStampedPlayer(o.clusterId, info.userId);
        this.reportPresence('reconnected', o.clusterId, info.userId);
        try {
          this.arrivalListener?.(o.clusterId);
        } catch {
          /* a listener must never take the registry down */
        }
      })
      .catch(() => undefined /* still unknown: the next socket session asks again */);
  }

  disconnect(roomId: string, userId: string, opts?: { lastSocket?: boolean }): void {
    const info = this.rooms.get(roomId);
    if (!info || info.userId !== userId) return;
    const had = info.sockets;
    info.sockets = opts?.lastSocket === true ? 0 : Math.max(0, info.sockets - 1);
    if (had > 0) {
      info.lastResumeSeq = undefined;
      info.lastAwaySeq = undefined;
    }
    if (info.sockets === 0) {
      const wasControlling = info.clientClaimed === true && had > 0;
      info.awayGen = (info.awayGen ?? 0) + 1;
      info.away = false;
      info.clientClaimed = false;
      info.clientIp = null;
      info.deviceFingerprint = null;
      info.platform = null;
      this.hostByRoom.get(roomId)?.notePresence(userId, false);
      // After the ordinary disconnect handling: a horse seat its own client
      // was driving goes back to the brain.
      if (wasControlling) this.hostByRoom.get(roomId)?.noteClientReleased(userId);
      // LAST socket gone: the transition the DB reaper's clock starts on -
      // unless an anchor engine still has the player connected.
      if (had > 0 && info.clusterId) {
        this.clearStampedPlayer(info.clusterId, userId);
        if (!this.connectedAtAnchor(info.clusterId, userId))
          this.reportPresence('disconnected', info.clusterId, userId);
      }
      if (had > 0) flushOpponentHudPlayers([userId]);
    }
    this.pruneRoom(roomId);
  }

  /**
   * THE ENGINE'S HEARTBEAT IS A HORSE'S RETURNING SOCKET (2026-10-24).
   *
   * The anchor engine is the input device of a horse it drives (CLAUDE.md
   * 10.5 item 2). When its heartbeat for the seat is live and the horse's open
   * pool session (`roomId`) carries a disconnect stamp, the engine reports it
   * here, and the stamp is cleared through the SAME transition a returning
   * room socket reports (`connect` above): the presence reporter's
   * `reconnected`, then fn_lightning_presence_report. Before this the stamp
   * could only be cleared by a room socket, so the reaper exited four
   * heartbeating horses on 2026-10-24 (stamped 15:49:46, exited 15:52:50
   * 'disconnect_expired').
   *
   * Refused (false) for a seat the account's own client controls: that
   * client's room is the witness, and its own socket reports for it. The
   * engine calls this only for a horse it is heartbeating; a person is
   * cleared only by their own socket.
   */
  engineInputDeviceLive(clusterId: string, playerId: string, roomId: string): boolean {
    if (!isUuid(clusterId) || !isUuid(playerId) || !isUuid(roomId)) return false;
    if (this.isClientControlling(playerId, roomId)) return false;
    this.clearStampedPlayer(clusterId, playerId);
    this.reportPresence('reconnected', clusterId, playerId);
    return true;
  }

  /**
   * `POST /away` (`pagehide` / app-freeze beacon) for a Lightning room.
   *
   * Strictly checks room ownership against the JWT's `userId` (never a body
   * field). If this process does not recognize `roomId` as `userId`'s room,
   * returns `false` without side effects. Captures `awayGen` / socket state
   * before awaiting `roomOwner` so a concurrent resume or reconnect aborts
   * cleanly without stamping away. When owned by `userId` and no other active
   * socket remains for `(clusterId, userId)`, marks the room `away = true` and
   * triggers immediate Lightning disconnect reporting into `LightningPresenceReporter`.
   */
  async notifyRoomAway(
    roomId: string,
    userId: string,
    opts?: { requestReceivedAtMs?: number; visibilitySeq?: number }
  ): Promise<boolean> {
    if (!isUuid(roomId) || !isUuid(userId)) return false;
    const info = this.rooms.get(roomId);
    if (!info || info.userId !== userId) return false;
    const requestReceivedAtMs =
      typeof opts?.requestReceivedAtMs === 'number' && Number.isFinite(opts.requestReceivedAtMs)
        ? opts.requestReceivedAtMs
        : undefined;
    const visibilitySeq =
      typeof opts?.visibilitySeq === 'number' &&
      Number.isSafeInteger(opts.visibilitySeq) &&
      opts.visibilitySeq >= 0
        ? opts.visibilitySeq
        : undefined;
    const isStaleAway = (target: RoomInfo): boolean =>
      (visibilitySeq !== undefined &&
        target.lastResumeSeq !== undefined &&
        visibilitySeq <= target.lastResumeSeq) ||
      (requestReceivedAtMs !== undefined &&
        target.lastResumedAtMs !== undefined &&
        requestReceivedAtMs < target.lastResumedAtMs);
    if (isStaleAway(info)) return true;

    const startAwayGen = info.awayGen ?? 0;
    const startSocketSession = info.socketSession ?? 0;
    const startSockets = info.sockets;
    let clusterId = info.clusterId ?? this.hostByRoom.get(roomId)?.clusterId ?? null;
    if (!clusterId) {
      try {
        const owner = await this.roomOwner(roomId);
        if (owner && owner.playerId === userId && isUuid(owner.clusterId)) {
          clusterId = owner.clusterId;
          if (this.rooms.get(roomId) === info && !info.clusterId) {
            info.clusterId = owner.clusterId;
          }
        }
      } catch {
        /* fail-closed: cannot attribute cluster -> cannot stamp disconnected */
      }
    }
    // Abort if the player resumed, reconnected, acted, or opened a new socket
    // while `roomOwner` was awaiting, or if the away beacon predates a resume.
    if (
      this.rooms.get(roomId) !== info ||
      (info.awayGen ?? 0) !== startAwayGen ||
      (info.socketSession ?? 0) !== startSocketSession ||
      info.sockets > startSockets ||
      isStaleAway(info)
    ) {
      return true;
    }
    if (visibilitySeq !== undefined) {
      info.lastAwaySeq = Math.max(info.lastAwaySeq ?? -1, visibilitySeq);
    }
    if (!clusterId) return true;
    if (this.hasOtherActivePresence(clusterId, userId, roomId)) {
      // Mark this single-socket room away even while another room/anchor holds
      // presence, so if that sibling also hides or drops later this room does
      // not falsely look live. Never mark away when >1 socket shares this room.
      if (info.sockets === 1) {
        info.away = true;
        this.hostByRoom.get(roomId)?.notePresence(userId, false);
      }
      return true;
    }
    if (info.sockets > 0) {
      info.away = true;
      this.hostByRoom.get(roomId)?.notePresence(userId, false);
    }
    this.clearStampedPlayer(clusterId, userId);
    this.reportPresence('disconnected', clusterId, userId);
    return true;
  }

  /**
   * Symmetric foreground-resume transition for a Lightning room whose socket
   * stayed open across `POST /away` (`RESYNC` on `visibilitychange === 'visible'`
   * / `pageshow` / native resume, `RENDER_ACK`, or client action/claim — never
   * passive background `PONG`).
   *
   * Always bumps `awayGen`, advances `lastResumedAtMs` / `lastResumeSeq` for
   * the owned room to fence any in-flight or HTTP-delayed `notifyRoomAway()`.
   * When `info.away === true`, clears `away`, clears `stampedDisconnected` /
   * invalidates the cluster unstamped cache, emits `reconnected`, and wakes
   * `arrivalListener`.
   */
  notifyRoomResumed(roomId: string, userId: string, visibilitySeq?: number): boolean {
    if (!isUuid(roomId) || !isUuid(userId)) return false;
    const info = this.rooms.get(roomId);
    if (!info || info.userId !== userId) return false;
    const validSeq =
      typeof visibilitySeq === 'number' && Number.isSafeInteger(visibilitySeq) && visibilitySeq >= 0
        ? visibilitySeq
        : undefined;
    if (validSeq !== undefined && info.lastAwaySeq !== undefined && validSeq < info.lastAwaySeq) {
      return false;
    }
    info.awayGen = (info.awayGen ?? 0) + 1;
    info.lastResumedAtMs = Math.max(info.lastResumedAtMs ?? 0, this.clock());
    if (validSeq !== undefined) {
      info.lastResumeSeq = Math.max(info.lastResumeSeq ?? 0, validSeq);
    }
    if (info.away !== true) return false;
    const controlledBefore = this.isClientControlling(userId, roomId);
    info.away = false;
    if (info.sockets > 0) {
      this.hostByRoom.get(roomId)?.notePresence(userId, true);
      if (!controlledBefore && this.isClientControlling(userId, roomId)) {
        this.hostByRoom.get(roomId)?.noteClientControl(userId);
      }
    }
    const clusterId = info.clusterId ?? this.hostByRoom.get(roomId)?.clusterId ?? null;
    if (clusterId) {
      if (!info.clusterId) info.clusterId = clusterId;
      this.clearStampedPlayer(clusterId, userId);
      this.reportPresence('reconnected', clusterId, userId);
      try {
        this.arrivalListener?.(clusterId);
      } catch {
        /* a listener must never take the registry down */
      }
    } else {
      this.clearStampedPlayer(null, userId);
      if (info.sockets > 0) this.learnRoomCluster(roomId, info);
    }
    return true;
  }

  /**
   * True when `userId` has active presence in `clusterId` BEYOND a single
   * departing socket on `excludingRoomId`: a second socket on the same room,
   * any live non-away socket on another Lightning room in `clusterId` (or with
   * an unknown clusterId), or a live anchor engine connection (fail-closed on
   * anchor presence read failure).
   *
   * The anchor connection holds a departing room's disconnect off only for
   * the anchor-only grace when it is not the seat's device (2026-12-18, see
   * `isPlayerAnchorOnly`): the parked anchor pass then reports it.
   */
  private hasOtherActivePresence(
    clusterId: string,
    userId: string,
    excludingRoomId: string
  ): boolean {
    const leaving = this.rooms.get(excludingRoomId);
    if (leaving && leaving.userId === userId && leaving.sockets > 1) return true;
    for (const [room, info] of this.rooms) {
      if (room === excludingRoomId) continue;
      if (
        info.userId === userId &&
        info.sockets > 0 &&
        info.away !== true &&
        (info.clusterId === clusterId || info.clusterId === null)
      ) {
        return true;
      }
    }
    if (this.anchorPresence) {
      try {
        if (this.anchorPresence.snapshot(clusterId).connectedAnywhere.includes(userId)) {
          return true;
        }
      } catch {
        return true;
      }
    }
    return false;
  }

  /**
   * Records `fn_lightning_presence_report` outcomes so players whose open pool
   * sessions were just stamped `disconnected_at` skip redundant unstamped
   * lookups, and players whose stamps were cleared invalidate the cluster cache.
   */
  notePresenceReportOutcome(outcome: LightningPresenceReportOutcome): void {
    const { clusterId, disconnectedPlayerIds, reconnectedPlayerIds } = outcome;
    if (!isUuid(clusterId)) return;
    const now = this.clock();
    if (disconnectedPlayerIds.length > 0) {
      let clusterStamped = this.stampedDisconnected.get(clusterId);
      const cached = this.unstampedCache.get(clusterId);
      for (const playerId of disconnectedPlayerIds) {
        if (!isUuid(playerId)) continue;
        // The database holds the stamp: an anchor-only report that was heard
        // is never repeated for the same stretch (LightningAnchorOnlyClock).
        this.anchorOnlyClock.confirm(clusterId, playerId);
        // Skip stamping in memory if the player has already reconnected/resumed
        // anywhere in this Cluster while the RPC was in flight.
        if (this.isPlayerConnectedAnywhere(clusterId, playerId)) continue;
        if (!clusterStamped) {
          clusterStamped = new Map();
          this.stampedDisconnected.set(clusterId, clusterStamped);
        }
        clusterStamped.set(playerId, now);
        cached?.sessions.delete(playerId);
      }
    }
    if (reconnectedPlayerIds.length > 0) {
      const clusterStamped = this.stampedDisconnected.get(clusterId);
      for (const playerId of reconnectedPlayerIds) {
        clusterStamped?.delete(playerId);
        // DECISION (2026-12-18): the database just UN-stamped this player. If
        // they are still connected only at their anchor (a room socket that
        // came and went between two looks), a spent anchor-only stretch would
        // leave them unbounded again. So the stretch is forgotten here and
        // the next anchor-only observation starts a full new grace from that
        // moment: more time for the player, never a silent no-limit.
        if (isUuid(playerId)) this.anchorOnlyClock.clear(clusterId, playerId);
      }
      if (clusterStamped && clusterStamped.size === 0) {
        this.stampedDisconnected.delete(clusterId);
      }
      this.invalidateUnstampedCache(clusterId);
    }
  }

  private pruneStampedDisconnected(now: number, clusterId?: string): void {
    if (clusterId !== undefined) {
      const clusterStamped = this.stampedDisconnected.get(clusterId);
      if (!clusterStamped) return;
      for (const [pid, ts] of [...clusterStamped]) {
        if (now - ts >= LIGHTNING_STAMPED_REMEMBER_TTL_MS) {
          clusterStamped.delete(pid);
        }
      }
      if (clusterStamped.size === 0) {
        this.stampedDisconnected.delete(clusterId);
      }
      return;
    }
    for (const [cid, clusterStamped] of [...this.stampedDisconnected]) {
      for (const [pid, ts] of [...clusterStamped]) {
        if (now - ts >= LIGHTNING_STAMPED_REMEMBER_TTL_MS) {
          clusterStamped.delete(pid);
        }
      }
      if (clusterStamped.size === 0) {
        this.stampedDisconnected.delete(cid);
      }
    }
  }

  private invalidateUnstampedCache(clusterId: string): void {
    this.unstampedCache.delete(clusterId);
    this.unstampedInFlight.delete(clusterId);
    this.unstampedInvalidationGen.set(
      clusterId,
      (this.unstampedInvalidationGen.get(clusterId) ?? 0) + 1
    );
  }

  private clearStampedPlayer(clusterId: string | null | undefined, playerId: string): void {
    if (!isUuid(playerId)) return;
    if (clusterId && isUuid(clusterId)) {
      const clusterStamped = this.stampedDisconnected.get(clusterId);
      if (clusterStamped) {
        clusterStamped.delete(playerId);
        if (clusterStamped.size === 0) this.stampedDisconnected.delete(clusterId);
      }
      this.invalidateUnstampedCache(clusterId);
      return;
    }
    for (const [cid, clusterStamped] of [...this.stampedDisconnected]) {
      if (clusterStamped.delete(playerId)) {
        if (clusterStamped.size === 0) this.stampedDisconnected.delete(cid);
        this.invalidateUnstampedCache(cid);
      }
    }
  }

  /**
   * Cluster-coalesced lookup of unstamped open pool sessions (`disconnected_at IS NULL`)
   * for parked anchor sweeps:
   *   - skips players already confirmed stamped by a recent `fn_lightning_presence_report`;
   *   - deduplicates concurrent in-flight DB reads across all N parked anchor tables on the
   *     same Cluster;
   *   - serves subsequent sweeps within `LIGHTNING_UNSTAMPED_COALESCE_TTL_MS` from the
   *     cluster snapshot (cleared immediately on reconnect / room lifecycle change);
   *   - NEVER caches RPC/DB errors (failures reject cleanly so the next sweep retries).
   */
  async unstampedPoolSessions(
    clusterId: string,
    playerIds: string[]
  ): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    if (!isUuid(clusterId)) return out;
    const now = this.clock();
    this.pruneStampedDisconnected(now, clusterId);
    const clusterStamped = this.stampedDisconnected.get(clusterId);
    const wanted: string[] = [];
    const seen = new Set<string>();
    for (const playerId of playerIds) {
      if (!isUuid(playerId) || seen.has(playerId)) continue;
      seen.add(playerId);
      const stampedAt = clusterStamped?.get(playerId);
      if (stampedAt !== undefined && now - stampedAt < LIGHTNING_STAMPED_REMEMBER_TTL_MS) {
        continue;
      }
      wanted.push(playerId);
    }
    if (wanted.length === 0) return out;

    const cached = this.unstampedCache.get(clusterId);
    let snapshot: Map<string, string>;
    if (cached && now - cached.atMs < LIGHTNING_UNSTAMPED_COALESCE_TTL_MS) {
      snapshot = cached.sessions;
    } else {
      let pending = this.unstampedInFlight.get(clusterId);
      if (!pending) {
        const fetchAt = now;
        const gen = this.unstampedInvalidationGen.get(clusterId) ?? 0;
        pending = this.readUnstampedSessions(clusterId)
          .then((rows) => {
            const copy = new Map(rows);
            const doneAt = this.clock();
            this.pruneStampedDisconnected(doneAt, clusterId);
            const stampedNow = this.stampedDisconnected.get(clusterId);
            if (stampedNow) {
              for (const [pid, ts] of stampedNow) {
                if (doneAt - ts < LIGHTNING_STAMPED_REMEMBER_TTL_MS) copy.delete(pid);
              }
            }
            if (
              this.unstampedInFlight.get(clusterId) === pending &&
              (this.unstampedInvalidationGen.get(clusterId) ?? 0) === gen
            ) {
              this.unstampedCache.set(clusterId, { atMs: fetchAt, sessions: copy });
            }
            return copy;
          })
          .finally(() => {
            if (this.unstampedInFlight.get(clusterId) === pending) {
              this.unstampedInFlight.delete(clusterId);
            }
          });
        this.unstampedInFlight.set(clusterId, pending);
      }
      snapshot = await pending;
    }

    for (const playerId of wanted) {
      const sessionId = snapshot.get(playerId);
      if (sessionId) out.set(playerId, sessionId);
    }
    return out;
  }

  /**
   * True when this process sees the player connected anywhere in `clusterId`:
   * a live Lightning room socket OR an anchor engine reporting them connected
   * (`connectedAnywhere`). Fails closed (`true`) when anchor presence throws
   * or an id is invalid, so an unreadable presence source never stamps anyone
   * disconnected. Used by parked anchors so active room/anchor players never
   * trigger an unstamped-session database read (2026-12-12).
   *
   * "Connected anywhere" is not "present where the hand is played": a player
   * for whom this is true only through an anchor socket that is not their
   * seat's device is timed by the anchor-only clock (2026-12-18) and reported
   * after its grace, so this answer no longer holds the reaper off for ever.
   */
  isPlayerConnectedAnywhere(clusterId: string, playerId: string): boolean {
    if (!isUuid(clusterId) || !isUuid(playerId)) return true;
    for (const info of this.rooms.values()) {
      if (
        info.userId === playerId &&
        info.sockets > 0 &&
        info.away !== true &&
        (info.clusterId === clusterId || info.clusterId === null)
      ) {
        return true;
      }
    }
    if (this.anchorPresence) {
      try {
        if (this.anchorPresence.snapshot(clusterId).connectedAnywhere.includes(playerId)) {
          return true;
        }
      } catch {
        return true;
      }
    }
    return false;
  }

  /**
   * AN ABSENT ANCHOR SEAT WITH NO LIVE SOCKET IS REPORTED DISCONNECTED (2026-12-12).
   *
   * `disconnect()` fires only when a Lightning room's last socket drops `1 -> 0`
   * (and suppresses even that while an anchor socket is live). A player who
   * converted from MUST MOVE without opening their room (solrac719, 114.5 min
   * unstamped on 2026-12-12), bought in and closed before subscribing, dropped
   * their room while still on their anchor and then dropped the anchor, or hit
   * a transient RPC failure never fired `disconnect()`.
   *
   * Symmetric with `engineInputDeviceLive`: refuses (false) whenever the player
   * holds a live room socket OR any anchor engine here reports them connected
   * (or anchor presence fails to read - fail-closed). Otherwise reports
   * `disconnected` through the SAME presence reporter a closing room socket uses.
   *
   * A player this refuses because an anchor engine still sees them connected
   * is not left without a limit: when that anchor socket is not their seat's
   * device, `reportAnchorOnlyPlayerOverdue` reports them once the anchor-only
   * grace has run (2026-12-18).
   */
  engineAnchorPlayerAbsent(clusterId: string, playerId: string): boolean {
    if (!isUuid(clusterId) || !isUuid(playerId)) return false;
    if (this.isPlayerConnectedAnywhere(clusterId, playerId)) return false;
    this.reportPresence('disconnected', clusterId, playerId);
    return true;
  }

  /** A live, non-away socket of this player in a Lightning room of this Cluster (or one not yet attributed). */
  private hasLiveRoomSocket(clusterId: string, playerId: string): boolean {
    for (const info of this.rooms.values()) {
      if (
        info.userId === playerId &&
        info.sockets > 0 &&
        info.away !== true &&
        (info.clusterId === clusterId || info.clusterId === null)
      ) {
        return true;
      }
    }
    return false;
  }

  /**
   * ═════════════════════════════════════════════════════════════════════════
   *  CONNECTED ONLY AT THE ANCHOR IS BOUNDED BY THE FIVE-MINUTE RULE (2026-12-18)
   * ═════════════════════════════════════════════════════════════════════════
   *
   * The door above (`hasOtherActivePresence`, `isPlayerConnectedAnywhere`,
   * `engineAnchorPlayerAbsent`, `connectedAtAnchor`) never reports a player
   * disconnected while an anchor engine sees them connected. For a person
   * whose anchor socket is NOT the device that plays their Lightning seat that
   * had no limit: withheld from every deal by matching, and never put on the
   * reaper's clock (46 minutes and 0 hands on 2026-12-17). These four methods
   * are the bound. The parked anchor pass drives them
   * (ServerTableEngineDealing.reportLightningPlayersConnectedOnlyAtTheirAnchor).
   *
   * Is this player, right now, positively seen connected ONLY away from the
   * device that plays their Lightning seat: named in the anchor engines'
   * `anchorOnly` (a connected non-input-device observation, the seat's own
   * device not connected, not quarantined) AND holding no live room socket
   * here. One rule for every player (CLAUDE.md 10.5): no identity is read; a
   * player whose input device is the anchor engine is connected on their own
   * device and is never in `anchorOnly`. Fails closed (false): no anchor
   * source, a bad id, or a presence read that throws starts nobody's clock
   * and stamps nobody. A player nobody observes is unknown, never anchor-only.
   */
  isPlayerAnchorOnly(clusterId: string, playerId: string): boolean {
    if (!isUuid(clusterId) || !isUuid(playerId) || !this.anchorPresence) return false;
    if (this.hasLiveRoomSocket(clusterId, playerId)) return false;
    try {
      return this.anchorPresence.snapshot(clusterId).anchorOnly.includes(playerId);
    } catch {
      return false;
    }
  }

  /**
   * One look at a seated player by the parked anchor pass. Anchor-only: the
   * stretch starts or continues, and the answer says whether its report is
   * due. Anything else: the stretch is over, so the clock always measures one
   * continuous stretch.
   */
  observeAnchorOnlyPlayer(clusterId: string, playerId: string): boolean {
    if (!isUuid(clusterId) || !isUuid(playerId)) return false;
    if (!this.isPlayerAnchorOnly(clusterId, playerId)) {
      this.anchorOnlyClock.clear(clusterId, playerId);
      return false;
    }
    return this.anchorOnlyClock.observe(clusterId, playerId);
  }

  /**
   * The stretch is over for a reason the registry cannot see (the seat is on
   * another clock, the Cluster is not Lightning at that anchor). With
   * `onlyIfNoLongerAnchorOnly`, an anchor that does not itself see the player
   * connected ends the stretch only when no other anchor does either.
   */
  clearAnchorOnlyPlayer(
    clusterId: string,
    playerId: string,
    onlyIfNoLongerAnchorOnly = false
  ): void {
    if (!isUuid(clusterId) || !isUuid(playerId)) return;
    if (onlyIfNoLongerAnchorOnly && this.isPlayerAnchorOnly(clusterId, playerId)) return;
    this.anchorOnlyClock.clear(clusterId, playerId);
  }

  /**
   * A platform freeze was observed (CLAUDE.md 13 rules 4 and 5): every
   * anchor-only clock starts over. A deadline is thawed, not burned.
   */
  restartAnchorOnlyClocks(): void {
    this.anchorOnlyClock.restart();
  }

  /**
   * The parked anchor read an open, UNSTAMPED pool session for a player whose
   * anchor-only stretch is due. Re-checked here at report time, then reported
   * `disconnected` through the SAME presence reporter a closing room socket
   * uses, once per stretch. The database reaper applies its ordinary timeout
   * from the stamp; a room socket that arrives reports `reconnected` exactly
   * as it always has. Answers whether a report was made.
   */
  reportAnchorOnlyPlayerOverdue(clusterId: string, playerId: string): boolean {
    if (!isUuid(clusterId) || !isUuid(playerId)) return false;
    if (!this.isPlayerAnchorOnly(clusterId, playerId)) {
      this.anchorOnlyClock.clear(clusterId, playerId);
      return false;
    }
    if (!this.anchorOnlyClock.due(clusterId, playerId)) return false;
    this.anchorOnlyClock.markReported(clusterId, playerId);
    this.reportPresence('disconnected', clusterId, playerId, true);
    return true;
  }

  /** An anchor engine here reports this player CONNECTED in this Cluster. */
  private connectedAtAnchor(clusterId: string, userId: string): boolean {
    if (!this.anchorPresence) return false;
    try {
      // The presence door's view (connected anywhere), not matching's.
      return this.anchorPresence.snapshot(clusterId).connectedAnywhere.includes(userId);
    } catch {
      // A presence read that fails vouches for nobody: the room's absence stands.
      return false;
    }
  }

  private reportPresence(
    kind: 'disconnected' | 'reconnected',
    clusterId: string,
    userId: string,
    fromAnchorOnlyClock = false
  ): void {
    // Any other transition is a newer fact than an anchor-only stretch: a
    // reconnect un-stamps the player, and a disconnect from another witness
    // means they are no longer "connected only at the anchor". Either way the
    // stretch is over and the next anchor-only observation starts a new one.
    if (!fromAnchorOnlyClock) this.anchorOnlyClock.clear(clusterId, userId);
    try {
      if (kind === 'disconnected') this.presenceReport?.disconnected(clusterId, userId);
      else this.presenceReport?.reconnected(clusterId, userId);
    } catch {
      /* a reporter must never take the registry down */
    }
  }

  isConnected(playerId: string, roomId: string): boolean {
    const info = this.rooms.get(roomId);
    return !!info && info.userId === playerId && info.sockets > 0 && info.away !== true;
  }

  /**
   * A HORSE ACCOUNT'S OWN CLIENT DRIVES ITS SEAT (2026-10-22). The room is
   * the player's own pool session and admits only its owner's authenticated
   * client, so: a live socket in the room AND a claim from that client since
   * the socket session began (RENDER_ACK, action, pre-action, time bank). The
   * host keeps the brain off such a seat's turns (LightningHandHost.onTurn).
   */
  isClientControlling(playerId: string, roomId: string): boolean {
    const info = this.rooms.get(roomId);
    return this.isConnected(playerId, roomId) && info?.clientClaimed === true;
  }

  /** The room owner's client acted through the room (or acknowledged its hand). */
  noteClientClaim(roomId: string, userId: string): void {
    const info = this.rooms.get(roomId);
    if (!info || info.userId !== userId) return;
    // Any explicit foreground client signal (RENDER_ACK, action, pre-action,
    // time bank) bumps awayGen unconditionally and clears explicit `POST /away`.
    this.notifyRoomResumed(roomId, userId);
    if (info.clientClaimed === true) return;
    info.clientClaimed = true;
    if (this.isClientControlling(userId, roomId))
      this.hostByRoom.get(roomId)?.noteClientControl(userId);
  }

  /**
   * Does this player hold at least one live socket in any of this Cluster's
   * rooms here? The boot reconciliation pass (Lightning Phase 9 remediation)
   * asks this to find the open pool sessions the restarted engine will never
   * see a socket drop for.
   */
  hasClusterSocket(clusterId: string, playerId: string): boolean {
    for (const info of this.rooms.values()) {
      if (
        info.clusterId === clusterId &&
        info.userId === playerId &&
        info.sockets > 0 &&
        info.away !== true
      )
        return true;
    }
    return false;
  }

  private pruneRoom(roomId: string): void {
    const info = this.rooms.get(roomId);
    if (info && info.sockets === 0 && !this.hostByRoom.has(roomId)) {
      this.rooms.delete(roomId);
      this.proxies.delete(roomId);
      this.renderPending.delete(roomId);
      try {
        this.pruneRoomSink?.(roomId);
      } catch {
        /* hub cleanup must never take the registry down */
      }
    }
  }

  /** Presence for the matcher: rooms with a known Cluster, connected or not. */
  *presenceReports(): Iterable<PresenceTableReport> {
    for (const [room, info] of this.rooms) {
      if (!info.clusterId) continue;
      yield {
        tableId: room,
        clusterId: info.clusterId,
        players: [
          {
            userId: info.userId,
            presence: info.sockets > 0 && !info.away ? 'connected' : 'disconnected',
            ...(info.platform ? { platform: info.platform } : {}),
          },
        ],
      };
    }
  }

  /** POST /action's engine for a pool_session_id. */
  actionEngineFor(roomId: string): LightningSeatProxy | undefined {
    if (!this.isRoom(roomId)) return undefined;
    let proxy = this.proxies.get(roomId);
    if (!proxy) {
      proxy = new LightningSeatProxy(roomId, this);
      this.proxies.set(roomId, proxy);
    }
    return proxy;
  }

  /**
   * A room whose pool session has ENDED is closed: its record and proxy are
   * forgotten and every socket on it is told 4404 (single-table) or
   * TABLE_NOT_FOUND (mux), which the client reads as "this session is over".
   * Only a room with sockets and no hand is asked; a check that cannot run
   * leaves the room as it is. True when the room was closed.
   *
   * THE REASON SAYS WHICH ENDING (Lightning Phase 7). A room whose Cluster is
   * back in MUST MOVE says "Lightning Has Ended"; any other ended session
   * keeps "Your Lightning Session Has Ended". The client does not trust the
   * words (the mux replaces them with a code): it asks fn_lightning_my_session,
   * which names the seat to go back to. A mode that cannot be read is the
   * ordinary ending: the room is closed all the same.
   */
  private async checkEndedRoom(roomId: string): Promise<boolean> {
    const info = this.rooms.get(roomId);
    if (!info || info.sockets === 0 || this.hostByRoom.has(roomId)) return false;
    let ok: boolean;
    try {
      ok = await this.viewAccess(roomId, info.userId);
    } catch {
      return false;
    }
    if (ok || this.hostByRoom.has(roomId) || this.rooms.get(roomId) !== info) return false;
    const reason = await this.endedReason(roomId, info.clusterId);
    // Re-checked after the await: a room taken by a new hand is not closed.
    if (this.hostByRoom.has(roomId) || this.rooms.get(roomId) !== info) return false;
    this.rooms.delete(roomId);
    this.proxies.delete(roomId);
    this.clearStampedPlayer(info.clusterId, info.userId);
    this.vpipJudge.resetSession(roomId);
    lightningConsecutiveTimeouts.resetSession(roomId);
    flushOpponentHudPlayers([info.userId]);
    if (info.clusterId) {
      try {
        this.timeBankEvictor?.(info.clusterId, info.userId);
      } catch {
        /* time bank cleanup must never take the registry down */
      }
    }
    try {
      this.pruneRoomSink?.(roomId);
    } catch {
      /* hub cleanup must never take the registry down */
    }
    try {
      this.closeRoom?.(roomId, reason);
    } catch {
      /* the transport must never take the registry down */
    }
    return true;
  }

  private async endedReason(roomId: string, clusterId: string | null): Promise<string> {
    try {
      const cluster = clusterId ?? (await this.roomOwner(roomId))?.clusterId ?? null;
      if (!cluster) return LIGHTNING_SESSION_ENDED_REASON;
      return (await this.clusterMode(cluster)) === 'must_move'
        ? LIGHTNING_HAS_ENDED_REASON
        : LIGHTNING_SESSION_ENDED_REASON;
    } catch {
      return LIGHTNING_SESSION_ENDED_REASON;
    }
  }

  /**
   * The supervisor's five-second tick: every room with live sockets and no
   * hand here is checked, and a room whose pool session ended is closed.
   * One sweep at a time; answers how many rooms it closed.
   */
  sweepEndedRooms(): Promise<number> {
    if (this.sweeping) return this.sweeping;
    const run = (async () => {
      const now = this.clock();
      this.pruneStampedDisconnected(now);
      this.anchorOnlyClock.prune();
      for (const [cid, entry] of [...this.unstampedCache]) {
        if (now - entry.atMs >= LIGHTNING_UNSTAMPED_COALESCE_TTL_MS) {
          this.unstampedCache.delete(cid);
        }
      }
      let closed = 0;
      for (const [room, info] of [...this.rooms]) {
        if (info.sockets === 0 || this.hostByRoom.has(room)) continue;
        if (await this.checkEndedRoom(room)) closed++;
      }
      return closed;
    })();
    const tracked = run.finally(() => {
      if (this.sweeping === tracked) this.sweeping = null;
    });
    this.sweeping = tracked;
    return tracked;
  }

  /** On (re)connect / RESYNC: the player's own cards, again, and every decision they owe. */
  rePushHoleCards(roomId: string, userId: string): void {
    this.hostByRoom.get(roomId)?.rePushHoleCards(userId);
    this.rePushDecisions(roomId, userId);
    this.rePushClusterStatus(roomId, userId);
  }

  // ─── LIGHTNING PHASE 13: WHAT A HELD CLUSTER'S ROOMS ARE TOLD ──────────

  /** The private frame naming a Cluster's hold. Never a card, a stack or another player. */
  clusterStatusFrame(clusterId: string): Record<string, unknown> {
    return {
      type: 'lightning_cluster_status',
      cluster_id: clusterId,
      status: this.clusterStatuses.get(clusterId) ?? null,
    };
  }

  clusterStatusOf(clusterId: string): 'ending' | 'paused' | null {
    return this.clusterStatuses.get(clusterId) ?? null;
  }

  /**
   * The supervisor's word on a Cluster's hold: 'ending' while it drains back
   * to MUST MOVE, 'paused' while an operator holds it, null when it forms
   * again (or has left Lightning). Every room of the Cluster here is told at
   * once, and a room that connects later is told on its RESYNC. Every room is
   * told alike, whoever owns it.
   */
  setClusterStatus(clusterId: string, status: 'ending' | 'paused' | null): void {
    if (!isUuid(clusterId)) return;
    const prev = this.clusterStatuses.get(clusterId) ?? null;
    if (prev === status) {
      if (status === null) {
        let hasClusterRoom = false;
        for (const [room, info] of this.rooms) {
          const cluster = info.clusterId ?? this.hostByRoom.get(room)?.clusterId ?? null;
          if (cluster === clusterId) {
            hasClusterRoom = true;
            break;
          }
        }
        if (!hasClusterRoom) {
          this.unstampedCache.delete(clusterId);
          this.unstampedInFlight.delete(clusterId);
          this.stampedDisconnected.delete(clusterId);
          this.unstampedInvalidationGen.delete(clusterId);
        }
      }
      return;
    }
    if (status === null) this.clusterStatuses.delete(clusterId);
    else this.clusterStatuses.set(clusterId, status);
    this.invalidateUnstampedCache(clusterId);
    if (status === null) {
      this.stampedDisconnected.delete(clusterId);
      this.unstampedInvalidationGen.delete(clusterId);
    }
    const frame = this.clusterStatusFrame(clusterId);
    for (const [room, info] of this.rooms) {
      const cluster = info.clusterId ?? this.hostByRoom.get(room)?.clusterId ?? null;
      if (cluster === clusterId) this.sendUserEvent(room, info.userId, frame);
    }
  }

  /**
   * RESYNC ALWAYS SAYS WHERE THE CLUSTER STANDS (2026-10-26). The status is
   * re-sent on every (re)connect and RESYNC, INCLUDING null. A hold's end is
   * told by a single `status: null` frame (setClusterStatus); this used to
   * return early when there was no status, so a tab that missed that one frame
   * (asleep, reconnecting, a second device) kept showing "Lightning Is Ending"
   * for a Cluster that was forming again. Every room is told alike.
   */
  private rePushClusterStatus(roomId: string, userId: string): void {
    const info = this.rooms.get(roomId);
    if (!info || info.userId !== userId) return;
    const cluster = info.clusterId ?? this.hostByRoom.get(roomId)?.clusterId ?? null;
    if (!cluster) return;
    this.sendUserEvent(roomId, userId, this.clusterStatusFrame(cluster));
  }

  // ─── THE DECISION QUEUE (Lightning Phase 8) ─────────────────────────────

  /** Every Lightning room this player has here (any Cluster). */
  roomsOfUser(userId: string): string[] {
    const out: string[] = [];
    for (const [room, info] of this.rooms) if (info.userId === userId) out.push(room);
    return out.sort();
  }

  /** The decisions a player owes right now, soonest deadline first. */
  openDecisions(userId: string): LightningDecision[] {
    const mine = this.decisions.get(userId);
    return mine ? [...mine.values()].sort((a, b) => a.deadlineAt - b.deadlineAt) : [];
  }

  /** The `lightning_decision` frame for one decision, with the clock as of now. */
  decisionFrame(d: LightningDecision): Record<string, unknown> {
    const remaining = Math.max(0, d.deadlineAt - this.clock());
    return {
      type: 'lightning_decision',
      pool_session_id: d.poolSessionId,
      hand_id: d.handId,
      street: d.street,
      time_remaining_ms: remaining,
      deadline_at: d.deadlineAt,
      urgency: lightningDecisionUrgency(remaining),
      server_now: this.clock(),
    };
  }

  /** A decision is owed (or its clock moved, e.g. the time bank started): tell every room. */
  announceDecision(userId: string, decision: LightningDecision): void {
    if (!isUuid(userId) || !decision.handId) return;
    let mine = this.decisions.get(userId);
    if (!mine) {
      mine = new Map();
      this.decisions.set(userId, mine);
    }
    mine.set(decision.handId, { ...decision });
    const frame = this.decisionFrame(decision);
    for (const room of this.roomsOfUser(userId)) this.sendUserEvent(room, userId, frame);
  }

  /** No longer owed (acted, folded, timed out, hand over): retract it everywhere, once. */
  clearDecision(userId: string, handId: string, reason: string): void {
    const mine = this.decisions.get(userId);
    const d = mine?.get(handId);
    if (!mine || !d) return;
    mine.delete(handId);
    if (mine.size === 0) this.decisions.delete(userId);
    const frame = {
      type: 'lightning_decision_cleared',
      pool_session_id: d.poolSessionId,
      hand_id: handId,
      reason,
    };
    for (const room of this.roomsOfUser(userId)) this.sendUserEvent(room, userId, frame);
  }

  private rePushDecisions(roomId: string, userId: string): void {
    const info = this.rooms.get(roomId);
    if (!info || info.userId !== userId) return;
    for (const d of this.openDecisions(userId)) {
      if (d.deadlineAt > this.clock()) this.sendUserEvent(roomId, userId, this.decisionFrame(d));
    }
  }

  /**
   * Player-agnostic anti-collusion check over the currently connected room
   * identities of a formed Lightning hand (CLAUDE.md 10.5: zero horse flags,
   * zero risk scores, read-only audit — never alters matcher formation).
   */
  checkFormedHandCollusion(
    hand: Pick<LightningFormedHand, 'clusterId' | 'players'>
  ): Array<[string, string]> {
    const identities: LightningSeatIdentityMeta[] = [];
    const seenPlayers = new Set<string>();
    for (const playerId of hand.players) {
      if (seenPlayers.has(playerId)) continue;
      seenPlayers.add(playerId);
      let clientIp: string | null = null;
      let deviceFingerprint: string | null = null;
      for (const info of this.rooms.values()) {
        if (info.userId !== playerId || info.sockets <= 0) continue;
        if (info.clusterId !== null && info.clusterId !== hand.clusterId) continue;
        if (!clientIp && info.clientIp) clientIp = info.clientIp;
        if (!deviceFingerprint && info.deviceFingerprint) {
          deviceFingerprint = info.deviceFingerprint;
        }
        if (clientIp && deviceFingerprint) break;
      }
      if (clientIp || deviceFingerprint) {
        identities.push({ playerId, clientIp, deviceFingerprint });
      }
    }
    if (identities.length < 2) return [];
    return findCollusionConflicts(identities);
  }

  private sendUserEvent(roomId: string, userId: string, payload: Record<string, unknown>): void {
    try {
      this.userEventSink?.(roomId, userId, payload);
    } catch {
      /* the transport must never take the registry down */
    }
  }
}

export interface LightningHostingDeps {
  observers?: LightningObserverProjection;
  registry: LightningRegistry;
  backend: LightningHandBackend;
  hub: LightningHub;
  leaseFor(hostTableId: string): LightningLease | null;
  metrics?: LightningMetrics;
  /**
   * LIGHTNING PHASE 10: asked once per settled hand, between hands only,
   * about the players that boundary releases (LightningAutoRebuy). Null (the
   * default) asks nothing; the boot wiring passes the real executor. The
   * database does all money movement and validation - the engine only asks.
   */
  autoRebuy?: LightningAutoRebuyReport | null;
  /**
   * Optional structured audit sink invoked when two connected players in a
   * newly formed Lightning hand share a verified public IP or device
   * fingerprint (player-agnostic, non-blocking, zero matcher mutation).
   */
  onCollusionConflict?: (event: {
    clusterId: string;
    handId: string;
    instanceId: string;
    conflicts: Array<[string, string]>;
  }) => void;
  /** Injected for tests (and the Phase 12 load suite's in-memory world). */
  hostOptions?: Partial<
    Pick<
      LightningHandHostDeps,
      'timer' | 'sleep' | 'now' | 'logger' | 'horseLane' | 'jackpot' | 'postCommitBudgetMs'
    >
  >;
}

/** The longest a Cluster waits after consecutive abandons before forming again. */
export const LIGHTNING_ABANDON_BACKOFF_MAX_MS = 30_000;
const ABANDON_BACKOFF_BASE_MS = 500;

/** The worker's side of the registry: build, register and fence hosts. */
export class LightningHosting {
  private readonly timeBanks = new Map<string, LightningTimeBankLedger>();
  /** Per Cluster: consecutive abandoned hands, and no forming before `until`. */
  private readonly abandonBackoff = new Map<string, { count: number; until: number }>();

  constructor(private readonly deps: LightningHostingDeps) {
    // The decision queue's frames travel the hub's private per-player path.
    deps.registry.setUserEventSink((room, user, payload) =>
      deps.hub.sendToUser(room, user, payload)
    );
    deps.registry.setRoomPruner?.((room) => deps.hub.dropTable?.(room));
    deps.registry.setTimeBankEvictor?.((clusterId, userId) => {
      this.timeBanks.get(clusterId)?.forget(userId);
    });
  }

  /**
   * A host already exists for this instance - registered (dealing), or still
   * starting (pending) - so a replayed pass can never start a second one.
   */
  hasInstance(instanceId: string): boolean {
    if (this.deps.registry.hasInstance(instanceId)) return true;
    for (const h of this.pending) if (h.instanceId === instanceId) return true;
    return false;
  }

  /** The verified lease this process holds on a host table, or null. */
  leaseFor(hostTableId: string): LightningLease | null {
    return this.deps.leaseFor(hostTableId);
  }

  /**
   * Epoch ms before which the Cluster must not form (0 = now). A hand that
   * is abandoned doubles the wait, from half a second up to thirty; one that
   * settles clears it. An abandon never wakes the worker, so a Cluster whose
   * hands keep failing cannot spin match_and_form in a tight loop.
   */
  formBackoffUntil(clusterId: string): number {
    return this.abandonBackoff.get(clusterId)?.until ?? 0;
  }

  /**
   * LIGHTNING PHASE 13: a PAUSE voids every formation not yet dealt, and each
   * of those abandons counted towards the backoff - for a stop the operator
   * asked for, not a fault. Resume clears it, so forming starts at once.
   */
  clearFormBackoff(clusterId: string): void {
    this.abandonBackoff.delete(clusterId);
  }

  /**
   * LIGHTNING PHASE 13: this Cluster's hands still being dealt here (started
   * and not finished, whatever their state). The drain's progress report.
   */
  handsInFlight(clusterId: string): number {
    let n = 0;
    for (const h of this.pending) if (h.clusterId === clusterId) n++;
    return n;
  }

  /**
   * Every Lightning hand still being dealt in this process, all Clusters
   * (Dan 2026-11-06: a break never starts in the middle of a hand). The
   * maintenance restart gate waits for this to reach zero, exactly as it
   * waits for every physical table to park, so a release never voids a
   * fast-fold hand that was dealt before the last-hand announcement.
   */
  totalHandsInFlight(): number {
    return this.pending.size;
  }

  /** Lightning hands dealt here that still need this table's lease to settle. */
  handsOnTable(tableId: string): number {
    let n = 0;
    for (const h of this.pending) if (h.boundTableId === tableId) n++;
    return n;
  }

  private noteOutcome(clusterId: string, lifecycle: string): void {
    const now = this.deps.hostOptions?.now?.() ?? Date.now();
    if (lifecycle === 'complete') {
      this.abandonBackoff.delete(clusterId);
      return;
    }
    if (lifecycle !== 'abandoned') return;
    const prev = this.abandonBackoff.get(clusterId)?.count ?? 0;
    const count = prev + 1;
    const wait = Math.min(
      LIGHTNING_ABANDON_BACKOFF_MAX_MS,
      ABANDON_BACKOFF_BASE_MS * 2 ** Math.min(count - 1, 10)
    );
    this.abandonBackoff.set(clusterId, { count, until: now + wait });
  }

  /** Deal one formed hand. Returns the host (already starting). */
  startHand(
    hand: LightningFormedHand,
    config: LightningConfig,
    /** Run a pass now; a named player was just freed (the idle-deadline pass remembers them). */
    wake: (playerId?: string) => void,
    onClusterFrozen?: (clusterId: string) => void,
    /**
     * LIGHTNING PHASE 13: the worker's CURRENT config, read at the action door
     * so an operator's flag change reaches a hand already being dealt. Absent,
     * the config the hand was formed under stands.
     */
    liveConfig?: () => LightningConfig,
    /** A player freed at the hand's end (no pass now; onFinished wakes once). */
    noteIdle?: (playerId: string) => void
  ): LightningHandHost {
    let ledger = this.timeBanks.get(hand.clusterId);
    if (!ledger) {
      ledger = new LightningTimeBankLedger(this.deps.backend, hand.clusterId);
      this.timeBanks.set(hand.clusterId, ledger);
    }
    const registry = this.deps.registry;
    const collusionConflicts = registry.checkFormedHandCollusion(hand);
    if (collusionConflicts.length > 0) {
      const log = this.deps.hostOptions?.logger ?? console;
      log.warn(
        `[LightningHosting] collusion identity overlap in cluster=${hand.clusterId} hand=${hand.handId} pairs=${collusionConflicts.length}`
      );
      try {
        this.deps.onCollusionConflict?.({
          clusterId: hand.clusterId,
          handId: hand.handId,
          instanceId: hand.instanceId,
          conflicts: collusionConflicts,
        });
      } catch {
        /* audit telemetry must never block dealing */
      }
    }
    const host: LightningHandHost = new LightningHandHost(hand, {
      backend: this.deps.backend,
      hub: this.deps.hub,
      leaseFor: this.deps.leaseFor,
      keepaliveIntervalMs: config.keepaliveIntervalMs,
      dealWindowMs: config.dealWindowMs,
      timeBanks: ledger,
      metrics: this.deps.metrics ?? lightningMetrics,
      // LIGHTNING PHASE 13: LIGHTNING FOLD and FOLD & WATCH flags, read live.
      foldFlags: () => {
        const r = (liveConfig?.() ?? config).rollout;
        return { fastFold: r?.fastFold !== false, foldWatch: r?.foldWatch !== false };
      },
      isConnected: (playerId, roomId) => registry.isConnected(playerId, roomId),
      isClientControlling: (playerId, roomId) => registry.isClientControlling(playerId, roomId),
      // HIT AND RUN (owner 2026-11-06): confirmed early leaves are blinded off.
      blindOffPlayers: (poolSessionIds) => lightningBlindOffPlayers(poolSessionIds),
      onPlayerReleased: (playerId, why) => {
        // A FOLDED player is free while the hand plays on: match them now.
        // Everyone released at the hand's end waits for onFinished, which
        // wakes only for a settled hand - never for an abandon.
        if (why === 'fast' || why === 'normal') {
          registry.releaseRoom(host, playerId);
          wake(playerId);
        } else if (why === 'hand_end') {
          noteIdle?.(playerId);
        }
      },
      onDealing: (h) => {
        registry.register(h);
        this.deps.observers?.started(h);
      },
      onPublicState: (h, state) => this.deps.observers?.state(h, state),
      onPublicStateLazy: (h, buildState) => this.deps.observers?.stateLazy(h, buildState),
      onPublicEvent: (h, event) => this.deps.observers?.event(h, event),
      observedHands: (h, number) => this.deps.observers?.completedReceipts(h, number) ?? [],
      emptyPoolThrottle: true,
      hasPublicObservers: (clusterId) => this.deps.observers?.hasViewers(clusterId) ?? false,
      // LIGHTNING PHASE 12: hand_to_first_render starts at the first frame.
      onFirstFrame: (playerId, roomId, handId, atMs) =>
        registry.noteFirstFrame(roomId, playerId, handId, atMs),
      onDecision: (playerId, decision, reason) => {
        if (decision) registry.announceDecision(playerId, decision);
        else registry.clearDecision(playerId, host.currentHandId, reason ?? 'cleared');
      },
      onClusterFrozen: (clusterId) => onClusterFrozen?.(clusterId),
      // LIGHTNING PHASE 10: the settled boundary reaches the auto-rebuy
      // executor with this hand's Cluster and the config the pass ran on.
      // Config off is a no-op inside the executor; absent executor, nothing.
      onHandSettled: (settled) =>
        this.deps.autoRebuy?.onHandSettled({
          clusterId: hand.clusterId,
          config: config.autoRebuy,
          ...settled,
        }),
      // SETTLED IS FREE (2026-10-26): the Cluster runs its next pass the
      // moment the settlement commits and the hand's players are released,
      // not after the post-commit drain and the receipt (onFinished). Only a
      // committed settlement wakes; an abandon never does.
      onSettled: () => wake(),
      onFinished: (h) => {
        this.deps.observers?.finished(h);
        registry.unregister(h);
        this.noteOutcome(h.clusterId, h.lifecycle);
      },
      ...this.deps.hostOptions,
    });
    // Registered by onDealing, once the participants (and so the rooms) are known.
    void host.start();
    this.pending.add(host);
    void host
      .whenFinished()
      .finally(() => this.pending.delete(host))
      .catch(() => undefined);
    return host;
  }

  private readonly pending = new Set<LightningHandHost>();

  /** Leadership or worker lost: every unsettled hand of the Cluster is voided. */
  async abortCluster(clusterId: string, reason: string): Promise<void> {
    const hosts = [...this.pending].filter((h) => h.clusterId === clusterId);
    await Promise.allSettled(hosts.map((h) => h.abort(reason)));
    this.timeBanks.delete(clusterId);
  }

  async abortAll(reason: string): Promise<void> {
    await Promise.allSettled([...this.pending].map((h) => h.abort(reason)));
    this.timeBanks.clear();
  }
}

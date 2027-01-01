/**
 * ONE EVENT REOPENS ITS TABLES IN BATCHES ITS OWN LANE CAN SERVE
 * (Nightly 35K, December 30 2026).
 *
 * Deliberately import-free, like tableOpenWaves.ts: the law is arithmetic and
 * a clock, and its test must not half-initialise a database client to run.
 *
 * THE INCIDENT. An 83-table tournament was handed to a successor manager
 * eight times in forty minutes, and the engine was then restarted under it.
 * Every successor, and the boot, started every dealer of the event in one
 * loop. The process-wide opening budget (tableOpenWaves.ts) let them through
 * at 25 per 1.5 s with up to 50 inside their start-up reads at once, which is
 * the right envelope for the whole process and far too wide for ONE event:
 * every one of those reads goes through that event's own lane in the event
 * database bulkhead, which serves 16 calls at once when healthy and as few as
 * 6 when throttled. Fifty dealers reading through sixteen slots parked the
 * difference, the dealers that were already ready dealt their first hands
 * into the same lane, parked calls ran out their 15 s deadline
 * (`supabase_timeout`, 927 in the minute after the 21:27 boot), and the
 * watchdog read the stall as a reason to hand the event on again.
 *
 * THE LAW. A dealer start of an event waits here, before its first read and
 * before the process-wide wave, until the event has room:
 *
 *   - at most eventOpenBatchSize(lane) dealers of ONE event are inside their
 *     start-up reads at once: half the lane's current bound (a start reads one
 *     call at a time, and the other half stays free for the tables that are
 *     already dealing), never fewer than EVENT_OPEN_BATCH_MIN and never more
 *     than EVENT_OPEN_BATCH_MAX;
 *   - while the event's lane has calls parked, only EVENT_OPEN_BATCH_MIN are:
 *     the lane is already behind, and another reader is what turned a slow
 *     reload into a flood. It is never zero, so the event always moves;
 *   - a start holds its place until its dealer is ready or its start ends,
 *     never longer than EVENT_OPEN_SLOT_HORIZON_MS, so one wedged start can
 *     never be the reason the rest of the field stays dark;
 *   - THE LINE HAS A FLOOR PACE (review, December 31 2026). The two rules
 *     above alone let a jammed lane hold the field for the horizon times the
 *     number of batches: 83 tables at 2 per 15 s is over ten minutes, and at
 *     8 per 15 s over three. A table waiting here is registered and not
 *     running, which is exactly what GameServer's stuck-table watchdog reads
 *     as "no dealer" (STUCK_TOURNAMENT_TABLE_MS, five minutes): the batches
 *     meant to stop the restart loop would have caused the next hand-off.
 *     So whatever the lane says, EVENT_OPEN_BATCH_MIN waiting starts are let
 *     in every EVENT_OPEN_FLOOR_PACE_MS, in the order they asked, and no
 *     start waits here longer than EVENT_OPEN_MAX_WAIT_MS. 83 tables have
 *     all left this line within 84 seconds and a field of any size within
 *     two minutes; a jammed lane gains one reader a second, not 83 at once.
 *
 * With a fast database a start's reads take about a second, so 83 tables are
 * all dealing in about ten seconds: the same order as before, without a
 * single parked call.
 *
 * ORDER (CLAUDE.md 10.5). First come, first served, in the order the manager
 * asks, which is table id order. Nothing here knows or asks who is seated.
 * "Tables with a person seated first" was asked for again in this incident
 * and is refused for the reason MaintenanceBreak.planResumeWaves and
 * tableOpenWaves.ts already record: a queue ordered by is_horse wakes a
 * horse-only table later, and which table came back first tells every
 * spectator which one is horses. Timing is part of the treatment.
 *
 * WHAT IT DOES NOT CHANGE. The process-wide wave, every admission fence, the
 * break park, hand-for-hand and the lease checks all run exactly as before,
 * after this wait and rechecked after it (startManagedTableEngine).
 */

/** Fewest dealer starts of one event inside their reads at once. Never zero. */
export const EVENT_OPEN_BATCH_MIN = 2;
/** Most dealer starts of one event inside their reads at once. */
export const EVENT_OPEN_BATCH_MAX = 12;
/** The share of the event's lane a reload may fill; the rest is for live hands. */
export const EVENT_OPEN_LANE_SHARE = 0.5;
/** Longest one start holds its place. */
export const EVENT_OPEN_SLOT_HORIZON_MS = 15_000;
/** How often a waiting line re-reads the lane (a lane clears without telling us). */
export const EVENT_OPEN_RECHECK_MS = 250;
/** Whatever the lane says, EVENT_OPEN_BATCH_MIN waiting starts are let in per this. */
export const EVENT_OPEN_FLOOR_PACE_MS = 2_000;
/** Longest any start waits in this line, well inside the five-minute stuck-table watchdog. */
export const EVENT_OPEN_MAX_WAIT_MS = 120_000;

/** What the event's database lane says right now. */
export interface EventLaneReading {
  /** Calls the lane serves at once at this moment (its adaptive bound). */
  limit: number;
  /** Calls of this event waiting for a slot at this moment. */
  parked: number;
}

/** Dealer starts one event may have inside their reads at once. */
export function eventOpenBatchSize(lane: EventLaneReading): number {
  if (lane.parked > 0) return EVENT_OPEN_BATCH_MIN;
  const limit = Number.isFinite(lane.limit) ? lane.limit : 0;
  return Math.max(
    EVENT_OPEN_BATCH_MIN,
    Math.min(EVENT_OPEN_BATCH_MAX, Math.floor(limit * EVENT_OPEN_LANE_SHARE))
  );
}

export interface EventOpenSlot {
  /** Idempotent. Frees the place and lets the next waiting start in. */
  release(): void;
}

export interface EventTableOpenBatchesOptions {
  lane: (eventId: string) => EventLaneReading;
  horizonMs?: number;
  recheckMs?: number;
  floorPaceMs?: number;
  maxWaitMs?: number;
  now?: () => number;
  setTimer?: (callback: () => void, ms: number) => unknown;
  clearTimer?: (timer: unknown) => void;
  log?: (message: string) => void;
}

export interface EventTableOpenStats {
  inFlight: number;
  queued: number;
  grantedTotal: number;
  maxInFlight: number;
  maxQueueWaitMs: number;
}

interface Waiter {
  stillWanted: () => boolean;
  resolve: (slot: EventOpenSlot) => void;
  queuedAt: number;
  /** Let in no later than this, whatever the lane says (the floor pace). */
  dueAt: number;
}

interface EventLine {
  inFlight: number;
  queue: Waiter[];
  /** Starts that have waited in this line, and when the latest pair of them is due. */
  queuedTotal: number;
  paceDueAt: number;
  timer: unknown;
  grantedTotal: number;
  maxInFlight: number;
  maxQueueWaitMs: number;
  announced: boolean;
}

const NO_SLOT: EventOpenSlot = { release: () => {} };

export class EventTableOpenBatches {
  private readonly lane: (eventId: string) => EventLaneReading;
  private readonly horizonMs: number;
  private readonly recheckMs: number;
  private readonly floorPaceMs: number;
  private readonly maxWaitMs: number;
  private readonly now: () => number;
  private readonly setTimer: (callback: () => void, ms: number) => unknown;
  private readonly clearTimer: (timer: unknown) => void;
  private readonly log: (message: string) => void;
  private readonly lines = new Map<string, EventLine>();

  constructor(options: EventTableOpenBatchesOptions) {
    this.lane = options.lane;
    this.horizonMs = Math.max(1, options.horizonMs ?? EVENT_OPEN_SLOT_HORIZON_MS);
    this.recheckMs = Math.max(1, options.recheckMs ?? EVENT_OPEN_RECHECK_MS);
    this.floorPaceMs = Math.max(1, options.floorPaceMs ?? EVENT_OPEN_FLOOR_PACE_MS);
    this.maxWaitMs = Math.max(1, options.maxWaitMs ?? EVENT_OPEN_MAX_WAIT_MS);
    this.now = options.now ?? (() => Date.now());
    this.setTimer =
      options.setTimer ??
      ((callback, ms) => {
        const timer = setTimeout(callback, ms);
        (timer as { unref?: () => void }).unref?.();
        return timer;
      });
    this.clearTimer =
      options.clearTimer ?? ((timer) => clearTimeout(timer as ReturnType<typeof setTimeout>));
    this.log = options.log ?? ((message) => console.log(message));
  }

  /**
   * Wait for this event's turn, first come first served. `stillWanted` is
   * asked whenever the line moves: a start whose manager or dealer generation
   * has gone leaves at once with an empty slot, without spending room.
   */
  acquire(eventId: string, stillWanted: () => boolean = () => true): Promise<EventOpenSlot> {
    const line = this.lineFor(eventId);
    if (line.queue.length === 0 && line.inFlight < this.batchSize(eventId)) {
      return Promise.resolve(this.grant(eventId, line));
    }
    return new Promise<EventOpenSlot>((resolve) => {
      const queuedAt = this.now();
      if (line.queuedTotal++ % EVENT_OPEN_BATCH_MIN === 0)
        line.paceDueAt = Math.max(queuedAt, line.paceDueAt) + this.floorPaceMs;
      const dueAt = Math.min(queuedAt + this.maxWaitMs, line.paceDueAt);
      line.queue.push({ stillWanted, resolve, queuedAt, dueAt });
      this.pump(eventId);
    });
  }

  stats(eventId: string): EventTableOpenStats {
    const line = this.lines.get(eventId);
    return {
      inFlight: line?.inFlight ?? 0,
      queued: line?.queue.length ?? 0,
      grantedTotal: line?.grantedTotal ?? 0,
      maxInFlight: line?.maxInFlight ?? 0,
      maxQueueWaitMs: line?.maxQueueWaitMs ?? 0,
    };
  }

  private batchSize(eventId: string): number {
    let reading: EventLaneReading;
    try {
      reading = this.lane(eventId);
    } catch {
      // An unreadable lane is treated as a busy one, never as an open door.
      reading = { limit: 0, parked: 1 };
    }
    return eventOpenBatchSize(reading);
  }

  private lineFor(eventId: string): EventLine {
    let line = this.lines.get(eventId);
    if (!line) {
      line = {
        inFlight: 0,
        queue: [],
        queuedTotal: 0,
        paceDueAt: Number.NEGATIVE_INFINITY,
        timer: null,
        grantedTotal: 0,
        maxInFlight: 0,
        maxQueueWaitMs: 0,
        announced: false,
      };
      this.lines.set(eventId, line);
    }
    return line;
  }

  private grant(eventId: string, line: EventLine): EventOpenSlot {
    line.inFlight++;
    line.grantedTotal++;
    if (line.inFlight > line.maxInFlight) line.maxInFlight = line.inFlight;
    let released = false;
    let horizon: unknown = null;
    const release = () => {
      if (released) return;
      released = true;
      if (horizon !== null) this.clearTimer(horizon);
      line.inFlight = Math.max(0, line.inFlight - 1);
      this.pump(eventId);
    };
    horizon = this.setTimer(release, this.horizonMs);
    return { release };
  }

  private pump(eventId: string): void {
    const line = this.lines.get(eventId);
    if (!line) return;
    if (line.queue.length > 0) {
      const keep: Waiter[] = [];
      for (const waiter of line.queue) {
        let wanted = true;
        try {
          wanted = waiter.stillWanted();
        } catch {
          wanted = false;
        }
        if (wanted) keep.push(waiter);
        else waiter.resolve(NO_SLOT);
      }
      line.queue = keep;
    }
    if (line.queue.length > 0) {
      const size = this.batchSize(eventId);
      if (!line.announced) {
        line.announced = true;
        this.log(
          `[EventTableOpenBatches] event ${eventId.slice(0, 8)} reopens in batches: ` +
            `${line.inFlight} opening, ${line.queue.length} waiting, ${size} at once`
        );
      }
      // Room in the batch, or the head has waited out the floor pace.
      while (line.queue.length > 0 && (line.inFlight < size || this.now() >= line.queue[0].dueAt)) {
        const head = line.queue.shift()!;
        const waited = this.now() - head.queuedAt;
        if (waited > line.maxQueueWaitMs) line.maxQueueWaitMs = waited;
        head.resolve(this.grant(eventId, line));
      }
    }
    if (line.queue.length > 0) {
      // The lane clears without telling this line, so look again shortly. A
      // release pumps at once; the slot horizon bounds both.
      if (line.timer === null) {
        line.timer = this.setTimer(() => {
          line.timer = null;
          this.pump(eventId);
        }, this.recheckMs);
      }
      return;
    }
    if (line.inFlight === 0) {
      if (line.timer !== null) this.clearTimer(line.timer);
      if (line.announced) {
        this.log(
          `[EventTableOpenBatches] event ${eventId.slice(0, 8)} reopened ` +
            `${line.grantedTotal} table(s), at most ${line.maxInFlight} at once, ` +
            `longest wait ${Math.round(line.maxQueueWaitMs)}ms`
        );
      }
      this.lines.delete(eventId);
    }
  }
}

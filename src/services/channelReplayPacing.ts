/**
 * THE CHANNEL SOCKET RE-SENDS ITS SUBSCRIPTIONS AT A PACE THE ENGINE ACCEPTS (2026-12-21).
 *
 * A fresh channel socket has no subscriptions, so on connect, on a return to the page and every three
 * minutes the client re-sends every subscription it holds (EngineChannelClient.replayDesiredState), and on
 * connect it also flushes up to a hundred queued requests. All of it went out in one task. The engine counts
 * inbound frames per socket and closed the socket at more than 30 in one second, while itself allowing an
 * account 64 clubs and 64 tournaments: a player in enough clubs and events was closed on every replay, and
 * the replay after the reconnect closed it again.
 *
 * The pace is COMPUTED from the engine's own rate (server/src/transport/inboundFrameRate.ts, a file of
 * numbers that imports nothing): two thirds of it, in two bursts a window, so one third is always left for
 * what the page says by itself (heartbeat answers, a click). A replay of ten frames or fewer leaves in the
 * same task as before; only a larger one is spread out, about a second for every twenty frames.
 *
 * The queue holds messages, not bytes: a frame is checked again when its turn comes, so a subscription the
 * player left while the replay was still going out is not joined again behind their back.
 */
import {
  INBOUND_FRAMES_PER_WINDOW,
  INBOUND_WINDOW_MS,
} from '../../server/src/transport/inboundFrameRate';

/** A tick is half the engine's window. */
export const CHANNEL_REPLAY_TICK_MS = INBOUND_WINDOW_MS / 2;
/** Frames per tick: two ticks a window make two thirds of the engine's rate. */
export const CHANNEL_REPLAY_FRAMES_PER_TICK = Math.floor(INBOUND_FRAMES_PER_WINDOW / 3);

export interface FramePacerOptions<T> {
  /** Send one frame now. False: nothing went out (the frame is no longer wanted), so it costs no slot. */
  send: (frame: T) => boolean;
  /** False once the socket this queue was filled for is gone: the queue is then let go. */
  open: () => boolean;
  perTick?: number;
  tickMs?: number;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (id: unknown) => void;
}

export interface FramePacer<T> {
  /** Queue frames behind whatever is waiting and send as many as the current tick still allows. */
  push(frames: readonly T[]): void;
  /** Let go of queued frames that match (a new replay supersedes the unsent rest of the old one). */
  drop(match: (frame: T) => boolean): void;
  /** Forget everything: the socket changed. */
  clear(): void;
  waiting(): number;
}

export function createFramePacer<T>(options: FramePacerOptions<T>): FramePacer<T> {
  const perTick = Math.max(1, options.perTick ?? CHANNEL_REPLAY_FRAMES_PER_TICK);
  const tickMs = Math.max(1, options.tickMs ?? CHANNEL_REPLAY_TICK_MS);
  const now = options.now ?? Date.now;
  const setTimer = options.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer =
    options.clearTimer ?? ((id) => clearTimeout(id as ReturnType<typeof setTimeout>));
  let queue: T[] = [];
  let tickStartedAt = 0;
  let sentInTick = 0;
  let timer: unknown = null;

  const stop = () => {
    if (timer !== null) {
      clearTimer(timer);
      timer = null;
    }
  };
  const clear = () => {
    queue = [];
    stop();
  };
  const drain = () => {
    if (queue.length === 0) return;
    if (!options.open()) {
      clear();
      return;
    }
    const at = now();
    if (at - tickStartedAt >= tickMs || at < tickStartedAt) {
      tickStartedAt = at;
      sentInTick = 0;
    }
    while (queue.length > 0 && sentInTick < perTick) {
      const frame = queue.shift() as T;
      let sent = false;
      try {
        sent = options.send(frame);
      } catch {
        /* the socket's own close handler drives the reconnect */
      }
      if (sent) sentInTick += 1;
    }
    if (queue.length > 0 && timer === null) {
      timer = setTimer(
        () => {
          timer = null;
          drain();
        },
        Math.max(1, tickStartedAt + tickMs - at)
      );
    }
  };

  return {
    push(frames) {
      for (const frame of frames) queue.push(frame);
      drain();
    },
    drop(match) {
      queue = queue.filter((frame) => !match(frame));
      if (queue.length === 0) stop();
    },
    clear,
    waiting: () => queue.length,
  };
}

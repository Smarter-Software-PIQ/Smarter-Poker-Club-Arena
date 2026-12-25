/**
 * HOW MANY FRAMES A CLIENT MAY SEND ON ONE SOCKET (2026-12-21).
 *
 * Both socket servers used to count inbound frames in one-second windows and CLOSE the socket on frame 31.
 * Two real clients crossed that line without doing anything wrong:
 *
 *   - the table socket. A page that missed one state frame sent one RESYNC for every update that followed
 *     until the snapshot came back, and a page returning from the background drains its whole queue in one
 *     task. The multiplexed socket carries up to four tables, so frame 31 closed all four at once
 *     (the client fix is in src/services/EngineStateClient.ts, resyncOutstandingSince);
 *   - the channel socket. A fresh socket has no subscriptions, so on connect, on a return to the page and
 *     every three minutes the client re-sends every subscription it holds, in one burst, while this same
 *     server lets an account hold 64 clubs and 64 tournaments. A player in more than about thirty clubs and
 *     events could not keep a channel socket open (the client fix is src/services/channelReplayPacing.ts).
 *
 * The clients are fixed at the cause. This file is the engine's half, because a tab that loaded before the
 * fix keeps running the old code (the static origin keeps old assets on purpose), and because a limit that
 * punishes a burst the engine's own rules allow is wrong whoever sends it.
 *
 * TABLE SOCKET (admitTableFrame). The steady rate is unchanged. A frame past it is DROPPED, unread, instead
 * of closing the socket: every frame a client sends here is either re-askable (RESYNC, RENDER_ACK, PONG,
 * focus) or watched by the client's own timeout (SUBSCRIBE), and a dropped frame costs one counter
 * comparison. The socket is still closed when the excess is a flood and not a burst: when frames keep
 * arriving past the rate for TABLE_FLOOD_GRACE_MS without one clean second, or when one second carries more
 * than TABLE_FLOOD_FRAMES_PER_WINDOW.
 *
 * CHANNEL SOCKET (admitChannelFrame). A dropped JOIN would be a subscription lost in silence, so nothing is
 * dropped here. The same steady rate refills an allowance sized for the largest replay this server's own
 * caps permit, so that replay can never close the socket; an empty allowance is a flood and closes it, as
 * before.
 *
 * PRIVATE-RECORD GATEWAY (PrivateRecordGateway.ts, the separate record process the client fails over to
 * while the engine is away). Its client is the same channel client, so it takes the channel rule, with an
 * allowance computed from the gateway's own topic cap.
 *
 * Nothing here reads who the player is. A horse holds no socket; the rules are per connection.
 */

/** Frames one socket may send per window at a steady pace. Unchanged from the fixed limit it replaces. */
export const INBOUND_FRAMES_PER_WINDOW = 30;
export const INBOUND_WINDOW_MS = 1_000;

/**
 * How long frames may keep arriving past the rate, with no clean window in between, before the table
 * socket is closed. A burst is over inside one window; five windows in a row is a sender that is not
 * listening. Bounded, so dropping is never a way to keep a flood open.
 */
export const TABLE_FLOOD_GRACE_MS = 5 * INBOUND_WINDOW_MS;

/**
 * Frames in ONE window past which the table socket is closed at once. Twenty times the steady rate: the
 * largest burst an old client can produce is one RESYNC per queued update of four tables, a few hundred,
 * and a sender past this is not a table client.
 */
export const TABLE_FLOOD_FRAMES_PER_WINDOW = INBOUND_FRAMES_PER_WINDOW * 20;

export interface TableFrameRateState {
  inboundCount: number;
  inboundWindowStart: number;
  /** Epoch ms of the first dropped frame of the current run of over-rate windows; 0 when none. */
  inboundOverSince?: number;
}

export type TableFrameVerdict = 'serve' | 'drop' | 'close';

export function admitTableFrame(state: TableFrameRateState, now: number): TableFrameVerdict {
  const age = now - state.inboundWindowStart;
  if (age >= INBOUND_WINDOW_MS || age < 0) {
    // The run of over-rate windows ends with a window that stayed inside the rate, or with a silent one.
    if (
      state.inboundCount <= INBOUND_FRAMES_PER_WINDOW ||
      age >= 2 * INBOUND_WINDOW_MS ||
      age < 0
    ) {
      state.inboundOverSince = 0;
    }
    state.inboundWindowStart = now;
    state.inboundCount = 0;
  }
  state.inboundCount++;
  if (state.inboundCount <= INBOUND_FRAMES_PER_WINDOW) return 'serve';
  if (state.inboundCount > TABLE_FLOOD_FRAMES_PER_WINDOW) return 'close';
  if (!state.inboundOverSince) state.inboundOverSince = now;
  return now - state.inboundOverSince >= TABLE_FLOOD_GRACE_MS ? 'close' : 'drop';
}

export interface ChannelFrameRateState {
  /** Frames this socket may still send right now. */
  inboundAllowance: number;
  inboundRefilledAt: number;
}

/**
 * The allowance a channel socket starts with and can refill to: every frame of the largest subscription
 * replay the server's own caps permit, plus one ordinary window for whatever else the client is saying
 * (heartbeat answers, a hand replay request).
 */
export function channelInboundBurst(permittedReplayFrames: number): number {
  return permittedReplayFrames + INBOUND_FRAMES_PER_WINDOW;
}

export function newChannelFrameRateState(burst: number, now: number): ChannelFrameRateState {
  return { inboundAllowance: burst, inboundRefilledAt: now };
}

/** True: serve the frame. False: the allowance is spent, which only a flood can do. */
export function admitChannelFrame(
  state: ChannelFrameRateState,
  burst: number,
  now: number
): boolean {
  if (!Number.isFinite(state.inboundAllowance) || !Number.isFinite(state.inboundRefilledAt)) {
    state.inboundAllowance = burst;
    state.inboundRefilledAt = now;
  }
  const elapsed = now - state.inboundRefilledAt;
  if (elapsed > 0) {
    state.inboundAllowance = Math.min(
      burst,
      state.inboundAllowance + (elapsed * INBOUND_FRAMES_PER_WINDOW) / INBOUND_WINDOW_MS
    );
    state.inboundRefilledAt = now;
  } else if (elapsed < 0) {
    // The clock stepped back: never let that mint or strand an allowance.
    state.inboundRefilledAt = now;
  }
  if (state.inboundAllowance < 1) return false;
  state.inboundAllowance -= 1;
  return true;
}

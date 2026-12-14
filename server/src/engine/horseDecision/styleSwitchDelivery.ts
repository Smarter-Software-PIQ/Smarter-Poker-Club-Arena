/**
 * STYLE READ LIVE SWITCH, DELIVERY LEG (2026-11-13).
 *
 * HorseStyleSwitch.ts holds the per-option runtime state (off, shadow, canary, on) inside each decision worker.
 * Until now its production source was ABSENT_STYLE_SWITCH_SOURCE, so no option could ever leave off. This file
 * carries the configuration from the database to the workers:
 *
 *   main thread: fn_ca_horse_style_switch_effective  (read every STYLE_SWITCH_DELIVERY_MS)
 *     -> STYLE_SWITCH_STATE message to every decision worker
 *       -> worker inbox -> StyleSwitchSource -> StyleSwitchHolder (validates)
 *
 * WHAT EACH FAILURE DOES (rewritten 2026-12-13, lead-20 ruling: HOLD THE LAST GOOD READ, HorseStyleSwitch.ts
 * SWITCH_HOLD_LAST_GOOD_MS). Until then every failure read as off / release default, and on 2026-12-13 about
 * 4:31 AM Chicago a 2.5 minute database outage dropped all 105 switched options on all 8 workers.
 * - nothing delivered yet: absent, the source default (off; release defaults for the non-style options);
 * - the read failed twice in a row: an `unreadable` message that CARRIES THE LAST GOOD READ (`lastGood`: the last
 *   answer the database gave this process, with its own read time). Each worker keeps playing that configuration
 *   and raises the unreadable alarm and the held_last_good receipt at every check, for at most 30 minutes from that
 *   read; then every option goes to its default with hold_expired. With no good read since the engine started
 *   (`lastGood: null`) there is nothing to hold: the defaults;
 * - the main thread stopped delivering: the worker's last configuration ages past STYLE_SWITCH_STALE_MS (120 s);
 *   the holder raises the stale alarm at every check and holds it to the same 30 minute bound;
 * - a message that is not exactly the documented shape, or a configuration that does not parse: invalid, every
 *   option at its default AT ONCE, and nothing held (strict, unchanged).
 *
 * A configuration is re-delivered on every read even when unchanged, because its age is what the alarms and the
 * hold bound are measured from. No acknowledgement is needed: an undelivered message is the stale case.
 *
 * FRESHNESS IS MEASURED FROM THE DATABASE READ, not from the moment a worker got round to the message (review
 * 72615f60 L1): each message carries the main thread's wall-clock read time, the worker subtracts the age the
 * message already has, and stamps the result on its own monotonic clock (performance.now()), the clock it passes
 * to StyleSwitchHolder.refresh. A worker that was busy for minutes therefore receives an already-stale reading.
 *
 * EVERY DECISION UPGRADE HAS A LIVE SWITCH (2026-11-14): the SAME read, message and inbox now also carry the
 * registered non-style options (HorseOptionSwitch.ts). The database answer is version 2,
 *   { version: 2, style: { version: 1, options }, options: { <option>: 'off' | 'on' } },
 * from fn_ca_horse_option_switch_effective. The inbox serves its `style` half to StyleSwitchHolder exactly as the
 * version 1 answer was served (so the seven style options behave as before, failing safe to OFF) and the whole
 * answer to OptionSwitchHolder (whose default is each option's RELEASE DEFAULT). A database that does not have
 * the wider function yet is read through fn_ca_horse_style_switch_effective as before: the style options keep
 * working and no other option is switched.
 */
import {
  STYLE_SWITCH_POLL_MS,
  SWITCH_HOLD_LAST_GOOD_MS,
  type StyleSwitchSource,
  type SwitchLastGoodReading,
} from '../HorseStyleSwitch.js';
import { styleConfigOf, type OptionSwitchSource } from '../HorseOptionSwitch.js';

export interface StyleSwitchStateMessage {
  type: 'STYLE_SWITCH_STATE';
  /** Increases by one per delivery within one engine process; a worker ignores an older one. */
  seq: number;
  status: 'ok' | 'unreadable';
  /** Main-thread wall clock (Date.now()) just before the read began (a failure: when it failed). */
  readAtEpochMs: number;
  /** The database answer exactly as read when status is ok; null when unreadable. */
  config: unknown;
  /**
   * Only on an `unreadable` message (2026-12-13): the last answer the database gave this engine process and the wall
   * clock just before that read began; null when there has been none. The workers hold it (HorseStyleSwitch.ts
   * SWITCH_HOLD_LAST_GOOD_MS). Never present on an ok message.
   */
  lastGood?: StyleSwitchLastGood | null;
}

export interface StyleSwitchLastGood {
  readAtEpochMs: number;
  config: unknown;
}

const lastGoodValid = (value: unknown): boolean => {
  if (value === null) return true;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const g = value as Record<string, unknown>;
  return (
    Object.keys(g).sort().join(',') === 'config,readAtEpochMs' &&
    typeof g.readAtEpochMs === 'number' &&
    Number.isFinite(g.readAtEpochMs) &&
    g.readAtEpochMs > 0
  );
};

/**
 * The configuration in force for a delivered message, as the workers will play it: the answer of an ok message; for
 * an unreadable one the last good read while it is inside the hold bound, else null (nothing switched). The main
 * thread's mirrors of the switch (receipt validation, the Omaha math core doors) read this, so they agree with a
 * worker that is holding.
 */
export function switchConfigInForce(
  message: StyleSwitchStateMessage,
  nowEpochMs: number = Date.now()
): unknown {
  if (message.status === 'ok') return message.config;
  const g = message.lastGood;
  return g && nowEpochMs - g.readAtEpochMs <= SWITCH_HOLD_LAST_GOOD_MS ? g.config : null;
}

export function styleSwitchMessageValid(value: unknown): value is StyleSwitchStateMessage {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const v = value as Record<string, unknown>;
  const keys = Object.keys(v).sort().join(',');
  return (
    v.type === 'STYLE_SWITCH_STATE' &&
    (keys === 'config,readAtEpochMs,seq,status,type' ||
      // an unreadable message may carry the last good read, and only an unreadable one
      (keys === 'config,lastGood,readAtEpochMs,seq,status,type' &&
        v.status === 'unreadable' &&
        lastGoodValid(v.lastGood))) &&
    typeof v.readAtEpochMs === 'number' &&
    Number.isFinite(v.readAtEpochMs) &&
    v.readAtEpochMs > 0 &&
    Number.isSafeInteger(v.seq) &&
    (v.seq as number) >= 0 &&
    (v.status === 'ok' || (v.status === 'unreadable' && v.config === null))
  );
}

type Delivered =
  | { kind: 'ok'; seq: number; raw: unknown; receivedAtMs: number }
  | { kind: 'unreadable'; seq: number; lastGood: SwitchLastGoodReading | null }
  | { kind: 'invalid' };

/** The worker side: takes STYLE_SWITCH_STATE messages and serves the last one as a StyleSwitchSource. */
export function createStyleSwitchWorkerInbox(
  clock: () => number = () => performance.now(),
  wallClock: () => number = () => Date.now()
): {
  receive(input: unknown): boolean;
  source: StyleSwitchSource;
  /** The same delivery, whole, for OptionSwitchHolder (the registered non-style options). */
  optionSource: OptionSwitchSource;
} {
  let last: Delivered | null = null;
  /**
   * The newest configuration the database answered that this inbox has been handed (an ok message, or the lastGood
   * an unreadable message carried), stamped on this worker's clock. An unreadable reading serves it, so a worker
   * that was idle (it never refreshed while the configuration was fresh) or was just replaced still has what to
   * hold. An invalid envelope forgets it: invalid stays strict.
   */
  let lastGood: SwitchLastGoodReading | null = null;
  /** the highest sequence ever accepted; an invalid envelope does not reset it */
  let highestSeq = -1;
  return {
    receive(input: unknown): boolean {
      if ((input as { type?: unknown } | null)?.type !== 'STYLE_SWITCH_STATE') return false;
      if (!styleSwitchMessageValid(input)) {
        last = { kind: 'invalid' };
        lastGood = null;
        return true;
      }
      // an older delivery never replaces a newer one
      if (input.seq <= highestSeq) return true;
      highestSeq = input.seq;
      // the age the reading already has (never negative: a clock step back counts as fresh, the holder still
      // bounds it by its own stale rule from here)
      const ageMs = Math.max(0, wallClock() - input.readAtEpochMs);
      if (input.status === 'ok') {
        lastGood = { raw: input.config, receivedAtMs: clock() - ageMs };
        last = {
          kind: 'ok',
          seq: input.seq,
          raw: input.config,
          receivedAtMs: lastGood.receivedAtMs,
        };
        return true;
      }
      // unreadable: the last good read the main thread carries, on this worker's clock, unless this inbox already
      // holds a newer one
      if (input.lastGood) {
        const carried: SwitchLastGoodReading = {
          raw: input.lastGood.config,
          receivedAtMs: clock() - Math.max(0, wallClock() - input.lastGood.readAtEpochMs),
        };
        if (!lastGood || carried.receivedAtMs > lastGood.receivedAtMs) lastGood = carried;
      }
      last = { kind: 'unreadable', seq: input.seq, lastGood };
      return true;
    },
    source: () => {
      if (!last) return { kind: 'absent' };
      if (last.kind === 'unreadable')
        return {
          kind: 'unreadable',
          lastGood: last.lastGood
            ? { raw: styleConfigOf(last.lastGood.raw), receivedAtMs: last.lastGood.receivedAtMs }
            : null,
        };
      // an invalid envelope is served as a present reading that cannot parse: the holder turns everything off
      if (last.kind === 'invalid') return { kind: 'present', raw: null, receivedAtMs: clock() };
      // a version 2 answer carries the style configuration under `style`; a version 1 answer is it
      return { kind: 'present', raw: styleConfigOf(last.raw), receivedAtMs: last.receivedAtMs };
    },
    optionSource: () => {
      if (!last) return { kind: 'absent' };
      if (last.kind === 'unreadable') return { kind: 'unreadable', lastGood: last.lastGood };
      // an invalid envelope cannot parse: the holder leaves nothing switched (every option at its release default)
      if (last.kind === 'invalid') return { kind: 'present', raw: null, receivedAtMs: clock() };
      return { kind: 'present', raw: last.raw, receivedAtMs: last.receivedAtMs };
    },
  };
}

/** Half the holder's poll: a worker's configuration is at most about 30 s old when it reads it. */
export const STYLE_SWITCH_DELIVERY_MS = STYLE_SWITCH_POLL_MS / 2;
/** A read that has not answered by now counts as failed (the next tick reads again). */
export const STYLE_SWITCH_READ_TIMEOUT_MS = 10_000;
/**
 * One failed read keeps the last delivery (still fresh); the second in a row delivers `unreadable`, which carries
 * the last good read for the workers to hold.
 */
export const STYLE_SWITCH_FAILURES_BEFORE_UNREADABLE = 2;
const REPORT_EVERY_MS = 5 * 60_000;

export interface StyleSwitchDeliveryDeps {
  /** Resolves with the raw database answer; rejects when it cannot be read. */
  read: () => Promise<unknown>;
  /** Posts one message to every decision worker; must not throw for one dead worker. */
  broadcast: (message: StyleSwitchStateMessage) => void;
  intervalMs?: number;
  readTimeoutMs?: number;
  /** wall clock: stamps each message and throttles the warning */
  now?: () => number;
  warn?: (message: string) => void;
}

/**
 * The main-thread side. start() reads at once and then every intervalMs; the timer never holds the process. The
 * promise start() returns settles when that first read has been posted to the workers or has failed (a read that
 * does not answer fails after readTimeoutMs), so the lane can resolve the persisted state before it serves.
 */
export function createStyleSwitchDelivery(deps: StyleSwitchDeliveryDeps): {
  /** Resolves once the first read has been delivered or has failed (HA-10878-1 lifecycle, lane.ts). */
  start(): Promise<void>;
  stop(): void;
  tick(): Promise<void>;
} {
  const intervalMs = deps.intervalMs ?? STYLE_SWITCH_DELIVERY_MS;
  const readTimeoutMs = deps.readTimeoutMs ?? STYLE_SWITCH_READ_TIMEOUT_MS;
  const now = deps.now ?? (() => Date.now());
  const warn = deps.warn ?? ((message: string) => console.warn(message));
  let seq = 0;
  let failures = 0;
  let inFlight = false;
  let stopped = false;
  let lastReported = Number.NEGATIVE_INFINITY;
  /** the last answer the database gave this process, with its read time: carried by every `unreadable` message */
  let lastGood: StyleSwitchLastGood | null = null;
  let timer: ReturnType<typeof setInterval> | null = null;

  const post = (message: StyleSwitchStateMessage): void => {
    try {
      deps.broadcast(message);
    } catch {
      // a worker that could not be reached goes stale: it alarms and holds its last good read on its own
    }
  };

  const tick = async (): Promise<void> => {
    if (inFlight || stopped) return;
    inFlight = true;
    let deadline: ReturnType<typeof setTimeout> | null = null;
    // stamped BEFORE the read (review 06968005 N1): the reading is at least this old, never younger
    const readAt = now();
    try {
      const config = await Promise.race([
        deps.read(),
        new Promise<never>((_, reject) => {
          deadline = setTimeout(
            () => reject(new Error('style switch read timed out')),
            readTimeoutMs
          );
          deadline.unref?.();
        }),
      ]);
      if (stopped) return;
      if (failures > 0)
        warn(`[HorseStyleSwitch] the style switch reads again after ${failures} failed read(s)`);
      failures = 0;
      lastGood = { readAtEpochMs: readAt, config };
      post({ type: 'STYLE_SWITCH_STATE', seq: ++seq, status: 'ok', readAtEpochMs: readAt, config });
    } catch (error) {
      if (stopped) return;
      failures += 1;
      if (failures >= STYLE_SWITCH_FAILURES_BEFORE_UNREADABLE)
        post({
          type: 'STYLE_SWITCH_STATE',
          seq: ++seq,
          status: 'unreadable',
          readAtEpochMs: now(),
          config: null,
          lastGood,
        });
      const at = now();
      // the first failure of an outage is always reported; repeats at most once per REPORT_EVERY_MS
      if (failures === 1 || at - lastReported >= REPORT_EVERY_MS) {
        lastReported = at;
        warn(
          `[HorseStyleSwitch] the style switch could not be read (${failures} in a row); ` +
            (failures >= STYLE_SWITCH_FAILURES_BEFORE_UNREADABLE
              ? lastGood
                ? `the workers hold the last good read (read ${Math.round((at - lastGood.readAtEpochMs) / 1000)} s ago) for at most ${SWITCH_HOLD_LAST_GOOD_MS / 60_000} minutes from that read, then every option goes to its default: `
                : 'there is no good read since this engine started, so every option is at its default: '
              : 'the last delivery stands: ') +
            (error instanceof Error ? error.message : String(error))
        );
      }
    } finally {
      if (deadline) clearTimeout(deadline);
      inFlight = false;
    }
  };

  return {
    start(): Promise<void> {
      if (timer || stopped) return Promise.resolve();
      const first = tick();
      timer = setInterval(() => void tick(), intervalMs);
      timer.unref?.();
      return first;
    },
    stop(): void {
      stopped = true;
      if (timer) clearInterval(timer);
      timer = null;
    },
    tick,
  };
}

type SwitchRpc = (
  fn: 'fn_ca_horse_option_switch_effective' | 'fn_ca_horse_style_switch_effective'
) => PromiseLike<{ data: unknown; error: { message?: string; code?: string } | null }>;

/** PostgREST (PGRST202) and Postgres (42883) both say "no such function" when the migration is not installed. */
const functionMissing = (error: { message?: string; code?: string }): boolean =>
  error.code === 'PGRST202' ||
  error.code === '42883' ||
  /could not find the function|function .* does not exist/i.test(error.message ?? '');

/**
 * The read, over any RPC caller: the wider function (every registered option); ONLY when the database does not
 * have that function yet, the style function it had before (the seven style options keep working, nothing else is
 * switched). Any other failure rejects: the delivery's own failure rule applies and nothing falls back silently.
 */
export async function readSwitchThrough(rpc: SwitchRpc): Promise<unknown> {
  const wide = await rpc('fn_ca_horse_option_switch_effective');
  if (!wide.error) return wide.data;
  if (!functionMissing(wide.error))
    throw new Error(wide.error.message || 'fn_ca_horse_option_switch_effective failed');
  const { data, error } = await rpc('fn_ca_horse_style_switch_effective');
  if (error) throw new Error(error.message || 'fn_ca_horse_style_switch_effective failed');
  return data;
}

/** The production read: the service-role RPC. Imported lazily so the engine module graph does not change. */
export async function readStyleSwitchFromDatabase(): Promise<unknown> {
  const { supabase } = await import('../../services/supabase/client.js');
  return readSwitchThrough((fn) => supabase.rpc(fn));
}

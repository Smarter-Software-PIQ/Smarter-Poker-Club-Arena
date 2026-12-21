// A pacer for requests that are caused by events, not by a person.
//
// A page that answers every realtime row, every broadcast and every scroll
// with its own request asks at the pace of the EVENTS, and a busy minute then
// asks for more than the route accepts (World Hub's limiter: 120 reads and 30
// writes a minute per session; the engine's HUD routes: 60 a minute). The
// refusal reaches the player as "Too many requests" for something they did not
// do. A pacer makes the pace a property of the caller:
//
//   - one request per KEY at a time, and never two starts for a key closer
//     together than `gapMs`; whatever arrives in between becomes ONE trailing
//     request that runs the newest work (never a queue);
//   - at most `maxPerWindow` starts in any `windowMs`, across every key, so a
//     fan-out (one request per conversation, per table, per row) cannot add up
//     past the budget either: the extra waits for a free slot;
//   - `pauseFor(ms)` after a refusal that named a wait (HTTP 429 with
//     Retry-After): nothing starts inside the refused window.
//
// The first event after a quiet spell starts at once (or after `leadMs`, to
// let a burst of rows for one change arrive together), so a single message is
// as quick as it was; only the burst is batched.
//
// Pure: time and timers are injected, so a test fires them by hand.

export function createRequestPacer({
  maxPerWindow,
  windowMs = 60_000,
  gapMs = 0,
  leadMs = 0,
  now = () => Date.now(),
  setTimer = (fn, ms) => setTimeout(fn, ms),
  clearTimer = (id) => clearTimeout(id),
}) {
  if (!(maxPerWindow > 0)) throw new Error('A Pacer Needs A Positive Budget');
  /** Start instants inside the current window, oldest first. */
  const starts = [];
  /** key -> { run, timer, inFlight, lastStartedAt } */
  const entries = new Map();
  let pausedUntil = 0;

  const prune = (at) => {
    while (starts.length && at - starts[0] >= windowMs) starts.shift();
  };

  /** How long until one more start fits the budget and the pause. */
  const budgetWait = (at) => {
    prune(at);
    const slot = starts.length >= maxPerWindow ? starts[starts.length - maxPerWindow] + windowMs : 0;
    return Math.max(0, slot - at, pausedUntil - at);
  };

  const arm = (key, entry, extraMs = 0) => {
    if (entry.timer !== null || entry.inFlight || !entry.run) return;
    const at = now();
    const wait = Math.max(extraMs, entry.lastStartedAt + gapMs - at, budgetWait(at));
    if (wait <= 0) {
      start(key, entry);
      return;
    }
    entry.timer = setTimer(() => {
      entry.timer = null;
      arm(key, entry);
    }, wait);
  };

  const start = (key, entry) => {
    const run = entry.run;
    entry.run = null;
    const at = now();
    entry.lastStartedAt = at;
    starts.push(at);
    entry.inFlight = true;
    const done = () => {
      entry.inFlight = false;
      if (entry.run) arm(key, entry);
      else if (entries.get(key) === entry && gapMs <= 0) entries.delete(key);
    };
    let result;
    try {
      result = run();
    } catch {
      done();
      return;
    }
    Promise.resolve(result).then(done, done);
  };

  return {
    /**
     * Ask for `run` under `key`. A key that is waiting or in flight keeps one
     * pending run: the newest. `run` may return a promise; the key is busy
     * until it settles.
     */
    schedule(key, run) {
      let entry = entries.get(key);
      if (!entry) {
        entry = { run: null, timer: null, inFlight: false, lastStartedAt: -Infinity };
        entries.set(key, entry);
      }
      const fresh = entry.run === null && entry.timer === null && !entry.inFlight;
      entry.run = run;
      arm(key, entry, fresh ? leadMs : 0);
    },
    /** A start made outside the pacer (a person's own click) still uses a slot. */
    note() {
      const at = now();
      prune(at);
      starts.push(at);
    },
    /** Nothing starts for `ms` from now (a refusal's Retry-After). */
    pauseFor(ms) {
      if (!(ms > 0)) return;
      pausedUntil = Math.max(pausedUntil, now() + ms);
      for (const [key, entry] of entries) {
        if (entry.timer === null) continue;
        clearTimer(entry.timer);
        entry.timer = null;
        arm(key, entry);
      }
    },
    /** Whether `key` has a run waiting or in flight. */
    pending(key) {
      const entry = entries.get(key);
      return Boolean(entry && (entry.run || entry.inFlight));
    },
    /** Starts inside the current window. */
    used() {
      prune(now());
      return starts.length;
    },
    /** Drop what `key` is waiting to do (the surface that asked is gone). */
    cancel(key) {
      const entry = entries.get(key);
      if (!entry) return;
      if (entry.timer !== null) clearTimer(entry.timer);
      entry.timer = null;
      entry.run = null;
      if (!entry.inFlight) entries.delete(key);
    },
    /** Drop every waiting run (the surface is gone or its account changed). */
    clear() {
      for (const entry of entries.values()) {
        if (entry.timer !== null) clearTimer(entry.timer);
        entry.timer = null;
        entry.run = null;
      }
      entries.clear();
    },
  };
}

/** Milliseconds a refusal asked the caller to wait; `fallbackMs` when it named none. */
export function retryAfterMs(failure, fallbackMs = 60_000) {
  const seconds = Number(failure?.retryAfter);
  return Number.isFinite(seconds) && seconds > 0 ? Math.ceil(seconds * 1000) : fallbackMs;
}

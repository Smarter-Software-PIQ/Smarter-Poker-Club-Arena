/**
 * ENGINE MEMORY GOVERNOR (Phase 6, 2026-10-31)
 *
 * Production evidence, 2026-10-31: engine eed06fe5 restarted nine times
 * outside a break in 24 hours with /health rssMb 5821 (anon 5702) and
 * heapUsed 769 MB. EngineProcessMemoryHigh fired 10x and
 * EngineCoreOutOfHeadroom 12x, and nothing acted on either. A process that is
 * SIGKILLed loses its in-flight hands and its lease hand-off; a process that
 * sees the ceiling coming can stop growing and hand off on purpose.
 *
 * Two ceilings, measured on whole-process RSS (every isolate, every arena):
 *
 *  - SOFT: stop admitting NEW cash tables (running tables and tournaments are
 *    untouched) and shrink the Horse decision journal archive ring to a
 *    bounded pressure retention, so the writer retires its oldest published
 *    segments instead of growing. Lifted with hysteresis once RSS falls back
 *    below SOFT_RELEASE_RATIO of the soft ceiling.
 *  - HARD: request ONE controlled drain + leader hand-off through the
 *    leadership module's authoritative shutdown (the same path SIGTERM and a
 *    lost lease take: GameServer.stop() releases every lease, then the
 *    supervisor / standby takes over), instead of waiting to be SIGKILLed.
 *    Requires HARD_CONSECUTIVE_SAMPLES samples in a row so one transient
 *    spike cannot hand off a healthy leader.
 *
 * Ceilings:
 *  - MEMORY_LIMIT_MB set (the container/host budget for this process):
 *    soft = 80% of it, hard = 95% of it.
 *  - unset: derives the hard fallback from host/cgroup RAM when readable as
 *    `min(36864, floor(effectiveTotalMb * 0.75))` (and soft = 80% of hard),
 *    so a 32 GB / 30.6 GiB `ccx33` host scales to ~23.5-24.6 GB hard /
 *    ~18.8-19.7 GB soft instead of an unreachable 36,864 MB ceiling, while
 *    64 GB+ hosts clamp at the 36,864 MB owner ceiling (Dan, 2026-11-05
 *    18:25 Chicago, 3x the 12 GB worst case). When host/cgroup RAM is
 *    unavailable, falls back to 29491 MB soft / 36864 MB hard.
 *    RSS here is WHOLE-PROCESS RSS: the horse decision workers,
 *    the equity workers and the journal writers are worker_threads inside
 *    this one process, so their memory is already counted in the figure the
 *    governor samples; the ceiling is not per isolate. The measured steady
 *    state on the current engine is 8.85-10.3 GB whole-process RSS, which
 *    sits well below both the 24 GB ccx33 line and the 36864 MB 64 GB cap,
 *    so "a firing means growth again".
 *  MEMORY_SOFT_CEILING_MB / MEMORY_HARD_CEILING_MB override either directly.
 *
 * MODE (2026-10-31 safety review, before first deploy). Production RSS was
 * 8.85-9.49 GB in steady state on eed06fe5, which was ABOVE the 8192 MB
 * fallback hard line of the time (the line is 36864 MB since 2026-11-05, so
 * steady state now sits below it), and there is one engine instance: a
 * "hand-off" there is a process exit that the supervisor answers with a cold
 * boot (~72 s to dealer ready, every table re-adopted), not a warm standby
 * taking over. Enforcing on first deploy would therefore have turned
 * steady-state memory into a restart loop, and the soft hold would also
 * refuse to re-adopt seated tables after each boot. So nothing acts until an
 * operator opts in:
 *
 *  - MEMORY_GOVERNOR_MODE=observe (DEFAULT, and any unrecognised value):
 *    sample, classify, publish on /health and report the first hard crossing
 *    per process as an alert. Never holds a table, never trims the journal,
 *    never hands off.
 *  - MEMORY_GOVERNOR_MODE=enforce: the soft ceiling holds new tables and
 *    bounds the journal ring. The hard ceiling still only ALERTS unless
 *    MEMORY_GOVERNOR_HARD_ACTION=handoff is also set, and even then never
 *    within MEMORY_GOVERNOR_HANDOFF_MIN_UPTIME_S (default 3600 s) of process
 *    start, so a mis-set ceiling below boot RSS cannot loop faster than that.
 *  - MEMORY_GOVERNOR_MODE=off: no sampling at all.
 *
 * The threshold logic below is pure; the runtime singleton only samples and
 * dispatches.
 */

import { totalmem } from 'node:os';

/* 2026-11-05 18:25 Chicago (Dan): "give the engine 2-3x more memory than it
   will ever need". The 12 GB RSS worst case measured on 71087373 becomes the
   unit: hard = 36864 MB (3x), soft = 80% of it, capped at 75% of effective
   host/cgroup RAM when smaller (e.g. ~23.5-24.6 GB on 32 GB / 30.6 GiB ccx33)
   so the fallback ceiling can never exceed physical RAM. MEMORY_LIMIT_MB still
   overrides both. */
export const MEMORY_GOVERNOR_FALLBACK_HARD_MB = 36864;
export const MEMORY_GOVERNOR_FALLBACK_SOFT_MB = Math.floor(MEMORY_GOVERNOR_FALLBACK_HARD_MB * 0.8);
export const MEMORY_GOVERNOR_HOST_FALLBACK_HARD_RATIO = 0.75;
export const MEMORY_GOVERNOR_SOFT_RATIO = 0.8;
export const MEMORY_GOVERNOR_HARD_RATIO = 0.95;
/** Soft pressure lifts only once RSS is below this share of the soft ceiling. */
export const MEMORY_GOVERNOR_SOFT_RELEASE_RATIO = 0.95;
export const MEMORY_GOVERNOR_HARD_CONSECUTIVE_SAMPLES = 3;
export const MEMORY_GOVERNOR_SAMPLE_MS = 10_000;
/** Under pressure the journal ring keeps this share of its segment allocation. */
export const JOURNAL_PRESSURE_RETENTION_SHARE = 4;
/** ...but never fewer than this many segments of new capture beyond the hold. */
export const JOURNAL_PRESSURE_MIN_RING_SEGMENTS = 50_000;

export type MemoryPressureLevel = 'normal' | 'soft' | 'hard';
export type MemoryGovernorMode = 'off' | 'observe' | 'enforce';
export type MemoryGovernorHardAction = 'alert' | 'handoff';
export const MEMORY_GOVERNOR_DEFAULT_HANDOFF_MIN_UPTIME_S = 3600;

export interface MemoryGovernorPolicy {
  mode: MemoryGovernorMode;
  /** What the hard ceiling does in enforce mode; observe/off never act. */
  hardAction: MemoryGovernorHardAction;
  /** No hand-off before the process has been up this long. */
  handOffMinUptimeS: number;
}

/**
 * The operator's opt-in. Observe-only unless MEMORY_GOVERNOR_MODE=enforce is
 * set exactly; hand-off only with MEMORY_GOVERNOR_HARD_ACTION=handoff too.
 */
export function memoryGovernorPolicy(
  env: Record<string, string | undefined> = process.env
): MemoryGovernorPolicy {
  const rawMode = (env.MEMORY_GOVERNOR_MODE ?? '').trim().toLowerCase();
  const mode: MemoryGovernorMode =
    rawMode === 'enforce' ? 'enforce' : rawMode === 'off' ? 'off' : 'observe';
  const hardAction: MemoryGovernorHardAction =
    mode === 'enforce' && (env.MEMORY_GOVERNOR_HARD_ACTION ?? '').trim().toLowerCase() === 'handoff'
      ? 'handoff'
      : 'alert';
  const rawUptime = env.MEMORY_GOVERNOR_HANDOFF_MIN_UPTIME_S;
  const parsedUptime =
    rawUptime !== undefined && /^[0-9]+$/.test(rawUptime.trim()) ? Number(rawUptime.trim()) : null;
  const handOffMinUptimeS =
    parsedUptime !== null && Number.isSafeInteger(parsedUptime)
      ? parsedUptime
      : MEMORY_GOVERNOR_DEFAULT_HANDOFF_MIN_UPTIME_S;
  return { mode, hardAction, handOffMinUptimeS };
}

/** Whether a journal writer may bound its ring: only an enforcing governor. */
export function journalPressureTrimEnabled(
  env: Record<string, string | undefined> = process.env
): boolean {
  return memoryGovernorPolicy(env).mode === 'enforce';
}

export interface MemoryGovernorThresholds {
  limitMb: number | null;
  softMb: number;
  hardMb: number;
  source: 'memory_limit_env' | 'host_fallback' | 'fallback' | 'explicit';
}

function positiveMb(value: string | undefined): number | null {
  if (value === undefined || value.trim() === '') return null;
  if (!/^[1-9][0-9]*$/.test(value.trim())) return null;
  const n = Number(value.trim());
  return Number.isSafeInteger(n) ? n : null;
}

function detectEffectiveHostTotalMb(): number | null {
  const candidates: number[] = [];
  try {
    const constrained =
      typeof process.constrainedMemory === 'function' ? process.constrainedMemory() : 0;
    if (typeof constrained === 'number' && Number.isFinite(constrained) && constrained > 0) {
      candidates.push(Math.floor(constrained / 1_048_576));
    }
  } catch {
    /* ignore unavailable cgroup constraint */
  }
  try {
    const host = totalmem();
    if (typeof host === 'number' && Number.isFinite(host) && host > 0) {
      candidates.push(Math.floor(host / 1_048_576));
    }
  } catch {
    /* ignore unavailable host RAM */
  }
  const positive = candidates.filter((v) => Number.isSafeInteger(v) && v > 0);
  return positive.length > 0 ? Math.min(...positive) : null;
}

export function memoryGovernorThresholds(
  env: Record<string, string | undefined> = process.env,
  hostTotalMb?: number | null
): MemoryGovernorThresholds {
  const limitMb = positiveMb(env.MEMORY_LIMIT_MB);
  const effectiveTotalMb =
    hostTotalMb === undefined
      ? detectEffectiveHostTotalMb()
      : typeof hostTotalMb === 'number' && Number.isFinite(hostTotalMb) && hostTotalMb > 0
        ? Math.floor(hostTotalMb)
        : null;

  let softMb: number;
  let hardMb: number;
  let source: MemoryGovernorThresholds['source'];

  if (limitMb) {
    softMb = Math.floor(limitMb * MEMORY_GOVERNOR_SOFT_RATIO);
    hardMb = Math.floor(limitMb * MEMORY_GOVERNOR_HARD_RATIO);
    source = 'memory_limit_env';
  } else if (effectiveTotalMb !== null) {
    const scaledHardMb = Math.floor(effectiveTotalMb * MEMORY_GOVERNOR_HOST_FALLBACK_HARD_RATIO);
    if (scaledHardMb < MEMORY_GOVERNOR_FALLBACK_HARD_MB) {
      hardMb = Math.max(2, scaledHardMb);
      softMb = Math.max(1, Math.floor(hardMb * MEMORY_GOVERNOR_SOFT_RATIO));
      source = 'host_fallback';
    } else {
      hardMb = MEMORY_GOVERNOR_FALLBACK_HARD_MB;
      softMb = MEMORY_GOVERNOR_FALLBACK_SOFT_MB;
      source = 'fallback';
    }
  } else {
    hardMb = MEMORY_GOVERNOR_FALLBACK_HARD_MB;
    softMb = MEMORY_GOVERNOR_FALLBACK_SOFT_MB;
    source = 'fallback';
  }

  const softOverride = positiveMb(env.MEMORY_SOFT_CEILING_MB);
  const hardOverride = positiveMb(env.MEMORY_HARD_CEILING_MB);
  if (softOverride) {
    softMb = softOverride;
    source = 'explicit';
  }
  if (hardOverride) {
    hardMb = hardOverride;
    source = 'explicit';
  }
  // A hard ceiling at or below the soft one would hand off before ever
  // shedding load: the hard line always sits above the soft one.
  if (hardMb <= softMb) hardMb = softMb + 1;
  return { limitMb, softMb, hardMb, source };
}

/** Stateless level of one sample: what a worker thread can ask on its own. */
export function memoryPressureLevel(
  rssMb: number,
  thresholds: MemoryGovernorThresholds
): MemoryPressureLevel {
  if (!Number.isFinite(rssMb) || rssMb < 0) return 'normal';
  if (rssMb >= thresholds.hardMb) return 'hard';
  if (rssMb >= thresholds.softMb) return 'soft';
  return 'normal';
}

/**
 * The journal ring's segment bound while memory is under pressure, or null
 * when the configured allocation applies. Never below the evidence hold plus
 * a working ring, so pressure shrinks new capture and never the held window.
 */
export function journalPressureRetentionSegments(
  level: MemoryPressureLevel,
  maxSegments: number,
  heldSegments: number
): number | null {
  if (level === 'normal') return null;
  const share = Math.floor(maxSegments / JOURNAL_PRESSURE_RETENTION_SHARE);
  const floor = Math.max(0, heldSegments) + JOURNAL_PRESSURE_MIN_RING_SEGMENTS;
  return Math.min(maxSegments, Math.max(share, floor));
}

export interface MemoryGovernorState {
  level: MemoryPressureLevel;
  /** Consecutive samples at or above the hard ceiling. */
  hardStreak: number;
  handOffRequested: boolean;
}

export interface MemoryGovernorDecision {
  state: MemoryGovernorState;
  admitNewTables: boolean;
  trimJournal: boolean;
  /** True exactly once: on the sample that crosses the hard streak. */
  requestHandOff: boolean;
}

export const INITIAL_MEMORY_GOVERNOR_STATE: MemoryGovernorState = Object.freeze({
  level: 'normal',
  hardStreak: 0,
  handOffRequested: false,
});

/** One governor step: pure, with soft hysteresis and a hard streak. */
export function stepMemoryGovernor(
  previous: MemoryGovernorState,
  rssMb: number,
  thresholds: MemoryGovernorThresholds
): MemoryGovernorDecision {
  const raw = memoryPressureLevel(rssMb, thresholds);
  let level: MemoryPressureLevel = raw;
  // Hysteresis: once under pressure, stay there until RSS is clearly below.
  if (
    raw === 'normal' &&
    previous.level !== 'normal' &&
    rssMb >= thresholds.softMb * MEMORY_GOVERNOR_SOFT_RELEASE_RATIO
  )
    level = 'soft';
  const hardStreak = raw === 'hard' ? previous.hardStreak + 1 : 0;
  const requestHandOff =
    !previous.handOffRequested && hardStreak >= MEMORY_GOVERNOR_HARD_CONSECUTIVE_SAMPLES;
  return {
    state: {
      level,
      hardStreak,
      handOffRequested: previous.handOffRequested || requestHandOff,
    },
    admitNewTables: level === 'normal',
    trimJournal: level !== 'normal',
    requestHandOff,
  };
}

export interface MemoryGovernorHealth {
  /** off | observe | enforce: observe classifies and alerts, never acts. */
  mode: MemoryGovernorMode;
  /** alert | handoff: what the hard ceiling does when enforcing. */
  hardAction: MemoryGovernorHardAction;
  level: MemoryPressureLevel;
  admittingNewTables: boolean;
  journalTrimRequested: boolean;
  /** True once a hand-off was actually requested (enforce + handoff only). */
  handOffRequested: boolean;
  /** True once the hard streak was reached, whether or not it acted. */
  hardCeilingReached: boolean;
  /** Hard streaks reached but not acted on (observe, alert, uptime guard). */
  handOffsWithheld: number;
  hardStreak: number;
  rssMb: number | null;
  softCeilingMb: number;
  hardCeilingMb: number;
  limitMb: number | null;
  thresholdSource: MemoryGovernorThresholds['source'];
  handOffMinUptimeS: number;
  lastSampleAt: string | null;
  /** When the current non-normal episode began, or null. */
  pressureSince: string | null;
  softEpisodes: number;
}

/**
 * Runtime holder. GameServer starts it on the leader; the cash admission
 * paths read admitsNewTables(); the hand-off callback is the leadership
 * module's authoritative shutdown. Only MEMORY_GOVERNOR_MODE=enforce lets it
 * act (see the MODE note at the top of this file).
 */
export class MemoryGovernor {
  private state: MemoryGovernorState = { ...INITIAL_MEMORY_GOVERNOR_STATE };
  private thresholds: MemoryGovernorThresholds;
  private readonly policy: MemoryGovernorPolicy;
  private lastRssMb: number | null = null;
  private lastSampleAt: number | null = null;
  private pressureSince: number | null = null;
  private softEpisodes = 0;
  private handOffRequested = false;
  private hardCeilingReached = false;
  private handOffsWithheld = 0;
  private uptimeGuardAlerted = false;
  private readonly startedAt: number;
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(
    private readonly options: {
      sampleRssBytes: () => number;
      onHandOff: (reason: string) => void;
      /** The hard ceiling was reached and NOT acted on (detection only). */
      onHardCeilingWithheld?: (reason: string) => void;
      onPressureChange?: (level: MemoryPressureLevel, rssMb: number, enforcing: boolean) => void;
      env?: Record<string, string | undefined>;
      /** Optional host/cgroup RAM ceiling in MB for deterministic fallback sizing. */
      hostTotalMb?: number | null;
      now?: () => number;
      /** Process start (ms epoch) for the hand-off uptime guard. */
      processStartedAt?: number;
    }
  ) {
    const env = options.env ?? process.env;
    this.thresholds = memoryGovernorThresholds(env, options.hostTotalMb);
    this.policy = memoryGovernorPolicy(env);
    this.startedAt = options.processStartedAt ?? (options.now ?? Date.now)();
  }

  private get enforcing(): boolean {
    return this.policy.mode === 'enforce';
  }

  sample(): MemoryGovernorDecision {
    const now = (this.options.now ?? Date.now)();
    let rssMb: number;
    try {
      rssMb = this.options.sampleRssBytes() / 1e6;
    } catch {
      rssMb = Number.NaN;
    }
    const decision = stepMemoryGovernor(this.state, rssMb, this.thresholds);
    const before = this.state.level;
    this.state = decision.state;
    this.lastRssMb = Number.isFinite(rssMb) ? Math.round(rssMb) : null;
    this.lastSampleAt = now;
    if (before === 'normal' && decision.state.level !== 'normal') {
      this.pressureSince = now;
      this.softEpisodes++;
    } else if (decision.state.level === 'normal') {
      this.pressureSince = null;
    }
    if (before !== decision.state.level)
      this.options.onPressureChange?.(decision.state.level, this.lastRssMb ?? -1, this.enforcing);
    let requestHandOff = false;
    if (decision.requestHandOff) {
      this.hardCeilingReached = true;
      const reason =
        `memory hard ceiling: rss ${this.lastRssMb} MB >= ${this.thresholds.hardMb} MB for ` +
        `${MEMORY_GOVERNOR_HARD_CONSECUTIVE_SAMPLES} samples`;
      const uptimeS = (now - this.startedAt) / 1000;
      if (!this.enforcing || this.policy.hardAction !== 'handoff') {
        this.handOffsWithheld++;
        this.options.onHardCeilingWithheld?.(
          `${reason}; mode=${this.policy.mode} hardAction=${this.policy.hardAction}: not acting`
        );
      } else if (uptimeS < this.policy.handOffMinUptimeS) {
        // Withheld, and the latch is re-armed so the next sustained streak
        // after the guard expires can still act.
        // Alerted once per process, not every streak.
        this.handOffsWithheld++;
        this.state = { ...this.state, handOffRequested: false, hardStreak: 0 };
        if (!this.uptimeGuardAlerted) {
          this.uptimeGuardAlerted = true;
          this.options.onHardCeilingWithheld?.(
            `${reason}; uptime ${Math.floor(uptimeS)} s < ${this.policy.handOffMinUptimeS} s guard: not acting`
          );
        }
      } else {
        requestHandOff = true;
        this.handOffRequested = true;
        this.options.onHandOff(reason);
      }
    }
    return {
      state: this.state,
      admitNewTables: this.enforcing ? decision.admitNewTables : true,
      trimJournal: this.enforcing ? decision.trimJournal : false,
      requestHandOff,
    };
  }

  admitsNewTables(): boolean {
    return !this.enforcing || this.state.level === 'normal';
  }

  start(intervalMs = MEMORY_GOVERNOR_SAMPLE_MS): void {
    if (this.timer || this.policy.mode === 'off') return;
    this.timer = setInterval(() => this.sample(), intervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  health(): MemoryGovernorHealth {
    const iso = (t: number | null) => (t === null ? null : new Date(t).toISOString());
    return {
      mode: this.policy.mode,
      hardAction: this.policy.hardAction,
      level: this.state.level,
      admittingNewTables: this.admitsNewTables(),
      journalTrimRequested: this.enforcing && this.state.level !== 'normal',
      handOffRequested: this.handOffRequested,
      hardCeilingReached: this.hardCeilingReached,
      handOffsWithheld: this.handOffsWithheld,
      hardStreak: this.state.hardStreak,
      rssMb: this.lastRssMb,
      softCeilingMb: this.thresholds.softMb,
      hardCeilingMb: this.thresholds.hardMb,
      limitMb: this.thresholds.limitMb,
      thresholdSource: this.thresholds.source,
      handOffMinUptimeS: this.policy.handOffMinUptimeS,
      lastSampleAt: iso(this.lastSampleAt),
      pressureSince: iso(this.pressureSince),
      softEpisodes: this.softEpisodes,
    };
  }
}

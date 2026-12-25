/**
 * REAL-TIME INTEGRITY GUARD & NON-BLOCKING RTA BEHAVIORAL TELEMETRY (2026-12-12)
 *
 * Two engine-side security primitives that feed the existing operator integrity
 * review queue (`public.anti_cheat_flags`, consumed by #13184's queue):
 *
 *   1. RealtimeCollusionGuard: tracks active human seats/connections per table
 *      by usable client IP (`isUsableClientIp`) and optional normalized device
 *      fingerprint (`x-device-fingerprint` header or `?dfp=`). When two
 *      different non-Horse accounts arrive at the same table from the same
 *      usable IP or device fingerprint:
 *        - ALWAYS emits a deduplicated, rate-limited, fire-and-forget flag into
 *          `public.anti_cheat_flags` (`ip_conflict` or `multi_account`).
 *        - Optionally blocks (`blocked: true`) when the table has
 *          `ipRestricted: true` or `ENGINE_COLLUSION_GUARD_MODE=block`.
 *        - NEVER flags or blocks Horses (`isHorse === true`), never flags the
 *          same account reconnecting, and never matches loopback/unknown IPs.
 *
 *   2. RtaBehavioralMonitor: strictly non-blocking, flag-only behavioral
 *      telemetry for human players (NEVER auto-bans, NEVER rejects actions,
 *      NEVER touches Horses):
 *        - Low-variance robotic decision timing (after >= 15 non-trivial
 *          decisions with low CV <= 0.08 in 1.2s..15s mean band -> `bot_timing`)
 *          or sustained sub-250ms complex decision bursts (`bot_speed`).
 *        - Repeated turn-correlated client focus loss (`blur` /
 *          `visibility_hidden` while on turn -> `bot_pattern`).
 *
 * Kept outside the Horse decision worker closure so Horse evaluation workers
 * never import database or alert modules.
 */

import type { IncomingMessage } from 'node:http';

export type CollusionGuardMode = 'flag' | 'block';

export interface IntegrityFlagRow {
  player_id: string;
  club_id: string | null;
  table_id: string | null;
  flag_type: 'ip_conflict' | 'multi_account' | 'bot_timing' | 'bot_pattern' | 'bot_speed';
  reason: string;
  severity: 'low' | 'medium' | 'high';
  status: 'open';
}

export type IntegrityFlagSink = (row: IntegrityFlagRow) => Promise<void> | void;

export interface CollusionParticipant {
  userId: string;
  tableId: string;
  clubId: string | null;
  clientIp: string | null;
  deviceFingerprint: string | null;
  isHorse?: boolean;
  ipRestricted?: boolean;
  mode?: CollusionGuardMode;
}

export interface CollusionMatch {
  partnerUserId: string;
  kind: 'same_ip' | 'same_device';
}

export interface CollusionEvaluation {
  blocked: boolean;
  flagged: boolean;
  reason: 'collusion_same_ip' | 'collusion_same_device' | null;
  matches: CollusionMatch[];
}

export interface DecisionTimingSample {
  userId: string;
  tableId: string;
  clubId?: string | null;
  decisionMs: number;
  action: string;
  isHorse?: boolean;
  now?: number;
}

export interface FocusTelemetrySample {
  userId: string;
  tableId: string | null;
  clubId?: string | null;
  event: 'blur' | 'visibility_hidden';
  duringTurn: boolean;
  isHorse?: boolean;
  now?: number;
}

const UNUSABLE_IPS = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1', 'unknown', '']);
const DEVICE_FP_RE = /^[A-Za-z0-9._:-]{16,128}$/;
const PLACEHOLDER_FPS = new Set(['unknown', 'null', 'undefined', 'none', '0000000000000000']);

const FLAG_COOLDOWN_MS = 6 * 60 * 60_000; // 6 hours per (key)
const MAX_COOLDOWN_ENTRIES = 10_000;
const MAX_TRACKED_TABLES = 5_000;
const MAX_TRACKED_RTA_SESSIONS = 5_000;
const MAX_TIMING_WINDOW = 30;
const MIN_TIMING_SAMPLES = 15;
const ROBOTIC_CV_THRESHOLD = 0.08;
const ROBOTIC_MEAN_MIN_MS = 1_200;
const ROBOTIC_MEAN_MAX_MS = 15_000;
const FAST_ACTION_MS = 250;
const FAST_ACTION_MIN_COUNT = 12;
const FOCUS_WINDOW_MS = 15 * 60_000;
const FOCUS_MIN_INTERVAL_MS = 5_000;
const FOCUS_TURN_MIN_EVENTS = 8;
const FOCUS_TURN_CORRELATION_MIN = 0.7;

export function isUsableIp(ip: string | null | undefined): ip is string {
  return typeof ip === 'string' && !UNUSABLE_IPS.has(ip.trim().toLowerCase());
}

export function normalizeDeviceFingerprint(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!DEVICE_FP_RE.test(trimmed)) return null;
  if (PLACEHOLDER_FPS.has(trimmed.toLowerCase())) return null;
  return trimmed.toLowerCase();
}

/** Extract an optional normalized device fingerprint from upgrade headers or `?dfp=`. */
export function extractDeviceFingerprint(req: IncomingMessage, url?: URL | null): string | null {
  const hdr = req.headers['x-device-fingerprint'];
  const headerVal = Array.isArray(hdr) ? hdr[0] : hdr;
  const fromHeader = normalizeDeviceFingerprint(headerVal);
  if (fromHeader) return fromHeader;
  const fromQuery = url?.searchParams.get('dfp');
  return normalizeDeviceFingerprint(fromQuery);
}

export function configuredCollusionGuardMode(): CollusionGuardMode {
  return process.env.ENGINE_COLLUSION_GUARD_MODE === 'block' ? 'block' : 'flag';
}

async function defaultFlagSink(row: IntegrityFlagRow): Promise<void> {
  try {
    const { supabase } = await import('../services/supabase/client.js');
    const { error } = await supabase.from('anti_cheat_flags').insert(row);
    if (error && error.code !== '23505') {
      console.warn('[RealtimeIntegrity] anti_cheat_flags insert failed:', error.message);
    }
  } catch (err: unknown) {
    console.warn(
      '[RealtimeIntegrity] anti_cheat_flags insert threw:',
      (err as Error)?.message ?? err
    );
  }
}

function recordCooldown(map: Map<string, number>, key: string, now: number): boolean {
  const prev = map.get(key);
  if (prev !== undefined && now - prev < FLAG_COOLDOWN_MS) return false;
  if (map.size >= MAX_COOLDOWN_ENTRIES) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
  map.set(key, now);
  return true;
}

interface ActiveSeatEntry {
  userId: string;
  clubId: string | null;
  ipNorm: string | null;
  fpNorm: string | null;
  updatedAt: number;
}

export class RealtimeCollusionGuard {
  private readonly tables = new Map<string, Map<string, ActiveSeatEntry>>();
  private readonly cooldowns = new Map<string, number>();
  private readonly sink: IntegrityFlagSink;
  private readonly now: () => number;

  constructor(opts: { sink?: IntegrityFlagSink; now?: () => number } = {}) {
    this.sink = opts.sink ?? defaultFlagSink;
    this.now = opts.now ?? (() => Date.now());
  }

  /**
   * Check an arriving human seat/connection against active seats on `tableId`
   * WITHOUT mutating `this.tables`. Call `commitSeat()` only after the socket
   * or subscription is registered with its close/unsubscribe teardown so
   * aborted upgrades or socket-cap refusals can never leave phantom seats.
   */
  checkArrival(input: CollusionParticipant): CollusionEvaluation {
    if (input.isHorse === true) {
      return { blocked: false, flagged: false, reason: null, matches: [] };
    }

    const ipNorm = isUsableIp(input.clientIp) ? input.clientIp.trim().toLowerCase() : null;
    const fpNorm = normalizeDeviceFingerprint(input.deviceFingerprint);
    const now = this.now();

    const tableMap = this.tables.get(input.tableId);
    const matches: CollusionMatch[] = [];

    if (tableMap && (ipNorm || fpNorm)) {
      for (const [otherUserId, other] of tableMap) {
        if (otherUserId === input.userId) continue;
        if (ipNorm && other.ipNorm && other.ipNorm === ipNorm) {
          matches.push({ partnerUserId: otherUserId, kind: 'same_ip' });
        }
        if (fpNorm && other.fpNorm && other.fpNorm === fpNorm) {
          matches.push({ partnerUserId: otherUserId, kind: 'same_device' });
        }
      }
    }

    const effectiveMode =
      input.mode ?? (input.ipRestricted ? 'block' : configuredCollusionGuardMode());
    const hasDeviceMatch = matches.some((m) => m.kind === 'same_device');
    const hasIpMatch = matches.some((m) => m.kind === 'same_ip');
    const reason = hasDeviceMatch
      ? 'collusion_same_device'
      : hasIpMatch
        ? 'collusion_same_ip'
        : null;
    const blocked = matches.length > 0 && effectiveMode === 'block';

    if (matches.length > 0) {
      for (const match of matches) {
        this.emitCollusionFlags(input, match, blocked, now);
      }
    }

    return {
      blocked,
      flagged: matches.length > 0,
      reason,
      matches,
    };
  }

  /**
   * Record an admitted human participant on `tableId`. Must only be called once
   * the connection/subscription is live and wired to call `releaseSeat()`.
   */
  commitSeat(
    input: Pick<
      CollusionParticipant,
      'userId' | 'tableId' | 'clubId' | 'clientIp' | 'deviceFingerprint' | 'isHorse'
    >
  ): void {
    if (input.isHorse === true) return;
    const ipNorm = isUsableIp(input.clientIp) ? input.clientIp.trim().toLowerCase() : null;
    const fpNorm = normalizeDeviceFingerprint(input.deviceFingerprint);
    if (!ipNorm && !fpNorm) return;

    let tableMap = this.tables.get(input.tableId);
    if (!tableMap) {
      if (this.tables.size >= MAX_TRACKED_TABLES) {
        const oldest = this.tables.keys().next().value;
        if (oldest !== undefined) this.tables.delete(oldest);
      }
      tableMap = new Map();
      this.tables.set(input.tableId, tableMap);
    }
    tableMap.set(input.userId, {
      userId: input.userId,
      clubId: input.clubId,
      ipNorm,
      fpNorm,
      updatedAt: this.now(),
    });
  }

  /**
   * Single-step check + commit helper for callers that own immediate teardown.
   * Transport upgrade paths should use `checkArrival()` + post-admission `commitSeat()`.
   */
  evaluateArrival(input: CollusionParticipant): CollusionEvaluation {
    const verdict = this.checkArrival(input);
    if (!verdict.blocked) {
      this.commitSeat(input);
    }
    return verdict;
  }

  releaseSeat(tableId: string, userId: string): void {
    const tableMap = this.tables.get(tableId);
    if (!tableMap) return;
    tableMap.delete(userId);
    if (tableMap.size === 0) this.tables.delete(tableId);
  }

  releaseTable(tableId: string): void {
    this.tables.delete(tableId);
  }

  releaseUser(userId: string): void {
    for (const [tableId, tableMap] of this.tables) {
      if (tableMap.delete(userId) && tableMap.size === 0) {
        this.tables.delete(tableId);
      }
    }
  }

  private emitCollusionFlags(
    input: CollusionParticipant,
    match: CollusionMatch,
    blocked: boolean,
    now: number
  ): void {
    const pairKey = [input.userId, match.partnerUserId].sort().join(':');
    const flagType = match.kind === 'same_device' ? 'multi_account' : 'ip_conflict';
    const cooldownKey = `${input.tableId}|${pairKey}|${match.kind}`;
    if (!recordCooldown(this.cooldowns, cooldownKey, now)) return;

    const actionVerb = blocked ? 'blocked' : 'flagged';
    const label = match.kind === 'same_device' ? 'shared device fingerprint' : 'shared IP address';
    for (const [playerId, partnerId] of [
      [input.userId, match.partnerUserId],
      [match.partnerUserId, input.userId],
    ]) {
      const row: IntegrityFlagRow = {
        player_id: playerId,
        club_id: input.clubId,
        table_id: input.tableId,
        flag_type: flagType,
        severity: match.kind === 'same_device' ? 'high' : 'medium',
        status: 'open',
        reason: `[realtime-collusion:${match.kind}:${partnerId}] Real-time ${label} match on table ${input.tableId} (${actionVerb}; review only)`,
      };
      void Promise.resolve(this.sink(row)).catch(() => {
        /* non-blocking */
      });
    }
  }
}

interface RtaTimingState {
  clubId: string | null;
  latenciesMs: number[];
  fastComplexCount: number;
  lastActionAtMs: number | null;
}

interface RtaFocusEvent {
  at: number;
  duringTurn: boolean;
}

interface RtaFocusState {
  clubId: string | null;
  tableId: string | null;
  events: RtaFocusEvent[];
}

export class RtaBehavioralMonitor {
  private readonly timing = new Map<string, RtaTimingState>();
  private readonly focus = new Map<string, RtaFocusState>();
  private readonly focusLastAcceptedAt = new Map<string, number>();
  private readonly cooldowns = new Map<string, number>();
  private readonly sink: IntegrityFlagSink;
  private readonly now: () => number;

  constructor(opts: { sink?: IntegrityFlagSink; now?: () => number } = {}) {
    this.sink = opts.sink ?? defaultFlagSink;
    this.now = opts.now ?? (() => Date.now());
  }

  /**
   * Non-blocking human decision timing observation.
   * Flag-only: never rejects an action, never auto-bans, never touches Horses.
   */
  recordDecisionTiming(sample: DecisionTimingSample): {
    flagged: boolean;
    signal?: 'bot_timing' | 'bot_speed';
  } {
    if (sample.isHorse === true) return { flagged: false };
    const now = sample.now ?? this.now();
    const key = `${sample.tableId}|${sample.userId}`;
    let state = this.timing.get(key);
    if (!state) {
      if (this.timing.size >= MAX_TRACKED_RTA_SESSIONS) {
        const oldest = this.timing.keys().next().value;
        if (oldest !== undefined) this.timing.delete(oldest);
      }
      state = {
        clubId: sample.clubId ?? null,
        latenciesMs: [],
        fastComplexCount: 0,
        lastActionAtMs: null,
      };
      this.timing.set(key, state);
    } else if (sample.clubId) {
      state.clubId = sample.clubId;
    }

    const ms = sample.decisionMs;
    state.lastActionAtMs = now;
    if (!Number.isFinite(ms) || ms < 50 || ms > 60_000) return { flagged: false };

    state.latenciesMs.push(ms);
    if (state.latenciesMs.length > MAX_TIMING_WINDOW) {
      state.latenciesMs.shift();
    }

    const actionLower = sample.action.toLowerCase();
    const isComplex = actionLower === 'raise' || actionLower === 'bet' || actionLower === 'call';
    if (isComplex && ms < FAST_ACTION_MS) {
      state.fastComplexCount++;
    } else if (isComplex && state.fastComplexCount > 0) {
      state.fastComplexCount = Math.max(0, state.fastComplexCount - 1);
    }

    if (state.latenciesMs.length < MIN_TIMING_SAMPLES) {
      return { flagged: false };
    }

    const recent = state.latenciesMs.slice(-MIN_TIMING_SAMPLES);
    const mean = recent.reduce((acc, v) => acc + v, 0) / recent.length;
    const variance = recent.reduce((acc, v) => acc + (v - mean) ** 2, 0) / recent.length;
    const stddev = Math.sqrt(variance);
    const cv = mean > 0 ? stddev / mean : 1;

    if (mean >= ROBOTIC_MEAN_MIN_MS && mean <= ROBOTIC_MEAN_MAX_MS && cv <= ROBOTIC_CV_THRESHOLD) {
      this.emitFlag(
        {
          player_id: sample.userId,
          club_id: state.clubId,
          table_id: sample.tableId,
          flag_type: 'bot_timing',
          severity: 'medium',
          status: 'open',
          reason: `[rta-telemetry:low-variance-timing] Abnormal low-variance decision cadence across ${recent.length} decisions (mean=${Math.round(mean)}ms, cv=${cv.toFixed(3)}; flag-only review)`,
        },
        `${sample.userId}|bot_timing`,
        now
      );
      return { flagged: true, signal: 'bot_timing' };
    }

    if (state.fastComplexCount >= FAST_ACTION_MIN_COUNT) {
      this.emitFlag(
        {
          player_id: sample.userId,
          club_id: state.clubId,
          table_id: sample.tableId,
          flag_type: 'bot_speed',
          severity: 'medium',
          status: 'open',
          reason: `[rta-telemetry:fast-complex-actions] ${state.fastComplexCount} consecutive sub-${FAST_ACTION_MS}ms bet/raise/call decisions (flag-only review)`,
        },
        `${sample.userId}|bot_speed`,
        now
      );
      return { flagged: true, signal: 'bot_speed' };
    }

    return { flagged: false };
  }

  /**
   * Non-blocking client focus-loss / tab-switch telemetry.
   * Flags repeated focus loss strongly correlated with active decision turns.
   * State, throttling, and cooldowns are keyed strictly per `userId` (never
   * per client-supplied tableId) so rotating tableIds cannot amplify DB writes
   * or evict other players' state.
   */
  recordFocusTelemetry(sample: FocusTelemetrySample): {
    flagged: boolean;
    signal?: 'bot_pattern';
  } {
    if (sample.isHorse === true) return { flagged: false };
    const now = sample.now ?? this.now();
    const key = sample.userId;
    const prevAccepted = this.focusLastAcceptedAt.get(key);
    if (prevAccepted !== undefined && now - prevAccepted < FOCUS_MIN_INTERVAL_MS) {
      return { flagged: false };
    }
    if (this.focusLastAcceptedAt.size >= MAX_TRACKED_RTA_SESSIONS) {
      const oldest = this.focusLastAcceptedAt.keys().next().value;
      if (oldest !== undefined) this.focusLastAcceptedAt.delete(oldest);
    }
    this.focusLastAcceptedAt.set(key, now);

    let state = this.focus.get(key);
    if (!state) {
      if (this.focus.size >= MAX_TRACKED_RTA_SESSIONS) {
        const oldest = this.focus.keys().next().value;
        if (oldest !== undefined) this.focus.delete(oldest);
      }
      state = {
        clubId: sample.clubId ?? null,
        tableId: sample.tableId,
        events: [],
      };
      this.focus.set(key, state);
    } else {
      if (sample.clubId !== undefined) state.clubId = sample.clubId;
      if (sample.tableId !== null) state.tableId = sample.tableId;
    }

    const cutoff = now - FOCUS_WINDOW_MS;
    state.events = state.events.filter((e) => e.at >= cutoff);
    state.events.push({ at: now, duringTurn: sample.duringTurn });
    if (state.events.length > MAX_TIMING_WINDOW) {
      state.events.shift();
    }

    const onTurnCount = state.events.filter((e) => e.duringTurn).length;
    const correlation = state.events.length > 0 ? onTurnCount / state.events.length : 0;
    if (onTurnCount >= FOCUS_TURN_MIN_EVENTS && correlation >= FOCUS_TURN_CORRELATION_MIN) {
      this.emitFlag(
        {
          player_id: sample.userId,
          club_id: state.clubId,
          table_id: state.tableId,
          flag_type: 'bot_pattern',
          severity: 'low',
          status: 'open',
          reason: `[rta-telemetry:focus-loss-correlation] ${onTurnCount}/${state.events.length} focus-loss (${sample.event}) events occurred on active turn within 15m (flag-only review)`,
        },
        `${sample.userId}|bot_pattern`,
        now
      );
      return { flagged: true, signal: 'bot_pattern' };
    }

    return { flagged: false };
  }

  private emitFlag(row: IntegrityFlagRow, cooldownKey: string, now: number): void {
    if (!recordCooldown(this.cooldowns, cooldownKey, now)) return;
    void Promise.resolve(this.sink(row)).catch(() => {
      /* non-blocking */
    });
  }
}

export const realtimeCollusionGuard = new RealtimeCollusionGuard();
export const rtaBehavioralMonitor = new RtaBehavioralMonitor();

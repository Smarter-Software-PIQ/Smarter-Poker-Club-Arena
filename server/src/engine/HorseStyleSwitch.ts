/**
 * STYLE READ LIVE SWITCH (2026-11-13). Each style option has a runtime state: off, shadow, canary or on.
 *
 * - The SOURCE DEFAULT is off for every option (STYLE_SWITCH_SOURCE_DEFAULT). It wins whenever no runtime
 *   configuration is present.
 * - A runtime configuration is read through a StyleSwitchSource at most once per STYLE_SWITCH_POLL_MS (the 60 s
 *   cadence of the existing runtime policy read, HorseFleetPolicy POLICY_TTL_MS), so a switch-off takes effect at
 *   the first decision after the next read, within one poll interval.
 * - A configuration that is not exactly the documented shape FAILS SAFE TO OFF for every option (unlike the fleet
 *   policy, which fails open: a style option that cannot be confirmed stays off). So does a worker that has never
 *   been handed a configuration the database answered.
 * - A configuration that CANNOT BE READ, or whose deliveries stopped (stale), HOLDS THE LAST GOOD READ (2026-12-13,
 *   lead-20 ruling, LastGoodSwitchRead below): the states the operator last verified stay in force, the unreadable
 *   or stale alarm fires at every check with style_switch_config_held_last_good_seen, and only after
 *   SWITCH_HOLD_LAST_GOOD_MS (30 minutes) without a readable configuration does every option go off, with
 *   style_switch_config_hold_expired_seen.
 * - Every state change of an option fires style_switch_<option>_<state>_seen (the option and the new state are in the
 *   receipt name; brain telemetry carries counters only).
 *
 * WHERE THE CONFIGURATION COMES FROM: no existing runtime configuration path carries a per-option state (the fleet
 * policy RPC has fixed fields and fails open; the feature and phase authorities are selected at a protected release
 * and never read a database row). The table ca_horse_style_switch and the read fn_ca_horse_style_switch_effective
 * (migration 20261113201841) carry it; the main thread reads them and delivers the configuration to every worker
 * (horseDecision/styleSwitchDelivery.ts). A worker that has been delivered nothing reports `absent`, so the source
 * default (off) holds.
 *
 * CANARY: 'canary' is on for the Horses whose stable bucket (sha256 of `style-canary-v1:` + the lower-cased Horse
 * id, first 32 bits, modulo 10) is 0, about one Horse in ten, and shadow for every other Horse. The bucket is fixed
 * by the Horse id alone, so it is deterministic across processes and restarts. This is the one recorded exception
 * to "one effective configuration for all Horses", and it exists only while an option is in canary.
 */
import { createHash } from 'node:crypto';

export const STYLE_SWITCH_OPTIONS = [
  'styleValueBettorNotManiac',
  'styleBigBetHonesty',
  'styleRaiseRespect',
  'styleTightReRaiserRespect',
  'styleFoldRatePreRepair',
  'styleValueExtraction',
  'styleFoldBluff',
] as const;
export type StyleSwitchOption = (typeof STYLE_SWITCH_OPTIONS)[number];
export const STYLE_SWITCH_STATES = ['off', 'shadow', 'canary', 'on'] as const;
export type StyleSwitchState = (typeof STYLE_SWITCH_STATES)[number];
export type StyleSwitchStates = Readonly<Record<StyleSwitchOption, StyleSwitchState>>;

/** The source default: every option off. */
export const STYLE_SWITCH_SOURCE_DEFAULT: StyleSwitchStates = Object.freeze(
  Object.fromEntries(STYLE_SWITCH_OPTIONS.map((o) => [o, 'off'])) as Record<
    StyleSwitchOption,
    StyleSwitchState
  >
);
const ALL_OFF = STYLE_SWITCH_SOURCE_DEFAULT;

/** The receipt family of state changes: style_switch_<option>_<state>_seen. */
const STYLE_SWITCH_RECEIPT = 'style_switch';

/** The existing runtime policy cadence (HorseFleetPolicy POLICY_TTL_MS): one read per minute at most. */
export const STYLE_SWITCH_POLL_MS = 60_000;

/**
 * L1 (review 64466c83): a configuration delivered longer ago than two poll intervals is stale. The age is measured on
 * the holder's own (monotonic) clock: the source reports when it received the configuration (receivedAtMs) on that
 * clock. Since 2026-12-13 a stale configuration raises its alarm at every check and is HELD (see
 * SWITCH_HOLD_LAST_GOOD_MS); it no longer drops every option at 120 s.
 */
export const STYLE_SWITCH_STALE_MS = 2 * STYLE_SWITCH_POLL_MS;

/**
 * HOLD THE LAST GOOD READ (2026-12-13, lead-20 ruling).
 *
 * WHAT HAPPENED: on 2026-12-13 about 4:31 to 4:33:33 AM Chicago the engine could not reach the database for about
 * 2.5 minutes. After two failed 30 s reads the main thread told every decision worker `unreadable`, and all 8
 * workers dropped all 105 switched options to their release default until the database answered again: 49 fixes the
 * operator had switched ON went off (the PLO over-fold fix among them) and options switched OFF for losing went back
 * to whatever the code defaults to. Three Horse-only hands were touched. At a busy hour the same blip would have
 * silently changed how every Horse plays against people.
 *
 * THE RULE NOW: a configuration that cannot be read, or that has gone stale because reads or deliveries stopped, does
 * not remove what the operator last verified. The last configuration the database answered stays in force; the
 * unreadable / stale alarm fires at EVERY check (never once and silent), with <family>_config_held_last_good_seen and
 * an age receipt (<family>_config_held_last_good_<le5min|le15min|le30min>_seen).
 *
 * THE BOUND, AND WHY 30 MINUTES. A hold is not open-ended: an operator who switches an option OFF cannot reach a
 * worker that cannot read. One release serves 3 hours (CLAUDE.md section 13, three-hourly maintenance), so the bound
 * must be well under that; 30 minutes is one sixth of a release, 15 stale bounds (120 s), and 12 times the outage that
 * prompted this. Past it every option returns to its default (style: off; any other option: its release default)
 * and <family>_config_hold_expired_seen fires at every check until a configuration reads again.
 *
 * WHAT STAYS STRICT: a configuration that IS delivered but is not the documented shape (invalid) still drops every
 * option at once and forgets the held read; a worker that has never been handed a configuration the database
 * answered has nothing to hold and runs at the defaults. A hold lives in the worker's memory only. A REPLACED worker
 * is handed the lane's last message, and an `unreadable` message carries the main thread's last good read with its
 * true read time (styleSwitchDelivery.ts), so it holds the same configuration to the same deadline. A restarted
 * ENGINE PROCESS during an outage has no good read and runs at the defaults until the database answers.
 */
export const SWITCH_HOLD_LAST_GOOD_MS = 30 * 60_000;

/** The age receipt of a held configuration: the smallest bucket that contains its age. */
export function switchHoldAgeBucket(ageMs: number): 'le5min' | 'le15min' | 'le30min' {
  return ageMs <= 5 * 60_000 ? 'le5min' : ageMs <= 15 * 60_000 ? 'le15min' : 'le30min';
}

/** A configuration the database answered, and when (on the holder's clock). */
export interface SwitchLastGoodReading {
  raw: unknown;
  receivedAtMs: number;
}

const timed = (r: unknown): r is SwitchLastGoodReading =>
  !!r &&
  typeof r === 'object' &&
  typeof (r as SwitchLastGoodReading).receivedAtMs === 'number' &&
  Number.isFinite((r as SwitchLastGoodReading).receivedAtMs);

/** What any switch source may answer (the style and the option holder share the rule). */
export type SwitchReading =
  | { kind: 'absent' }
  | { kind: 'present'; raw: unknown; receivedAtMs: number }
  /** the read failed; lastGood is the last configuration the database answered, when the source still has it */
  | { kind: 'unreadable'; lastGood: SwitchLastGoodReading | null };

/**
 * The one read rule both holders use. read() is one poll of the source; expired() is asked at every refresh between
 * polls. S is the holder's state set; `defaults` is what holds when nothing is in force.
 *
 * - absent: the defaults, and nothing is held (nothing is on file).
 * - present, fresh, valid: that configuration, now the held one.
 * - invalid (not the documented shape, or no usable receive time): alarm, the defaults, nothing held. STRICT.
 * - unreadable (the source threw or says so) or stale (older than STYLE_SWITCH_STALE_MS): the alarm at every poll;
 *   the newest configuration the database answered stays in force while it is at most SWITCH_HOLD_LAST_GOOD_MS old
 *   (held_last_good + its age bucket at every poll), then the defaults with hold_expired at every poll. With no
 *   such configuration: the defaults.
 */
export class LastGoodSwitchRead<S> {
  private held: { states: S; at: number } | null = null;
  /** true while the held configuration is the one in force */
  private inForce = false;

  constructor(
    private readonly family: 'style_switch' | 'option_switch',
    private readonly parse: (
      raw: unknown
    ) => { ok: true; states: S; alarm?: boolean } | { ok: false },
    private readonly defaults: S,
    private readonly note: (feature: string) => void
  ) {}

  read(source: (nowMs: number) => SwitchReading, nowMs: number): S {
    let failure: 'unreadable' | 'stale' | null = null;
    let candidate: SwitchLastGoodReading | null = null;
    try {
      const reading = source(nowMs);
      if (reading?.kind === 'absent') {
        this.held = null;
        this.inForce = false;
        return this.defaults;
      }
      if (reading?.kind === 'unreadable') {
        failure = 'unreadable';
        candidate = timed(reading.lastGood)
          ? { raw: reading.lastGood.raw, receivedAtMs: reading.lastGood.receivedAtMs }
          : null;
      } else if (reading?.kind === 'present' && timed(reading)) {
        candidate = { raw: reading.raw, receivedAtMs: reading.receivedAtMs };
        if (!(nowMs - reading.receivedAtMs <= STYLE_SWITCH_STALE_MS)) failure = 'stale';
      } else return this.invalid();
    } catch {
      failure = 'unreadable';
      candidate = null;
    }
    // A failing read never replaces a newer held configuration with an older one.
    if (candidate && (failure === null || !this.held || candidate.receivedAtMs >= this.held.at)) {
      let parsed: { ok: true; states: S; alarm?: boolean } | { ok: false };
      try {
        parsed = this.parse(candidate.raw);
      } catch {
        parsed = { ok: false };
      }
      if (!parsed.ok) {
        if (failure) this.note(`${this.family}_config_${failure}_seen`);
        return this.invalid();
      }
      if (parsed.alarm) this.note(`${this.family}_config_invalid_seen`);
      this.held = { states: parsed.states, at: candidate.receivedAtMs };
    }
    if (failure === null && this.held) {
      this.inForce = true;
      return this.held.states;
    }
    this.note(`${this.family}_config_${failure ?? 'unreadable'}_seen`);
    if (!this.held) {
      // never handed a configuration the database answered: nothing to hold
      this.inForce = false;
      return this.defaults;
    }
    const ageMs = nowMs - this.held.at;
    if (!(ageMs <= SWITCH_HOLD_LAST_GOOD_MS)) {
      this.inForce = false;
      this.note(`${this.family}_config_hold_expired_seen`);
      return this.defaults;
    }
    this.inForce = true;
    this.note(`${this.family}_config_held_last_good_seen`);
    this.note(`${this.family}_config_held_last_good_${switchHoldAgeBucket(ageMs)}_seen`);
    return this.held.states;
  }

  /** Between polls: true exactly once when the configuration in force has just outlived the hold bound. */
  expired(nowMs: number): boolean {
    if (!this.inForce || !this.held || nowMs - this.held.at <= SWITCH_HOLD_LAST_GOOD_MS)
      return false;
    this.inForce = false;
    this.note(`${this.family}_config_stale_seen`);
    this.note(`${this.family}_config_hold_expired_seen`);
    return true;
  }

  private invalid(): S {
    this.note(`${this.family}_config_invalid_seen`);
    this.held = null;
    this.inForce = false;
    return this.defaults;
  }
}

/** The canary arm: bucket 0 of 10, from the Horse id alone. */
export const STYLE_CANARY_SALT = 'style-canary-v1:';
export const STYLE_CANARY_BUCKETS = 10;
export const STYLE_CANARY_ON_BUCKET = 0;

export function styleCanaryBucket(horseId: string): number {
  const h = createHash('sha256')
    .update(STYLE_CANARY_SALT + String(horseId).toLowerCase())
    .digest();
  return h.readUInt32BE(0) % STYLE_CANARY_BUCKETS;
}

/**
 * The documented configuration shape: { version: 1, options: { <option>: <state>, ... } }. Options not named keep
 * the source default. Anything else (an unknown option, an unknown state, extra keys, another version) is invalid.
 */
export function parseStyleSwitchConfig(
  raw: unknown
): { ok: true; states: StyleSwitchStates } | { ok: false } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false };
  const r = raw as Record<string, unknown>;
  const keys = Object.keys(r).sort().join(',');
  if (keys !== 'options,version' || r.version !== 1) return { ok: false };
  const o = r.options;
  if (!o || typeof o !== 'object' || Array.isArray(o)) return { ok: false };
  const states: Record<string, StyleSwitchState> = { ...STYLE_SWITCH_SOURCE_DEFAULT };
  for (const [k, v] of Object.entries(o as Record<string, unknown>)) {
    if (!(STYLE_SWITCH_OPTIONS as readonly string[]).includes(k)) return { ok: false };
    if (!(STYLE_SWITCH_STATES as readonly unknown[]).includes(v)) return { ok: false };
    states[k] = v as StyleSwitchState;
  }
  return { ok: true, states: Object.freeze(states) as StyleSwitchStates };
}

/**
 * What a source returns: no configuration on file, the raw configuration to validate, or `unreadable` with the last
 * configuration the database answered (when the source still has it). A throw is unreadable with nothing carried.
 */
/**
 * A present reading MUST say when it was received, on the holder's own (monotonic) clock: a reading without
 * receivedAtMs is invalid and fails safe to off (review f8948093: the age of a reading is never optional).
 */
export type StyleSwitchReading = SwitchReading;
/** The source is asked with the holder's clock, so a source that serves a stored value can stamp it. */
export type StyleSwitchSource = (nowMs: number) => StyleSwitchReading;

/** Nothing on file: the default holds. Production workers use the delivered source (styleSwitchDelivery.ts). */
export const ABSENT_STYLE_SWITCH_SOURCE: StyleSwitchSource = () => ({ kind: 'absent' });

/**
 * A source that serves recorded states (M3: replay restores the switch state a decision was journaled with). null or
 * all off serves absent, the source default.
 */
export function styleSwitchSourceFromStates(
  states: StyleSwitchStates | null | undefined
): StyleSwitchSource {
  if (!states || styleSwitchStatesAreDefault(states)) return ABSENT_STYLE_SWITCH_SOURCE;
  const options = Object.fromEntries(STYLE_SWITCH_OPTIONS.map((o) => [o, states[o]]));
  // replay: the recorded state is served as received now (it never ages inside a replay)
  return (nowMs) => ({ kind: 'present', raw: { version: 1, options }, receivedAtMs: nowMs });
}

/** True when every option is at the source default (off). */
export function styleSwitchStatesAreDefault(states: StyleSwitchStates): boolean {
  return STYLE_SWITCH_OPTIONS.every((o) => states[o] === STYLE_SWITCH_SOURCE_DEFAULT[o]);
}

/** A complete recorded state set (all seven options, valid states, nothing else), or null. */
export function styleSwitchStatesFrom(value: unknown): StyleSwitchStates | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  if (Object.keys(v).sort().join(',') !== [...STYLE_SWITCH_OPTIONS].sort().join(',')) return null;
  for (const o of STYLE_SWITCH_OPTIONS)
    if (!(STYLE_SWITCH_STATES as readonly unknown[]).includes(v[o])) return null;
  return Object.freeze({ ...v }) as StyleSwitchStates;
}

/**
 * The per-process holder. refresh(now) re-reads the source when the last read is STYLE_SWITCH_POLL_MS old or older,
 * or when the clock went backwards (L2: callers pass a monotonic clock; a step back is treated as due, never as a
 * freeze); between reads the last result stands. The read rule is LastGoodSwitchRead (2026-12-13): an invalid
 * configuration turns every option off at once; an unreadable or stale one HOLDS the last good read, alarms at every
 * read, and turns every option off once that read is SWITCH_HOLD_LAST_GOOD_MS old. The bound is checked at EVERY
 * refresh, not only at a read, so no state outlives its last good read by more than 30 minutes. Never throws.
 */
export class StyleSwitchHolder {
  private states: StyleSwitchStates = STYLE_SWITCH_SOURCE_DEFAULT;
  private readAt = Number.NEGATIVE_INFINITY;
  private readonly reads: LastGoodSwitchRead<StyleSwitchStates>;

  constructor(
    private readonly source: StyleSwitchSource,
    private readonly note: (feature: string) => void,
    private readonly pollMs: number = STYLE_SWITCH_POLL_MS
  ) {
    this.reads = new LastGoodSwitchRead<StyleSwitchStates>(
      'style_switch',
      parseStyleSwitchConfig,
      ALL_OFF,
      note
    );
  }

  refresh(nowMs: number): StyleSwitchStates {
    if (!(nowMs - this.readAt < this.pollMs) || nowMs < this.readAt) {
      this.readAt = nowMs;
      this.apply(this.reads.read(this.source, nowMs));
    }
    // the hold bound is enforced now, not at the next read
    if (this.reads.expired(nowMs)) this.apply(ALL_OFF);
    return this.states;
  }

  private apply(next: StyleSwitchStates): void {
    for (const o of STYLE_SWITCH_OPTIONS)
      if (next[o] !== this.states[o]) this.note(`${STYLE_SWITCH_RECEIPT}_${o}_${next[o]}_seen`);
    this.states = next;
  }

  current(): StyleSwitchStates {
    return this.states;
  }
}

/** The arm one Horse gets for one option: the state itself, except canary, which resolves by the Horse's bucket. */
export function styleArmFor(
  state: StyleSwitchState,
  horseId: string
): { arm: 'off' | 'shadow' | 'on'; canary: boolean; bucket: number | null } {
  if (state !== 'canary') return { arm: state, canary: false, bucket: null };
  const bucket = styleCanaryBucket(horseId);
  return { arm: bucket === STYLE_CANARY_ON_BUCKET ? 'on' : 'shadow', canary: true, bucket };
}

/**
 * The decision options a state set gives one Horse: `<option>: true` for each option on (or canary-on), and
 * `styleShadow` listing the options in shadow (or canary-shadow). All off gives {} (the decision's options are
 * byte-identical to before the switch existed).
 */
export function styleSwitchDecisionOpts(
  states: StyleSwitchStates,
  horseId: string,
  allowShadow: boolean
): Partial<Record<StyleSwitchOption, true>> & {
  styleShadow?: readonly StyleSwitchOption[];
  styleCanaryBucket?: number;
  styleCanaryOptions?: readonly StyleSwitchOption[];
} {
  const out: Partial<Record<StyleSwitchOption, true>> & {
    styleShadow?: StyleSwitchOption[];
    styleCanaryBucket?: number;
    styleCanaryOptions?: StyleSwitchOption[];
  } = {};
  for (const o of STYLE_SWITCH_OPTIONS) {
    const s = states[o];
    if (s === 'off') continue;
    const a = styleArmFor(s, horseId);
    if (a.canary) {
      out.styleCanaryBucket = a.bucket!;
      // L4: which options are in canary, so a plain-shadow option on the same Horse is not labelled canary
      (out.styleCanaryOptions ??= []).push(o);
    }
    if (a.arm === 'on') out[o] = true;
    else if (a.arm === 'shadow' && allowShadow) (out.styleShadow ??= []).push(o);
  }
  return out;
}

/**
 * The options a decision passes to HorseLogic: styleSwitchDecisionOpts without its receipt-only fields (the canary
 * bucket and the canary option list never reach the brain).
 */
export function styleSwitchBrainOpts(
  opts: ReturnType<typeof styleSwitchDecisionOpts>
): Partial<Record<StyleSwitchOption, true>> & { styleShadow?: readonly StyleSwitchOption[] } {
  const { styleCanaryBucket: _bucket, styleCanaryOptions: _canary, ...brain } = opts;
  return brain;
}

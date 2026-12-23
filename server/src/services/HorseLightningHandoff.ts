/**
 * ═══════════════════════════════════════════════════════════════════════════
 *  A RULED LIGHTNING POOL IS HANDED OFF, NEVER DRAINED (2026-12-18)
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * Dan, 2026-12-17 20:49 Chicago: "LIGHTNING GAMES FOR HOLDEM AND PLO NEED TO
 * BE RUNNING WITH 15+ PLAYERS FROM 5PM CST UNTIL 11PM CST EVERY SINGLE DAY".
 *
 * Measured on production 2026-12-18 (cash_cluster_events, read-only): PLO4
 * .25/.50 turned Lightning at 16:29 CST with 20 players and was at 14 by
 * 16:35; over 16:30-18:20 it lost 8-16 pool players every ten minutes and its
 * pool touched 10-13 in eight of the twelve ten-minute buckets. NLH 1/2 lost
 * 3-8 every ten minutes and touched 14 three times. Nothing paced or held the
 * Horse departures of one pool against each other: the fleet's only spacing
 * was one shift-change exit per TABLE per rotator cycle, and in a Lightning
 * game every anchor is its own chair, so a whole shift could stand up out of
 * one pool in a single ninety-second cycle while the replacements arrived on
 * the fleet's thirty-second cycle and the database's arrival pace.
 *
 * Two rules, one source for the floor and the target
 * (fn_lightning_prime_time_targets: game_id, target_players, min_players):
 *
 *  1. HAND OFF AT THE FLOOR. While a ruled game is inside its window or ramp,
 *     a Horse whose DISCRETIONARY exit (end of shift, rest day, an ordinary
 *     session end) would take the pool's seated players below min_players
 *     stays in its chair. It goes on a later cycle, once the fleet has seated
 *     its replacement and the count is above the floor again.
 *  2. ONE EXIT AT A TIME. Inside the window a pool loses at most one
 *     discretionary Horse exit every LIGHTNING_HANDOFF_SPACING_MS, so a shift
 *     ending together leaves one by one and each is replaced before the next.
 *
 * HARD LIMITS ARE NEVER HELD: a stop-loss, the daily cap, the two-cash-table
 * ceiling, an overlay call, the roster, a switched-off game, a seat a person
 * is waiting for, the VPIP floor (a game rule people and Horses meet alike) -
 * none of these come through this gate. Persons are never read or held here:
 * the gate is asked only from the Horse session rotator, for Horse seats.
 * Outside a ruled game's window (the function lists nothing) every exit is
 * exactly as it was.
 *
 * Pure apart from LightningPrimeRuleRead, which only reads.
 */

/** A ruled game's pool, as fn_lightning_prime_time_targets lists it. */
export interface LightningPrimeRule {
  /** The pool the fleet fills to (target_players). */
  target: number;
  /** The fewest players the pool may hold while the window is open (min_players). */
  floor: number;
}
/** Game id -> rule, for the ruled games in their window or ramp now. */
export type LightningPrimeRules = ReadonlyMap<string, LightningPrimeRule>;

/** One discretionary Horse exit per pool per this long while the window is open. */
export const LIGHTNING_HANDOFF_SPACING_MS = 3 * 60_000;

/**
 * Rows of fn_lightning_prime_time_targets -> rules. A row without a usable
 * target is dropped; a row without a usable floor keeps its target with floor
 * 0 (the hand-off then never holds, the spacing still applies). Pure.
 */
export function parseLightningPrimeRules(rows: unknown): Map<string, LightningPrimeRule> {
  const rules = new Map<string, LightningPrimeRule>();
  if (!Array.isArray(rows)) return rules;
  for (const row of rows as Array<Record<string, unknown> | null>) {
    if (!row || typeof row.game_id !== 'string') continue;
    const target = Number(row.target_players);
    if (!Number.isFinite(target) || !(target > 0)) continue;
    const floorRaw = Number(row.min_players);
    const floor = Number.isFinite(floorRaw) && floorRaw > 0 ? Math.floor(floorRaw) : 0;
    rules.set(row.game_id, { target: Math.floor(target), floor });
  }
  return rules;
}

/** Game id -> target only (HorseUnionCashPlan.LightningPrimeTargets). Pure. */
export function lightningPrimeTargetsOf(rules: LightningPrimeRules): Map<string, number> {
  const targets = new Map<string, number>();
  for (const [gameId, rule] of rules) targets.set(gameId, rule.target);
  return targets;
}

export type LightningHandoffVerdict =
  /** Not a ruled game in its window, a hard limit, or room above the floor: go. */
  | 'leave'
  /** The pool is at its floor: stay until the replacement is seated. */
  | 'hold_floor'
  /** Another discretionary exit left this pool too recently: stay for now. */
  | 'hold_spacing';

/** True when a ruled pool currently holds more seated players than its live target (e.g. during taper). Pure. */
export function lightningTaperOverTarget(
  rule: LightningPrimeRule | undefined,
  seatedInPool: number
): boolean {
  return !!rule && rule.target > 0 && seatedInPool > rule.target;
}

/** The verdict for one discretionary Horse exit from one game. Pure. */
export function lightningHandoffVerdict(p: {
  rule: LightningPrimeRule | undefined;
  /** Players seated in the game's pool now, after this cycle's earlier exits. */
  seatedInPool: number;
  /** The last discretionary exit from this pool (ms), or undefined. */
  lastExitAtMs: number | undefined;
  nowMs: number;
  /** A hard limit (stop-loss, daily cap, overlay, roster ...) forces the exit. */
  hard: boolean;
}): LightningHandoffVerdict {
  if (!p.rule || p.hard) return 'leave';
  if (p.rule.floor > 0 && p.seatedInPool - 1 < p.rule.floor) return 'hold_floor';
  if (p.lastExitAtMs !== undefined && p.nowMs - p.lastExitAtMs < LIGHTNING_HANDOFF_SPACING_MS)
    return 'hold_spacing';
  return 'leave';
}

/**
 * One rotator cycle's view of the ruled pools: the seated count per game
 * (from the seats the cycle already read) and the last exit per game (kept by
 * the rotator across cycles). `mayLeave` asks the verdict; `noteLeft` records
 * a confirmed exit so the next ask in the same cycle sees one fewer player.
 */
export class LightningPoolHandoff {
  private readonly seated = new Map<string, number>();
  private readonly holds = { floor: 0, spacing: 0 };

  constructor(
    private readonly rules: LightningPrimeRules,
    seatedByGame: ReadonlyMap<string, number>,
    /** Shared with the rotator so the spacing survives from cycle to cycle. */
    private readonly lastExitAt: Map<string, number>,
    private readonly now: () => number = Date.now
  ) {
    for (const [gameId, n] of seatedByGame) if (rules.has(gameId)) this.seated.set(gameId, n);
    for (const gameId of [...lastExitAt.keys()]) if (!rules.has(gameId)) lastExitAt.delete(gameId);
  }

  /** Is this game a ruled pool in its window now? */
  isRuled(gameId: string | null | undefined): boolean {
    return !!gameId && this.rules.has(gameId);
  }

  /** Ruled game ids tracked in this cycle's hand-off view. */
  ruledGameIds(): string[] {
    return [...this.rules.keys()];
  }

  /** True while a ruled pool sits above its current target (taper wind-down). */
  taperOverTarget(gameId: string | null | undefined): boolean {
    if (!gameId) return false;
    return lightningTaperOverTarget(this.rules.get(gameId), this.seated.get(gameId) ?? 0);
  }

  verdict(gameId: string | null | undefined, hard: boolean): LightningHandoffVerdict {
    if (!gameId) return 'leave';
    const verdict = lightningHandoffVerdict({
      rule: this.rules.get(gameId),
      seatedInPool: this.seated.get(gameId) ?? 0,
      lastExitAtMs: this.lastExitAt.get(gameId),
      nowMs: this.now(),
      hard,
    });
    if (verdict === 'hold_floor') this.holds.floor++;
    else if (verdict === 'hold_spacing') this.holds.spacing++;
    return verdict;
  }

  /** True when a discretionary exit from this game may go now. */
  mayLeave(gameId: string | null | undefined, hard = false): boolean {
    return this.verdict(gameId, hard) === 'leave';
  }

  /** A Horse really left this game's pool (any exit, hard ones included). */
  noteLeft(gameId: string | null | undefined, discretionary: boolean): void {
    if (!gameId || !this.rules.has(gameId)) return;
    this.seated.set(gameId, Math.max(0, (this.seated.get(gameId) ?? 0) - 1));
    if (discretionary) this.lastExitAt.set(gameId, this.now());
  }

  /** Exits held this cycle, for the cycle log. */
  heldCounts(): { floor: number; spacing: number } {
    return { ...this.holds };
  }
}

/**
 * Seated players per ruled game from the seats a cycle already holds: every
 * open seat at a table of the game that is not on its way out, persons
 * included (the floor is the game's, not the Horses'). Pure.
 */
export function seatedByRuledGame(
  tables: Iterable<
    readonly [string, ReadonlyArray<{ tables?: { cluster_id?: string | null } | null }>]
  >,
  rules: LightningPrimeRules,
  isLeaving: (seat: any) => boolean
): Map<string, number> {
  const counts = new Map<string, number>();
  for (const [, seats] of tables) {
    const gameId = seats[0]?.tables?.cluster_id;
    if (!gameId || !rules.has(gameId)) continue;
    const here = seats.filter((s) => !isLeaving(s)).length;
    counts.set(gameId, (counts.get(gameId) ?? 0) + here);
  }
  return counts;
}

/**
 * The once-a-minute read of fn_lightning_prime_time_targets for a reader that
 * is not the fleet (the fleet keeps its own read beside its targets). A failed
 * read keeps the last answer for ten minutes, then reads as no ruled game -
 * which holds nothing, the safe direction for a rule that can only hold.
 */
export class LightningPrimeRuleRead {
  private state: { at: number; okAt: number; rules: Map<string, LightningPrimeRule> } = {
    at: 0,
    okAt: 0,
    rules: new Map(),
  };

  constructor(
    private readonly rpc: () => PromiseLike<{ data: unknown; error: unknown }>,
    private readonly now: () => number = Date.now,
    private readonly sharedRead?: (
      rpc: () => PromiseLike<{ data: unknown; error: unknown }>,
      now: () => number
    ) => Promise<LightningPrimeRules>
  ) {}

  async read(): Promise<LightningPrimeRules> {
    if (this.sharedRead) return this.sharedRead(this.rpc, this.now);
    const now = this.now();
    if (this.state.at > 0 && now - this.state.at < 60_000) return this.state.rules;
    try {
      const { data, error } = await this.rpc();
      if (error) throw error;
      this.state = { at: now, okAt: now, rules: parseLightningPrimeRules(data) };
    } catch {
      const stale = now - this.state.okAt > 600_000;
      this.state = {
        at: now,
        okAt: this.state.okAt,
        rules: stale ? new Map() : this.state.rules,
      };
    }
    return this.state.rules;
  }
}

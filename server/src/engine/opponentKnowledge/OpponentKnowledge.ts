/**
 * THE SHARED OPPONENT READ (2026-12-22, PLO/NLH strategy lane, worker adapt25). INFRASTRUCTURE: nothing in the engine
 * calls it to decide yet, so it changes no Horse decision. Consumers are default-OFF options declared one file each in
 * ./consumers.d (docs/HORSE-SHARED-OPPONENT-READ.md).
 *
 * Owner order 2026-12-22: Horses "NEED TO SELF ADJUST TO REAL TIME PLAY, THEY HAVE INFO TO ALL THE REAL TIME DATA AND
 * PREVIOUS DATA". Earlier: "WHY ... ARE THEY USING BLANKET RULES, INSTEAD OF USING REAL TIME DATA ON THE PLAYER?!".
 *
 * WHY. A deciding Horse read an opponent from its own few hands (median 3 to 10, split by the exact number of players
 * dealt) or from a 30-hand window, behind fixed hand-count steps, while the platform held hundreds to tens of thousands
 * of that player's hands (lifetime, the last week and the current session). Measured on every hand with a person dealt
 * in, Nov 22 to Dec 21 2026 (one step ahead, every prediction held out): the six-chance read predicts a player's next
 * action WORSE than the population rate for folds to a bet (-2.6% to -2.9% squared error) and for every statistic
 * between Horses (-2.3% to -4.3%); the full record shrunk as below predicts better than the thin read in every cell
 * (+1.5% to +13%). Root cause: docs/horse-root-causes.d/a-decision-read-a-thinner-record-than-the-platform-held.md.
 *
 * WHAT. One pure function for every statistic and every opponent, a chain of three shrinkages, real time first:
 *   lifetime   L1 = (hits_life   + k  * prior) / (n_life   + k)
 *   recent     L2 = (hits_recent + kr * L1)    / (n_recent + kr)
 *   now        p  = (hits_now    + k2 * L2)    / (n_now    + k2)
 * k, kr and k2 are the statistic's declared strengths (OPPONENT_KNOWLEDGE_STATS), in the player's own chances at that
 * statistic. No hand-count step, no cliff: a player with no evidence is the population, and each tier moves the answer
 * by exactly n / (n + strength). The answer carries its standard error, its effective sample and what every tier held.
 *
 * NEVER: an identity input (there is none: a person and a Horse are read by the same call), a clock, a random draw, a
 * write, a throw. A statistic that is not declared cannot be asked for.
 */

/** [chances, hits]; either may be fractional (a decayed layer). */
export type KnowledgeCount = readonly [number, number];

/** What each store handed to the read. Absent = that store held nothing for this player and statistic. */
export interface KnowledgeTiers {
  /** his current session (real time) */
  readonly now?: KnowledgeCount | null;
  /** his recent play (the 7-day layer or his previous session) */
  readonly recent?: KnowledgeCount | null;
  /** everything the platform holds on him since his first hand */
  readonly lifetime?: KnowledgeCount | null;
  /** the deciding Horse's own view of him: used only where it holds MORE chances than the lifetime tier handed in */
  readonly own?: KnowledgeCount | null;
}

export type KnowledgeTier = 'now' | 'recent' | 'lifetime' | 'own' | 'prior';

export interface OpponentKnowledgeStat {
  readonly id: string;
  /** lifetime strength: chances at which his lifetime rate and the population rate weigh the same */
  readonly k: number;
  /** recent strength */
  readonly kr: number;
  /** real-time strength: chances in this session at which the session weighs the same as everything before it */
  readonly k2: number;
  /** what the strengths were measured on (docs/HORSE-SHARED-OPPONENT-READ.md, table 2) */
  readonly basis: string;
}

const stat = (
  id: string,
  k: number,
  kr: number,
  k2: number,
  basis: string
): OpponentKnowledgeStat => Object.freeze({ id, k, kr, k2, basis });

/**
 * THE DECLARED STATISTICS. `holdem.` rows are NLH; `omaha.` rows are PLO4/PLO5/PLO6. A consumer never passes its own
 * strength. Measured on people's public actions, Nov 22 to Dec 21 2026, one step ahead:
 *  - k is the lifetime strength with the lowest error, except where the basis says "set": the Omaha raise and re-raise
 *    fits (k 1) are carried by one very frequent raiser, so a larger k is used.
 *  - k2 is p(1-p) / (variance between a player's sessions), capped at 512. "set" = too few sessions to measure.
 *  - kr is SET equal to k2 in every row; it has not been fitted on its own.
 * Known limit: between Horses the fitted k is larger (64 to 512 for most statistics), because Horses differ little. On
 * a thin record these people-measured strengths therefore trust a Horse's own count somewhat too soon. The read takes
 * no player kind, by law, so the remedy is a better prior or more hands, never a second table.
 */
export const OPPONENT_KNOWLEDGE_STATS: Readonly<Record<string, OpponentKnowledgeStat>> =
  Object.freeze(
    Object.fromEntries(
      [
        stat('holdem.cash.vpip', 4, 46, 46, 'n 8,666; session SD 7.3 points'),
        stat('holdem.cash.preflopRaise', 16, 210, 210, 'n 8,666; session SD 2.1'),
        stat('holdem.cash.threeBet', 16, 312, 312, 'n 4,080; session SD 1.4'),
        stat(
          'holdem.cash.foldToBet',
          32,
          512,
          512,
          'n 3,284; between-player SD 8.1; session SD 1.4 (k2 capped)'
        ),
        stat('holdem.cash.raiseVsSmallBet', 16, 128, 128, 'n 1,058; k2 set'),
        stat('holdem.cash.betWhenCheckedTo', 8, 512, 512, 'n 5,738; session SD 1.2 (k2 capped)'),
        stat('holdem.cash.bigBetShare', 16, 128, 128, 'postflop wager >= 65% pot share; k2 set'),
        stat(
          'holdem.cash.foldToBigBet',
          24,
          256,
          256,
          'postflop fold facing big first wager; k2 set'
        ),
        stat('holdem.cash.checkRaiseRate', 16, 128, 128, 'postflop check-raise frequency; k2 set'),
        stat('holdem.tournament.vpip', 8, 9, 9, 'n 30,356; session SD 14.5 (stack depth)'),
        stat('holdem.tournament.preflopRaise', 16, 32, 32, 'n 30,356; session SD 5.5'),
        stat('holdem.tournament.threeBet', 16, 42, 42, 'n 13,554; session SD 3.7'),
        stat('holdem.tournament.foldToBet', 64, 64, 64, 'n 2,985; session SD 7.0'),
        stat('holdem.tournament.raiseVsSmallBet', 16, 128, 128, 'n 879; k2 set'),
        stat(
          'holdem.tournament.betWhenCheckedTo',
          8,
          512,
          512,
          'n 5,627; no session drift found (k2 capped)'
        ),
        stat(
          'holdem.tournament.bigBetShare',
          16,
          96,
          96,
          'tournament postflop wager >= 65% pot share; k2 set'
        ),
        stat(
          'holdem.tournament.foldToBigBet',
          32,
          96,
          96,
          'tournament postflop fold facing big first wager; k2 set'
        ),
        stat(
          'holdem.tournament.checkRaiseRate',
          16,
          96,
          96,
          'tournament postflop check-raise frequency; k2 set'
        ),
        stat('omaha.cash.vpip', 8, 36, 36, 'n 18,335; session SD 7.5'),
        stat('omaha.cash.preflopRaise', 8, 40, 40, 'n 18,335; k set (fit 1); session SD 7.2'),
        stat(
          'omaha.cash.threeBet',
          4,
          34,
          34,
          'n 7,400; k set (fit 1); session SD 7.8; last session beats lifetime'
        ),
        stat('omaha.cash.foldToBet', 16, 512, 512, 'n 11,114; session SD 2.2 (k2 capped)'),
        stat('omaha.cash.raiseVsSmallBet', 16, 54, 54, 'n 3,766; session SD 5.1'),
        stat('omaha.cash.betWhenCheckedTo', 8, 108, 108, 'n 19,543; session SD 4.4'),
        stat(
          'omaha.cash.bigBetShare',
          12,
          96,
          96,
          'Omaha cash postflop wager >= 65% pot share; k2 set'
        ),
        stat(
          'omaha.cash.foldToBigBet',
          16,
          256,
          256,
          'Omaha cash postflop fold facing big first wager; k2 set'
        ),
        stat(
          'omaha.cash.checkRaiseRate',
          16,
          96,
          96,
          'Omaha cash postflop check-raise frequency; k2 set'
        ),
        stat(
          'omaha.tournament.vpip',
          8,
          16,
          16,
          'Omaha tournament preflop voluntary pot entry; session stack-depth drift'
        ),
        stat(
          'omaha.tournament.preflopRaise',
          12,
          32,
          32,
          'Omaha tournament preflop raise frequency; k2 set'
        ),
        stat(
          'omaha.tournament.threeBet',
          8,
          36,
          36,
          'Omaha tournament preflop 3-bet frequency; k2 set'
        ),
        stat(
          'omaha.tournament.foldToBet',
          24,
          96,
          96,
          'Omaha tournament postflop fold to first wager; k2 set'
        ),
        stat(
          'omaha.tournament.raiseVsSmallBet',
          16,
          96,
          96,
          'Omaha tournament postflop raise vs small first wager; k2 set'
        ),
        stat(
          'omaha.tournament.betWhenCheckedTo',
          8,
          128,
          128,
          'Omaha tournament postflop first wager on unbet street; k2 set'
        ),
        stat(
          'omaha.tournament.bigBetShare',
          16,
          96,
          96,
          'Omaha tournament postflop wager >= 65% pot share; k2 set'
        ),
        stat(
          'omaha.tournament.foldToBigBet',
          24,
          128,
          128,
          'Omaha tournament postflop fold facing big first wager; k2 set'
        ),
        stat(
          'omaha.tournament.checkRaiseRate',
          16,
          96,
          96,
          'Omaha tournament postflop check-raise frequency; k2 set'
        ),
      ].map((s) => [s.id, s])
    )
  );

export interface OpponentKnowledgeRead {
  readonly stat: string;
  /** the estimate, in [0, 1] */
  readonly p: number;
  /** its standard error (posterior, with the prior's own spread at no evidence) */
  readonly se: number;
  /** effective chances behind p beyond the prior (never above what the tiers held) */
  readonly n: number;
  /** the tier that carried the most weight */
  readonly tier: KnowledgeTier;
  /** chances each tier held, as handed in (0 = absent) */
  readonly held: {
    readonly now: number;
    readonly recent: number;
    readonly lifetime: number;
    readonly own: number;
  };
  /** true when his session differs from everything before it by more than 2.5 standard errors on 20+ chances: a
   *  style switch in progress (record and grade cut only; the chain above already follows it) */
  readonly switching: boolean;
}

const clean = (c: KnowledgeCount | null | undefined): [number, number] => {
  if (!Array.isArray(c) || c.length !== 2) return [0, 0];
  const n = c[0];
  const h = c[1];
  if (typeof n !== 'number' || typeof h !== 'number' || !Number.isFinite(n) || !Number.isFinite(h))
    return [0, 0];
  if (!(n > 0)) return [0, 0];
  return [n, Math.min(n, Math.max(0, h))];
};

const clamp01 = (x: number): number => (x < 0 ? 0 : x > 1 ? 1 : x);

/** A declared statistic by id, or null. */
export function opponentKnowledgeStat(id: unknown): OpponentKnowledgeStat | null {
  return typeof id === 'string' && Object.hasOwn(OPPONENT_KNOWLEDGE_STATS, id)
    ? OPPONENT_KNOWLEDGE_STATS[id]
    : null;
}

/**
 * THE read. `prior` is the population rate of this statistic in this game, format and stake (a number in [0, 1]).
 * Null when the statistic is not declared or the prior is not a rate: the caller then keeps what it did before.
 * Never throws.
 */
export function opponentKnowledge(
  statId: string,
  tiers: KnowledgeTiers | null | undefined,
  prior: number
): OpponentKnowledgeRead | null {
  try {
    const s = opponentKnowledgeStat(statId);
    if (!s || typeof prior !== 'number' || !Number.isFinite(prior) || prior < 0 || prior > 1)
      return null;
    const now = clean(tiers?.now);
    const recent = clean(tiers?.recent);
    const platform = clean(tiers?.lifetime);
    const own = clean(tiers?.own);
    // NEVER THINNER THAN WHAT IS HELD: the Horse's own view stands in for the lifetime tier only where it holds more.
    const ownWins = own[0] > platform[0];
    const life = ownWins ? own : platform;
    const l1 = (life[1] + s.k * prior) / (life[0] + s.k);
    const l2 = (recent[1] + s.kr * l1) / (recent[0] + s.kr);
    const p = clamp01((now[1] + s.k2 * l2) / (now[0] + s.k2));
    // Weight of each tier in p (they sum to 1 with the prior's).
    const wNow = now[0] / (now[0] + s.k2);
    const wRecent = (1 - wNow) * (recent[0] / (recent[0] + s.kr));
    const wLife = (1 - wNow) * (1 - recent[0] / (recent[0] + s.kr)) * (life[0] / (life[0] + s.k));
    const wPrior = 1 - wNow - wRecent - wLife;
    // Effective chances: what the chain can carry from each link, never more than the link holds.
    const below = recent[0] + Math.min(s.kr, life[0]);
    const n = now[0] + Math.min(s.k2, below);
    const se = Math.sqrt((p * (1 - p)) / (n + s.k + 1));
    let tier: KnowledgeTier = 'prior';
    let best = wPrior;
    if (wLife > best) {
      best = wLife;
      tier = ownWins ? 'own' : 'lifetime';
    }
    if (wRecent > best) {
      best = wRecent;
      tier = 'recent';
    }
    if (wNow > best) tier = 'now';
    const before = (recent[1] + life[1] + s.k * prior) / (recent[0] + life[0] + s.k);
    const seNow = Math.sqrt((before * (1 - before)) / Math.max(now[0], 1));
    const switching = now[0] >= 20 && seNow > 0 && Math.abs(now[1] / now[0] - before) > 2.5 * seNow;
    return Object.freeze({
      stat: s.id,
      p,
      se,
      n,
      tier,
      held: Object.freeze({ now: now[0], recent: recent[0], lifetime: platform[0], own: own[0] }),
      switching,
    });
  } catch {
    return null;
  }
}

/** The record label of a read a decision used (`kn:<stat>:<tier>`; HorseDecisionRecord route trail `src:` labels). */
export function opponentKnowledgeUseLabel(read: OpponentKnowledgeRead): string {
  return `kn:${read.stat}:${read.tier}`;
}

/**
 * THE THIN ACCESSORS EACH DECLARED STATISTIC REPLACES (HorseMind static reads of the deciding Horse's own view or the
 * 30-hand window). A file a consumer declares in ./consumers.d may not call these for a statistic it declares: the law
 * aDecisionNeverReadsAThinnerRecordThanThePlatformHolds.law.test.ts.
 */
export const OPPONENT_KNOWLEDGE_THIN_ACCESSORS: Readonly<Record<string, readonly string[]>> =
  Object.freeze({
    vpip: Object.freeze(['getStats', 'getScopedStats', 'bandFor', 'bandsForOpponents']),
    preflopRaise: Object.freeze([
      'getStats',
      'getScopedStats',
      'openRecordOf',
      'bandFor',
      'bandsForOpponents',
    ]),
    threeBet: Object.freeze(['getStats', 'getPair', 'omahaReraiseResponseOf']),
    foldToBet: Object.freeze([
      'foldVsAggressionRate',
      'riverFoldRate',
      'foldToCbetOf',
      'foldToCbetCountsOf',
      'foldToBetCountersOf',
      'riverBetFoldRecordOf',
      'postflopFoldShift',
    ]),
    raiseVsSmallBet: Object.freeze(['omahaFoldToRaisePriceOf', 'streetBullyRead', 'isLagBully']),
    betWhenCheckedTo: Object.freeze(['streetBullyRead', 'isLagBully', 'fastCalldownRead']),
    bigBetShare: Object.freeze(['streetBullyRead', 'shownRiverReadOf', 'riverBetFoldRecordOf']),
    foldToBigBet: Object.freeze([
      'foldVsAggressionRate',
      'riverFoldRate',
      'foldToBetCountersOf',
      'riverBetFoldRecordOf',
      'postflopFoldShift',
    ]),
    checkRaiseRate: Object.freeze(['omahaFoldToRaisePriceOf', 'streetBullyRead', 'isLagBully']),
  });

/**
 * Default people-anchored baseline priors for the postflop bet-size polarity and check-raise statistics when a caller
 * omits an explicit `prior` (resolving `tier: 'prior'` at `n === 0` without touching any pre-existing statistic id).
 */
export const OPPONENT_KNOWLEDGE_PEOPLE_PRIORS: Readonly<Record<string, number>> = Object.freeze({
  'holdem.cash.bigBetShare': 0.42,
  'holdem.cash.foldToBigBet': 0.49,
  'holdem.cash.checkRaiseRate': 0.08,
  'holdem.tournament.bigBetShare': 0.36,
  'holdem.tournament.foldToBigBet': 0.52,
  'holdem.tournament.checkRaiseRate': 0.07,
  'omaha.cash.bigBetShare': 0.48,
  'omaha.cash.foldToBigBet': 0.46,
  'omaha.cash.checkRaiseRate': 0.09,
  'omaha.tournament.vpip': 0.52,
  'omaha.tournament.preflopRaise': 0.22,
  'omaha.tournament.threeBet': 0.08,
  'omaha.tournament.foldToBet': 0.45,
  'omaha.tournament.raiseVsSmallBet': 0.11,
  'omaha.tournament.betWhenCheckedTo': 0.34,
  'omaha.tournament.bigBetShare': 0.44,
  'omaha.tournament.foldToBigBet': 0.48,
  'omaha.tournament.checkRaiseRate': 0.08,
});

/** Default people-anchored prior for a polarity or check-raise statistic id, or null when explicit prior is required. */
export function opponentKnowledgePeoplePrior(statId: string): number | null {
  return typeof statId === 'string' && Object.hasOwn(OPPONENT_KNOWLEDGE_PEOPLE_PRIORS, statId)
    ? OPPONENT_KNOWLEDGE_PEOPLE_PRIORS[statId]
    : null;
}

/** The statistic kind of a declared id (`holdem.cash.foldToBet` -> `foldToBet`), or null. */
export function opponentKnowledgeKind(statId: string): string | null {
  const s = opponentKnowledgeStat(statId);
  if (!s) return null;
  const kind = s.id.split('.')[2];
  return Object.hasOwn(OPPONENT_KNOWLEDGE_THIN_ACCESSORS, kind) ? kind : null;
}

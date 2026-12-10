/**
 * THE OMAHA PRESUMPTION READS HIS RECORD (omahaPresumptionReadsHisRecord; PLO lead-16 worker stackoff, 2026-12-08;
 * default OFF, read `=== true`). Pure arithmetic: no telemetry, no memory of its own, no draw.
 *
 * OWNER RULING 2026-12-08 6:33 PM CST (verbatim): "WHY ARE THEY USING BLANKET RULES, INSTEAD OF USING REAL TIME DATA ON
 * THE PLAYER?!" For this lane it supersedes the 2026-10-27 directive "tag them all aggressive" that
 * presumedAggressorRead (HorseOpponentExploit.ts) implements.
 *
 * WHY. Every PLO opponent the worker has not yet measured is presumed a preflop maniac (pfr read engaged at
 * MANIAC_MIN_RAISE_WIDTH or wider) until 15 decayed hands of THIS table size prove otherwise. The presumption feeds
 * the postflop pressure play (aggressiveBettorPressure: value bar -0.10, raise floor 0.90), the wide call-down and the
 * V53 pressure value raise. Trigger hand c94452c2 (2026-12-09 00:24Z, PLO4 heads-up): the person had 206 lifetime PLO4
 * hands at 20% preflop raises (opponent_hud_profiles, in the decision's packet), 12 of them heads-up, so the worker
 * still presumed him a maniac and the Horse 3-bet top two pair into his flop check-raise on 2 of 3 replay seeds
 * (v53_pressure_value_raise). The worker's counters are per table size and per process; the lifetime record that
 * production already attaches to every PLO4/PLO5 decision (omahaOpponentLifetimeHud, live) was never consulted by the
 * presumption, because its consumer (omahaOpponentLifetimeHudDecides) is off.
 *
 * WHAT IT DOES. Where the presumption would supply the raise read, his own preflop raise evidence decides instead:
 *   evidence  his lifetime pf.pfr count in this game from the decision's HUD packet (every table size), or, without a
 *             packet entry, the worker's decayed pfr / hands summed over every table size of this game and mode;
 *             the larger of the two (they overlap; never added).
 *   prior     PEOPLE, each player counted once: the per-player mean and spread of people's lifetime preflop raise rate
 *             in this game (opponent_hud_profiles 2026-12-08, people with 20+ opportunities; PLO4 52 players, PLO5
 *             32). Not the pooled hand rate, which one very frequent player dominates (PLO5 pooled 0.538 vs 0.268 per
 *             player). Beta(mean x K, (1 - mean) x K), K = mean (1 - mean) / sd^2 - 1 (method of moments).
 *   test      the presumption's own claim, "he raises at least MANIAC_MIN_RAISE_WIDTH of hands", at its posterior
 *             probability: kept when P(pfr >= MANIAC_MIN_RAISE_WIDTH) >= 0.5 (more likely than not: neither side of
 *             the question gets the benefit of the doubt), withheld otherwise. A player with no record is read at
 *             the people prior alone (P = 0.27 in PLO4, 0.33 in PLO5): no presumption.
 * A player whose own read already engages the maniac width (evidenced) or disproves the presumption is untouched.
 * Identity never enters; the same arithmetic for every opponent, person or Horse; public information only.
 */
import { betaCdf, MANIAC_MIN_RAISE_WIDTH } from './HorseOpponentExploit.js';

/** People's per-player lifetime preflop raise rate (each player once; opponent_hud_profiles 2026-12-08, 20+ opps). */
export const OMAHA_PEOPLE_PFR_PER_PLAYER: Readonly<
  Record<'plo4' | 'plo5', { mean: number; sd: number; players: number }>
> = Object.freeze({
  plo4: Object.freeze({ mean: 0.239, sd: 0.16, players: 52 }),
  plo5: Object.freeze({ mean: 0.268, sd: 0.197, players: 32 }),
});

/** The posterior probability at which the presumed maniac read is kept (more likely than not). */
export const OMAHA_PRESUMPTION_KEEP_PROBABILITY = 0.5;

export interface OmahaPresumptionEvidence {
  /** preflop raises */
  hits: number;
  /** preflop raise opportunities (hands) */
  opps: number;
  source: 'lifetime' | 'worker' | 'none';
}

export interface OmahaPresumptionVerdict {
  keep: boolean;
  /** P(pfr >= MANIAC_MIN_RAISE_WIDTH) under the people per-player prior and his evidence */
  maniacProbability: number;
  /** posterior mean of his preflop raise rate */
  mean: number;
  evidence: OmahaPresumptionEvidence;
}

/** Beta prior strength from the per-player mean and spread (method of moments), floored at 1 pseudo-hand. */
export function omahaPeoplePfrPriorStrength(mean: number, sd: number): number {
  return Math.max(1, (mean * (1 - mean)) / (sd * sd) - 1);
}

/** The larger of the two evidence sources (they overlap; never added). */
export function omahaPresumptionEvidenceOf(
  lifetime: readonly [number, number] | null | undefined,
  worker: { hits: number; opps: number } | null | undefined
): OmahaPresumptionEvidence {
  const lo = lifetime ? Math.max(0, Number(lifetime[0]) || 0) : 0;
  const lh = lifetime ? Math.max(0, Math.min(lo, Number(lifetime[1]) || 0)) : 0;
  const wo = worker ? Math.max(0, Number(worker.opps) || 0) : 0;
  const wh = worker ? Math.max(0, Math.min(wo, Number(worker.hits) || 0)) : 0;
  if (lo <= 0 && wo <= 0) return { hits: 0, opps: 0, source: 'none' };
  return lo >= wo
    ? { hits: lh, opps: lo, source: 'lifetime' }
    : { hits: wh, opps: wo, source: 'worker' };
}

/** The verdict for one opponent in PLO4 or PLO5; null for any other game (the caller keeps the presumption). */
export function omahaPresumptionVerdict(
  variant: string | null | undefined,
  evidence: OmahaPresumptionEvidence
): OmahaPresumptionVerdict | null {
  const v = String(variant ?? '').toLowerCase();
  if (v !== 'plo4' && v !== 'plo5') return null;
  const prior = OMAHA_PEOPLE_PFR_PER_PLAYER[v];
  const k = omahaPeoplePfrPriorStrength(prior.mean, prior.sd);
  const a = prior.mean * k + evidence.hits;
  const b = (1 - prior.mean) * k + (evidence.opps - evidence.hits);
  const maniacProbability = Math.max(0, Math.min(1, 1 - betaCdf(MANIAC_MIN_RAISE_WIDTH, a, b)));
  return {
    keep: maniacProbability >= OMAHA_PRESUMPTION_KEEP_PROBABILITY,
    maniacProbability,
    mean: a / (a + b),
    evidence,
  };
}

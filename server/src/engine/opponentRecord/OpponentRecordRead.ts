/**
 * THE ONE OPPONENT RECORD: the accessor (option opponentRecordIsOnePerPlayer, default OFF; lane SEATJOIN 2026-12-05).
 *
 * One read for every decision worker, every table, every game: a pure function of the player's record (his three
 * family profiles' per-context sections) and the decision's context. A context he has never played is read from his
 * other contexts and games, each moved to this context by the population's measured offset (logit scale) and weighed
 * by the measured cross-context agreement, then shrunk to the population at the measured strength K: a prior, never
 * a reset. His own cell in this context then updates that prior. The answer carries its uncertainty (mean and sd of
 * a Beta posterior) and the evidence used per level, so no consumer needs a hand-count step.
 *
 * Pure: no IO, no clock, no random draw. Public counts only.
 */
import type { HudFamily } from '../opponentHud/OpponentHudProfile.js';
import {
  parseRecordCtxKey,
  recordCountersOf,
  recordCtxKey,
  type OpponentRecordSections,
  type RecordContext,
} from './OpponentRecordSections.js';
import type { ExploitCounters } from '../HorseOpponentExploit.js';

export const RECORD_STATS = {
  vpip: ['vpip', 'hands'],
  pfr: ['pfr', 'hands'],
  rfi: ['rfi', 'rfiOpp'],
  threeBet: ['threeBet', 'threeBetOpp'],
  foldTo3Bet: ['foldTo3Bet', 'foldTo3BetOpp'],
  betCheckedTo: ['betCheckedTo', 'betCheckedToOpp'],
  foldToBet: ['foldToBet', 'foldToBetOpp'],
  riverCall: ['riverCall', 'riverCallOpp'],
} as const satisfies Record<string, readonly [keyof ExploitCounters, keyof ExploitCounters]>;
export type RecordStat = keyof typeof RECORD_STATS;
export const RECORD_STAT_NAMES = Object.keys(RECORD_STATS) as RecordStat[];

export interface RecordReadContext extends RecordContext {
  family: HudFamily;
}
/** Population constants, fitted on people only on a window before any grade (scripts/opponent-record-fit.ts). */
export interface RecordReadConstants {
  version: string;
  /** population rate per statistic per family per context key (falls back to the family's 'any') */
  pop: Record<RecordStat, Partial<Record<HudFamily, Record<string, number>>>>;
  /** shrink strength (pseudo-opportunities) per statistic: the measured between-player spread */
  K: Record<RecordStat, number>;
  /** agreement of a player's deviation across contexts of the SAME family (0..1) and across families (0..1) */
  rhoContext: Record<RecordStat, number>;
  rhoGame: Record<RecordStat, number>;
}
export interface RecordStatRead {
  mean: number;
  sd: number;
  /** opportunities in this exact context, in his other contexts of this family, in his other families */
  n: [number, number, number];
}
export type OpponentRecordRead = Record<RecordStat, RecordStatRead>;
/** The decision field (opponentRecordIsOnePerPlayer): every opponent's read for this decision's context. */
export interface OpponentRecordPacket {
  v: 1;
  ctx: RecordReadContext;
  /** the constants' fit version */
  constants: string;
  /** per opponent: his read, or null when his rows were not loaded (cold: counted, warmed) */
  opponents: Record<string, OpponentRecordRead | null>;
}

const logit = (p: number): number => {
  const q = Math.min(1 - 1e-6, Math.max(1e-6, p));
  return Math.log(q / (1 - q));
};
const expit = (x: number): number => 1 / (1 + Math.exp(-x));

export function recordPopulationRate(
  c: RecordReadConstants,
  stat: RecordStat,
  family: HudFamily,
  ctxKey: string
): number {
  const f = c.pop[stat]?.[family];
  const v = f?.[ctxKey] ?? f?.['any'];
  return typeof v === 'number' && v > 0 && v < 1 ? v : 0.5;
}

/**
 * Read one player for one decision context. `profiles` holds whatever of his three family records is loaded
 * (absent = none on file). Deterministic in its inputs.
 */
export function opponentRecordRead(
  profiles: Partial<Record<HudFamily, OpponentRecordSections | undefined>>,
  ctx: RecordReadContext,
  c: RecordReadConstants
): OpponentRecordRead {
  const targetKey = recordCtxKey(ctx);
  const out = {} as OpponentRecordRead;
  for (const stat of RECORD_STAT_NAMES) {
    const [hitF, oppF] = RECORD_STATS[stat];
    const pTarget = recordPopulationRate(c, stat, ctx.family, targetKey);
    const K = c.K[stat];
    // Pool every OTHER cell, moved to this context by the population offset, weighted by agreement.
    let uSum = 0;
    let wSum = 0;
    let wDev = 0;
    let nCtx = 0;
    let nGame = 0;
    let own = { h: 0, n: 0 };
    for (const fam of Object.keys(profiles).sort() as HudFamily[]) {
      const sec = profiles[fam];
      if (!sec) continue;
      for (const key of Object.keys(sec.ctx).sort()) {
        if (!parseRecordCtxKey(key)) continue;
        const counters = recordCountersOf(sec.ctx[key as keyof typeof sec.ctx])?.life;
        if (!counters) continue;
        const n = counters[oppF];
        const h = Math.min(n, counters[hitF]);
        if (!(n > 0)) continue;
        if (fam === ctx.family && key === targetKey) {
          own = { h, n };
          continue;
        }
        const rho = fam === ctx.family ? c.rhoContext[stat] : c.rhoGame[stat];
        if (!(rho > 0)) continue;
        const pSrc = recordPopulationRate(c, stat, fam, key);
        // his deviation from the population in that cell, shrunk at K, on the logit scale
        const dev = logit((h + K * pSrc) / (n + K)) - logit(pSrc);
        // his deviation carries over only as far as deviations agree across cells (rho: a regression slope)
        const u = (n / (n + K)) * n;
        uSum += u;
        wSum += rho * u;
        wDev += u * rho * dev;
        if (fam === ctx.family) nCtx += n;
        else nGame += n;
      }
    }
    // prior for this context: the population moved by his pooled deviation (no evidence: the population itself)
    const priorMean = uSum > 0 ? expit(logit(pTarget) + wDev / uSum) : pTarget;
    // prior strength: K pseudo-opportunities plus the borrowed evidence, already discounted by its agreement (rho)
    const strength = K + wSum;
    const a = priorMean * strength + own.h;
    const b = (1 - priorMean) * strength + (own.n - own.h);
    const mean = a / (a + b);
    const sd = Math.sqrt((a * b) / ((a + b) ** 2 * (a + b + 1)));
    out[stat] = { mean, sd, n: [own.n, nCtx, nGame] };
  }
  return out;
}

/**
 * OPPONENT SAMPLE GATES START FROM HIS SHARED RECORD (2026-12-28, shared memory Hand-1 consumer; option
 * opponentSampleGatesStartFromHisSharedRecord, read === true, default off; DECL-USE-ii.md).
 *
 * Bridges HorseOpponentSharedRead (three-level posterior: people -> shared record -> session, drift-capped)
 * into HorseOpponentExploit's maniac sample gate (withManiacPosteriorGate), replacing the raw 15-hand and
 * 8-opportunity floors with the same 0.90 credibility tests from Hand #1.
 * Kept in its own module so HorseOpponentExploit stays free of OpponentRecord* imports (acyclic DAG).
 */
import {
  EXPLOIT_ENVELOPE_MARGIN,
  EXPLOIT_PRIOR_STRENGTH,
  EXPLOIT_SIDES,
  EXPLOIT_STATS,
  MANIAC_MIN_RERAISE_WIDTH,
  MANIAC_SAMPLE_GATE,
  OPPONENT_EXPLOIT_VERSION,
  STAT_FIELDS,
  betaCdf,
  exploitEnvelopeFor,
  exploitEnvelopeVersionNow,
  statRead,
  type ExploitCounters,
  type ExploitStat,
  type ExploitStatRead,
  type ManiacPosteriorEvidence,
  type OpponentExploitRead,
} from './HorseOpponentExploit.js';
import type { ReadScope } from './HorseMind.js';
import {
  SHARED_RECORD_DRIFT,
  sharedRateBeyond,
  sharedRateRead,
  type SharedLevel,
} from './HorseOpponentSharedRead.js';

export interface SharedSampleGateLevels {
  readonly pfr: SharedLevel | null;
  readonly threeBet: SharedLevel | null;
}

export function maniacPosteriorOf(
  counters: ExploitCounters | undefined,
  scope: ReadScope | null,
  variant?: string | null,
  shared?: SharedSampleGateLevels | null
): ManiacPosteriorEvidence | null {
  if (!scope) return null;
  const envelope = exploitEnvelopeFor(scope, variant);
  if (!envelope) return null;
  const cell = envelope.pfr;
  const n = Math.max(0, Number(counters?.hands) || 0);
  const s = Math.max(0, Math.min(n, Number(counters?.pfr) || 0));
  const pfrLine = Math.min(0.999, cell.hi + MANIAC_SAMPLE_GATE.regularLineAboveP99);
  const pfrEst = sharedRateRead({
    pop: cell.mean,
    popStrength: EXPLOIT_PRIOR_STRENGTH,
    shared: shared?.pfr ?? null,
    session: n > 0 ? { hits: s, chances: n } : null,
    sessionInShared: false,
    drift: SHARED_RECORD_DRIFT.pfr,
  });
  const reCell = envelope.threeBet;
  const m = Math.max(0, Number(counters?.threeBetOpp) || 0);
  const r = Math.max(0, Math.min(m, Number(counters?.threeBet) || 0));
  const reEst = sharedRateRead({
    pop: reCell.mean,
    popStrength: EXPLOIT_PRIOR_STRENGTH,
    shared: shared?.threeBet ?? null,
    session: m > 0 ? { hits: r, chances: m } : null,
    sessionInShared: false,
    drift: SHARED_RECORD_DRIFT.threeBet,
  });
  if (!pfrEst || !reEst) return null;
  const pfrBeyond = sharedRateBeyond(pfrEst, pfrLine, betaCdf);
  const reBeyond = sharedRateBeyond(reEst, MANIAC_MIN_RERAISE_WIDTH, betaCdf);
  return Object.freeze({
    hands: n,
    threeBetOpp: m,
    pfrLine,
    pfrBeyond,
    pfrBeyondLine: pfrBeyond >= MANIAC_SAMPLE_GATE.credibility,
    pfrRate: pfrEst.rate,
    reLine: MANIAC_MIN_RERAISE_WIDTH,
    reBeyond,
    reBeyondLine: reBeyond >= MANIAC_SAMPLE_GATE.credibility,
    reRate: reEst.rate,
    sharedPfrChances: pfrEst.sharedChances,
    sharedReChances: reEst.sharedChances,
  });
}

export function withManiacPosteriorGate(
  read: OpponentExploitRead | null,
  counters: ExploitCounters | undefined,
  scope: ReadScope | null,
  variant?: string | null,
  shared?: SharedSampleGateLevels | null
): OpponentExploitRead | null {
  if (read?.presumed === true || !scope) return read;
  const evidence = maniacPosteriorOf(counters, scope, variant, shared);
  if (!evidence) return read;
  if (read) return Object.freeze({ ...read, maniacPosterior: evidence });
  // Hand #1 / thin short memory: if the shared record alone clears the 0.90 test, build a read carrying it.
  if (!evidence.pfrBeyondLine && !evidence.reBeyondLine) return null;
  const envelope = exploitEnvelopeFor(scope, variant);
  if (!envelope) return null;
  const stats = {} as Record<ExploitStat, ExploitStatRead>;
  for (const stat of EXPLOIT_STATS) {
    const [succ, opp] = STAT_FIELDS[stat];
    const measured = statRead(
      Number(counters?.[succ] ?? 0),
      Number(counters?.[opp] ?? 0),
      envelope[stat],
      EXPLOIT_SIDES[stat]
    );
    stats[stat] = { ...measured, engaged: null, excess: 0 };
  }
  if (evidence.pfrBeyondLine) {
    const edge = envelope.pfr.hi + EXPLOIT_ENVELOPE_MARGIN;
    stats.pfr = {
      mean: evidence.pfrRate,
      n: evidence.hands + evidence.sharedPfrChances,
      engaged: 'high',
      excess: Math.max(0, Math.min(1, (evidence.pfrRate - edge) / Math.max(1e-9, 1 - edge))),
    };
  }
  if (evidence.reBeyondLine) {
    const edge = envelope.threeBet.hi + EXPLOIT_ENVELOPE_MARGIN;
    stats.threeBet = {
      mean: evidence.reRate,
      n: evidence.threeBetOpp + evidence.sharedReChances,
      engaged: 'high',
      excess: Math.max(0, Math.min(1, (evidence.reRate - edge) / Math.max(1e-9, 1 - edge))),
    };
  }
  return Object.freeze({
    version: OPPONENT_EXPLOIT_VERSION,
    envelope: exploitEnvelopeVersionNow(),
    scope,
    stats: Object.freeze(stats),
    maniacPosterior: evidence,
  });
}

/**
 * OPPONENT PREFLOP READS START FROM HIS SHARED RECORD (2026-12-29, shared memory Hand-1 consumer; option
 * opponentPreflopReadsStartFromHisSharedRecord, read === true, default off).
 *
 * Bridges the three remaining unbridged preflop sample gates in HorseMind into HorseOpponentSharedRead
 * (three-level posterior: people -> shared platform record -> this session, drift-capped at SHARED_RECORD_DRIFT = 32):
 *   1. foldTo3BetOf (per-Horse `s.f3bOpps >= 8` floor, called by Hold'em & Omaha preflop 3-bet sizing/bluffing):
 *      when the deciding Horse's own row holds fewer than 8 faced-3-bet opportunities, reads `{opponentRecord}`
 *      (`rec.foldTo3Bet`) + session `f3bFolds / f3bOpps` and answers once combined chances reach 8.
 *   2. OMAHA_MANIAC_RERAISE_MIN_OPPS = 12 (`read.stats.threeBet.n >= 12` in `bandFor` under `omahaManiacReRaiseWidthMeasured`):
 *      when the worker's decayed `threeBet.n` is under 12, reads `{opponentRecord}` (`rec.threeBet`, falling back to
 *      `pf.reRaises / pf.faced`) + session `threeBet / threeBetOpp` and answers once combined chances >= 12.
 *   3. bandFor thin-view (under 8 own observations, when `thinViewBandReadsPlatformRecord` is
 *      not active so one-owner-per-read holds strictly): reads `{opponentRecord}` (`rec.vpip`, `rec.pfr`, falling back to
 *      `pf`) and applies the live `bandFor` range bound shift once combined chances reach 8 (respecting `omahaEnv` in
 *      PLO4/PLO5/PLO6 and Hold'em's lines in NLH).
 *
 * Pure arithmetic on public action counts only: no card of another player, no identity flag, no clock, no random draw.
 */
import { EXPLOIT_PRIOR_STRENGTH, exploitEnvelopeFor } from './HorseOpponentExploit.js';
import type { ReadScope } from './HorseMind.js';
import {
  SHARED_RECORD_DRIFT,
  sharedLevelFromCounts,
  sharedLevelFromRecord,
  sharedRateRead,
  type SharedLevel,
} from './HorseOpponentSharedRead.js';
import { OPPONENT_RECORD_CONSTANTS } from './opponentRecord/OpponentRecordConstants.js';
import type { OpponentRecordRead, RecordReadContext } from './opponentRecord/OpponentRecordRead.js';
import type { RecordPfRead } from './opponentRecord/OpponentRecordSections.js';

export const SHARED_FOLD_TO_3BET_MIN_OPPS = 8;
export const SHARED_BAND_MIN_CHANCES = 8;
export const SHARED_OMAHA_MANIAC_RERAISE_MIN_OPPS = 12;

export type PreflopEnvelope = NonNullable<ReturnType<typeof exploitEnvelopeFor>>;

export interface SharedPreflopRecordInputs {
  readonly rec: OpponentRecordRead | null | undefined;
  readonly ctx: RecordReadContext | null | undefined;
  readonly pfRead: RecordPfRead | null | undefined;
}

/**
 * Three-level shared-record bridge for `foldTo3BetOf` when the deciding Horse's own row is below 8 opps.
 * Returns null if combined chances are below 8 (an unread stranger stays null).
 */
export function sharedFoldTo3BetRead(
  inputs: SharedPreflopRecordInputs,
  scope: ReadScope | null,
  variant: string | null | undefined,
  session: { readonly folds: number; readonly opps: number } | null
): number | null {
  if (!scope) return null;
  const env = exploitEnvelopeFor(scope, variant);
  const popMean = env?.foldTo3Bet.mean ?? 0.5;
  const level: SharedLevel | null =
    inputs.rec && inputs.ctx
      ? sharedLevelFromRecord(
          inputs.rec.foldTo3Bet,
          'foldTo3Bet',
          inputs.ctx,
          OPPONENT_RECORD_CONSTANTS
        )
      : null;
  if (!level || !(level.chances > 0)) return null;
  const sessOpps = session ? Math.max(0, Number(session.opps) || 0) : 0;
  const sessFolds = session ? Math.max(0, Math.min(sessOpps, Number(session.folds) || 0)) : 0;
  const est = sharedRateRead({
    pop: popMean,
    popStrength: EXPLOIT_PRIOR_STRENGTH,
    shared: level,
    session: sessOpps > 0 ? { hits: sessFolds, chances: sessOpps } : null,
    sessionInShared: false,
    drift: SHARED_RECORD_DRIFT.foldTo3Bet,
  });
  if (!est) return null;
  if (est.sessionChances + est.sharedChances < SHARED_FOLD_TO_3BET_MIN_OPPS) return null;
  return est.rate;
}

/**
 * Three-level shared-record bridge for `OMAHA_MANIAC_RERAISE_MIN_OPPS` (`12`) in `bandFor` when
 * `omahaManiacReRaiseWidthMeasured` is active and the worker's decayed `read.stats.threeBet.n` is under 12.
 */
export function sharedOmahaManiacReRaiseWidth(
  inputs: SharedPreflopRecordInputs,
  scope: ReadScope | null,
  variant: string | null | undefined,
  maniacWhole: number,
  session: { readonly hits: number; readonly opps: number } | null
): number | null {
  if (!scope || !scope.startsWith('omaha:') || !(maniacWhole > 0)) return null;
  const env = exploitEnvelopeFor(scope, variant);
  if (!env) return null;
  let threeBetLevel: SharedLevel | null =
    inputs.rec && inputs.ctx
      ? sharedLevelFromRecord(
          inputs.rec.threeBet,
          'threeBet',
          inputs.ctx,
          OPPONENT_RECORD_CONSTANTS
        )
      : null;
  const pf = inputs.pfRead?.x ?? inputs.pfRead?.m ?? inputs.pfRead?.g ?? null;
  if ((!threeBetLevel || threeBetLevel.chances === 0) && pf && pf.faced > 0) {
    threeBetLevel = sharedLevelFromCounts(
      pf.reRaises,
      pf.faced,
      env.threeBet.mean,
      EXPLOIT_PRIOR_STRENGTH
    );
  }
  if (!threeBetLevel || !(threeBetLevel.chances > 0)) return null;
  const sessOpps = session ? Math.max(0, Number(session.opps) || 0) : 0;
  const sessHits = session ? Math.max(0, Math.min(sessOpps, Number(session.hits) || 0)) : 0;
  const est = sharedRateRead({
    pop: env.threeBet.mean,
    popStrength: EXPLOIT_PRIOR_STRENGTH,
    shared: threeBetLevel,
    session: sessOpps > 0 ? { hits: sessHits, chances: sessOpps } : null,
    sessionInShared: false,
    drift: SHARED_RECORD_DRIFT.threeBet,
  });
  if (!est) return null;
  if (est.sessionChances + est.sharedChances < SHARED_OMAHA_MANIAC_RERAISE_MIN_OPPS) return null;
  return Math.min(maniacWhole, Math.max(0.02, est.rate));
}

/**
 * Three-level shared-record bridge for `bandFor` when the worker's own row holds fewer than 8 observations.
 * Applies the exact `bandFor` `lo` delta for open/threebet/fourbet (`pfrRate`) and limp/call (`vpipRate`) using
 * `omahaEnv` thresholds in Omaha (PLO4/PLO5/PLO6) and Hold'em thresholds in NLH. Returns 0 when no shift applies.
 */
export function sharedThinViewBandDelta(
  inputs: SharedPreflopRecordInputs,
  scope: ReadScope | null,
  variant: string | null | undefined,
  omahaEnv: PreflopEnvelope | null | undefined,
  line: string,
  session: { readonly chances: number; readonly vpip: number; readonly pfr: number } | null
): { readonly deltaLo: number; readonly acted: boolean } {
  if (!scope) return { deltaLo: 0, acted: false };
  const env = omahaEnv ?? exploitEnvelopeFor(scope, variant);
  if (!env) return { deltaLo: 0, acted: false };
  let pfrLevel: SharedLevel | null =
    inputs.rec && inputs.ctx
      ? sharedLevelFromRecord(inputs.rec.pfr, 'pfr', inputs.ctx, OPPONENT_RECORD_CONSTANTS)
      : null;
  let vpipLevel: SharedLevel | null =
    inputs.rec && inputs.ctx
      ? sharedLevelFromRecord(inputs.rec.vpip, 'vpip', inputs.ctx, OPPONENT_RECORD_CONSTANTS)
      : null;
  const pf = inputs.pfRead?.x ?? inputs.pfRead?.m ?? inputs.pfRead?.g ?? null;
  if (pf) {
    if ((!pfrLevel || pfrLevel.chances === 0) && pf.open > 0) {
      pfrLevel = sharedLevelFromCounts(
        pf.openRaises,
        pf.open,
        env.pfr.mean,
        EXPLOIT_PRIOR_STRENGTH
      );
    }
    const pfEntryOpps = pf.open + pf.faced;
    const pfEntryHits = pf.openRaises + pf.limps + pf.coldCalls + pf.reRaises;
    if ((!vpipLevel || vpipLevel.chances === 0) && pfEntryOpps > 0) {
      vpipLevel = sharedLevelFromCounts(
        Math.min(pfEntryOpps, pfEntryHits),
        pfEntryOpps,
        env.vpip.mean,
        EXPLOIT_PRIOR_STRENGTH
      );
    }
  }
  const sessN = session ? Math.max(0, Number(session.chances) || 0) : 0;
  const sessPfr = session ? Math.max(0, Math.min(sessN, Number(session.pfr) || 0)) : 0;
  const sessVpip = session ? Math.max(0, Math.min(sessN, Number(session.vpip) || 0)) : 0;

  let deltaLo = 0;
  if (line === 'open' || line === 'threebet' || line === 'fourbet') {
    if (!pfrLevel || !(pfrLevel.chances > 0)) return { deltaLo: 0, acted: false };
    const pfrEst = sharedRateRead({
      pop: env.pfr.mean,
      popStrength: EXPLOIT_PRIOR_STRENGTH,
      shared: pfrLevel,
      session: sessN > 0 ? { hits: sessPfr, chances: sessN } : null,
      sessionInShared: false,
      drift: SHARED_RECORD_DRIFT.pfr,
    });
    const total = pfrEst ? pfrEst.sessionChances + pfrEst.sharedChances : 0;
    if (!pfrEst || total < SHARED_BAND_MIN_CHANCES) return { deltaLo: 0, acted: false };
    const conf = Math.min(1, total / 25);
    const nitCeil = omahaEnv ? Math.max(0.08, omahaEnv.rfi.mean - 0.12) : 0.1;
    const wideFloor = omahaEnv ? Math.min(0.65, omahaEnv.rfi.mean + 0.14) : 0.3;
    if (pfrEst.rate < nitCeil) deltaLo += 0.12 * conf;
    else if (pfrEst.rate > wideFloor) deltaLo -= 0.1 * conf;
  } else if (line === 'limp' || line === 'call') {
    if (!vpipLevel || !(vpipLevel.chances > 0)) return { deltaLo: 0, acted: false };
    const vpipEst = sharedRateRead({
      pop: env.vpip.mean,
      popStrength: EXPLOIT_PRIOR_STRENGTH,
      shared: vpipLevel,
      session: sessN > 0 ? { hits: sessVpip, chances: sessN } : null,
      sessionInShared: false,
      drift: SHARED_RECORD_DRIFT.pfr,
    });
    const total = vpipEst ? vpipEst.sessionChances + vpipEst.sharedChances : 0;
    if (!vpipEst || total < SHARED_BAND_MIN_CHANCES) return { deltaLo: 0, acted: false };
    const conf = Math.min(1, total / 25);
    const looseFloor = omahaEnv ? Math.min(0.82, omahaEnv.vpip.mean + 0.15) : 0.5;
    const tightCeil = omahaEnv ? Math.max(0.18, omahaEnv.vpip.mean - 0.15) : 0.18;
    if (vpipEst.rate > looseFloor) deltaLo -= 0.08 * conf;
    else if (vpipEst.rate < tightCeil) deltaLo += 0.08 * conf;
  }
  return { deltaLo, acted: deltaLo !== 0 };
}

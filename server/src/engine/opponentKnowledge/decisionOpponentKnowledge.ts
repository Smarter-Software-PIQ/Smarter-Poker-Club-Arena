/**
 * THE SHARED OPPONENT READ AT DECISION TIME (2026-12-22, adapt25). INFRASTRUCTURE: no engine code calls it yet, so it
 * changes no Horse decision. A consumer option (./consumers.d) calls ONLY this:
 *
 *     const read = decisionOpponentKnowledge(opponentUserId, 'omaha.cash.threeBet', { atMs, prior, own });
 *
 * It takes the tiers of the decision in flight from the lifetime profile packet the decision carries (OpponentHud.ts:
 * his lifetime counts, and for folds to a first wager his current session; the packet carries no separate 7-day layer,
 * so the `recent` tier is not supplied yet), adds the deciding Horse's own view when
 * the caller hands it, and answers opponentKnowledge(). With no packet (a game or decision class the packet does not
 * reach yet) the tiers are the own view alone and the answer says so (`tier` own or prior, `held.lifetime` 0): the
 * consumer still gets the shrunk read instead of a raw thin rate, and the record shows the platform tier was missing.
 * Each use is written to the decision's route trail as `src:kn:<stat>:<tier>`, once per label however often the decision
 * asks (BrainTelemetry noteDecisionSourceOnce: armed telemetry and an open decision scope only; measurement only).
 *
 * A ROW OF THIS GAME AND FORMAT (2026-12-24, memread28). The lifetime profile is kept per card family: in Hold'em it
 * mixes cash and tournaments, and it has no PLO6 family. A consumer whose statistic must come from the record of THIS
 * game and THIS format hands in the counts of the platform's shared row of that game and format (`platform`); they are
 * then the lifetime tier, in place of the packet's (never added to it), and the layer reads `row`.
 *
 * Identity: the opponent is a user id used as a map key; nothing here reads what kind of player it is.
 */
import { noteDecisionSourceOnce } from '../BrainTelemetry.js';
import type { ExploitCounters, ExploitCountersWithLong } from '../HorseOpponentExploit.js';
import {
  decisionHudCounts,
  decisionHudFamily,
  decisionHudOpponent,
  hudBigBetShareCounts,
  hudPreflopExactCounts,
  hudSessionKeysRecord,
  hudSessionRecord,
} from '../opponentHud/OpponentHud.js';
import { HUD_TABLE_SIZES, type HudFamily } from '../opponentHud/OpponentHudProfile.js';
import {
  decisionRecordContext,
  decisionRecordOf,
  decisionRecordPfOf,
  recordStyleOf,
  recordWagerCellsOf,
} from '../opponentRecord/OpponentRecordDecision.js';
import type { RecordStatRead } from '../opponentRecord/OpponentRecordRead.js';
import {
  opponentKnowledge,
  opponentKnowledgeKind,
  opponentKnowledgePeoplePrior,
  opponentKnowledgeUseLabel,
  type KnowledgeCount,
  type KnowledgeTiers,
  type OpponentKnowledgeRead,
} from './OpponentKnowledge.js';

const NLH_FORMAT_RECORD_MIN_HANDS = 8;
const NLH_LOCAL_EXPLOIT_GATE_HANDS = 15;
const NLH_SHARED_SHRINK_K = 12;
const NLH_SHARED_HANDS_CAP = 300;

const STREETS = ['f', 't', 'r'] as const;
const PLAYERS = ['hu', 'mw'] as const;
/**
 * The lifetime profile statistics each statistic kind is the sum of, by what OpponentHudProfile.ts COUNTS under the
 * key, not by how the key reads: `rBet.s` is his raise of a first bet under 0.4 pot, while `vs.<s>.raise.sm` is how
 * often his own small raise was strong when shown (the law plays both and proves the difference). stab + lead are his
 * two kinds of first chance on an unbet street, so together they are every such chance.
 */
export const OPPONENT_KNOWLEDGE_PROFILE_KEYS: Readonly<Record<string, readonly string[]>> =
  Object.freeze({
    vpip: Object.freeze(['pf.vpip']),
    preflopRaise: Object.freeze(['pf.pfr']),
    threeBet: Object.freeze(['pf.3bet']),
    foldToBet: Object.freeze(
      STREETS.flatMap((s) => ['sm', 'bg'].flatMap((z) => PLAYERS.map((pl) => `${s}.fb.${z}.${pl}`)))
    ),
    raiseVsSmallBet: Object.freeze(STREETS.map((s) => `${s}.rBet.s`)),
    betWhenCheckedTo: Object.freeze(
      STREETS.flatMap((s) =>
        ['stab', 'lead'].flatMap((l) => PLAYERS.map((pl) => `${s}.${l}.${pl}`))
      )
    ),
    bigBetShare: Object.freeze(STREETS.flatMap((s) => ['l', 'o'].map((b) => `${s}.bsz.${b}`))),
    foldToBigBet: Object.freeze(STREETS.flatMap((s) => PLAYERS.map((pl) => `${s}.fb.bg.${pl}`))),
    checkRaiseRate: Object.freeze(STREETS.map((s) => `${s}.xr`)),
  });

/**
 * What the lifetime tier is made of. `raw`: every chance since his first hand. `blended`: the packet carries only the
 * profile's blend for this statistic (a quarter of the lifetime counts plus three quarters of the 7-day layer), so the
 * sample shown is smaller than the platform holds. `row`: the counts of the platform's shared row of this game and
 * format, handed in by the consumer. `none`: no packet, or nothing on him.
 */
export type KnowledgeLifetimeLayer = 'raw' | 'blended' | 'row' | 'none';

const sumOf = (
  counts: Readonly<Record<string, readonly [number, number]>> | undefined,
  keys: readonly string[]
): [number, number] => {
  let n = 0;
  let h = 0;
  if (counts)
    for (const k of keys) {
      const c = counts[k];
      if (!Array.isArray(c) || !(c[0] > 0) || !Number.isFinite(c[0]) || !Number.isFinite(c[1]))
        continue;
      n += c[0];
      h += Math.min(c[0], Math.max(0, c[1]));
    }
  return [n, h];
};

/** Raw lifetime preflop counts: the exact table-size split summed (present on preflop and postflop packets). */
const preflopExact = (opponentId: string, family: HudFamily, key: string): [number, number] => {
  let n = 0;
  let h = 0;
  for (const size of HUD_TABLE_SIZES) {
    const c = hudPreflopExactCounts(opponentId, family, key, size);
    if (c && c.opps > 0) {
      n += c.opps;
      h += Math.min(c.opps, c.hits);
    }
  }
  return [n, h];
};

/**
 * Dominant table-size bucket ('hu' | 'short' | 'full') of `opponentId` in the installed packet's
 * exact `pf.vpip.{hu,sh,fr}.opps` counters, or `null` when no table-size split counts are present.
 * Pure read; never throws.
 */
export function decisionOpponentDominantTableSize(
  opponentId: string
): 'hu' | 'short' | 'full' | null {
  try {
    const family = decisionHudFamily();
    if (!family || typeof opponentId !== 'string' || opponentId.length === 0) return null;
    const hu = hudPreflopExactCounts(opponentId, family, 'pf.vpip', 'hu')?.opps ?? 0;
    const sh = hudPreflopExactCounts(opponentId, family, 'pf.vpip', 'sh')?.opps ?? 0;
    const fr = hudPreflopExactCounts(opponentId, family, 'pf.vpip', 'fr')?.opps ?? 0;
    if (!(hu + sh + fr > 0)) return null;
    if (sh >= fr && sh >= hu) return 'short';
    if (hu > sh && hu >= fr) return 'hu';
    return 'full';
  } catch {
    return null;
  }
}

/**
 * Synthesizes `{ lifetime, recent? }` deterministically from the installed shared `opponentRecord` packet
 * (`OpponentRecordDecision`) when `opponentHud` has no counts for `(opponentId, kind)` (for example in PLO6,
 * tournaments without an attached HUD packet, or cross-context rematches). Preserves `[chances, hits]` order
 * and subtracts the fast window from lifetime before splitting out a diverged `recent` tier so no hand is
 * ever counted twice. Returns `null` when no `opponentRecord` packet is installed or the opponent holds 0
 * opportunities for `kind`.
 */
function recordRowTiersOf(
  opponentId: string,
  kind: string,
  options?: {
    readonly requiredNlhMode?: 'cash' | 'tournament' | null;
    readonly hudHasOpponent?: boolean;
  }
): { readonly lifetime: KnowledgeCount; readonly recent?: KnowledgeCount } | null {
  const ctx = decisionRecordContext();
  if (!ctx) return null;
  const requiredNlhMode = options?.requiredNlhMode ?? null;
  if (requiredNlhMode !== null) {
    if (ctx.family !== 'nlh' || ctx.mode !== requiredNlhMode) return null;
  }
  const rec = decisionRecordOf(opponentId);
  const pf = decisionRecordPfOf(opponentId);
  const modePfc = pf?.m ?? null;
  const pfc = requiredNlhMode !== null ? modePfc : (pf?.m ?? pf?.g ?? pf?.x ?? null);
  const wag = recordWagerCellsOf(opponentId);
  const sty = recordStyleOf(opponentId);
  if (!rec && !pfc && !wag && !sty) return null;

  if (requiredNlhMode !== null) {
    const formatDeals =
      pf !== undefined
        ? modePfc
          ? modePfc.open + modePfc.faced
          : 0
        : Math.max(rec?.vpip?.n?.[0] ?? 0, rec?.pfr?.n?.[0] ?? 0);
    if (formatDeals < NLH_FORMAT_RECORD_MIN_HANDS) return null;
    if (options?.hudHasOpponent === true) {
      // OpponentRecord does not track size-split `< 0.40` small-bet raise opportunities (`rBet.s`);
      // fall back to OpponentHud when that sub-counter is requested and HUD holds the opponent.
      if (kind === 'raiseVsSmallBet') return null;
      if (
        kind === 'foldToBigBet' &&
        !((rec?.foldToBet?.post?.[1] ?? 0) > 0 || (rec?.riverCall?.post?.[1] ?? 0) > 0)
      ) {
        return null;
      }
    }
  }

  const fromStatRead = (
    statRead: RecordStatRead | undefined,
    exactCounts?: readonly [number, number] | null,
    preferExact = false
  ): { readonly lifetime: KnowledgeCount; readonly recent?: KnowledgeCount } | null => {
    const postOpps = statRead?.post?.[1] ?? 0;
    const postHits = statRead?.post?.[0] ?? 0;
    const hasExact =
      Array.isArray(exactCounts) &&
      Number.isFinite(exactCounts[0]) &&
      Number.isFinite(exactCounts[1]) &&
      exactCounts[0] > 0 &&
      (preferExact || exactCounts[0] > postOpps);
    const totalOpps = hasExact ? exactCounts[0] : postOpps;
    const rawHits = hasExact ? exactCounts[1] : postHits;
    if (!(Number.isFinite(totalOpps) && totalOpps > 0 && Number.isFinite(rawHits))) return null;
    const totalHits = Math.min(totalOpps, Math.max(0, rawHits));

    const fastOpps = statRead?.fast?.[1] ?? 0;
    const fastRawHits = statRead?.fast?.[0] ?? 0;
    if (
      Number.isFinite(fastOpps) &&
      fastOpps >= 1 &&
      Number.isFinite(fastRawHits) &&
      totalOpps > fastOpps
    ) {
      const fastHits = Math.min(fastOpps, Math.max(0, fastRawHits));
      const priorOpps = totalOpps - fastOpps;
      const priorHits = Math.min(priorOpps, Math.max(0, totalHits - fastHits));
      if (priorOpps > 0 && Math.abs(fastHits / fastOpps - priorHits / priorOpps) > 0.005) {
        return {
          lifetime: [priorOpps, priorHits] as const,
          recent: [fastOpps, fastHits] as const,
        };
      }
    }
    return { lifetime: [totalOpps, totalHits] as const };
  };

  const sumWagerFreq = (pattern: RegExp): [number, number] | null => {
    if (!wag) return null;
    const primary = wag[ctx.family]?.f;
    const sources = primary
      ? [primary]
      : Object.keys(wag)
          .sort()
          .map((f) => wag[f as HudFamily]?.f)
          .filter((x): x is Record<string, [number, number]> => Boolean(x));
    let opps = 0;
    let hits = 0;
    for (const map of sources) {
      for (const [k, pair] of Object.entries(map)) {
        if (!pattern.test(k) || !Array.isArray(pair)) continue;
        const n = pair[0];
        const h = pair[1];
        if (Number.isFinite(n) && n > 0 && Number.isFinite(h)) {
          opps += n;
          hits += Math.min(n, Math.max(0, h));
        }
      }
    }
    return opps > 0 ? [opps, hits] : null;
  };

  const sumStyleRaises = (): [number, number] | null => {
    const a = sty?.a;
    if (!a) return null;
    let opps = 0;
    let hits = 0;
    for (const st of ['flop', 'turn', 'river'] as const) {
      const cell = a[st];
      if (!cell) continue;
      const n = cell.raiseOpps;
      const h = cell.raises;
      if (Number.isFinite(n) && n > 0 && Number.isFinite(h)) {
        opps += n;
        hits += Math.min(n, Math.max(0, h));
      }
    }
    return opps > 0 ? [opps, hits] : null;
  };

  const preferPureModePf = requiredNlhMode !== null;
  switch (kind) {
    case 'vpip': {
      const pfTotal =
        pfc && pfc.open + pfc.faced > 0
          ? ([
              pfc.open + pfc.faced,
              Math.min(
                pfc.open + pfc.faced,
                Math.max(0, pfc.openRaises + pfc.limps + pfc.reRaises + pfc.coldCalls)
              ),
            ] as const)
          : null;
      return fromStatRead(rec?.vpip, pfTotal, preferPureModePf);
    }
    case 'preflopRaise': {
      const pfRaise =
        pfc && pfc.open + pfc.faced > 0
          ? ([
              pfc.open + pfc.faced,
              Math.min(pfc.open + pfc.faced, Math.max(0, pfc.openRaises + pfc.reRaises)),
            ] as const)
          : null;
      return fromStatRead(rec?.pfr, pfRaise, preferPureModePf);
    }
    case 'threeBet': {
      const pfThreeBet =
        pfc && pfc.faced > 0
          ? ([pfc.faced, Math.min(pfc.faced, Math.max(0, pfc.reRaises))] as const)
          : null;
      return fromStatRead(rec?.threeBet, pfThreeBet, preferPureModePf);
    }
    case 'foldToBet':
      return fromStatRead(rec?.foldToBet);
    case 'foldToBigBet': {
      const fromFold = fromStatRead(rec?.foldToBet);
      if (fromFold) return fromFold;
      const rc = rec?.riverCall;
      const rcOpps = rc?.post?.[1] ?? 0;
      const rcCalls = rc?.post?.[0] ?? 0;
      if (Number.isFinite(rcOpps) && rcOpps > 0 && Number.isFinite(rcCalls)) {
        const folds = Math.min(rcOpps, Math.max(0, rcOpps - rcCalls));
        return { lifetime: [rcOpps, folds] as const };
      }
      return null;
    }
    case 'betWhenCheckedTo': {
      const fromBet = fromStatRead(rec?.betCheckedTo);
      if (fromBet) return fromBet;
      const wf = sumWagerFreq(/^[tr]\.(stab|lead)\.(hu|mw)$/);
      return wf ? { lifetime: wf } : null;
    }
    case 'checkRaiseRate': {
      const sr = sumStyleRaises() ?? sumWagerFreq(/^[tr]\.raise\.(hu|mw)$/);
      return sr ? { lifetime: sr } : null;
    }
    case 'raiseVsSmallBet': {
      const wr = sumWagerFreq(/^[tr]\.raise\.(hu|mw)$/) ?? sumStyleRaises();
      return wr ? { lifetime: wr } : null;
    }
    case 'bigBetShare': {
      const z = sty?.z;
      if (!z) return null;
      let opps = 0;
      let big = 0;
      for (const b of ['small', 'medium', 'large', 'overbet'] as const) {
        const n = z[b]?.bets ?? 0;
        if (Number.isFinite(n) && n > 0) {
          opps += n;
          if (b === 'large' || b === 'overbet') big += n;
        }
      }
      return opps > 0 ? { lifetime: [opps, Math.min(opps, big)] as const } : null;
    }
    default:
      return null;
  }
}

/** Live recent/7d-blended vs raw-lifetime tiers for one opponent and statistic kind (pure read of the installed packet). */
export function decisionKnowledgeTiers(
  opponentId: string,
  kind: string,
  atMs: number,
  own?: KnowledgeCount | null,
  platform?: KnowledgeCount | null,
  requiredNlhMode?: 'cash' | 'tournament' | null
): { tiers: KnowledgeTiers; layer: KnowledgeLifetimeLayer } {
  const ownTier = own ? { own } : {};
  const fallbackFromRecord = (): { tiers: KnowledgeTiers; layer: KnowledgeLifetimeLayer } => {
    if (requiredNlhMode === 'cash' || requiredNlhMode === 'tournament') {
      const ctx = decisionRecordContext();
      if (ctx && ctx.family === 'nlh' && ctx.mode !== requiredNlhMode) {
        return { tiers: ownTier, layer: 'none' };
      }
    }
    const recTiers = recordRowTiersOf(
      opponentId,
      kind,
      requiredNlhMode === 'cash' || requiredNlhMode === 'tournament'
        ? { requiredNlhMode, hudHasOpponent: false }
        : undefined
    );
    if (!recTiers) return { tiers: ownTier, layer: 'none' };
    return {
      tiers: {
        lifetime: recTiers.lifetime,
        ...(recTiers.recent ? { recent: recTiers.recent } : {}),
        ...ownTier,
      },
      layer: 'row',
    };
  };
  // the consumer's own row of this game and format stands in for the family packet (which may mix formats)
  if (
    Array.isArray(platform) &&
    platform.length === 2 &&
    Number.isFinite(platform[0]) &&
    Number.isFinite(platform[1]) &&
    platform[0] > 0
  )
    return { tiers: { lifetime: [platform[0], platform[1]] as const, ...ownTier }, layer: 'row' };
  const keys = Object.hasOwn(OPPONENT_KNOWLEDGE_PROFILE_KEYS, kind)
    ? OPPONENT_KNOWLEDGE_PROFILE_KEYS[kind]
    : undefined;
  if (!keys) return { tiers: ownTier, layer: 'none' };
  const family = decisionHudFamily();
  const o = family ? decisionHudOpponent(opponentId, family) : undefined;
  const effectiveNlhMode =
    requiredNlhMode !== undefined
      ? requiredNlhMode
      : family === 'nlh' && decisionRecordContext()?.family === 'nlh'
        ? decisionRecordContext()!.mode
        : null;
  if (effectiveNlhMode === 'cash' || effectiveNlhMode === 'tournament') {
    const fmtRecTiers = recordRowTiersOf(opponentId, kind, {
      requiredNlhMode: effectiveNlhMode,
      hudHasOpponent: Boolean(family && o),
    });
    if (fmtRecTiers) {
      let liveNow: KnowledgeCount | null = null;
      if (family === 'nlh' && o) {
        if (kind === 'bigBetShare') {
          const pol = hudBigBetShareCounts(opponentId, family, atMs);
          if (pol && pol.live && pol.session[0] > 0) liveNow = pol.session;
        } else if (kind === 'foldToBet') {
          const ses = hudSessionRecord(opponentId, family, atMs);
          if (ses && ses.live && ses.session.n > 0) {
            liveNow = [ses.session.n, ses.session.f] as const;
          }
        } else {
          const ses = hudSessionKeysRecord(opponentId, family, keys, atMs);
          if (ses && ses.live && ses.session[0] > 0) liveNow = ses.session;
        }
      }
      if (liveNow && liveNow[0] > 0) {
        const lifeN =
          fmtRecTiers.lifetime[0] >= liveNow[0]
            ? fmtRecTiers.lifetime[0] - liveNow[0]
            : fmtRecTiers.lifetime[0];
        const lifeH =
          fmtRecTiers.lifetime[0] >= liveNow[0]
            ? Math.min(lifeN, Math.max(0, fmtRecTiers.lifetime[1] - liveNow[1]))
            : fmtRecTiers.lifetime[1];
        return {
          tiers: {
            now: liveNow,
            lifetime: [lifeN, lifeH] as const,
            ...(fmtRecTiers.recent ? { recent: fmtRecTiers.recent } : {}),
            ...ownTier,
          },
          layer: 'row',
        };
      }
      return {
        tiers: {
          lifetime: fmtRecTiers.lifetime,
          ...(fmtRecTiers.recent ? { recent: fmtRecTiers.recent } : {}),
          ...ownTier,
        },
        layer: 'row',
      };
    }
  }
  if (!family || !o) return fallbackFromRecord();
  if (kind === 'bigBetShare') {
    const polarity = hudBigBetShareCounts(opponentId, family, atMs);
    if (!polarity) return fallbackFromRecord();
    const { raw, blended, session, live } = polarity;
    if (raw[0] > 0) {
      const hasLiveSession = live && session[0] > 0 && raw[0] >= session[0];
      const sesN = hasLiveSession ? session[0] : 0;
      const sesH = hasLiveSession ? session[1] : 0;
      const priorLifeN = raw[0] - sesN;
      const priorLifeH = Math.min(priorLifeN, Math.max(0, raw[1] - sesH));
      const priorLife: [number, number] = [priorLifeN, priorLifeH];
      const priorBlendedN = Math.max(0, blended[0] - sesN);
      const priorBlendedH = Math.min(priorBlendedN, Math.max(0, blended[1] - sesH));
      let recentTier: { recent?: KnowledgeCount } = {};
      if (
        priorLife[0] > 0 &&
        priorBlendedN > 0 &&
        Math.abs(priorBlendedH / priorBlendedN - priorLife[1] / priorLife[0]) > 0.005
      ) {
        const recN = (priorBlendedN - 0.25 * priorLife[0]) / 0.75;
        const recH = (priorBlendedH - 0.25 * priorLife[1]) / 0.75;
        if (recN >= 1 && Number.isFinite(recN) && Number.isFinite(recH)) {
          recentTier = { recent: [recN, Math.min(recN, Math.max(0, recH))] as const };
        }
      }
      return {
        tiers: {
          ...(hasLiveSession ? { now: session } : {}),
          lifetime: priorLife,
          ...recentTier,
          ...ownTier,
        },
        layer: 'raw',
      };
    }
    if (blended[0] > 0) {
      const hasLiveSession = live && session[0] > 0 && blended[0] + 0.5 >= session[0];
      if (hasLiveSession) {
        const priorBlendedN = Math.max(0, blended[0] - session[0]);
        const priorBlendedH = Math.min(priorBlendedN, Math.max(0, blended[1] - session[1]));
        return {
          tiers: {
            now: session,
            lifetime: [priorBlendedN, priorBlendedH] as const,
            ...ownTier,
          },
          layer: 'blended',
        };
      }
      return { tiers: { lifetime: blended, ...ownTier }, layer: 'blended' };
    }
    return fallbackFromRecord();
  }
  if (kind === 'foldToBet') {
    // the one statistic whose current session the packet carries today; the session is taken OUT of the lifetime
    const ses = hudSessionRecord(opponentId, family, atMs);
    if (ses && ses.session.n + ses.prior.n > 0)
      return {
        tiers: {
          ...(ses.live && ses.session.n > 0
            ? { now: [ses.session.n, ses.session.f] as const }
            : {}),
          lifetime: [ses.prior.n, ses.prior.f] as const,
          ...ownTier,
        },
        layer: 'raw',
      };
  }
  const ses = hudSessionKeysRecord(opponentId, family, keys, atMs);
  const raw = keys[0].startsWith('pf.')
    ? preflopExact(opponentId, family, keys[0])
    : sumOf(o.lc, keys);
  const blended = sumOf(o.eff, keys);
  if (raw[0] > 0) {
    const hasLiveSession =
      ses !== null && ses.live && ses.session[0] > 0 && raw[0] >= ses.session[0];
    const sesN = hasLiveSession ? ses.session[0] : 0;
    const sesH = hasLiveSession ? ses.session[1] : 0;
    const priorLifeN = raw[0] - sesN;
    const priorLifeH = Math.min(priorLifeN, Math.max(0, raw[1] - sesH));
    const priorLife: [number, number] = [priorLifeN, priorLifeH];
    const priorBlendedN = Math.max(0, blended[0] - sesN);
    const priorBlendedH = Math.min(priorBlendedN, Math.max(0, blended[1] - sesH));
    // When both raw lifetime (`xc`/`lc`) and 7d-decayed `eff` (`0.25 * life + 0.75 * rec * decay`) are present,
    // recover the live recency tier `(eff - 0.25 * raw) / 0.75` ONLY when recent play has genuinely diverged
    // from lifetime (`eff` rate differs from `raw` rate), so stationary histories keep exact raw lifetime counts
    // while active live gear-shifts update smoothly through the `recent` shrinkage link.
    let recentTier: { recent?: KnowledgeCount } = {};
    if (
      priorLife[0] > 0 &&
      priorBlendedN > 0 &&
      Math.abs(priorBlendedH / priorBlendedN - priorLife[1] / priorLife[0]) > 0.005
    ) {
      const recN = (priorBlendedN - 0.25 * priorLife[0]) / 0.75;
      const recH = (priorBlendedH - 0.25 * priorLife[1]) / 0.75;
      if (recN >= 1 && Number.isFinite(recN) && Number.isFinite(recH)) {
        recentTier = { recent: [recN, Math.min(recN, Math.max(0, recH))] as const };
      }
    }
    return {
      tiers: {
        ...(hasLiveSession ? { now: ses.session } : {}),
        lifetime: priorLife,
        ...recentTier,
        ...ownTier,
      },
      layer: 'raw',
    };
  }
  if (blended[0] > 0) {
    const hasLiveSession =
      ses !== null && ses.live && ses.session[0] > 0 && blended[0] + 0.5 >= ses.session[0];
    if (hasLiveSession) {
      const priorBlendedN = Math.max(0, blended[0] - ses.session[0]);
      const priorBlendedH = Math.min(priorBlendedN, Math.max(0, blended[1] - ses.session[1]));
      return {
        tiers: {
          now: ses.session,
          lifetime: [priorBlendedN, priorBlendedH] as const,
          ...ownTier,
        },
        layer: 'blended',
      };
    }
    return { tiers: { lifetime: blended, ...ownTier }, layer: 'blended' };
  }
  return fallbackFromRecord();
}

export interface DecisionOpponentKnowledge extends OpponentKnowledgeRead {
  readonly lifetimeLayer: KnowledgeLifetimeLayer;
}

function defaultHoldemFormatPriorOf(statId: string): number | null {
  const isCash = statId.startsWith('holdem.cash.');
  const isTourney = statId.startsWith('holdem.tournament.');
  if (!isCash && !isTourney) return null;
  const kind = statId.split('.')[2];
  switch (kind) {
    case 'vpip':
      return isTourney ? 27 / 100 : 40 / 100;
    case 'preflopRaise':
      return isTourney ? 14 / 100 : 16 / 100;
    case 'threeBet':
      return isTourney ? 7 / 100 : 6 / 100;
    case 'foldToBet':
      return isTourney ? 46 / 100 : 44 / 100;
    case 'raiseVsSmallBet':
      return isTourney ? 11 / 100 : 12 / 100;
    case 'betWhenCheckedTo':
      return isTourney ? 34 / 100 : 36 / 100;
    default:
      return null;
  }
}

/**
 * THE call a consumer makes. Null when the statistic is not declared or no usable prior was given (the consumer then
 * keeps what it did before). `prior` is the population rate of the statistic for this game, format and stake.
 */
export function decisionOpponentKnowledge(
  opponentId: string,
  statId: string,
  opts: {
    readonly prior?: number;
    readonly atMs: number;
    readonly own?: KnowledgeCount | null;
    /** [chances, hits] of the platform's shared row of THIS game and format; replaces the family packet's tier */
    readonly platform?: KnowledgeCount | null;
  }
): DecisionOpponentKnowledge | null {
  try {
    const kind = opponentKnowledgeKind(statId);
    if (!kind || typeof opponentId !== 'string' || opponentId.length === 0 || !opts) return null;
    const resolvedPrior =
      opts.prior !== undefined
        ? opts.prior
        : (opponentKnowledgePeoplePrior(statId) ?? defaultHoldemFormatPriorOf(statId));
    if (resolvedPrior === null) return null;
    const requiredNlhMode: 'cash' | 'tournament' | null = statId.startsWith('holdem.cash.')
      ? 'cash'
      : statId.startsWith('holdem.tournament.')
        ? 'tournament'
        : null;
    const { tiers, layer } = decisionKnowledgeTiers(
      opponentId,
      kind,
      opts.atMs,
      opts.own,
      opts.platform,
      requiredNlhMode
    );
    const read = opponentKnowledge(statId, tiers, resolvedPrior);
    if (!read) return null;
    noteDecisionSourceOnce(
      `${opponentKnowledgeUseLabel(read)}${
        read.tier !== 'lifetime'
          ? ''
          : layer === 'blended'
            ? '.blended'
            : layer === 'row'
              ? '.row'
              : ''
      }`
    );
    return Object.freeze({ ...read, lifetimeLayer: layer });
  } catch {
    return null;
  }
}

const NLH_FAST_COUNTER_KEYS: readonly (keyof ExploitCounters)[] = [
  'fHands',
  'fPfr',
  'fRfiOpp',
  'fRfi',
  'fThreeBetOpp',
  'fThreeBet',
  'fBetCheckedToOpp',
  'fBetCheckedTo',
  'fFoldToBetOpp',
  'fFoldToBet',
  'fRiverCallOpp',
  'fRiverCall',
];

function shrinkRateWithK12(opps: number, hits: number, anchor: number): number {
  const n = Number.isFinite(opps) && opps > 0 ? opps : 0;
  const h = Number.isFinite(hits) && hits > 0 ? Math.min(n, hits) : 0;
  return (h + NLH_SHARED_SHRINK_K * anchor) / (n + NLH_SHARED_SHRINK_K);
}

function nlhFormatAnchorsOf(mode: 'cash' | 'tournament'): {
  readonly vpip: number;
  readonly pfr: number;
  readonly rfi: number;
  readonly threeBet: number;
  readonly foldTo3Bet: number;
  readonly betCheckedTo: number;
  readonly foldToBet: number;
  readonly riverCall: number;
} {
  const prefix = mode === 'tournament' ? 'holdem.tournament' : 'holdem.cash';
  const vpip =
    opponentKnowledgePeoplePrior(`${prefix}.vpip`) ?? (mode === 'tournament' ? 27 / 100 : 40 / 100);
  const pfr =
    opponentKnowledgePeoplePrior(`${prefix}.preflopRaise`) ??
    (mode === 'tournament' ? 14 / 100 : 16 / 100);
  const threeBet =
    opponentKnowledgePeoplePrior(`${prefix}.threeBet`) ??
    (mode === 'tournament' ? 7 / 100 : 6 / 100);
  const betCheckedTo =
    opponentKnowledgePeoplePrior(`${prefix}.betWhenCheckedTo`) ??
    (mode === 'tournament' ? 34 / 100 : 36 / 100);
  const foldToBet =
    opponentKnowledgePeoplePrior(`${prefix}.foldToBet`) ??
    (mode === 'tournament' ? 46 / 100 : 44 / 100);
  return {
    vpip,
    pfr,
    rfi: Math.min(60 / 100, pfr * 1.15),
    threeBet,
    foldTo3Bet: mode === 'tournament' ? 54 / 100 : 55 / 100,
    betCheckedTo,
    foldToBet,
    riverCall: Math.max(20 / 100, 1 - foldToBet),
  };
}

interface NlhFormatSharedRawCounts {
  readonly totalDeals: number;
  readonly postAlreadyShrunk?: boolean;
  readonly vpip: readonly [number, number];
  readonly pfr: readonly [number, number];
  readonly rfi: readonly [number, number];
  readonly threeBet: readonly [number, number];
  readonly foldTo3Bet: readonly [number, number];
  readonly betCheckedTo: readonly [number, number];
  readonly foldToBet: readonly [number, number];
  readonly riverCall: readonly [number, number];
}

function readNlhFormatSharedRawCounts(
  opponentId: string,
  mode: 'cash' | 'tournament'
): NlhFormatSharedRawCounts | null {
  if (typeof opponentId !== 'string' || opponentId.length === 0) return null;
  const ctx = decisionRecordContext();
  const hudFamily = decisionHudFamily();
  const hasNlhHud = hudFamily === 'nlh' && Boolean(decisionHudOpponent(opponentId, 'nlh'));

  if (ctx && ctx.family === 'nlh' && ctx.mode === mode) {
    const rec = decisionRecordOf(opponentId);
    const pf = decisionRecordPfOf(opponentId);
    const m = pf?.m ?? null;
    const formatDeals =
      pf !== undefined
        ? m
          ? m.open + m.faced
          : 0
        : Math.max(rec?.vpip?.n?.[0] ?? 0, rec?.pfr?.n?.[0] ?? 0);
    if (formatDeals >= NLH_FORMAT_RECORD_MIN_HANDS || (formatDeals > 0 && !hasNlhHud)) {
      const pairFromStat = (sr: RecordStatRead | undefined): [number, number] => {
        const opps = sr?.post?.[1] ?? 0;
        const hits = sr?.post?.[0] ?? 0;
        if (!(Number.isFinite(opps) && opps > 0 && Number.isFinite(hits))) return [0, 0];
        return [opps, Math.min(opps, Math.max(0, hits))];
      };
      const vpipPair: [number, number] =
        m && m.open + m.faced > 0
          ? [
              m.open + m.faced,
              Math.min(
                m.open + m.faced,
                Math.max(0, m.openRaises + m.limps + m.reRaises + m.coldCalls)
              ),
            ]
          : pairFromStat(rec?.vpip);
      const pfrPair: [number, number] =
        m && m.open + m.faced > 0
          ? [m.open + m.faced, Math.min(m.open + m.faced, Math.max(0, m.openRaises + m.reRaises))]
          : pairFromStat(rec?.pfr);
      const rfiPair: [number, number] =
        m && m.open > 0
          ? [m.open, Math.min(m.open, Math.max(0, m.openRaises))]
          : pairFromStat(rec?.rfi);
      const threeBetPair: [number, number] =
        m && m.faced > 0
          ? [m.faced, Math.min(m.faced, Math.max(0, m.reRaises))]
          : pairFromStat(rec?.threeBet);
      const foldToBetPair = pairFromStat(rec?.foldToBet);
      const rawRiverCallPair = pairFromStat(rec?.riverCall);
      // OpponentRecordConstants has K.riverCall = 645.32 (nearly frozen at population mean), whereas
      // rec.foldToBet (K = 37.88) carries the opponent's actual format-matched postflop fold deviation.
      const riverCallPair: [number, number] =
        foldToBetPair[0] > 0
          ? [foldToBetPair[0], Math.max(0, foldToBetPair[0] - foldToBetPair[1])]
          : rawRiverCallPair;
      const dealsCount = Math.max(vpipPair[0], pfrPair[0], formatDeals);
      if (dealsCount > 0) {
        return {
          totalDeals: dealsCount,
          postAlreadyShrunk: true,
          vpip: vpipPair[0] > 0 ? vpipPair : [dealsCount, 0],
          pfr: pfrPair[0] > 0 ? pfrPair : [dealsCount, 0],
          rfi: rfiPair,
          threeBet: threeBetPair,
          foldTo3Bet: pairFromStat(rec?.foldTo3Bet),
          betCheckedTo: pairFromStat(rec?.betCheckedTo),
          foldToBet: foldToBetPair,
          riverCall: riverCallPair,
        };
      }
    }
  }

  if (!hasNlhHud) return null;
  const eff = decisionHudCounts(opponentId, 'nlh');
  const hudOpp = decisionHudOpponent(opponentId, 'nlh');
  if (!eff && !hudOpp) return null;
  const c = (k: string): [number, number] => {
    if (k.startsWith('pf.')) {
      const ex = preflopExact(opponentId, 'nlh', k);
      if (ex[0] > 0) return ex;
    }
    const pair = eff?.[k] ?? hudOpp?.lc?.[k] ?? hudOpp?.eff?.[k];
    if (!Array.isArray(pair) || !(pair[0] > 0)) return [0, 0];
    return [pair[0], Math.min(pair[0], Math.max(0, pair[1]))];
  };
  const sumHud = (ks: readonly string[]): [number, number] => {
    let n = 0;
    let h = 0;
    for (const k of ks) {
      const p = c(k);
      n += p[0];
      h += p[1];
    }
    return [n, h];
  };
  const vpip = c('pf.vpip');
  const pfr = c('pf.pfr');
  const open = c('pf.open');
  const dealsCount = Math.max(vpip[0], pfr[0], open[0]);
  if (!(dealsCount > 0)) return null;
  const rFold = sumHud(['r.fb.sm.hu', 'r.fb.sm.mw', 'r.fb.bg.hu', 'r.fb.bg.mw']);
  const rCallDirect = c('r.cBet');
  const riverCall: [number, number] =
    rCallDirect[0] > 0
      ? rCallDirect
      : rFold[0] > 0
        ? [rFold[0], Math.max(0, rFold[0] - rFold[1])]
        : [0, 0];
  return {
    totalDeals: dealsCount,
    vpip: vpip[0] > 0 ? vpip : [dealsCount, 0],
    pfr: pfr[0] > 0 ? pfr : [dealsCount, 0],
    rfi: c('pf.open'),
    threeBet: c('pf.3bet'),
    foldTo3Bet: c('pf.f3bet'),
    betCheckedTo: sumHud([
      'f.betCk',
      't.betCk',
      'r.betCk',
      ...OPPONENT_KNOWLEDGE_PROFILE_KEYS.betWhenCheckedTo,
    ]),
    foldToBet:
      sumHud(['f.fBet', 't.fBet', 'r.fBet'])[0] > 0
        ? sumHud(['f.fBet', 't.fBet', 'r.fBet'])
        : sumHud(OPPONENT_KNOWLEDGE_PROFILE_KEYS.foldToBet),
    riverCall,
  };
}

/**
 * Hydrates NLH `ExploitCountersWithLong` from the opponent's format-matched shared record (`nlh_cash` vs
 * `nlh_tournament`, falling back to `opponentHud` only when format-matched `opponentRecord` has thin volume)
 * on Hand #1..14 using conservative Empirical-Bayes shrinkage (`K = 12`).
 */
export function nlhFormatSharedExploitCountersOf(
  opponentId: string,
  mode: 'cash' | 'tournament' | null | undefined,
  inSession?: Partial<ExploitCounters>
): ExploitCountersWithLong | undefined {
  if (mode !== 'cash' && mode !== 'tournament') return undefined;
  const localDeals =
    inSession && Number.isFinite(inSession.hands) ? Math.max(0, inSession.hands as number) : 0;
  if (localDeals >= NLH_LOCAL_EXPLOIT_GATE_HANDS) return undefined;
  const shared = readNlhFormatSharedRawCounts(opponentId, mode);
  if (!shared || !(shared.totalDeals > localDeals)) return undefined;

  const anchors = nlhFormatAnchorsOf(mode);
  const scale = Math.min(1, NLH_SHARED_HANDS_CAP / shared.totalDeals);
  const scaledDeals = shared.totalDeals * scale;

  const shrunkPair = (pair: readonly [number, number], anchor: number): [number, number] => {
    if (!(pair[0] > 0)) return [0, 0];
    const pHat = shrinkRateWithK12(pair[0], pair[1], anchor);
    const effOpps = pair[0] * scale;
    return [effOpps, effOpps * pHat];
  };

  const vpipRate = shrinkRateWithK12(shared.vpip[0], shared.vpip[1], anchors.vpip);
  const pfrRate = shrinkRateWithK12(shared.pfr[0], shared.pfr[1], anchors.pfr);
  const rfi =
    shared.rfi[0] > 0
      ? shrunkPair(shared.rfi, anchors.rfi)
      : [scaledDeals, scaledDeals * Math.min(1, pfrRate * 1.1)];
  const three = shrunkPair(shared.threeBet, anchors.threeBet);
  const f3 = shrunkPair(shared.foldTo3Bet, anchors.foldTo3Bet);
  const betCk = shrunkPair(shared.betCheckedTo, anchors.betCheckedTo);
  const fBet = shrunkPair(shared.foldToBet, anchors.foldToBet);
  const rCall = shrunkPair(shared.riverCall, anchors.riverCall);

  const out: ExploitCountersWithLong = {
    hands: scaledDeals,
    vpip: scaledDeals * vpipRate,
    pfr: scaledDeals * pfrRate,
    rfiOpp: rfi[0],
    rfi: rfi[1],
    threeBetOpp: three[0],
    threeBet: three[1],
    foldTo3BetOpp: f3[0],
    foldTo3Bet: f3[1],
    betCheckedToOpp: betCk[0],
    betCheckedTo: betCk[1],
    foldToBetOpp: fBet[0],
    foldToBet: fBet[1],
    riverCallOpp: rCall[0],
    riverCall: rCall[1],
    fHands: 0,
    fPfr: 0,
    fRfiOpp: 0,
    fRfi: 0,
    fThreeBetOpp: 0,
    fThreeBet: 0,
    fBetCheckedToOpp: 0,
    fBetCheckedTo: 0,
    fFoldToBetOpp: 0,
    fFoldToBet: 0,
    fRiverCallOpp: 0,
    fRiverCall: 0,
    lHands: scaledDeals,
    lVpip: scaledDeals * vpipRate,
    lPfr: scaledDeals * pfrRate,
  };
  if (inSession) {
    for (const k of NLH_FAST_COUNTER_KEYS) {
      out[k] = Number.isFinite(inSession[k]) ? (inSession[k] as number) : 0;
    }
  }
  return out;
}

/**
 * Returns the Hold'em `bandFor` lower-bound shift (`deltaLo`) on Hand #1..7
 * from the opponent's format-matched shared record shrunk with `K = 12`.
 */
export function nlhFormatSharedBandDeltaOf(
  opponentId: string,
  mode: 'cash' | 'tournament' | null | undefined,
  line: string
): number {
  if (mode !== 'cash' && mode !== 'tournament') return 0;
  const shared = readNlhFormatSharedRawCounts(opponentId, mode);
  if (!shared || !(shared.totalDeals > 0)) return 0;
  const anchors = nlhFormatAnchorsOf(mode);
  const vpipRate = shrinkRateWithK12(shared.vpip[0], shared.vpip[1], anchors.vpip);
  const pfrRate = shrinkRateWithK12(shared.pfr[0], shared.pfr[1], anchors.pfr);
  const conf = Math.min(1, shared.totalDeals / 25);
  let delta = 0;
  if (line === 'open' || line === 'threebet' || line === 'fourbet') {
    if (pfrRate <= 11.5 / 100) delta += (12 / 100) * conf;
    else if (pfrRate > 30 / 100) delta -= (10 / 100) * conf;
  }
  if (line === 'limp' || line === 'call') {
    if (vpipRate > 50 / 100) delta -= (8 / 100) * conf;
    else if (vpipRate <= 19 / 100) delta += (8 / 100) * conf;
  }
  return delta;
}

/**
 * Format-matched shared `foldTo3Bet` posterior (`K = 12`) when local per-Horse `f3bOpps < 8`.
 */
export function nlhFormatSharedFoldTo3BetOf(
  opponentId: string,
  mode: 'cash' | 'tournament' | null | undefined,
  ownCounts?: readonly [number, number] | null
): number | null {
  if (mode !== 'cash' && mode !== 'tournament') return null;
  const shared = readNlhFormatSharedRawCounts(opponentId, mode);
  if (!shared) return null;
  const shOpps = shared.foldTo3Bet[0];
  const shFolds = shared.foldTo3Bet[1];
  const ownOpps = ownCounts && Number.isFinite(ownCounts[0]) && ownCounts[0] > 0 ? ownCounts[0] : 0;
  const ownFolds =
    ownOpps > 0 && ownCounts && Number.isFinite(ownCounts[1])
      ? Math.min(ownOpps, Math.max(0, ownCounts[1]))
      : 0;
  const opps = shOpps >= ownOpps ? shOpps : ownOpps;
  const folds = shOpps >= ownOpps ? shFolds : ownFolds;
  if (!(opps > 0)) return null;
  const anchors = nlhFormatAnchorsOf(mode);
  return shrinkRateWithK12(opps, folds, anchors.foldTo3Bet);
}

/**
 * Format-matched shared `riverFoldRate` posterior (`K = 12`) when local per-Horse `riverBetOpps < 8`.
 */
export function nlhFormatSharedRiverFoldOf(
  opponentId: string,
  mode: 'cash' | 'tournament' | null | undefined,
  ownCounts?: readonly [number, number] | null
): number | null {
  if (mode !== 'cash' && mode !== 'tournament') return null;
  const shared = readNlhFormatSharedRawCounts(opponentId, mode);
  if (!shared) return null;
  const shOpps = shared.riverCall[0];
  const shFolds = Math.max(0, shOpps - shared.riverCall[1]);
  const ownOpps = ownCounts && Number.isFinite(ownCounts[0]) && ownCounts[0] > 0 ? ownCounts[0] : 0;
  const ownFolds =
    ownOpps > 0 && ownCounts && Number.isFinite(ownCounts[1])
      ? Math.min(ownOpps, Math.max(0, ownCounts[1]))
      : 0;
  const useShared = shOpps >= ownOpps;
  const opps = useShared ? shOpps : ownOpps;
  const folds = useShared ? shFolds : ownFolds;
  if (!(opps > 0)) return null;
  const anchors = nlhFormatAnchorsOf(mode);
  const priorFold = Math.max(10 / 100, 1 - anchors.riverCall);
  if (useShared && shared.postAlreadyShrunk === true) {
    // OpponentRecordRead.post is already shrunk by OPPONENT_RECORD_CONSTANTS.K.riverCall (>= 12); avoid double K=12 dilution.
    return (folds + 2 * priorFold) / (opps + 2);
  }
  return shrinkRateWithK12(opps, folds, priorFold);
}

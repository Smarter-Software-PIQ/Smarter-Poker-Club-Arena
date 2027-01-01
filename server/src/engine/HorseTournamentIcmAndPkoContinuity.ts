/**
 * Tournament ICM Stage Continuity, Multi-Place Bubble Risk-Premium Floor,
 * Unfunded Zero-Pool Bounty Guard, and PKO Near-Bubble Bust-Cost Deduction.
 *
 * Pure, deterministic, bounded source module:
 *  - Zero Math.random(), zero fastRandom(), zero Date.now()
 *  - Zero direct HorseMind reads, zero identity branching
 *  - Never mutates caller GameState or gs.tournament in place
 */
import { premiumFromBubbleFactor } from './IcmModel.js';
import { tournamentContextRefusesItself } from './HorseTournamentPreflop.js';
import { isTournamentStackPreservationFrameActive } from './HorseTournamentStackPreservation.js';
import { payoutWeightOfPools } from './HorseTournamentUtility.js';
import { onlyFirstPlaceIsPaid } from './TournamentBubbleFromPayout.js';
import type { HorseDecideOpts, HorseGameStateV2 } from './HorseLogic.js';

export function isTournamentContinuityActive(opts: HorseDecideOpts): boolean {
  return opts.omahaOpponentLifetimeHud === true || opts.tournamentUtilityStackScaledMargin === true;
}

export const BUBBLE_SURVIVAL_Z = 1.96;
export const MAX_CACHED_TOURNAMENT_STAGES = 256;
export const TOURNAMENT_STAGE_CACHE_TTL_MS = 20 * 60 * 1000;
export const MULTI_PLACE_BUBBLE_MAX_RATIO = 1.25;
export const PKO_HIGH_RISK_STACK_SHARE = 0.75;
export const PKO_CRIPPLED_REMAINING_BB = 3;
export const STAGE_CACHE_MAX_TABLE_OVERFLOW_RATIO = 1.15;

type TournamentSnapshot = NonNullable<HorseGameStateV2['tournament']>;

interface CachedTournamentStageEntry {
  readonly tournamentId: string;
  readonly stage: TournamentSnapshot;
  readonly capturedAtMs: number;
  readonly totalFieldChips: number;
}

const TERMINAL_TOURNAMENT_STATUSES: ReadonlySet<string> = new Set([
  'completed',
  'cancelled',
  'canceled',
  'settled',
  'closed',
  'finished',
]);

const TRANSIENT_STAGE_CONTINUITY_ISSUES: ReadonlySet<string> = new Set([
  'TOURNAMENT_CONTEXT_INCOMPLETE',
  'level_timing_paused',
  'blind_level_cache_lag',
  'context_warming',
  'tournament_context_warming',
  'context_stale',
  'tournament_context_stale',
  'table_move',
  'table_balancing',
  'context_missing',
  'on_break',
]);

const tournamentStageCache = new Map<string, CachedTournamentStageEntry>();

const fin = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

export function clearTournamentStageContinuityCache(): void {
  tournamentStageCache.clear();
}

const HORSE_MIND_RESET_HOOKS_KEY = Symbol.for('ca.horseMind.resetHooks');
const resetHookRegistry = globalThis as unknown as Record<symbol, Array<() => void> | undefined>;
const existingResetHooks = resetHookRegistry[HORSE_MIND_RESET_HOOKS_KEY] ?? [];
if (!existingResetHooks.includes(clearTournamentStageContinuityCache)) {
  existingResetHooks.push(clearTournamentStageContinuityCache);
}
resetHookRegistry[HORSE_MIND_RESET_HOOKS_KEY] = existingResetHooks;

export function getTournamentStageContinuityCacheSize(): number {
  return tournamentStageCache.size;
}

/**
 * Deterministic decision timestamp extracted from explicit decisionTimeMs,
 * actionHistory timestamps, or tournament contextProvenance.readAtMs (never Date.now()).
 */
export function tournamentDecisionNowMs(input: {
  readonly gs: HorseGameStateV2;
  readonly decisionTimeMs?: number;
}): number {
  if (fin(input.decisionTimeMs) && input.decisionTimeMs > 0) {
    return input.decisionTimeMs;
  }
  let latest = 0;
  const hist = input.gs.actionHistory;
  if (Array.isArray(hist)) {
    for (let i = hist.length - 1; i >= 0; i--) {
      const ts = hist[i]?.timestamp;
      if (fin(ts) && ts > latest) latest = ts;
    }
  }
  if (latest > 0) return latest;
  const provMs = input.gs.tournament?.contextProvenance?.readAtMs;
  if (fin(provMs) && provMs > 0) return provMs;
  return 0;
}

/**
 * True when a tournament awards strictly 1st place (winner-take-all, paidPlaces === 1)
 * and is not a multi-seat satellite. Such events have zero pay-jump bubble.
 */
export function isSinglePaidWinnerTakeAllStage(
  t:
    | {
        readonly satellite?: boolean;
        readonly spotsPaid?: number;
        readonly payoutPct?: readonly number[];
      }
    | null
    | undefined
): boolean {
  if (!t || t.satellite === true) return false;
  const paid = fin(t.spotsPaid) ? t.spotsPaid : 0;
  if (paid !== 1) return false;
  if (Array.isArray(t.payoutPct) && t.payoutPct.length > 0) {
    return onlyFirstPlaceIsPaid(t.payoutPct);
  }
  return true;
}

function extractTournamentId(gs: HorseGameStateV2): string | null {
  const rawFromTournament = gs.tournament?.tournamentId;
  if (typeof rawFromTournament === 'string' && rawFromTournament.trim().length > 0) {
    return rawFromTournament.trim();
  }
  const rawFromProv = (
    gs.tournament?.contextProvenance as { source?: { tournamentId?: unknown } } | undefined
  )?.source?.tournamentId;
  if (typeof rawFromProv === 'string' && rawFromProv.trim().length > 0) {
    return rawFromProv.trim();
  }
  const rawTop = (gs as { tournamentId?: unknown }).tournamentId;
  if (typeof rawTop === 'string' && rawTop.trim().length > 0) {
    return rawTop.trim();
  }
  const rawStage = (gs as { tournamentStage?: { tournamentId?: unknown } | null }).tournamentStage
    ?.tournamentId;
  if (typeof rawStage === 'string' && rawStage.trim().length > 0) {
    return rawStage.trim();
  }
  return null;
}

function sanitizeHeadsUpWtaBubbleFlag(
  t: TournamentSnapshot,
  format: string | undefined,
  fromCache: boolean
): TournamentSnapshot {
  let out = t;
  const isHuSngOrCachedWta =
    isSinglePaidWinnerTakeAllStage(out) &&
    (fromCache ||
      format === 'hu_sng' ||
      (out as { format?: unknown }).format === 'hu_sng' ||
      ((out.playersLeft ?? 0) <= 2 && (out.entrants ?? 0) === 2 && format !== 'spin'));
  if (isHuSngOrCachedWta && out.nearBubble === true) {
    out = { ...out, nearBubble: false };
  }
  // Sanitize unfunded free-buy / $0-bounty-pool snapshots so downstream V24 bountyFactor
  // readers never synthesize phantom bounty pull when zero funded bounties exist in play.
  if (
    fin(out.bountyFactor) &&
    out.bountyFactor > 0 &&
    ((fin(out.bountyPoolCents) && out.bountyPoolCents <= 0) ||
      (fin(out.buyInCents) && out.buyInCents <= 0 && out.bountyPoolCents === undefined))
  ) {
    const mysteryFunded =
      out.isMysteryBounty === true &&
      out.mysteryBountyStage === 'active' &&
      fin(out.mysteryMeanCents) &&
      out.mysteryMeanCents > 0;
    const meanFunded = fin(out.meanBountyCents) && out.meanBountyCents > 0;
    const anyUserHeadFunded =
      out.bountyByUser != null && Object.values(out.bountyByUser).some((v) => fin(v) && v > 0);
    if (!mysteryFunded && !meanFunded && !anyUserHeadFunded) {
      out = { ...out, bountyFactor: 0 };
    }
  }
  return out;
}

/**
 * Self-contained exact Malmuth-Harville equity & bubble factor for compact fields (<= 10 stacks)
 * so multi-place bubble floor & PKO bust-cost checks remain pure and never invoke IcmModel spies.
 */
function compactMalmuthHarvilleEquity(
  stacks: readonly number[],
  payouts: readonly number[],
  heroIndex: number
): number {
  const n = stacks.length;
  if (heroIndex < 0 || heroIndex >= n || !(stacks[heroIndex]! > 0)) return 0;
  const kMax = Math.min(n, payouts.length);
  if (kMax <= 0) return 0;
  const prizeTotal = payouts.slice(0, kMax).reduce((s, p) => s + Math.max(0, p), 0);
  if (!(prizeTotal > 0)) return 0;
  const normPayouts = payouts.slice(0, kMax).map((p) => (Math.max(0, p) / prizeTotal) * 100);

  let totalChips = 0;
  for (let i = 0; i < n; i++) totalChips += Math.max(0, stacks[i]!);
  if (!(totalChips > 0)) return 0;

  const memo = new Float64Array(1 << n);
  memo.fill(-1);

  const solve = (mask: number, place: number, remTotal: number): number => {
    if (place >= kMax || !(remTotal > 0)) return 0;
    const cached = memo[mask]!;
    if (cached >= 0) return cached;
    let eq = 0;
    for (let i = 0; i < n; i++) {
      if ((mask & (1 << i)) !== 0) continue;
      const si = stacks[i]!;
      if (!(si > 0)) continue;
      const pFirstHere = si / remTotal;
      if (i === heroIndex) {
        eq += pFirstHere * normPayouts[place]!;
      } else if (place + 1 < kMax) {
        eq += pFirstHere * solve(mask | (1 << i), place + 1, remTotal - si);
      }
    }
    memo[mask] = eq;
    return eq;
  };

  return solve(0, 0, totalChips);
}

function compactMalmuthHarvilleBubbleFactor(
  stacks: readonly number[],
  payouts: readonly number[],
  heroIdx: number,
  riskChips: number
): number {
  if (
    heroIdx < 0 ||
    heroIdx >= stacks.length ||
    !(stacks[heroIdx]! > 0) ||
    !(riskChips > 0) ||
    payouts.length < 2
  ) {
    return 1;
  }
  const heroStack = stacks[heroIdx]!;
  const risk = Math.min(heroStack, riskChips);
  if (!(risk > 0)) return 1;

  // Pick closest covering/opposing stack to exchange `risk` with:
  let oppIdx = -1;
  let bestScore = Infinity;
  for (let i = 0; i < stacks.length; i++) {
    if (i === heroIdx || !(stacks[i]! > 0)) continue;
    const covers = stacks[i]! >= risk;
    const score = (covers ? 0 : 1e12) + Math.abs(stacks[i]! - heroStack);
    if (score < bestScore) {
      bestScore = score;
      oppIdx = i;
    }
  }
  if (oppIdx < 0) return 1;
  const effRisk = Math.min(risk, stacks[oppIdx]!);
  if (!(effRisk > 0)) return 1;

  const eqNow = compactMalmuthHarvilleEquity(stacks, payouts, heroIdx);
  const upStacks = stacks.slice();
  upStacks[heroIdx] = heroStack + effRisk;
  upStacks[oppIdx] = Math.max(0, stacks[oppIdx]! - effRisk);
  const eqUp = compactMalmuthHarvilleEquity(upStacks, payouts, heroIdx);

  const downStacks = stacks.slice();
  downStacks[heroIdx] = Math.max(0, heroStack - effRisk);
  downStacks[oppIdx] = stacks[oppIdx]! + effRisk;
  const eqDown =
    downStacks[heroIdx]! > 0 ? compactMalmuthHarvilleEquity(downStacks, payouts, heroIdx) : 0;

  const gain = Math.max(0, eqUp - eqNow);
  const loss = Math.max(0, eqNow - eqDown);
  if (!(gain > 1e-6) || !(loss > gain)) return 1;
  return clamp(loss / gain, 1, 4);
}
function sumFieldChips(t: TournamentSnapshot): number {
  if (Array.isArray(t.stacks) && t.stacks.length > 0) {
    let total = 0;
    for (const s of t.stacks) {
      if (fin(s) && s > 0) total += s;
    }
    return total;
  }
  if (fin(t.avgStackChips) && t.avgStackChips > 0 && fin(t.playersLeft) && t.playersLeft > 0) {
    return t.avgStackChips * t.playersLeft;
  }
  return 0;
}

function canRecoverFromStageCache(gs: HorseGameStateV2): boolean {
  const t = gs.tournament;
  if (t == null) {
    return true;
  }
  if (t.onBreak === true) {
    return true;
  }
  const issues = Array.isArray(t.contextIssues) ? t.contextIssues : [];
  if (issues.length === 0) {
    return false;
  }
  // Only recover an explicitly provided incomplete gs.tournament when it explicitly
  // carries a transient break / table-move pause marker and zero structural corruptions.
  let hasExplicitBreakOrMoveIssue = false;
  for (const issue of issues) {
    if (typeof issue !== 'string' || !TRANSIENT_STAGE_CONTINUITY_ISSUES.has(issue)) {
      return false;
    }
    if (
      issue === 'level_timing_paused' ||
      issue === 'table_move' ||
      issue === 'table_balancing' ||
      issue === 'context_missing' ||
      issue === 'on_break'
    ) {
      hasExplicitBreakOrMoveIssue = true;
    }
  }
  return hasExplicitBreakOrMoveIssue;
}

function reconcileRestoredStageWithTable(
  cached: CachedTournamentStageEntry,
  gs: HorseGameStateV2
): TournamentSnapshot | undefined {
  const players = Array.isArray(gs.players) ? gs.players : [];
  const localWithChips: Array<{ userId: string; total: number }> = [];
  let localTotalChips = 0;
  for (const p of players) {
    if (!p || typeof p.user_id !== 'string' || p.user_id.length === 0) continue;
    const stack = fin(p.stack) ? Math.max(0, p.stack) : 0;
    const bet = fin(p.bet) ? Math.max(0, p.bet) : 0;
    const inv = fin(p.totalInvested) ? Math.max(bet, p.totalInvested) : bet;
    const total = Math.round(stack + inv);
    if (total > 0) {
      localWithChips.push({ userId: p.user_id, total });
      localTotalChips += total;
    }
  }
  if (localWithChips.length < 2 || localTotalChips <= 0) return undefined;

  const cachedLeft = fin(cached.stage.playersLeft) ? cached.stage.playersLeft : 0;
  if (cachedLeft > 0 && cachedLeft < localWithChips.length) {
    return undefined;
  }
  if (
    cached.totalFieldChips > 0 &&
    localTotalChips > cached.totalFieldChips * STAGE_CACHE_MAX_TABLE_OVERFLOW_RATIO
  ) {
    return undefined;
  }

  let nextStacks = Array.isArray(cached.stage.stacks) ? cached.stage.stacks.slice() : undefined;
  let nextStackByUser =
    cached.stage.stackByUser && typeof cached.stage.stackByUser === 'object'
      ? { ...cached.stage.stackByUser }
      : undefined;

  if (nextStacks && nextStacks.length >= localWithChips.length) {
    const remaining = nextStacks.filter((s) => fin(s) && s > 0);
    for (const loc of localWithChips) {
      if (remaining.length === 0) break;
      const observed = nextStackByUser?.[loc.userId];
      let idx =
        fin(observed) && observed > 0
          ? remaining.findIndex((s) => Math.abs(s - observed) <= 0.5)
          : -1;
      if (idx < 0) {
        idx = 0;
        for (let i = 1; i < remaining.length; i++) {
          if (Math.abs(remaining[i]! - loc.total) < Math.abs(remaining[idx]! - loc.total)) {
            idx = i;
          }
        }
      }
      remaining.splice(idx, 1);
    }
    const rebuilt = [...remaining, ...localWithChips.map((l) => l.total)];
    if (cachedLeft <= 0 || rebuilt.length === cachedLeft) {
      nextStacks = rebuilt;
      const mapObj: Record<string, number> = {};
      for (const loc of localWithChips) {
        mapObj[loc.userId] = loc.total;
      }
      nextStackByUser = mapObj;
    }
  }

  const incoming = gs.tournament;
  const restored: TournamentSnapshot = {
    ...cached.stage,
    ...(incoming?.m ? { m: incoming.m } : {}),
    ...(fin(gs.smallBlind) && gs.smallBlind > 0 ? { currentSmallBlind: gs.smallBlind } : {}),
    ...(fin(gs.bigBlind) && gs.bigBlind > 0 ? { currentBigBlind: gs.bigBlind } : {}),
    ...(fin(gs.ante) && gs.ante >= 0 ? { currentAnte: gs.ante } : {}),
    playersAtTable: Math.max(2, players.length),
    ...(nextStacks ? { stacks: nextStacks } : {}),
    ...(nextStackByUser ? { stackByUser: nextStackByUser } : {}),
    onBreak: false,
    ...(cached.stage.schemaVersion === 1
      ? {
          schemaVersion: 1,
          contextStatus: 'complete' as const,
          contextIssues: [],
        }
      : {}),
  };
  return sanitizeHeadsUpWtaBubbleFlag(restored, gs.format, true);
}

/**
 * Resolves a trusted tournament context with bounded per-tournamentId continuity across
 * synchronized breaks (`onBreak` / `level_timing_paused`) and table-balance moves (`tournament`
 * temporarily missing or warming). Never mutates `gs` or `gs.tournament`.
 */
export function resolveTournamentStageContinuity(input: {
  readonly gs: HorseGameStateV2;
  readonly isTournament: boolean;
  readonly nowMs: number;
}): TournamentSnapshot | undefined {
  const { gs, isTournament, nowMs } = input;
  const t = gs.tournament;
  const tid = extractTournamentId(gs);

  if (t) {
    const statusLower =
      typeof t.tournamentStatus === 'string' ? t.tournamentStatus.trim().toLowerCase() : '';
    if (
      (statusLower.length > 0 && TERMINAL_TOURNAMENT_STATUSES.has(statusLower)) ||
      (fin(t.playersLeft) && t.playersLeft === 1)
    ) {
      if (tid) tournamentStageCache.delete(tid);
      if (tournamentContextRefusesItself(t)) return undefined;
      return sanitizeHeadsUpWtaBubbleFlag(t, gs.format, false);
    }
  }

  if (t && !tournamentContextRefusesItself(t)) {
    const sanitized = sanitizeHeadsUpWtaBubbleFlag(t, gs.format, false);
    if (isTournament && tid && (sanitized.playersLeft ?? 2) >= 2 && sanitized.onBreak !== true) {
      const cachedCopy = sanitizeHeadsUpWtaBubbleFlag(
        {
          ...sanitized,
          ...(Array.isArray(sanitized.stacks) ? { stacks: sanitized.stacks.slice() } : {}),
          ...(sanitized.stackByUser ? { stackByUser: { ...sanitized.stackByUser } } : {}),
          ...(Array.isArray(sanitized.payoutPct) ? { payoutPct: sanitized.payoutPct.slice() } : {}),
        },
        gs.format,
        true
      );
      tournamentStageCache.delete(tid);
      tournamentStageCache.set(tid, {
        tournamentId: tid,
        stage: cachedCopy,
        capturedAtMs: nowMs,
        totalFieldChips: sumFieldChips(cachedCopy),
      });
      while (tournamentStageCache.size > MAX_CACHED_TOURNAMENT_STAGES) {
        const oldestKey = tournamentStageCache.keys().next().value;
        if (oldestKey === undefined) break;
        tournamentStageCache.delete(oldestKey);
      }
    }
    return sanitized;
  }

  if (!isTournament || !tid || !canRecoverFromStageCache(gs)) {
    return undefined;
  }

  const cached = tournamentStageCache.get(tid);
  if (!cached) return undefined;

  if (
    nowMs > 0 &&
    cached.capturedAtMs > 0 &&
    nowMs - cached.capturedAtMs > TOURNAMENT_STAGE_CACHE_TTL_MS
  ) {
    tournamentStageCache.delete(tid);
    return undefined;
  }

  // Refresh LRU recency on valid hit
  tournamentStageCache.delete(tid);
  tournamentStageCache.set(tid, cached);
  return reconcileRestoredStageWithTable(cached, gs);
}

/**
 * Deterministic Malmuth-Harville bubble risk-premium floor for genuine multi-place bubble spots:
 * `playersRemaining > paidPlaces && playersRemaining <= Math.ceil(paidPlaces * 1.25)` with
 * `paidPlaces >= 2`, non-satellite, non-heads-up-WTA.
 */
export function computeMultiPlaceBubbleRiskFloor(input: {
  readonly tournament: TournamentSnapshot | null | undefined;
  readonly heroChips: number;
  readonly maxTableOpponentChips: number;
  readonly bigBlind: number;
}): number {
  const t = input.tournament;
  if (!t || t.satellite === true || isSinglePaidWinnerTakeAllStage(t)) return 0;
  const paidPlaces = fin(t.spotsPaid) ? Math.floor(t.spotsPaid) : 0;
  const playersRemaining = fin(t.playersLeft) ? Math.floor(t.playersLeft) : 0;
  const maxBubbleRatio = isTournamentStackPreservationFrameActive()
    ? 1.35
    : MULTI_PLACE_BUBBLE_MAX_RATIO;
  if (
    paidPlaces < 2 ||
    playersRemaining <= paidPlaces ||
    playersRemaining > Math.ceil(paidPlaces * maxBubbleRatio)
  ) {
    return 0;
  }
  const heroChips = fin(input.heroChips) ? Math.max(0, input.heroChips) : 0;
  if (!(heroChips > 0)) return 0;

  const payoutWeight = clamp(payoutWeightOfPools(t), 0, 1);
  if (!(payoutWeight > 0)) return 0;

  // Build canonical representative stack model when full field stacks are absent or partial,
  // or compute Malmuth-Harville directly on up to 9 representative stacks around the bubble cut.
  const avgChips =
    fin(t.avgStackChips) && t.avgStackChips > 0
      ? t.avgStackChips
      : Array.isArray(t.stacks) && t.stacks.length > 0
        ? t.stacks.reduce((a, b) => a + Math.max(0, b), 0) / t.stacks.length
        : heroChips;
  const coverOppChips =
    fin(input.maxTableOpponentChips) && input.maxTableOpponentChips > 0
      ? input.maxTableOpponentChips
      : avgChips;

  // Runaway table & field chip leader covering everyone by >= 1.8x applies pressure rather than absorbing a floor.
  if (heroChips >= Math.max(avgChips, coverOppChips) * 1.8) {
    return 0;
  }

  const riskChips = Math.min(heroChips, coverOppChips);
  if (!(riskChips > 0)) return 0;

  // Construct a deterministic compact Malmuth-Harville field (<= 9 seats, exact DP)
  // preserving the exact paid/remaining ratio and Hero's relative stack vs covering opponent.
  const modelN = Math.min(9, Math.max(3, playersRemaining));
  const modelPaid = Math.min(
    modelN - 1,
    Math.max(2, Math.round((paidPlaces / playersRemaining) * modelN))
  );
  const modelStacks: number[] = [heroChips, coverOppChips];
  for (let i = 2; i < modelN; i++) {
    // Spread remaining field stacks deterministically around avgChips (0.65x .. 1.35x)
    const frac = modelN > 3 ? (i - 2) / (modelN - 3) : 0.5;
    modelStacks.push(Math.max(1, Math.round(avgChips * (0.65 + 0.7 * frac))));
  }
  const rawPayouts =
    Array.isArray(t.payoutPct) && t.payoutPct.length >= modelPaid
      ? t.payoutPct.slice(0, modelPaid)
      : Array.from({ length: modelPaid }, (_, idx) => Math.pow(0.68, idx) * 100);

  const mhBf = compactMalmuthHarvilleBubbleFactor(modelStacks, rawPayouts, 0, riskChips);
  const weightedBf = mhBf > 1 ? 1 + (mhBf - 1) * payoutWeight : 1;
  if (!(weightedBf > 1)) return 0;
  return clamp(premiumFromBubbleFactor(weightedBf), 0, 0.12);
}

/**
 * Guard 2a: `$0`-Bounty / Unfunded Free-Buy Guard.
 * Returns false whenever target opponent's actual funded head bounty is <= 0
 * or the total funded bounty pool is 0 in free-buy / non-funded levels.
 */
export function hasFundedTournamentBounty(input: {
  readonly tournament:
    | {
        readonly satellite?: boolean;
        readonly isPko?: boolean;
        readonly isBounty?: boolean;
        readonly isMysteryBounty?: boolean;
        readonly mysteryBountyStage?: 'none' | 'pending' | 'active' | 'complete';
        readonly bountyFactor?: number;
        readonly bountyByUser?: Record<string, number>;
        readonly meanBountyCents?: number;
        readonly mysteryMeanCents?: number;
        readonly buyInCents?: number | null;
        readonly bountyPoolCents?: number;
      }
    | null
    | undefined;
  readonly targetUserId?: string;
}): boolean {
  const t = input.tournament;
  if (!t || t.satellite === true) return false;
  const isPko = t.isPko === true;
  const isMystery = t.isMysteryBounty === true;
  const isBounty = isPko || isMystery || t.isBounty === true || (t.bountyFactor ?? 0) > 0;
  if (!isBounty) return false;

  if (isMystery) {
    if (t.mysteryBountyStage !== 'active') return false;
    if (fin(t.bountyPoolCents) && t.bountyPoolCents <= 0) return false;
    if (fin(t.mysteryMeanCents) && t.mysteryMeanCents <= 0) return false;
    return (t.mysteryMeanCents ?? 0) > 0 || (t.bountyPoolCents ?? 0) > 0;
  }

  const hasExplicitTargetHead =
    typeof input.targetUserId === 'string' &&
    input.targetUserId.length > 0 &&
    t.bountyByUser != null &&
    Object.prototype.hasOwnProperty.call(t.bountyByUser, input.targetUserId) &&
    fin(t.bountyByUser[input.targetUserId]);

  const explicitTargetHead = hasExplicitTargetHead ? t.bountyByUser![input.targetUserId!]! : null;
  if (explicitTargetHead !== null && explicitTargetHead <= 0) {
    return false;
  }

  // If bountyPoolCents is explicitly reported as <= 0 (free-buy / unfunded pool),
  // never synthesize a default buy-in fraction bounty unless an explicit positive funded head exists.
  if (fin(t.bountyPoolCents) && t.bountyPoolCents <= 0) {
    return explicitTargetHead !== null && explicitTargetHead > 0;
  }

  if (explicitTargetHead !== null && explicitTargetHead > 0) {
    return true;
  }

  if (fin(t.meanBountyCents)) {
    if (t.meanBountyCents <= 0) return false;
    return true;
  }

  // Neither explicit head nor meanBountyCents is populated: refuse when buyInCents === 0 (free-buy).
  if (fin(t.buyInCents) && t.buyInCents <= 0) {
    return false;
  }
  return (t.bountyFactor ?? 0) > 0;
}

/**
 * Guard 2b: PKO Covered / High-Stack-Risk Near-Bubble & ITM Bust-Cost Deduction.
 * When Hero is covered by a live opponent or calling risks >= 75% of Hero's stack
 * (or leaves Hero crippled < 3 bb) near the money or in pay-jump stages (paidPlaces >= 2),
 * deducts Hero's ICM elimination survival cost `(bfEff - 1) * contestedRiskChips` from rawOverlayChips.
 */
export function deductPkoBustCostFromBountyOverlay(input: {
  readonly rawOverlayChips: number;
  readonly tournament:
    | {
        readonly satellite?: boolean;
        readonly isPko?: boolean;
        readonly isBounty?: boolean;
        readonly isMysteryBounty?: boolean;
        readonly mysteryBountyStage?: 'none' | 'pending' | 'active' | 'complete';
        readonly bountyFactor?: number;
        readonly bountyByUser?: Record<string, number>;
        readonly meanBountyCents?: number;
        readonly mysteryMeanCents?: number;
        readonly buyInCents?: number | null;
        readonly prizePoolCents?: number;
        readonly bountyPoolCents?: number;
        readonly playersLeft?: number;
        readonly spotsPaid?: number;
        readonly nearBubble?: boolean;
        readonly handForHand?: boolean;
        readonly handForHandExpected?: boolean;
        readonly inMoney?: boolean;
        readonly payoutPct?: readonly number[];
        readonly stacks?: readonly number[];
        readonly avgStackChips?: number | null;
      }
    | null
    | undefined;
  readonly targetUserId?: string;
  readonly heroTotalChips: number;
  readonly targetTotalChips: number;
  readonly bigBlind: number;
  readonly maxLiveOpponentChips?: number;
}): number {
  if (!fin(input.rawOverlayChips) || !(input.rawOverlayChips > 0)) return 0;
  if (
    !hasFundedTournamentBounty({ tournament: input.tournament, targetUserId: input.targetUserId })
  ) {
    return 0;
  }
  const t = input.tournament!;
  const heroTotal = fin(input.heroTotalChips) ? Math.max(0, input.heroTotalChips) : 0;
  const targetTotal = fin(input.targetTotalChips) ? Math.max(0, input.targetTotalChips) : 0;
  if (!(heroTotal > 0) || !(targetTotal > 0) || heroTotal < targetTotal - 1e-9) {
    return 0;
  }

  const paidPlaces = fin(t.spotsPaid) ? Math.floor(t.spotsPaid) : 0;
  if (paidPlaces < 2 || t.satellite === true || isSinglePaidWinnerTakeAllStage(t)) {
    return input.rawOverlayChips;
  }

  const left = fin(t.playersLeft) ? Math.floor(t.playersLeft) : 0;
  const pkoMaxRatio = isTournamentStackPreservationFrameActive()
    ? 1.35
    : MULTI_PLACE_BUBBLE_MAX_RATIO;
  const payJumpStage =
    t.nearBubble === true ||
    t.handForHand === true ||
    t.handForHandExpected === true ||
    t.inMoney === true ||
    (left > 0 && left <= Math.ceil(paidPlaces * pkoMaxRatio));
  if (!payJumpStage) {
    return input.rawOverlayChips;
  }

  const maxOpp =
    fin(input.maxLiveOpponentChips) && input.maxLiveOpponentChips > 0
      ? input.maxLiveOpponentChips
      : targetTotal;
  const contestedRisk = Math.min(heroTotal, Math.max(targetTotal, maxOpp));
  const bb = fin(input.bigBlind) && input.bigBlind > 0 ? input.bigBlind : 1;
  const remainingIfLost = Math.max(0, heroTotal - contestedRisk);
  const heroCoveredOrCrippled =
    maxOpp >= heroTotal - 1e-9 ||
    contestedRisk >= heroTotal * PKO_HIGH_RISK_STACK_SHARE ||
    remainingIfLost < bb * PKO_CRIPPLED_REMAINING_BB;
  if (!heroCoveredOrCrippled) {
    return input.rawOverlayChips;
  }

  // Compute Hero's Malmuth-Harville survival bubble factor for the contested chips at risk.
  const payoutWeight = clamp(payoutWeightOfPools(t), 0, 1);
  if (!(payoutWeight > 0)) return input.rawOverlayChips;

  let rawBf = 1;
  if (
    Array.isArray(t.stacks) &&
    t.stacks.length >= 3 &&
    Array.isArray(t.payoutPct) &&
    t.payoutPct.length >= 2
  ) {
    const cleanStacks = t.stacks.filter((s) => fin(s) && s > 0).slice();
    if (cleanStacks.length >= 3 && cleanStacks.length <= 10) {
      let heroIdx = 0;
      let bestDiff = Math.abs(cleanStacks[0]! - heroTotal);
      for (let i = 1; i < cleanStacks.length; i++) {
        const d = Math.abs(cleanStacks[i]! - heroTotal);
        if (d < bestDiff) {
          bestDiff = d;
          heroIdx = i;
        }
      }
      cleanStacks[heroIdx] = heroTotal;
      const effPayouts = t.payoutPct.slice(0, cleanStacks.length);
      rawBf = compactMalmuthHarvilleBubbleFactor(cleanStacks, effPayouts, heroIdx, contestedRisk);
    }
  }
  if (!(rawBf > 1.01) && left >= 3) {
    const avgChips =
      fin(t.avgStackChips) && t.avgStackChips! > 0 ? t.avgStackChips! : Math.max(heroTotal, maxOpp);
    const modelN = Math.min(9, Math.max(3, left));
    const modelPaid = Math.min(modelN - 1, Math.max(2, Math.round((paidPlaces / left) * modelN)));
    const modelStacks: number[] = [heroTotal, Math.max(maxOpp, avgChips)];
    for (let i = 2; i < modelN; i++) {
      const frac = modelN > 3 ? (i - 2) / (modelN - 3) : 0.5;
      modelStacks.push(Math.max(1, Math.round(avgChips * (0.65 + 0.7 * frac))));
    }
    const modelPayouts =
      Array.isArray(t.payoutPct) && t.payoutPct.length >= modelPaid
        ? t.payoutPct.slice(0, modelPaid)
        : Array.from({ length: modelPaid }, (_, idx) => Math.pow(0.68, idx) * 100);
    rawBf = compactMalmuthHarvilleBubbleFactor(modelStacks, modelPayouts, 0, contestedRisk);
  }

  const bfEff = rawBf > 1 ? 1 + (rawBf - 1) * payoutWeight : 1;
  const bustCostChips = Math.max(0, (bfEff - 1) * contestedRisk);
  return Math.max(0, input.rawOverlayChips - bustCostChips);
}

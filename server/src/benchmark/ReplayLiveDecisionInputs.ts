/**
 * WHAT A LIVE DECISION HOLDS BESIDES THE HAND AND THE OPPONENT MEMORY (2026-12-22, PLO lead-24 worker checkgap24).
 *
 * WHY. With nothing to call after the flop, live Horses bet or checked differently from the replay of the same code
 * (Dec 14 to 21, heads-up, excess disagreement beyond the replay's own draws: NLH turn +6.5%, NLH river +12.3%, PLO4
 * river +13%). The live worker is the intended side; the replay left out four things the worker holds:
 *   1. THE SOLVER OPEN-NODE STORE (gto_postflop_compact). The worker loads it before it takes a decision
 *      (workerRuntime.startOwnedServices, loadGtoPostflopForBoot) and a heads-up Hold'em Horse with the betting lead and
 *      nothing to call reads his check / bet mix from it (HorseLogic V29/V30, gtoStreetAdvice). The replay's store was
 *      empty, which the code reads as "no advice", so the heuristics decided instead. Nothing facing a bet reads it.
 *   2. A HORSE OPPONENT'S LIFETIME PROFILE. The stored profile holds every hand he played (median 23,909 in NLH, 4,600 in
 *      PLO4); the replay built it from hands with a person in them only, so the river bluffs priced on his folds were
 *      priced on almost nothing.
 *   3. THE PLAN A HORSE CARRIES BETWEEN STREETS (barrel intent, outlook, raise plan). Accepted decisions' effects are
 *      committed to the worker's memory under the hand's identity; the replay dropped them.
 *   4. THE OWNER-ACTIVATED PHASE PACKS. A live cash decision runs phases 10, 11, 12 and 13 in the mode the worker's
 *      authority admits (`candidate` since the owner's order of 2026-10-26); the replay left the brain's own default.
 *   5. THE PUSH/FOLD CHARTS (memory_charts_gold; added 2026-12-22, second pass). A Hold'em stack of 15 bb or less folded to
 *      with no ante in the pot, and a big blind facing a lone small-blind all-in of 25 bb or less, answer from them
 *      (HorseLogic V27). Dec 18 to 21, every such Horse decision of a tournament with its cards kept: 99% of the live
 *      actions with the charts, 53% to 80% first in without them. With an ante the computed table answers and no chart
 *      is read.
 * Record: docs/horse-root-causes.d/the-replay-had-no-solver-store-plan-or-horse-profile.md. Measurement tooling only: no
 * live path imports this file.
 */
import { setGtoCharts, type GtoChartRow } from '../engine/GtoCharts.js';
import type { SeatPlayer } from '../types.js';
import { replayedChipFields } from '../engine/HorseComplaintReplay.js';
import { replaceGtoPostflop, type GtoPostflopRow } from '../engine/GtoPostflop.js';
import {
  HorseMind,
  type HorseMindDecisionEffect,
  type HorseMindSandbox,
} from '../engine/HorseMind.js';
import { horseMindHandIdentity } from '../engine/HorseMindHandIdentity.js';
import { assertCompleteGtoChartCorpus } from '../gto/GtoChartCorpus.js';
import type { HorsePlanContext } from '../engine/HorsePlanHandIdentity.js';
import {
  admitHorsePhase10LiveAuthority,
  horsePhase10AdmittedMode,
} from '../engine/HorsePhase10Authority.js';
import {
  admitHorsePhase11LiveAuthority,
  horsePhase11AdmittedMode,
} from '../engine/HorsePhase11Authority.js';
import {
  admitHorsePhase12LiveAuthority,
  horsePhase12AdmittedMode,
} from '../engine/HorsePhase12Authority.js';
import {
  admitHorsePhase13LiveAuthority,
  horsePhase13AdmittedMode,
} from '../engine/HorsePhase13Authority.js';
import { isOmahaPolicyVariant } from '../engine/omaha/OmahaVariantPolicyPack.js';
import { horseTournamentContextFromRecord } from '../engine/HorseTournamentContextRecord.js';
import {
  horseFinalizedPrizeLadderDigest,
  type HorseFinalizedPrizeLadder,
} from '../engine/HorseTournamentPayoutTerms.js';
import {
  buildHudPacketOpponent,
  hudPacketMinute,
  type OpponentHudPacket,
} from '../engine/opponentHud/OpponentHud.js';
import {
  validHudProfile,
  type HudStreet,
  type OpponentHudProfile,
} from '../engine/opponentHud/OpponentHudProfile.js';

export type ReplaySolverStore = 'loaded' | 'none';

/** Whether a run may go without the store: only a job with no Hold'em cash or tournament hand, or one that says so. */
export function replaySolverStoreFor(ask: {
  /** the table rows were given (--solver-store) */
  given: boolean;
  /** the job has a hold'em hand */
  holdem: boolean;
  /** opponent memory is on (a production-shaped replay) */
  memoryOn: boolean;
  /** the run asked by name to go without it (--no-solver-store) */
  without: boolean;
}): ReplaySolverStore {
  if (ask.given) return 'loaded';
  if (ask.holdem && ask.memoryOn && !ask.without)
    throw new Error(
      "a live Hold'em decision with nothing to call reads the solver open-node store: give its rows (--solver-store <gto_postflop_compact rows>), or say the run goes without them by name (--no-solver-store; no live Horse decides so)"
    );
  return 'none';
}

/** The same rule for the push/fold charts a short Hold'em stack answers from before the flop. */
export function replayPushFoldChartsFor(
  ask: Parameters<typeof replaySolverStoreFor>[0]
): ReplaySolverStore {
  if (ask.given) return 'loaded';
  if (ask.holdem && ask.memoryOn && !ask.without)
    throw new Error(
      "a short live Hold'em stack at a table with no ante answers from the push/fold charts: give their rows (--push-fold-charts <memory_charts_gold rows>), or say the run goes without them by name (--no-push-fold-charts; no live Horse decides so)"
    );
  return 'none';
}

/** Installs the charts through the live loader's own completeness check and setter. */
export function installReplayPushFoldCharts(rows: readonly GtoChartRow[]): number {
  assertCompleteGtoChartCorpus([...rows]);
  return setGtoCharts([...rows]);
}

/** Installs the store through the live loader's own function and refuses a file that loads short. */
export function installReplaySolverStore(rows: readonly GtoPostflopRow[]): number {
  const n = replaceGtoPostflop([...rows], 'replay');
  if (rows.length === 0 || n !== rows.length)
    throw new Error(`solver store: ${n} of ${rows.length} rows loaded; refusing a partial store`);
  return n;
}

/** The phase modes a live decision of this table runs in, through the worker's own admissions and mode functions. */
export function replayPhaseModeOpts(gs: {
  gameMode?: unknown;
  gameVariant?: unknown;
  asset?: unknown;
  boardCount?: unknown;
}): Record<string, unknown> {
  const variant = gs.gameVariant;
  const usable = (a: { status: string }) =>
    a.status === 'admitted' ? 'usable' : 'missing_receipt';
  const common = { callerMode: undefined, gameMode: gs.gameMode, variant };
  const out: Record<string, unknown> = {
    phase10Plo4: horsePhase10AdmittedMode({
      callerMode: undefined,
      gameMode: gs.gameMode,
      verdict: usable(phase('10', () => admitHorsePhase10LiveAuthority())) as never,
    }),
  };
  if (isOmahaPolicyVariant(variant))
    out.phase11Omaha = horsePhase11AdmittedMode({
      ...common,
      packVariant: variant,
      verdict: usable(
        phase(`11${variant}`, () => admitHorsePhase11LiveAuthority(variant))
      ) as never,
    });
  out.phase12Remaining = horsePhase12AdmittedMode({
    ...common,
    packVariant: variant as never,
    verdict: usable(
      phase(`12${variant}`, () => admitHorsePhase12LiveAuthority(variant as never))
    ) as never,
  });
  const a13 = phase(`13${variant}`, () => admitHorsePhase13LiveAuthority(variant as never));
  out.phase13Joint = horsePhase13AdmittedMode({
    ...common,
    asset: gs.asset,
    boardCount: gs.boardCount,
    packVariant: variant as never,
    verdict: usable(a13) as never,
    authority: (a13 as { authority?: never }).authority ?? null,
  });
  return out;
}
type Admission = { status: string };
const admissions = new Map<string, Admission>();
/** one admission per process, as one worker holds it */
function phase(key: string, admit: () => Admission): Admission {
  let a = admissions.get(key);
  if (!a) {
    try {
      a = admit();
    } catch {
      a = { status: 'refused' };
    }
    admissions.set(key, a);
  }
  return a;
}

/** The plan namespace of a recorded hand: the identity the worker derives from the decision's fence, or null. */
export function replayPlanContext(hand: {
  tableId?: unknown;
  handNumber?: unknown;
}): HorsePlanContext | null {
  const id = horseMindHandIdentity(hand.tableId, Number(hand.handNumber));
  return id ? { version: 1, hand: id } : null;
}

/**
 * The effects of a Horse's earlier accepted decisions in the hand, per arm. The live worker commits the effects of the
 * decision that was accepted; the replay takes them from the first seed that chose the recorded action, and commits
 * nothing where no seed did (the plan behind that action is not known).
 */
export class ReplayHandPlans {
  private readonly held = new Map<string, HorseMindDecisionEffect[]>();
  private readonly carried = new Set<string>();
  private static key = (arm: string, hand: string, seat: number) => `${arm}|${hand}|${seat}`;

  /** Whether any arm holds an effect of an earlier decision of this Horse in the hand. */
  has(hand: string, seat: number): boolean {
    return this.carried.has(`${hand}|${seat}`);
  }

  /** The decision's own copy of the sandbox with the hand's earlier effects applied; `sandbox` is never written. */
  view(sandbox: HorseMindSandbox, arm: string, hand: string, seat: number): HorseMindSandbox {
    const effects = this.held.get(ReplayHandPlans.key(arm, hand, seat));
    const copy: HorseMindSandbox = {
      ...sandbox,
      plans: new Map(),
      raisePlans: new Map(),
      outlooks: new Map(),
      planFingerprints: new Map(),
    };
    if (effects?.length)
      HorseMind.runInSandbox(copy, () => HorseMind.applyDecisionEffects(effects));
    return copy;
  }

  /** Keeps the effects of the decision that chose the recorded action. */
  commit(
    arm: string,
    hand: string,
    seat: number,
    recorded: string,
    decisions: ReadonlyArray<{ kind: string }>,
    effects: ReadonlyArray<readonly HorseMindDecisionEffect[]>
  ): boolean {
    const wager = (k: string) => (k === 'jam' ? 'raise' : k);
    const i = decisions.findIndex((d) => wager(d.kind) === wager(recorded));
    if (i < 0) return false;
    const k = ReplayHandPlans.key(arm, hand, seat);
    const kept = [...(this.held.get(k) ?? []), ...(effects[i] ?? [])];
    this.held.set(k, kept);
    if (kept.length > 0) this.carried.add(`${hand}|${seat}`);
    return true;
  }
}

/** The stored lifetime profiles of the Horses seated in the job (opponent_hud_profiles.profile), by family and player. */
export class ReplayStoredHudProfiles {
  private readonly byKey = new Map<string, OpponentHudProfile>();
  constructor(profiles: Iterable<unknown>) {
    for (const p of profiles) {
      if (!validHudProfile(p)) continue;
      const q = p as OpponentHudProfile;
      this.byKey.set(`${q.family}|${q.user}`, q);
    }
  }
  get size(): number {
    return this.byKey.size;
  }
  /**
   * The packet with each named player's entry taken from his stored profile, built by the live packet's own function. A
   * stored profile is as of the pull, not as of the decision: a Horse's holds thousands of hands, and the few he played
   * since the decision are in it. A person's never comes from here (his is rebuilt as of the decision).
   */
  over(
    packet: OpponentHudPacket,
    players: readonly string[],
    atMs: number,
    street: string
  ): OpponentHudPacket {
    const opp = { ...packet.opp };
    const st: HudStreet =
      street === 'flop' || street === 'turn' || street === 'river' ? street : 'preflop';
    for (const u of players) {
      const p = this.byKey.get(`${packet.family}|${u}`);
      if (p) opp[u] = buildHudPacketOpponent(p, hudPacketMinute(atMs), st);
    }
    return { ...packet, opp };
  }
}

/**
 * THE MINIMUM RAISE OF A LIVE SNAPSHOT (replay35, 2026-12-25). The table engine and the Lightning hand host hand every
 * decision the controller's `minRaise` (the least legal bet, or the least raise increment) and `lastRaise`; the brain
 * sizes and legalizes every wager from them (HorseLogic.legalizeInner: the least bet is `gs.minRaise`). The stored node
 * keeps the actor's `minRaiseTo` and not `minRaise`, so the replayed state had none: a bet the brain sized under the big
 * blind was not lifted to the least legal bet, failed the amount check and came back a CHECK. In cash games a bet is
 * rarely that small; in a tournament a limped pot is two or three big blinds and half of it is under one (Dec 21-25,
 * PLO tournaments: the value bets `o.strong_bet` and `o.thin_bet` replayed as checks, excess +10.5% and +11.9%).
 * Whenever the node offers a sized wager the figure is exact from the node itself: the controller builds
 * `minRaiseTo` as the bet level plus `minRaise` for a raise and as `minRaise` for a bet (HandController
 * getAuthoritativeActionState). `lastRaise` is set only where the node proves it (an increment above the big blind is
 * the last full raise); below that every reader takes the big blind, which is what an absent value gives.
 * Not derived for fixed limit (its increments are the street's bet size) or where no sized wager is offered (none can
 * be made).
 */
export function liveMinimumRaise(gs: Record<string, unknown>): {
  minRaise?: number;
  lastRaise?: number;
} {
  if (gs.bettingStructure === 'fixed_limit') return {};
  const to = gs.minRaiseTo;
  if (typeof to !== 'number' || !Number.isFinite(to)) return {};
  const legal = Array.isArray(gs.legalActions) ? (gs.legalActions as unknown[]) : [];
  const level = Number(gs.currentBet) || 0;
  const increment = legal.includes('raise') ? to - level : legal.includes('bet') ? to : NaN;
  if (!(increment > 0)) return {};
  const minRaise = Math.round(increment * 100) / 100;
  return {
    minRaise,
    ...(minRaise > (Number(gs.bigBlind) || 0) + 0.005 ? { lastRaise: minRaise } : {}),
  };
}

/**
 * THE CHIP FIELDS OF A LIVE SNAPSHOT THE STORED NODE DOES NOT CARRY (replay33, 2026-12-25). The table engine and the
 * Lightning hand host hand every decision `pots` (HandController.computeLivePots), `contestablePot`
 * (getContestablePotForCall) and `variantRules` (horseVariantRulesFor). The stored public node keeps none of them, so
 * the replayed state had none and every price that reads the contestable pot fell back to "the pot less the bets the
 * call does not match", which counts side pots a short stack can never win (the bar of the same branch differed from
 * the live record's on 4 to 13% of priced Omaha decisions, Dec 21-25). All three are pure functions of what the node
 * does carry (each seat's chips, folds and the variant), so they are rebuilt here with the engine's own functions:
 * nothing is estimated. Call it on the state whose seats carry the ids the decision will read (after withSeatIds).
 */
export function withLiveChipState<T extends { hero: { user_id: string }; gs: unknown }>(st: T): T {
  const gs = st.gs as Record<string, unknown> & {
    players: SeatPlayer[];
    toCall?: unknown;
    gameVariant?: string | null;
  };
  return {
    ...st,
    gs: {
      ...gs,
      ...liveMinimumRaise(gs),
      ...replayedChipFields(gs.players, st.hero.user_id, gs.toCall, gs.gameVariant),
    },
  };
}

/** How a replayed tournament decision got its tournament context. */
export type ReplayTournamentContext =
  /** the record's `tc` rebuilt the projection the live decision read, every input exact */
  | 'recorded'
  /** rebuilt, with a named part past a cap or not storable (the line carries the reasons) */
  | 'recorded_inexact'
  /** the record has a `tc` whose block was left out of the row or could not be resolved */
  | 'block_missing'
  /** the decision has a record and it carries no `tc` (an engine older than the field) */
  | 'none_recorded'
  /** no live record for the node */
  | 'no_record';

/**
 * WHICH CONTEXT A REPLAYED TOURNAMENT DECISION READ, in the order of truth (2026-12-28, bbcall3): the context live
 * recorded with the decision; else the incomplete form live sends where the stage was not captured or the button seat
 * is empty (HorseComplaintReplay.replayedIncompleteTournamentMarks); else the captured stage alone, which is counts and
 * flags and is named so: it is never passed off as the complete context. `none`: the node holds no stage at all.
 */
export type ReplayTournamentContextUsed = 'recorded' | 'rebuilt_incomplete' | 'stage_only' | 'none';
export function replayTournamentContextUsed(
  gs: unknown,
  pinned: ReplayTournamentContext
): ReplayTournamentContextUsed {
  if (pinned === 'recorded' || pinned === 'recorded_inexact') return 'recorded';
  const t = (gs as { tournament?: { contextStatus?: unknown } | null }).tournament;
  if (!t) return 'none';
  return typeof t.contextStatus === 'string' && t.contextStatus !== 'complete'
    ? 'rebuilt_incomplete'
    : 'stage_only';
}

/**
 * THE TOURNAMENT CONTEXT THE LIVE DECISION READ, PINNED FROM ITS RECORD (tc40, 2026-12-25). stateAt builds a replayed
 * tournament context from the stored public stage: counts and flags, with the live
 * incomplete marks where live was refused the context.
 * The live decision read the whole projection (payout curve, field stacks, feed stacks, average stack, next blinds,
 * level clock, pools, status and issues), which the decision record now carries as `tc`
 * (engine/HorseTournamentContextRecord.ts). When the node's record holds a block, `gs.tournament` and `gs.format` are
 * REPLACED by the rebuilt projection (never merged with the stage: one source for one decision), keyed by the ids the
 * state's seats carry now, so call it after withSeatIds. The dealt players the record names as sitting out are marked on
 * the seats, and the pots are made on those seats. A cash state, or a node without a block, is returned as it is.
 */
export function withRecordedTournamentContext<
  T extends { hero: { user_id: string; seat: number }; gs: unknown },
>(
  st: T,
  record: { tc?: unknown } | null | undefined,
  tournamentId: string | null | undefined
): { st: T; context: ReplayTournamentContext; inexact?: readonly string[] } {
  if (!record) return { st, context: 'no_record' };
  if (record.tc === undefined || record.tc === null) return { st, context: 'none_recorded' };
  const gs = st.gs as Record<string, unknown> & {
    players: Array<{ seat: number; user_id: string; stack: number }>;
  };
  const rebuilt = horseTournamentContextFromRecord(
    record.tc,
    gs.players.map((p) => ({
      seat: p.seat,
      userId: p.user_id,
      stack: Math.max(0, Number(p.stack) || 0),
    })),
    st.hero.seat,
    tournamentId || 'replayed-tournament'
  );
  if (!rebuilt) return { st, context: 'block_missing' };
  const ladder = rebuilt.tournament.finalizedPrizeLadder as
    | Omit<HorseFinalizedPrizeLadder, 'sourceDigest'>
    | undefined;
  const tournament = ladder
    ? {
        ...rebuilt.tournament,
        finalizedPrizeLadder: { ...ladder, sourceDigest: horseFinalizedPrizeLadderDigest(ladder) },
      }
    : rebuilt.tournament;
  // Who sat out is on the live state and not on the stored node; the record keeps the seats (`h.mx`, the decider never
  // among them). A dealt player who sits out with a bet in keeps live's prize arbiter silent.
  const out = new Set(
    ((record.tc as { h?: { mx?: unknown } }).h?.mx as number[] | undefined)?.filter((seat) =>
      Number.isInteger(seat)
    ) ?? []
  );
  const players = gs.players.map((p) => (out.has(p.seat) ? { ...p, is_sitting_out: true } : p));
  return {
    st: {
      ...st,
      sitOuts: 'recorded' as const,
      gs: {
        ...gs,
        players,
        ...replayedChipFields(
          players as unknown as SeatPlayer[],
          st.hero.user_id,
          gs.toCall,
          gs.gameVariant as string | null | undefined
        ),
        tournament,
        ...(rebuilt.format ? { format: rebuilt.format } : {}),
      },
    },
    context: rebuilt.exact ? 'recorded' : 'recorded_inexact',
    ...(rebuilt.exact ? {} : { inexact: rebuilt.inexact }),
  };
}

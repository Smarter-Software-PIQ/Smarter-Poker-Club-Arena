/**
 * OPPONENT MEMORY IN THE AUDITED-NODE REPLAY, AS OF THE DECISION (REPLAY-V2, HORSE DECISIONS lane, 2026-11-20).
 *
 * The audited-node replay (scripts/audited-node-option-replay.ts) used to run every decision with opponent memory
 * OFF and seats renamed p<seat>, so any option that prices a per-opponent record saw none and fell back to its
 * population prior. This module rebuilds each opponent's PUBLIC record as it stood when the recorded decision was
 * taken, and hands it to the decision the way the live engine holds it:
 *
 *  - Source: retained hand_history rows (public actions with their origin, the showdown list of who showed and the
 *    hand name, no hole cards; board cards). Unshown cards never enter: a history row carries none.
 *  - As of: a hand is learned only when it was settled (hand_history.created_at) strictly before the decision's own
 *    action timestamp, and never the hand being decided. learnThrough() only moves forward, so a record built at t
 *    holds no hand settled at or after t (ReplayOpponentMemory.test.ts proves it).
 *  - Learner: the live completed-hand learner's calls, in the order workerRuntime.observeCompletedHandInMind makes
 *    them (HorseMind.observe under the hand's scope with the hand's identity, then HorseMind.observeHandComplete),
 *    plus the street-read reducer the accepted-hand database learner mirrors (streetReadHandIncrements +
 *    addStreetReadEvidence, keyed as HorseMind.omahaStreetReadOf reads it) - the league's stand-in for that learner
 *    (benchmark/HorseLeagueStreetRead.ts), here keyed by the hand's own mode. All of it runs inside one private
 *    HorseMindSandbox, never the process-wide memory.
 *  - Decision: today's HorseLogic.decide with mind on and observeMind off (the live second-look / exact-replay
 *    control: every strategic read on, no ingestion of the decision's own snapshot) inside the sandbox, with the
 *    decision's intent writes captured (HorseMind.captureDecisionEffects) so no arm or seed changes what the next
 *    one reads. Seats carry their real user ids so the reads find their rows; the memory is keyed by id exactly as
 *    the live memory is (no option may branch on an id: owner rule).
 *
 * What it is not: the durable profile rows (horse_exact_profiles) that the live observer reads blend in are not read
 * (they are lifetime aggregates that include hands after the decision); the record is rebuilt by the same reducers
 * from the retained history instead. Only hands with a person dealt in (has_human) are pulled, so a person's record
 * is complete from his first hand, but a Horse opponent's record lacks his Horse-only hands.
 */
import type { Card, CardRank, CardSuit, SeatPlayer } from '../types.js';
import { HorseLogic, type HorseGameStateV2, type HorseProfileMods } from '../engine/HorseLogic.js';
import {
  HorseMind,
  readScopeOf,
  type HorseMindDecisionEffect,
  type HorseMindSandbox,
} from '../engine/HorseMind.js';
import { restoreFastRandom, seedFastRandom } from '../engine/HorseEval.js';
import { seedHorseBetSizeRandom } from '../engine/horsePublicBetSize.js';
import { harnessStreamSeedFor } from '../engine/harnessStreamSeed.js';
import {
  drainFires,
  enableBrainTelemetry,
  withDecisionFireScope,
  decisionBranchSoFar,
} from '../engine/BrainTelemetry.js';
import { handOptionReceiptText, handOptionReceiptsOf } from '../engine/HorseHandOptionReceipts.js';
import { horseMindHandFromHistory } from '../engine/HorseMindHandIdentity.js';
import { completedHandActionsForMind } from '../engine/horseDecision/completedHandActions.js';
import {
  bigBlindFromForcedPosts,
  exploitHandIncrements,
  observeExploitRow,
  type ExploitHandAction,
} from '../engine/HorseOpponentExploit.js';
import { bettingStructureFor } from '../engine/BettingStructure.js';
import { publicMemoryDomainIsValid } from '../engine/HorsePublicMemoryDomain.js';
import { addStreetReadEvidence, streetReadHandIncrements } from '../engine/HorseOmahaStreetRead.js';
import {
  addReraiseResponseEvidence,
  reraiseResponseCarriedFor,
  reraiseResponseHandIncrements,
} from '../engine/HorseOmahaReraiseResponse.js';
import {
  addOpenerResponseEvidence,
  openerResponseCarriedFor,
  openerResponseHandIncrements,
} from '../engine/HorseOpenerAnswersThreeBet.js';
import {
  memoryVariant,
  opponentMemoryKey,
  type MemoryMode,
  type MemorySize,
} from '../engine/HorseOpponentMemory.js';
import {
  actionKind,
  replayWagerBb,
  type ComplaintAction,
  type ExtractedHand,
  type ProfileReplay,
  type ReplayProfile,
  replayNodeKey,
  type stateAt,
  isLiveDrawSeed,
  replayedChipFields,
} from '../engine/HorseComplaintReplay.js';

/** One retained hand as the pull writes it (hand_history, public columns only), parsed. */
export interface HistoryHand {
  id: string;
  /** hand_history.created_at (settlement), epoch ms. */
  settledAtMs: number;
  variant: string;
  tableId: string | null;
  handNumber: number | null;
  tournament: boolean;
  speed: 'table' | 'lightning' | null;
  /** hand_history.public_memory_domain as pulled (the live observer context's partition key); null when absent */
  publicMemoryDomain?: unknown;
  bigBlind: number;
  board: Card[];
  showdown: Array<{ user_id: string; mucked: boolean; hand_name?: string }> | null;
  dealt: number;
  players: Array<{ seat: number; userId: string }>;
  actions: unknown[];
}

const SUITS: Record<string, CardSuit> = {
  hearts: 'hearts',
  diamonds: 'diamonds',
  clubs: 'clubs',
  spades: 'spades',
  h: 'hearts',
  d: 'diamonds',
  c: 'clubs',
  s: 'spades',
};

/** '7hearts', '10spades', 'Td', {rank, suit} -> Card; unreadable -> null. */
export function cardOf(raw: unknown): Card | null {
  if (raw && typeof raw === 'object') {
    const r = String((raw as { rank?: unknown }).rank ?? '');
    const s = SUITS[String((raw as { suit?: unknown }).suit ?? '')];
    const rank = (r === '10' ? 'T' : r.toUpperCase()) as CardRank;
    return s && /^[2-9TJQKA]$/.test(rank) ? { rank, suit: s } : null;
  }
  const m = /^(10|[2-9TJQKA])(hearts|diamonds|clubs|spades|[hdcs])$/i.exec(String(raw ?? ''));
  if (!m) return null;
  const rank = (m[1] === '10' ? 'T' : m[1].toUpperCase()) as CardRank;
  return { rank, suit: SUITS[m[2].toLowerCase()] };
}

/** Postgres text time ('2026-11-19 00:29:17.005236+00') or ISO -> epoch ms; NaN when unreadable. */
export function historyTimeMs(value: unknown): number {
  if (typeof value !== 'string') return NaN;
  const iso = value.replace(' ', 'T').replace(/([+-]\d{2})$/, '$1:00');
  return Date.parse(iso);
}

/** A pulled row -> HistoryHand; null when it cannot be learned (no id, time or actions). */
export function historyHandOf(row: Record<string, unknown>): HistoryHand | null {
  const id = typeof row.id === 'string' ? row.id : null;
  const at = historyTimeMs(row.created_at);
  const acts = Array.isArray(row.act) ? (row.act as unknown[]) : null;
  if (!id || !Number.isFinite(at) || !acts || acts.length === 0) return null;
  const pl = Array.isArray(row.pl) ? (row.pl as Array<{ seat: unknown; userId: unknown }>) : [];
  const pmd = (row.pmd ?? null) as { speed?: unknown } | null;
  const cc = Array.isArray(row.cc) ? (row.cc as unknown[]) : [];
  return {
    id,
    settledAtMs: at,
    variant: String(row.gv ?? 'nlh'),
    tableId: typeof row.tid === 'string' ? row.tid : null,
    handNumber: row.hn === null || row.hn === undefined ? null : Number(row.hn),
    tournament: row.tourney === true || row.tourney === 'true',
    speed: pmd?.speed === 'lightning' ? 'lightning' : pmd?.speed === 'table' ? 'table' : null,
    publicMemoryDomain: row.pmd ?? null,
    bigBlind: Number(row.bb ?? 0),
    board: cc.map(cardOf).filter((c): c is Card => c !== null),
    showdown: Array.isArray(row.sd)
      ? (row.sd as Array<{ user_id: string; mucked: boolean; hand_name?: string }>).map((s) => ({
          user_id: s.user_id,
          mucked: s.mucked === true,
          ...(typeof s.hand_name === 'string' ? { hand_name: s.hand_name } : {}),
        }))
      : null,
    dealt: Number(row.np ?? pl.length) || pl.length,
    players: pl
      .filter((p) => typeof p.userId === 'string')
      .map((p) => ({ seat: Number(p.seat), userId: String(p.userId) })),
    actions: acts,
  };
}

/** The opponent records a replay reads, learned forward in time inside one private sandbox. */
export class AsOfOpponentMemory {
  readonly sandbox: HorseMindSandbox = {
    ...HorseMind.createSandbox(),
    styleMaps: HorseMind.createStyleMaps(),
  };
  private readonly hands: HistoryHand[];
  private next = 0;
  private throughMs = -Infinity;
  /** ids of the hands learned so far, in the order learned (for the receipt and the leakage test). */
  readonly learned: string[] = [];
  /** settlement time of the latest hand learned. */
  latestLearnedMs = -Infinity;
  /** hands each user was dealt into that have been learned (the size of his record now). */
  readonly handsOf = new Map<string, number>();
  skipped = 0;

  /** hands whose platform rows were learned (0 unless the memory was built with `platformRows`) */
  platformRowHands = 0;
  /**
   * `platformRows` (horse-memory-replay.ts --platform-rows; memread28, 2026-12-24): also keep, per player, the shared
   * row of each GAME, FORMAT and table-size class (learnHistoryPlatformRows), which the live worker holds as the pooled
   * public profile rows and this memory otherwise lacks.
   */
  readonly platformRows: boolean;

  constructor(hands: readonly HistoryHand[], options: { platformRows?: boolean } = {}) {
    this.platformRows = options.platformRows === true;
    this.hands = [...hands].sort(
      (a, b) => a.settledAtMs - b.settledAtMs || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
    );
  }

  get asOfMs(): number {
    return this.throughMs;
  }

  /**
   * Learn every hand settled strictly before tMs, except `excludeHandId` (the hand being decided, which settles
   * after its own decisions anyway). Forward only: a time earlier than one already reached throws, so no record
   * can be rebuilt with a later hand already in it.
   */
  learnThrough(tMs: number, excludeHandId: string | null = null): number {
    if (!Number.isFinite(tMs))
      throw new Error('AsOfOpponentMemory.learnThrough: time is not finite');
    if (tMs < this.throughMs)
      throw new Error(
        'AsOfOpponentMemory.learnThrough: time went backwards (feed decisions in time order)'
      );
    this.throughMs = tMs;
    let n = 0;
    while (this.next < this.hands.length && this.hands[this.next].settledAtMs < tMs) {
      const h = this.hands[this.next++];
      if (h.id === excludeHandId) continue;
      if (this.learn(h)) n++;
    }
    return n;
  }

  /** The live completed-hand learner's calls for one settled hand, inside the sandbox. */
  private learn(h: HistoryHand): boolean {
    if (!learnHistoryHand(this.sandbox, h)) {
      this.skipped++;
      return false;
    }
    this.learned.push(h.id);
    if (this.platformRows && learnHistoryPlatformRows(this.sandbox, h)) this.platformRowHands++;
    if (this.platformRows) learnHistoryAnswerRecords(this.sandbox, h);
    this.latestLearnedMs = Math.max(this.latestLearnedMs, h.settledAtMs);
    for (const u of new Set(h.players.map((p) => p.userId)))
      this.handsOf.set(u, (this.handsOf.get(u) ?? 0) + 1);
    return true;
  }
}

/**
 * The live completed-hand learner's calls for one settled hand (workerRuntime.observeCompletedHandInMind: HorseMind.observe
 * under the hand's scope with the hand's identity, then HorseMind.observeHandComplete) plus the street-read reducer,
 * inside `sandbox`. False when the hand cannot be learned (no identity or no projectable actions); nothing is written then.
 * One learner for the floor memory (AsOfOpponentMemory) and the observer memory (ReplayObserverMemory).
 */
export function learnHistoryHand(sandbox: HorseMindSandbox, h: HistoryHand): boolean {
  const identity = horseMindHandFromHistory({
    id: h.id,
    table_id: h.tableId,
    hand_number: h.handNumber,
  });
  const projected = completedHandActionsForMind(h.actions, null);
  if (!identity || !projected) return false;
  const scope = readScopeOf(h.variant, h.dealt);
  const bb =
    h.bigBlind > 0
      ? h.bigBlind
      : (bigBlindFromForcedPosts(h.actions as Parameters<typeof bigBlindFromForcedPosts>[0]) ?? 0);
  const mode: MemoryMode = h.tournament ? 'tournament' : 'cash';
  HorseMind.runInSandbox(sandbox, () => {
    const previous = HorseMind.currentScope();
    HorseMind.setDecisionScope(scope);
    try {
      HorseMind.observe(
        projected.actions,
        [],
        identity,
        undefined,
        bb,
        bettingStructureFor(h.variant)
      );
    } finally {
      HorseMind.setDecisionScope(previous);
    }
    HorseMind.observeHandComplete(
      `replay:${h.id}`,
      projected.actions,
      bb,
      h.showdown,
      scope,
      false,
      { variant: h.variant, boardCount: 1 },
      undefined,
      mode,
      true,
      h.speed ?? undefined
    );
  });
  learnHistoryStreetRead(
    sandbox,
    h,
    projected.actions as unknown as ExploitHandAction[],
    scope,
    mode
  );
  return true;
}

/**
 * THE PLATFORM'S SHARED ROWS, AS OF THE DECISION (memread28, 2026-12-24; horse-memory-replay.ts --platform-rows).
 * A live worker holds, for every seated player, the pooled public profile row of the decision's own game, format and
 * table-size class (horse_exact_profiles through PooledPublicProfiles; HorseMind.blendDurableRead reads it under
 * opponentMemoryKey). The replay does not read those rows (they are aggregates that include hands after the decision)
 * and its own exploit rows are keyed by card family and table size, so a read of "this game and this format" found
 * nothing and an option that reads it (holdemThinViewBandReadsThePlatformRecord) could not act in a replay. This
 * rebuilds the row from the retained history with the store's own reducer (exploitHandIncrements, observeExploitRow:
 * the 30-hand windows and the 120-hand participation window), keyed exactly as the live row is, so
 * composeObserverDecisionView lays it over the deciding view with the other rows of the seated players.
 * LIMITS: one row per game, format and size whatever the speed or ante domain (the live row is per domain); the
 * retained history holds hands with a measured player dealt in only, so a row of a player who also plays other hands
 * lacks them; with the rows laid, every exploit read of every arm reads them (as live does), not the family rows.
 * False when the hand cannot be keyed; nothing is written then.
 */
export function learnHistoryPlatformRows(sandbox: HorseMindSandbox, h: HistoryHand): boolean {
  const variant = memoryVariant(h.variant);
  const projected = completedHandActionsForMind(h.actions, null);
  const size = readScopeOf(h.variant, h.dealt).split(':')[1] as MemorySize | undefined;
  if (!variant || !projected || !size) return false;
  const mode: MemoryMode = h.tournament ? 'tournament' : 'cash';
  for (const [userId, increments] of exploitHandIncrements(
    projected.actions as unknown as ExploitHandAction[],
    true
  ))
    observeExploitRow(
      sandbox.exploit,
      opponentMemoryKey(userId, variant, mode, size),
      increments,
      Number.MAX_SAFE_INTEGER,
      true
    );
  return true;
}

/**
 * HOW A PLAYER ANSWERS BEING RE-RAISED, AS OF THE DECISION (sweepC, 2026-12-25). The same stored public row carries two
 * records a live decision reads through its own state: his answers to a raise of his own re-raise
 * (horse_exact_profiles.reraise_response -> HorseMindSandbox.pooledReraiseResponse) and his answers to a 3-bet of his
 * open (opener_response -> pooledOpenerResponse). No replay filled either, so an option that prices his answer from his
 * record (omahaPreflopReraiseDefencePricedInPosition, which is on; omahaReraisedCallVsRaisePriced,
 * omahaPreflopJamFacingReraiseIsPriced and the two opener-record options) replayed on the starting guess for everyone,
 * and the companion option could not act at all. Rebuilt here with the store's own reducers and keys, from the hands
 * settled before the decision. LIMIT: as learnHistoryPlatformRows, the retained history only (older answers have decayed:
 * the records halve every 30 opportunities).
 */
export function learnHistoryAnswerRecords(sandbox: HorseMindSandbox, h: HistoryHand): void {
  const variant = memoryVariant(h.variant);
  const projected = completedHandActionsForMind(h.actions, null);
  const size = readScopeOf(h.variant, h.dealt).split(':')[1] as MemorySize | undefined;
  if (!variant || !projected || !size) return;
  const mode: MemoryMode = h.tournament ? 'tournament' : 'cash';
  const actions = projected.actions as unknown as ExploitHandAction[];
  if (reraiseResponseCarriedFor(variant)) {
    const map = (sandbox.pooledReraiseResponse ??= new Map());
    for (const [userId, inc] of reraiseResponseHandIncrements(actions)) {
      const key = opponentMemoryKey(userId, variant, mode, size);
      const next = addReraiseResponseEvidence(map.get(key), inc);
      if (next) map.set(key, next);
    }
  }
  if (openerResponseCarriedFor(variant)) {
    const map = (sandbox.pooledOpenerResponse ??= new Map());
    for (const [userId, inc] of openerResponseHandIncrements(actions)) {
      const key = opponentMemoryKey(userId, variant, mode, size);
      const next = addOpenerResponseEvidence(map.get(key), inc);
      if (next) map.set(key, next);
    }
  }
}

/** The accepted-hand street-read reducer (as benchmark/HorseLeagueStreetRead.ts), keyed by the hand's mode. */
function learnHistoryStreetRead(
  sandbox: HorseMindSandbox,
  h: HistoryHand,
  actions: ExploitHandAction[],
  scope: string,
  mode: MemoryMode
): void {
  const variant = memoryVariant(h.variant);
  const size = scope.split(':')[1] as MemorySize | undefined;
  if (!variant || !size || h.board.length < 3) return;
  const increments = streetReadHandIncrements(actions, h.board.slice(0, 3));
  if (increments.size === 0) return;
  const map = (sandbox.pooledStreetRead ??= new Map());
  for (const [userId, inc] of increments) {
    const key = opponentMemoryKey(userId, variant, mode, size);
    const next = addStreetReadEvidence(map.get(key) ?? null, inc);
    if (next) map.set(key, next);
  }
}

/** The decision's own time: its recorded action's timestamp (ms). Null when the node carries none. */
export function decisionTimeMs(node: ComplaintAction): number | null {
  const t = Number((node as { timestamp?: unknown }).timestamp);
  return Number.isSafeInteger(t) && t > 0 ? t : null;
}

/** Who the decision faces: 'people' = every live opponent is a person, 'horse_only' = every one a Horse, else 'mixed'. */
export type FacingKind = 'people' | 'horse_only' | 'mixed';
export interface Facing {
  kind: FacingKind;
  opponents: Array<{ seat: number; userId: string; isHorse: boolean }>;
}
export function facingOf(hand: ExtractedHand, node: ComplaintAction): Facing | null {
  const pn = node.publicNode;
  if (!pn) return null;
  const hero = pn.actorSeat ?? node.seat;
  const bySeat = new Map(hand.players.map((p) => [p.seat, p]));
  const opponents = pn.seats
    .filter((s) => s[0] !== hero && (s[6] & 1) === 0 && (s[6] & 4) === 0)
    .map((s) => bySeat.get(s[0]))
    .filter((p): p is ExtractedHand['players'][number] => !!p)
    .map((p) => ({ seat: p.seat, userId: p.userId, isHorse: p.isHorse === true }));
  if (opponents.length === 0) return null;
  const people = opponents.filter((o) => !o.isHorse).length;
  return {
    kind: people === opponents.length ? 'people' : people === 0 ? 'horse_only' : 'mixed',
    opponents,
  };
}

/**
 * The state stateAt built, with every seat's anonymous id (p<seat>) replaced by the seat's real user id, so the
 * opponent reads find their rows. Cards are untouched: the public seats still carry none.
 */
export function withSeatIds(
  st: ReturnType<typeof stateAt>,
  hand: ExtractedHand
): ReturnType<typeof stateAt> {
  const idOf = new Map(hand.players.map((p) => [`p${p.seat}`, p.userId]));
  const map = (id: unknown): unknown => (typeof id === 'string' ? (idOf.get(id) ?? id) : id);
  const gs = st.gs as unknown as Record<string, unknown> & {
    players: SeatPlayer[];
    actionHistory?: Array<Record<string, unknown>>;
    humanUserIds?: string[];
  };
  const players = gs.players.map((p) => ({
    ...p,
    user_id: map(p.user_id) as string,
    username: map(p.username) as string,
  }));
  const next = {
    ...gs,
    players,
    ...(gs.publicMemoryDomain === undefined && publicMemoryDomainIsValid(hand.publicMemoryDomain)
      ? { publicMemoryDomain: { ...hand.publicMemoryDomain } }
      : {}),
    ...(gs.actionHistory
      ? { actionHistory: gs.actionHistory.map((a) => ({ ...a, userId: map(a.userId) })) }
      : {}),
    ...(gs.humanUserIds ? { humanUserIds: gs.humanUserIds.map((u) => map(u) as string) } : {}),
    // Each seat's bounty head is keyed by the seat id stateAt gave it.
    ...(gs.tournament &&
    typeof gs.tournament === 'object' &&
    (gs.tournament as { bountyByUser?: unknown }).bountyByUser &&
    typeof (gs.tournament as { bountyByUser?: unknown }).bountyByUser === 'object'
      ? {
          tournament: {
            ...(gs.tournament as Record<string, unknown>),
            bountyByUser: Object.fromEntries(
              Object.entries(
                (gs.tournament as { bountyByUser: Record<string, number> }).bountyByUser
              ).map(([u, v]) => [map(u) as string, v])
            ),
          },
        }
      : {}),
  } as unknown as HorseGameStateV2;
  // The pots name the ids of the seats: made again on the real ones, or every answer that settles them is refused.
  if (Array.isArray((next as { pots?: unknown }).pots))
    Object.assign(
      next,
      replayedChipFields(
        players,
        map(st.hero.user_id) as string,
        (gs as { toCall?: unknown }).toCall,
        (gs as { gameVariant?: string | null }).gameVariant
      )
    );
  const hero = {
    ...st.hero,
    user_id: map(st.hero.user_id) as string,
    username: map(st.hero.username) as string,
  };
  return { ...st, gs: next, hero };
}

let telemetryArmed = false;

/**
 * replayAt (HorseComplaintReplay) with the memory on: the same seeds and reductions, but the brain reads the
 * sandbox (mind on, observeMind off) and its intent writes are captured, so the sandbox reads the same before and
 * after; nothing is reset between seeds because nothing was written.
 */
export function replayAtWithMemory(
  /** the sandbox the decision reads: the as-of memory's own, or a copy of it carrying an arm's own style maps
   *  (ReplayStyleEvidenceArms) */
  memory: Pick<AsOfOpponentMemory, 'sandbox'>,
  st: ReturnType<typeof stateAt>,
  profile: ReplayProfile,
  seeds: readonly number[],
  opts: Record<string, unknown> = {},
  /** receives each seed's captured intent effects, in seed order (ReplayHandPlans carries them to the next street) */
  onEffects?: (effects: readonly HorseMindDecisionEffect[]) => void,
  /** the live decision's own draw seed (record `rs`); the decision is replayed once more on it into `exact` */
  exactSeed?: number
): ProfileReplay {
  if (!telemetryArmed) {
    enableBrainTelemetry();
    telemetryArmed = true;
  }
  const out: ProfileReplay = {
    profile: profile.name,
    live: profile.live,
    kinds: {},
    actions: {},
    sizesBb: [],
    decisions: [],
    receipts: {},
    reproduced: 0,
  };
  const nodeKey = replayNodeKey(st);
  const decideOnce = () => {
    drainFires();
    let branchNote: ReturnType<typeof decisionBranchSoFar>;
    const scoped = withDecisionFireScope(() => {
      const ran = HorseMind.runInSandbox(memory.sandbox, () =>
        HorseMind.captureDecisionEffects(() =>
          HorseLogic.decide(
            st.hero,
            st.gs,
            profile.style,
            profile.mods as HorseProfileMods,
            {
              telemetry: true,
              ...opts,
              mind: true,
              observeMind: false,
            } as never
          )
        )
      );
      branchNote = decisionBranchSoFar();
      return ran;
    });
    return { scoped, branchNote };
  };
  for (const seed of seeds) {
    const stream = harnessStreamSeedFor(seeds, nodeKey, seed);
    seedFastRandom(stream);
    // the size stream is the operating system's at load: unseeded, a rule that draws from it (omahaBetSizeByPublicState)
    // answered the same job differently on every run. Its seed is derived as the cross-build replay derives it.
    seedHorseBetSizeRandom((stream ^ 0x5bd1e995) >>> 0);
    const { scoped, branchNote } = decideOnce();
    const captured = scoped.value;
    (out.handReceipts ??= []).push(
      [
        ...new Set((handOptionReceiptsOf(scoped.ruleReceipts) ?? []).map(handOptionReceiptText)),
      ].filter((x): x is string => x !== null)
    );
    const d = captured.value;
    onEffects?.(captured.effects);
    for (const f of drainFires())
      out.receipts[f.feature] = (out.receipts[f.feature] ?? 0) + f.fires;
    const k = actionKind(d.action, d.amount, st.pn);
    out.kinds[k] = (out.kinds[k] ?? 0) + 1;
    out.actions[d.action] = (out.actions[d.action] ?? 0) + 1;
    const amountBb = replayWagerBb(k, d.amount, st.pn);
    if (amountBb !== null) out.sizesBb.push(amountBb);
    out.decisions.push({ kind: k, amountBb, ...(branchNote ? { branch: branchNote } : {}) });
  }
  // THE LIVE DRAW (replay35, 2026-12-25): once more on the live decision's own seed (record `rs`), exactly as the worker
  // starts a decision (the stream restored to that value, then the brain). Kept apart: no count, receipt or effect of
  // the seeded replay reads it.
  if (isLiveDrawSeed(exactSeed)) {
    restoreFastRandom(exactSeed);
    const { scoped } = decideOnce();
    drainFires();
    const d = scoped.value.value;
    const k = actionKind(d.action, d.amount, st.pn);
    out.exact = { kind: k, amountBb: replayWagerBb(k, d.amount, st.pn) };
  }
  return out;
}

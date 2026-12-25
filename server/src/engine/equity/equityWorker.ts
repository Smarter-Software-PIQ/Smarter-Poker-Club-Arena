/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  equityWorker — Monte-Carlo equity core + worker_threads entrypoint
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * `computeEquity` is a PURE function (no I/O, no shared state) that runs a seeded
 * Monte-Carlo simulation of the remaining board against a set of KNOWN hands and
 * returns each hand's pot-win equity as a fraction [0,1] (ties split). The pure
 * functions are exported for parity tests, but every live-table invocation is
 * made through EquityWorkerPool; the authoritative process never computes an
 * escape-path result on its own event loop.
 *
 * When loaded as a worker (worker_threads), the parentPort handler at the bottom
 * runs jobs off the main event loop. When imported on the main thread
 * (isMainThread === true) the handler is skipped, so importing it for the sync
 * fallback has no side effects.
 */
import { parentPort, isMainThread, workerData } from 'node:worker_threads';
import { sampleIsolateMemory } from '../../observability/isolateMemory.js';
import type { Card } from '../../types.js';
import {
  evaluateHand,
  evaluateOmahaHand,
  evaluateOmahaLowHand,
  compareHands,
  SUITS,
  RANKS,
} from '../PokerEngine.js';
import { isOmahaVariant, isShortDeckVariant } from '../VariantRules.js';
import {
  holdemCardId,
  packHoldemBoardBits,
  scoreHoldem,
  scoreHoldemPlus2Ids,
  scoreOmahaHi,
  scoreOmahaHiPartial,
  scoreOmahaLow,
  type HoldemBoardBits,
} from '../HorseEval.js';
import { lowerDecisionWorkerPriority } from '../horseDecision/workerPriority.js';
import { SeededRandom, hashSeed } from './SeededRandom.js';

const FULL_DECK: Card[] = [];
for (const suit of SUITS) {
  for (const rank of RANKS) {
    FULL_DECK.push({ rank, suit });
  }
}

const cardKey = (c: Card): string => `${c.rank}:${c.suit}`;
const SHORT_DECK_REMOVED = new Set(['2', '3', '4', '5']);

export interface EquityOptions {
  shortDeck?: boolean;
  omaha?: boolean;
  hiLo?: boolean;
  /** Display probabilities enumerate every legal runout; never sample. */
  exact?: boolean;
  pots?: Array<{ amount: number; eligible: number[] }>;
}

export interface InsuranceEquityComponents {
  /** Pot-share equity percentage, including split-pot shares. */
  equity: number;
  /** Percentage of runouts on which this hand is strictly beaten. */
  strictLossPct: number;
  /** Percentage of runouts on which this hand ties for best. */
  pushPct: number;
  exact: boolean;
  runouts: number;
}

type EvalFn = (hole: Card[], board: Card[]) => ReturnType<typeof evaluateHand>;

/** Add each runout's win/tie share (1 for a scoop, 1/k for a k-way tie) to totals. */
function award(equities: number[], hands: Card[][], board: Card[], evalFn: EvalFn): void {
  let best: ReturnType<typeof evaluateHand> | null = null;
  let winners: number[] = [];
  for (let i = 0; i < hands.length; i++) {
    const ev = evalFn(hands[i], board);
    if (best === null) {
      best = ev;
      winners = [i];
      continue;
    }
    const cmp = compareHands(ev, best);
    if (cmp > 0) {
      best = ev;
      winners = [i];
    } else if (cmp === 0) {
      winners.push(i);
    }
  }
  const share = 1 / winners.length;
  for (const w of winners) equities[w] += share;
}

/** Number of k-combinations of n items (bounded; used to select exact/sample). */
function countCombos(n: number, k: number): number {
  if (k < 0 || k > n) return 0;
  let c = 1;
  for (let i = 0; i < k; i++) c = (c * (n - i)) / (i + 1);
  return Math.round(c);
}

const INSURANCE_SAMPLE_MAX_RUNOUTS = 6_000;
const INSURANCE_SAMPLE_MIN_RUNOUTS = 1_000;
const INSURANCE_SAMPLE_EVALUATION_BUDGET = 90_000;

/**
 * Bound sampled insurance by evaluator work rather than board count alone.
 * Omaha evaluates every two-card choice from every known hand on each board,
 * so a fixed 6,000-board sample makes PLO4/5/6 progressively more expensive.
 * The cap is deterministic from the field shape and the result continues to
 * publish its actual runout count and whether it was exact.
 */
export function insuranceSampleRunoutCap(hands: Card[][], isOmaha: boolean): number {
  const unitsPerRunout = Math.max(
    1,
    hands.reduce((sum, hand) => sum + (isOmaha ? countCombos(hand.length, 2) : 1), 0)
  );
  return Math.min(
    INSURANCE_SAMPLE_MAX_RUNOUTS,
    Math.max(
      INSURANCE_SAMPLE_MIN_RUNOUTS,
      Math.floor(INSURANCE_SAMPLE_EVALUATION_BUDGET / unitsPerRunout)
    )
  );
}

/** Visit every k-combination without materialising the complete runout set. */
function visitCombinations<T>(arr: T[], k: number, visit: (items: T[]) => void): void {
  const selected: T[] = [];
  const walk = (start: number): void => {
    if (selected.length === k) {
      visit(selected);
      return;
    }
    for (let i = start; i <= arr.length - (k - selected.length); i++) {
      selected.push(arr[i]);
      walk(i + 1);
      selected.pop();
    }
  };
  walk(0);
}

/**
 * Price every known hand from ONE shared runout pass. Besides removing the
 * former N+1 repeated enumerations, using one board stream guarantees every
 * player is compared against precisely the same sampled universe preflop.
 */
export function computeInsuranceComponentsForHands(
  hands: Card[][],
  board: Card[],
  variant: string,
  shortDeck = false
): InsuranceEquityComponents[] {
  if (hands.length === 0) return [];

  const numHands = hands.length;
  const isOmaha = isOmahaVariant(variant);
  const useShortDeck = shortDeck || isShortDeckVariant(variant);
  const fastOmaha = isOmaha && hands.every((h) => h.length >= 4 && h.length <= 6);
  const fastHoldem = !isOmaha && hands.every((h) => h.length === 2);
  const evalFn: EvalFn = isOmaha
    ? (h, b) => evaluateOmahaHand(h, b)
    : (h, b) => evaluateHand(h, b, useShortDeck);
  const equities = new Array<number>(numHands).fill(0);
  const losses = new Array<number>(numHands).fill(0);
  const pushes = new Array<number>(numHands).fill(0);
  let runoutCount = 0;

  const scores = new Float64Array(numHands);
  const fullBoard: Card[] = board.length >= 5 ? board.slice(0, 5) : new Array<Card>(5);
  for (let i = 0; i < Math.min(board.length, 5); i++) fullBoard[i] = board[i];
  const handId0 = fastHoldem ? new Int32Array(numHands) : null;
  const handId1 = fastHoldem ? new Int32Array(numHands) : null;
  if (fastHoldem && handId0 && handId1) {
    for (let i = 0; i < numHands; i++) {
      handId0[i] = holdemCardId(hands[i][0]);
      handId1[i] = holdemCardId(hands[i][1]);
    }
  }
  const boardIds = fastHoldem ? new Int32Array(5) : null;
  if (fastHoldem && boardIds) {
    for (let i = 0; i < Math.min(board.length, 5); i++) boardIds[i] = holdemCardId(board[i]);
  }
  const boardBits: HoldemBoardBits | null = fastHoldem
    ? packHoldemBoardBits(boardIds!, Math.min(board.length, 5))
    : null;

  const scoreNumeric = (): void => {
    let best = -Infinity;
    let wCount = 0;
    for (let i = 0; i < numHands; i++) {
      const s = scores[i];
      if (s > best) {
        best = s;
        wCount = 1;
      } else if (s === best) {
        wCount += 1;
      }
    }
    const share = 1 / wCount;
    for (let i = 0; i < numHands; i++) {
      if (scores[i] < best) losses[i] += 1;
      else {
        equities[i] += share;
        if (wCount > 1) pushes[i] += 1;
      }
    }
    runoutCount += 1;
  };

  const score = (runout: Card[]): void => {
    if (board.length < 5) {
      for (let k = 0; k < runout.length; k++) fullBoard[board.length + k] = runout[k];
    }
    if (fastHoldem && boardIds && boardBits && handId0 && handId1) {
      if (board.length < 5) {
        for (let k = 0; k < runout.length; k++) {
          boardIds[board.length + k] = holdemCardId(runout[k]);
        }
      }
      packHoldemBoardBits(boardIds, 5, boardBits);
      for (let i = 0; i < numHands; i++) {
        scores[i] = scoreHoldemPlus2Ids(boardBits, handId0[i], handId1[i], useShortDeck);
      }
      scoreNumeric();
      return;
    }
    if (fastOmaha) {
      for (let i = 0; i < numHands; i++) {
        scores[i] = scoreOmahaHi(hands[i], fullBoard);
      }
      scoreNumeric();
      return;
    }
    const evalBoard = board.length >= 5 ? board : board.concat(runout);
    const evaluations = hands.map((hand) => evalFn(hand, evalBoard));
    let winners = [0];
    for (let i = 1; i < evaluations.length; i++) {
      const comparison = compareHands(evaluations[i], evaluations[winners[0]]);
      if (comparison > 0) winners = [i];
      else if (comparison === 0) winners.push(i);
    }
    const winnerSet = new Set(winners);
    const share = 1 / winners.length;
    for (let i = 0; i < numHands; i++) {
      if (!winnerSet.has(i)) losses[i] += 1;
      else {
        equities[i] += share;
        if (winners.length > 1) pushes[i] += 1;
      }
    }
    runoutCount += 1;
  };

  if (board.length >= 5) {
    score([]);
    return equities.map((equity, i) => ({
      equity: equity * 100,
      strictLossPct: losses[i] * 100,
      pushPct: pushes[i] * 100,
      exact: true,
      runouts: 1,
    }));
  }

  const known = new Set<string>();
  for (const hand of hands) for (const card of hand) known.add(cardKey(card));
  for (const card of board) known.add(cardKey(card));
  const baseDeck = useShortDeck
    ? FULL_DECK.filter((c) => !SHORT_DECK_REMOVED.has(c.rank))
    : FULL_DECK;
  const remaining = baseDeck.filter((c) => !known.has(cardKey(c)));
  const cardsToCome = 5 - board.length;
  if (remaining.length < cardsToCome) {
    throw new Error('Not enough unseen cards to complete insurance runout');
  }

  const boundedRunouts = insuranceSampleRunoutCap(hands, isOmaha);
  const exact = countCombos(remaining.length, cardsToCome) <= boundedRunouts;
  if (exact) {
    visitCombinations(remaining, cardsToCome, score);
  } else {
    const rng = new SeededRandom(hashSeed(...Array.from(known).sort(), cardsToCome));
    for (let iteration = 0; iteration < boundedRunouts; iteration++) {
      const pick: Card[] = [];
      const pickedIndices = new Set<number>();
      while (pick.length < cardsToCome) {
        const index = rng.nextInt(remaining.length);
        if (!pickedIndices.has(index)) {
          pickedIndices.add(index);
          pick.push(remaining[index]);
        }
      }
      score(pick);
    }
  }

  return equities.map((equity, i) => ({
    equity: Math.round((equity / runoutCount) * 1000) / 10,
    strictLossPct: Math.round((losses[i] / runoutCount) * 1000) / 10,
    pushPct: Math.round((pushes[i] / runoutCount) * 1000) / 10,
    exact,
    runouts: runoutCount,
  }));
}

/** Exact public display equity. The fast numeric evaluators are checked against
 * settlement by AllInEquityAccuracy.test.ts. Worker deadlines remain authoritative:
 * if enumeration cannot finish, callers omit the number rather than invent it. */
function exactDisplayEquity(
  hands: Card[][],
  board: Card[],
  dead: Card[],
  opts: EquityOptions
): number[] {
  const known = [...hands.flat(), ...board, ...dead];
  const keys = known.map(cardKey);
  const base = opts.shortDeck
    ? FULL_DECK.filter((c) => !SHORT_DECK_REMOVED.has(c.rank))
    : FULL_DECK;
  const legal = new Set(base.map(cardKey));
  if (
    ![0, 3, 4, 5].includes(board.length) ||
    hands.length < 2 ||
    hands.some((h) => (opts.omaha ? ![4, 5, 6].includes(h.length) : h.length !== 2)) ||
    new Set(keys).size !== keys.length ||
    keys.some((k) => !legal.has(k)) ||
    (opts.hiLo && !opts.omaha)
  )
    throw new Error('Invalid exact equity cards or variant');
  const used = new Set(keys);
  const remaining = base.filter((c) => !used.has(cardKey(c)));
  const need = 5 - board.length;
  if (remaining.length < need) throw new Error('Not enough cards for exact equity');
  const numHands = hands.length;
  const totals = new Float64Array(numHands);
  let count = 0;
  // Preflop Omaha has over a million boards but only ~13k board triples.
  // Cache each triple's exactly-two-hole score once; each full board is the
  // maximum of its ten triples. This is exact, with bounded task-local memory.
  const width = remaining.length;
  const tripleHigh: Float64Array[] = [];
  const tripleLow: Float64Array[] = [];
  if (opts.omaha && need === 5) {
    const triple: Card[] = [remaining[0], remaining[1], remaining[2]];
    const w2 = width * width;
    for (let h = 0; h < numHands; h++) {
      const hand = hands[h];
      const high = new Float64Array(width * w2);
      const low = opts.hiLo ? new Float64Array(width * w2).fill(Infinity) : null;
      for (let a = 0; a < width - 2; a++) {
        triple[0] = remaining[a];
        const aW2 = a * w2;
        for (let b = a + 1; b < width - 1; b++) {
          triple[1] = remaining[b];
          const ab = aW2 + b * width;
          for (let c = b + 1; c < width; c++) {
            triple[2] = remaining[c];
            const key = ab + c;
            high[key] = scoreOmahaHiPartial(hand, triple);
            if (low) {
              const result = evaluateOmahaLowHand(hand, triple);
              if (result) low[key] = result.kickers.reduce((value, rank) => value * 16 + rank, 0);
            }
          }
        }
      }
      tripleHigh.push(high);
      if (low) tripleLow.push(low);
    }
  }
  const pots = opts.pots ?? [{ amount: 1, eligible: hands.map((_, i) => i) }];
  if (
    !pots.length ||
    pots.some(
      (p) =>
        !Number.isFinite(p.amount) ||
        p.amount <= 0 ||
        !p.eligible.length ||
        new Set(p.eligible).size !== p.eligible.length ||
        p.eligible.some((i) => !Number.isInteger(i) || i < 0 || i >= numHands)
    )
  ) {
    throw new Error('Invalid exact equity pot eligibility');
  }
  // Each percentage is equity in the pots THIS player can win; the EV consumer
  // multiplies it by those same pots (handFacts eligiblePotTotal). Different
  // eligibility sets need not sum to 100% across players.
  const eligibleTotals = hands.map((_, i) =>
    pots.reduce((sum, p) => sum + (p.eligible.includes(i) ? p.amount : 0), 0)
  );
  if (eligibleTotals.some((total) => total <= 0))
    throw new Error('Player has no eligible equity pot');

  // Pre-allocate all per-board scratch buffers outside the hot loop so 1M+ board
  // exact enumerations perform zero heap allocations and never stall V8 GC or
  // exceed the 2,500 ms equity worker timeout (2026-12-14).
  const numPots = pots.length;
  const potEligible: Int32Array[] = pots.map((p) => Int32Array.from(p.eligible));
  const potWeights: Float64Array[] = pots.map((p) =>
    Float64Array.from(p.eligible, (i) => p.amount / eligibleTotals[i])
  );
  const highBuf = new Float64Array(numHands);
  const lowBuf = opts.hiLo ? new Float64Array(numHands) : null;
  const highWinnersBuf = new Int32Array(numHands);
  const lowWinnersBuf = opts.hiLo ? new Int32Array(numHands) : null;

  const scoreSharesHiOnly = (): void => {
    for (let p = 0; p < numPots; p++) {
      const elig = potEligible[p];
      const weights = potWeights[p];
      const eLen = elig.length;
      let bestHigh = -Infinity;
      let hwCount = 0;
      for (let j = 0; j < eLen; j++) {
        const h = highBuf[elig[j]];
        if (h > bestHigh) {
          bestHigh = h;
          highWinnersBuf[0] = j;
          hwCount = 1;
        } else if (h === bestHigh) {
          highWinnersBuf[hwCount++] = j;
        }
      }
      for (let k = 0; k < hwCount; k++) {
        const j = highWinnersBuf[k];
        totals[elig[j]] += weights[j] / hwCount;
      }
    }
    count++;
  };

  const scoreSharesHiLo = (): void => {
    const low = lowBuf!;
    const lwBuf = lowWinnersBuf!;
    for (let p = 0; p < numPots; p++) {
      const elig = potEligible[p];
      const weights = potWeights[p];
      const eLen = elig.length;
      let bestHigh = -Infinity;
      let hwCount = 0;
      let bestLow = Infinity;
      let lwCount = 0;
      for (let j = 0; j < eLen; j++) {
        const idx = elig[j];
        const h = highBuf[idx];
        if (h > bestHigh) {
          bestHigh = h;
          highWinnersBuf[0] = j;
          hwCount = 1;
        } else if (h === bestHigh) {
          highWinnersBuf[hwCount++] = j;
        }
        const l = low[idx];
        if (l < bestLow) {
          bestLow = l;
          lwBuf[0] = j;
          lwCount = 1;
        } else if (l === bestLow && l < Infinity) {
          lwBuf[lwCount++] = j;
        }
      }
      const hasLow = lwCount > 0;
      for (let k = 0; k < hwCount; k++) {
        const j = highWinnersBuf[k];
        totals[elig[j]] += (weights[j] * (hasLow ? 0.5 : 1)) / hwCount;
      }
      if (hasLow) {
        for (let k = 0; k < lwCount; k++) {
          const j = lwBuf[k];
          totals[elig[j]] += (weights[j] * 0.5) / lwCount;
        }
      }
    }
    count++;
  };

  const finishTotals = (): number[] => {
    const out = new Array<number>(numHands);
    for (let i = 0; i < numHands; i++) out[i] = Math.min(1, Math.max(0, totals[i] / count));
    return out;
  };

  if (tripleHigh.length) {
    const w = width;
    const w2 = w * w;
    const high4Buf = new Float64Array(numHands);
    if (!opts.hiLo) {
      for (let a = 0; a < w - 4; a++) {
        const aW2 = a * w2;
        for (let b = a + 1; b < w - 3; b++) {
          const ab = aW2 + b * w;
          const bW2 = b * w2;
          for (let c = b + 1; c < w - 2; c++) {
            const abc = ab + c;
            const ac = aW2 + c * w;
            const bc = bW2 + c * w;
            const cW2 = c * w2;
            for (let d = c + 1; d < w - 1; d++) {
              const abd = ab + d;
              const acd = ac + d;
              const bcd = bc + d;
              const ad = aW2 + d * w;
              const bd = bW2 + d * w;
              const cd = cW2 + d * w;
              // Hoist the 4 e-independent triples out of the innermost loop.
              for (let i = 0; i < numHands; i++) {
                const th = tripleHigh[i];
                let h = th[abc];
                let v = th[abd];
                if (v > h) h = v;
                v = th[acd];
                if (v > h) h = v;
                v = th[bcd];
                if (v > h) h = v;
                high4Buf[i] = h;
              }
              for (let e = d + 1; e < w; e++) {
                const abe = ab + e;
                const ace = ac + e;
                const ade = ad + e;
                const bce = bc + e;
                const bde = bd + e;
                const cde = cd + e;
                for (let i = 0; i < numHands; i++) {
                  const th = tripleHigh[i];
                  let h = high4Buf[i];
                  let v = th[abe];
                  if (v > h) h = v;
                  v = th[ace];
                  if (v > h) h = v;
                  v = th[ade];
                  if (v > h) h = v;
                  v = th[bce];
                  if (v > h) h = v;
                  v = th[bde];
                  if (v > h) h = v;
                  v = th[cde];
                  if (v > h) h = v;
                  highBuf[i] = h;
                }
                scoreSharesHiOnly();
              }
            }
          }
        }
      }
    } else {
      const low4Buf = new Float64Array(numHands);
      const lowOut = lowBuf!;
      for (let a = 0; a < w - 4; a++) {
        const aW2 = a * w2;
        for (let b = a + 1; b < w - 3; b++) {
          const ab = aW2 + b * w;
          const bW2 = b * w2;
          for (let c = b + 1; c < w - 2; c++) {
            const abc = ab + c;
            const ac = aW2 + c * w;
            const bc = bW2 + c * w;
            const cW2 = c * w2;
            for (let d = c + 1; d < w - 1; d++) {
              const abd = ab + d;
              const acd = ac + d;
              const bcd = bc + d;
              const ad = aW2 + d * w;
              const bd = bW2 + d * w;
              const cd = cW2 + d * w;
              for (let i = 0; i < numHands; i++) {
                const th = tripleHigh[i];
                let h = th[abc];
                let v = th[abd];
                if (v > h) h = v;
                v = th[acd];
                if (v > h) h = v;
                v = th[bcd];
                if (v > h) h = v;
                high4Buf[i] = h;
                const tl = tripleLow[i];
                let l = tl[abc];
                let lv = tl[abd];
                if (lv < l) l = lv;
                lv = tl[acd];
                if (lv < l) l = lv;
                lv = tl[bcd];
                if (lv < l) l = lv;
                low4Buf[i] = l;
              }
              for (let e = d + 1; e < w; e++) {
                const abe = ab + e;
                const ace = ac + e;
                const ade = ad + e;
                const bce = bc + e;
                const bde = bd + e;
                const cde = cd + e;
                for (let i = 0; i < numHands; i++) {
                  const th = tripleHigh[i];
                  let h = high4Buf[i];
                  let v = th[abe];
                  if (v > h) h = v;
                  v = th[ace];
                  if (v > h) h = v;
                  v = th[ade];
                  if (v > h) h = v;
                  v = th[bce];
                  if (v > h) h = v;
                  v = th[bde];
                  if (v > h) h = v;
                  v = th[cde];
                  if (v > h) h = v;
                  highBuf[i] = h;
                  const tl = tripleLow[i];
                  let l = low4Buf[i];
                  let lv = tl[abe];
                  if (lv < l) l = lv;
                  lv = tl[ace];
                  if (lv < l) l = lv;
                  lv = tl[ade];
                  if (lv < l) l = lv;
                  lv = tl[bce];
                  if (lv < l) l = lv;
                  lv = tl[bde];
                  if (lv < l) l = lv;
                  lv = tl[cde];
                  if (lv < l) l = lv;
                  lowOut[i] = l;
                }
                scoreSharesHiLo();
              }
            }
          }
        }
      }
    }
    return finishTotals();
  }

  if (!opts.omaha) {
    const shortDeck = !!opts.shortDeck;
    const handId0 = new Int32Array(numHands);
    const handId1 = new Int32Array(numHands);
    for (let i = 0; i < numHands; i++) {
      handId0[i] = holdemCardId(hands[i][0]);
      handId1[i] = holdemCardId(hands[i][1]);
    }
    const remIds = Int32Array.from(remaining, holdemCardId);
    const boardIds = new Int32Array(5);
    for (let i = 0; i < board.length; i++) boardIds[i] = holdemCardId(board[i]);
    const boardBits = packHoldemBoardBits(boardIds, board.length);

    const scoreHoldemBoard = (): void => {
      for (let i = 0; i < numHands; i++) {
        highBuf[i] = scoreHoldemPlus2Ids(boardBits, handId0[i], handId1[i], shortDeck);
      }
      scoreSharesHiOnly();
    };

    if (need === 0) {
      scoreHoldemBoard();
    } else if (need === 1) {
      for (let a = 0; a < width; a++) {
        boardIds[4] = remIds[a];
        packHoldemBoardBits(boardIds, 5, boardBits);
        scoreHoldemBoard();
      }
    } else if (need === 2) {
      for (let a = 0; a < width - 1; a++) {
        boardIds[3] = remIds[a];
        for (let b = a + 1; b < width; b++) {
          boardIds[4] = remIds[b];
          packHoldemBoardBits(boardIds, 5, boardBits);
          scoreHoldemBoard();
        }
      }
    } else {
      // Preflop Hold'em / Short Deck (need === 5): pack the 4-card prefix once
      // outside the innermost loop and fold in only the 5th board card per board.
      const bits4 = packHoldemBoardBits(boardIds, 0);
      for (let a = 0; a < width - 4; a++) {
        boardIds[0] = remIds[a];
        for (let b = a + 1; b < width - 3; b++) {
          boardIds[1] = remIds[b];
          for (let c = b + 1; c < width - 2; c++) {
            boardIds[2] = remIds[c];
            for (let d = c + 1; d < width - 1; d++) {
              boardIds[3] = remIds[d];
              packHoldemBoardBits(boardIds, 4, bits4);
              for (let e = d + 1; e < width; e++) {
                const id = remIds[e];
                const bit = 1 << ((id >> 2) + 2);
                const s = id & 3;
                boardBits.once = bits4.once | bit;
                boardBits.twice = bits4.twice | (bits4.once & bit);
                boardBits.thrice = bits4.thrice | (bits4.twice & bit);
                boardBits.four = bits4.four | (bits4.thrice & bit);
                boardBits.sm0 = s === 0 ? bits4.sm0 | bit : bits4.sm0;
                boardBits.sm1 = s === 1 ? bits4.sm1 | bit : bits4.sm1;
                boardBits.sm2 = s === 2 ? bits4.sm2 | bit : bits4.sm2;
                boardBits.sm3 = s === 3 ? bits4.sm3 | bit : bits4.sm3;
                boardBits.sc0 = s === 0 ? bits4.sc0 + 1 : bits4.sc0;
                boardBits.sc1 = s === 1 ? bits4.sc1 + 1 : bits4.sc1;
                boardBits.sc2 = s === 2 ? bits4.sc2 + 1 : bits4.sc2;
                boardBits.sc3 = s === 3 ? bits4.sc3 + 1 : bits4.sc3;
                boardBits.count = 5;
                scoreHoldemBoard();
              }
            }
          }
        }
      }
    }
    return finishTotals();
  }

  // Postflop Omaha (need is 0, 1, or 2): reuse one 5-card board buffer across
  // all runouts with zero per-board allocations.
  const fullBoard: Card[] = new Array<Card>(5);
  for (let i = 0; i < board.length; i++) fullBoard[i] = board[i];
  const scoreOmahaBoard = (): void => {
    for (let i = 0; i < numHands; i++) {
      highBuf[i] = scoreOmahaHi(hands[i], fullBoard);
    }
    if (lowBuf) {
      for (let i = 0; i < numHands; i++) {
        lowBuf[i] = scoreOmahaLow(hands[i], fullBoard);
      }
      scoreSharesHiLo();
    } else {
      scoreSharesHiOnly();
    }
  };
  if (need === 0) {
    scoreOmahaBoard();
  } else if (need === 1) {
    for (let a = 0; a < width; a++) {
      fullBoard[4] = remaining[a];
      scoreOmahaBoard();
    }
  } else {
    for (let a = 0; a < width - 1; a++) {
      fullBoard[3] = remaining[a];
      for (let b = a + 1; b < width; b++) {
        fullBoard[4] = remaining[b];
        scoreOmahaBoard();
      }
    }
  }
  return finishTotals();
}

/**
 * Monte-Carlo equity for a set of KNOWN hands over the remaining board.
 *
 * @param hands      Each player's known hole cards (2 for hold'em, 4 for Omaha).
 * @param board      Community cards so far (0-5).
 * @param deadCards  Additional cards to remove from the deck (e.g. folded cards).
 * @param iters      Monte-Carlo iterations (default 1000).
 * @param opts       { shortDeck, omaha }.
 * @param seed       Optional PRNG seed; when omitted a deterministic seed is
 *                   derived from the inputs (so equal inputs => equal result).
 * @returns          Per-hand equity fraction in [0,1] (sums to ~1 across hands).
 */
export function computeEquity(
  hands: Card[][],
  board: Card[],
  deadCards: Card[] = [],
  iters = 1000,
  opts: EquityOptions = {},
  seed?: number
): number[] {
  if (opts.exact) return exactDisplayEquity(hands, board, deadCards, opts);
  const n = hands.length;
  const equities = new Array<number>(n).fill(0);
  if (n === 0) return equities;
  if (n === 1) {
    equities[0] = 1;
    return equities;
  }

  const shortDeck = !!opts.shortDeck;
  const evalFn: EvalFn = opts.omaha
    ? (h, b) => evaluateOmahaHand(h, b)
    : (h, b) => evaluateHand(h, b, shortDeck);

  const need = Math.max(0, 5 - board.length);

  // Board already complete: a single deterministic evaluation.
  if (need === 0) {
    award(equities, hands, board, evalFn);
    return equities;
  }

  const known = new Set<string>();
  for (const h of hands) for (const c of h) known.add(cardKey(c));
  for (const c of board) known.add(cardKey(c));
  for (const c of deadCards) known.add(cardKey(c));

  const baseDeck = shortDeck ? FULL_DECK.filter((c) => !SHORT_DECK_REMOVED.has(c.rank)) : FULL_DECK;
  const remaining = baseDeck.filter((c) => !known.has(cardKey(c)));

  if (remaining.length < need) {
    // Not enough cards to complete the board — return a neutral split.
    return equities.map(() => 1 / n);
  }

  const useSeed = seed ?? hashSeed(iters, ...Array.from(known).sort());
  const rng = new SeededRandom(useSeed);

  for (let it = 0; it < iters; it++) {
    rng.shuffle(remaining);
    const full = board.concat(remaining.slice(0, need));
    award(equities, hands, full, evalFn);
  }
  for (let i = 0; i < n; i++) equities[i] /= iters;
  return equities;
}

// ── worker_threads entrypoint (skipped on the main thread) ──────────────────────
if (!isMainThread && parentPort) {
  const port = parentPort;
  // Equity display & insurance worker threads are CPU-heavy and run best-effort
  // behind bounded timeouts; lower their Linux thread priority (nice 10) so the
  // authoritative main event loop never loses CPU to 6 equity threads during
  // Prime Time all-in bursts (2026-12-14).
  lowerDecisionWorkerPriority();
  const memory = () => sampleIsolateMemory(workerData?.equityMemoryIndex ?? 0);
  port.postMessage({ type: 'READY', memory: memory() });
  port.on('message', (msg: any) => {
    try {
      if (msg?.type === 'INSURANCE_ALL') {
        const components = computeInsuranceComponentsForHands(
          msg.hands,
          msg.board,
          msg.variant,
          msg.shortDeck ?? false
        );
        port.postMessage({ type: 'INSURANCE_RESULT', id: msg.id, components, memory: memory() });
      } else if (msg?.type === 'EQUITY') {
        const equities = computeEquity(
          msg.hands,
          msg.board,
          msg.deadCards ?? [],
          msg.iters ?? 1000,
          msg.opts ?? {},
          msg.seed
        );
        port.postMessage({ type: 'EQUITY_RESULT', id: msg.id, equities, memory: memory() });
      } else {
        throw new Error(`Unsupported equity worker operation: ${String(msg?.type)}`);
      }
    } catch (e: any) {
      port.postMessage({
        type: 'ERROR',
        id: msg?.id,
        error: String(e?.message ?? e),
        memory: memory(),
      });
    }
  });
}

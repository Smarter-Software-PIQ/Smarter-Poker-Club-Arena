/**
 * LAW (PLO lead-25 worker succ27, 2026-12-24): holdemTournamentAllInCallIsPricedOnPrizeAndOverCalls and
 * holdemTournamentColdCallPricesThePlayersBehind have ONE owner per decision, on EVERY seed, on every decision of a
 * replay set: where the prize price prices the decision on that seed, both on = the prize price alone; elsewhere both
 * on = the chip price with the players behind alone.
 *
 * Why it exists: coldcall24's grade (2026-12-24) recorded "B11 THE PAIR: 6 violations of 54,461". All six are
 * decisions the first-caller table draws (call on one seed, fold on another). Its reader took the owner from the LAST
 * seed's note and compared the answers summed over three seeds. Replayed one seed at a time, 0 of the 18 are broken.
 * The engine's hand-off was right; the reading was wrong. This law reads the pair the right way, on recorded real
 * tournament decisions as well as on built ones, and holds the wrong reading up as the defect it was.
 */
// The production switch snapshot is read through productionDecideOpts, where no scanner sees it: a change to it runs this test.
// @reads-docs: docs/horse-option-switch-state.json
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  HorseLogic,
  allInCallPrizeOfLastDecision,
  coldCallBehindOfLastDecision,
} from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import { seedFastRandom } from './HorseEval.js';
import { seedHorseBetSizeRandom } from './horsePublicBetSize.js';
import { seedHorseTimingRandom } from './horsePublicActionTime.js';
import { drainFires, enableBrainTelemetry } from './BrainTelemetry.js';
import {
  NO_BOUNTY,
  buildSpot,
  repositoryPayoutLadder,
  uid,
  type SpotSpec,
} from './AShortStackJamPricesThePayJump.test-support.js';
import { productionDecideOpts } from './HorseHoldemTournamentRaiseDefence.spots.js';
import {
  pairViolationsPerSeed,
  type PairAnswer,
  type PairSeedRow,
} from '../testing/optionPairPerSeed.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const REAL_NODES = join(HERE, '..', '..', '..', 'scripts', 'ops', 'horse-flag-off-real-nodes');
const COLD = 'holdemTournamentColdCallPricesThePlayersBehind';
const PRIZE = 'holdemTournamentAllInCallIsPricedOnPrizeAndOverCalls';
const SEEDS = [1, 7, 42] as const;
const FIXED_NOW_MS = Date.UTC(2026, 11, 24, 12);
const STYLE = JSON.parse(
  readFileSync(join(HERE, 'ABountyOnlyEventKeepsTheReferenceAction.fixture.json'), 'utf8')
) as { style: unknown; mods: unknown };

let BASE: Record<string, unknown> = {};
beforeAll(async () => {
  enableBrainTelemetry();
  BASE = {
    ...(await productionDecideOpts()),
    telemetry: true,
    observeMind: false,
    decisionTimeMs: FIXED_NOW_MS,
    [COLD]: false,
    [PRIZE]: false,
  };
});

interface State {
  player: unknown;
  gs: unknown;
  style: unknown;
  mods: unknown;
}
interface ArmRun {
  answer: PairAnswer;
  prizePriced: boolean;
  coldChanged: boolean;
  coldOwned: boolean;
}
function decide(st: State, opts: Record<string, unknown>, seed: number): ArmRun {
  const s = structuredClone(st);
  HorseMind.reset();
  seedFastRandom(seed);
  seedHorseBetSizeRandom(seed ^ 0x5bd1e995);
  seedHorseTimingRandom(seed ^ 0x9e3779b9);
  drainFires();
  const d = HorseLogic.decide(
    s.player as never,
    s.gs as never,
    s.style as never,
    s.mods as never,
    { ...BASE, ...opts } as never
  ) as { action: string; amount?: number };
  const cold = opts[COLD] === true ? coldCallBehindOfLastDecision() : null;
  const prize = opts[PRIZE] === true ? allInCallPrizeOfLastDecision() : null;
  return {
    answer: [d.action, d.amount ?? null],
    prizePriced: prize?.status === 'priced',
    coldChanged: cold?.changed === true,
    coldOwned: cold?.owned === true,
  };
}
interface Read {
  rows: PairSeedRow[];
  owned: number;
  coldFolds: number;
  /** what both on would answer if the chip price never stood aside: the hand-off removed */
  noHandOff: PairSeedRow[];
}
function readPair(st: State): Read {
  const rows: PairSeedRow[] = [];
  const noHandOff: PairSeedRow[] = [];
  let owned = 0;
  let coldFolds = 0;
  for (const seed of SEEDS) {
    const then = decide(st, { [COLD]: true }, seed);
    const first = decide(st, { [PRIZE]: true }, seed);
    const both = decide(st, { [COLD]: true, [PRIZE]: true }, seed);
    const row = {
      seed,
      first: first.answer,
      then: then.answer,
      both: both.answer,
      firstPrices: first.prizePriced,
    };
    rows.push(row);
    if (both.coldOwned) owned++;
    if (then.coldChanged) coldFolds++;
    noHandOff.push({ ...row, both: then.coldChanged ? then.answer : both.answer });
  }
  return { rows, owned, coldFolds, noHandOff };
}

function realStates(): State[] {
  const out: State[] = [];
  for (const f of readdirSync(REAL_NODES)
    .filter((n) => /^states-journal_[a-z0-9_]+\.ndjson\.gz$/.test(n))
    .sort())
    for (const line of gunzipSync(readFileSync(join(REAL_NODES, f)))
      .toString('utf8')
      .split('\n')) {
      if (!line.trim()) continue;
      const st = JSON.parse(line) as State & { gs: { gameVariant: string; stage: string } };
      if (st.gs.gameVariant === 'nlh' && st.gs.stage === 'preflop') out.push(st);
    }
  return out;
}

const TABLE: Record<number, number> = {
  1: 74_000,
  2: 69_000,
  3: 310_000,
  4: 126_000,
  5: 124_000,
  6: 48_000,
  7: 90_000,
  8: 90_000,
  9: 160_000,
};
/**
 * Seat 6 (8 bb) is first in, all in; the Horse is on the button with both blinds behind. Near the money, far from it with
 * entry open, or far from it with entry closed (there the prize price prices the call and keeps calls the chip price gives up).
 */
function built(hand: string, near: boolean, extra: Record<string, unknown> = {}): State {
  const byUser: Record<string, number> = {};
  for (const [s, v] of Object.entries(TABLE)) byUser[uid(Number(s))] = v;
  const tournament = {
    ...NO_BOUNTY,
    satellite: false,
    playersLeft: near ? 14 : 100,
    spotsPaid: 13,
    inMoney: false,
    finalTable: false,
    nearBubble: near,
    lateRegistrationOpen: !near,
    reentryOpen: !near,
    rebuyOpen: false,
    payoutPct: repositoryPayoutLadder(100),
    stacks: near
      ? [...Object.values(TABLE), 900_000, 30_000, 25_000, 41_000, 22_000]
      : [...Object.values(TABLE), ...Array.from({ length: 91 }, (_, i) => 40_000 + 1_000 * i)],
    stackByUser: byUser,
    contextStatus: 'complete',
    ...extra,
  };
  const { gs, hero } = buildSpot({
    stacks: TABLE,
    hero: 7,
    hand,
    jammer: 6,
    tournament,
  } as SpotSpec);
  return { player: hero, gs, style: STYLE.style, mods: STYLE.mods };
}
const HANDS = [
  'AA',
  'QQ',
  '88',
  '55',
  '33',
  'AKo',
  'AJo',
  'ATs',
  'A9o',
  'A7s',
  'A5o',
  'A2o',
  'KQs',
  'KJo',
  'KTs',
  'K9o',
  'QJs',
  'QTo',
  'JTs',
  'T9s',
  '72o',
  'A6o',
  'K8s',
  'QJo',
  '22',
];
const ENTRY_CLOSED_FAR = { playersLeft: 60, lateRegistrationOpen: false, reentryOpen: false };

/** The retired reading: answers summed over the seeds, the owner taken from the LAST seed's note. */
function brokenByOneSeedsNote(rows: readonly PairSeedRow[]): boolean {
  const tally = (pick: (r: PairSeedRow) => PairAnswer) =>
    rows
      .map((r) => pick(r)[0])
      .sort()
      .join(',');
  const owns = rows[rows.length - 1]!.firstPrices;
  return tally((r) => r.both) !== tally((r) => (owns ? r.first : r.then));
}

describe('LAW: the prize price and the chip price with the players behind have one owner per decision, on every seed', () => {
  it('the six decisions the 2026-12-24 grade called violations are right on every seed; only the one-note reading breaks them', () => {
    const six = JSON.parse(
      readFileSync(
        join(HERE, 'aHoldemTournamentAllInCallPairHasOneOwnerPerSeed.fixture.json'),
        'utf8'
      )
    ) as { decision: string; rows: PairSeedRow[] }[];
    expect(six).toHaveLength(6);
    for (const d of six) {
      expect(d.rows.map((r) => r.seed)).toEqual([1, 7, 42]);
      // the table drew both answers over the seeds, and the last seed's note is not the note of the other seeds
      expect(new Set(d.rows.map((r) => r.firstPrices)).size, d.decision).toBe(2);
      expect(brokenByOneSeedsNote(d.rows), d.decision).toBe(true);
      expect(pairViolationsPerSeed(d.rows), d.decision).toEqual([]);
    }
  });

  it('a pair really broken on one seed is reported, and a seed given twice is refused', () => {
    const ok: PairSeedRow = {
      seed: 1,
      first: ['call', null],
      then: ['fold', null],
      both: ['call', null],
      firstPrices: true,
    };
    expect(pairViolationsPerSeed([ok])).toEqual([]);
    expect(pairViolationsPerSeed([{ ...ok, both: ['fold', null] }])).toHaveLength(1);
    expect(pairViolationsPerSeed([{ ...ok, firstPrices: false }])).toHaveLength(1);
    expect(
      pairViolationsPerSeed([
        { ...ok, both: ['raise', 4] },
        { ...ok, seed: 7 },
      ])
    ).toHaveLength(1);
    expect(() => pairViolationsPerSeed([ok, ok])).toThrow(/twice/);
  });

  it('every recorded real tournament decision and every built first call: 0 seeds where both on is not its owner', () => {
    const real = realStates();
    expect(real.length).toBeGreaterThanOrEqual(1500);
    const states = [
      ...real,
      ...HANDS.flatMap((h) => [built(h, true), built(h, false), built(h, false, ENTRY_CLOSED_FAR)]),
    ];
    let seeds = 0;
    let prizePriced = 0;
    let owned = 0;
    let coldFolds = 0;
    let mixed = 0;
    let withoutHandOff = 0;
    const broken: string[] = [];
    states.forEach((st, i) => {
      const r = readPair(st);
      seeds += r.rows.length;
      prizePriced += r.rows.filter((x) => x.firstPrices).length;
      owned += r.owned;
      coldFolds += r.coldFolds;
      if (new Set(r.rows.map((x) => x.firstPrices)).size > 1) mixed++;
      for (const v of pairViolationsPerSeed(r.rows))
        broken.push(
          `state ${i} seed ${v.seed}: both ${v.both} first ${v.first} then ${v.then} priced ${v.firstPrices}`
        );
      withoutHandOff += pairViolationsPerSeed(r.noHandOff).length;
    });
    console.info(
      `pair per seed: ${states.length} decisions (${real.length} recorded), ${seeds} seeds, prize priced ${prizePriced}, chip price folded ${coldFolds}, stood aside ${owned}, decisions whose owner differs by seed ${mixed}, broken without the hand-off ${withoutHandOff}`
    );
    expect(broken).toEqual([]);
    // not vacuous: the prize price owned decisions, the chip price folded some of its own, and it stood aside for some
    expect(seeds).toBe(states.length * SEEDS.length);
    expect(prizePriced).toBeGreaterThan(0);
    expect(coldFolds).toBeGreaterThan(0);
    expect(owned).toBeGreaterThan(0);
    // the law bites: with the hand-off taken out (the chip price's fold kept where the prize price owns) it fails
    expect(withoutHandOff).toBeGreaterThan(0);
  }, 600_000);
});

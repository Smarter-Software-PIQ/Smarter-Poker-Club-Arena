/**
 * LAW (memread28, PLO/NLH lane lead-25, 2026-12-24): holdemThinViewBandReadsThePlatformRecord, bars P0 and P4 to P8 of
 * plo-lead16-01BNteGa/memread28/BARS-PLATFORM-BAND.md
 * (sha256 213cc5c34c75b72c6fcfc594577d6c0c5759f3438382ad3ff8f3880aaa130048).
 *
 * Why: Horses must remember the players they meet. The band read (HorseMind.bandFor) took an opponent's raise rate and
 * VPIP from the deciding Horse's own row, and only when that row held 8 hands; at a new table or a new event it read
 * nothing, while the platform's shared row of that game and format held him. Behind the option, a thin own row reads
 * that row through the shared opponent read. Root cause:
 * docs/horse-root-causes.d/a-decision-read-a-thinner-record-than-the-platform-held.md.
 *
 *  A. THE READ: under 8 own hands and 8+ on the platform row, the two rates are the row's, shrunk to the population at
 *     the declared strength; never with 8+ own hands, never under 8 on the platform, never another game or format.
 *  B. THE BAND: with the option on a thin own row moves the band exactly as the live rule moves it at those rates; with
 *     the option off, or absent, nothing moves (the law fails on the code before the option: A and B need it).
 *  C. ONE OWNER PER READ: an own row of 8+ hands answers alone, whichever view it is (the exact view, the one memory,
 *     a floor window), and the receipt says which decisions the platform row answered.
 *  D. EVERY OPPONENT ALIKE: the same rows give the same read for any user id; no source line names a kind of player,
 *     a card, a clock or a random draw.
 *  P8. THE RECORD: a decision whose band read came from the platform row carries the rule receipt, a decision with the
 *     option off never does, and a read asked many times writes its route-trail label once.
 *  E. DECISIONS AND COST: whole decisions change only with the option on, and cost at most 1.10 times the same
 *     decisions off; a 20+ bb stack calls an all-in under 3 bb in both states.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  enableBrainTelemetry,
  noteDecisionSource,
  withDecisionFireScope,
} from '../BrainTelemetry.js';
import { HorseLogic } from '../HorseLogic.js';
import { HorseMind } from '../HorseMind.js';
import { seedFastRandom } from '../HorseEval.js';
import { loadHoldemFlopFirstBetNodes } from '../HorseHoldemFlopFirstBetIsPriced.test-support.js';
import { freshExploitCounters } from '../HorseOpponentExploit.js';
import { measureRelativeCost } from '../../testing/relativeCost.js';
import {
  SETTLE_NEAR_LIMIT,
  settledCostLine,
  unsettledCostMessage,
} from '../../testing/settledCost.js';
import {
  pairViolationsPerSeed,
  type PairAnswer,
  type PairSeedRow,
} from '../../testing/optionPairPerSeed.js';
import { OOP_OPENER_ID, oopAsk, oopDeal } from '../HorseOopReraiseRangeHolds.test-support.js';
import { OPPONENT_KNOWLEDGE_STATS } from './OpponentKnowledge.js';
import {
  THIN_VIEW_BAND_MIN_HANDS,
  THIN_VIEW_BAND_PRIORS,
  thinViewBandRead,
} from './thinViewBandRead.js';
import { armThinViewBandRead, takeThinViewBandRead } from './thinViewBandReadReceipt.js';

const OPT = 'holdemThinViewBandReadsThePlatformRecord';
const HERE = __dirname;
const REPO = resolve(HERE, '..', '..', '..', '..');
const A = '7b000001-0000-4000-8000-000000000001';
const B = '7b000002-0000-4000-8000-000000000002';
const TABLE = { version: 1, speed: 'table', ante: 'none' } as const;

/** A platform row: `hands` decayed hands with the given VPIP and raise shares, in one game, format and size. */
function row(
  user: string,
  variant: string,
  mode: 'cash' | 'tournament',
  size: 'full' | 'short',
  hands: number,
  vpip: number,
  pfr: number,
  long?: number
): Record<string, unknown> {
  return {
    user_id: user,
    variant,
    mode,
    size,
    observed_hands: 400,
    initialized: true,
    public_memory_domain: TABLE,
    counters: {
      ...freshExploitCounters(),
      hands,
      vpip: vpip * hands,
      pfr: pfr * hands,
      rfiOpp: hands,
      rfi: pfr * hands,
    },
    ...(long === undefined
      ? {}
      : { long_counters: { lHands: long, lVpip: vpip * long, lPfr: pfr * long } }),
  };
}

const openLine = (user: string) =>
  [
    { seat: 2, userId: 'sb', action: 'sb', amount: 1, timestamp: 1, stage: 'preflop' },
    { seat: 3, userId: 'bb', action: 'bb', amount: 2, timestamp: 2, stage: 'preflop' },
    { seat: 5, userId: user, action: 'raise', amount: 6, timestamp: 3, stage: 'preflop' },
  ] as never;
const callLine = (user: string) =>
  [
    { seat: 2, userId: 'sb', action: 'sb', amount: 1, timestamp: 1, stage: 'preflop' },
    { seat: 3, userId: 'bb', action: 'bb', amount: 2, timestamp: 2, stage: 'preflop' },
    { seat: 4, userId: 'x', action: 'raise', amount: 6, timestamp: 3, stage: 'preflop' },
    { seat: 5, userId: user, action: 'call', amount: 6, timestamp: 4, stage: 'preflop' },
  ] as never;

/** The band of `user` on a line, with the given rows in memory and the option on or off, and the receipt mark. */
function band(
  rows: readonly Record<string, unknown>[],
  user: string,
  line: 'open' | 'call',
  on: boolean | undefined,
  o: {
    mode?: 'cash' | 'tournament';
    variant?: string;
    scope?: string;
    ownHands?: number;
    oneRecord?: boolean;
  } = {}
): { band: [number, number] | null; mark: { read: boolean; moved: boolean } | null } {
  HorseMind.reset();
  if (rows.length) HorseMind.importDurableOpponentProfiles(rows as never);
  const scope = (o.scope ?? 'holdem:full') as never;
  // the deciding Horse's own row: hands it watched him fold before the flop
  for (let i = 0; i < (o.ownHands ?? 0); i++)
    HorseMind.observe(
      [
        {
          seat: 4,
          userId: 'y',
          action: 'raise',
          amount: 6,
          timestamp: 1000 + i * 10,
          stage: 'preflop',
        },
        {
          seat: 5,
          userId: user,
          action: 'fold',
          amount: 0,
          timestamp: 1001 + i * 10,
          stage: 'preflop',
        },
      ] as never,
      [],
      undefined,
      undefined,
      2
    );
  HorseMind.setDecisionScope(scope, o.variant ?? 'nlh', o.mode ?? 'cash');
  HorseMind.setDecisionReadOptions({
    ...(on === true ? { thinViewBandReadsPlatformRecord: true } : {}),
    ...(o.oneRecord ? { opponentRecordIsOnePerPlayer: true } : {}),
  });
  takeThinViewBandRead();
  if (on === true) armThinViewBandRead();
  try {
    const b = HorseMind.bandFor(user, line === 'open' ? openLine(user) : callLine(user), 2);
    return { band: b ? [b[0], b[1]] : null, mark: takeThinViewBandRead() };
  } finally {
    HorseMind.setDecisionScope(null);
  }
}

beforeEach(() => HorseMind.reset());
afterEach(() => {
  takeThinViewBandRead();
  HorseMind.reset();
});

describe('A: the read of a thin own row is the platform row of this game and format, shrunk as declared', () => {
  it('the two rates are (hits + k x population) / (hands + k) at the declared strengths', () => {
    for (const format of ['cash', 'tournament'] as const) {
      const r = thinViewBandRead(A, 'holdem', format, null, { hands: 40, vpip: 30, pfr: 2 })!;
      const kv = OPPONENT_KNOWLEDGE_STATS[`holdem.${format}.vpip`]!.k;
      const kp = OPPONENT_KNOWLEDGE_STATS[`holdem.${format}.preflopRaise`]!.k;
      const prior = THIN_VIEW_BAND_PRIORS[format];
      expect(r.hands).toBe(40);
      expect(r.vpipRate).toBeCloseTo((30 + kv * prior.vpip) / (40 + kv), 12);
      expect(r.pfrRate).toBeCloseTo((2 + kp * prior.preflopRaise) / (40 + kp), 12);
    }
  });

  it('it never answers with 8+ own hands, under 8 platform hands, another game or an unknown format', () => {
    const plat = { hands: 40, vpip: 30, pfr: 2 };
    expect(THIN_VIEW_BAND_MIN_HANDS).toBe(8);
    expect(
      thinViewBandRead(A, 'holdem', 'cash', { hands: 7, vpip: 1, pfr: 0 }, plat)
    ).not.toBeNull();
    expect(thinViewBandRead(A, 'holdem', 'cash', { hands: 8, vpip: 1, pfr: 0 }, plat)).toBeNull();
    expect(
      thinViewBandRead(A, 'holdem', 'cash', null, { hands: 7.99, vpip: 5, pfr: 1 })
    ).toBeNull();
    expect(thinViewBandRead(A, 'holdem', 'cash', null, null)).toBeNull();
    for (const game of ['omaha', 'sixplus', 'plo4', 'plo6', '', null, undefined])
      expect(thinViewBandRead(A, game, 'cash', null, plat), String(game)).toBeNull();
    for (const format of ['spin', 'sng', '', null, undefined])
      expect(thinViewBandRead(A, 'holdem', format, null, plat), String(format)).toBeNull();
    for (const bad of [
      { hands: Number.NaN, vpip: 1, pfr: 1 },
      { hands: 40, vpip: Number.POSITIVE_INFINITY, pfr: 1 },
      { hands: 40, vpip: -1, pfr: 1 },
    ])
      expect(thinViewBandRead(A, 'holdem', 'cash', null, bad)).toBeNull();
  });

  it('a thin own row never outweighs the platform row, and the rates stay inside [0, 1]', () => {
    const plat = { hands: 60, vpip: 60, pfr: 60 };
    const withOwn = thinViewBandRead(A, 'holdem', 'cash', { hands: 6, vpip: 0, pfr: 0 }, plat)!;
    const without = thinViewBandRead(A, 'holdem', 'cash', null, plat)!;
    expect(withOwn).toEqual(without);
    expect(withOwn.vpipRate).toBeLessThanOrEqual(1);
    const over = thinViewBandRead(A, 'holdem', 'cash', null, { hands: 10, vpip: 50, pfr: 50 })!;
    expect(over.vpipRate).toBeLessThanOrEqual(1);
    expect(over.pfrRate).toBeLessThanOrEqual(1);
  });
});

describe('B: the band moves by the live rule at those rates, only with the option on', () => {
  const nit = [row(A, 'nlh', 'cash', 'full', 40, 0.1, 0.02, 80)];
  // loose, yet inside what the exploit read leaves alone (a credible outlier's calling width is that read's own)
  const loose = [row(A, 'nlh', 'cash', 'full', 10, 0.6, 0.15, 10)];

  it('a thin own row with a tight platform row: the opening band tightens by 0.12 x min(1, hands / 25)', () => {
    const off = band(nit, A, 'open', false);
    const absent = band(nit, A, 'open', undefined);
    const on = band(nit, A, 'open', true);
    expect(off.band).toEqual(absent.band);
    expect(off.mark).toBeNull();
    expect(on.mark).toEqual({ read: true, moved: true });
    expect(on.band![0]).toBeGreaterThan(off.band![0]);
  });

  it('a loose platform row widens the calling band; a tight one narrows it; a middling one moves nothing', () => {
    const offLoose = band(loose, A, 'call', false);
    const onLoose = band(loose, A, 'call', true);
    expect(onLoose.band![0]).toBeLessThan(offLoose.band![0]);
    const offTight = band(nit, A, 'call', false);
    const onTight = band(nit, A, 'call', true);
    expect(onTight.band![0]).toBeGreaterThan(offTight.band![0]);
    const middling = [row(A, 'nlh', 'cash', 'full', 40, 0.3, 0.2, 80)];
    const offMid = band(middling, A, 'call', false);
    const onMid = band(middling, A, 'call', true);
    expect(onMid.band).toEqual(offMid.band);
    expect(onMid.mark).toEqual({ read: true, moved: false });
  });

  it("a credible outlier keeps the exploit read's own calling width: that read owns the band there, on and off", () => {
    const veryLoose = [row(A, 'nlh', 'cash', 'full', 40, 0.9, 0.15, 80)];
    const off = band(veryLoose, A, 'call', false);
    const on = band(veryLoose, A, 'call', true);
    expect(on.band).toEqual(off.band);
  });

  it('no platform row, or one under 8 hands: the band is the same on and off and no receipt is marked', () => {
    for (const rows of [[], [row(A, 'nlh', 'cash', 'full', 5, 0.1, 0.02, 6)]]) {
      const off = band(rows, A, 'open', false);
      const on = band(rows, A, 'open', true);
      expect(on.band).toEqual(off.band);
      expect(on.mark).toEqual({ read: false, moved: false });
    }
  });

  it('the wider of the 120-hand and the 30-hand window is read', () => {
    const longWide = band([row(A, 'nlh', 'cash', 'full', 6, 0.1, 0.02, 60)], A, 'open', true);
    expect(longWide.mark).toEqual({ read: true, moved: true });
    const shortOnly = band([row(A, 'nlh', 'cash', 'full', 40, 0.1, 0.02)], A, 'open', true);
    expect(shortOnly.mark).toEqual({ read: true, moved: true });
  });
});

describe('C: one owner per read, never another game or format', () => {
  const nit = [row(A, 'nlh', 'cash', 'full', 40, 0.1, 0.02, 80)];

  it('an own row of 8+ hands answers alone: the platform row is not read and the band is the same on and off', () => {
    const off = band(nit, A, 'open', false, { ownHands: 9 });
    const on = band(nit, A, 'open', true, { ownHands: 9 });
    expect(on.band).toEqual(off.band);
    expect(on.mark).toEqual({ read: false, moved: false });
    // under the gate the platform row answers
    expect(band(nit, A, 'open', true, { ownHands: 7 }).mark).toEqual({ read: true, moved: true });
  });

  it('a row of the other format, of another game, or the one-record blend is never read', () => {
    const trnOnly = [row(A, 'nlh', 'tournament', 'full', 40, 0.1, 0.02, 80)];
    const cash = band(trnOnly, A, 'open', true, { mode: 'cash' });
    expect(cash.mark).toEqual({ read: false, moved: false });
    expect(band(trnOnly, A, 'open', true, { mode: 'tournament' }).mark).toEqual({
      read: true,
      moved: true,
    });
    expect(band(nit, A, 'open', true, { mode: 'tournament' }).mark).toEqual({
      read: false,
      moved: false,
    });
    const plo = [row(A, 'plo4', 'cash', 'full', 40, 0.1, 0.02, 80)];
    expect(band(plo, A, 'open', true).mark).toEqual({ read: false, moved: false });
    const omaha = band(plo, A, 'open', true, { variant: 'plo4', scope: 'omaha:full' });
    expect(omaha.mark).toEqual({ read: false, moved: false });
    expect(omaha.band).toEqual(
      band(plo, A, 'open', false, { variant: 'plo4', scope: 'omaha:full' }).band
    );
    expect(band(nit, A, 'open', true, { oneRecord: true }).mark).toEqual({
      read: false,
      moved: false,
    });
  });

  it('P5, per seed: with a floor window laid (either floor option) and any own row, a band read has one source', () => {
    // The memory options change what the own row holds (horseHoldsOneMemoryOfAnOpponent, opponentMemoryCountsEveryHand)
    // or the rate an own row of 8+ hands returns (the two floor-window options). `first` = the memory side alone,
    // `then` = this option alone, `both` = both: the memory side owns the read exactly when the own row holds 8+.
    const M = HorseMind as unknown as {
      entryFloorReads: Map<string, Record<string, number>> | null;
      floorPfrReads: Map<string, { hands: number; pfr: number }> | null;
    };
    const rows: PairSeedRow[] = [];
    let owned = 0;
    for (let seed = 1; seed <= 60; seed++) {
      const ownHands = (seed * 7) % 16;
      const line = seed % 2 ? 'open' : 'call';
      const plat = [
        row(
          A,
          'nlh',
          'cash',
          'full',
          20 + (seed % 30),
          [0.1, 0.3, 0.45][seed % 3]!,
          [0.02, 0.2][seed % 2]!,
          60
        ),
      ];
      const withFloor = (on: boolean, floor: boolean): PairAnswer => {
        HorseMind.reset();
        const run = (): PairAnswer => {
          const b = band(plat, A, line, on, { ownHands }).band!;
          return [String(b[0]), b[1]];
        };
        if (!floor) return run();
        // band() resets the mind first, so the windows are laid by a wrapper around the read itself
        const original = HorseMind.bandFor.bind(HorseMind);
        const spy = vi.spyOn(HorseMind, 'bandFor').mockImplementation((...args) => {
          M.entryFloorReads = new Map([
            [A, { hands: 50, vpip: 45, folds: 1, facedAggr: 20, ctBets: 0, ctProbes: 0 }],
          ]);
          M.floorPfrReads = new Map([[A, { hands: 50, pfr: 30 }]]);
          try {
            return original(...args);
          } finally {
            M.entryFloorReads = null;
            M.floorPfrReads = null;
          }
        });
        try {
          return run();
        } finally {
          spy.mockRestore();
        }
      };
      const firstPrices = ownHands >= 8;
      if (firstPrices) owned++;
      rows.push({
        seed,
        first: withFloor(false, true),
        then: withFloor(true, false),
        both: withFloor(true, true),
        firstPrices,
      });
    }
    expect(owned).toBeGreaterThan(10);
    expect(rows.length - owned).toBeGreaterThan(10);
    expect(pairViolationsPerSeed(rows)).toEqual([]);
    // and the two sides are not the same answer everywhere (the pair is a real one)
    expect(rows.some((r) => r.first[0] !== r.then[0])).toBe(true);
  });

  it('the consumer is declared and HorseMind reaches the platform row only under the own-row gate', () => {
    const decl = JSON.parse(readFileSync(join(HERE, 'consumers.d', `${OPT}.json`), 'utf8')) as {
      option: string;
      stats: string[];
      files: string[];
    };
    expect(decl.option).toBe(OPT);
    expect(decl.stats.sort()).toEqual([
      'holdem.cash.preflopRaise',
      'holdem.cash.vpip',
      'holdem.tournament.preflopRaise',
      'holdem.tournament.vpip',
    ]);
    for (const f of decl.files) expect(existsSync(join(REPO, f)), f).toBe(true);
    const mind = readFileSync(join(HERE, '..', 'HorseMind.ts'), 'utf8');
    const calls = mind.split('this.thinViewBandReadOf(').length - 1;
    expect(calls).toBe(1);
    const at = mind.indexOf('this.thinViewBandReadOf(');
    const before = mind.slice(mind.lastIndexOf('} else if (s && s.hands >= 8) {', at), at);
    expect(before).toContain(
      '} else if (this.decisionReadOptions.thinViewBandReadsPlatformRecord === true) {'
    );
    const logic = readFileSync(join(HERE, '..', 'HorseLogic.ts'), 'utf8');
    expect(logic).toContain(`opts.${OPT} === true &&`);
    expect(logic.split('thinViewBandReadsPlatformRecord: true').length - 1).toBe(1);
  });
});

describe('P8: the receipt and the route trail', () => {
  it('a read asked many times in one decision writes each label once and leaves room for the later sources', () => {
    enableBrainTelemetry();
    const { tournamentNote } = withDecisionFireScope(() => {
      for (let i = 0; i < 40; i++)
        thinViewBandRead(A, 'holdem', 'cash', null, { hands: 40, vpip: 30, pfr: 2 });
      thinViewBandRead(B, 'holdem', 'cash', null, { hands: 90, vpip: 10, pfr: 1 });
      noteDecisionSource('a_later_source');
    });
    expect(tournamentNote.sources).toEqual([
      'kn:holdem.cash.vpip:lifetime.row',
      'kn:holdem.cash.preflopRaise:lifetime.row',
      'a_later_source',
    ]);
  });
});

describe('D: every opponent alike; public counts only', () => {
  it('the same rows give the same read and the same band for any user id', () => {
    const plat = { hands: 33, vpip: 21, pfr: 9 };
    expect(thinViewBandRead(A, 'holdem', 'cash', null, plat)).toEqual(
      thinViewBandRead(B, 'holdem', 'cash', null, plat)
    );
    const a = band([row(A, 'nlh', 'cash', 'full', 40, 0.1, 0.02, 80)], A, 'open', true);
    const b = band([row(B, 'nlh', 'cash', 'full', 40, 0.1, 0.02, 80)], B, 'open', true);
    expect(a).toEqual(b);
  });

  it('the consumer names no kind of player, no card, no clock and no random draw', () => {
    for (const f of ['thinViewBandRead.ts', 'thinViewBandReadReceipt.ts']) {
      const code = readFileSync(join(HERE, f), 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/\/\/.*$/gm, '');
      expect(code, f).not.toMatch(/is_?horse|isHuman|is_?human|is_?bot|\bhuman\b|\bperson\b/i);
      expect(code, f).not.toMatch(/created_?at|account|\bnew\s+player|signup/i);
      expect(code, f).not.toMatch(/\bcards?\b|\bhole\b|\bshown\b|\bmuck/i);
      expect(code, f).not.toMatch(/Date\.now|Math\.random|performance\.now|setTimeout|await\b/);
    }
    const code = readFileSync(join(HERE, 'thinViewBandRead.ts'), 'utf8');
    expect(code).toMatch(
      /readonly hands: number;\s+readonly vpip: number;\s+readonly pfr: number;/
    );
  });
});

describe('E: whole decisions and their cost', () => {
  const FIX = JSON.parse(
    readFileSync(new URL('../HorseOopReraiseRangeHolds.fixture.json', import.meta.url), 'utf8')
  ) as { opts: Record<string, unknown> };
  const base = { ...FIX.opts, telemetry: false, observeMind: false };
  // a tight opener on the platform: 44 hands (90 in the long window), VPIP 10%, raises 3%
  const tight = (['full', 'short'] as const).map((size) =>
    row(OOP_OPENER_ID, 'nlh', 'cash', size, 44, 0.1, 0.03, 90)
  );
  const spot = (i: number) => ({
    spec: {
      game: 'nlh' as const,
      pos: (['bb_co', 'bb_btn', 'sb_btn', 'bb_utg'] as const)[i % 4]!,
      depthBB: [100, 300, 60][i % 3]!,
      hole: oopDeal('nlh', i),
      threeTo: null,
    },
    seed: 4000 + i,
  });

  it('preflop spots: off, absent and no platform row decide the same; on is the same each time', () => {
    for (let i = 0; i < 48; i++) {
      const s = spot(i);
      const absent = oopAsk(s.spec as never, base, tight, s.seed);
      const off = oopAsk(s.spec as never, { ...base, [OPT]: false }, tight, s.seed);
      expect([off.kind, off.amount]).toEqual([absent.kind, absent.amount]);
      const on = oopAsk(s.spec as never, { ...base, [OPT]: true }, tight, s.seed);
      const again = oopAsk(s.spec as never, { ...base, [OPT]: true }, tight, s.seed);
      expect([again.kind, again.amount]).toEqual([on.kind, on.amount]);
      const none = oopAsk(s.spec as never, base, [], s.seed);
      const noneOn = oopAsk(s.spec as never, { ...base, [OPT]: true }, [], s.seed);
      expect([noneOn.kind, noneOn.amount]).toEqual([none.kind, none.amount]);
    }
  }, 600_000);

  it('real flop, turn and river nodes: the option reaches whole decisions, only when on and only with a platform row', () => {
    // the fixture names players by seat (p1..p9); a platform row needs a user id
    const uid = (seat: string): string => `7c0000${seat}0-0000-4000-8000-00000000000${seat}`;
    const nodes = loadHoldemFlopFirstBetNodes().map(
      (n) =>
        JSON.parse(
          JSON.stringify(n).replace(/"p([1-9])"/g, (_m, d: string) => `"${uid(d)}"`)
        ) as typeof n
    );
    expect(nodes.length).toBeGreaterThan(20);
    const MODS = { tightness: 1, aggression: 1, bluffFreq: 1, sizingMultiplier: 1 };
    const decide = (n: (typeof nodes)[number], opts: Record<string, unknown>, rows: boolean) => {
      HorseMind.reset();
      const folded = new Set(
        (n.gs.actionHistory as { userId: string; action: string }[])
          .filter((x) => x.action === 'fold')
          .map((x) => x.userId)
      );
      const others = (n.gs.players as { user_id: string }[])
        .map((p) => p.user_id)
        .filter((u) => u !== n.player.user_id && !folded.has(u));
      if (rows)
        HorseMind.importDurableOpponentProfiles(
          others
            .slice(0, 5)
            .flatMap((u) =>
              (['full', 'short'] as const).map((size) =>
                row(u, 'nlh', 'cash', size, 44, 0.1, 0.03, 90)
              )
            ) as never
        );
      seedFastRandom(20261224);
      const d = HorseLogic.decide(
        structuredClone(n.player),
        structuredClone(n.gs),
        'grinder' as never,
        MODS as never,
        { ...opts, decisionTimeMs: 1795501563479 } as never
      ) as { action: string; amount?: number };
      return `${d.action}:${d.amount ?? ''}`;
    };
    const receiptsOf = (n: (typeof nodes)[number], on: boolean): string[] => {
      enableBrainTelemetry();
      return withDecisionFireScope(() =>
        decide(n, { ...base, telemetry: true, ...(on ? { [OPT]: true } : {}) }, true)
      ).ruleReceipts.map((r) => r.receipt);
    };
    let changed = 0;
    let asked = 0;
    let receipted = 0;
    for (const n of nodes) {
      if ((n.gs as { gameMode?: string }).gameMode === 'tournament') continue;
      asked++;
      const absent = decide(n, base, true);
      expect(decide(n, { ...base, [OPT]: false }, true)).toBe(absent);
      const on = decide(n, { ...base, [OPT]: true }, true);
      expect(decide(n, { ...base, [OPT]: true }, true)).toBe(on);
      // P8: the decision record says when the platform row answered a band read, and never with the option off
      const withReceipt = receiptsOf(n, true);
      expect(receiptsOf(n, false).filter((r) => r.startsWith('thin_view_band_read'))).toEqual([]);
      if (withReceipt.includes('thin_view_band_read')) receipted++;
      if (withReceipt.includes('thin_view_band_read_moved'))
        expect(withReceipt).toContain('thin_view_band_read');
      if (on !== absent) {
        changed++;
        expect(withReceipt, 'a changed decision carries the receipt').toContain(
          'thin_view_band_read_moved'
        );
      }
      expect(decide(n, { ...base, [OPT]: true }, false)).toBe(decide(n, base, false));
    }
    console.log(
      `[${OPT}] real postflop nodes whose decision changed against tight platform rows: ${changed} of ${asked}`
    );
    expect(changed).toBeGreaterThan(0);
    expect(receipted).toBeGreaterThanOrEqual(changed);
  }, 900_000);

  it('P4: a 20+ bb stack calls an all-in under 3 bb, option on and off, even against a tight platform row', () => {
    // the opener's raise to 2.5 bb is his whole stack; the Horse in the blinds holds 60 to 300 bb
    const allIn = (gs: Record<string, unknown>): void => {
      const players = gs.players as Array<Record<string, unknown>>;
      const opener = players.find((p) => p.user_id === OOP_OPENER_ID)!;
      opener.stack = 0;
      opener.is_all_in = true;
      const history = gs.actionHistory as Array<Record<string, unknown>>;
      for (const a of history)
        if (a.userId === OOP_OPENER_ID && a.action === 'raise') a.action = 'all_in';
      gs.legalActions = ['fold', 'call'];
      gs.minRaiseTo = null;
      gs.maxRaiseTo = null;
    };
    let asked = 0;
    let closing = 0;
    for (let i = 0; i < 60; i++) {
      const s = spot(i);
      if (s.spec.depthBB < 20) continue;
      asked++;
      const off = oopAsk(s.spec as never, base, tight, s.seed, OOP_OPENER_ID, allIn);
      const on = oopAsk(
        s.spec as never,
        { ...base, [OPT]: true },
        tight,
        s.seed,
        OOP_OPENER_ID,
        allIn
      );
      // closing the action from the big blind: always a call; anywhere: the option never turns the call into a fold
      if (s.spec.pos.startsWith('bb_')) {
        closing++;
        expect(off.kind, `off ${i}`).toBe('call');
      }
      if (off.kind === 'call') expect(on.kind, `on ${i}`).toBe('call');
    }
    expect(asked).toBe(60);
    expect(closing).toBe(45);
  }, 600_000);

  it('P7: 24 decisions with the option on cost at most 1.10 times the same decisions off', () => {
    const spots = Array.from({ length: 24 }, (_, i) => spot(i));
    const ON = { ...base, [OPT]: true };
    const cost = measureRelativeCost(
      () => {
        for (const s of spots) oopAsk(s.spec as never, ON, tight, s.seed);
      },
      () => {
        for (const s of spots) oopAsk(s.spec as never, base, tight, s.seed);
      },
      { warmupRounds: 3, rounds: 15, settle: SETTLE_NEAR_LIMIT }
    );
    console.log(
      `[${OPT}] cost of 24 decisions: on ${cost.subjectMs.toFixed(1)} ms, off ${cost.referenceMs.toFixed(1)} ms, ratio ${cost.ratio.toFixed(3)}`
    );
    console.info(settledCostLine('holdemThinViewBandReadsThePlatformRecord', cost));
    expect(cost.settled, unsettledCostMessage(cost)).toBe(true);
    expect(cost.ratio).toBeLessThanOrEqual(1.1);
    // and a real cost fails it: a quarter of the option-off decisions made once more on the option's side
    const more = measureRelativeCost(
      () => {
        for (const s of spots) oopAsk(s.spec as never, ON, tight, s.seed);
        for (const s of spots.slice(0, 6)) oopAsk(s.spec as never, base, tight, s.seed);
      },
      () => {
        for (const s of spots) oopAsk(s.spec as never, base, tight, s.seed);
      },
      { warmupRounds: 3, rounds: 15, settle: SETTLE_NEAR_LIMIT }
    );
    console.info(settledCostLine('holdemThinViewBandReadsThePlatformRecord, added cost', more));
    expect(more.settled, unsettledCostMessage(more)).toBe(true);
    expect(more.ratio).toBeGreaterThan(1.1);
  }, 600_000);
});

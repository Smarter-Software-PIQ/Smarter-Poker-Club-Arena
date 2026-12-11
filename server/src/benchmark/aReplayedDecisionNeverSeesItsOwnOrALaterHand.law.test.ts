/**
 * LAW: a replayed decision's bet-read record holds exactly the hands that settled strictly before it, never its own
 * hand and never a later one, each learned at its own time in settled order (horse-memory-replay.ts
 * --betread-hand-asof; record: docs/horse-root-causes.d/replay-betread-learns-whole-days-two-days-late.md).
 *
 * The default rule (a whole UTC day learned two days after it) is kept for identity and is shown here to lag: the
 * record a decision reads under it misses every hand of the last 24-48 h.
 */
import { describe, expect, it } from 'vitest';
import KK from '../engine/horseComplaints/kk-three-bettor-folds-to-a-4-bet.fixture.json';
import type { ComplaintAction, ExtractedHand } from '../engine/HorseComplaintReplay.js';
import {
  omahaBetReadCloneStore,
  omahaBetReadLearn,
  omahaBetReadNewStore,
  omahaBetReadReset,
  omahaBetReadUseStore,
} from '../engine/HorseOmahaBetRead.js';
import { AsOfOpponentMemory } from './ReplayOpponentMemory.js';
import {
  AsOfBetRead,
  memoryModeOf,
  productionBetReadHandOf,
  replayJob,
  type PeopleExportDay,
  type PeopleExportHand,
} from './MemoryOnRealNodeReplay.js';

const MIN = 60_000;
const DAY = 86_400_000;
const D0 = Date.parse('2026-11-20T00:00:00Z');
const uuid = (i: number) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`;

/** PLO5, public actions only: person `who` bets the flop `size` and gives up (k even) or is called down and shows (k odd). */
function hand(i: number, who: string, size: number): PeopleExportHand {
  const shows = i % 2 === 1;
  const end = shows
    ? [{ seat: 1, action: 'call', amount: 7, stage: 'river', pot: 17, toCall: 7 }]
    : [{ seat: 1, action: 'fold', amount: 0, stage: 'river', pot: 17, toCall: 7 }];
  return {
    id: uuid(i),
    gv: 'plo5',
    cc: ['Ah', '7d', '2c', 'Ks', '9h'],
    players: [
      { seat: 1, userId: who },
      { seat: 2, userId: 'horse-b' },
    ],
    shown: shows ? { [who]: ['As', 'Ad', '4c', '5c', '6h'] } : {},
    actions: [
      { seat: 1, action: 'sb', amount: 1, stage: 'preflop', origin: 'forced' },
      { seat: 2, action: 'bb', amount: 2, stage: 'preflop', origin: 'forced' },
      { seat: 1, action: 'call', amount: 2, stage: 'preflop' },
      { seat: 2, action: 'check', amount: 0, stage: 'preflop' },
      { seat: 2, action: 'check', amount: 0, stage: 'flop', pot: 4, toCall: 0 },
      { seat: 1, action: 'bet', amount: size, stage: 'flop', pot: 4, toCall: 0 },
      { seat: 2, action: 'call', amount: size, stage: 'flop', pot: 4 + size, toCall: size },
      { seat: 2, action: 'check', amount: 0, stage: 'turn', pot: 4 + 2 * size, toCall: 0 },
      { seat: 1, action: 'check', amount: 0, stage: 'turn', pot: 4 + 2 * size, toCall: 0 },
      { seat: 2, action: 'bet', amount: 7, stage: 'river', pot: 10, toCall: 0 },
      ...end,
    ],
  };
}

/** 60 hands over three days (one every ~70 minutes, two players, three sizes), grouped into UTC export days. */
const HANDS = Array.from({ length: 60 }, (_, i) => ({
  h: hand(1000 + i, i % 3 === 0 ? 'person-c' : 'person-a', [1, 3, 4][i % 3]!),
  atMs: D0 + 6 * 60 * MIN + i * 70 * MIN + (i % 7) * 1000,
}));
const TIMES = new Map(HANDS.map((x) => [x.h.id, x.atMs]));
const DAYS: PeopleExportDay[] = [0, 1, 2, 3, 4].map((d) => ({
  dayMs: D0 + d * DAY,
  hands: HANDS.filter((x) => x.atMs >= D0 + d * DAY && x.atMs < D0 + (d + 1) * DAY).map((x) => x.h),
}));

interface StoreState {
  rows: Map<string, unknown>;
  fastRows: Map<string, unknown>;
  mePerson: Set<string>;
  handsSeen: Set<string>;
}
/** A deep copy of the installed learner state (the process-wide record a decision reads). */
function installedRecord(): StoreState {
  const cur = omahaBetReadUseStore(omahaBetReadNewStore());
  const copy = omahaBetReadCloneStore(cur);
  omahaBetReadUseStore(cur);
  return copy as unknown as StoreState;
}
/** The reference: a fresh learner fed, one by one in settled order, every hand settled strictly before `tMs` except
 *  `ownId`, each with its settled time (as production learns a hand at its completion). */
function recordBuiltStrictlyBefore(tMs: number, ownId: string | null): StoreState {
  omahaBetReadReset();
  for (const { h, atMs } of [...HANDS].sort((a, b) => a.atMs - b.atMs))
    if (atMs < tMs && h.id !== ownId)
      omahaBetReadLearn({ ...productionBetReadHandOf(h)!, handTimestampMs: atMs });
  return installedRecord();
}

describe('hand as-of: the record at a node is the record built from hands strictly before it', () => {
  // decisions in time order: two inside an export hand (it settles minutes later), and one in the next hand at the
  // very millisecond that hand settled (a hand settled AT the decision is not before it: strictly before only)
  const nodes = HANDS.flatMap(({ h, atMs }, i) =>
    i % 4 === 2 && i + 1 < HANDS.length
      ? [
          { t: atMs - 3 * MIN, own: h.id },
          { t: atMs - 1 * MIN, own: h.id },
          { t: atMs, own: HANDS[i + 1]!.h.id },
          { t: atMs + 1, own: HANDS[i + 1]!.h.id },
        ]
      : []
  );

  it('at every node: equal to the reference, no own hand, no hand at or after the node', () => {
    const br = new AsOfBetRead(DAYS, TIMES);
    expect(br.handAsOf).toBe(true);
    expect(br.timedHands).toBe(60);
    expect(br.dayRuleHands).toBe(0);
    for (const { t, own } of nodes) {
      br.learnThrough(t, own);
      const got = installedRecord();
      for (const id of got.handsSeen) {
        expect(id).not.toBe(own);
        expect(TIMES.get(id)!).toBeLessThan(t);
      }
      expect(got.handsSeen.size).toBe(HANDS.filter((x) => x.atMs < t && x.h.id !== own).length);
      const want = recordBuiltStrictlyBefore(t, own);
      expect(got).toEqual(want);
      // put the replay's learner state back (the reference build replaced it)
      omahaBetReadUseStore(omahaBetReadCloneStore(got as never));
    }
  });

  it('the comparison would catch a leak: a record that also holds the own hand, or the next hand, is not equal', () => {
    const { t, own } = nodes[5]!;
    const ownAt = TIMES.get(own)!;
    const strict = recordBuiltStrictlyBefore(t, own);
    const withOwn = recordBuiltStrictlyBefore(ownAt + 1, null);
    expect(withOwn.handsSeen.has(own)).toBe(true);
    expect(withOwn).not.toEqual(strict);
    const next = HANDS.find((x) => x.atMs > ownAt)!;
    const withNext = recordBuiltStrictlyBefore(next.atMs + 1, own);
    expect(withNext).not.toEqual(strict);
  });

  it('a hand that came due while it was the hand being decided is held, never seen by its own decision, and learned at the next decision of another hand', () => {
    const br = new AsOfBetRead(DAYS, TIMES);
    const x = HANDS[10]!;
    // a decision recorded after its own hand's settled time (clock skew): the hand is due but is its own
    br.learnThrough(x.atMs + 1000, x.h.id);
    expect(installedRecord().handsSeen.has(x.h.id)).toBe(false);
    br.learnThrough(x.atMs + 2000, x.h.id);
    expect(installedRecord().handsSeen.has(x.h.id)).toBe(false);
    br.learnThrough(x.atMs + 3000, HANDS[11]!.h.id);
    expect(installedRecord().handsSeen.has(x.h.id)).toBe(true);
  });

  it('forward only: a decision earlier than one already reached is refused', () => {
    const br = new AsOfBetRead(DAYS, TIMES);
    br.learnThrough(D0 + DAY, null);
    expect(() => br.learnThrough(D0 + DAY - 1, null)).toThrow(/time went backwards/);
  });

  it('the replay passes the decided hand to the learner: its own hand is not in the record it decides with', () => {
    const fx = KK as unknown as {
      variant: string;
      hole: Record<string, ExtractedHand['horseHoleCards'][string]>;
      actions: ComplaintAction[];
    };
    const ids = ['', 'h1', 'h2', 'h3', 'person-4', 'h5', 'h6'];
    const T = HANDS[30]!.atMs + 5 * MIN;
    const own = hand(5000, 'person-4', 3);
    const extracted: ExtractedHand = {
      handId: own.id,
      variant: fx.variant,
      bigBlind: 2,
      smallBlind: 1,
      players: [1, 2, 3, 4, 5, 6].map((seat) => ({
        seat,
        userId: ids[seat]!,
        isHorse: seat !== 4,
      })),
      horseHoleCards: { h1: fx.hole['1']! },
      actions: fx.actions.map(
        (a) => ({ ...a, userId: ids[a.seat], timestamp: T + a.ord }) as ComplaintAction
      ),
    };
    // the decided hand's export row, timed (worst case) before its own decision; and a hand one second after it
    const later = hand(5001, 'person-a', 3);
    const times = new Map([...TIMES, [own.id, T - 60_000], [later.id, T + 1000]]);
    const days = DAYS.map((d) =>
      d.dayMs === D0 + DAY ? { ...d, hands: [...d.hands, own, later] } : d
    );
    const seen: Array<Set<string>> = [];
    class Spy extends AsOfBetRead {
      override learnThrough(tMs: number, excludeHandId: string | null = null): number {
        const n = super.learnThrough(tMs, excludeHandId);
        seen.push(new Set(installedRecord().handsSeen));
        return n;
      }
    }
    const br = new Spy(days, times);
    const { meta } = replayJob(
      { hands: [{ hand: extracted, nodes: [{ seat: 1, street: 'preflop', ord: 11 }] }] },
      [],
      { seeds: [1], memory: { history: new AsOfOpponentMemory([]), betRead: br }, onLine: () => {} }
    );
    expect(meta).toMatchObject({ betRead: 'production', betReadAsOf: 'hand' });
    expect(seen).toHaveLength(1);
    expect(seen[0]!.has(own.id)).toBe(false);
    expect(seen[0]!.has(later.id)).toBe(false);
    const decisionAt = T + 11;
    expect(seen[0]!.size).toBe(HANDS.filter((x) => x.atMs < decisionAt).length);
  });
});

describe('the default (day rule) is unchanged and is the lag this option removes', () => {
  it('without hand times: no meta stamp, a day is learned only two UTC days after it', () => {
    const br = new AsOfBetRead(DAYS);
    expect(br.handAsOf).toBe(false);
    expect(memoryModeOf({ history: new AsOfOpponentMemory([]), betRead: br })).not.toHaveProperty(
      'betReadAsOf'
    );
    const t = D0 + 2 * DAY + 12 * 60 * MIN;
    br.learnThrough(t, null);
    const lagged = installedRecord();
    // only day 0 is in; every hand of day 1 and the first half of day 2 is missing
    expect(lagged.handsSeen.size).toBe(DAYS[0]!.hands.length);
    const strict = recordBuiltStrictlyBefore(t, null);
    expect(strict.handsSeen.size).toBe(HANDS.filter((x) => x.atMs < t).length);
    expect(strict.handsSeen.size).toBeGreaterThan(lagged.handsSeen.size);
  });
});

/**
 * LAW: the bet-read record a replayed decision reads holds what a production worker's record holds for two options
 * that no replay could read before 2026-12-25:
 *  1. A HAND'S SPEED. Production's learner is told each hand's public speed (table or Lightning) at the boot read
 *     (HorseExploitHydrator) and at completion (workerRuntime), and files the hand into that mode's rows too;
 *     omahaBetReadIsModeSplit reads only those rows. With the history's speeds given, the replayed record holds the
 *     mode rows; without them (the record of before) it holds none.
 *  2. THE LONG LAYER. Production with horse.opponentRecordWindowDays above 3 loads, once per boot, the stored
 *     increments of the hands of (boot - window, boot - 72 h] at their age weight; omahaOwnRecordReadsLongWindow /
 *     holdemOwnRecordReadsLongWindow read them. With a long window given, the replayed record has that layer at every
 *     boot: the hands of exactly that span, read only inside the long-window frame, never counted twice.
 * Record: docs/horse-root-causes.d/the-replayed-bet-read-record-had-no-speed-and-no-long-layer.md
 * Found 2026-12-25 (PLO lane lead-26, worker sweepD): both options stood "needs a test: a replay with memory on" while
 * the replay's record could not hold what they read, so any replay of them was a replay of nothing.
 * Constructed public hands only; no unshown card is read.
 */
import { describe, expect, it } from 'vitest';
import {
  OPPONENT_RECORD_RECENT_HOURS,
  omahaBetReadCloneStore,
  omahaBetReadLearn,
  omahaBetReadLongWindow,
  omahaBetReadNewStore,
  omahaBetReadOf,
  omahaBetReadReset,
  omahaBetReadUseStore,
  omahaBetReadWithLongWindow,
} from '../engine/HorseOmahaBetRead.js';
import { holdemBetReadLongWindow } from '../engine/HorseHoldemBetRead.js';
import { AsOfOpponentMemory } from './ReplayOpponentMemory.js';
import {
  AsOfBetRead,
  memoryModeOf,
  productionBetReadHandOf,
  type PeopleExportDay,
  type PeopleExportHand,
} from './MemoryOnRealNodeReplay.js';

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const D0 = Date.parse('2026-11-20T00:00:00Z');
const WINDOW = OPPONENT_RECORD_RECENT_HOURS * HOUR;
const uuid = (i: number) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`;

/** PLO5 heads-up: the person makes the first bet of the river (two thirds of the pot) and is called and shows (odd)
 *  or wins the pot unseen (even). */
function hand(i: number, who: string): PeopleExportHand {
  const shows = i % 2 === 1;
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
      { seat: 1, action: 'check', amount: 0, stage: 'flop', pot: 4, toCall: 0 },
      { seat: 2, action: 'check', amount: 0, stage: 'turn', pot: 4, toCall: 0 },
      { seat: 1, action: 'check', amount: 0, stage: 'turn', pot: 4, toCall: 0 },
      { seat: 2, action: 'check', amount: 0, stage: 'river', pot: 4, toCall: 0 },
      { seat: 1, action: 'bet', amount: 3, stage: 'river', pot: 4, toCall: 0 },
      shows
        ? { seat: 2, action: 'call', amount: 3, stage: 'river', pot: 7, toCall: 3 }
        : { seat: 2, action: 'fold', amount: 0, stage: 'river', pot: 7, toCall: 3 },
    ],
  };
}

/** 150 hands over seven days (one every ~67 minutes, two persons), every third one a Lightning hand. */
const HANDS = Array.from({ length: 150 }, (_, i) => ({
  h: hand(1000 + i, i % 3 === 0 ? 'person-c' : 'person-a'),
  atMs: D0 + 6 * HOUR + i * 67 * MIN + (i % 7) * 1000,
  speed: (i % 3 === 1 ? 'lightning' : 'table') as 'table' | 'lightning',
}));
const TIMES = new Map(HANDS.map((x) => [x.h.id, x.atMs]));
const SPEEDS = new Map<string, 'table' | 'lightning' | null>(HANDS.map((x) => [x.h.id, x.speed]));
const DAYS: PeopleExportDay[] = [0, 1, 2, 3, 4, 5, 6, 7].map((d) => ({
  dayMs: D0 + d * DAY,
  hands: HANDS.filter((x) => x.atMs >= D0 + d * DAY && x.atMs < D0 + (d + 1) * DAY).map((x) => x.h),
}));
/** Two boots: day 5 04:00 and, three hours later, day 5 07:00. */
const BOOTS = [D0 + 5 * DAY + 4 * HOUR, D0 + 5 * DAY + 7 * HOUR];
const END = D0 + 8 * DAY;

function installedRowKeys(): string[] {
  const cur = omahaBetReadUseStore(omahaBetReadNewStore());
  const copy = omahaBetReadCloneStore(cur) as unknown as { rows: Map<string, unknown> };
  omahaBetReadUseStore(cur);
  return [...copy.rows.keys()];
}
const riverRead = (who: string) => omahaBetReadOf(who, 'plo5', 'river', 0.75, false);

describe("a hand's speed: the replayed record files a hand into its mode's rows, as production does", () => {
  it('with the speeds given, the mode rows exist and hold exactly the hands of that speed', () => {
    const br = new AsOfBetRead(DAYS, TIMES, BOOTS, null, { handSpeeds: SPEEDS });
    const n = br.learnThrough(END);
    const keys = installedRowKeys();
    expect(keys.some((k) => k === 'person-a|plo5|lightning')).toBe(true);
    expect(keys.some((k) => k === 'person-a|plo5|table')).toBe(true);
    expect(keys.some((k) => k === 'person-c|plo5|table')).toBe(true);
    // person-c's hands are i % 3 === 0: never a Lightning hand
    expect(keys.some((k) => k === 'person-c|plo5|lightning')).toBe(false);
    expect(br.learnedWithSpeed).toBe(n);
    expect(memoryModeOf({ history: new AsOfOpponentMemory([]), betRead: br })).toMatchObject({
      betReadSpeed: 'history',
    });
  });

  it('without them (the record of before) no mode row exists and the pooled rows are the same', () => {
    const withSpeed = new AsOfBetRead(DAYS, TIMES, BOOTS, null, { handSpeeds: SPEEDS });
    withSpeed.learnThrough(END);
    const pooled = riverRead('person-a');
    const plain = new AsOfBetRead(DAYS, TIMES, BOOTS);
    plain.learnThrough(END);
    expect(installedRowKeys().some((k) => /\|(table|lightning)$/.test(k))).toBe(false);
    expect(plain.learnedWithSpeed).toBe(0);
    expect(riverRead('person-a')).toEqual(pooled);
    expect(
      memoryModeOf({ history: new AsOfOpponentMemory([]), betRead: plain })
    ).not.toHaveProperty('betReadSpeed');
  });
});

describe('the long layer: rebuilt at each boot from the hands older than the boot read', () => {
  const LONG = { longDays: 5, halfLifeDays: 365 };

  it('needs the boots and a window above the boot read', () => {
    expect(() => new AsOfBetRead(DAYS, TIMES, null, null, { longWindow: LONG })).toThrow(/boots/);
    expect(
      () =>
        new AsOfBetRead(DAYS, TIMES, BOOTS, null, { longWindow: { longDays: 3, halfLifeDays: 30 } })
    ).toThrow(/above the boot read/);
  });

  it('without a long window no layer is ever loaded (the record of before)', () => {
    const br = new AsOfBetRead(DAYS, TIMES, BOOTS);
    br.learnThrough(BOOTS[1]! + HOUR);
    expect(omahaBetReadLongWindow()).toBeNull();
    expect(holdemBetReadLongWindow()).toBeNull();
    expect(memoryModeOf({ history: new AsOfOpponentMemory([]), betRead: br })).not.toHaveProperty(
      'betReadLongWindowDays'
    );
  });

  it('at each boot the layer holds exactly the hands of (boot - window, boot - 72 h]', () => {
    const br = new AsOfBetRead(DAYS, TIMES, BOOTS, null, { longWindow: LONG });
    for (const boot of BOOTS) {
      br.learnThrough(boot + MIN);
      const want = HANDS.filter(
        (x) => x.atMs > boot - LONG.longDays * DAY && x.atMs <= boot - WINDOW
      ).length;
      expect(want).toBeGreaterThan(20);
      const w = omahaBetReadLongWindow();
      expect(w).not.toBeNull();
      expect(w!.hands).toBe(want);
      expect(w!.longDays).toBe(5);
      expect(w!.throughMs).toBe(boot - WINDOW);
      expect(w!.loadedAtMs).toBe(boot);
      expect(br.longLayerOmahaHands).toBe(want);
    }
    expect(br.longLayerRebuilds).toBe(BOOTS.length);
    expect(memoryModeOf({ history: new AsOfOpponentMemory([]), betRead: br })).toMatchObject({
      betReadLongWindowDays: 5,
    });
  });

  it('a read inside the long-window frame is the read of a record that learned the whole span; outside it, the boot read alone', () => {
    const boot = BOOTS[1]!;
    const t = boot + 30 * MIN;
    // the reference: one plain record that learned every hand of (boot - 5 days, t), each counted once at full weight
    omahaBetReadReset();
    for (const { h, atMs } of HANDS)
      if (atMs > boot - LONG.longDays * DAY && atMs < t)
        omahaBetReadLearn({ ...productionBetReadHandOf(h)!, handTimestampMs: atMs });
    const whole = riverRead('person-a')!;
    omahaBetReadReset();
    for (const { h, atMs } of HANDS)
      if (atMs > boot - WINDOW && atMs < t)
        omahaBetReadLearn({ ...productionBetReadHandOf(h)!, handTimestampMs: atMs });
    const recent = riverRead('person-a')!;
    expect(whole.bets).toBeGreaterThan(recent.bets + 5);

    const br = new AsOfBetRead(DAYS, TIMES, BOOTS, null, { longWindow: LONG });
    br.learnThrough(t);
    // outside the frame: the boot read alone, value for value
    expect(riverRead('person-a')).toEqual(recent);
    const framed = omahaBetReadWithLongWindow(true, () => riverRead('person-a'))!;
    // inside: the whole span, each older hand at its age weight (at most 5 of 365 days: above 0.99)
    expect(framed.bets).toBeLessThanOrEqual(whole.bets + 1e-9);
    expect(framed.bets).toBeGreaterThan(recent.bets + 0.99 * (whole.bets - recent.bets) - 1e-9);
    expect(framed.shown).toBeGreaterThan(recent.shown + 0.99 * (whole.shown - recent.shown) - 1e-9);
    expect(framed.window).toMatchObject({ longDays: 5, halfLifeDays: 365 });
  });
});

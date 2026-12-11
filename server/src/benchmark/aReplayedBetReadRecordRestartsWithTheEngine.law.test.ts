/**
 * LAW: with horse-memory-replay.ts --betread-boots, the bet-read record a replayed decision reads is the record a
 * production worker held at that moment: reset at the latest engine boot at or before the decision, rebuilt from the
 * hands of the 72 h before that boot (HorseExploitHydrator, OPPONENT_RECORD_RECENT_HOURS), then every hand settled
 * strictly before the decision, never its own hand. Record:
 * docs/horse-root-causes.d/the-replayed-bet-read-record-never-restarted-with-the-engine.md
 *
 * Found 2026-12-11 (PLO lane lead-19, worker mismatch19): the option guard's replay of
 * omahaFacingBetPriorIsPeopleMeasured read a 20-day record where the live workers held 72 hours, and reported 9 added
 * calls on decisions where the live Horse, with the option on, had folded.
 */
import { describe, expect, it } from 'vitest';
import {
  OPPONENT_RECORD_RECENT_HOURS,
  omahaBetReadCloneStore,
  omahaBetReadLearn,
  omahaBetReadNewStore,
  omahaBetReadReset,
  omahaBetReadUseStore,
} from '../engine/HorseOmahaBetRead.js';
import { AsOfOpponentMemory } from './ReplayOpponentMemory.js';
import {
  AsOfBetRead,
  engineBootInstantsOf,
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

/** PLO5, public actions only: person `who` bets the flop `size` and gives up (i even) or is called down and shows (i odd). */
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

/** 150 hands over seven days (one every ~67 minutes, two players, three sizes), grouped into UTC export days. */
const HANDS = Array.from({ length: 150 }, (_, i) => ({
  h: hand(1000 + i, i % 3 === 0 ? 'person-c' : 'person-a', [1, 3, 4][i % 3]!),
  atMs: D0 + 6 * HOUR + i * 67 * MIN + (i % 7) * 1000,
}));
const TIMES = new Map(HANDS.map((x) => [x.h.id, x.atMs]));
const DAYS: PeopleExportDay[] = [0, 1, 2, 3, 4, 5, 6, 7].map((d) => ({
  dayMs: D0 + d * DAY,
  hands: HANDS.filter((x) => x.atMs >= D0 + d * DAY && x.atMs < D0 + (d + 1) * DAY).map((x) => x.h),
}));
/** Three boots: day 4 01:00, day 5 04:00 and, three hours later, day 5 07:00 (a release every three hours). */
const BOOTS = [D0 + 4 * DAY + HOUR, D0 + 5 * DAY + 4 * HOUR, D0 + 5 * DAY + 7 * HOUR];

interface StoreState {
  rows: Map<string, unknown>;
  fastRows: Map<string, unknown>;
  mePerson: Set<string>;
  handsSeen: Set<string>;
}
function installedRecord(): StoreState {
  const cur = omahaBetReadUseStore(omahaBetReadNewStore());
  const copy = omahaBetReadCloneStore(cur);
  omahaBetReadUseStore(cur);
  return copy as unknown as StoreState;
}
/** The reference: what a worker booted at the latest boot at or before `tMs` holds at `tMs`. A fresh learner fed, in
 *  settled order, every hand settled later than that boot minus 72 h and strictly before `tMs`, except `ownId`.
 *  Before the first boot: every hand strictly before `tMs`. */
function productionRecordAt(tMs: number, ownId: string | null): StoreState {
  const boot = [...BOOTS].reverse().find((b) => b <= tMs);
  const from = boot === undefined ? -Infinity : boot - WINDOW;
  omahaBetReadReset();
  for (const { h, atMs } of [...HANDS].sort((a, b) => a.atMs - b.atMs))
    if (atMs > from && atMs < tMs && h.id !== ownId)
      omahaBetReadLearn({ ...productionBetReadHandOf(h)!, handTimestampMs: atMs });
  return installedRecord();
}

/** Decisions in time order: inside a hand before it settles, and in the next hand at the instant a hand settled. */
const NODES = HANDS.flatMap(({ h, atMs }, i) =>
  i % 5 === 2 && i + 1 < HANDS.length
    ? [
        { t: atMs - 2 * MIN, own: h.id },
        { t: atMs, own: HANDS[i + 1]!.h.id },
      ]
    : []
);

describe('engine boots: the replayed bet-read record restarts with the engine', () => {
  it('pins the window to the boot rebuild (72 h)', () => {
    expect(OPPONENT_RECORD_RECENT_HOURS).toBe(72);
    expect(new AsOfBetRead(DAYS, TIMES, BOOTS).bootWindowMs).toBe(72 * HOUR);
  });

  it('at every node the record equals the record a worker booted at the latest boot held', () => {
    const br = new AsOfBetRead(DAYS, TIMES, BOOTS);
    let afterABoot = 0;
    let dropped = 0;
    for (const { t, own } of NODES) {
      const n = br.learnThrough(t, own);
      const got = installedRecord();
      const boot = [...BOOTS].reverse().find((b) => b <= t);
      const want = HANDS.filter(
        (x) => x.atMs < t && x.h.id !== own && (boot === undefined || x.atMs > boot - WINDOW)
      );
      expect(got.handsSeen.size).toBe(want.length);
      expect(n).toBe(want.length);
      for (const id of got.handsSeen) {
        expect(id).not.toBe(own);
        expect(TIMES.get(id)!).toBeLessThan(t);
        if (boot !== undefined) expect(TIMES.get(id)!).toBeGreaterThan(boot - WINDOW);
      }
      if (boot !== undefined) {
        afterABoot++;
        dropped += HANDS.filter((x) => x.atMs <= boot - WINDOW).length;
      }
      expect(got).toEqual(productionRecordAt(t, own));
      omahaBetReadUseStore(omahaBetReadCloneStore(got as never));
    }
    // the fixture bites: nodes after a boot exist and hands older than the window were dropped at them
    expect(afterABoot).toBeGreaterThan(10);
    expect(dropped).toBeGreaterThan(100);
    expect(br.rebuilds).toBe(BOOTS.length);
    expect(br.beforeFirstBoot).toBe(NODES.filter((x) => x.t < BOOTS[0]!).length);
    expect(br.beforeFirstBoot).toBeGreaterThan(0);
  });

  it('the record that never restarts (no boots) holds hands production had dropped: the two are not equal', () => {
    const node = NODES.find((x) => x.t > BOOTS[2]! + 2 * HOUR)!;
    const whole = new AsOfBetRead(DAYS, TIMES);
    whole.learnThrough(node.t, node.own);
    const never = installedRecord();
    const old = HANDS.filter((x) => x.atMs <= BOOTS[2]! - WINDOW);
    expect(old.length).toBeGreaterThan(40);
    for (const x of old) expect(never.handsSeen.has(x.h.id)).toBe(true);
    const restarted = new AsOfBetRead(DAYS, TIMES, BOOTS);
    restarted.learnThrough(node.t, node.own);
    const got = installedRecord();
    for (const x of old) expect(got.handsSeen.has(x.h.id)).toBe(false);
    expect(got).not.toEqual(never);
    expect(got).toEqual(productionRecordAt(node.t, node.own));
  });

  it('a hand settled exactly 72 h before a boot is outside its rebuild; one millisecond later is inside', () => {
    const edge = hand(9000, 'person-a', 3);
    const inside = hand(9001, 'person-a', 3);
    const boot = D0 + 6 * DAY + 5 * HOUR + 17 * MIN;
    const times = new Map([...TIMES, [edge.id, boot - WINDOW], [inside.id, boot - WINDOW + 1]]);
    const days = DAYS.map((d) =>
      d.dayMs === D0 + 3 * DAY ? { ...d, hands: [...d.hands, edge, inside] } : d
    );
    const br = new AsOfBetRead(days, times, [boot]);
    br.learnThrough(boot + MIN, null);
    const got = installedRecord();
    expect(got.handsSeen.has(edge.id)).toBe(false);
    expect(got.handsSeen.has(inside.id)).toBe(true);
  });

  it('the own hand is never in the record across a boot, and a held hand is not lost by it', () => {
    const br = new AsOfBetRead(DAYS, TIMES, BOOTS);
    // the last hand settled before the first boot
    const x = [...HANDS].reverse().find((h) => h.atMs < BOOTS[0]!)!;
    // decided after its own settled time, just before the boot: due but its own, so held
    br.learnThrough(BOOTS[0]! - 1, x.h.id);
    expect(installedRecord().handsSeen.has(x.h.id)).toBe(false);
    // still its own hand after the boot: the rebuild must not learn it
    br.learnThrough(BOOTS[0]! + 1, x.h.id);
    expect(installedRecord().handsSeen.has(x.h.id)).toBe(false);
    // the next decision of another hand: it is inside the window and is learned
    br.learnThrough(BOOTS[0]! + 2, null);
    expect(installedRecord().handsSeen.has(x.h.id)).toBe(true);
  });

  it('export hands with no known time are never learned while boots are given, and are counted', () => {
    const untimed = hand(9100, 'person-a', 3);
    const days = DAYS.map((d) => (d.dayMs === D0 ? { ...d, hands: [...d.hands, untimed] } : d));
    const br = new AsOfBetRead(days, TIMES, BOOTS);
    expect(br.dayRuleHands).toBe(1);
    br.learnThrough(D0 + 7 * DAY, null);
    expect(installedRecord().handsSeen.has(untimed.id)).toBe(false);
  });

  it('refuses boots without hand times, an empty list and a non-finite boot; forward only still holds', () => {
    expect(() => new AsOfBetRead(DAYS, null, BOOTS)).toThrow(/need the hand times/);
    expect(() => new AsOfBetRead(DAYS, TIMES, [])).toThrow(/one or more finite instants/);
    expect(() => new AsOfBetRead(DAYS, TIMES, [Number.NaN])).toThrow(/one or more finite instants/);
    const br = new AsOfBetRead(DAYS, TIMES, BOOTS);
    br.learnThrough(BOOTS[1]! + 1, null);
    expect(() => br.learnThrough(BOOTS[1]!, null)).toThrow(/time went backwards/);
  });

  it('the output says so: meta.betReadBoots with boots, absent without (the default is unchanged)', () => {
    const history = new AsOfOpponentMemory([]);
    expect(memoryModeOf({ history, betRead: new AsOfBetRead(DAYS, TIMES, BOOTS) })).toMatchObject({
      betReadAsOf: 'hand',
      betReadBoots: 3,
    });
    const plain = new AsOfBetRead(DAYS, TIMES);
    expect(plain.bootsMs).toBeNull();
    expect(memoryModeOf({ history, betRead: plain })).not.toHaveProperty('betReadBoots');
    expect(memoryModeOf({ history, betRead: new AsOfBetRead(DAYS) })).not.toHaveProperty(
      'betReadBoots'
    );
  });

  it('without boots the hand as-of record is what it was: every hand strictly before the node', () => {
    const br = new AsOfBetRead(DAYS, TIMES);
    const t = D0 + 6 * DAY;
    expect(br.learnThrough(t, null)).toBe(HANDS.filter((x) => x.atMs < t).length);
    expect(installedRecord().handsSeen.size).toBe(HANDS.filter((x) => x.atMs < t).length);
    expect(br.rebuilds).toBe(0);
  });
});

describe('the boot instants file', () => {
  it('reads ISO instants with a zone, Postgres timestamptz text and epoch ms, ascending', () => {
    expect(
      engineBootInstantsOf([
        '2026-12-11T01:00:34Z',
        '2026-12-10 22:00:41.882607+00',
        Date.parse('2026-12-11T04:00:31Z'),
        '2026-12-10T19:00:34-06:00',
      ])
    ).toEqual([
      Date.parse('2026-12-10T22:00:41.882Z'),
      Date.parse('2026-12-11T01:00:34Z'),
      Date.parse('2026-12-11T01:00:34Z'),
      Date.parse('2026-12-11T04:00:31Z'),
    ]);
  });

  it('refuses an instant with no zone, an empty list and anything that is not a list', () => {
    expect(() => engineBootInstantsOf(['2026-12-10T22:00:41'])).toThrow(/instant with a zone/);
    expect(() => engineBootInstantsOf(['yesterday'])).toThrow(/instant with a zone/);
    expect(() => engineBootInstantsOf([])).toThrow(/one or more boot instants/);
    expect(() => engineBootInstantsOf({ boots: [] })).toThrow(/one or more boot instants/);
  });
});

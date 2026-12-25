/**
 * LAW (lead-19 record19 2026-12-11; option omahaBetReadIsLifetime, default OFF): the lifetime bet record a worker holds
 * is the record the replay reads, at every decision, whenever the worker booted.
 *
 * Owner's standing rule: per-opponent reads come from the LIFETIME record of every previous hand, from hand 1, for
 * persons and Horses alike; never a warm-up. Under the option a worker's record is its recent store (the boot read of
 * the 72 h before its latest boot, then every hand it learns live) plus its game's lifetime layer (every stored hand at
 * or before the boot read's start, through the durable row: ownRecordRowOf -> JSON -> ownRecordStoredHandsOf ->
 * omahaBetReadLifetimeBuilder). The replay (horse-memory-replay --betread-hand-asof, no boots) learns every export hand
 * settled before the decision. This law: on every node of a ten-day export with three boots, the two are EQUAL, row for
 * row and in population membership; the worker without the layer (today's record) is not.
 */
import { describe, expect, it } from 'vitest';
import {
  OPPONENT_RECORD_RECENT_HOURS,
  omahaBetReadDropLifetime,
  omahaBetReadEffectiveView,
  omahaBetReadIncrementsOf,
  omahaBetReadLearn,
  omahaBetReadLifetimeBuilder,
  omahaBetReadLifetimeReady,
  omahaBetReadNewStore,
  omahaBetReadSpeedOf,
  omahaBetReadUseStore,
  omahaBetReadWithLifetime,
} from '../engine/HorseOmahaBetRead.js';
import { ownRecordRowOf, ownRecordStoredHandsOf } from '../engine/HorseOwnRecordLongWindow.js';
import {
  AsOfBetRead,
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

/** PLO5, public actions only: `who` bets the flop `size`; called down and shown (value or not) or gives up. */
function hand(i: number, who: string, size: number): PeopleExportHand {
  const shows = i % 2 === 1;
  const value = i % 4 === 1;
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
    shown: shows
      ? { [who]: value ? ['As', 'Ad', '4c', '5c', '6h'] : ['3s', '4d', '8c', 'Tc', 'Jh'] }
      : {},
    actions: [
      { seat: 1, action: 'sb', amount: 1, stage: 'preflop', origin: 'forced' },
      { seat: 2, action: 'bb', amount: 2, stage: 'preflop', origin: 'forced' },
      { seat: 1, action: 'call', amount: 2, stage: 'preflop' },
      { seat: 2, action: 'check', amount: 0, stage: 'preflop', origin: 'horse_policy' },
      {
        seat: 2,
        action: 'check',
        amount: 0,
        stage: 'flop',
        pot: 4,
        toCall: 0,
        origin: 'horse_policy',
      },
      { seat: 1, action: 'bet', amount: size, stage: 'flop', pot: 4, toCall: 0 },
      {
        seat: 2,
        action: 'call',
        amount: size,
        stage: 'flop',
        pot: 4 + size,
        toCall: size,
        origin: 'horse_policy',
      },
      {
        seat: 2,
        action: 'check',
        amount: 0,
        stage: 'turn',
        pot: 4 + 2 * size,
        toCall: 0,
        origin: 'horse_policy',
      },
      { seat: 1, action: 'check', amount: 0, stage: 'turn', pot: 4 + 2 * size, toCall: 0 },
      {
        seat: 2,
        action: 'bet',
        amount: 7,
        stage: 'river',
        pot: 10,
        toCall: 0,
        origin: 'horse_policy',
      },
      ...end,
    ],
  };
}

/** 200 hands over ten days, three players, three sizes. */
const HANDS = Array.from({ length: 200 }, (_, i) => ({
  h: hand(1000 + i, ['person-a', 'person-c', 'person-d'][i % 3]!, [1, 3, 4][i % 3]!),
  atMs: D0 + 6 * HOUR + i * 71 * MIN + (i % 7) * 1000,
}));
const TIMES = new Map(HANDS.map((x) => [x.h.id, x.atMs]));
const DAYS: PeopleExportDay[] = Array.from({ length: 11 }, (_, d) => ({
  dayMs: D0 + d * DAY,
  hands: HANDS.filter((x) => x.atMs >= D0 + d * DAY && x.atMs < D0 + (d + 1) * DAY).map((x) => x.h),
}));
/** Three boots: day 4 01:00, day 7 04:00, day 7 07:00. */
const BOOTS = [D0 + 4 * DAY + HOUR, D0 + 7 * DAY + 4 * HOUR, D0 + 7 * DAY + 7 * HOUR];
/** Decisions after the first boot: inside a hand before it settles, and at the instant the previous one settled. */
const NODES = HANDS.flatMap(({ h, atMs }, i) =>
  i % 4 === 2 && i + 1 < HANDS.length && atMs - 2 * MIN >= BOOTS[0]!
    ? [
        { t: atMs - 2 * MIN, own: h.id },
        { t: atMs, own: HANDS[i + 1]!.h.id },
      ]
    : []
);

/** The worker under the new design at `t`: boot read + live hands (recent store), lifetime layer from durable rows. */
function workerView(t: number, own: string, withLayer: boolean) {
  const boot = [...BOOTS].reverse().find((b) => b <= t)!;
  const since = boot - WINDOW;
  omahaBetReadUseStore(omahaBetReadNewStore());
  omahaBetReadDropLifetime();
  for (const { h, atMs } of HANDS)
    if (atMs > since && atMs < t && h.id !== own)
      omahaBetReadLearn({ ...productionBetReadHandOf(h)!, handTimestampMs: atMs });
  if (!withLayer) return omahaBetReadEffectiveView();
  // the durable rows: what the writer stores for each hand at or before the boot read's start, read back as JSON
  const stored = HANDS.filter((x) => x.atMs <= since && x.h.id !== own).map(({ h, atMs }) => {
    const hb = productionBetReadHandOf(h)!;
    return ownRecordRowOf(
      hb.handKey,
      'plo5',
      atMs,
      omahaBetReadSpeedOf(hb.speed),
      omahaBetReadIncrementsOf(hb)
    );
  });
  const { omaha, refused } = ownRecordStoredHandsOf(
    JSON.parse(JSON.stringify(stored.filter(Boolean)))
  );
  expect(refused).toBe(0);
  const b = omahaBetReadLifetimeBuilder('plo5', { throughMs: since, nowMs: t })!;
  for (let i = 0; i < omaha.length; i += 7) b.add(omaha.slice(i, i + 7));
  expect(b.commit()).not.toBeNull();
  expect(omahaBetReadLifetimeReady('plo5')).toBe(true);
  expect(omahaBetReadLifetimeReady('plo4')).toBe(false);
  return omahaBetReadWithLifetime(true, 'plo5', () => omahaBetReadEffectiveView());
}

describe('the lifetime bet record: one record for the replay and every worker', () => {
  it('at every node after a boot the worker record (72 h boot read + live + lifetime layer) equals the replay record', () => {
    const br = new AsOfBetRead(DAYS, TIMES, null);
    const replayStore = omahaBetReadNewStore();
    omahaBetReadUseStore(replayStore);
    let differsWithoutLayer = 0;
    expect(NODES.length).toBeGreaterThan(50);
    for (const { t, own } of NODES) {
      omahaBetReadUseStore(replayStore);
      omahaBetReadDropLifetime();
      br.learnThrough(t, own);
      const replay = omahaBetReadEffectiveView();
      const worker = workerView(t, own, true);
      expect(worker, `node ${new Date(t).toISOString()}`).toEqual(replay);
      const today = workerView(t, own, false);
      if (JSON.stringify(today) !== JSON.stringify(replay)) differsWithoutLayer++;
      omahaBetReadUseStore(replayStore);
    }
    // the record of today (72 h boot read) is not the lifetime one once the boot read has dropped hands
    expect(differsWithoutLayer).toBeGreaterThan(NODES.length / 2);
  });

  it('the layer is per game, unweighted, never holds a hand the recent store holds or a later one, and off reads as before', () => {
    omahaBetReadUseStore(omahaBetReadNewStore());
    omahaBetReadDropLifetime();
    const t = D0 + 8 * DAY;
    const since = t - WINDOW;
    const recent = HANDS.filter((x) => x.atMs > since && x.atMs < t);
    for (const { h, atMs } of recent)
      omahaBetReadLearn({ ...productionBetReadHandOf(h)!, handTimestampMs: atMs });
    const before = omahaBetReadEffectiveView();
    const all = HANDS.map(({ h, atMs }) => {
      const hb = productionBetReadHandOf(h)!;
      return {
        handKey: hb.handKey,
        atMs,
        variant: 'plo5',
        speed: null,
        incs: omahaBetReadIncrementsOf(hb),
      };
    });
    const b = omahaBetReadLifetimeBuilder('plo5', { throughMs: since, nowMs: t })!;
    // every hand offered: recent ones and later ones are skipped, a PLO4 builder takes none of them
    expect(b.add(all)).toBe(HANDS.filter((x) => x.atMs <= since).length);
    expect(omahaBetReadLifetimeBuilder('plo4', { throughMs: since, nowMs: t })!.add(all)).toBe(0);
    const w = b.commit()!;
    expect(w.halfLifeDays).toBe(0);
    expect(w.hands).toBe(HANDS.filter((x) => x.atMs <= since).length);
    // off (or another game) reads exactly the recent store
    expect(omahaBetReadWithLifetime(false, 'plo5', () => omahaBetReadEffectiveView())).toEqual(
      before
    );
    expect(omahaBetReadWithLifetime(true, 'plo4', () => omahaBetReadEffectiveView())).toEqual(
      before
    );
    expect(omahaBetReadEffectiveView()).toEqual(before);
    // on: integer counts (weight 1, no recency) that add to the recent store's
    const on = omahaBetReadWithLifetime(true, 'plo5', () => omahaBetReadEffectiveView());
    const txt = JSON.stringify(on.rows);
    expect(/\d\.\d/.test(txt)).toBe(false);
    expect(Object.keys(on.rows).length).toBeGreaterThanOrEqual(Object.keys(before.rows).length);
  });
});

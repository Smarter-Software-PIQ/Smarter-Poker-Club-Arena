/**
 * LAW: A HORSE BETS WHEN EVERY OPPONENT STILL IN THE HAND IS A SEAT THE ENGINE IS ACTING FOR
 * (PLO lead-26 worker seat37, 2026-12-25; horseBetsWhenEveryOpponentIsSatOut, default OFF; bars seat37/BARS-ROW2.md
 * 06c09de8, written before this code; docs/horse-root-causes.d/a-horse-folded-to-a-seat-the-engine-folds-for.md).
 *
 * A sat-out seat is still dealt in; the engine checks for it and folds for it to any bet. Every opponent list of the
 * brain leaves it out, so when it is the only opponent the brain has no opponent and folds or checks. Dec 23-25, No
 * Limit Hold'em tournaments: 35 hands, 25 folds, 1.30 bb a hand (SE 0.15; halves 1.21 and 1.39), every fold the
 * small blind folding to a sat-out big blind; such a seat folded to the bet in 1,369 of 1,375 seat-hands.
 *
 * Three real nodes of Dec 24-25 (public state as stored; the big blind's sit-out flag is the one the hand's decision
 * record shows; the Horse's own cards were not stored, so the law deals it 7c 2d): a raise table and two
 * All-In-Or-Fold tables. Off the Horse folds on every seed; on it makes the smallest legal raise at the raise table,
 * with its receipt, and stands down at the All-In-Or-Fold tables, where the one wager is the whole stack: that part
 * is horseAllInOrFoldJamsWhenEveryOpponentIsSatOut, its own option, held off-only under the owner's hold on the format.
 * The option changes nothing when a live opponent is not sat out, when the sat-out seat is all in or has no chips,
 * when the answer already wagers, or when the measured share does not pay for the chips; it reads no card and no
 * identity; the fold share table is refused under 1,000 seat-hands; the record's `so` names the sat-out seats.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { HorseMind } from './HorseMind.js';
import {
  horseNodes,
  replayAt,
  replayProfiles,
  stateAt,
  type ComplaintFixture,
} from './HorseComplaintReplay.js';
import {
  SAT_OUT_FOLD_SHARE_MIN_N,
  SAT_OUT_FOLD_SHARE_NLH_TOURNAMENT,
  everyOpponentIsSatOut,
  everyOpponentSatOutVerdict,
  satOutFoldShareOf,
  satOutOpponentSeats,
  type EveryOpponentSatOutInput,
} from './HorseEveryOpponentSatOut.js';
import { horseDecisionRecordEntry, horseDecisionSatOutSeatsOf } from './HorseDecisionRecord.js';
import { optionSwitchOffOnly } from './HorseOptionSwitch.js';
import { measureRelativeCost } from '../testing/relativeCost.js';
import TABLE from './HorseSatOutSeatFoldShare.json';
import RAISE_FX from './fixtures/horse-every-opponent-sat-out-0639da5d.json';
import AOF_FX from './fixtures/horse-every-opponent-sat-out-3319821d.json';
import AOF_ANTE_FX from './fixtures/horse-every-opponent-sat-out-6ac85eab.json';

const OPTION = 'horseBetsWhenEveryOpponentIsSatOut';
/** The All-In-Or-Fold part, its own option, held off-only under the owner's hold on that format. */
const AOF_OPTION = 'horseAllInOrFoldJamsWhenEveryOpponentIsSatOut';
const OFF = {};
const ON = { [OPTION]: true };
const AOF_ON = { [AOF_OPTION]: true };
const AOF_PFX = 'all_in_or_fold_every_opponent_sat_out_';
const SEEDS = [1, 2, 3, 4, 5, 6];
const PFX = 'every_opponent_sat_out_';

type Spot = ReturnType<typeof stateAt>;
/** The node the Horse folded at, with the one opponent still in the hand flagged as the record shows: sat out. */
function spotOf(fx: unknown, satOut = true): Spot {
  const f = structuredClone(fx) as ComplaintFixture;
  const st = stateAt(f, horseNodes(f).find((n) => n.ord === f.forbidden[0].ord)!);
  for (const p of st.gs.players)
    if (p.seat !== st.hero.seat && !p.is_folded) p.is_sitting_out = satOut;
  return st;
}
const profile = replayProfiles('tournament')[0];
const optionReceipts = (r: Record<string, number>) =>
  Object.fromEntries(Object.entries(r).filter(([k]) => k.startsWith(PFX) || k.startsWith(AOF_PFX)));
const NODES: [string, unknown, 'raise' | 'jam'][] = [
  ['0639da5d small blind 16 bb, raise table', RAISE_FX, 'raise'],
  ['3319821d small blind 35 bb, All-In-Or-Fold', AOF_FX, 'jam'],
  ['6ac85eab small blind 24 bb, All-In-Or-Fold with a big blind ante', AOF_ANTE_FX, 'jam'],
];

describe(`LAW: a Horse bets when every opponent still in the hand is sat out (${OPTION})`, () => {
  afterEach(() => HorseMind.reset());

  it.each(NODES)('real node %s: the spot is the measured one', (_n, fx) => {
    const st = spotOf(fx);
    expect(String(st.gs.gameVariant).toLowerCase()).toBe('nlh');
    expect(st.gs.stage).toBe('preflop');
    expect(everyOpponentIsSatOut(st.gs.players, st.hero.user_id, st.gs.dealtSeatIds)).toBe(true);
    expect(satOutOpponentSeats(st.gs.players, st.hero.user_id, st.gs.dealtSeatIds)).toHaveLength(1);
    expect(everyOpponentIsSatOut(spotOf(fx, false).gs.players, st.hero.user_id, undefined)).toBe(
      false
    );
  });

  it.each(NODES)(
    'real node %s: off folds on every seed; on, the raise table makes the smallest raise and an All-In-Or-Fold table is left alone',
    (_n, fx, kind) => {
      const st = spotOf(fx);
      const off = replayAt(st, profile, SEEDS, OFF);
      expect(off.kinds.fold).toBe(SEEDS.length);
      expect(optionReceipts(off.receipts)).toEqual({});
      const on = replayAt(st, profile, SEEDS, ON);
      if (kind === 'raise') {
        expect(on.kinds).toEqual({ raise: SEEDS.length });
        expect(optionReceipts(on.receipts)).toEqual({
          [`${PFX}seen`]: SEEDS.length,
          [`${PFX}bet`]: SEEDS.length,
        });
        // the smallest raise the engine offers: two big blinds, never more
        const bb = Number(st.gs.bigBlind);
        expect(st.gs.minRaiseTo).toBe(2 * bb);
        for (const d of on.decisions) expect(d.amountBb).toBeCloseTo(2, 6);
      } else {
        // an All-In-Or-Fold table offers no wager but the whole stack: this option never acts there
        expect(st.gs.legalActions).toEqual(['fold', 'all_in']);
        expect(st.gs.allInOrFold).toBe(true);
        expect(on.decisions).toEqual(off.decisions);
        expect(optionReceipts(on.receipts)).toEqual({});
      }
    }
  );

  it.each(NODES)(
    `real node %s: ${AOF_OPTION} (held off-only) turns the fold into the all-in only at an All-In-Or-Fold table`,
    (_n, fx, kind) => {
      const st = spotOf(fx);
      const off = replayAt(st, profile, SEEDS, OFF);
      const on = replayAt(st, profile, SEEDS, AOF_ON);
      if (kind === 'jam') {
        expect(on.kinds).toEqual({ jam: SEEDS.length });
        expect(optionReceipts(on.receipts)).toEqual({
          [`${AOF_PFX}seen`]: SEEDS.length,
          [`${AOF_PFX}jam`]: SEEDS.length,
        });
        // not sat out: untouched
        const live = spotOf(fx, false);
        expect(replayAt(live, profile, SEEDS, AOF_ON).decisions).toEqual(
          replayAt(live, profile, SEEDS, OFF).decisions
        );
        // both options on: one owner, the same all-in, no receipt of the other
        const both = replayAt(st, profile, SEEDS, { ...ON, ...AOF_ON });
        expect(both.decisions).toEqual(on.decisions);
        expect(both.receipts[`${PFX}bet`]).toBeUndefined();
      } else {
        // a raise table is not its table
        expect(on.decisions).toEqual(off.decisions);
        expect(optionReceipts(on.receipts)).toEqual({});
        const both = replayAt(st, profile, SEEDS, { ...ON, ...AOF_ON });
        expect(both.decisions).toEqual(replayAt(st, profile, SEEDS, ON).decisions);
        expect(both.receipts[`${AOF_PFX}jam`]).toBeUndefined();
      }
    }
  );

  it('the All-In-Or-Fold option is held off-only by its name: the engine refuses any state but off', () => {
    const held = optionSwitchOffOnly(AOF_OPTION);
    expect(held?.status).toBe('hold');
    expect(held?.source).toContain('All-In-Or-Fold');
    expect(optionSwitchOffOnly(OPTION)).toBeNull();
  });

  it.each(NODES)('real node %s: on changes nothing when the big blind is not sat out', (_n, fx) => {
    const st = spotOf(fx, false);
    const on = replayAt(st, profile, SEEDS, ON);
    expect(on.kinds).toEqual(replayAt(st, profile, SEEDS, OFF).kinds);
    expect(on.kinds.fold).toBe(SEEDS.length);
    expect(optionReceipts(on.receipts)).toEqual({});
  });

  it('on changes nothing when another opponent is live and not sat out, or the sat-out seat is all in or has no chips', () => {
    for (const [, fx] of NODES) {
      const live = spotOf(fx);
      const other = live.gs.players.find((p) => p.seat !== live.hero.seat && p.is_folded)!;
      other.is_folded = false;
      const allIn = spotOf(fx);
      allIn.gs.players.find((p) => p.is_sitting_out)!.is_all_in = true;
      const broke = spotOf(fx);
      broke.gs.players.find((p) => p.is_sitting_out)!.stack = 0;
      for (const st of [live, allIn, broke]) {
        const on = replayAt(st, profile, SEEDS, ON);
        expect(on.kinds).toEqual(replayAt(st, profile, SEEDS, OFF).kinds);
        expect(on.receipts[`${PFX}bet`]).toBeUndefined();
      }
    }
  });

  it('off is off in every form: absent, false and truthy non-booleans decide as before', () => {
    const st = spotOf(RAISE_FX);
    const base = replayAt(st, profile, SEEDS, OFF);
    for (const v of [false, undefined, null, 1, 'true', {}]) {
      const r = replayAt(st, profile, SEEDS, { [OPTION]: v });
      expect(r.decisions).toEqual(base.decisions);
      expect(optionReceipts(r.receipts)).toEqual({});
    }
  });

  it('it reads the seats, never who sits in them: other account ids and Horse flags give the same decisions', () => {
    for (const [, fx] of NODES) {
      const a = spotOf(fx);
      const b = spotOf(fx);
      for (const p of b.gs.players) {
        (p as { is_horse?: boolean }).is_horse = !(p as { is_horse?: boolean }).is_horse;
        if (p.seat !== b.hero.seat) {
          p.user_id = `other-${p.seat}`;
          p.username = `other-${p.seat}`;
        }
      }
      expect(replayAt(b, profile, SEEDS, ON).decisions).toEqual(
        replayAt(a, profile, SEEDS, ON).decisions
      );
    }
  });

  it("only No Limit Hold'em tournaments: the same seats in a cash game or another game are untouched", () => {
    const cash = spotOf(RAISE_FX);
    cash.gs.gameMode = 'cash';
    cash.gs.format = 'cash';
    delete (cash.gs as { tournament?: unknown }).tournament;
    expect(replayAt(cash, profile, SEEDS, ON).receipts[`${PFX}seen`]).toBeUndefined();
  });

  describe('the rule itself (pure)', () => {
    const share = { n: 1375, folds: 1369, share: 1369 / 1375 };
    const seat = (s: number, o: Record<string, unknown> = {}) => ({
      seat: s,
      user_id: `u${s}`,
      is_folded: false,
      is_sitting_out: false,
      is_all_in: false,
      stack: 3000,
      ...o,
    });
    const base: EveryOpponentSatOutInput = {
      players: [seat(1), seat(2, { is_sitting_out: true }), seat(3, { is_folded: true })],
      heroId: 'u1',
      dealtSeatIds: [1, 2, 3],
      action: 'fold',
      legalActions: ['fold', 'call', 'raise', 'all_in'],
      minRaiseTo: 200,
      maxRaiseTo: 1660,
      toCall: 50,
      pot: 150,
      heroBet: 50,
      heroStack: 1610,
      foldShare: share,
      allowAllIn: false,
    };
    it('fold, check and call become the smallest legal raise; a wager already made is kept', () => {
      for (const action of ['fold', 'check', 'call'])
        expect(everyOpponentSatOutVerdict({ ...base, action })).toMatchObject({
          kind: 'wager',
          action: 'raise',
          amount: 200,
          chipsAdded: 150,
        });
      for (const action of ['raise', 'bet', 'all_in'])
        expect(everyOpponentSatOutVerdict({ ...base, action })).toEqual({
          kind: 'kept',
          why: 'already_wagers',
        });
    });
    it('after the flop, with nothing to call, it is the smallest legal bet', () => {
      expect(
        everyOpponentSatOutVerdict({
          ...base,
          action: 'check',
          legalActions: ['check', 'bet', 'all_in'],
          toCall: 0,
          heroBet: 0,
          minRaiseTo: 100,
          pot: 300,
        })
      ).toMatchObject({ kind: 'wager', action: 'bet', amount: 100, chipsAdded: 100 });
    });
    it('where the all-in is the only wager offered it stands down, unless the all-in is allowed (the held option)', () => {
      const aof = { ...base, legalActions: ['fold', 'all_in'], minRaiseTo: null, maxRaiseTo: null };
      expect(everyOpponentSatOutVerdict(aof)).toEqual({ kind: 'kept', why: 'all_in_only' });
      expect(everyOpponentSatOutVerdict({ ...aof, allowAllIn: true })).toMatchObject({
        kind: 'wager',
        action: 'all_in',
        amount: undefined,
        chipsAdded: 1610,
      });
      // a smaller raise exists: it is the wager whether or not the all-in is allowed
      expect(everyOpponentSatOutVerdict({ ...base, allowAllIn: true })).toMatchObject({
        action: 'raise',
        amount: 200,
      });
      expect(everyOpponentSatOutVerdict({ ...base, legalActions: ['fold', 'call'] })).toEqual({
        kind: 'kept',
        why: 'no_legal_wager',
      });
    });
    it('not the spot: a live opponent that is not sat out, an all-in or chipless sat-out seat, nobody left', () => {
      const not = (players: unknown[]) =>
        expect(everyOpponentSatOutVerdict({ ...base, players })).toEqual({ kind: 'not_the_spot' });
      not([seat(1), seat(2, { is_sitting_out: true }), seat(3)]);
      not([seat(1), seat(2, { is_sitting_out: true, is_all_in: true })]);
      not([seat(1), seat(2, { is_sitting_out: true, stack: 0 })]);
      not([seat(1), seat(2, { is_sitting_out: true, is_folded: true })]);
      not([seat(1)]);
      // a seat that was not dealt in is not in the hand
      expect(
        everyOpponentSatOutVerdict({
          ...base,
          players: [seat(1), seat(2, { is_sitting_out: true }), seat(4)],
          dealtSeatIds: [1, 2],
        }).kind
      ).toBe('wager');
    });
    it('B2 price: it acts only where the fold share times the pot beats the rest times the chips added', () => {
      // at the measured share the smallest raise pays
      expect(everyOpponentSatOutVerdict(base).kind).toBe('wager');
      // with a share of 0.5 in the table: 0.5 x 150 > 0.5 x 150 is false, and the all-in costs far more than it wins
      const half = { n: 2000, folds: 1000, share: 0.5 };
      expect(everyOpponentSatOutVerdict({ ...base, foldShare: half })).toEqual({
        kind: 'kept',
        why: 'priced_out',
      });
      expect(
        everyOpponentSatOutVerdict({
          ...base,
          foldShare: half,
          legalActions: ['fold', 'all_in'],
          minRaiseTo: null,
          allowAllIn: true,
        })
      ).toEqual({ kind: 'kept', why: 'priced_out' });
      // a bigger pot pays for the same raise at 0.5
      expect(everyOpponentSatOutVerdict({ ...base, foldShare: half, pot: 151 }).kind).toBe('wager');
      // even at the measured share an all-in of 400 pots does not pay
      expect(
        everyOpponentSatOutVerdict({
          ...base,
          legalActions: ['fold', 'all_in'],
          minRaiseTo: null,
          heroStack: 150 * 400,
          allowAllIn: true,
        })
      ).toEqual({ kind: 'kept', why: 'priced_out' });
    });
    it('B2 table: a share under 1,000 seat-hands, or one that is not its own counts, is refused and nothing is done', () => {
      expect(SAT_OUT_FOLD_SHARE_MIN_N).toBe(1000);
      expect(satOutFoldShareOf({ n: 999, folds: 999, share: 1 })).toBeNull();
      expect(satOutFoldShareOf({ n: 1000, folds: 996, share: 0.996 })).toEqual({
        n: 1000,
        folds: 996,
        share: 0.996,
      });
      for (const bad of [
        null,
        {},
        { n: 2000, folds: 1990, share: 0.9 },
        { n: 2000, folds: 2001, share: 1 },
        { n: 2000.5, folds: 2000, share: 1 },
      ])
        expect(satOutFoldShareOf(bad)).toBeNull();
      expect(everyOpponentSatOutVerdict({ ...base, foldShare: null })).toEqual({
        kind: 'kept',
        why: 'unmeasured',
      });
    });
  });

  it('the stored table: one cell, its counts, its window and its minimum', () => {
    const cell = TABLE.cells.nlh_tournament;
    expect(SAT_OUT_FOLD_SHARE_NLH_TOURNAMENT).toEqual({
      n: cell.n,
      folds: cell.folds,
      share: cell.share,
    });
    expect(cell.n).toBeGreaterThanOrEqual(TABLE.minN);
    expect(TABLE.minN).toBe(SAT_OUT_FOLD_SHARE_MIN_N);
    expect(cell.share).toBeCloseTo(cell.folds / cell.n, 5);
    expect(Date.parse(TABLE.fitWindow.from)).toBeLessThan(Date.parse(TABLE.fitWindow.to));
    expect(TABLE.source.seatHands).toBe(cell.n);
  });

  it('the record names the sat-out seats (`so`), and nothing else changes in it', () => {
    const st = spotOf(RAISE_FX);
    const seats = satOutOpponentSeats(st.gs.players, st.hero.user_id, st.gs.dealtSeatIds);
    expect(seats).toHaveLength(1);
    const node = { seat: st.hero.seat, actionOrdinal: 9, executed: 'fold' };
    const withIt = horseDecisionRecordEntry({ r: 'reference' }, { ...node, satOutSeats: seats })!;
    const without = horseDecisionRecordEntry({ r: 'reference' }, node)!;
    expect(horseDecisionSatOutSeatsOf(withIt.so)).toEqual(seats);
    expect({ ...withIt, so: undefined }).toEqual({ ...without, so: undefined });
    expect(without.so).toBeUndefined();
    expect(
      horseDecisionRecordEntry({ r: 'reference' }, { ...node, satOutSeats: [] })!.so
    ).toBeUndefined();
    expect(horseDecisionSatOutSeatsOf((1 << 3) + (1 << 5))).toEqual([3, 5]);
    for (const junk of [0, 1, 3, -4, 1.5, 4096, 'x', null])
      expect(horseDecisionSatOutSeatsOf(junk)).toEqual([]);
    // a seat that folded, is all in or is the hero is never named
    expect(
      satOutOpponentSeats(
        [
          { seat: 1, user_id: 'h', is_sitting_out: true, stack: 10 },
          { seat: 2, user_id: 'a', is_sitting_out: true, stack: 10, is_folded: true },
          { seat: 3, user_id: 'b', is_sitting_out: true, stack: 10, is_all_in: true },
          { seat: 5, user_id: 'c', is_sitting_out: true, stack: 10 },
          { seat: 4, user_id: 'd', is_sitting_out: true, stack: 10 },
          { seat: 6, user_id: 'e', stack: 10 },
        ],
        'h',
        undefined
      )
    ).toEqual([4, 5]);
  });

  it(`B3 cost: ${OPTION} on costs at most 1.5x off on the same decisions`, () => {
    const spots = NODES.map(([, fx]) => spotOf(fx));
    const run = (opts: Record<string, unknown>) => () => {
      for (const st of spots) replayAt(st, profile, SEEDS, opts);
    };
    const cost = measureRelativeCost(run(ON), run(OFF), { warmupRounds: 2, rounds: 7 });
    console.info(
      `[every opponent sat out] on ${cost.subjectMs.toFixed(2)} ms, off ${cost.referenceMs.toFixed(2)} ms ` +
        `for ${spots.length * SEEDS.length} decisions, ratio ${cost.ratio.toFixed(2)} (limit 1.5)`
    );
    expect(cost.ratio).toBeLessThanOrEqual(1.5);
  });
});

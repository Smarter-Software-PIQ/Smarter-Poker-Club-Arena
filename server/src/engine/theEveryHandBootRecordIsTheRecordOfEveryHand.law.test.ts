/**
 * LAW (omahaBettorRecordCoversRaisesAndEveryHand; PLO lead-20 worker plo-horsebettor 2026-12-13): the every-hand boot
 * record is the record of every hand of the window, for every bettor, and nothing else.
 *  1. Inside the frame a bettor's row is the row a learner fed EVERY hand of the window holds (cell for cell); outside
 *     the frame it is the recent store's row, exactly as before (the layer is never read without the option).
 *  2. The layer never holds a population row and adds no player to the population: people's cells are the recent
 *     store's inside and outside the frame.
 *  3. A hand the recent store holds is never learned twice; another game's hand, a hand outside the boot window and a
 *     hand past the cap are refused; each game commits on its own.
 *  4. A raise reads the bettor's first-raise cell through the one key (omahaOwnRecordKeyOf with raise); the flop has none.
 *  5. The layer's cap is the boot read's own cap (EXPLOIT_HYDRATION_MAX_HANDS) and its window the boot read's 72 h.
 */
import { afterEach, describe, expect, it } from 'vitest';
import {
  OMAHA_BET_READ_EVERY_HAND_MAX_HANDS,
  OPPONENT_RECORD_RECENT_HOURS,
  omahaBetReadDropEveryHand,
  omahaBetReadEveryHandBuilder,
  omahaBetReadEveryHandReady,
  omahaBetReadEveryHandWindow,
  omahaBetReadLearn,
  omahaBetReadOf,
  omahaBetReadRaiseRecordsRead,
  omahaBetReadReset,
  omahaBetReadWithEveryHand,
  omahaOwnRecordKeyOf,
  omahaOwnRecordOf,
  type OmahaBetReadHand,
} from './HorseOmahaBetRead.js';
import { potFraction } from './HorseRecordKey.js';
import {
  EXPLOIT_HYDRATION_MAX_HANDS,
  EXPLOIT_HYDRATION_WINDOW_HOURS,
} from '../services/HorseExploitHydrator.js';
import { AIR4, AIR5, SET4, SET5, shownHandOf } from './HorseBettorRecord.test-support.js';

const NOW = Date.UTC(2026, 11, 13, 12);
const H = 3_600_000;
const WINDOW = { sinceMs: NOW - 72 * H, throughMs: NOW, nowMs: NOW };
const A = 'a0000000-0000-4000-8000-00000000000a';
const B = 'b0000000-0000-4000-8000-00000000000b';
const size = (f: number) => potFraction(f);

/** Every cell the option reads of one bettor: his turn and river first bets by size, and his first raises. */
function cellsOf(user: string, game: 'plo4' | 'plo5') {
  const out: Record<string, { shown: number; value: number } | null> = {};
  for (const street of ['turn', 'river'] as const) {
    for (const f of [0.33, 0.66, 1]) {
      const r = omahaOwnRecordOf(
        user,
        omahaOwnRecordKeyOf({ game, street, size: size(f), line: 'any', countsHidden: false })
      );
      out[`${street}|bet|${f}`] = r ? { shown: r.shown, value: r.value } : null;
    }
    const r = omahaOwnRecordOf(
      user,
      omahaOwnRecordKeyOf({
        game,
        street,
        size: size(1),
        line: 'any',
        countsHidden: false,
        raise: true,
      })
    );
    out[`${street}|raise`] = r ? { shown: r.shown, value: r.value } : null;
  }
  return out;
}
/** A mixed set of hands of two bettors: bets and raises, turn and river, value and air, with and without a person. */
function hands(game: 'plo4' | 'plo5'): { recent: OmahaBetReadHand[]; other: OmahaBetReadHand[] } {
  const set = game === 'plo4' ? SET4 : SET5;
  const air = game === 'plo4' ? AIR4 : AIR5;
  const recent: OmahaBetReadHand[] = [];
  const other: OmahaBetReadHand[] = [];
  let n = 0;
  for (const user of [A, B])
    for (const street of ['turn', 'river'] as const)
      for (const raise of [false, true])
        for (let i = 0; i < 6; i++) {
          const k = `${game}-${n++}`;
          const h = shownHandOf(k, game, user, (i + (user === A ? 0 : 1)) % 3 === 0 ? air : set, {
            street,
            raise,
            frac: [0.33, 0.66, 1][i % 3],
            // every third hand is one the boot read loads (a person's origin); the rest only the layer loads
            origin: i % 3 === 0 ? 'player' : 'horse_policy',
            atMs: NOW - (i + 1) * H,
          });
          (i % 3 === 0 ? recent : other).push(h);
        }
  return { recent, other };
}

afterEach(() => {
  omahaBetReadReset();
});

describe('LAW: the every-hand boot record is the record of every hand, for every bettor', () => {
  it('inside the frame a row is the row of every hand; outside it is the recent store unchanged; people cells never move', () => {
    for (const game of ['plo4', 'plo5'] as const) {
      const { recent, other } = hands(game);
      // the reference: one learner fed every hand
      omahaBetReadReset();
      for (const h of [...recent, ...other]) expect(omahaBetReadLearn(h)).toBe(true);
      const all = { a: cellsOf(A, game), b: cellsOf(B, game) };
      // the option: the boot read's hands in the recent store, the rest in the layer
      omahaBetReadReset();
      for (const h of recent) omahaBetReadLearn(h);
      const before = { a: cellsOf(A, game), b: cellsOf(B, game) };
      // what a person's read is measured against: the population counts of a read (its window statement aside)
      const pop = (): string => {
        const r = { ...(omahaBetReadOf('nobody', game, 'river', 0.66, false) as object) } as Record<
          string,
          unknown
        >;
        delete r.window;
        return JSON.stringify(r);
      };
      const popBefore = pop();
      const b = omahaBetReadEveryHandBuilder(game, WINDOW)!;
      expect(b.add(other)).toBe(other.length);
      expect(omahaBetReadEveryHandReady(game)).toBe(false);
      expect(b.commit()).toMatchObject({ recentHours: 72, hands: other.length });
      expect(omahaBetReadEveryHandReady(game)).toBe(true);
      // outside the frame: exactly the recent store
      expect({ a: cellsOf(A, game), b: cellsOf(B, game) }).toEqual(before);
      // inside: every hand, cell for cell, for both bettors
      const inside = omahaBetReadWithEveryHand(true, game, () => ({
        a: cellsOf(A, game),
        b: cellsOf(B, game),
      }));
      const strip = (x: typeof inside) => JSON.parse(JSON.stringify(x)) as unknown;
      expect(strip(inside)).toEqual(strip(all));
      expect(inside).not.toEqual(before);
      // the frame of the other game, or an off frame, reads the recent store
      const otherGame = game === 'plo4' ? 'plo5' : 'plo4';
      expect(omahaBetReadWithEveryHand(true, otherGame, () => cellsOf(A, game))).toEqual(before.a);
      expect(omahaBetReadWithEveryHand(false, game, () => cellsOf(A, game))).toEqual(before.a);
      // people's population cells (what a person's read is measured against) are the recent store's in the frame
      expect(omahaBetReadWithEveryHand(true, game, pop)).toBe(popBefore);
      expect(pop()).toBe(popBefore);
      expect(popBefore).toContain('"popSeen"');
      omahaBetReadDropEveryHand();
      expect(omahaBetReadEveryHandReady(game)).toBe(false);
    }
  });

  it('refuses a hand the recent store holds, another game, a hand outside the window and hands past the cap', () => {
    const { recent, other } = hands('plo5');
    for (const h of recent) omahaBetReadLearn(h);
    omahaBetReadLearn(other[0]!);
    const b = omahaBetReadEveryHandBuilder('plo5', WINDOW)!;
    // the first is in the recent store; a plo4 hand; a hand older than the window; one later than the boot
    expect(b.add([other[0]!])).toBe(0);
    expect(b.add([shownHandOf('x4', 'plo4', A, SET4, { atMs: NOW - H })])).toBe(0);
    expect(b.add([shownHandOf('old', 'plo5', A, SET5, { atMs: NOW - 73 * H })])).toBe(0);
    expect(b.add([shownHandOf('late', 'plo5', A, SET5, { atMs: NOW + 1 })])).toBe(0);
    expect(b.add([shownHandOf('untimed', 'plo5', A, SET5)])).toBe(0);
    expect(b.add(other.slice(1))).toBe(other.length - 1);
    // twice the same hand: once
    expect(b.add(other.slice(1))).toBe(0);
    expect(b.commit()).toMatchObject({ hands: other.length - 1 });
    // the other game is not ready
    expect(omahaBetReadEveryHandReady('plo4')).toBe(false);
    expect(omahaBetReadEveryHandWindow()).toMatchObject({ throughMs: NOW });
    expect(omahaBetReadEveryHandBuilder('plo6' as never, WINDOW)).toBeNull();
  });

  it('the cap and the window are the boot read own', () => {
    expect(OMAHA_BET_READ_EVERY_HAND_MAX_HANDS).toBe(EXPLOIT_HYDRATION_MAX_HANDS);
    expect(OPPONENT_RECORD_RECENT_HOURS).toBe(EXPLOIT_HYDRATION_WINDOW_HOURS);
    const b = omahaBetReadEveryHandBuilder('plo5', WINDOW)!;
    const many = Array.from({ length: 40 }, (_, i) =>
      // cheap hands (no showdown value to sample): the cap is counted, not the cards
      ({
        ...shownHandOf(`cap-${i}`, 'plo5', A, AIR5, { atMs: NOW - 1000 - i }),
        shown: new Map(),
        showdown: null,
      })
    );
    let added = 0;
    for (let k = 0; k < Math.ceil((OMAHA_BET_READ_EVERY_HAND_MAX_HANDS + 80) / 40); k++)
      added += b.add(many.map((h, i) => ({ ...h, handKey: `cap-${k}-${i}` })));
    expect(added).toBe(OMAHA_BET_READ_EVERY_HAND_MAX_HANDS);
  }, 120_000);

  it('a raise reads the first-raise cell through the one key; the flop has no raise key', () => {
    for (let i = 0; i < 5; i++)
      omahaBetReadLearn(
        shownHandOf(`r-${i}`, 'plo5', A, i < 4 ? SET5 : AIR5, { raise: true, street: 'river' })
      );
    const key = omahaOwnRecordKeyOf({
      game: 'plo5',
      street: 'river',
      size: size(1),
      line: 'any',
      countsHidden: false,
      raise: true,
    });
    expect(key).toMatchObject({ store: 'omahaBetRead', bands: 'price', band: 'raise' });
    const mark = omahaBetReadRaiseRecordsRead();
    expect(omahaOwnRecordOf(A, key)).toMatchObject({ shown: 5, value: 4 });
    expect(omahaBetReadRaiseRecordsRead()).toBe(mark + 1);
    // his bet cells hold nothing: a raise is not a bet
    expect(cellsOf(A, 'plo5')['river|bet|1']).toMatchObject({ shown: 0, value: 0 });
    expect(
      omahaOwnRecordKeyOf({
        game: 'plo5',
        street: 'flop',
        size: size(1),
        line: 'any',
        countsHidden: false,
        raise: true,
      })
    ).toBeNull();
  });
});

/**
 * The people-only fit of the Hold'em tournament raise-defence priors
 * (scripts/ops/holdem-tournament-raise-defence-people-fit.mjs; PLO/NLH lane worker jamrole36, 2026-12-25;
 * docs/horse-root-causes.d/a-pooled-fit-priced-people-with-the-horses-own-play.md). Offline only: synthetic hands.
 *
 * The stored priors tallied every player of every hand, so nine answers in ten were a Horse's and each cell was the
 * Horses' own play, read as a price of people's. These tests hold what the successor fit must do, and the first one
 * FAILS on the old tally (it is the old tally, written out).
 */
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  FAMILIES,
  MIN_N,
  MIN_PLAYERS,
  answersOf,
  clustered,
  fit,
  raiseDefencePeopleCells,
  sameMean,
} from '../../scripts/ops/holdem-tournament-raise-defence-people-fit.mjs';
import { parseHand } from '../../scripts/ops/horse-hand-audit-holdem-lib.mjs';
import { REPO_ROOT } from '../../scripts/ops/horse-measured-table-fits.mjs';

type Seat = { uid: string; horse: boolean };
let serial = 0;
/** Three dealt at 50 big blinds, the button first in: it raises to 2.5 big blinds or folds; the blinds fold. */
function hand(button: Seat, raises: boolean, others: [Seat, Seat]) {
  const id = `00000000-0000-4000-8000-${String(++serial).padStart(12, '0')}`;
  const snap = (b1: number) => [
    [1, 1000 - b1, b1, b1, 0, 0, 0],
    [2, 990, 10, 10, 0, 0, 0],
    [3, 980, 20, 20, 0, 0, 0],
  ];
  const origin = (s: Seat) => (s.horse ? 'horse_policy' : 'player');
  const acts: unknown[] = [
    ['2', 'preflop', 'sb', 10, 'forced', null, null, null, null, null],
    ['3', 'preflop', 'bb', 20, 'forced', null, null, null, null, null],
  ];
  if (raises) {
    acts.push(['1', 'preflop', 'raise', 50, origin(button), 30, 20, 20, snap(0), 'false']);
    acts.push(['2', 'preflop', 'fold', 0, origin(others[0]), 80, 40, 50, snap(50), 'false']);
    acts.push(['3', 'preflop', 'fold', 0, origin(others[1]), 80, 30, 50, snap(50), 'false']);
  } else {
    acts.push(['1', 'preflop', 'fold', 0, origin(button), 30, 20, 20, snap(0), 'false']);
    acts.push(['2', 'preflop', 'fold', 0, origin(others[0]), 30, 10, 20, snap(0), 'false']);
  }
  return {
    id,
    bb: 20,
    sb: 10,
    btn: 1,
    ts: `2026-12-0${1 + (serial % 9)}T12:00:00+00:00`,
    tt: 'MTT',
    tid: 'event-1',
    taof: false,
    pl: [
      [1, button.uid, 'a', 1000, button.horse],
      [2, others[0].uid, 'b', 1000, others[0].horse],
      [3, others[1].uid, 'c', 1000, others[1].horse],
    ],
    acts,
    sd: null,
    win: [],
    shown: null,
    board: null,
  };
}
const person = (i: number): Seat => ({ uid: `person-${i}`, horse: false });
const horse = (i: number): Seat => ({ uid: `horse-${i}`, horse: true });
const KEY = 'open|2|5';

/** Ten people who never raise first in (5 hands each) and Horses who always do (450 hands): 9 answers in 10 a Horse's. */
function world() {
  const rows = [];
  for (let p = 0; p < 10; p++)
    for (let k = 0; k < 5; k++) rows.push(hand(person(p), false, [horse(1), horse(2)]));
  for (let h = 0; h < 90; h++)
    for (let k = 0; k < 5; k++) rows.push(hand(horse(h), true, [person(h % 10), horse(200)]));
  return rows;
}

describe('the raise-defence priors measured on people only', () => {
  it('a cell is what PEOPLE do: the old pooled tally reads 0.90 where people raise 0.00', () => {
    const rows = world();
    // the old fit, written out: every player of every hand in one tally
    let n = 0;
    let k = 0;
    for (const r of rows)
      for (const a of answersOf(parseHand(r)))
        if (a.key === KEY) {
          n++;
          k += a.y;
        }
    expect(k / n).toBeCloseTo(0.9, 9);
    const t = fit(rows, 'test');
    const cell = t.cells[KEY];
    expect(cell.p).toBe(0);
    expect(cell.n).toBe(50);
    expect(cell.players).toBe(10);
    expect(cell.horses).toEqual({ p: 1, n: 450 });
    expect(t.source.peopleAnswers).toBeLessThan(t.source.horseAnswers);
  });

  it('who is a Horse only sorts an answer; the node is public actions', () => {
    const a = answersOf(parseHand(hand(person(1), true, [horse(1), person(2)])));
    expect(a.filter((x) => x.key === KEY)).toEqual([
      { key: KEY, horse: false, uid: 'person-1', y: 1 },
    ]);
    // the small blind faces one open and nobody in: a 3-bet opportunity he passes
    expect(a.filter((x) => x.key === 'threeBet|5')).toEqual([
      { key: 'threeBet|5', horse: true, uid: 'horse-1', y: 0 },
      { key: 'threeBet|5', horse: false, uid: 'person-2', y: 0 },
    ]);
    const swapped = answersOf(parseHand(hand(horse(1), true, [person(1), horse(2)])));
    expect(swapped.map((x) => `${x.key}:${x.y}`)).toEqual(a.map((x) => `${x.key}:${x.y}`));
  });

  it('a hand is read once, and an All-In-Or-Fold or cash hand never', () => {
    const one = hand(person(1), true, [horse(1), horse(2)]);
    expect(fit([one, one, { ...one }], 'test').source.hands).toBe(1);
    expect(
      fit([{ ...hand(person(1), true, [horse(1), horse(2)]), taof: true }], 'test').cells
    ).toEqual({});
    expect(
      fit([{ ...hand(person(1), true, [horse(1), horse(2)]), tid: null }], 'test').cells
    ).toEqual({});
  });

  it('a cell is measured only with enough answers from enough people, none owning it', () => {
    const many = (people: number, each: (p: number) => number) => {
      const rows = [];
      for (let p = 0; p < people; p++)
        for (let k = 0; k < each(p); k++)
          rows.push(hand(person(p), k % 2 === 0, [horse(1), horse(2)]));
      return fit(rows, 'test').cells[KEY];
    };
    expect(many(MIN_PLAYERS, () => 5).measured).toBe(true);
    expect(many(MIN_PLAYERS, () => 5).n).toBe(MIN_N);
    expect(many(MIN_PLAYERS - 1, () => 8).measured).toBe(false); // too few people
    expect(many(MIN_PLAYERS, () => 4).measured).toBe(false); // too few answers
    const owned = many(MIN_PLAYERS + 1, (p) => (p === 0 ? 40 : 5));
    expect(owned.topWeight).toBeGreaterThan(1 / 3);
    expect(owned.measured).toBe(false);
    // the drift read sees measured cells only (the people on the blinds also answered the Horses' opens)
    const t = fit(world(), 'test');
    const seenByDrift = Object.keys(raiseDefencePeopleCells(t));
    expect(seenByDrift).toContain(`cells:${KEY}`);
    for (const k of seenByDrift) expect(t.cells[k.slice('cells:'.length)].measured, k).toBe(true);
    const thin = fit(
      Array.from({ length: 6 }, (_, i) => hand(person(i), true, [horse(1), horse(2)])),
      'test'
    );
    expect(Object.keys(thin.cells)).toContain(KEY);
    expect(raiseDefencePeopleCells(thin)).toEqual({});
  });

  it('each person is one unit of the error', () => {
    const spread = Array.from({ length: 40 }, (_, i) => ({ uid: `p${i}`, y: i % 2 }));
    const lumped = Array.from({ length: 40 }, (_, i) => ({ uid: `p${i % 2}`, y: i % 2 }));
    expect(clustered(spread).p).toBe(0.5);
    expect(clustered(lumped).p).toBe(0.5);
    expect(clustered(lumped).se!).toBeGreaterThan(3 * clustered(spread).se!);
    expect(clustered(lumped).topWeight).toBe(0.5);
  });

  it('people and Horses are kept apart on a test, and no claim is made without evidence', () => {
    // people raise two to four hands in six, Horses four to six: differs
    const rows = [];
    for (let p = 0; p < 12; p++)
      for (let k = 0; k < 6; k++) rows.push(hand(person(p), k < (p % 3) + 2, [horse(1), horse(2)]));
    for (let h = 0; h < 30; h++)
      for (let k = 0; k < 6; k++)
        rows.push(hand(horse(h), k < (h % 3) + 4, [horse(100), horse(200)]));
    const t = fit(rows, 'test');
    const pool = t.pools.find((x: { what: string }) => x.what.includes('every cell of open)'))!;
    expect(pool.pooled).toBe(false);
    expect(pool.unit).toBe('player');
    expect(pool.groups.map((g: { name: string; n: number }) => [g.name, g.n])).toEqual([
      ['people', 72],
      // only the cell both answered: the Horses' 66 first-in folds from the small blind are another node
      ["Horses at the same tables, weighted to the people's cells", 180],
    ]);
    expect(pool.groups[0].mean).toBe(0.5);
    expect(pool.groups[1].mean).toBeCloseTo(5 / 6, 3);
    expect(pool.p).toBeLessThan(0.05);
    expect(Math.abs(sameMean(pool.groups) - pool.p)).toBeLessThan(0.005);
    // the same play on both sides: no pool is declared for the family, and it is named
    const same = [];
    for (let p = 0; p < 12; p++)
      for (let k = 0; k < 6; k++) same.push(hand(person(p), k < (p % 3) + 2, [horse(1), horse(2)]));
    for (let h = 0; h < 12; h++)
      for (let k = 0; k < 6; k++)
        same.push(hand(horse(h), k < (h % 3) + 2, [horse(100), horse(200)]));
    const u = fit(same, 'test');
    expect(u.pools.filter((x: { what: string }) => x.what.includes('first-in non-all-in'))).toEqual(
      []
    );
    expect(u.noPopulationEvidence).toContain('open');
  });

  it("the stored table is the fit's own output: people only, every pool a real difference", () => {
    const t = JSON.parse(
      readFileSync(
        join(REPO_ROOT, 'server/src/engine/HorseHoldemTournamentRaiseDefencePeoplePriors.json'),
        'utf8'
      )
    );
    expect(t.source.kind).toBe('nlh-shown');
    expect(t.source.peopleAnswers).toBeGreaterThan(40000);
    expect(t.gates).toEqual({ minN: MIN_N, minPlayers: MIN_PLAYERS, onePlayerShareMax: 0.3333 });
    const cells = Object.entries(t.cells) as [string, Record<string, any>][];
    expect(cells.length).toBeGreaterThan(100);
    for (const [k, c] of cells) {
      expect(FAMILIES, k).toContain(k.split('|')[0]);
      expect(c.p >= 0 && c.p <= 1, k).toBe(true);
      expect(c.measured, k).toBe(
        c.n >= MIN_N && c.players >= MIN_PLAYERS && c.topWeight <= 1 / 3 && c.se !== null
      );
    }
    expect(t.pools.length).toBeGreaterThanOrEqual(8);
    for (const x of t.pools) {
      expect(x.pooled, x.what).toBe(false);
      expect(sameMean(x.groups), x.what).toBeLessThan(0.05);
      expect(x.groups[0].name).toBe('people');
    }
    // the cell the root cause names: first in heads-up at 20 to 30 big blinds
    expect(t.cells['open|hu|3'].p).toBeLessThan(0.3);
    expect(t.cells['open|hu|3'].horses.p).toBeGreaterThan(0.6);
  });

  it('the command refuses an argument it does not know', () => {
    const run = (args: string[]) =>
      spawnSync(
        process.execPath,
        [join(REPO_ROOT, 'scripts/ops/holdem-tournament-raise-defence-people-fit.mjs'), ...args],
        { encoding: 'utf8' }
      );
    expect(run(['fit', '--in', 'x', '--out', 'y', '--version', 'z', '--horses', 'in']).status).toBe(
      64
    );
    expect(run(['fit']).status).toBe(64);
    expect(run(['refit', '--in', 'x', '--out', 'y', '--version', 'z']).status).toBe(64);
  });
});

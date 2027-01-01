/**
 * LAW (PLO lead-26 worker sweepH, 2026-12-25): THE MATH CORE PRICES AN OPPONENT ON WHAT PEOPLE DO, never on a cell
 * that pools people and Horses.
 *
 * Why: the core's opponent tables (publicTables.v4-pooled.json, preflopTables.v2-pooled.json,
 * playbookTexture.v2-pooled.json) held every player in one cell, and about 83% of those rows were Horse play. Measured
 * apart in the tables' own keys on hands with a person seated (2026-11-01 .. 12-11) people and Horses differ: PLO4
 * fold to a postflop wager 0.412 v 0.532, preflop fold 0.288 v 0.671, fold to a preflop raise 0.300 v 0.661
 * (docs/horse-root-causes.d/the-math-core-priced-people-on-pooled-cells-that-were-horse-play.md).
 *
 *  1. No core source loads a pooled table but the Horse's own preflop realization (the three pooled files stay on
 *     disk, unread: the 2026-12-20 table registry is sealed by path), and none names the Horses' record file.
 *  2. Every cell of peopleTables.v1.json is a measured people cell (40+ opportunities, 8+ people, nobody over a
 *     third), of PLO4 or PLO5 apart (no pooled game), and the file holds no Horse cell.
 *  3. The fit counts a decision into the people table only when the acting seat is a person; a Horse's decision at the
 *     same key goes to the Horses' record and never moves a people cell.
 *  4. Behaviour: where a people cell is measured the core's fold prior is that cell (a PLO4 pot-size flop bet heads-up:
 *     people fold under one half, the old pooled cell said about 0.7); where none is (nearly all of PLO5 today) it is the
 *     indifference point of the wager, never another population's cell.
 *  5. A cell under the rule's floor is never read, whatever a table holds.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { anchorFold } from '../HorseEquilibriumAnchor.js';
import { parseCardString } from './OmahaMathCoreEval.js';
import { decideOmahaMathCore, type CoreState } from './OmahaMathCore.js';
import {
  OMAHA_MATH_CORE_PEOPLE_RULE,
  OMAHA_MATH_CORE_PUBLIC_TABLE_FILE,
  betRate,
  peopleCell,
  preflopFoldToRaise,
  preflopReference,
  responseTo,
} from './OmahaMathCoreTables.js';

// the fit lives outside src (rootDir): loaded by url, with the shapes this law reads
interface RawHand {
  gv: string;
  cc: string[];
  pl: { seat: number; userId: string; isHorse: boolean }[];
  ba: { seat: number; stage: string; action: string; amount: number; origin?: string }[];
}
interface PeopleObservation {
  section: string;
  key: string;
  horse: boolean;
  v: Record<string, number>;
}
interface FitModule {
  PEOPLE_CELL_MAX_SHARE: number;
  PEOPLE_CELL_MIN_N: number;
  PEOPLE_CELL_MIN_PEOPLE: number;
  observationsOfHand(h: RawHand): PeopleObservation[];
  peopleTablesOf(
    obs: Iterable<PeopleObservation>,
    meta: { version: string; from: string; to: string; hands: Record<string, number> }
  ): {
    table: { people: Record<string, Record<string, unknown>> };
    horsesRecord: { cells: Record<string, Record<string, unknown>> };
  };
}
const FIT_URL = new URL('../../../scripts/omaha-math-core-people-fit.ts', import.meta.url);
const {
  PEOPLE_CELL_MAX_SHARE,
  PEOPLE_CELL_MIN_N,
  PEOPLE_CELL_MIN_PEOPLE,
  observationsOfHand,
  peopleTablesOf,
} = (await import(FIT_URL.href)) as FitModule;

const DIR = fileURLToPath(new URL('.', import.meta.url));
const TABLE = JSON.parse(readFileSync(DIR + OMAHA_MATH_CORE_PUBLIC_TABLE_FILE, 'utf8')) as {
  people: Record<string, Record<string, { n: number; people: number; top: number }>>;
} & Record<string, unknown>;

function spot(hole: string, board: string, rest: Partial<CoreState> = {}): CoreState {
  const pot = 100;
  return {
    variant: hole.length === 10 ? 'plo5' : 'plo4',
    chipUnit: 0.01,
    mode: 'table',
    street: 'flop',
    pot,
    toCall: 0,
    heroBet: 0,
    heroStack: 1000,
    currentBet: 0,
    minRaiseTo: 2,
    maxRaiseTo: pot,
    bigBlind: 2,
    legal: ['check', 'bet', 'all_in'],
    heroSeat: 5,
    heroPosition: 'BTN',
    ip: true,
    opponents: [
      {
        seat: 2,
        stack: 1000,
        bet: 0,
        folded: false,
        allIn: false,
        streetAction: 'check',
        calledPrevStreet: false,
        prevAggressor: false,
        position: 'BB',
        preflopLevel: 'call',
      },
    ],
    aggressorSeat: null,
    line: null,
    band: null,
    wagerFrac: 0,
    heroWagerLine: 'cbet',
    preflopRaises: 1,
    rake: { percent: 5, cap: 6, noFlopNoDrop: true },
    seed: `${hole}|${board}`,
    history: [{ street: 'flop', seat: 2, action: 'check', frac: 0, facing: false, players: 2 }],
    preflopActions: [
      { seat: 5, action: 'raise', level: 0, limpers: 0, position: 'BTN' },
      { seat: 2, action: 'call', level: 1, limpers: 0, position: 'BB' },
    ],
    ...rest,
    hole: parseCardString(hole),
    board: parseCardString(board),
  } as CoreState;
}

describe('LAW: the math core prices an opponent on people cells, never on a pooled one', () => {
  it('1: no core source loads a pooled opponent table', () => {
    const hits: string[] = [];
    for (const f of readdirSync(DIR).filter((x) => x.endsWith('.ts') && !x.endsWith('.test.ts'))) {
      const src = readFileSync(DIR + f, 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/(^|[^:'"`])\/\/[^\n]*/g, '$1');
      for (const m of src.matchAll(/omahaMathCoreTable\(\s*['"]([^'"]+)['"]/g))
        if (/pooled/.test(m[1]!) && m[1] !== 'preflopRealization.v2-pooled.json')
          hits.push(`${f} loads ${m[1]}`);
      if (/omaha-math-core-horses|horse-measured-table-records/.test(src))
        hits.push(`${f} names the Horses' record`);
    }
    expect(hits).toEqual([]);
  });

  it('2: every cell of the people table is a measured people cell of one game', () => {
    expect(OMAHA_MATH_CORE_PEOPLE_RULE.minN).toBe(PEOPLE_CELL_MIN_N);
    expect(OMAHA_MATH_CORE_PEOPLE_RULE.minPeople).toBe(PEOPLE_CELL_MIN_PEOPLE);
    expect(OMAHA_MATH_CORE_PEOPLE_RULE.maxOnePersonShare).toBeCloseTo(PEOPLE_CELL_MAX_SHARE, 9);
    expect(Object.keys(TABLE)).not.toContain('horses');
    let cells = 0;
    for (const [section, t] of Object.entries(TABLE.people))
      for (const [key, c] of Object.entries(t)) {
        cells += 1;
        expect(key.split('|')[0], `${section} ${key}`).toMatch(/^plo[45]$/);
        expect(c.n, `${section} ${key}`).toBeGreaterThanOrEqual(PEOPLE_CELL_MIN_N);
        expect(c.people, `${section} ${key}`).toBeGreaterThanOrEqual(PEOPLE_CELL_MIN_PEOPLE);
        expect(c.top, `${section} ${key}`).toBeLessThanOrEqual(PEOPLE_CELL_MAX_SHARE + 1e-4);
      }
    expect(cells).toBeGreaterThan(100);
  });

  it("3: the fit never counts a Horse's decision into a people cell", () => {
    // a heads-up flop: seat 1 bets the pot, seat 2 answers. Once the answerer is a person, once a Horse.
    const hand = (answerIsHorse: boolean, answer: string, id: string): RawHand => ({
      gv: 'plo4',
      cc: ['Kspades', '9diamonds', '5hearts'],
      pl: [
        { seat: 1, userId: 'bettor', isHorse: true },
        { seat: 2, userId: id, isHorse: answerIsHorse },
      ],
      ba: [
        { seat: 1, stage: 'preflop', action: 'sb', amount: 1 },
        { seat: 2, stage: 'preflop', action: 'bb', amount: 2 },
        { seat: 1, stage: 'preflop', action: 'call', amount: 1 },
        { seat: 2, stage: 'preflop', action: 'check', amount: 0 },
        { seat: 2, stage: 'flop', action: 'check', amount: 0 },
        { seat: 1, stage: 'flop', action: 'bet', amount: 4 },
        { seat: 2, stage: 'flop', action: answer, amount: answer === 'call' ? 4 : 0 },
      ],
    });
    const one = observationsOfHand(hand(false, 'fold', 'p0')).filter((o) => o.section === 'resp');
    expect(one.map((o) => o.key)).toContain('plo4|flop|stab|pot|hu');
    expect(one.every((o) => !o.horse && o.v.fold === 1)).toBe(true);
    const obs: PeopleObservation[] = [];
    // 60 answers by 12 people: 15 folds; 600 answers by Horses at the same key: every one a fold
    for (let i = 0; i < 60; i++)
      obs.push(...observationsOfHand(hand(false, i % 4 === 0 ? 'fold' : 'call', `p${i % 12}`)));
    const alone = peopleTablesOf(obs, { version: 't', from: 'a', to: 'b', hands: {} });
    for (let i = 0; i < 600; i++) obs.push(...observationsOfHand(hand(true, 'fold', `h${i % 30}`)));
    const both = peopleTablesOf(obs, { version: 't', from: 'a', to: 'b', hands: {} });
    const key = 'plo4|flop|stab|pot|hu';
    const cell = (t: typeof both) =>
      (t.table.people.resp as Record<string, { n: number; fold: number }>)[key]!;
    expect(cell(both)).toEqual(cell(alone));
    expect(cell(both)).toMatchObject({ n: 60, fold: 0.25 });
    expect(
      (both.horsesRecord.cells.resp as Record<string, { n: number; fold: number }>)[key]
    ).toMatchObject({ n: 600, fold: 1 });
    expect(JSON.stringify(both.table)).not.toMatch(/"horses"/);
    // five people only: not a measured cell, so nothing is written
    const few: PeopleObservation[] = [];
    for (let i = 0; i < 60; i++) few.push(...observationsOfHand(hand(false, 'fold', `p${i % 5}`)));
    expect(
      (
        peopleTablesOf(few, { version: 't', from: 'a', to: 'b', hands: {} }).table.people
          .resp as Record<string, unknown>
      )[key]
    ).toBeUndefined();
  });

  it('3b: what the clock did for a player is no decision, and a seat the clock folded is out of the hand', () => {
    // three players: seat 1 bets, seat 2 runs out of time and is folded, seat 3 calls; on the turn two are left
    const hand = (origin: string): RawHand => ({
      gv: 'plo4',
      cc: ['Kspades', '9diamonds', '5hearts', '2clubs'],
      pl: [1, 2, 3].map((seat) => ({ seat, userId: `p${seat}`, isHorse: false })),
      ba: [
        { seat: 1, stage: 'preflop', action: 'sb', amount: 1, origin: 'forced' },
        { seat: 2, stage: 'preflop', action: 'bb', amount: 2, origin: 'forced' },
        { seat: 3, stage: 'preflop', action: 'call', amount: 2, origin: 'player' },
        { seat: 1, stage: 'preflop', action: 'call', amount: 1, origin: 'player' },
        { seat: 2, stage: 'preflop', action: 'check', amount: 0, origin: 'player' },
        { seat: 1, stage: 'flop', action: 'bet', amount: 6, origin: 'player' },
        { seat: 2, stage: 'flop', action: 'fold', amount: 0, origin },
        { seat: 3, stage: 'flop', action: 'call', amount: 6, origin: 'player' },
        { seat: 1, stage: 'turn', action: 'bet', amount: 18, origin: 'player' },
        { seat: 3, stage: 'turn', action: 'fold', amount: 0, origin: 'player' },
      ],
    });
    const keys = (origin: string, section: string, folds: boolean) =>
      observationsOfHand(hand(origin))
        .filter((o) => o.section === section && (!folds || o.v.fold === 1))
        .map((o) => o.key);
    expect(keys('player', 'resp', true).some((k) => k.startsWith('plo4|flop|'))).toBe(true);
    expect(keys('forced', 'resp', true).some((k) => k.startsWith('plo4|flop|'))).toBe(false);
    // the seat is gone either way: the turn is played heads-up, its counts the same
    const turn = (o: string) => keys(o, 'resp', false).filter((k) => k.startsWith('plo4|turn|'));
    expect(turn('forced')).toContain('plo4|turn|barrel|pot|hu');
    expect(turn('forced')).toEqual(turn('player'));
  });

  it('4: a measured people cell is the fold prior; with none it is the indifference point', () => {
    const k = {
      mode: 'table' as const,
      street: 'flop' as const,
      line: 'cbet' as const,
      players: 'hu' as const,
    };
    const pot = responseTo({ ...k, game: 'plo4', band: 'pot' })!;
    const small = responseTo({ ...k, game: 'plo4', band: 'small' })!;
    expect(pot.source).toMatch(/^plo4\|people\|flop\|/);
    // people fold under one half to a pot-size flop bet heads-up (the pooled cell said about 0.7) and far less to a
    // small one: a first wager never borrows another size
    expect(pot.fold).toBeLessThan(0.5);
    expect(pot.fold).toBeGreaterThan(small.fold + 0.1);
    // PLO5: one person gave most of its rows, so no cell is measured and nothing is returned for the core to read
    expect(responseTo({ ...k, game: 'plo5', band: 'pot' })).toBeNull();
    expect(betRate({ ...k, game: 'plo5' })).toBeNull();
    expect(
      preflopFoldToRaise({ game: 'plo5', mode: 'table', position: 'BB', facing: 'facing_3bet' })!
        .source
    ).toMatch(/equilibrium reference/);
    expect(
      preflopFoldToRaise({ game: 'plo4', mode: 'table', position: 'BB', facing: 'facing_open' })!
        .source
    ).toMatch(/^people plo4\|BB\|facing_open/);
    const fixed = { now: () => 0 };
    const srcOf = (s: CoreState) =>
      decideOmahaMathCore(s, fixed)
        .receipt.evs.filter((e) => e.action === 'bet' || e.action === 'raise')
        .map((e) => String(e.foldSource))
        .join(' || ');
    const four = srcOf(spot('AsKsQhJh', 'Ks9d5h'));
    expect(four).toMatch(/people fold 0\.\d+ \[plo4\|people\|flop\|/);
    const five = srcOf(spot('AsKsQhJhTd', 'Ks9d5h'));
    expect(five).toMatch(/equilibrium anchor/);
    expect(five).not.toMatch(/people fold/);
    expect(anchorFold(1)).toBeCloseTo(0.5, 9);
    // the hero's blockers are card removal, not a population: they move the indifference fold too (the bare nut-flush
    // blocker on a three-spade board)
    expect(srcOf(spot('AsKhQhJcTd', 'Ks9s5s'))).toMatch(/equilibrium anchor.*blockers x\d/);
  });

  it('6: with no people cell a limper or caller is a range, never a sliver of holdings', () => {
    for (const position of ['UTG', 'HJ', 'CO', 'BTN', 'SB', 'BB'])
      for (const node of ['unopened', 'limped', 'facing_open'] as const) {
        const r = preflopReference(position, node);
        expect(r.call, `${position} ${node}`).toBeGreaterThan(0.15);
        expect(r.fold + r.call + r.raise, `${position} ${node}`).toBeCloseTo(1, 9);
        expect(r.fold, `${position} ${node}`).toBeGreaterThanOrEqual(0);
      }
    // five PLO5 limpers: the equity is against their ranges, never the random-hand fallback of a sampler that collided
    const limper = (seat: number, position: 'UTG' | 'HJ' | 'CO' | 'BTN' | 'SB') => ({
      seat,
      stack: 200,
      bet: 2,
      folded: false,
      allIn: false,
      streetAction: 'call' as const,
      calledPrevStreet: false,
      prevAggressor: false,
      position,
      preflopLevel: 'call' as const,
    });
    const seats = (['UTG', 'HJ', 'CO', 'BTN', 'SB'] as const).map((p, i) => limper(i + 1, p));
    const s = spot('AsKsQhJhTd', '', {
      street: 'preflop',
      pot: 12,
      heroBet: 2,
      heroStack: 198,
      currentBet: 2,
      minRaiseTo: 4,
      maxRaiseTo: 14,
      heroSeat: 6,
      heroPosition: 'BB',
      legal: ['check', 'raise', 'all_in'],
      opponents: seats,
      preflopRaises: 0,
      history: [],
      preflopActions: seats.map((o, i) => ({
        seat: o.seat,
        action: 'call' as const,
        level: 0,
        limpers: i,
        position: o.position,
      })),
    } as Partial<CoreState>);
    const { receipt } = decideOmahaMathCore(s, { now: () => 0 });
    expect(JSON.stringify(receipt)).not.toMatch(/collision fallback/);
    expect(receipt.equityFallbacks ?? 0).toBe(0);
  });

  it('5: a cell under the floor is never read', () => {
    expect(peopleCell('resp', ['plo4|flop|bet|pot|hu'])).not.toBeNull();
    expect(peopleCell('resp', ['plo4|flop|bet|pot|nobody'])).toBeNull();
    expect(peopleCell('resp', ['pooled|flop|bet|pot|hu', 'plo6|flop|bet|pot|hu'])).toBeNull();
  });
});

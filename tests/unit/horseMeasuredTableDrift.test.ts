/**
 * The drift read of a measured Horse table (scripts/ops/horse-measured-table-drift(-lib).mjs; stale24, 2026-12-20):
 * each player counted once (standard errors clustered by player), the DRIFTED / IN / THIN / NOT_SEEN verdict per
 * cell, the report exit codes (0 clean, 10 flags, 11 act, 12 incomplete, 14 too few, 64 usage), and every adapter's
 * answers on hand-built hands. Offline only: no database.
 */
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  DRIFT_ADAPTERS,
  adapterOfTable,
  clusteredCells,
  compareCells,
  DRIFT_ACT_MULTIPLE,
  DRIFT_CHANCE_SHARE,
  driftChanceOf,
  driftExit,
  driftOfHands,
} from '../../scripts/ops/horse-measured-table-drift-lib.mjs';
import { parseArgs, runCli, windowOf } from '../../scripts/ops/horse-measured-table-drift.mjs';

const tmp = (): string => mkdtempSync(join(process.env.TMPDIR ?? '/tmp', 'drift-'));

describe('clusteredCells: each player counted once', () => {
  it('value is the pooled ratio; se is clustered by player', () => {
    // player A: 3 answers, 3 folds; player B: 1 answer, 0 folds. value = 3/4.
    const c = clusteredCells([
      { cell: 'x', player: 'A', y: 1 },
      { cell: 'x', player: 'A', y: 1 },
      { cell: 'x', player: 'A', y: 1 },
      { cell: 'x', player: 'B', y: 0 },
    ]).x;
    expect(c.n).toBe(4);
    expect(c.players).toBe(2);
    expect(c.value).toBeCloseTo(0.75, 12);
    // sum_g (Y_g - v N_g)^2 = (3 - 2.25)^2 + (0 - 0.75)^2 = 1.125; se = sqrt(2 / 1 * 1.125) / 4
    expect(c.se).toBeCloseTo(Math.sqrt(2 * 1.125) / 4, 12);
  });
  it('one player has no between-player error; bad rows are skipped', () => {
    const c = clusteredCells([
      { cell: 'x', player: 'A', y: 1 },
      { cell: 'x', player: 'A', y: 0 },
      { cell: 'x', player: null, y: 1 },
      { cell: 'x', player: 'B', y: Number.NaN },
    ]).x;
    expect(c).toMatchObject({ n: 2, players: 1, se: null });
  });
  it('one player over a third of a cell is ONE_PLAYER: reported, never judged (the one-player-share rule)', () => {
    const one = Array.from({ length: 30 }, () => ({ cell: 'x', player: 'A', y: 0 }));
    const rest = Array.from({ length: 6 }, (_, i) => ({ cell: 'x', player: `p${i}`, y: i % 2 }));
    const c = clusteredCells([...one, ...rest]).x;
    expect(c.topShare).toBeCloseTo(30 / 36, 6);
    expect(c.dominated).toBe(true);
    const row = compareCells({ x: { value: 0.9, n: 100 } }, { x: c })[0];
    expect(row.status).toBe('ONE_PLAYER');
    expect(driftExit({ rows: [row] })).toBe(14);
  });
  it('forty answers by one player do not count as forty players', () => {
    const many = Array.from({ length: 40 }, (_, i) => ({ cell: 'x', player: 'A', y: i % 2 }));
    const few = [...many, { cell: 'x', player: 'B', y: 1 }, { cell: 'x', player: 'C', y: 0 }];
    const c = clusteredCells(few).x;
    const binomial = Math.sqrt((c.value * (1 - c.value)) / c.n);
    expect(c.players).toBe(3);
    expect(c.se).not.toBeCloseTo(binomial, 3);
  });
});

describe('compareCells and driftExit', () => {
  const players = (k: number, folds: number[]) =>
    folds.flatMap((f, i) =>
      Array.from({ length: k }, (_, j) => ({ cell: 'c', player: `p${i}`, y: j < f ? 1 : 0 }))
    );
  const recent = clusteredCells(players(4, [2, 2, 2, 2, 2, 2])); // 0.5, 6 players, se 0
  it('DRIFTED outside 2 SE + tolerance, IN inside, THIN for few players or a thin stored cell, NOT_SEEN', () => {
    expect(compareCells({ c: { value: 0.7, n: 100 } }, recent, { tolerance: 0.03 })[0].status).toBe(
      'DRIFTED'
    );
    expect(
      compareCells({ c: { value: 0.52, n: 100 } }, recent, { tolerance: 0.03 })[0].status
    ).toBe('IN');
    expect(compareCells({ c: { value: 0.7, n: 100 } }, recent, { minPlayers: 7 })[0].status).toBe(
      'THIN'
    );
    expect(compareCells({ c: { value: 0.7, n: 3 } }, recent)[0].status).toBe('THIN');
    expect(compareCells({ d: { value: 0.7, n: 100 } }, recent)[0].status).toBe('NOT_SEEN');
    expect(() => compareCells({}, recent, { tolerance: -1 })).toThrow();
  });
  it('exit codes: 11 act with an ON option, 10 flags, 0 clean, 12 incomplete, 14 too few', () => {
    const drifted = compareCells({ c: { value: 0.9, n: 100 } }, recent);
    const clean = compareCells({ c: { value: 0.5, n: 100 } }, recent);
    const thin = compareCells({ c: { value: 0.9, n: 100 } }, recent, { minPlayers: 50 });
    expect(driftExit({ rows: drifted, liveOptions: ['x'] })).toBe(11);
    expect(driftExit({ rows: drifted })).toBe(10);
    expect(driftExit({ rows: clean })).toBe(0);
    expect(driftExit({ rows: clean, incomplete: true })).toBe(12);
    expect(driftExit({ rows: thin })).toBe(14);
  });
  it('a live table is ACT only beyond the declared multiple of chance-many drifted cells (holdemfb24)', () => {
    expect(DRIFT_CHANCE_SHARE).toBe(0.05);
    expect(DRIFT_ACT_MULTIPLE).toBe(2);
    const rowsOf = (drifted: number, judged: number) =>
      Array.from({ length: judged }, (_, i) => ({ status: i < drifted ? 'DRIFTED' : 'IN' }));
    // the live Hold'em people facing-bet prior on Dec 7-21: 55 of 111 judged cells, chance about 6 -> act
    expect(driftChanceOf(111).chance).toBeCloseTo(5.55, 6);
    expect(driftExit({ rows: rowsOf(55, 111), liveOptions: ['x'] })).toBe(11);
    // chance-many drifted cells in a live table are a watch, not an act
    expect(driftExit({ rows: rowsOf(6, 111), liveOptions: ['x'] })).toBe(10);
    expect(driftExit({ rows: rowsOf(11, 111), liveOptions: ['x'] })).toBe(10);
    expect(driftExit({ rows: rowsOf(12, 111), liveOptions: ['x'] })).toBe(11);
    // beyond chance with no reading option on: a flag only
    expect(driftExit({ rows: rowsOf(55, 111) })).toBe(10);
    // the CLI prints the chance count beside every table
    const src = readFileSync(
      join(process.cwd(), 'scripts/ops/horse-measured-table-drift.mjs'),
      'utf8'
    );
    expect(src).toMatch(/chance \$\{ch\.chance\.toFixed\(1\)\}, act above/);
  });
});

/** A heads-up NLH cash hand of the river-fold pull: [user, stage, action, amount, pot, toCall, live]. */
const nlhHand = (id: string, answerer: string, answer: string, horse = false) => ({
  id,
  t: false,
  bomb: false,
  cc2: false,
  pl: [
    ['bettor', true],
    [answerer, horse],
  ],
  ac: [
    ['bettor', 'turn', 'check', 0, 10, 0, 2],
    [answerer, 'turn', 'check', 0, 10, 0, 2],
    ['bettor', 'river', 'bet', 5, 10, 0, 2],
    [answerer, 'river', answer, answer === 'call' ? 5 : 0, 15, 5, 2],
  ],
});

describe('adapters', () => {
  it('every adapter names its table, a pull, a tolerance and the stored cells', () => {
    for (const [id, a] of Object.entries(DRIFT_ADAPTERS) as [string, Record<string, unknown>][]) {
      expect(adapterOfTable(a.table as string)?.id).toBe(id);
      expect(typeof a.pullSql).toBe('function');
      const sql = (a.pullSql as (f: string, t: string) => string)(
        '2026-12-07T06:00:00.000Z',
        '2026-12-07T08:00:00.000Z'
      );
      expect(sql).toMatch(/^\s*(select|with)/i);
      // a fold table reads public actions only; a shown-strength table reads cards of showdown entries with
      // mucked = false only (never an unshown card)
      if (a.cards === 'none') expect(sql).not.toMatch(/hole_cards|showdown/);
      else {
        expect(a.cards).toBe('shown');
        expect(sql).toMatch(/mucked/);
      }
      expect(typeof a.kind).toBe('string');
      expect(a.tolerance).toBeGreaterThanOrEqual(0);
    }
  });
  it("the NLH river adapter files a person's answer under its line and size cells, never a Horse's", () => {
    const a = DRIFT_ADAPTERS['holdem-people-river-fold'];
    expect(
      a.answersOf(nlhHand('h1', 'p1', 'fold'), {}).map((x: { cell: string }) => x.cell)
    ).toEqual(['river|all|b40-70', 'river|chk|b40-70', 'river|all|sm']);
    expect(a.answersOf(nlhHand('h2', 'h', 'fold', true), {})).toEqual([]);
  });
  it('driftOfHands reads each hand once and finds a drifted cell', () => {
    const hands = Array.from({ length: 6 }, (_, i) => [
      nlhHand(`a${i}`, `p${i}`, 'call'),
      nlhHand(`b${i}`, `p${i}`, 'call'),
    ]).flat();
    const table = { cells: { 'river|all|b40-70': { n: 200, fold: 150 } } };
    const r = driftOfHands({
      adapter: DRIFT_ADAPTERS['holdem-people-river-fold'],
      table,
      hands: [...hands, ...hands],
    });
    expect(r.hands).toBe(12);
    const row = r.rows.find((x: { cell: string }) => x.cell === 'river|all|b40-70');
    expect(row).toMatchObject({ status: 'DRIFTED', recent: 0, players: 6, stored: 0.75 });
  });
});

describe('the CLI', () => {
  it('parses its window and refuses a bad call with 64', async () => {
    expect(
      windowOf(
        parseArgs(['--all', '--days', '2', '--end', '2026-12-21T06:00:00Z'])
      ).from.toISOString()
    ).toBe('2026-12-19T06:00:00.000Z');
    const errs: string[] = [];
    expect(
      await runCli(['--days', '3'], { stderr: (s: string) => errs.push(s), stdout: () => {} })
    ).toBe(64);
    expect(await runCli(['--table', 'x', '--bogus'], { stderr: () => {}, stdout: () => {} })).toBe(
      64
    );
  });
  it('offline: 11 when an ON option prices on the drifted table, 10 when none is on, 12 for a table with no adapter', async () => {
    const dir = tmp();
    const pages = join(dir, 'pages');
    mkdirSync(pages);
    const hands = Array.from({ length: 8 }, (_, i) => nlhHand(`h${i}`, `p${i}`, 'call'));
    writeFileSync(join(pages, 'p1.json'), JSON.stringify(hands));
    const table = 'src/engine/HorseHoldemPeopleRiverFoldTables.json';
    const base = ['--table', table, '--hands-dir', pages, '--json'];
    const out: string[] = [];
    const errs: string[] = [];
    const io = { stdout: (s: string) => out.push(s), stderr: (s: string) => errs.push(s) };
    const first = await runCli([...base, '--live-options', 'holdemRiverBluffIsPricedOnPeople'], io);
    expect(errs.join('\n')).toBe('');
    expect(first).toBe(11);
    expect(await runCli([...base, '--live-options', 'someOtherOption'], io)).toBe(10);
    const rep = JSON.parse(out[out.length - 1]);
    expect(rep.reports[0].liveOptions).toEqual([]);
    expect(rep.reports[0].fitWindow).toMatchObject({ from: '2026-10-01', to: '2026-11-26' });
    expect(
      await runCli(
        [
          '--table',
          'src/engine/HorseOmahaFacingBetRangeTables.json',
          '--hands-dir',
          pages,
          '--live-options',
          '',
        ],
        io
      )
    ).toBe(12);
  });
});

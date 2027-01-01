/**
 * The measured-table fits, pulls and refit proposals (scripts/ops/horse-measured-table-{fits,pull,refit}.mjs and
 * measured-table-observations.mjs; PLO lead-24 worker refit24, 2026-12-21): the read-only pulls, a page store that
 * resumes, the cells of a table as one number each, the per-cell error (by person with the one-player-share rule, or
 * by hand), the cell-by-cell reproduction, and a refit that never writes under server/. Offline only: no database.
 */
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  MEASURED_TABLE_FITS,
  REPO_ROOT,
  byHand,
  byPersonFromPerPlayer,
  fitOfTable,
  leafCells,
  refitTable,
  reproductionOf,
} from '../../scripts/ops/horse-measured-table-fits.mjs';
import { PULL_KINDS, pagesOf, pullWindow } from '../../scripts/ops/horse-measured-table-pull.mjs';
import {
  diffSummary,
  fitIdOf,
  parseArgs as refitArgs,
  runCli as refitCli,
} from '../../scripts/ops/horse-measured-table-refit.mjs';
import {
  observationCollector,
  observedCells,
} from '../../scripts/ops/measured-table-observations.mjs';
import { DRIFT_ADAPTERS, compareCells } from '../../scripts/ops/horse-measured-table-drift-lib.mjs';
import { targetsOf } from '../../scripts/ops/horse-measured-table-drift.mjs';

const tmp = (): string => mkdtempSync(join(process.env.TMPDIR ?? '/tmp', 'fits-'));

describe('the pulls are read-only and carry no unshown card', () => {
  it('a stored river prior is reproduced by the rule it was counted with, and every later refit by the right one', () => {
    for (const id of ['holdem-facing-bet-people-prior', 'holdem-facing-bet-people-prior-recent']) {
      const { from, to } = MEASURED_TABLE_FITS[id].originalWindow;
      const args = (w: { from: string; to: string }) =>
        JSON.stringify(MEASURED_TABLE_FITS[id].steps({ ...w, work: '/scratch', version: 'x' }));
      expect(args({ from, to }), id).toContain('--clock-seat-stays');
      expect(args({ from, to: '2027-01-05T06:00:00Z' }), id).not.toContain('--clock-seat-stays');
    }
  });

  it('every kind is a single SELECT; cards only for showdown entries with mucked = false', () => {
    for (const [kind, k] of Object.entries(PULL_KINDS) as [string, Record<string, unknown>][]) {
      const sql = (k.sql as (a: string, b: string) => string)(
        '2026-12-07T06:00:00.000Z',
        '2026-12-07T08:00:00.000Z'
      );
      expect(sql, kind).toMatch(/^\s*(select|with)\b/i);
      expect(sql, kind).not.toMatch(/\b(insert|update|delete|drop|alter|truncate|grant|create)\b/i);
      expect(sql, kind).toContain('2026-12-07T06:00:00.000Z');
      if (k.cards === 'none') expect(sql, kind).not.toMatch(/hole_cards/);
      else if (k.cards === 'horse-own') {
        // a Horse's own dealt cards only: is_horse re-joined in the database (horse-audit-own-cards.mjs), and the
        // facts row's cards only behind is_horse; never a person's
        expect(sql, kind).toContain(
          'join public.profiles hp on hp.id = c.user_id and hp.is_horse is true'
        );
        // the two tournament pulls that also carry the facts row's cards, only behind is_horse (shortcalls, reraise25)
        if (
          [
            'nlh-tournament-reshove',
            'nlh-tournament-reraise',
            'nlh-tournament-big-blind-call',
            'nlh-cash-horse-cards',
          ].includes(kind)
        ) {
          expect(sql, kind).toMatch(/case when p\.is_horse then coalesce\(o\.own/);
          expect(sql.match(/\bhole_cards\b/g)?.length, kind).toBe(2);
        } else {
          // every other Horse-own pull reads cards through that one expression and nowhere else
          expect(sql.match(/\bhole_cards\b/g)?.length, kind).toBe(1);
          // the river who-continues pull also selects no is_horse flag of a seat: its fit counts every opponent the
          // same (omahabluff25). Other pulls may carry the flag (pairedfold25's does, for its own Horse rows).
          if (kind === 'plo-river-openings') expect(sql.match(/is_horse/g)?.length, kind).toBe(1);
        }
        // exactly one read of the Horse-only dealt-cards table (the join above); a kind may also read the facts
        // row's cards, at most once and only behind is_horse; no other hole_cards read exists in the statement
        const factsReads = sql.match(/\bf\.hole_cards\b/g)?.length ?? 0;
        expect(factsReads, kind).toBeLessThanOrEqual(1);
        if (factsReads) expect(sql, kind).toMatch(/case when p\.is_horse then coalesce\(o\.own/);
        expect(sql.match(/\bc\.hole_cards\b/g)?.length, kind).toBe(1);
        expect(sql.match(/\bhole_cards\b/g)?.length, kind).toBe(1 + factsReads);
      } else if (k.cards === 'horse-class') {
        // no card column at all: the stored hand class, and only behind is_horse; never a person's
        expect(sql, kind).not.toMatch(/hole_cards/);
        const classes = sql.replace(/--.*$/gm, '').match(/\bhand_class\b/g)?.length ?? 0;
        const guarded = sql.match(/case when p\.is_horse then f\.hand_class end/g)?.length ?? 0;
        expect(classes, kind).toBeGreaterThan(0);
        expect(guarded, kind).toBe(classes);
      } else {
        expect(k.cards, kind).toBe('shown');
        // every hole_cards read sits beside a mucked filter on the showdown entry
        expect(sql, kind).toMatch(/mucked/);
      }
    }
  });
  it('pages cover the window exactly; a page on disk is never pulled again; a failed page is counted', () => {
    expect(pagesOf('2026-12-07T00:00:00Z', '2026-12-07T05:00:00Z', 2)).toEqual([
      ['2026-12-07T00:00:00.000Z', '2026-12-07T02:00:00.000Z'],
      ['2026-12-07T02:00:00.000Z', '2026-12-07T04:00:00.000Z'],
      ['2026-12-07T04:00:00.000Z', '2026-12-07T05:00:00.000Z'],
    ]);
    expect(() => pagesOf('2026-12-07T05:00:00Z', '2026-12-07T05:00:00Z', 2)).toThrow();
    const dir = join(tmp(), 'p');
    let calls = 0;
    const query = (sql: string) => {
      calls += 1;
      if (sql.includes(">='2026-12-07T04:00:00.000Z'") && calls < 10) throw new Error('timeout');
      return [{ id: `h${calls}` }];
    };
    const a = pullWindow({
      kind: 'nlh-actions',
      from: '2026-12-07T00:00:00Z',
      to: '2026-12-07T06:00:00Z',
      dir,
      query,
      retries: 1,
    });
    expect(a).toMatchObject({ pages: 3, read: 2, failed: 1 });
    const before = calls;
    const b = pullWindow({
      kind: 'nlh-actions',
      from: '2026-12-07T00:00:00Z',
      to: '2026-12-07T06:00:00Z',
      dir,
      query,
      retries: 1,
    });
    expect(calls - before).toBe(1);
    expect(b).toMatchObject({ read: 0, failed: 1 });
    expect(JSON.parse(readFileSync(join(dir, 'WINDOW'), 'utf8')).pages).toBe(3);
    expect(() => pullWindow({ kind: 'nope', from: 'a', to: 'b', dir, query })).toThrow(
      /unknown pull kind/
    );
    // a folder holds one window in one paging: another paging would overlap its pages and count hands twice
    expect(() =>
      pullWindow({
        kind: 'nlh-actions',
        from: '2026-12-07T00:00:00Z',
        to: '2026-12-07T06:00:00Z',
        dir,
        query,
        pageHours: 1,
      })
    ).toThrow(/use another folder/);
    expect(() =>
      pullWindow({
        kind: 'nlh-actions',
        from: '2026-12-06T00:00:00Z',
        to: '2026-12-07T06:00:00Z',
        dir,
        query,
      })
    ).toThrow(/use another folder/);
  });
});

describe('cells and their errors', () => {
  it('leafCells reads nested and array tables, one number per field', () => {
    const t = {
      a: { hu: { big: { n: 10, share: 0.3 } } },
      b: [{ p: 0.5, n: 4 }],
      c: { shown: 5, share: 0.2 },
    };
    expect(leafCells(t, ['share', 'p'])).toEqual({
      'a.hu.big#share': { value: 0.3, n: 10 },
      'b.0#p': { value: 0.5, n: 4 },
      'c#share': { value: 0.2, n: 5 },
    });
  });
  it('by hand: binomial on hands, never dominated', () => {
    const e = byHand({ x: { value: 0.5, n: 100 } }).x;
    expect(e.se).toBeCloseTo(0.05, 6);
    expect(e.unit).toBe('hand');
    expect(byHand({ x: { value: 1, n: 4 } }).x.se).toBeGreaterThan(0);
  });
  it('by person from the per-player fit: bettors, n_eff, and a dominated cell refused', () => {
    const refit = {
      'a#share': { value: 0.4, n: 100 },
      'b#share': { value: 0.4, n: 100 },
      'c#share': { value: 0.4, n: 9 },
    };
    const pp = {
      a: { n: 50, share: 0.38, bettors: 20, topWeight: 0.1, top3Weight: 0.25, merged: false },
      b: { n: 50, share: 0.38, bettors: 8, topWeight: 0.5, top3Weight: 0.9, merged: true },
    };
    const r = byPersonFromPerPlayer(refit, pp, ['share']);
    expect(r['a#share']).toMatchObject({ players: 20, dominated: false, unit: 'person' });
    expect(r['a#share'].se).toBeCloseTo(Math.sqrt((0.38 * 0.62) / 50), 6);
    expect(r['b#share'].dominated).toBe(true);
    expect(r['c#share']).toMatchObject({ se: null, players: 0 });
    const rows = compareCells({ 'b#share': { value: 0.9, n: 100 } }, r);
    expect(rows[0].status).toBe('ONE_PLAYER');
  });
  it('observations: people clustered by person, Horse cells by hand; no identity written', () => {
    const o = observationCollector(0.2);
    for (let i = 0; i < 30; i++) o.observe('x', 'person:A', 0.5);
    for (let i = 0; i < 6; i++) o.observe('x', `person:p${i}`, i % 2 ? 0.5 : 0.01);
    for (let i = 0; i < 7; i++) o.observe('hero|y', `hand:h${i}`, 0.9);
    o.observe('x', 'person:B', null);
    o.observe('rates|fta|plo4', 'person:A', 1, true);
    const j = o.toJSON();
    expect(JSON.stringify(j)).not.toMatch(/person:|hand:/);
    const c = observedCells(j);
    expect(c.x).toMatchObject({ n: 36, players: 7 });
    expect(c.x.topShare).toBeCloseTo(30 / 36, 6);
    // seven weak hands of seven: no spread between hands, but the error is floored, never 0
    expect(c['hero|y'].value).toBe(1);
    expect(c['hero|y'].se).toBeGreaterThan(0.05);
  });
  it('reproduction: equal to the stored rounding and count, or a named difference', () => {
    const r = reproductionOf(
      { a: { value: 0.3333, n: 9 }, b: { value: 0.5, n: 10 }, c: { value: 0.1, n: 3 } },
      { a: { value: 1 / 3, n: 9 }, b: { value: 0.6, n: 10 }, d: { value: 0.2, n: 1 } }
    );
    expect(r).toMatchObject({ cells: 3, equal: 1, onlyStored: ['c'], onlyRefit: ['d'] });
    expect(r.differ.map((x: { cell: string }) => x.cell)).toEqual(['b']);
  });
});

describe('the fits and the refit proposal', () => {
  it('every fit names its table, a pull kind, an existing generator and a dated or explained window', () => {
    // 17 fits (refit24, fitfix24) + the river who-continues table (omahabluff25) + the two all-in-call tables
    // + the re-raised opener's all in (reraise25) + the cash preflop all-in ranges (cashjam24)
    // + the measured re-jam rate over an opener (spinsfix26)
    // + the big blind's answer to a first-in raise (bbcall24)
    // + the folded-to short stack's small raise (firstin24)
    // + the Omaha paired-board fold price (pairedfold25)
    // + the NLH cash turn-wager ranges (cashtwo25)
    // + the NLH cash 4-bet ranges (cashtwo25)
    // + the satellite seat price (satshort24)
    // + the recent crowd's river fold by position (rivbluff24)
    // + the rolling recent people prior (holdemfb24)
    // + the All-In-Or-Fold ranges (aof24)
    // + the closing raise (raisefold24)
    // + what an all-in 4-bet holds at 25 to 40 big blinds in tournaments (nlh32)
    // + the PLO4 river who-continues table by pot size (riverbet31)
    // + the raise-defence priors measured on people only (jamrole36)
    // + the fold share of a sat-out seat facing a bet (seat37)
    // + the Omaha math core's opponent priors measured on people only (sweepH)
    // + people's answers to an open in a tournament (pooled42)
    // + people's averages as the first guess about a stranger, Hold'em and Omaha (pooled42)
    // + the cold-call answers behind by the kind of event (lead-28 item 13)
    // + the re-raised opener's own all-in tables (reraise28)
    // + the fold share under and over a raise of a small bet (blockraise28)
    // + the all-in call priced for people and for Horses apart: four tables, one population each (people27)
    expect(Object.keys(MEASURED_TABLE_FITS).length).toBe(48);
    for (const [id, f] of Object.entries(MEASURED_TABLE_FITS) as [string, Record<string, any>][]) {
      expect(fitOfTable(f.table)?.id, id).toBe(id);
      expect(PULL_KINDS[f.kind], id).toBeTruthy();
      expect(existsSync(join(REPO_ROOT, f.generator)), id).toBe(true);
      expect(existsSync(join(REPO_ROOT, 'server', f.table)), id).toBe(true);
      expect(typeof f.cells, id).toBe('function');
      expect(Boolean(f.recent || (f.rowAdapter && DRIFT_ADAPTERS[f.rowAdapter])), id).toBe(true);
      expect(Date.parse(f.originalWindow.from) < Date.parse(f.originalWindow.to), id).toBe(true);
      expect(String(f.originalWindow.how).length, id).toBeGreaterThan(24);
    }
  });
  it('the drift read covers every fit: no table of a fit is left unread', () => {
    const t = targetsOf({ all: true });
    for (const f of Object.values(MEASURED_TABLE_FITS) as { table: string }[])
      expect(
        t.find((x: { table: string }) => x.table === f.table)?.fit ?? 'none',
        f.table
      ).not.toBe('none');
    expect(t.every((x: { adapter: string | null; fit: string | null }) => x.adapter || x.fit)).toBe(
      true
    );
  });
  it('parses a window, resolves a table by path or id, and refuses an output under server/', async () => {
    expect(
      refitArgs(['--table', 'x', '--window', '2026-12-01T00:00:00Z..2026-12-08T00:00:00Z'])
    ).toMatchObject({
      from: '2026-12-01T00:00:00Z',
      to: '2026-12-08T00:00:00Z',
    });
    expect(() => refitArgs(['--table', 'x'])).toThrow(/window/);
    expect(() => refitArgs(['--table', 'x', '--window', '2026-12-08..2026-12-01'])).toThrow(
      /empty/
    );
    expect(() =>
      refitArgs(['--table', 'x', '--reproduce', '--out', join(REPO_ROOT, 'server/src/engine')])
    ).toThrow(/never written under server/);
    expect(fitIdOf('src/engine/HorseOmahaPeopleRaiseFold.data.ts')).toBe('omaha-people-raise-fold');
    expect(fitIdOf('server/src/engine/HorseOmahaPeopleRaiseFold.data.ts')).toBe(
      'omaha-people-raise-fold'
    );
    expect(fitIdOf('omaha-defend-prior')).toBe('omaha-defend-prior');
    expect(fitIdOf('src/engine/HorseNotATable.json')).toBeNull();
    const errs: string[] = [];
    expect(
      await refitCli(['--table', 'src/engine/HorseNotATable.json', '--reproduce'], {
        stderr: (s: string) => errs.push(s),
        stdout: () => {},
      })
    ).toBe(64);
    await expect(
      refitTable('omaha-people-fold', {
        pages: tmp(),
        work: join(REPO_ROOT, 'server/src/engine/x'),
        horses: '',
        from: 'a',
        to: 'b',
      })
    ).rejects.toThrow(/never under server/);
  });
  it('the diff summary groups moved, thin, one-player and refit-only cells', () => {
    const rows = [
      { cell: 'a', status: 'DRIFTED' },
      { cell: 'b', status: 'IN' },
      { cell: 'c', status: 'THIN' },
      { cell: 'd', status: 'ONE_PLAYER' },
      { cell: 'e', status: 'NOT_SEEN' },
    ];
    const s = diffSummary(rows, { a: {}, b: {}, z: {} });
    expect(s.moved.length).toBe(1);
    expect(s).toMatchObject({ in: 1, thin: 1, notSeen: 1, onlyRefit: ['z'] });
    expect(s.onePlayer.map((x: { cell: string }) => x.cell)).toEqual(['d']);
  });
  it("the raise-fold adapter files a person's answer to a raise under every prefix cell, never a Horse's", () => {
    const a = DRIFT_ADAPTERS['omaha-people-raise-fold'];
    const row = (horse: boolean) => ({
      id: 'h1',
      gv: 'plo4',
      players: [
        { seat: 1, userId: 'p1', isHorse: horse },
        { seat: 2, userId: 'h2', isHorse: true },
      ],
      actions: [
        { seat: 1, stage: 'flop', action: 'bet', amount: 10, pot: 20, toCall: 0 },
        { seat: 2, stage: 'flop', action: 'raise', amount: 40, pot: 30, toCall: 10 },
        { seat: 1, stage: 'flop', action: 'fold', amount: 0, pot: 70, toCall: 30 },
      ],
    });
    const cells = a.answersOf(row(false), {}).map((x: { cell: string }) => x.cell);
    expect(cells[0]).toBe('plo4|flop');
    expect(cells.length).toBe(5);
    expect(
      a
        .answersOf(row(false), {})
        .every((x: { player: string; y: number }) => x.player === 'p1' && x.y === 1)
    ).toBe(true);
    expect(a.answersOf(row(true), {})).toEqual([]);
  });
});

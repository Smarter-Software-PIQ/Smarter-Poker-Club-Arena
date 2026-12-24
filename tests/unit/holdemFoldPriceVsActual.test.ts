/**
 * The weekly read of what the Hold'em fold tables price against what people did, by position (rivbluff24, 2026-12-22).
 * docs/horse-root-causes.d/holdem-river-bluff-fold-had-no-position-and-no-reader.md
 */
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  answersOfHands,
  exitOf,
  priceVersusActual,
  pricesOf,
  runCli,
} from '../../scripts/ops/holdem-fold-price-vs-actual.mjs';

/** A checked turn, then a half-pot river first bet by the Horse, first to act (oop) or after a check (ip). */
const hand = (id: string, person: string, oop: boolean, folds: boolean, street = 'river') => ({
  id,
  t: false,
  pl: [
    ['horse', true],
    [person, false],
  ],
  ac: [
    ...(oop ? [] : [[person, street, 'check', 0, 10, 0, 2]]),
    ['horse', street, 'bet', 5, 10, 0, 2],
    [person, street, folds ? 'fold' : 'call', folds ? 0 : 5, 15, 5, 2],
  ],
});
/** 20 people, 3 answers each, folding `n` of 5 people fully. */
const crowd = (oop: boolean, foldersOf5: number, street = 'river') =>
  Array.from({ length: 60 }, (_, i) =>
    hand(`${street}${oop}${i}`, `p${i % 20}`, oop, i % 5 < foldersOf5, street)
  );
const river = pricesOf().find((p: { id: string }) => p.id === 'river live');
const cellOf = (rows: Array<{ cell: string }>, cell: string) =>
  rows.find((r) => r.cell === cell) as unknown as Record<string, number | string | boolean>;

describe('the priced fold against the actual fold, by position', () => {
  it('an out-of-position crowd that calls is STALE and an in-position crowd that folds as priced is IN', () => {
    const answers = answersOfHands([...crowd(true, 1), ...crowd(false, 3)]);
    const rows = priceVersusActual(river, answers.river);
    const oop = cellOf(rows, 'oop chk');
    expect(oop.status).toBe('STALE');
    expect(oop.people).toBe(20);
    expect(oop.expected).toBeGreaterThan(0.5);
    expect(oop.actual).toBeCloseTo(0.2, 6);
    expect(cellOf(rows, 'ip chk').status).toBe('IN');
    // pooled over positions, as the drift read sees it, the same hands sit far closer to the price
    expect(Math.abs(Number(cellOf(rows, 'ip chk').diff))).toBeLessThan(0.1);
    const report = [{ option: river.option, rows }];
    expect(exitOf(report, { live: new Set([river.option]) })).toBe(11);
    expect(exitOf(report, { live: new Set() })).toBe(10);
    expect(exitOf(report, { live: null })).toBe(12);
  });

  it('one person is one unit, a thin or one-person cell is never judged, a Horse answer never counts', () => {
    const one = Array.from({ length: 40 }, (_, i) => hand(`o${i}`, 'solo', true, false));
    const many = Array.from({ length: 12 }, (_, i) => hand(`m${i}`, `q${i}`, true, i % 5 < 3));
    const rows = priceVersusActual(river, answersOfHands([...one, ...many]).river);
    expect(cellOf(rows, 'oop chk').status).toBe('THIN');
    const nine = priceVersusActual(river, answersOfHands(many.slice(0, 9).map((h) => h)).river);
    expect(cellOf(nine, 'oop chk').status).toBe('THIN');
    expect(exitOf([{ option: river.option, rows: nine }], { live: new Set() })).toBe(14);
    const horses = many.map((h) => ({ ...h, pl: h.pl.map(([u]) => [u, true]) }));
    expect(answersOfHands(horses).river).toHaveLength(0);
  });

  it('a stale turn cell the turn option does not bet on is a flag, never an act', () => {
    const turn = pricesOf().find((p: { id: string }) => p.id === 'turn live');
    const barrels = crowd(true, 0, 'turn').map((h) => ({
      ...h,
      ac: [['horse', 'flop', 'bet', 3, 4, 0, 2], ['x', 'flop', 'call', 3, 7, 3, 2], ...h.ac],
    }));
    const rows = priceVersusActual(turn, answersOfHands(barrels).turn);
    expect(cellOf(rows, 'oop agg').status).toBe('STALE');
    expect(cellOf(rows, 'oop agg').priced).toBe(false);
    expect(exitOf([{ option: turn.option, rows }], { live: new Set([turn.option]) })).toBe(10);
    const stabs = priceVersusActual(turn, answersOfHands(crowd(true, 0, 'turn')).turn);
    expect(exitOf([{ option: turn.option, rows: stabs }], { live: new Set([turn.option]) })).toBe(
      11
    );
  });

  it('the command prints every table and exits with the reading; a bad argument is usage', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'fold-vs-actual-'));
    writeFileSync(join(dir, 'a.json'), JSON.stringify([...crowd(true, 1), ...crowd(false, 3)]));
    const lines: string[] = [];
    const io = { stdout: (s: string) => lines.push(s), stderr: () => {} };
    const args = ['--hands-dir', dir, '--live-options', 'holdemRiverBluffIsPricedOnPeople'];
    expect(await runCli(args, io)).toBe(11);
    expect(lines.join('\n')).toMatch(/STALE oop chk +priced 60% folded 20%/);
    expect(await runCli(['--nope'], io)).toBe(64);
  });
});

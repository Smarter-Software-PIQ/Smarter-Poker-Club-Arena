/**
 * LAW: AN OPTION WHOSE DECISIONS THE LIVE CLIENT REFUSES CANNOT BE SWITCHED ON OR WATCHED (huopen3, 2026-12-28;
 * server/src/engine/everyPreflopOptionPassesTheRouteGates.law.test.ts, its lists file, knownRefused).
 * The live client checks the receipt of every decision and refuses one the public state does not fit; the seat then
 * checks or folds. Eight options, all off, answer after the decision is complete and lose its receipt. The switch tool
 * refuses every state but off for an option on that list, a rollback included, and refuses when the list cannot be read.
 */
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { evaluatePreflight } from '../scripts/ops/horse-option-switch-lib.mjs';
import { resolveKnownRefused } from '../scripts/ops/horse-option-switch.mjs';

const ROOT = resolve(__dirname, '..');
const LISTS = 'server/src/engine/everyPreflopOptionPassesTheRouteGates.lists.json';
const readFile = (p: string): string => readFileSync(join(ROOT, p), 'utf8');
const CODE = 'DECISIONS_REFUSED_LIVE';
// a list of this test's own, so the law stands on the day the repaired options leave the real one
const listed = (p: string): string =>
  p === LISTS
    ? JSON.stringify({
        knownRefused: { aRefusedOption: 'it loses its receipt' },
        refusedElsewhere: { refusedOffTheGrid: 'it contradicts its record' },
        recordLost: { losesItsRecord: 'nobody could explain the hand' },
      })
    : '';
const codes = (
  option: string,
  targetState: string,
  read: (p: string) => string,
  more: Record<string, unknown> = {}
): string[] =>
  evaluatePreflight({
    option,
    targetState,
    authorityEvidence: 'met',
    knownRefused: resolveKnownRefused(option, { readFile: read }),
    ...more,
  }).failures.map((f: { code: string }) => f.code);
const STATES = ['shadow', 'on_shadow', 'on'];

describe('an option the live client refuses gets no row', () => {
  it('on and every watched state are refused, a rollback included; off is always allowed', () => {
    for (const option of ['aRefusedOption', 'refusedOffTheGrid', 'losesItsRecord']) {
      for (const state of STATES) {
        expect(codes(option, state, listed), state).toContain(CODE);
        expect(codes(option, state, listed, { isRollback: true }), state).toContain(CODE);
      }
      expect(codes(option, 'off', listed)).not.toContain(CODE);
    }
  });

  it('an option that is not on the list is not touched', () => {
    for (const state of STATES)
      expect(codes('anotherOption', state, listed), state).not.toContain(CODE);
  });

  it('a list that is gone, broken or without its field refuses; off is still allowed', () => {
    const bad: Array<(p: string) => string> = [
      () => {
        throw new Error('gone');
      },
      () => 'not json',
      () => '{}',
      () => JSON.stringify({ knownRefused: {} }),
    ];
    for (const read of bad) {
      for (const state of STATES)
        expect(codes('anotherOption', state, read), state).toContain(CODE);
      expect(codes('anotherOption', 'off', read)).not.toContain(CODE);
    }
  });

  it('every option of the real list is refused on this tree', () => {
    const lists = JSON.parse(readFile(LISTS));
    const real = ['knownRefused', 'refusedElsewhere', 'recordLost'].flatMap((l) =>
      Object.keys(lists[l])
    );
    for (const option of real) expect(codes(option, 'on', readFile), option).toContain(CODE);
  });

  it('the CLI hands the list to the check for every write', () => {
    expect(readFile('scripts/ops/horse-option-switch.mjs')).toMatch(
      /knownRefused:\s*safeState === 'off' \? null : resolveKnownRefused\(safeOpt, \{ readFile: deps\.readFile \}\)/
    );
  });
});

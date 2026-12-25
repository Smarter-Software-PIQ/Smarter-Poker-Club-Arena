/**
 * LAW: AN OPTION THAT PRICES ON A TABLE WHOSE POOLING THE DATA REFUTE CANNOT BE SWITCHED ON (engine27, 2026-12-23;
 * docs/horse-fitted-shades.json openRefutations; server/src/engine/aFittedShadeDeclaresWhatItPools.law.test.ts E).
 * The river who-continues table pools the stronger and the weaker half of a band, and answered bets win 0.04 more and
 * 0.05 less than its cell there (p < 0.0001). It is on record as refuted, never as valid, and the switch tool refuses
 * every state but off, a rollback included, until a table that does not pool them replaces it.
 */
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { evaluatePreflight } from '../scripts/ops/horse-option-switch-lib.mjs';
import { resolveRefutedPooling } from '../scripts/ops/horse-option-switch.mjs';

const ROOT = resolve(__dirname, '..');
const readFile = (p: string): string => readFileSync(join(ROOT, p), 'utf8');
const OPTION = 'omahaRiverOpeningBetIsPricedOnWhoContinues';
const codes = (option: string, targetState: string, more: Record<string, unknown> = {}) => {
  const r = evaluatePreflight({
    option,
    targetState,
    authorityEvidence: 'met',
    refutedPooling: resolveRefutedPooling(option, { readFile }),
    ...more,
  });
  return {
    failures: r.failures.map((f: { code: string }) => f.code),
    warnings: r.warnings.map((f: { code: string }) => f.code),
  };
};

describe('an option on a refuted pooling stays off', () => {
  it('every state but off is refused, and a rollback or a met authority does not open it', () => {
    for (const state of ['shadow', 'on_shadow', 'on']) {
      expect(codes(OPTION, state).failures, state).toContain('TABLE_POOLS_WHAT_DIFFERS');
      expect(codes(OPTION, state, { isRollback: true }).failures, state).toContain(
        'TABLE_POOLS_WHAT_DIFFERS'
      );
    }
    expect(codes(OPTION, 'off').failures).not.toContain('TABLE_POOLS_WHAT_DIFFERS');
  });

  it('an option on another table is not touched, and an unreadable record says so', () => {
    expect(codes('holdemCashPreflopAllInCallIsPriced', 'on').failures).not.toContain(
      'TABLE_POOLS_WHAT_DIFFERS'
    );
    const bad = resolveRefutedPooling(OPTION, {
      readFile: () => {
        throw new Error('gone');
      },
    });
    expect(codes(OPTION, 'on', { refutedPooling: bad }).warnings).toContain(
      'REFUTED_POOLINGS_UNREADABLE'
    );
  });

  it('the CLI hands the record to the check for every write', () => {
    expect(readFile('scripts/ops/horse-option-switch.mjs')).toMatch(
      /refutedPooling:\s*safeState === 'off' \? null : resolveRefutedPooling\(safeOpt, \{ readFile: deps\.readFile \}\)/
    );
  });
});

/**
 * LAW - THE HORSE FIELD FITS THE GUARANTEE THROUGH ONE RULE (owner order 2026-12-31)
 *
 * WHY IT WAS WRONG. The owner's December 22 ruling (a guarantee counts every
 * paid entry, rebuys and add-ons included) was written into the fleet as
 * isGuaranteedBountyMtt and called directly at two places in
 * HorseOverlayGuard.ts, so it applied to bounty events only: a guaranteed
 * rebuy event (the Nightly 35K) kept taking Horse entries after its pool had
 * covered the guarantee and averaged 63,806 on a 35,000 guarantee. The free
 * entry field was two constants (400 and 600) read where the field was
 * planned, so a Free Buy opened with 400 to 600 Horses for 10 to 14 real
 * players and no setting could change it.
 *
 * WHAT HOLDS NOW. One function decides which events the ruling covers
 * (guaranteeCountsEveryPaidEntry) and one reads the published field
 * (horseFieldSettingsFrom). This law fails if a caller goes round either.
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const read = (p: string) =>
  readFileSync(resolve(here, p), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/[^\n]*/g, '');
const GUARD = read('HorseOverlayGuard.ts');
const RECURRING = read('TournamentRecurringService.ts');
const SERVER = read('../GameServer.ts');
const PLAN = read('mttHorseArrivalPlan.ts');
const REGISTRY = read('../engine/runtimeSettings/registry.ts');

/** The whole call that opens at `at`: to the parenthesis that closes it. */
const callAt = (src: string, at: number): string => {
  const open = src.indexOf('(', at);
  let depth = 0;
  for (let i = open; i < src.length; i += 1) {
    if (src[i] === '(') depth += 1;
    else if (src[i] === ')') {
      depth -= 1;
      if (depth === 0) return src.slice(at, i + 1);
    }
  }
  throw new Error('unclosed call');
};

describe('the Horse field fits the guarantee through one rule', () => {
  it('the overlay guard asks the one rule, never the bounty-only test', () => {
    expect(GUARD).not.toMatch(/isGuaranteedBountyMtt\s*\(/);
    expect(GUARD.match(/guaranteeCountsEveryPaidEntry\s*\(/g)?.length ?? 0).toBeGreaterThanOrEqual(
      2
    );
    expect(GUARD).toMatch(
      /guaranteeCountsEveryPaidEntry\(\s*horseFieldSettingsFrom\(engineRuntimeSettings\(\)\.current\(\)\)/
    );
  });

  it('every caller that plans a pre-start field passes the published free field', () => {
    for (const [name, src] of [
      ['TournamentRecurringService.ts', RECURRING],
      ['GameServer.ts', SERVER],
    ] as const) {
      const starts = [...src.matchAll(/=\s*mttPrestartHorseTarget\(\{/g)].map((m) => m.index ?? 0);
      expect(starts.length, name).toBeGreaterThanOrEqual(1);
      for (const at of starts) {
        expect(callAt(src, at), name).toMatch(
          /freeFieldRange:\s*horseFieldSettingsFrom\(engineRuntimeSettings\(\)\.current\(\)\)\s*\.freeEntryField\b/
        );
      }
    }
  });

  it('the plan takes the free field as an argument', () => {
    expect(PLAN).toMatch(/export function mttPrestartPlan\([^)]*freeRange\?/);
  });

  it('the three settings stay registered', () => {
    for (const key of [
      'tournamentSupply.guaranteeCountsRebuyEntries',
      'tournamentSupply.freeEntryFieldMin',
      'tournamentSupply.freeEntryFieldMax',
    ]) {
      expect(REGISTRY).toContain(`'${key}'`);
    }
  });
});

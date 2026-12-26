/**
 * LAW: AN OPTION THAT PRICES ON A POOLED CURVE WRITTEN INTO ENGINE CODE, NEVER TESTED AGAINST PEOPLE, DOES NOT ACT
 * (PLO lane worker sweepB, 2026-12-25; docs/horse-fitted-shades.json populationPoolings.builtInCurves).
 *
 * The switch tool holds an option off when a measured TABLE it reads is refuted against people (check 11f), and every
 * measured table is a file with a record. The two river response curves of the river bet package are neither: they are
 * constants inside HorseOmahaRiverFirstToActBet.ts and HorseOmahaRiverCheckedToBet.ts, fitted on people and Horses
 * together. No record named them, so nothing would have stopped the package from being switched on over them.
 *
 * Law 3 then found two more in the Omaha math core on its first run (how often strong hands are checked; how much equity
 * is realised), never split by who played them either.
 *
 *  1. on and on_shadow are refused for every option of such a curve, a rollback and a met authority included;
 *     watch-only is allowed and says why; off is free.
 *  2. the record is about real code: the constant is exported by the file, and every option has its authority file.
 *  3. THE CLASS: an engine file that says its cells hold "every player pooled" and exports a constant of counted cells
 *     has that constant on record, so the next such curve cannot arrive unseen.
 *  4. a record that is missing or hollow refuses an acting state.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { evaluatePreflight } from '../scripts/ops/horse-option-switch-lib.mjs';
import { resolveRefutedPopulations } from '../scripts/ops/horse-option-switch.mjs';

const ROOT = resolve(__dirname, '..');
const readFile = (p: string): string => readFileSync(join(ROOT, p), 'utf8');
const SHADES = 'docs/horse-fitted-shades.json';
const DECLARED = 'server/src/engine/horseOptions/declared';
const listDeclared = () =>
  readdirSync(join(ROOT, DECLARED))
    .filter((x) => x.endsWith('.json'))
    .map((x) => ({ file: `${DECLARED}/${x}`, json: JSON.parse(readFile(`${DECLARED}/${x}`)) }));
const HELD = 'CURVE_UNTESTED_AGAINST_PEOPLE';
const WATCH = 'CURVE_UNTESTED_AGAINST_PEOPLE_WATCH_ONLY';
const curves = JSON.parse(readFile(SHADES)).populationPoolings.builtInCurves as Record<
  string,
  { options: string[]; untested: string; closes: string }
>;
const options = [...new Set(Object.values(curves).flatMap((c) => c.options))];
const codes = (option: string, targetState: string, more: object = {}, read = readFile) => {
  const r = evaluatePreflight({
    option,
    targetState,
    authorityEvidence: 'met',
    refutedPopulations: resolveRefutedPopulations(option, { readFile: read, listDeclared }),
    ...more,
  });
  return {
    failures: r.failures.map((f: { code: string }) => f.code),
    warnings: r.warnings.map((f: { code: string }) => f.code),
  };
};
/** the exported constants of counted cells ("n: 69") in a file that says its cells pool every player */
const pooledCurvesIn = (text: string): string[] =>
  !/every player pooled/i.test(text)
    ? []
    : text
        .split(/^export const /m)
        .slice(1)
        // the constant's own literal, not what follows it: it opens an object or a list and ends at its first
        // closing line at the margin
        .filter(
          (c) =>
            /[{[(]\s*$/.test(c.slice(0, (c.indexOf('\n') + 1 || c.length) - 1)) ||
            /=\s*Object\.freeze\(/.test(c.split(/^[}\])]+(?: as const)?;?\s*$/m)[0]!)
        )
        .filter(
          (c) => (c.split(/^[}\])]+(?: as const)?;?\s*$/m)[0]!.match(/\bn: \d+/g) ?? []).length >= 4
        )
        .map((c) => /^[A-Za-z0-9_]+/.exec(c)![0]);

describe('LAW: an option on an untested built-in curve does not act', () => {
  it('1. every option of the river package is held at watch-only', () => {
    expect(options).toEqual(
      expect.arrayContaining([
        'omahaRiverFirstToActBetIsPriced',
        'omahaRiverCheckedToBetIsMeasured',
        'omahaRiverBetFoldIsHisRecord',
        'omahaRiverBetFoldIsPeopleMeasured',
        'omahaRiverBetCheckIsHisRecord',
      ])
    );
    for (const o of options) {
      for (const state of ['on', 'on_shadow']) {
        expect(codes(o, state).failures, `${o} ${state}`).toContain(HELD);
        expect(codes(o, state, { isRollback: true }).failures, `${o} rollback`).toContain(HELD);
      }
      expect(codes(o, 'shadow').failures, o).not.toContain(HELD);
      expect(codes(o, 'shadow').warnings, o).toContain(WATCH);
      const off = codes(o, 'off');
      expect([...off.failures, ...off.warnings].filter((c) => c.startsWith('CURVE_'))).toEqual([]);
    }
    expect(codes('holdemCashPreflopAllInCallIsPriced', 'on').failures).not.toContain(HELD);
  });

  it('2. the record names real constants and registered options', () => {
    for (const [key, c] of Object.entries(curves)) {
      const [file, name] = key.split('#') as [string, string];
      expect(readFile(`server/${file}`), key).toMatch(new RegExp(`^export const ${name}\\b`, 'm'));
      for (const o of c.options)
        expect(readFile(`docs/horse-option-authority.d/${o}.md`), o).toContain('- Off status:');
      expect(c.untested.length, key).toBeGreaterThan(80);
      expect(c.closes.length, key).toBeGreaterThan(40);
    }
  });

  it('3. no engine file carries such a curve that is not on record', () => {
    const dir = 'server/src/engine';
    const found = readdirSync(join(ROOT, dir), { recursive: true })
      .map(String)
      .filter((f) => f.endsWith('.ts') && !/\.test\.|\.test-support\.|\.data\.ts$/.test(f))
      .flatMap((f) => pooledCurvesIn(readFile(`${dir}/${f}`)).map((n) => `src/engine/${f}#${n}`));
    expect(found.sort()).toEqual(Object.keys(curves).sort());
    // the reader finds one when it is there
    const sample =
      '/** every player pooled */\nexport const NEW_CURVE = Object.freeze({\n' +
      '  { n: 10 },\n'.repeat(4) +
      '});\n';
    expect(pooledCurvesIn(sample)).toEqual(['NEW_CURVE']);
  });

  it('4. a missing or hollow record refuses an acting state', () => {
    const changed = (edit: (p: Record<string, unknown>) => void) => (p: string) => {
      if (p !== SHADES) return readFile(p);
      const j = JSON.parse(readFile(p));
      edit(j.populationPoolings);
      return JSON.stringify(j);
    };
    const gone = changed((p) => delete p.builtInCurves);
    const hollow = changed((p) => {
      for (const c of Object.values(p.builtInCurves as typeof curves)) c.options = [];
    });
    for (const read of [gone, hollow])
      expect(codes(options[0]!, 'on', {}, read).failures).toContain(
        'REFUTED_POPULATIONS_UNREADABLE'
      );
  });
});

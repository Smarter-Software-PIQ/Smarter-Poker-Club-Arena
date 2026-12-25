/**
 * LAW: A TABLE REFUTED AGAINST PEOPLE NAMES EVERY MODULE THAT READS IT, AND THE OPTION EACH READS IT FOR
 * (PLO lane worker pooled39, 2026-12-25; docs/horse-fitted-shades.json populationPoolings.refuted[...].readers;
 * docs/horse-root-causes.d/a-refuted-table-had-readers-its-record-did-not-name.md).
 *
 * The record of a refuted table lists the options that read it, and the switch tool holds exactly those. Two readers
 * were missing the day the records were written: the all-in call priced on prize value reads the jam range by role
 * through two functions of the exact-head module, and the satellite seat price reads the re-shove answers through
 * two functions of the re-shove module. Both import a FUNCTION, not the table, so a search for the table's importers
 * found neither. The record now names the functions the table is read through; this law finds every engine module
 * that uses one of them and wants each named with its options. A new module that starts to read a refuted table fails
 * here until it is named, and naming it puts its option under the switch tool's check.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = resolve(__dirname, '..');
const ENGINE = join(ROOT, 'server/src/engine');
/** On record before this law, readers not traced by function. By name; only shrinks. */
const READERS_NOT_TRACED = ['src/engine/HorseHoldemTournamentRaiseDefencePriors.data.ts'];
interface Readers {
  symbols: string[];
  modules: Record<string, string[]>;
}
const refuted = JSON.parse(readFileSync(join(ROOT, 'docs/horse-fitted-shades.json'), 'utf8'))
  .populationPoolings.refuted as Record<string, { options: string[]; readers?: Readers }>;
const sources = readdirSync(ENGINE)
  .filter((f) => f.endsWith('.ts') && !/\.test(-support)?\.ts$/.test(f) && !f.endsWith('.data.ts'))
  .map((f) => ({ f, text: readFileSync(join(ENGINE, f), 'utf8') }));
/** The engine modules that use one of the symbols (as a whole word). */
function usersOf(symbols: readonly string[], files = sources): string[] {
  const res = symbols.map((s) => new RegExp(`\\b${s}\\b`));
  return files
    .filter((x) => res.some((re) => re.test(x.text)))
    .map((x) => x.f)
    .sort();
}
function readerProblems(
  path: string,
  r: { options: string[]; readers?: Readers },
  files = sources
): string[] {
  if (!r.readers) return [`${path}: names no functions it is read through (readers)`];
  const { symbols, modules } = r.readers;
  if (!Array.isArray(symbols) || symbols.length === 0) return [`${path}: readers.symbols is empty`];
  const out: string[] = [];
  const found = usersOf(symbols, files);
  for (const f of found)
    if (!modules[f])
      out.push(`${path}: ${f} reads it (through ${symbols.join(' / ')}) and is not named`);
  for (const [f, options] of Object.entries(modules)) {
    if (!found.includes(f)) out.push(`${path}: ${f} is named and does not read it`);
    if (!Array.isArray(options) || options.length === 0) out.push(`${path}: ${f} names no option`);
    for (const o of options ?? [])
      if (!r.options.includes(o))
        out.push(`${path}: ${f} reads it for ${o}, which the refutation does not hold`);
  }
  const named = new Set(Object.values(modules).flat());
  for (const o of r.options)
    if (!named.has(o))
      out.push(`${path}: ${o} is held and no module is named as reading it for it`);
  return out;
}

describe('a refuted table names every reader', () => {
  it('every refuted table names the functions it is read through, or is on the list that only shrinks', () => {
    for (const [path, r] of Object.entries(refuted)) {
      if (READERS_NOT_TRACED.includes(path)) {
        expect(r.readers, `${path}: traced now, remove it from the list`).toBeUndefined();
        continue;
      }
      expect(readerProblems(path, r), path).toEqual([]);
    }
    for (const path of READERS_NOT_TRACED) expect(Object.keys(refuted), path).toContain(path);
  });

  it('the two readers that were missed are held', () => {
    expect(refuted['src/engine/HorseHoldemTournamentJamByRole.data.ts']!.options).toContain(
      'holdemTournamentAllInCallIsPricedOnPrizeAndOverCalls'
    );
    expect(
      refuted['src/engine/HorseHoldemTournamentShortStackReshoveOverCalls.data.ts']!.options
    ).toContain('satelliteShortStackAllInIsPricedOnSeatProbability');
  });

  it('the check fails on the records as they were, on a new reader and on a name that reads nothing', () => {
    const path = 'src/engine/HorseHoldemTournamentJamByRole.data.ts';
    const r = refuted[path]!;
    expect(readerProblems(path, { options: r.options })).toHaveLength(1);
    // the record as it was: the all-in call module not named, its option not held
    const was = {
      options: ['holdemTournamentKnockoutHeadIsExactAndTheJamIsReadByRole'],
      readers: {
        symbols: r.readers!.symbols,
        modules: Object.fromEntries(
          Object.entries(r.readers!.modules).filter(
            ([f]) => f !== 'HorseHoldemTournamentAllInCallPrize.ts'
          )
        ),
      },
    };
    expect(readerProblems(path, was).join(' ')).toContain(
      'HorseHoldemTournamentAllInCallPrize.ts reads it'
    );
    // a module that starts to use the function tomorrow
    const tomorrow = [
      ...sources,
      { f: 'HorseSomethingNew.ts', text: 'const x = jamByRoleRead(role, depth, behind, hand);' },
    ];
    expect(readerProblems(path, r, tomorrow).join(' ')).toContain('HorseSomethingNew.ts reads it');
    // a module named that does not use it, an option the refutation does not hold, a held option nobody reads it for
    const extra = {
      ...r,
      readers: { ...r.readers!, modules: { ...r.readers!.modules, 'HorsePreflop.ts': r.options } },
    };
    expect(readerProblems(path, extra).join(' ')).toContain('does not read it');
    const stray = {
      ...r,
      readers: {
        ...r.readers!,
        modules: { ...r.readers!.modules, 'HorseLogic.ts': ['anotherOption'] },
      },
    };
    expect(readerProblems(path, stray).join(' ')).toContain('does not hold');
    expect(
      readerProblems(path, { ...r, options: [...r.options, 'aHeldOptionNobodyReadsFor'] }).join(' ')
    ).toContain('no module is named');
  });
});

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
 *
 * Three more readers were missing when the rest of the list was tested (pooled42, 2026-12-25): the prize price reads
 * the opener's measured fold inside HorseLogic, the all-in 4-bet price and the by-hand-class price read the size-keyed
 * re-raise table. The search also saw too little and too much: it read the engine folder and none below it (the math
 * core reads two refuted tables), and it counted a function named in a sentence as a reader. It now walks every folder
 * and counts identifiers of the code; and a module that imports the table file itself is named too.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const ROOT = resolve(__dirname, '..');
const ENGINE = join(ROOT, 'server/src/engine');
/** On record before this law, readers not traced by function. By name; only shrinks. */
const READERS_NOT_TRACED = ['src/engine/HorseHoldemTournamentRaiseDefencePriors.data.ts'];
/** Modules that cut a stored record from a refuted table and decide nothing. By name; the option that reads the record is held. */
const RECORD_ONLY = ['opponentHud/ShownJamRecord.ts'];
interface Readers {
  symbols: string[];
  modules: Record<string, string[]>;
  /** a module that reads the table to write a record, for no option, and why nothing decides on it */
  recordOnly?: Record<string, string>;
}
const refuted = JSON.parse(readFileSync(join(ROOT, 'docs/horse-fitted-shades.json'), 'utf8'))
  .populationPoolings.refuted as Record<string, Refuted>;
interface Refuted {
  options: string[];
  readers?: Readers;
  /** options that read a refuted number and are not held, with the reason (on before it, or another game) */
  readButNotHeld?: Record<string, string>;
}
interface Source {
  f: string;
  text: string;
}
const walk = (dir: string, at = ''): Source[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory()
      ? walk(join(dir, e.name), `${at}${e.name}/`)
      : e.name.endsWith('.ts') &&
          !/\.test(-support)?\.ts$/.test(e.name) &&
          !e.name.endsWith('.data.ts')
        ? [{ f: at + e.name, text: readFileSync(join(dir, e.name), 'utf8') }]
        : []
  );
const sources = walk(ENGINE);
/** Is one of the names an identifier of this code (a comment or a sentence in a string is not)? */
const parsed = new Map<string, Set<string>>();
function identifiersOf(x: Source): Set<string> {
  const key = `${x.f}\n${x.text.length}`;
  const known = parsed.get(key);
  if (known) return known;
  const out = new Set<string>();
  const visit = (n: ts.Node): void => {
    if (ts.isIdentifier(n)) out.add(n.text);
    ts.forEachChild(n, visit);
  };
  visit(ts.createSourceFile(x.f, x.text, ts.ScriptTarget.Latest, false));
  parsed.set(key, out);
  return out;
}
/** The engine modules that use one of the symbols, or import the table file itself. */
function usersOf(symbols: readonly string[], files = sources, table = ''): string[] {
  const res = symbols.map((s) => new RegExp(`\\b${s}\\b`));
  const file = table.split('/').pop()!.replace(/\.ts$/, '.js').replaceAll('.', '\\.');
  const imports = new RegExp(`(?:from|import\\(|\\w+Table\\()\\s*['"](?:[^'"]*/)?${file}['"]`);
  return files
    .filter(
      (x) =>
        (file !== '' && imports.test(x.text)) ||
        (res.some((re) => re.test(x.text)) && symbols.some((s) => identifiersOf(x).has(s)))
    )
    .map((x) => x.f)
    .sort();
}
function readerProblems(path: string, r: Refuted, files = sources): string[] {
  if (!r.readers) return [`${path}: names no functions it is read through (readers)`];
  const { symbols, modules } = r.readers;
  if (!Array.isArray(symbols) || symbols.length === 0) return [`${path}: readers.symbols is empty`];
  const out: string[] = [];
  const found = usersOf(symbols, files, path);
  for (const [f, why] of Object.entries(r.readers.recordOnly ?? {}))
    if (!RECORD_ONLY.includes(f) || !found.includes(f) || modules[f] || why.length < 60)
      out.push(`${path}: ${f} is not a named record-only reader with its reason`);
  for (const f of found)
    if (!modules[f] && !r.readers.recordOnly?.[f])
      out.push(`${path}: ${f} reads it (through ${symbols.join(' / ')}) and is not named`);
  for (const [f, options] of Object.entries(modules)) {
    if (!found.includes(f)) out.push(`${path}: ${f} is named and does not read it`);
    if (!Array.isArray(options) || options.length === 0) out.push(`${path}: ${f} names no option`);
    for (const o of options ?? [])
      if (!r.options.includes(o) && !r.readButNotHeld?.[o])
        out.push(`${path}: ${f} reads it for ${o}, which the refutation does not hold`);
  }
  const named = new Set(Object.values(modules).flat());
  for (const o of r.options)
    if (!named.has(o))
      out.push(`${path}: ${o} is held and no module is named as reading it for it`);
  for (const o of Object.keys(r.readButNotHeld ?? {}))
    if (!named.has(o)) out.push(`${path}: ${o} is excused and no module is named as reading it`);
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

  it('the three readers found with the rest of the list are held, the math core is seen, a sentence is not', () => {
    const at = (t: string) => refuted[`src/engine/${t}`]!;
    expect(at('HorseHoldemTournamentOpenerFoldToJam.data.ts').options).toContain(
      'holdemTournamentAllInIsPricedOnPrizeAgainstThePlayersInvolved'
    );
    const sized = at('HorseHoldemTournamentReraisedOpener.data.ts').options;
    expect(sized).toContain('holdemTournamentReraisedOpenerAllInIsRobustlyPriced');
    expect(sized).toContain('holdemTournamentReraisedOpenerIsPricedByHandClass');
    const core = 'src/engine/omahaMathCore/publicTables.v4-pooled.json';
    const inFolder = usersOf(
      ['omahaMathCoreRule', 'responseTo', 'wagerNonValue', 'preflopFreq', 'preflopFoldToRaise'],
      sources,
      core
    );
    expect(inFolder).toContain('omahaMathCore/OmahaMathCoreTables.ts');
    // the search before: the engine folder alone
    expect(
      usersOf(
        ['omahaMathCoreRule', 'responseTo', 'wagerNonValue', 'preflopFreq', 'preflopFoldToRaise'],
        sources.filter((x) => !x.f.includes('/'))
      )
    ).toEqual(['HorseLogic.ts']);
    const said = { f: 'HorseSaid.ts', text: "// jamByRoleRead\nconst note = 'jamByRoleRead';" };
    expect(usersOf(['jamByRoleRead'], [said])).toEqual([]);
    const past = { f: 'HorsePast.ts', text: "import t from './publicTables.v4-pooled.json';" };
    expect(usersOf(['nothing'], [past], core)).toEqual(['HorsePast.ts']);
    // the fourth: a record cut from the jam table one folder down; it is named, and only it may be record-only
    const jam = 'src/engine/HorseHoldemTournamentJamByRole.data.ts';
    const held = refuted[jam]!;
    const unnamed = { ...held, readers: { ...held.readers!, recordOnly: undefined } };
    expect(readerProblems(jam, unnamed).join(' ')).toContain('ShownJamRecord.ts reads it');
    const excuse = 'it only writes a record, and nothing at all that decides reads that record';
    const modules = Object.fromEntries(
      Object.entries(held.readers!.modules).filter(
        ([f]) => f !== 'HorseHoldemTournamentAllInCallPrize.ts'
      )
    );
    const excused = {
      ...held,
      readers: {
        ...held.readers!,
        modules,
        recordOnly: {
          ...held.readers!.recordOnly,
          'HorseHoldemTournamentAllInCallPrize.ts': excuse,
        },
      },
    };
    expect(readerProblems(jam, excused).join(' ')).toContain('is not a named record-only reader');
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

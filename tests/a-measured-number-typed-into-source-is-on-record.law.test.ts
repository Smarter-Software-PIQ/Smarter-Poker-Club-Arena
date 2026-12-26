/**
 * LAW: A MEASURED NUMBER TYPED INTO SOURCE IS ON RECORD
 * (PLO lane worker sweepD, 2026-12-25; docs/horse-root-causes.d/a-measured-number-typed-into-source-had-no-record.md).
 *
 * The laws on measured tables read .json and .data.ts files. The fold rates two read options shrink toward sat in
 * HorseMind.ts as plain constants, fitted on Horses and people together; people fold less, and neither the pooling law
 * nor the switch tool could say so. This law walks every engine source HorseLogic reaches, finds each number that
 * looks like a measurement of play, and wants its record: whose play, what was counted, and for Horses and people
 * counted together the state of the test that they play alike. A bound, tolerance, size or design choice is listed as
 * a rule with its reason. What the finder cannot see is written at the top of scripts/ops/horse-inline-measured-lib.mjs.
 *   A  every number found has exactly one record, and every record names a number that is there;
 *   B  the numbers of 2026-12-25 are a frozen list no new one joins: a new one states its window, its options and its
 *      population test, and is never "assumed";
 *   C  a number refuted against people is in docs/horse-fitted-shades.json, where the switch tool reads it;
 *   D  the check itself fails on a planted number, on a stale record and on the records as they were (none).
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import {
  INLINE_FROZEN_FILE,
  INLINE_RECORDS_DIR,
  inlineCandidates,
  inlineRecordProblems,
  runtimeImports,
} from '../scripts/ops/horse-inline-measured-lib.mjs';

const ROOT = resolve(__dirname, '..');
const SERVER = join(ROOT, 'server');
const json = (p: string) => JSON.parse(readFileSync(join(ROOT, p), 'utf8'));
/** sha256 of the frozen names joined by newlines: names leave the records, never this list, and none is added. */
const FROZEN_SHA256 = '19ad31f5f4433a5734bae12e7720b80dafa2cec11546bcd9f4bac2dc694a9a2a';

interface Rec {
  source: string;
  measured?: Record<string, { whose: string; populations?: string; options?: string[] }>;
  assumed?: Record<string, string | { why: string; populations: string }>;
  rules?: Record<string, string>;
}
const shades = json('docs/horse-fitted-shades.json');
const refuted = new Set(
  Object.keys(shades.populationPoolings.refuted).filter((k) => k.includes('#'))
);
/** shade constants have their own registry (law A of aFittedShadeDeclaresWhatItPools) */
const onRecordElsewhere = new Set(Object.keys(shades.shades));
const frozenNames: string[] = json(INLINE_FROZEN_FILE).names;
const lists = { frozen: new Set(frozenNames), refuted };

/** Every engine source HorseLogic reaches at run time (data tables have their own registry), with its candidates. */
const reached = new Map<string, { name: string; line: number }[]>();
{
  const seen = new Set<string>();
  const queue = [join(SERVER, 'src/engine/HorseLogic.ts')];
  while (queue.length) {
    const file = queue.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    const text = readFileSync(file, 'utf8');
    for (const spec of runtimeImports(ts, file, text) as string[]) {
      if (!spec.startsWith('.')) continue;
      const base = resolve(dirname(file), spec.replace(/\.js$/, ''));
      const next = [`${base}.ts`, join(base, 'index.ts')].find((p) => existsSync(p));
      if (next) queue.push(next);
    }
    const source = relative(SERVER, file);
    if (source.startsWith('src/engine/') && !source.endsWith('.data.ts'))
      reached.set(
        source,
        inlineCandidates(ts, file, text).filter(
          (c: { name: string }) => !onRecordElsewhere.has(c.name)
        )
      );
  }
}
const records = new Map<string, Rec>(
  readdirSync(join(ROOT, INLINE_RECORDS_DIR))
    .filter((f) => f.endsWith('.json'))
    .map((f) => json(`${INLINE_RECORDS_DIR}/${f}`) as Rec)
    .map((r) => [r.source, r])
);
const problemsOf = (from: Map<string, Rec>): string[] =>
  [...new Set([...reached.keys(), ...from.keys()])].flatMap((s) =>
    inlineRecordProblems(s, reached.get(s) ?? [], from.get(s), lists)
  );

describe('a measured number typed into source is on record', () => {
  it('A, B, C: every number found has one valid record, and every record names a number that is there', () => {
    expect(reached.size).toBeGreaterThan(300);
    expect([...reached.values()].flat().length).toBeGreaterThan(300);
    expect(problemsOf(records)).toEqual([]);
  });

  it('B: the frozen list is the one of 2026-12-25', () => {
    expect(
      createHash('sha256')
        .update([...frozenNames].sort().join('\n'))
        .digest('hex')
    ).toBe(FROZEN_SHA256);
  });

  it('C: the two priors that started the law are refuted, and the switch tool reads them there', () => {
    expect(refuted.size).toBeGreaterThanOrEqual(9);
    for (const [name, option] of [
      ['RESPONSE_READ_PRIOR', 'readShrinkResponse'],
      ['SCOPED_SHRINK_PRIOR', 'readScopedShrink'],
    ] as const) {
      const key = `src/engine/HorseMind.ts#${name}`;
      expect(shades.populationPoolings.refuted[key].options).toEqual([option]);
      expect(records.get('src/engine/HorseMind.ts')!.measured![name]!.populations).toBe('refuted');
    }
  });

  it('C: the seven tested next are refuted in both records, the four nobody had measured among them', () => {
    for (const [source, name, kind] of [
      ['HorseOmahaReraisedPotPricedRule', 'RERAISED_POT_PRIOR', 'measured'],
      ['HorseMind', 'OMAHA_EV_FOLD_MODEL', 'measured'],
      ['HorseOmahaStrongHandCheck', 'OMAHA_STRONG_HAND_CHECK_FOLD_POPULATION', 'measured'],
      ['HorseOmahaFacingBetEv', 'OMAHA_EV_BEHIND_SHARE', 'assumed'],
      ['HorseOmahaFacingBetEv', 'OMAHA_EV_CALLER_SHARE', 'assumed'],
      ['HorseHoldemTournamentAllInCall', 'OVERCALL_SHARE', 'assumed'],
      ['HorseHoldemTournamentAllInCall', 'OVER_THREE_BET_JAM_WIDTH_DEEP', 'assumed'],
    ] as const) {
      const s = `src/engine/${source}.ts`;
      expect(refuted.has(`${s}#${name}`), name).toBe(true);
      const rec = records.get(s)![kind]![name] as { populations?: string };
      expect(rec.populations, name).toBe('refuted');
    }
    // an assumption that people refute says so in both places, or the law fails
    const s = 'src/engine/HorseOld.ts';
    const key = `${s}#OLD_SHARE`;
    const why = 'a player behind continues with this share';
    const at = (assumed: object, refutedHere: string[]) =>
      inlineRecordProblems(
        s,
        [{ name: 'OLD_SHARE', line: 1, kind: 'const' }],
        { source: s, assumed },
        { frozen: new Set([key]), refuted: new Set(refutedHere) }
      ) as string[];
    expect(at({ OLD_SHARE: why }, [])).toEqual([]);
    expect(at({ OLD_SHARE: why }, [key])).toHaveLength(1);
    expect(at({ OLD_SHARE: { why, populations: 'refuted' } }, [key])).toEqual([]);
    expect(at({ OLD_SHARE: { why, populations: 'refuted' } }, [])).toHaveLength(1);
    expect(at({ OLD_SHARE: { why, populations: 'untested' } }, [])).toHaveLength(1);
  });

  it('D: with no records, as it was, the law fails on the numbers that started it', () => {
    const was = problemsOf(new Map());
    for (const name of [
      'RESPONSE_READ_PRIOR',
      'SCOPED_SHRINK_PRIOR',
      'OMAHA_CHECK_RAISE_TABLE',
      'OMAHA_TRAP_RATE_TABLE',
    ])
      expect(
        was.some((p) => p.includes(` ${name} `)),
        name
      ).toBe(true);
  });

  it('D: a planted number is found, and only a full record lets it in', () => {
    const plant = (text: string) =>
      inlineCandidates(ts, 'x.ts', text).map((c: { name: string }) => c.name);
    expect(plant('/** People fold to a river bet, n 654. */\nexport const X = 0.476;')).toEqual([
      'X',
    ]);
    expect(plant('const RIVER_FOLD_RATE = { nlh: 0.55 };')).toEqual(['RIVER_FOLD_RATE']);
    expect(plant('const Y = { a: 0.4769 };')).toEqual(['Y']);
    expect(plant('const Z_PRIOR = 1467 / 3869;')).toEqual(['Z_PRIOR']);
    expect(plant("const f = () => hudStat(id, 'nlh', 'pf.4bet', 0.08, false);")).toEqual([
      'hudStat pf.4bet = 0.08',
    ]);
    expect(plant('const EPS = 0.0001;\nconst RETRIES = 3;\nconst gap = 0.2;')).toEqual([]);

    const s = 'src/engine/HorseNew.ts';
    const found = [{ name: 'NEW_FOLD_RATE', line: 9, kind: 'const' }];
    const check = (rec: object) =>
      inlineRecordProblems(s, found, { source: s, ...rec }, lists) as string[];
    expect(check({})).toHaveLength(1);
    expect(
      check({ assumed: { NEW_FOLD_RATE: 'about a third of players fold here' } })
    ).toHaveLength(1);
    const full = {
      whose: 'people',
      measures: 'folds to a river bet, heads-up cash',
      window: '2026-12-01 to 2026-12-20',
      options: ['aNewOption'],
    };
    expect(check({ measured: { NEW_FOLD_RATE: full } })).toEqual([]);
    for (const k of ['whose', 'measures', 'window', 'options'])
      expect(
        check({ measured: { NEW_FOLD_RATE: { ...full, [k]: undefined } } }).length,
        k
      ).toBeGreaterThan(0);
    // Horses and people together: untested is for the frozen numbers only, and refuted has to be on record
    for (const populations of [undefined, 'untested', 'refuted'])
      expect(
        check({ measured: { NEW_FOLD_RATE: { ...full, whose: 'pooled', populations } } }),
        String(populations)
      ).toHaveLength(1);
    // a record of a number that is gone, and a number recorded twice
    expect(
      inlineRecordProblems(s, [], { source: s, measured: { NEW_FOLD_RATE: full } }, lists)
    ).toHaveLength(1);
    expect(
      check({
        measured: { NEW_FOLD_RATE: full },
        rules: { NEW_FOLD_RATE: 'a bound a measured value is held inside' },
      })
    ).toHaveLength(1);
  });
});

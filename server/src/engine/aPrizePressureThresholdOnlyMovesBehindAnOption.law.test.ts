/**
 * LAW (icm24, PLO lead-24, 2026-12-21): a decision threshold or limit of the tournament prize-pressure path moves only
 * behind a declared Horse option whose authority names it. A change that ships as speed only cannot move one.
 *
 * Root cause: docs/horse-root-causes.d/tournament-prize-pressure-cost-grew-with-the-field.md. On 2026-12-06
 * holdemTournamentIcmCacheIsTableShared was declared a "pure algorithmic ICM cache optimization" and graded as a speed
 * change (0 decision differences on its replay sets), yet the same option raised HOLDEM_TOURNAMENT_BLUFF_ICM_FIELD_MAX
 * from 60 to 200 players, so with it on the bluff prize price ran in fields 3x larger: a decision change that no speed
 * bar looks for. In shadow on Dec 8 it changed 3 decisions and was rolled back. Nothing listed the thresholds, so
 * nothing could tell a cache change from a threshold change.
 *
 * docs/horse-prize-pressure-thresholds.json lists every one, enumerated from the source:
 *  - every top-level numeric constant of IcmModel.ts and HorseTournamentUtility.ts (the law finds any new one);
 *  - the named prize-pressure constants of HorseLogic.ts and HorseTournamentFutureHand.ts;
 *  - the bodies of the small functions that hold inline thresholds (the trial rule, the bubble-factor clamp, the
 *    premium), by sha256 of their whitespace-normalised text.
 * Each entry has `baseline` (the value on 2026-12-21) and `value` (what the source must say). value may differ from
 * baseline only with `changedBy: {option, authority}`: a registered option whose authority file names the constant.
 * An alternative constant used only under an option (`selectedBy`) may be read only on lines guarded by
 * `opts.<option> === true`, and that option's authority must name it.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { OPTION_SWITCH_PLAIN_NAMES } from './HorseOptionSwitch.js';

const ROOT = resolve(__dirname, '..', '..', '..');
const ENGINE = 'server/src/engine';
const MANIFEST = 'docs/horse-prize-pressure-thresholds.json';

interface Entry {
  file: string;
  name: string;
  kind: 'const' | 'member' | 'body';
  baseline: string;
  value: string;
  selectedBy?: string;
  changedBy?: { option: string; authority: string };
}
const manifest = JSON.parse(readFileSync(join(ROOT, MANIFEST), 'utf8')) as {
  enumerated: string[];
  entries: Entry[];
};
const src = (file: string) => readFileSync(join(ROOT, ENGINE, file), 'utf8');
const norm = (text: string) => text.replace(/\s+/g, ' ').trim();

function constOf(file: string, name: string): string | null {
  const m = new RegExp(`^(?:export )?const ${name}(?:: *number)? *= *([^;]+);`, 'm').exec(
    src(file)
  );
  return m ? norm(m[1]) : null;
}
function memberOf(file: string, path: string): string | null {
  const [obj, key] = path.split('.');
  const text = src(file);
  const start = text.search(
    new RegExp(`(?:export )?const ${obj}\\b[^=]*= *(?:Object\\.freeze\\()?\\{`)
  );
  if (start < 0) return null;
  const m = new RegExp(`\\n\\s*${key}: *([^,\\n]+),`).exec(text.slice(start, start + 4_000));
  return m ? norm(m[1]) : null;
}
function bodyOf(file: string, name: string): string | null {
  const text = src(file);
  const start = text.search(new RegExp(`^(?:export )?function ${name}\\(`, 'm'));
  if (start < 0) return null;
  const end = text.indexOf('\n}\n', start);
  return createHash('sha256')
    .update(norm(text.slice(start, end + 2)))
    .digest('hex');
}
const current = (e: Entry): string | null =>
  e.kind === 'const'
    ? constOf(e.file, e.name)
    : e.kind === 'member'
      ? memberOf(e.file, e.name)
      : bodyOf(e.file, e.name);

describe('LAW: a prize-pressure threshold only moves behind an option that names it', () => {
  it('every top-level numeric constant of the enumerated files is in the manifest', () => {
    const missing: string[] = [];
    for (const file of manifest.enumerated) {
      for (const m of src(file).matchAll(
        /^(?:export )?const ([A-Z][A-Z0-9_]*)(?:: *number)? *= *([-0-9(][^;]*);/gm
      )) {
        if (!manifest.entries.some((e) => e.file === file && e.kind === 'const' && e.name === m[1]))
          missing.push(`${file} ${m[1]} = ${norm(m[2])}`);
      }
    }
    expect(
      missing,
      'add each to docs/horse-prize-pressure-thresholds.json (baseline = value = the source)'
    ).toEqual([]);
  });

  it('the source says what the manifest says', () => {
    const wrong = manifest.entries
      .map((e) => [e, current(e)] as const)
      .filter(([e, now]) => now !== e.value)
      .map(([e, now]) => `${e.file} ${e.name}: source ${now}, manifest ${e.value}`);
    expect(wrong).toEqual([]);
  });

  it('a value differs from its baseline only behind a registered option whose authority names it', () => {
    const bad: string[] = [];
    for (const e of manifest.entries) {
      if (e.value === e.baseline) continue;
      const by = e.changedBy;
      if (!by) {
        bad.push(
          `${e.name}: changed with no option (a speed-only change may not move a threshold)`
        );
        continue;
      }
      if (!OPTION_SWITCH_PLAIN_NAMES.includes(by.option))
        bad.push(`${e.name}: ${by.option} is not registered`);
      const doc = join(ROOT, by.authority);
      if (!existsSync(doc) || !readFileSync(doc, 'utf8').includes(e.name.split('.')[0]))
        bad.push(`${e.name}: ${by.authority} does not name it`);
    }
    expect(bad).toEqual([]);
  });

  it('an alternative limit is read only under its option, and that option says so', () => {
    const bad: string[] = [];
    for (const e of manifest.entries.filter((x) => x.selectedBy)) {
      const option = e.selectedBy!;
      const lines = src(e.file).split('\n');
      lines.forEach((line, i) => {
        if (
          !line.includes(e.name) ||
          /^\s*(export )?const /.test(line) ||
          /^\s*(\*|\/\/)/.test(line)
        )
          return;
        const guard = lines.slice(Math.max(0, i - 3), i + 1).join('\n');
        if (!guard.includes(`opts.${option} === true`))
          bad.push(`${e.file}:${i + 1} reads ${e.name} unguarded`);
      });
      const doc = join(ROOT, 'docs/horse-option-authority.d', `${option}.md`);
      if (!existsSync(doc) || !readFileSync(doc, 'utf8').includes(e.name))
        bad.push(
          `${option}: its authority file does not name ${e.name} (a limit it moves is a decision change)`
        );
    }
    expect(bad).toEqual([]);
  });

  it('bites: a moved trial cap with no option, or an unguarded alternative limit, is caught', () => {
    const e = manifest.entries.find((x) => x.name === 'MC_MAX_TRIALS')!;
    expect(e.value).toBe(e.baseline);
    const moved = { ...e, value: '2_400' };
    expect(moved.value !== moved.baseline && !moved.changedBy).toBe(true);
    const alt = manifest.entries.find(
      (x) => x.selectedBy === 'holdemTournamentIcmCacheIsTableShared'
    );
    expect(alt?.name).toBe('HOLDEM_TOURNAMENT_BLUFF_ICM_FIELD_MAX_TABLE_SHARED');
  });
});

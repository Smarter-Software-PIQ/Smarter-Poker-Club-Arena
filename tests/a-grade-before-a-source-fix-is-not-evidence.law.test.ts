/**
 * LAW: A GRADE TAKEN BEFORE A RECORDED SOURCE FIX TO THE CODE IT RAN ON IS NOT EVIDENCE (harden24, 2026-12-20).
 *
 * #13811 (merged 2026-12-20) fixed the multiway field draws of the five Omaha joint samplers: they had drawn every
 * other player with the bettor's walk. Seven options pass a field to them, and any grade they ever had was taken on
 * the broken draw. The graded-code check (an-authority-doc-grade-is-not-older-than-its-code) hashes only the files a
 * doc lists; none of the seven lists the samplers, and most have no Graded-Code line, so nothing tied their old
 * grades to the fix. docs/horse-source-fixes.json now records the fix, and:
 *   A  the record is well formed, every file it names exists, every option it names has an authority doc;
 *   B  the record is tied to the source: the fix's files are exactly the field-draw streams and the files that
 *      draw from them (a new user of the streams must be added to the fix, or to a new one);
 *   C  no authority doc of a named option claims Evidence MET on a grade that does not post-date the fix;
 *   D  the switch's preflight refuses on and on_shadow for each named option (GRADE_PREDATES_SOURCE_FIX), warns on
 *      shadow, exempts a rollback, and admits the option once its doc carries a Graded-Code line graded after the
 *      merge date (a grade on the merge day itself is not accepted).
 * On the code before this law the switch's preflight had no such check: D fails (no refusal for any of the seven).
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  evaluatePreflight,
  parseAuthorityDocEvidence,
} from '../scripts/ops/horse-option-switch-lib.mjs';
import { resolveSourceFix } from '../scripts/ops/horse-option-switch.mjs';
import {
  SOURCE_FIXES_FILE,
  gradePredatesFixReason,
  parseSourceFixes,
} from '../scripts/ops/horse-source-fix-lib.mjs';

const ROOT = resolve(__dirname, '..');
const read = (p: string): string => readFileSync(join(ROOT, p), 'utf8');
const fixes = parseSourceFixes(read(SOURCE_FIXES_FILE));
const doc = (option: string): string => `docs/horse-option-authority.d/${option}.md`;
const named = [...new Set(fixes.flatMap((f: { options: string[] }) => f.options))] as string[];
const graded = (date: string): string =>
  `# x\n\nState: OFF. Evidence MET.\n\n- Graded-Code: sha256 ${'a'.repeat(64)}; files server/src/engine/X.ts; graded ${date} on abcdef1\n`;
const preflight = (option: string, targetState: string, sourceFix: unknown, isRollback = false) =>
  evaluatePreflight({ option, targetState, sourceFix, isRollback, authorityEvidence: 'met' }) as {
    failures: Array<{ code: string }>;
    warnings: Array<{ code: string }>;
  };

describe('a grade before a source fix is not evidence', () => {
  it('A: the record is well formed and names files and options that exist', () => {
    expect(fixes.length).toBeGreaterThanOrEqual(1);
    for (const f of fixes) {
      for (const file of f.files) expect(existsSync(join(ROOT, file)), file).toBe(true);
      for (const o of f.options) expect(existsSync(join(ROOT, doc(o))), doc(o)).toBe(true);
    }
  });

  it('B: the field-draw fix names exactly the streams and every file that draws from them', () => {
    const fix = fixes.find((f: { id: string }) => f.id === 'omaha-field-draws-are-independent');
    expect(fix).toBeTruthy();
    const engine = join(ROOT, 'server/src/engine');
    const users = (readdirSync(engine, { recursive: true }) as string[])
      .map((r) => r.split('\\').join('/'))
      .filter((f) => f.endsWith('.ts') && !/\.test\.ts$|\.d\.ts$/.test(f))
      .filter((f) =>
        /from\s+['"]\.{1,2}\/(?:[\w/]*\/)?HorseOmahaFieldDraws\.js['"]/.test(
          readFileSync(join(engine, f), 'utf8')
        )
      )
      .map((f) => `server/src/engine/${f}`);
    expect([...fix.files].sort()).toEqual(
      ['server/src/engine/HorseOmahaFieldDraws.ts', ...users].sort()
    );
  });

  it('C: no named option claims Evidence MET on a grade that does not post-date the fix', () => {
    const claims = named.filter(
      (o) =>
        parseAuthorityDocEvidence(read(doc(o))) === 'met' &&
        gradePredatesFixReason(o, read(doc(o)), fixes) !== null
    );
    expect(claims).toEqual([]);
  });

  it('D: the switch refuses on / on_shadow for every named option, warns on shadow, exempts a rollback', () => {
    expect(named.length).toBe(7);
    for (const o of named) {
      const sf = resolveSourceFix(o, read);
      expect(sf.reason, o).toMatch(
        /does not post-date the source fix omaha-field-draws-are-independent/
      );
      for (const state of ['on', 'on_shadow'])
        expect(
          preflight(o, state, sf).failures.map((f) => f.code),
          `${o} ${state}`
        ).toContain('GRADE_PREDATES_SOURCE_FIX');
      expect(preflight(o, 'shadow', sf).failures.map((f) => f.code)).not.toContain(
        'GRADE_PREDATES_SOURCE_FIX'
      );
      expect(preflight(o, 'shadow', sf).warnings.map((w) => w.code)).toContain(
        'GRADE_PREDATES_SOURCE_FIX'
      );
      expect(preflight(o, 'on', sf, true).failures.map((f) => f.code)).not.toContain(
        'GRADE_PREDATES_SOURCE_FIX'
      );
    }
    // a fresh grade after the merge day admits it; one on the merge day or before does not
    const o = named[0];
    expect(gradePredatesFixReason(o, graded('2026-12-21'), fixes)).toBeNull();
    expect(gradePredatesFixReason(o, graded('2026-12-20'), fixes)).not.toBeNull();
    expect(gradePredatesFixReason(o, graded('2026-11-20'), fixes)).not.toBeNull();
    // an option no fix names is untouched
    expect(gradePredatesFixReason('someOtherOption', '', fixes)).toBeNull();
  });
});

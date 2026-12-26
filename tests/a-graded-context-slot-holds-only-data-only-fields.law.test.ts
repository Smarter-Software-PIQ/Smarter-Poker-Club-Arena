/**
 * LAW: what the graded regions of the tournament context leave out is a data-only field, and nothing else
 * (PLO lead-27 worker sat29, 2026-12-26; docs/horse-root-causes.d/a-change-to-graded-code-was-named-late-and-without-a-way-out.md).
 *
 * server/src/services/TournamentBrainContext.ts is graded code of holdemTournamentKnockoutHeadIsExactAndTheJamIsReadByRole,
 * an option that is ON. Its Graded-Code line named the whole file, so one data-only field for a record (the number of
 * open rebuy offers, which the recorded satellite stage needed) could not be added without staling a live grade. The
 * line now names three regions that hold every code line of the file, split at two SLOTS: one inside the
 * `TournamentBrainContext` interface and one at the end of the object `deriveContext` returns.
 *
 * A region that stops inside a function does not by itself pin the function: a line in the gap could assign a local
 * the graded lines read, or spread an object over the keys they wrote. This law is what closes the gap. A slot holds
 * only:
 *   - type slot:  `<name>?: number;`  (an optional member; TypeScript refuses a name the interface already has)
 *   - value slot: `...(<name> > 0 ? { <name> } : {}),`  for a <name> of the type slot that the region before the slot
 *     declares exactly once with `const` (so it is read, never written, and the spread can add that one key only).
 * And no code line of the file sits outside the three regions and the two slots. Anything else in that file is a
 * change to graded code and belongs to the lane lead (scripts/ci/graded-code-touch.mjs names the choices).
 *
 * Registry: docs/laws.d/tests-a-graded-context-slot-holds-only-data-only-fields.md
 */
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseAuthorityDocEvidence } from '../scripts/ops/horse-option-switch-lib.mjs';
import {
  normaliseGradedSource,
  parseGradedCode,
} from '../scripts/ops/horse-option-graded-code-lib.mjs';

const ROOT = resolve(__dirname, '..');
const FILE = 'server/src/services/TournamentBrainContext.ts';
const OPTION = 'holdemTournamentKnockoutHeadIsExactAndTheJamIsReadByRole';
const REGIONS = ['knockout-head-context-a', 'knockout-head-context-b', 'knockout-head-context-c'];

const TYPE_SLOT_LINE = /^([a-z][A-Za-z0-9]*)\?: number;$/;
const VALUE_SLOT_LINE = /^\.\.\.\(([a-z][A-Za-z0-9]*) > 0 \? \{ ([a-z][A-Za-z0-9]*) \} : \{\}\),$/;

/** Pure. The problems of a file split into `regions` (in order) at slots; [] when the slots hold data-only fields. */
export function gradedSlotProblems(text: string, regions: readonly string[]): string[] {
  const lines = text.split('\n');
  const at = (marker: string) => {
    const hits = lines.flatMap((l, i) => (l.trim() === marker ? [i] : []));
    return hits.length === 1 ? hits[0] : -1;
  };
  const marks = regions.flatMap((r) => [
    at(`// graded-region:${r}:begin`),
    at(`// graded-region:${r}:end`),
  ]);
  if (marks.some((i) => i < 0) || marks.some((i, k) => k > 0 && i <= marks[k - 1]))
    return ['the region markers are missing, repeated or out of order'];
  const code = (from: number, to: number) => {
    const body = normaliseGradedSource(lines.slice(from, to).join('\n'));
    return body === '' ? [] : body.split('\n');
  };
  const problems: string[] = [];
  const before = code(0, marks[0]);
  const after = code(marks[marks.length - 1] + 1, lines.length);
  if (before.length > 0) problems.push(`code before the first region: ${before[0]}`);
  if (after.length > 0) problems.push(`code after the last region: ${after[0]}`);
  const typeNames = new Set<string>();
  const slots = regions.slice(1).map((_, k) => code(marks[2 * k + 1] + 1, marks[2 * k + 2]));
  // The first slot is the type slot; every later one is a value slot read against the region just before it.
  for (const line of slots[0] ?? []) {
    const m = TYPE_SLOT_LINE.exec(line);
    if (!m) problems.push(`the type slot holds something that is not "<name>?: number;": ${line}`);
    else typeNames.add(m[1]);
  }
  slots.slice(1).forEach((slot, k) => {
    const regionBefore = code(marks[2 * (k + 1)] + 1, marks[2 * (k + 1) + 1]);
    for (const line of slot) {
      const m = VALUE_SLOT_LINE.exec(line);
      if (!m || m[1] !== m[2]) {
        problems.push(
          `a value slot holds something that is not "...(<name> > 0 ? { <name> } : {}),": ${line}`
        );
        continue;
      }
      const name = m[1];
      if (!typeNames.has(name))
        problems.push(`${name} is in a value slot and not declared in the type slot`);
      const declared = regionBefore.filter((l) =>
        new RegExp(`^(const|let|var) ${name}\\b`).test(l)
      );
      if (declared.length !== 1 || !declared[0].startsWith('const '))
        problems.push(
          `${name} must be declared exactly once, with const, in the region before its slot (found ${declared.length})`
        );
    }
  });
  return problems;
}

describe('a graded context slot holds only data-only fields', () => {
  const text = readFileSync(join(ROOT, FILE), 'utf8');
  const doc = readFileSync(join(ROOT, 'docs/horse-option-authority.d', `${OPTION}.md`), 'utf8');

  it('the tournament context file: nothing outside its graded regions but data-only fields', () => {
    expect(gradedSlotProblems(text, REGIONS)).toEqual([]);
  });

  it('while the option claims its grade, its line names exactly these regions for that file', () => {
    if (parseAuthorityDocEvidence(doc) !== 'met') return; // no grade claimed: the hash law has nothing to pin
    const items = (parseGradedCode(doc)?.items ?? []).filter((i) => i.split('#')[0] === FILE);
    expect(items).toEqual(REGIONS.map((r) => `${FILE}#${r}`));
  });

  describe('the check itself', () => {
    const file = (typeSlot: string[], valueSlot: string[], extra = '') =>
      [
        '// graded-region:r-a:begin',
        'export interface C {',
        '  playersLeft: number;',
        '  // graded-region:r-a:end',
        ...typeSlot,
        '  // graded-region:r-b:begin',
        '}',
        'export function derive(n: number): C {',
        '  let playersLeft = n;',
        '  const pending = Math.max(0, n);',
        '  return {',
        '    playersLeft,',
        '    // graded-region:r-b:end',
        ...valueSlot,
        '    // graded-region:r-c:begin',
        '  };',
        '}',
        '// graded-region:r-c:end',
        extra,
      ].join('\n');
    const R = ['r-a', 'r-b', 'r-c'];
    const good = ['    ...(pending > 0 ? { pending } : {}),'];

    it('empty slots and a data-only field pass', () => {
      expect(gradedSlotProblems(file([], []), R)).toEqual([]);
      expect(gradedSlotProblems(file(['  // why', '  pending?: number;'], good), R)).toEqual([]);
    });

    it('a slot line that could change a graded figure is refused', () => {
      const bad = (typeSlot: string[], valueSlot: string[], extra = '') =>
        gradedSlotProblems(file(typeSlot, valueSlot, extra), R).length;
      // a key the graded code wrote, written again
      expect(bad(['  pending?: number;'], ['    playersLeft: 0,'])).toBeGreaterThan(0);
      // a spread of anything but the one guarded key
      expect(bad(['  pending?: number;'], ['    ...other,'])).toBeGreaterThan(0);
      expect(
        bad(['  pending?: number;'], ['    ...(pending > 0 ? { playersLeft: 0 } : {}),'])
      ).toBeGreaterThan(0);
      // a side effect inside the guard
      expect(
        bad(['  pending?: number;'], ['    ...((playersLeft = 0) > 0 ? { pending } : {}),'])
      ).toBeGreaterThan(0);
      // a name that can be written (let), or that the type slot does not declare
      expect(
        bad(['  playersLeft?: number;'], ['    ...(playersLeft > 0 ? { playersLeft } : {}),'])
      ).toBeGreaterThan(0);
      expect(bad([], good)).toBeGreaterThan(0);
      // a required member, or a member that is not a count
      expect(bad(['  pending: number;'], [])).toBeGreaterThan(0);
      expect(bad(['  pending?: () => void;'], [])).toBeGreaterThan(0);
      // code outside every region and slot
      expect(bad([], [], 'export const y = 2;')).toBeGreaterThan(0);
    });

    it('missing or reordered markers are never a pass', () => {
      const t = file([], []);
      expect(gradedSlotProblems(t.replace('  // graded-region:r-b:begin\n', ''), R)).not.toEqual(
        []
      );
      expect(gradedSlotProblems(t, ['r-b', 'r-a', 'r-c'])).not.toEqual([]);
    });
  });
});

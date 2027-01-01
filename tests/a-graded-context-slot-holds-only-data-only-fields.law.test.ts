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
 *   - type slot:  `<name>?: number;`  for a name that neither the interface (the region before the slot) nor the
 *     interface it extends already declares
 *   - value slot: `...(<name> > 0 ? { <name> } : {}),`  for a <name> of the type slot that the region before the slot
 *     declares exactly once with `const` (so it is read, never written, and the spread can add that one key only).
 * And no code line of the file sits outside the three regions and the two slots. Anything else in that file is a
 * change to graded code and belongs to the lane lead (scripts/ci/graded-code-touch.mjs names the choices).
 *
 * WHAT IS A COMMENT IS DECIDED HERE, NOT BORROWED (review29, 2026-12-26). The first version read its slots through the
 * graded-code library's normaliser, which dropped every line that STARTS with a comment token. So
 * `/**\/ ...(pendingRecoveryPlayers >= 0 ? { playersLeft: 1 } : {}),` was "a comment" to this law and to the hash, and
 * compiled: 31 of the reviewer's 34 attacks were refused and that one changed what deriveContext returns. A line is now
 * a comment only when nothing is left after its comments are removed (`//` to the end of the line, `/* ... *\/` spans,
 * a block left open carried to the next line); a line with anything left is code and its WHOLE trimmed text must be
 * the allowed shape. The same reading is applied before the first region and after the last one. And a name the
 * interface already has is refused here, not left to the compiler.
 *
 * AND WHERE A LINE ENDS (review29 round 2). A `//` comment ends at a lone carriage return and at U+2028 / U+2029 as
 * well as at a line feed; this law split on line feeds only, so `// note<CR>...({ playersLeft: 1 }),` was one comment
 * line here and code to the compiler (N11, N12, N13). Lines are split as the language splits them.
 *
 * Registry: docs/laws.d/tests-a-graded-context-slot-holds-only-data-only-fields.md
 */
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseAuthorityDocEvidence } from '../scripts/ops/horse-option-switch-lib.mjs';
import { parseGradedCode, splitSourceLines } from '../scripts/ops/horse-option-graded-code-lib.mjs';

const ROOT = resolve(__dirname, '..');
const FILE = 'server/src/services/TournamentBrainContext.ts';
/** The interface `TournamentBrainContext` extends: its members are members of the context too. */
const PARENT_FILE = 'server/src/engine/HorseTournamentPayoutTerms.ts';
const INTERFACE_HEAD =
  'export interface TournamentBrainContext extends HorseTournamentPayoutTerms {';
const OPTION = 'holdemTournamentKnockoutHeadIsExactAndTheJamIsReadByRole';
const REGIONS = ['knockout-head-context-a', 'knockout-head-context-b', 'knockout-head-context-c'];

const TYPE_SLOT_LINE = /^([a-z][A-Za-z0-9]*)\?: number;$/;
const VALUE_SLOT_LINE = /^\.\.\.\(([a-z][A-Za-z0-9]*) > 0 \? \{ ([a-z][A-Za-z0-9]*) \} : \{\}\),$/;
const MEMBER = /^(?:readonly )?([A-Za-z_$][\w$]*)\??:/;

/**
 * Pure. The trimmed text of every line that holds anything outside a comment. Comments are removed, never guessed
 * from how a line starts: `//` to the end of the line, `/* ... *\/` spans, a block left open carried across lines.
 */
export function linesHoldingCode(lines: readonly string[]): string[] {
  let open = false;
  const out: string[] = [];
  for (const raw of lines) {
    const s = raw.trim();
    let code = '';
    let i = 0;
    while (i < s.length) {
      if (open) {
        const e = s.indexOf('*/', i);
        if (e < 0) i = s.length;
        else {
          open = false;
          i = e + 2;
        }
      } else if (s.startsWith('//', i)) i = s.length;
      else if (s.startsWith('/*', i)) {
        open = true;
        i += 2;
      } else {
        code += s[i];
        i++;
      }
    }
    if (code.trim() !== '') out.push(s);
  }
  if (open) out.push('<a block comment left open at the end>');
  return out;
}

/** The names a file's lines declare as members (`name:` / `name?:` / `readonly name:` at the start of a line). */
export function memberNames(lines: readonly string[]): Set<string> {
  const names = new Set<string>();
  for (const l of lines) {
    const m = MEMBER.exec(l.trim());
    if (m) names.add(m[1]);
  }
  return names;
}

/**
 * Pure. The problems of a file split into `regions` (in order) at slots; [] when the slots hold data-only fields.
 * `inherited`: the members of the interface the context extends (declared in another file).
 */
export function gradedSlotProblems(
  text: string,
  regions: readonly string[],
  inherited: ReadonlySet<string> = new Set()
): string[] {
  // lines end where the language ends them (CR LF, CR, LF, U+2028, U+2029): a `//` comment stops at any of them
  const lines: string[] = splitSourceLines(text);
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
  const problems: string[] = [];
  for (const l of linesHoldingCode(lines.slice(0, marks[0])))
    problems.push(`code before the first region: ${l}`);
  for (const l of linesHoldingCode(lines.slice(marks[marks.length - 1] + 1)))
    problems.push(`code after the last region: ${l}`);
  const regionLines = (k: number) =>
    lines.slice(marks[2 * k] + 1, marks[2 * k + 1]).map((l) => l.trim());
  const slotLines = (k: number) =>
    linesHoldingCode(lines.slice(marks[2 * k + 1] + 1, marks[2 * k + 2]));
  // The first slot is the type slot (inside the interface the first region opens); every later one is a value slot
  // read against the region just before it.
  const declared = memberNames(regionLines(0));
  const typeNames = new Set<string>();
  for (const line of regions.length > 1 ? slotLines(0) : []) {
    const m = TYPE_SLOT_LINE.exec(line);
    if (!m) problems.push(`the type slot holds something that is not "<name>?: number;": ${line}`);
    else if (declared.has(m[1]) || inherited.has(m[1]))
      problems.push(`${m[1]} is in the type slot and is already a member of the interface`);
    else if (typeNames.has(m[1])) problems.push(`${m[1]} is in the type slot twice`);
    else typeNames.add(m[1]);
  }
  for (let k = 1; k < regions.length - 1; k++) {
    const regionBefore = regionLines(k);
    const seen = new Set<string>();
    for (const line of slotLines(k)) {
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
      if (seen.has(name)) problems.push(`${name} is in a value slot twice`);
      seen.add(name);
      const decl = regionBefore.filter((l) => new RegExp(`^(const|let|var) ${name}\\b`).test(l));
      if (decl.length !== 1 || !decl[0].startsWith('const '))
        problems.push(
          `${name} must be declared exactly once, with const, in the region before its slot (found ${decl.length})`
        );
    }
  }
  return problems;
}

describe('a graded context slot holds only data-only fields', () => {
  const text = readFileSync(join(ROOT, FILE), 'utf8');
  const doc = readFileSync(join(ROOT, 'docs/horse-option-authority.d', `${OPTION}.md`), 'utf8');
  const inherited = memberNames(splitSourceLines(readFileSync(join(ROOT, PARENT_FILE), 'utf8')));

  it('the tournament context file: nothing outside its graded regions but data-only fields', () => {
    // the interface extends exactly the one parent whose members this law reads
    expect(
      splitSourceLines(text).filter((l: string) =>
        l.startsWith('export interface TournamentBrainContext ')
      )
    ).toEqual([INTERFACE_HEAD]);
    expect(inherited.has('prizeUnitCents')).toBe(true);
    expect(gradedSlotProblems(text, REGIONS, inherited)).toEqual([]);
  });

  it('while the option claims its grade, its line names exactly these regions for that file', () => {
    if (parseAuthorityDocEvidence(doc) !== 'met') return; // no grade claimed: the hash law has nothing to pin
    const items = (parseGradedCode(doc)?.items ?? []).filter((i) => i.split('#')[0] === FILE);
    expect(items).toEqual(REGIONS.map((r) => `${FILE}#${r}`));
  });

  describe('the check itself', () => {
    const file = (typeSlot: string[], valueSlot: string[], after = '') =>
      [
        '// graded-region:r-a:begin',
        'export interface C extends P {',
        '  playersLeft: number;',
        '  currentLevel: number;',
        '  spotsPaid: number;',
        '  satellite: boolean;',
        '  // graded-region:r-a:end',
        ...typeSlot,
        '  // graded-region:r-b:begin',
        '}',
        'export function derive(n: number, row: { level: number }): C {',
        '  let playersLeft = n;',
        '  const pending = Math.max(0, n);',
        '  const settled = playersLeft - pending;',
        '  const currentLevel = row.level - 1;',
        '  const spotsPaid = 3;',
        '  return {',
        '    playersLeft,',
        '    currentLevel: row.level,',
        '    spotsPaid,',
        '    satellite: true,',
        '    // graded-region:r-b:end',
        ...valueSlot,
        '    // graded-region:r-c:begin',
        '  };',
        '}',
        '// graded-region:r-c:end',
        after,
      ].join('\n');
    const R = ['r-a', 'r-b', 'r-c'];
    const INHERITED = new Set(['prizeUnitCents']);
    const T = ['  pending?: number;'];
    const V = ['    ...(pending > 0 ? { pending } : {}),'];
    const bad = (typeSlot: string[], valueSlot: string[], after = '') =>
      gradedSlotProblems(file(typeSlot, valueSlot, after), R, INHERITED);

    it('empty slots, a data-only field with its comments, and a second honest field pass', () => {
      expect(bad([], [])).toEqual([]);
      expect(bad(['  /**', '   * why', '   */', ...T], ['    // why', ...V])).toEqual([]);
      expect(bad(['  /* one line */', ...T, '  // trailing'], V)).toEqual([]);
      // review29 case 37: a second count the graded code already holds as a const
      expect(
        bad([...T, '  settled?: number;'], [...V, '    ...(settled > 0 ? { settled } : {}),'])
      ).toEqual([]);
    });

    it('a slot line that could change a graded figure is refused', () => {
      // a key the graded code wrote, written again
      expect(bad(T, ['    playersLeft: 0,'])).not.toEqual([]);
      // a spread of anything but the one guarded key
      expect(bad(T, ['    ...other,'])).not.toEqual([]);
      expect(bad(T, ['    ...(pending > 0 ? { playersLeft: 0 } : {}),'])).not.toEqual([]);
      // a side effect inside the guard
      expect(bad(T, ['    ...((playersLeft = 0) > 0 ? { pending } : {}),'])).not.toEqual([]);
      // a name that can be written (let), or that the type slot does not declare
      expect(bad(['  n2?: number;'], ['    ...(n2 > 0 ? { n2 } : {}),'])).not.toEqual([]);
      expect(bad([], V)).not.toEqual([]);
      // a required member, or a member that is not a count
      expect(bad(['  pending: number;'], [])).not.toEqual([]);
      expect(bad(['  pending?: () => void;'], [])).not.toEqual([]);
      // the same field twice
      expect(bad([...T, ...T], V)).not.toEqual([]);
      expect(bad(T, [...V, ...V])).not.toEqual([]);
      // code outside every region and slot
      expect(bad([], [], 'export const y = 2;')).not.toEqual([]);
    });

    it('review29 attacks 14, 16, 22, 23: a name the interface already has is refused here, not by the compiler', () => {
      // 14: an existing key whose local const differs from what the graded literal wrote (currentLevel)
      expect(
        bad(['  currentLevel?: number;'], ['    ...(currentLevel > 0 ? { currentLevel } : {}),'])
      ).toContain('currentLevel is in the type slot and is already a member of the interface');
      // 16: an existing key written by shorthand from a const (spotsPaid)
      expect(
        bad(['  spotsPaid?: number;'], ['    ...(spotsPaid > 0 ? { spotsPaid } : {}),'])
      ).toContain('spotsPaid is in the type slot and is already a member of the interface');
      // 22: an optional member inherited from the interface it extends, declared again
      expect(bad(['  prizeUnitCents?: number;'], [])).toContain(
        'prizeUnitCents is in the type slot and is already a member of the interface'
      );
      // 23: an own member declared again as optional
      expect(bad(['  satellite?: number;'], [])).toContain(
        'satellite is in the type slot and is already a member of the interface'
      );
    });

    it('review29 attacks 29, 30, 31 and their variants: code behind a comment token is code', () => {
      // 29: /**/ in front of a guarded overwrite (compiled, and deriveContext returned playersLeft 1)
      expect(
        bad(T, [...V, '    /**/ ...(pending >= 0 ? { playersLeft: 1, currentLevel: 1 } : {}),'])
      ).not.toEqual([]);
      // 30: a block comment closed in front of the code
      expect(
        bad(T, [...V, '    /* note', '    */ ...(pending >= 0 ? { playersLeft: 1 } : {}),'])
      ).not.toEqual([]);
      // 31: /**/ in front of an index signature in the type slot
      expect(bad([...T, '  /**/ [k: string]: unknown;'], V)).not.toEqual([]);
      // 34: even the allowed shape is refused behind a comment token: the whole line is judged
      expect(bad(T, ['    /**/ ...(pending > 0 ? { pending } : {}),'])).not.toEqual([]);
      // 35: code after a block comment that began on the line before
      expect(bad(T, [...V, '    /* a', '    b */ playersLeft: 0,'])).not.toEqual([]);
      // 36: code behind a comment token after the last region
      expect(bad(T, V, '/**/ export const y = 1;')).not.toEqual([]);
      // and in front of the first region
      expect(
        gradedSlotProblems(`/**/ import './evil.js';\n${file(T, V)}`, R, INHERITED)
      ).not.toEqual([]);
      // a `*` line that no block comment holds is code, and a comment left open swallows nothing silently
      expect(bad(T, [...V, '    * (playersLeft = 0),'])).not.toEqual([]);
      expect(bad(T, [...V, '    /* never closed'])).not.toEqual([]);
    });

    it('review29 round 2, N11, N12, N13, N23: a line comment ends at a lone CR, U+2028 and U+2029', () => {
      for (const end of ['\r', '\u2028', '\u2029']) {
        // N11 / N12: a guarded overwrite behind a line comment in the value slot
        expect(
          bad(T, [...V, `    // note${end}...(pending >= 0 ? { playersLeft: 1 } : {}),`]),
          JSON.stringify(end)
        ).not.toEqual([]);
        // N13: an index signature behind a line comment in the type slot
        expect(bad([...T, `  // note${end}[k: string]: unknown;`], V)).not.toEqual([]);
        // N23: code behind a line comment after the last region, and before the first
        expect(bad(T, V, `// note${end}export const y = 1;`)).not.toEqual([]);
        expect(
          gradedSlotProblems(`// note${end}import './evil.js';\n${file(T, V)}`, R)
        ).not.toEqual([]);
        expect(linesHoldingCode(splitSourceLines(`// a${end}x = 1;`))).toEqual(['x = 1;']);
      }
      // CR LF line ends change nothing (N09)
      expect(gradedSlotProblems(file(T, V).replace(/\n/g, '\r\n'), R, INHERITED)).toEqual([]);
    });

    it('missing or reordered markers are never a pass', () => {
      const t = file([], []);
      expect(gradedSlotProblems(t.replace('  // graded-region:r-b:begin\n', ''), R)).not.toEqual(
        []
      );
      expect(gradedSlotProblems(t, ['r-b', 'r-a', 'r-c'])).not.toEqual([]);
    });

    it('what holds code: comments are removed, never guessed from how a line starts', () => {
      expect(
        linesHoldingCode([
          '// c',
          '/* c */',
          '/** d',
          ' * e',
          ' */',
          '',
          'x; // t',
          '/* a */ /* b */',
        ])
      ).toEqual(['x; // t']);
      expect(linesHoldingCode(['/**/ x'])).toEqual(['/**/ x']);
      expect(linesHoldingCode(['/* a', 'b */ y', '* z'])).toEqual(['b */ y', '* z']);
      expect([...memberNames(['a: 1;', '  readonly b?: string;', 'c(): void;', 'd'])]).toEqual([
        'a',
        'b',
      ]);
    });
  });
});

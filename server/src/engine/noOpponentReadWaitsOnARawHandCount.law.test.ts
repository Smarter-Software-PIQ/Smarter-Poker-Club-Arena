/**
 * LAW: NO OPPONENT READ WAITS ON A RAW HAND COUNT WHERE A CREDIBILITY TEST EXISTS, UNLESS IT IS LISTED WITH ITS REASON
 * (2026-12-27, PLO/NLH lane worker gate28; root cause
 * docs/horse-root-causes.d/a-hand-count-stood-in-front-of-a-credibility-test-that-was-already-met.md).
 *
 * The fault of the owner's match of Dec 27 was a fixed count (15 hands) in front of a statistical test (0.90) that was
 * already sufficient. This law is the census of that CLASS: every comparison of a hand or opportunity count against a
 * number or a MIN / FLOOR / THIN constant in the two files that build opponent reads is listed in
 * docs/horse-opponent-read-floors.json with what it gates. A line of kind `test-behind` (a credibility test already
 * stands behind the count) must name the declared option under which the count is not asked, or say why it stands.
 * A new count in front of a read fails here until it is listed, classified and reasoned.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { HORSE_OPTION_DECLARATIONS } from './horseOptions/HorseOptionDeclarations.js';
import {
  maniacRaiseWidth,
  opponentExploitRead,
  presumedAggressorRead,
  withManiacCredibilityGate,
} from './HorseOpponentExploit.js';
import { raiser } from './maniacReadGrid.test-support.js';

const root = fileURLToPath(new URL('../../../', import.meta.url));
interface Floor {
  file: string;
  line: string;
  count: number;
  gates: string;
  kind: string;
  notAskedUnder?: string;
  status?: string;
}
const census = JSON.parse(readFileSync(`${root}docs/horse-opponent-read-floors.json`, 'utf8')) as {
  kinds: Record<string, string>;
  floors: Floor[];
};
const FILES = ['server/src/engine/HorseOpponentExploit.ts', 'server/src/engine/HorseMind.ts'];
const COUNT =
  /(?:\b|\.)(hands|fHands|n|threeBetOpp|facedAggr|fOpp|foldToBetOpp|postActs|opps|observed_hands)\s*(>=|<=|<|>)\s*(\d+(?:\.\d+)?|[A-Z][A-Z0-9_]*(?:MIN|FLOOR|THIN)[A-Z0-9_]*(?:\.[A-Za-z]+)?)|(?:>=|<|>|<=)\s*MANIAC_SAMPLE_GATE\.min[A-Za-z]+/;
function scan(file: string): Map<string, number> {
  const out = new Map<string, number>();
  for (const raw of readFileSync(`${root}${file}`, 'utf8').split('\n')) {
    const t = raw.trim();
    if (t.startsWith('*') || t.startsWith('//') || t.startsWith('/*')) continue;
    const code = t.split('//')[0].trim();
    const m = COUNT.exec(code);
    if (!m || m[3] === '0' || m[3] === '1') continue;
    out.set(code, (out.get(code) ?? 0) + 1);
  }
  return out;
}

describe('the census of counts in front of an opponent read', () => {
  for (const file of FILES)
    it(`${file}: every count is listed, and nothing listed is gone`, () => {
      const found = scan(file);
      const listed = new Map(
        census.floors.filter((f) => f.file === file).map((f) => [f.line, f.count])
      );
      const unlisted = [...found]
        .filter(([line, n]) => listed.get(line) !== n)
        .map(([line, n]) => `${n} x ${line}`);
      const gone = [...listed].filter(([line]) => !found.has(line)).map(([line]) => line);
      expect(
        unlisted,
        'a count in front of a read that the census does not list (add it with its kind and reason)'
      ).toEqual([]);
      expect(
        gone,
        'listed lines that are no longer in the file (remove them from the census)'
      ).toEqual([]);
    });
  it('every entry says what it gates and has a known kind', () => {
    for (const f of census.floors) {
      expect(Object.keys(census.kinds), f.line).toContain(f.kind);
      expect(f.gates.length, f.line).toBeGreaterThan(10);
      expect(f.notAskedUnder !== undefined || (f.status ?? '').length > 40, f.line).toBe(true);
    }
  });
  it('every entry has been examined: none is listed without a verdict (gate3, 2026-12-28)', () => {
    expect(Object.keys(census.kinds)).not.toContain('unexamined');
    for (const f of census.floors)
      expect(`${f.kind} ${f.gates} ${f.status ?? ''}`, f.line).not.toMatch(
        /unexamined|not classified/i
      );
  });
  it('a count with a credibility test behind it names the option that stops asking it, or says why it stands', () => {
    const declared = new Set(HORSE_OPTION_DECLARATIONS.map((d) => d.name));
    const behind = census.floors.filter((f) => f.kind === 'test-behind');
    expect(behind.length).toBeGreaterThan(0);
    for (const f of behind) {
      if (f.notAskedUnder !== undefined) expect(declared.has(f.notAskedUnder), f.line).toBe(true);
      else expect(f.status, f.line).toMatch(/^STANDS[:,] /);
    }
    // the three counts of the Dec 27 fault are the ones the option stops asking
    expect(
      behind.filter((f) => f.notAskedUnder === 'opponentReadIsNotWithheldOnAHandCount').length
    ).toBe(3);
  });
});

describe('the three counts are really not asked under the option (the census is not a paper list)', () => {
  it("Hold'em: 10 hands, 5 re-raise chances; Omaha: 10 hands", () => {
    const hu = 'holdem:hu' as never;
    const c = raiser({ hands: 9.2, pfr: 1, rfi: 1 });
    expect(c.hands).toBeLessThan(15);
    expect(
      maniacRaiseWidth(withManiacCredibilityGate(opponentExploitRead(c, hu, 'nlh'), c, hu, 'nlh'))
    ).not.toBeNull();
    const quiet = raiser({ hands: 10, pfr: 0, rfi: 0 });
    expect(
      presumedAggressorRead(null, quiet, 'omaha:hu' as never, 'plo4', { noHandFloor: true }).outcome
    ).toBe('disproved');
  });
});

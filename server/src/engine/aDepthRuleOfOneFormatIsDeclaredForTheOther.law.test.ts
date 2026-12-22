/**
 * LAW: A PREFLOP DEPTH RULE THAT EXISTS FOR ONE FORMAT IS DECLARED FOR THE OTHER, OR ITS ABSENCE IS JUSTIFIED
 * (cashtwo25, 2026-12-22; docs/horse-root-causes.d/the-cash-five-bet-jam-had-no-depth-price.md).
 *
 * Why: on 2026-10-25 tournaments got a depth rule on the 5-bet node (past 60 big blinds only aces and kings put the
 * stack in). It was written as `isTourney && ... effectiveStackBB > 60`, the cash side of the same node kept one fixed
 * bar at every depth, and nothing recorded that the cash side had been left out: for two months cash Horses moved
 * queens and ace-king all in 100 to 300 big blinds deep into a range that never folds (-22 +/- 9 big blinds a time,
 * n 79). A rule keyed on one format silently says nothing about the other.
 *
 * The law: every statement of HorsePreflop.ts that tests the format (`isTourney`, `!isTourney`, `ctx.mode === 'cash'`)
 * and, within the same four lines, compares a stack depth with a number carries a `FORMAT-DEPTH-RULE(<id>)` tag on the
 * line above it, and docs/horse-format-depth-rules.json says for that id what the rule does and, for the other format,
 * where its counterpart is declared or why there is none. A new depth rule for one format cannot land without the
 * other format's line. An option named as the counterpart must be a registered option.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { OPTION_SWITCH_REGISTRY } from './HorseOptionSwitch.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const SOURCE = readFileSync(join(HERE, 'HorsePreflop.ts'), 'utf8').split('\n');
const RECORD = JSON.parse(
  readFileSync(join(HERE, '../../../docs/horse-format-depth-rules.json'), 'utf8')
) as {
  schema: string;
  file: string;
  rules: Record<
    string,
    {
      format: 'tournament' | 'cash' | 'both';
      rule: string;
      otherFormat: { declared?: string; absent?: string; option?: string };
      tagOnly?: boolean;
    }
  >;
};

const code = (line: string): string => line.split('//')[0];
const DEPTH =
  /\b(effectiveStackBB|stackBB|effStackBB|straddleEffectiveBB)\b[^;\n]{0,24}?(<=|>=|<|>)\s*\d/;
const TOURNAMENT = /(?<![!\w.])isTourney\b/;
const CASH = /(!isTourney\b|ctx\.mode === 'cash')/;
const TAG = /\/\/ FORMAT-DEPTH-RULE\(([a-z0-9-]+)\)/;

/** The lines (0-based) where a format test meets a depth comparison within four lines. */
function sites(format: RegExp): number[] {
  const out: number[] = [];
  SOURCE.forEach((line, i) => {
    if (!format.test(code(line))) return;
    const window = SOURCE.slice(i, i + 4)
      .map(code)
      .join('\n');
    if (DEPTH.test(window)) out.push(i);
  });
  return out;
}
/** The tags on the comment lines directly above line i. */
function tagsAbove(i: number): string[] {
  const out: string[] = [];
  for (let k = i - 1; k >= 0 && SOURCE[k].trim().startsWith('//'); k--) {
    const m = TAG.exec(SOURCE[k]);
    if (m) out.push(m[1]);
  }
  return out;
}
const allTags = (): string[] => SOURCE.flatMap((l) => (TAG.exec(l) ? [TAG.exec(l)![1]] : []));

describe('LAW: a depth rule of one format is declared for the other', () => {
  it('the detector still finds the rules it was written on', () => {
    // the tournament 5-bet discipline and its seven siblings, three cash-only depth tests (2026-12-22)
    expect(sites(TOURNAMENT).length).toBeGreaterThanOrEqual(8);
    expect(sites(CASH).length).toBeGreaterThanOrEqual(3);
    expect(SOURCE.some((l) => /isTourney &&\s*$/.test(code(l)))).toBe(true);
  });

  it('every format-and-depth statement carries a tag with a record', () => {
    const untagged: string[] = [];
    for (const [format, list] of [
      ['tournament', sites(TOURNAMENT)],
      ['cash', sites(CASH)],
    ] as const)
      for (const i of list) {
        const tags = tagsAbove(i);
        const known = tags.filter((t) => RECORD.rules[t]);
        const fits = known.some(
          (t) => RECORD.rules[t].format === format || RECORD.rules[t].format === 'both'
        );
        if (!fits)
          untagged.push(
            `${format} depth rule at HorsePreflop.ts line ${i + 1}: ${SOURCE[i].trim()}`
          );
      }
    expect(
      untagged,
      'add `// FORMAT-DEPTH-RULE(<id>)` on the line above and an entry in docs/horse-format-depth-rules.json that says what the other format does'
    ).toEqual([]);
  });

  it('every record says what the rule does and what the other format does; no record is stale', () => {
    expect(RECORD.schema).toBe('horse-format-depth-rules/v1');
    const tags = new Set(allTags());
    for (const [id, r] of Object.entries(RECORD.rules)) {
      expect(tags.has(id), `${id} is recorded but no statement carries its tag`).toBe(true);
      expect(['tournament', 'cash', 'both']).toContain(r.format);
      expect(r.rule.trim().length, id).toBeGreaterThanOrEqual(24);
      const declared = r.otherFormat?.declared?.trim() ?? '';
      const absent = r.otherFormat?.absent?.trim() ?? '';
      expect(
        declared.length >= 24 !== absent.length >= 40,
        `${id}: otherFormat is either declared (where) or absent (why, at least 40 characters), not both and not neither`
      ).toBe(true);
      if (r.otherFormat.option) {
        expect(
          declared.length,
          `${id}: an option is named only as a declared counterpart`
        ).toBeGreaterThanOrEqual(24);
        expect(
          OPTION_SWITCH_REGISTRY.some((e) => e.name === r.otherFormat.option),
          id
        ).toBe(true);
      }
    }
    for (const t of tags) expect(RECORD.rules, `tag ${t} has no record`).toHaveProperty(t);
  });

  it('the cash 5-bet all in is the declared counterpart of the tournament 5-bet discipline, at both all-in sites', () => {
    const t = RECORD.rules['tournament-deep-five-bet-discipline'];
    expect(t.otherFormat.option).toBe('holdemCashFiveBetJamIsPricedByDepth');
    const cashSites = SOURCE.map((l, i) =>
      l.includes('FORMAT-DEPTH-RULE(cash-five-bet-jam-priced-by-depth)') ? i : -1
    ).filter((i) => i >= 0);
    expect(cashSites.length).toBe(2);
    for (const i of cashSites) {
      // from the tag to the all in it guards, however many lines that is
      const end = SOURCE.findIndex((l, k) => k > i && code(l).includes("return { a: 'jam' };"));
      expect(end).toBeGreaterThan(i);
      const block = SOURCE.slice(i, end + 1).join('\n');
      expect(block).toContain("ctx.cashFiveBetJamPriced === 'call'");
      expect(block).toContain("ctx.cashFiveBetJamPriced === 'fold'");
      expect(block).toContain("return { a: 'jam' };");
    }
    // the price is read nowhere else: no third place can move a cash stack in on a bar the price never saw
    expect(SOURCE.filter((l) => code(l).includes('ctx.cashFiveBetJamPriced')).length).toBe(4);
  });
});

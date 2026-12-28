/**
 * LAW: every owner rule has one written source, and its law cites the owner's words.
 *
 * Owner item relayed to this lane on 2026-12-17: "One written source for owner
 * rules: each owner rule should map to one law test that cites the owner's
 * words and date, so a later agent can't quietly change it."
 *
 * Why: the MTT paid depth drifted. The owner's order of 2026-10-29 (15%,
 * replacing the 12.5% of 2026-10-21) lived in the code's law while a note
 * outside the repository still said 12.5% weeks later.
 *
 * The registry is docs/owner-rules.d/ (one JSON file per rule; see
 * docs/OWNER-RULES.md). This law fails when:
 *   - a registry entry names a law test that does not exist;
 *   - an entry's law no longer carries the owner's words or the date it was given;
 *   - a law test claims an owner rule (OWNER_CLAIM in scripts/owner-rules-lib.mjs:
 *     a line that names Dan or the owner and marks the quote that follows as
 *     word for word) but no registry entry names it;
 *   - two entries share an id or the same words, or the paid-depth entry
 *     stops saying 10% (MTT_DEFAULT_PAYOUT_DEPTH).
 *
 * To add a rule: `node scripts/owner-rules.mjs draft <law path>`, check the
 * draft against the owner's message, save it as docs/owner-rules.d/<id>.json.
 * Changing an owner rule needs a new order from the owner: record it as a new
 * entry with `supersedes`, never by editing the old words.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { MTT_DEFAULT_PAYOUT_DEPTH } from '../server/src/tournament/mttPayoutDepth';
import { claimingLaws, flatten, readRules } from '../scripts/owner-rules-lib.mjs';

const ROOT = join(__dirname, '..');
const rules = readRules(ROOT);
const lawText = (p: string) => flatten(readFileSync(join(ROOT, p), 'utf8'));

describe('every owner rule has one written source', () => {
  it('the registry is not empty and every entry is complete', () => {
    expect(rules.length).toBeGreaterThan(50);
    for (const r of rules) {
      expect(r.file, 'file name is the id').toBe(`docs/owner-rules.d/${r.id}.json`);
      expect(typeof r.rule, r.file).toBe('string');
      expect(r.words?.length ?? 0, `${r.file}: words`).toBeGreaterThan(5);
      expect(r.date, `${r.file}: date`).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(typeof r.dateSource, `${r.file}: dateSource`).toBe('string');
      expect(typeof r.wordsKind, `${r.file}: wordsKind`).toBe('string');
    }
  });

  it('ids and words are unique: one entry per owner rule', () => {
    const ids = rules.map((r) => r.id);
    expect(new Set(ids).size).toBe(ids.length);
    const words = rules.map((r) => flatten(r.words));
    expect(words.filter((w, i) => words.indexOf(w) !== i)).toEqual([]);
  });

  it("every entry's law exists and cites the owner's words", () => {
    const broken: string[] = [];
    for (const r of rules) {
      for (const law of [r.law, ...(r.alsoCitedBy ?? [])]) {
        if (!existsSync(join(ROOT, law))) broken.push(`${r.file}: ${law} is missing`);
        else if (!lawText(law).includes(flatten(r.words)))
          broken.push(`${r.file}: ${law} no longer carries the owner's words`);
      }
      for (const law of r.relatedLaws ?? [])
        if (!existsSync(join(ROOT, law))) broken.push(`${r.file}: ${law} is missing`);
    }
    expect(broken).toEqual([]);
  });

  it('a date the registry says is stated in the law is still stated there', () => {
    const broken = rules
      .filter((r) => r.dateSource.startsWith('stated in the law'))
      .filter((r) => !lawText(r.law).includes(r.dateAsWritten ?? r.date))
      .map((r) => `${r.file}: ${r.law} does not state ${r.dateAsWritten ?? r.date}`);
    expect(broken).toEqual([]);
  });

  it('every law test that quotes the owner word for word is in the registry', () => {
    const covered = new Set(rules.flatMap((r) => [r.law, ...(r.alsoCitedBy ?? [])]));
    const missing = claimingLaws(ROOT).filter((f) => !covered.has(f));
    expect(
      missing,
      'Add an entry: node scripts/owner-rules.mjs draft <law path> > docs/owner-rules.d/<id>.json'
    ).toEqual([]);
  });

  it('the MTT paid depth is the owner order of 2026-12-27: 10%, superseding 15% and 12.5%', () => {
    const depth = rules.find((r) => r.id === 'mtt-paid-depth-is-ten-percent');
    expect(depth).toBeDefined();
    expect(depth!.date).toBe('2026-12-27');
    expect(depth!.value).toEqual({ paidDepthPercent: 10 });
    expect(depth!.value.paidDepthPercent).toBe(MTT_DEFAULT_PAYOUT_DEPTH);
    expect(depth!.words).toContain('10%');
    expect(depth!.supersedes).toEqual([
      expect.objectContaining({ value: { paidDepthPercent: 15 }, date: '2026-10-29' }),
      expect.objectContaining({ value: { paidDepthPercent: 12.5 }, date: '2026-10-21' }),
    ]);
    expect(depth!.relatedLaws).toContain(
      'tests/the-mtt-paid-depth-has-one-written-source.law.test.ts'
    );
    const stale = rules.filter((r) => r !== depth && /12\.5%/.test(r.words));
    expect(stale).toEqual([]);
  });
});

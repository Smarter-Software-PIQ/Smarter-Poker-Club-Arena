/**
 * LAW: a Horse option that is not on says why, in its authority file.
 *
 * On 2026-12-23 the owner asked for every option that was off to be validated and turned on. 333 registered options
 * were not on (32 off rows, 2 in watch-only, 299 with no row), and nothing in the repository said which of them were
 * waiting for a grade, which had failed one and which were simply forgotten: 50 had no authority file at all, and two
 * still claimed "Evidence MET" after a later failure had switched them off. Each now carries one line
 * (scripts/ops/horse-option-off-status-lib.mjs):
 *
 *   - Off status: ready | dead | booked YYYY-MM-DD | owner hold | needs a test | acts with its parent. <reason>
 *
 * "Not on" is every registered option without an `on` row in docs/horse-option-switch-state.json, except one whose
 * release default is ON and that has no row. The dates of booked grades are not judged here (a law that fails when a
 * day passes blocks every pull request): `node scripts/ops/horse-option-off-status.mjs` lists the overdue ones.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { OPTION_SWITCH_REGISTRY } from './HorseOptionSwitch.js';
// @ts-expect-error a plain ops module without types
import * as lib from '../../../scripts/ops/horse-option-off-status-lib.mjs';
// @ts-expect-error a plain ops module without types
import { parseAuthorityDocEvidence } from '../../../scripts/ops/horse-option-switch-lib.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const DIR = join(ROOT, 'docs/horse-option-authority.d');
const rows = JSON.parse(readFileSync(join(ROOT, 'docs/horse-option-switch-state.json'), 'utf8'))
  .rows as Record<string, { state: string }>;
const registered = new Set(OPTION_SWITCH_REGISTRY.map((e) => e.name));
const notOn = OPTION_SWITCH_REGISTRY.filter((e) =>
  rows[e.name] ? rows[e.name].state !== 'on' : e.releaseDefault !== 'on'
);
const read = (option: string): string | null => {
  const file = join(DIR, `${option}.md`);
  return existsSync(file) ? readFileSync(file, 'utf8') : null;
};

describe('LAW: an off Horse option states why', () => {
  it('reads the options that are not on', () => {
    expect(notOn.length).toBeGreaterThan(100);
  });

  it('every one of them has an authority file with one valid Off status', () => {
    const problems = notOn.flatMap((e) => {
      const text = read(e.name);
      return lib.offStatusProblems({
        option: e.name,
        text,
        offOnly: e.offOnly ?? null,
        evidence: parseAuthorityDocEvidence(text ?? ''),
        registered,
      });
    });
    expect(problems).toEqual([]);
  });

  it('the README states the rule the law holds', () => {
    const readme = read('README') ?? '';
    for (const kind of lib.OFF_STATUS_KINDS) expect(readme).toContain(kind);
    expect(readme).toContain('- Off status:');
  });

  describe('it fails when the rule is broken', () => {
    const judge = (line: string, more: Record<string, unknown> = {}) =>
      lib.offStatusProblems({
        option: 'anOption',
        text: `# anOption\n\nstatus\n\n## Off Status\n\n${line}\n`,
        registered: new Set(['anOption', 'itsSuccessor']),
        ...more,
      }) as string[];
    const WHY = 'Its one grade failed bar B2 on 1,204 decisions.';

    it('passes each kind with a reason', () => {
      for (const kind of ['dead', 'booked 2027-01-11', 'needs a test', 'acts with its parent'])
        expect(judge(`- Off status: ${kind}. ${WHY}`)).toEqual([]);
      expect(judge(`- Off status: owner hold. Owner order of 2026-11-19 16:47 Chicago.`)).toEqual(
        []
      );
      expect(judge(`- Off status: dead. Failed B4; superseded by itsSuccessor.`)).toEqual([]);
    });
    it('no file, no line, two lines, no reason, an unknown kind, no real date', () => {
      expect(judge('', { text: null })[0]).toContain('no authority file');
      expect(judge('nothing here')[0]).toContain('has no "- Off status');
      expect(judge(`- Off status: dead. ${WHY}\n- Off status: dead. ${WHY}`)[0]).toContain('2 "');
      expect(judge('- Off status: dead. Failed.')[0]).toContain('no reason');
      expect(judge(`- Off status: later. ${WHY}`)[0]).toContain('does not read');
      expect(judge(`- Off status: booked soon. ${WHY}`)[0]).toContain('does not read');
      expect(judge(`- Off status: booked 2026-02-30. ${WHY}`)[0]).toContain('not a date');
    });
    it('a dead option that still claims its evidence is met, or names no real successor', () => {
      expect(judge(`- Off status: dead. ${WHY}`, { evidence: 'met' })[0]).toContain('Evidence MET');
      expect(judge('- Off status: dead. Failed B4; superseded by nobodyKnows.')[0]).toContain(
        'not another registered option'
      );
    });
    it('ready needs a status paragraph that claims the evidence, and no lock', () => {
      expect(judge(`- Off status: ready. ${WHY}`, { evidence: 'met' })).toEqual([]);
      expect(judge(`- Off status: ready. ${WHY}`)[0]).toContain('does not claim');
      expect(
        judge(`- Off status: ready. ${WHY}`, { evidence: 'met', offOnly: { status: 'hold' } })[0]
      ).toContain('locked off-only');
    });
    it('a locked failure presented as waiting, and an owner hold with no owner', () => {
      expect(
        judge(`- Off status: needs a test. ${WHY}`, { offOnly: { status: 'harm' } })[0]
      ).toContain('locked off-only');
      expect(judge('- Off status: owner hold. The lane keeps it off for now.')[0]).toContain(
        "owner's order"
      );
    });
    it('names a booking whose date has passed, and only that one', () => {
      const s = [
        { option: 'a', kind: 'booked', date: '2026-12-22' },
        { option: 'b', kind: 'booked', date: '2026-12-23' },
        { option: 'c', kind: 'dead', date: null },
      ];
      expect(lib.overdueBookings(s, '2026-12-23').map((x: { option: string }) => x.option)).toEqual(
        ['a']
      );
    });
    it('the records PR of a switch-off adds the line, once', () => {
      const doc = '# anOption\n\nstatus\n';
      const once = lib.withOffStatus(doc, { auditId: 300, changedAt: '2026-12-24T01:00:00.000Z' });
      expect(lib.parseOffStatus(once).kind).toBe('needs a test');
      expect(lib.withOffStatus(once, null)).toBe(once);
    });
  });
});

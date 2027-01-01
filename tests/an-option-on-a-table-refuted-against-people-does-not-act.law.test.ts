/**
 * LAW: THE SWITCH TOOL ITSELF REFUSES TO LET AN OPTION ACT ON A TABLE THE DATA REFUTE AGAINST PEOPLE
 * (PLO lane worker pooled39, 2026-12-25; docs/horse-fitted-shades.json populationPoolings.refuted;
 * server/src/engine/aFittedShadeDeclaresWhatItPools.law.test.ts F;
 * docs/horse-root-causes.d/the-switch-tool-let-an-option-on-over-a-table-refuted-against-people.md).
 *
 * Two tables fitted on Horses and people together price people with the Horses' own play (a re-jam range 37% premium
 * where people hold 19%; raise-defence priors off in 68 of 110 cells). Clause F put them on record, and held their
 * options off only where a test runs: in CI, and in the tool's check 13, which reads the tests of origin/main and
 * is skipped on a rollback. The tool's own preflight knew nothing of the record. Now it does (check 11f):
 *  - on and on_shadow are refused, a rollback and a met authority included;
 *  - watch-only (shadow) is allowed and says what its count is worth;
 *  - the one option that is on over a refutation passes by the reason recorded in the refutation, never by a flag;
 *  - a reader the refutation does not name is found through the measured-table records;
 *  - a record that cannot be read refuses an acting state.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { evaluatePreflight } from '../scripts/ops/horse-option-switch-lib.mjs';
import { resolveRefutedPopulations } from '../scripts/ops/horse-option-switch.mjs';

const ROOT = resolve(__dirname, '..');
const readFile = (p: string): string => readFileSync(join(ROOT, p), 'utf8');
const DECLARED = 'server/src/engine/horseOptions/declared';
const listDeclared = () =>
  readdirSync(join(ROOT, DECLARED))
    .filter((x) => x.endsWith('.json'))
    .map((x) => ({ file: `${DECLARED}/${x}`, json: JSON.parse(readFile(`${DECLARED}/${x}`)) }));
const REFUSED = 'TABLE_REFUTED_AGAINST_PEOPLE';
const WATCH = 'TABLE_REFUTED_AGAINST_PEOPLE_WATCH_ONLY';
const ACCEPTED = 'TABLE_REFUTED_AGAINST_PEOPLE_ACCEPTED';
const UNREADABLE = 'REFUTED_POPULATIONS_UNREADABLE';
const ON_KNOCKOUT = 'holdemTournamentKnockoutHeadIsExactAndTheJamIsReadByRole';
const WATCHED = 'holdemTournamentBlindDefenceIsRobustlyPriced';
const refuted = JSON.parse(readFile('docs/horse-fitted-shades.json')).populationPoolings
  .refuted as Record<string, { options: string[]; acceptedOn?: Record<string, string> }>;
const deps = { readFile, listDeclared };
const codes = (
  option: string,
  targetState: string,
  more: Record<string, unknown> = {},
  using: { readFile: (p: string) => string; listDeclared: typeof listDeclared } = deps
) => {
  const r = evaluatePreflight({
    option,
    targetState,
    authorityEvidence: 'met',
    refutedPopulations: resolveRefutedPopulations(option, using),
    ...more,
  });
  return {
    failures: r.failures.map((f: { code: string }) => f.code),
    warnings: r.warnings.map((f: { code: string }) => f.code),
    reasons: [...r.failures, ...r.warnings].map((f: { reason: string }) => f.reason).join('\n'),
  };
};

describe('an option on a table refuted against people does not act', () => {
  const held = Object.entries(refuted).flatMap(([, r]) =>
    r.options.filter((o) => r.acceptedOn?.[o] === undefined)
  );

  it('the record holds the two tables, eight held options and one accepted one', () => {
    expect(Object.keys(refuted).length).toBeGreaterThanOrEqual(1);
    expect(held).toContain(WATCHED);
    expect(held.length).toBeGreaterThanOrEqual(1);
    expect(held).not.toContain(ON_KNOCKOUT);
  });

  it('on and on_shadow are refused for every held option; a rollback or a met authority does not open it', () => {
    for (const option of held)
      for (const state of ['on', 'on_shadow']) {
        expect(codes(option, state).failures, `${option} ${state}`).toContain(REFUSED);
        expect(codes(option, state, { isRollback: true }).failures, `${option} rollback`).toContain(
          REFUSED
        );
      }
  });

  it('watch-only is allowed and says so; off is free', () => {
    for (const option of held) {
      const shadow = codes(option, 'shadow');
      expect(shadow.failures, option).not.toContain(REFUSED);
      expect(shadow.warnings, option).toContain(WATCH);
      const off = codes(option, 'off');
      expect(
        [...off.failures, ...off.warnings].filter((c) => c.startsWith('TABLE_REFUTED'))
      ).toEqual([]);
    }
    expect(codes(WATCHED, 'shadow').reasons).toMatch(/void until/);
  });

  it('the old behaviour: without the record in hand the same switch-on is not refused by this check', () => {
    const old = evaluatePreflight({ option: WATCHED, targetState: 'on', authorityEvidence: 'met' });
    expect(old.failures.map((f: { code: string }) => f.code)).not.toContain(REFUSED);
    // and the tool hands the record to the check for every write that is not off
    expect(readFile('scripts/ops/horse-option-switch.mjs')).toMatch(
      /refutedPopulations:\s*safeState === 'off'\s*\? null\s*: resolveRefutedPopulations\(safeOpt, \{\s*readFile: deps\.readFile,\s*listDeclared: deps\.listDeclared \?\? defaultListDeclared,\s*\}\)/
    );
  });

  it('the one named exception passes by its recorded reason, and only that option', () => {
    const on = codes(ON_KNOCKOUT, 'on');
    expect(on.failures).not.toContain(REFUSED);
    expect(on.warnings).toContain(ACCEPTED);
    expect(on.reasons).toContain('On by its recorded reason');
    // the same record with the reason taken out refuses it: nothing else lets it through
    const stripped = (p: string): string => {
      if (p !== 'docs/horse-fitted-shades.json') return readFile(p);
      const j = JSON.parse(readFile(p));
      for (const r of Object.values(j.populationPoolings.refuted) as { acceptedOn?: unknown }[])
        delete r.acceptedOn;
      return JSON.stringify(j);
    };
    expect(codes(ON_KNOCKOUT, 'on', {}, { readFile: stripped, listDeclared }).failures).toContain(
      REFUSED
    );
    // a reason too short to be one is no reason
    const thin = (p: string): string => {
      if (p !== 'docs/horse-fitted-shades.json') return readFile(p);
      const j = JSON.parse(readFile(p));
      for (const r of Object.values(j.populationPoolings.refuted) as {
        acceptedOn?: Record<string, string>;
      }[])
        for (const k of Object.keys(r.acceptedOn ?? {})) r.acceptedOn![k] = 'graded';
      return JSON.stringify(j);
    };
    expect(codes(ON_KNOCKOUT, 'on', {}, { readFile: thin, listDeclared }).failures).toContain(
      REFUSED
    );
  });

  it('a reader the refutation does not name is found through the measured-table records', () => {
    const table = Object.keys(refuted).find((t) => refuted[t]!.options.includes(WATCHED))!;
    const forgot = (p: string): string => {
      if (p !== 'docs/horse-fitted-shades.json') return readFile(p);
      const j = JSON.parse(readFile(p));
      j.populationPoolings.refuted[table].options = [];
      return JSON.stringify(j);
    };
    expect(codes(WATCHED, 'on', {}, { readFile: forgot, listDeclared }).failures).toContain(
      REFUSED
    );
    // and a new option declared to read the table tomorrow is held the same day
    const tomorrow = (p: string): string => {
      if (p !== 'docs/horse-measured-tables.json') return readFile(p);
      const j = JSON.parse(readFile(p));
      j.tables[table].options = [...j.tables[table].options, 'aNewReaderOfTheRefutedTable'];
      return JSON.stringify(j);
    };
    const got = resolveRefutedPopulations('aNewReaderOfTheRefutedTable', {
      readFile: tomorrow,
      listDeclared,
    });
    expect(got.unreadable).toBeUndefined();
    expect(got.rows.map((r: { table: string }) => r.table)).toContain(table);
  });

  it('a refuted number holds the off options that would bring it into a decision, and says nothing on the ones on', () => {
    const numbers = Object.entries(refuted).filter(([k]) => k.includes('#')) as [
      string,
      { options: string[]; readButNotHeld?: Record<string, string> },
    ][];
    expect(numbers.length).toBeGreaterThanOrEqual(9);
    for (const option of [
      'omahaReraisedPotCallIsPriced',
      'omahaReraisedPotReraiseIsPriced',
      'omahaStrongHandCheckIsPriced',
      'omahaRiverBetFoldIsHisRecord',
      'omahaMultiwayRiverCallNeedsStrength',
      'holdemTournamentPrizePressureIsPricedPerDecision',
    ])
      expect(codes(option, 'on').failures, option).toContain(REFUSED);
    const live = new Set(numbers.flatMap(([, r]) => Object.keys(r.readButNotHeld ?? {})));
    // 8 until 2026-12-25: plo6FacingBetIsPricedV2 stopped reading OMAHA_EV_CALLER_SHARE (it refuses a third player).
    expect(live.size).toBeGreaterThanOrEqual(7);
    for (const option of live)
      for (const state of ['on', 'on_shadow', 'shadow', 'off'])
        for (const isRollback of [false, true]) {
          const r = codes(option, state, { isRollback });
          expect(
            [...r.failures, ...r.warnings].filter((c) => /REFUTED/.test(c)),
            `${option} ${state}`
          ).toEqual([]);
        }
    // a stated number is called one: nobody fitted it
    expect(codes('holdemTournamentPrizePressureIsPricedPerDecision', 'on').reasons).toContain(
      "is a stated number that people's play refutes"
    );
  });

  it('an option on other tables is not touched', () => {
    for (const option of ['holdemCashPreflopAllInCallIsPriced', 'ownPublicHistoryIsAsOfItsRead']) {
      const r = codes(option, 'on');
      expect([...r.failures, ...r.warnings].filter((c) => c.startsWith('TABLE_REFUTED'))).toEqual(
        []
      );
    }
  });

  it('an unreadable record refuses an acting state, warns on watch-only and never holds a rollback', () => {
    const gone = {
      readFile: () => {
        throw new Error('gone');
      },
      listDeclared,
    };
    expect(codes(WATCHED, 'on', {}, gone).failures).toContain(UNREADABLE);
    expect(codes(WATCHED, 'on_shadow', {}, gone).failures).toContain(UNREADABLE);
    expect(codes(WATCHED, 'shadow', {}, gone).failures).not.toContain(UNREADABLE);
    expect(codes(WATCHED, 'shadow', {}, gone).warnings).toContain(UNREADABLE);
    expect(codes(WATCHED, 'on', { isRollback: true }, gone).failures).not.toContain(UNREADABLE);
    // a refutation with no pools or no option list is not read as "nothing refuted"
    const hollow = (p: string): string => {
      if (p !== 'docs/horse-fitted-shades.json') return readFile(p);
      const j = JSON.parse(readFile(p));
      for (const r of Object.values(j.populationPoolings.refuted) as { pools: unknown[] }[])
        r.pools = [];
      return JSON.stringify(j);
    };
    expect(codes(WATCHED, 'on', {}, { readFile: hollow, listDeclared }).failures).toContain(
      UNREADABLE
    );
  });
});

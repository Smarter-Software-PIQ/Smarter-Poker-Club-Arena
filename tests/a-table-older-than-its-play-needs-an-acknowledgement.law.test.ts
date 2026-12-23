/**
 * LAW: AN OPTION DOES NOT GO ON, ON_SHADOW OR SHADOW ON A TABLE OLDER THAN THE PLAY IT MEASURES WITHOUT A STATED
 * ACKNOWLEDGEMENT (PLO lead-24 worker stale24, 2026-12-20; docs/horse-root-causes.d/measured-tables-go-stale.md).
 *
 * The switch's preflight (scripts/ops/horse-option-switch.mjs, check 11c) reads each measured table the option prices
 * on (docs/horse-measured-tables.json and the declarations' measuredTables), the newest switch change of every option
 * (public.ca_horse_style_switch_audit) and the recorded source fixes (docs/horse-source-fixes.json). A table whose
 * fit window ends before the newest change to the play it measures (an option matching its playChangedBy), or whose
 * window is unknown, is a warning and refuses the switch until --ack-stale-table names it. This law holds:
 *   A  the newest change is the latest matching switch change or source-fix merge, never a non-matching one;
 *   B  staleTablesOfOption flags a table fitted before that change and a table with an unknown window, not a fresh one
 *      and not a people table no Horse option changes;
 *   C  evaluatePreflight warns and refuses (STALE_TABLE_NOT_ACKNOWLEDGED) for shadow / on_shadow / on, admits with
 *      the acknowledgement (the warning stays), exempts off and a rollback, and warns when the records are unreadable;
 *   D  the CLI wiring: resolveStaleTables reads the real records; the PLO6 river case of 2026-12-20 (a table fitted to
 *      Dec 13 while Omaha options changed after it) is refused; --ack-stale-table parses into the flags.
 * On the code before this law the preflight had no such check: C fails (no refusal).
 */
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { evaluatePreflight, parseCliArgs } from '../scripts/ops/horse-option-switch-lib.mjs';
import {
  NEWEST_SWITCH_CHANGE_SQL,
  resolveStaleTables,
} from '../scripts/ops/horse-option-switch.mjs';
import {
  newestPlayChange,
  staleTablesOfOption,
} from '../scripts/ops/horse-measured-tables-lib.mjs';

const ROOT = resolve(__dirname, '..');
const readFile = (p: string): string => readFileSync(join(ROOT, p), 'utf8');
const rec = (o: Record<string, unknown>) => ({
  options: ['optX'],
  whose: 'pooled',
  measures: 'river wagers answered heads-up, every bettor unlabelled (test)',
  fitWindow: { from: '2026-11-01', to: '2026-12-13', recorded: 'test header' },
  horseShare: 0.95,
  playChangedBy: ['^(omaha|plo)'],
  ...o,
});
const audit = [
  { option: 'omahaRiverBetPriorReadsHisFrequency', changed_at: '2026-11-29T01:08:06Z' },
  { option: 'plo6SomethingNew', changed_at: '2026-12-15T10:00:00Z' },
  { option: 'holdemUnrelated', changed_at: '2026-12-19T10:00:00Z' },
];

describe('a table older than the play it measures needs an acknowledgement', () => {
  it('A: the newest change is the latest MATCHING switch change or source fix', () => {
    expect(newestPlayChange(rec({}), { auditNewest: audit })).toMatchObject({
      at: '2026-12-15T10:00:00.000Z',
    });
    const fixes = [
      { id: 'f', pr: 1, merged: '2026-12-20', options: ['omahaFlopFacingBetEv'], files: ['x'] },
    ];
    expect(newestPlayChange(rec({}), { auditNewest: audit, sourceFixes: fixes }).by).toMatch(
      /source fix f/
    );
    expect(newestPlayChange(rec({ playChangedBy: ['^holdem'] }), { auditNewest: audit }).at).toBe(
      '2026-12-19T10:00:00.000Z'
    );
  });

  it('B: stale, unknown and fresh tables', () => {
    const tables = {
      'src/engine/A.json': rec({}),
      'src/engine/B.json': rec({
        fitWindow: { unknown: 'no dates recorded in the file or its header' },
      }),
      'src/engine/C.json': rec({
        fitWindow: { from: '2026-12-16', to: '2026-12-20', recorded: 'test header' },
      }),
      'src/engine/D.json': rec({ whose: 'people', playChangedBy: [] }),
      'src/engine/E.json': rec({ options: ['other'] }),
    };
    const rows = staleTablesOfOption('optX', { tables, auditNewest: audit });
    expect(rows.map((r: { table: string }) => r.table)).toEqual([
      'src/engine/A.json',
      'src/engine/B.json',
    ]);
    expect(rows[0].reason).toMatch(/fitted on play to 2026-12-13/);
  });

  it('C: refused without the acknowledgement, admitted with it, exempt off and rollback', () => {
    const staleTables = {
      rows: [
        { table: 'src/engine/A.json', reason: 'src/engine/A.json: fitted on play to 2026-12-13' },
      ],
      ack: [] as string[],
    };
    for (const targetState of ['shadow', 'on_shadow', 'on']) {
      const r = evaluatePreflight({
        option: 'optX',
        targetState,
        staleTables,
        authorityEvidence: 'met',
      });
      expect(r.failures.map((f: { code: string }) => f.code)).toContain(
        'STALE_TABLE_NOT_ACKNOWLEDGED'
      );
      expect(r.warnings.map((w: { code: string }) => w.code)).toContain(
        'MEASURED_TABLE_OLDER_THAN_ITS_PLAY'
      );
      const ok = evaluatePreflight({
        option: 'optX',
        targetState,
        staleTables: { ...staleTables, ack: ['src/engine/A.json'] },
        authorityEvidence: 'met',
      });
      expect(ok.failures.map((f: { code: string }) => f.code)).not.toContain(
        'STALE_TABLE_NOT_ACKNOWLEDGED'
      );
      expect(ok.warnings.map((w: { code: string }) => w.code)).toContain(
        'MEASURED_TABLE_OLDER_THAN_ITS_PLAY'
      );
    }
    const off = evaluatePreflight({ option: 'optX', targetState: 'off', staleTables });
    expect(off.failures.map((f: { code: string }) => f.code)).not.toContain(
      'STALE_TABLE_NOT_ACKNOWLEDGED'
    );
    const rb = evaluatePreflight({
      option: 'optX',
      targetState: 'on',
      staleTables,
      isRollback: true,
      authorityEvidence: 'met',
    });
    expect(rb.failures.map((f: { code: string }) => f.code)).not.toContain(
      'STALE_TABLE_NOT_ACKNOWLEDGED'
    );
    const unread = evaluatePreflight({
      option: 'optX',
      targetState: 'shadow',
      staleTables: { rows: [], ack: [], unreadable: 'x' },
    });
    expect(unread.warnings.map((w: { code: string }) => w.code)).toContain(
      'MEASURED_TABLES_UNREADABLE'
    );
  });

  it('D: the CLI reads the real records and refuses the 2026-12-20 PLO6 case; the flag parses', () => {
    const declared = [
      {
        file: 'server/src/engine/horseOptions/declared/plo6Test.json',
        json: {
          name: 'plo6Test',
          measuredTables: {
            'src/engine/HorsePlo6TestTables.json': rec({ options: ['plo6Test'] }),
          },
        },
      },
    ];
    let asked = '';
    const queryDb = (sql: string) => {
      asked = sql;
      return audit;
    };
    const r = resolveStaleTables('plo6Test', {
      readFile,
      queryDb,
      listDeclared: () => declared,
      ack: [],
    });
    expect(asked).toBe(NEWEST_SWITCH_CHANGE_SQL);
    expect(r.unreadable).toBeUndefined();
    expect(r.rows.map((x: { table: string }) => x.table)).toEqual([
      'src/engine/HorsePlo6TestTables.json',
    ]);
    const pre = evaluatePreflight({
      option: 'plo6Test',
      targetState: 'on',
      staleTables: r,
      authorityEvidence: 'met',
    });
    expect(pre.ok).toBe(false);
    // a real live option on a real table: the river range-advantage bluff prices on a table fitted Nov 19-26
    const live = resolveStaleTables('omahaRiverBluffIsPricedOnRangeAdvantage', {
      readFile,
      queryDb,
      listDeclared: () => [],
      ack: [],
    });
    expect(live.rows.map((x: { table: string }) => x.table)).toContain(
      'src/engine/HorseOmahaOpeningBluffRangeTables.json'
    );
    // an unreadable audit still checks unknown windows and says so
    const bad = resolveStaleTables('plo6Test', {
      readFile,
      queryDb: () => {
        throw new Error('down');
      },
      listDeclared: () => declared,
    });
    expect(bad.unreadable).toMatch(/switch audit could not be read/);
    expect(
      parseCliArgs([
        'preflight',
        'x',
        'on',
        '--ack-stale-table',
        'src/engine/A.json,src/engine/B.json',
        '--ack-stale-table',
        'src/engine/C.json',
      ]).flags.ackStaleTable
    ).toEqual(['src/engine/A.json', 'src/engine/B.json', 'src/engine/C.json']);
  });
});

/**
 * LAW: A SWITCH NAMES THE ON OPTIONS IT WAKES OR SILENCES (PLO lead-24 worker dead24, 2026-12-21;
 * docs/horse-root-causes.d/an-option-can-be-on-and-do-nothing.md).
 *
 * omahaRiverBluffIsPricedOnPeopleFolds (ON Dec 3) turns the heads-up river check into the same bet
 * omahaRiverBluffIsPricedOnRangeAdvantage would make, earlier in the decision chain: the range option was ON and
 * changed nothing for 18 days, and switching people-folds off or rolling it back would have woken it at once on a
 * Horse-range table fitted Nov 19-26. Check 11c looks only at the option being switched and exempts off and a
 * rollback, so nothing would have warned. Check 11d (scripts/ops/horse-option-switch-lib.mjs) holds:
 *   A  switchNeighbours reads docs/horse-option-preemption.json: people-folds going off wakes the range option;
 *      people-folds going on silences it; the range option going on while people-folds is on changes nothing;
 *   B  evaluatePreflight warns for every woken option and refuses (WAKES_ON_STALE_TABLE) when a table it prices on is
 *      one 11c flags, until --ack-wake names it (a rollback included); it warns, never refuses, going on;
 *   C  the CLI wiring: resolvePreemption finds the stale Horse-range table of the woken option from the real records;
 *      --ack-wake parses; a warning object prints as text (it printed "[object Object]" before).
 * On the code before this law the preflight had no such check: B fails (no refusal, no warning).
 */
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { evaluatePreflight, parseCliArgs } from '../scripts/ops/horse-option-switch-lib.mjs';
import { formatPreflightWarning, resolvePreemption } from '../scripts/ops/horse-option-switch.mjs';
import {
  PREEMPTION_FILE,
  orderOf,
  parsePreemptionRecord,
  switchNeighbours,
} from '../scripts/ops/horse-option-preemption-lib.mjs';

const ROOT = resolve(__dirname, '..');
const readFile = (p: string): string => readFileSync(join(ROOT, p), 'utf8');
const record = parsePreemptionRecord(readFile(PREEMPTION_FILE));
const PF = 'omahaRiverBluffIsPricedOnPeopleFolds';
const RANGE = 'omahaRiverBluffIsPricedOnRangeAdvantage';

const base = {
  option: PF,
  targetState: 'off',
  nowUtc: new Date('2026-12-21T07:10:00Z'),
  changedBy: 'law',
  lane: 'test',
  reason: 'law test',
  currentRows: [{ option: PF, state: 'on' }],
};
const codes = (xs: Array<{ code?: string } | string>) =>
  xs.map((x) => (typeof x === 'string' ? x : x.code));

describe('a switch names the ON options it wakes or silences', () => {
  it('A: the record orders people-folds before the range option, and the neighbours follow it', () => {
    expect(orderOf(record, PF, RANGE)).toBe(-1);
    const off = switchNeighbours(record, {
      option: PF,
      targetState: 'off',
      isRollback: true,
      currentState: 'on',
      onNow: [PF, RANGE],
    });
    expect(off.going).toBe('off');
    expect(off.wakes.map((w) => w.option)).toEqual([RANGE]);
    const on = switchNeighbours(record, {
      option: PF,
      targetState: 'on',
      currentState: 'off',
      onNow: [RANGE],
    });
    expect(on.willPreempt.map((w) => w.option)).toEqual([RANGE]);
    const arrive = switchNeighbours(record, {
      option: RANGE,
      targetState: 'on',
      currentState: 'off',
      onNow: [PF],
    });
    expect(arrive.preemptedOnArrival.map((w) => w.option)).toEqual([PF]);
    // an option the record does not order wakes nothing
    expect(
      switchNeighbours(record, {
        option: 'noSuchOption',
        targetState: 'off',
        currentState: 'on',
        onNow: [PF, RANGE],
      }).wakes
    ).toEqual([]);
  });

  it('B: a woken option on a stale table refuses the switch until --ack-wake names it; a rollback is not exempt', () => {
    const stale = {
      option: RANGE,
      spot: 'river',
      staleRows: [{ table: 't.json', reason: 't.json: fitted on play to 2026-11-26' }],
    };
    for (const isRollback of [false, true]) {
      const r = evaluatePreflight({
        ...base,
        isRollback,
        preemption: { going: 'off', wakes: [stale], mayWake: [], ack: [] },
      });
      expect(codes(r.failures)).toContain('WAKES_ON_STALE_TABLE');
      expect(codes(r.warnings)).toContain('PREEMPTED_OPTION_WAKES');
    }
    const acked = evaluatePreflight({
      ...base,
      preemption: { going: 'off', wakes: [stale], mayWake: [], ack: [RANGE] },
    });
    expect(codes(acked.failures)).not.toContain('WAKES_ON_STALE_TABLE');
    expect(codes(acked.warnings)).toContain('PREEMPTED_OPTION_WAKES');
    const fresh = evaluatePreflight({
      ...base,
      preemption: { going: 'off', wakes: [{ ...stale, staleRows: [] }], mayWake: ['x'], ack: [] },
    });
    expect(codes(fresh.failures)).not.toContain('WAKES_ON_STALE_TABLE');
    expect(codes(fresh.warnings)).toEqual(
      expect.arrayContaining(['PREEMPTED_OPTION_WAKES', 'ACTS_BEFORE_ON_OPTIONS'])
    );
    const goingOn = evaluatePreflight({
      ...base,
      targetState: 'on',
      currentRows: [],
      preemption: {
        going: 'on',
        wakes: [],
        willPreempt: [{ option: RANGE, spot: 'river' }],
        preemptedOnArrival: [{ option: 'y', spot: 's' }],
        ack: [],
      },
    });
    expect(codes(goingOn.warnings)).toEqual(
      expect.arrayContaining(['WILL_PREEMPT_ON_OPTION', 'WILL_BE_PREEMPTED'])
    );
    expect(codes(goingOn.failures)).not.toContain('WAKES_ON_STALE_TABLE');
    expect(
      codes(evaluatePreflight({ ...base, preemption: { unreadable: 'gone' } }).warnings)
    ).toContain('PREEMPTION_RECORD_UNREADABLE');
  });

  it('C: the CLI finds the stale Horse-range table of the woken option from the real records; --ack-wake parses; warnings print', () => {
    const queryDb = () => [
      { option: 'omahaRiverCheckedToBetIsMeasured', changed_at: '2026-12-01T00:00:00Z' },
    ];
    const p = resolvePreemption(PF, 'off', {
      isRollback: true,
      currentRows: [
        { option: PF, state: 'on' },
        { option: RANGE, state: 'on' },
      ],
      readFile,
      queryDb,
      listDeclared: () => [],
      ack: [],
    });
    expect(p.unreadable).toBeUndefined();
    expect(p.wakes.map((w: { option: string }) => w.option)).toEqual([RANGE]);
    expect(
      p.wakes[0].staleRows.some((r: { table: string }) =>
        /HorseOmahaOpeningBluffRangeTables/.test(r.table)
      )
    ).toBe(true);
    const gone = resolvePreemption(PF, 'off', {
      currentRows: [],
      readFile: () => {
        throw new Error('no file');
      },
      queryDb,
      listDeclared: () => [],
    });
    expect(gone.unreadable).toMatch(/could not be read/);
    expect(
      parseCliArgs(['preflight', PF, 'off', '--ack-wake', `${RANGE},x`]).flags.ackWake
    ).toEqual([RANGE, 'x']);
    expect(formatPreflightWarning({ code: 'PREEMPTED_OPTION_WAKES', reason: 'r' })).toBe(
      'WARN [PREEMPTED_OPTION_WAKES]: r'
    );
    expect(formatPreflightWarning('plain')).toBe('WARN: plain');
  });
});

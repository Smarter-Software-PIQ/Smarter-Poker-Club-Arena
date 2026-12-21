/**
 * The dormant-option report (scripts/ops/horse-option-dormant.mjs; dead24, 2026-12-21). omahaRiverBluffIsPricedOnRangeAdvantage
 * was ON 18 days and changed nothing (omahaRiverBluffIsPricedOnPeopleFolds took its spot first); the switch count
 * read "78 on". The report names every ON option that has not acted in the window and why, and exits 10 when one has
 * not (docs/horse-root-causes.d/an-option-can-be-on-and-do-nothing.md).
 */
import { describe, expect, it } from 'vitest';
import {
  ON_OPTIONS_SQL,
  dormantReport,
  formatDormantReport,
  ownReceipts,
  personReceiptsSql,
  telemetrySql,
} from '../../scripts/ops/horse-option-dormant-lib.mjs';
import { readActivityReceipts, run } from '../../scripts/ops/horse-option-dormant.mjs';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

const UNTIL = Date.parse('2026-12-21T06:00:00Z');
const PF = 'omahaRiverBluffIsPricedOnPeopleFolds';
const RANGE = 'omahaRiverBluffIsPricedOnRangeAdvantage';
const acted = {
  [PF]: { keys: ['omaha_river_bluff_priced_on_people_folds'] },
  [RANGE]: { keys: ['omaha_river_bluff_priced_on_range'] },
  quietOne: { keys: ['quiet_one_seen'] },
  rareOne: { keys: ['rare_one_seen'] },
  sharedA: { keys: ['shared_key'] },
  sharedB: { keys: ['shared_key', 'b_own'] },
  prefixed: { prefixes: ['pref_x_'] },
  noReceipt: { keys: [], reason: 'changes the think time only' },
};
const options = Object.keys(acted).map((option) => ({ option, on_at: '2026-11-27T19:13:00Z' }));
const telemetry = [
  { feature: 'omaha_river_bluff_priced_on_people_folds', last_day: '2026-12-20', n_window: 3925 },
  { feature: 'omaha_river_bluff_priced_on_range', last_day: '2026-12-03', n_window: 0 },
  { feature: 'rare_one_seen', last_day: '2026-12-19', n_window: 3 },
  { feature: 'shared_key', last_day: '2026-12-20', n_window: 100 },
  { feature: 'pref_x_called', last_day: '2026-12-08', n_window: 400 },
];
const preemption = {
  schema: 'horse-option-preemption/v1',
  chains: [],
  sameStepOrder: {},
  preemptions: [
    {
      first: PF,
      then: RANGE,
      spot: 'heads-up river check',
      full: true,
      evidence: 'e',
      measuredAt: '2026-12-21',
    },
  ],
};
const bundle = {
  untilMs: UNTIL,
  days: 14,
  options,
  telemetry,
  person: [{ option: PF, n_window: 119, last_at: '2026-12-19T14:35:00Z' }],
  perHandOptions: [PF, RANGE],
};
const receipts = ownReceipts(acted, Object.keys(acted));

describe('the dormant-option report', () => {
  const rep = dormantReport({ bundle, receipts, preemption, days: 14, untilMs: UNTIL });
  const row = (o: string) => rep.rows.find((r: { option: string }) => r.option === o)!;
  it('names the pre-empted option with the option that acts first, and an option nothing explains as NOT ACTED', () => {
    expect(row(RANGE).verdict).toBe(`PRE-EMPTED by ${PF}`);
    expect(row(RANGE).lastActed).toBe('2026-12-03');
    expect(row(RANGE).person).toBe(0);
    expect(row('quietOne').verdict).toBe('NOT ACTED');
    expect(row('quietOne').reason).toMatch(/none in 120 days/);
    expect(rep.flags).toBe(true);
  });
  it('tells ACTIVE from RARE, counts prefixes, notes shared-only receipts and an option that went quiet', () => {
    expect(row(PF).verdict).toBe('ACTIVE');
    expect(row(PF).person).toBe(119);
    expect(row('rareOne').verdict).toBe('RARE');
    expect(row('sharedA').reason).toMatch(/only receipts it shares/);
    expect(row('sharedB').reason).toMatch(/only receipts it shares/);
    expect(row('prefixed').verdict).toBe('ACTIVE');
    expect(row('prefixed').reason).toMatch(/nothing since 2026-12-08/);
    expect(row('noReceipt').verdict).toBe('RECEIPT MISSING');
    expect(row('noReceipt').person).toBeNull();
    expect(rep.rows[0].option).toBe(RANGE);
    expect(formatDormantReport(rep)).toMatch(/PRE-EMPTED 1, NOT ACTED 1/);
  });
  it('without the declared pre-emption the same option is NOT ACTED, never silently ACTIVE', () => {
    const r = dormantReport({ bundle, receipts, preemption: null, days: 14, untilMs: UNTIL });
    expect(r.rows.find((x: { option: string }) => x.option === RANGE).verdict).toBe('NOT ACTED');
  });
  it('a failed telemetry read is UNREAD and incomplete, not a clean zero', () => {
    const r = dormantReport({
      bundle: { ...bundle, telemetry: null },
      receipts,
      preemption,
      days: 14,
      untilMs: UNTIL,
    });
    expect(r.rows.find((x: { option: string }) => x.option === PF).verdict).toBe('UNREAD');
    expect(r.incomplete).toBe(true);
  });
  it('builds single read-only SELECTs with escaped prefixes', () => {
    const t = telemetrySql(receipts, { untilMs: UNTIL, days: 14 })!;
    for (const q of [ON_OPTIONS_SQL, t, personReceiptsSql({ untilMs: UNTIL, days: 14 })]) {
      expect(q.trim().startsWith('SELECT')).toBe(true);
      expect(q).not.toContain(';');
    }
    expect(t).toContain("LIKE 'pref\\_x\\_%'");
    expect(t).toContain("date '2026-12-07'");
  });
});

describe('the CLI exit codes', () => {
  const out: string[] = [];
  const io = {
    stdout: (s: string) => out.push(s),
    stderr: (s: string) => out.push(s),
    now: () => UNTIL,
  };
  const realOn = [
    { option: PF, on_at: '2026-12-03T22:22:37Z' },
    { option: RANGE, on_at: '2026-11-27T19:13:00Z' },
  ];
  const query = (tele: unknown) => (sql: string) => {
    if (sql === ON_OPTIONS_SQL) return realOn;
    if (sql.includes('horse_brain_telemetry')) {
      if (tele instanceof Error) throw tele;
      return tele;
    }
    return [];
  };
  it('10 when an ON option is pre-empted (the real record and receipts), 0 when every option acted', () => {
    expect(run([], { ...io, query: query(telemetry) })).toBe(10);
    expect(
      run([], {
        ...io,
        query: query([
          {
            feature: 'omaha_river_bluff_priced_on_people_folds',
            last_day: '2026-12-20',
            n_window: 3925,
          },
          { feature: 'omaha_river_bluff_priced_on_range', last_day: '2026-12-20', n_window: 50 },
        ]),
      })
    ).toBe(0);
  });
  it('12 when a read fails, 64 on a bad argument, 70 when the ON options cannot be read', () => {
    expect(run([], { ...io, query: query(new Error('timeout')) })).toBe(12);
    expect(run(['--days', 'x'], { ...io, query: query([]) })).toBe(64);
    expect(
      run([], {
        ...io,
        query: () => {
          throw new Error('down');
        },
      })
    ).toBe(70);
  });
});

describe('the activity receipts the report also reads', () => {
  const ROOT = resolve(__dirname, '../..');
  const activity = readActivityReceipts(ROOT) as Record<string, { keys: string[]; why: string }>;
  const engineText = (() => {
    const out: string[] = [];
    const walk = (d: string): void => {
      for (const n of readdirSync(d)) {
        const p = join(d, n);
        if (statSync(p).isDirectory()) walk(p);
        else if (n.endsWith('.ts') && !n.includes('.test.')) out.push(readFileSync(p, 'utf8'));
      }
    };
    walk(join(ROOT, 'server/src/engine'));
    return out.join('\n');
  })();
  it('names registered options, each key a receipt the engine fires, each with its reason', () => {
    const switchRows = JSON.parse(
      readFileSync(join(ROOT, 'docs/horse-option-switch-state.json'), 'utf8')
    ).rows;
    expect(Object.keys(activity).length).toBeGreaterThan(0);
    for (const [o, x] of Object.entries(activity)) {
      expect(Object.hasOwn(switchRows, o), `${o} has no switch row`).toBe(true);
      expect(x.why.length, o).toBeGreaterThan(20);
      for (const k of x.keys)
        expect(
          engineText.includes(`'${k}'`),
          `${o}: ${k} is fired nowhere in server/src/engine`
        ).toBe(true);
    }
  });
  it('an activity receipt makes an option ACTIVE that its acted receipts alone call NOT ACTED', () => {
    const acted2 = { optStyle: { keys: ['opt_style_changed_action_seen'] } };
    const b = {
      ...bundle,
      options: [{ option: 'optStyle', on_at: null }],
      telemetry: [{ feature: 'opt_style_seen', last_day: '2026-12-20', n_window: 500 }],
      person: [],
      perHandOptions: [],
    };
    const plain = dormantReport({
      bundle: b,
      receipts: ownReceipts(acted2, ['optStyle']),
      preemption: null,
      days: 14,
      untilMs: UNTIL,
    });
    const withActivity = dormantReport({
      bundle: b,
      receipts: ownReceipts(acted2, ['optStyle'], { optStyle: { keys: ['opt_style_seen'] } }),
      preemption: null,
      days: 14,
      untilMs: UNTIL,
    });
    expect(plain.rows[0].verdict).toBe('NOT ACTED');
    expect(withActivity.rows[0].verdict).toBe('ACTIVE');
  });
});

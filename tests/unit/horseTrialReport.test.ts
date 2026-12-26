import { describe, expect, it } from 'vitest';
import {
  effectOf,
  lineAt,
  formatTrialReport,
  splitCheck,
  trialReport,
} from '../../scripts/ops/horse-trial-report-lib.mjs';
import { parseArgs } from '../../scripts/ops/horse-trial-report.mjs';

/**
 * THE TRIAL READER (2026-12-03; a harm check since 2026-12-25): no estimate while the trial runs, and afterwards only
 * STOPPED FOR HARM, NO HARM SEEN (with the smallest harm it could have seen) or NO ANSWER. It never says that an option
 * is better or passes, however good the numbers look.
 */
const trial = (over: Record<string, unknown> = {}) => ({
  trial_id: '11111111-2222-4333-8444-555555555555',
  option: 'omahaCardImpact',
  game: 'plo45',
  direction: 'turn_off',
  streets: ['turn', 'river'],
  share_bp: 5000,
  starts_at: '2026-12-27T00:00:00Z',
  expires_at: '2027-02-07T00:00:00Z',
  status: 'running',
  stop_reason: null,
  bars_sha256: 'b'.repeat(64),
  harm_z: -2.8,
  min_changed: 50,
  chip_cap: 10000,
  sample_person: 300,
  sample_horse: 20000,
  last_check: null,
  ...over,
});
let seq = 0;
const row = (arm: 'on' | 'off', chips: number, ground: 'person' | 'horse' = 'person') => ({
  hand_id: `h${seq++}`,
  arm,
  game: 'plo4',
  ground,
  applied: arm === 'off',
  luck_free_chips: chips,
  luck_removed: true,
  big_blind: 2,
});
/** The option looks 20 bb better than its absence: the best-looking result a trial can have. */
const rows = () => {
  const out = [];
  for (let i = 0; i < 200; i++) out.push(row('on', 40 + (i % 5) * 4));
  for (let i = 0; i < 200; i++) out.push(row('off', (i % 5) * 4));
  for (let i = 0; i < 60; i++) out.push(row(i % 2 ? 'on' : 'off', (i % 7) - 3, 'horse'));
  return out;
};

describe('the reader says only what a harm check can say', () => {
  it('a running trial prints counts and the split, no estimate', () => {
    const r = trialReport(trial(), rows());
    expect(r.effects).toBeNull();
    const text = formatTrialReport(r);
    expect(text).toMatch('NO ESTIMATE');
    expect(text).not.toMatch(/on minus off|ANSWER/);
    expect(text).toMatch('person on 200 / off 200 of 300');
  });
  it('however good the numbers look, an ended trial is never a gain and never a pass', () => {
    for (const stop_reason of ['S4 expiry', 'S6 sample reached']) {
      const text = formatTrialReport(
        trialReport(trial({ status: 'expired', stop_reason }), rows())
      );
      expect(text).toMatch('ANSWER NO HARM SEEN');
      expect(text).toMatch(/smallest harm it would catch four times in five: \d/);
      expect(text).not.toMatch(/\bMET\b|\bpassed\b|better|improv/i);
    }
  });
  it('a harm stop names what the database found; any other stop is no answer', () => {
    const harm = trial({
      status: 'stopped',
      stop_reason: 'S1 harm',
      last_check: { stop: 'S1 harm', ground: 'person', harmful: 'on' },
    });
    expect(formatTrialReport(trialReport(harm, rows()))).toMatch(
      'STOPPED FOR HARM: {"stop":"S1 harm","ground":"person","harmful":"on"}'
    );
    for (const stop_reason of [
      'manual: x',
      'S2 split',
      'S5 trips',
      'S7 switch changed',
      'S8 harm check fails',
    ])
      expect(trialReport(trial({ status: 'stopped', stop_reason }), rows()).answer).toBe(
        'NO ANSWER'
      );
  });
  it('the cost cap ends a trial with no verdict', () => {
    const cost = trial({
      status: 'stopped',
      stop_reason: 'S3 cost',
      last_check: { stop: 'S3 cost', figures: { treated_behind_chips: 10020 } },
    });
    const text = formatTrialReport(trialReport(cost, rows()));
    expect(text).toMatch(
      'STOPPED BY COST, NO VERDICT: the treated hands were 10020.00 chips behind'
    );
    expect(text).not.toMatch('FOR HARM');
  });
  it('the two grounds are never added together', () => {
    expect(effectOf(rows(), 'person').estimate).toBeCloseTo(20, 6);
    expect(Math.abs(effectOf(rows(), 'horse').estimate!)).toBeLessThan(1);
  });
  it('a trial without enough hands has no answer: never "no harm seen" from nothing', () => {
    const expired = trial({ status: 'expired', stop_reason: 'S4 expiry' });
    const none = formatTrialReport(trialReport(expired, []));
    expect(none).toMatch('ANSWER NO ANSWER: too few hands on both grounds');
    expect(none).not.toMatch('NO HARM SEEN');
    // 49 against 200: the rule never looked at it
    const few = [
      ...[...Array(49).keys()].map((i) => row('on', i % 5)),
      ...[...Array(200).keys()].map((i) => row('off', i % 5)),
    ];
    expect(trialReport(expired, few).answer).toBe('NO ANSWER');
  });
  it('a ground that was never looked at says so beside one that was', () => {
    const r = trialReport(trial({ status: 'expired', stop_reason: 'S4 expiry' }), rows());
    const text = formatTrialReport(r);
    expect(text).toMatch('HORSE-ONLY: NOTHING CAN BE SAID (on 30, off 30');
    expect(text).toMatch('ANSWER NO HARM SEEN on WITH A PERSON, down to');
  });
  it('the smallest harm is that of the line the last look was held to, not of the planned sample', () => {
    // 1,250 of 20,000 planned: the line is 2.8 x 16^(1/4) = 5.6 standard errors, twice the harm line
    expect(lineAt(-2.8, 20_000, 1_250)).toBeCloseTo(5.6, 6);
    expect(lineAt(-2.8, 300, 900)).toBe(2.8);
    const out = [];
    for (let i = 0; i < 1_250; i++) out.push(row(i % 2 ? 'on' : 'off', (i % 7) - 3, 'horse'));
    const e = trialReport(trial({ status: 'expired', stop_reason: 'S4 expiry' }), out).effects!
      .horse;
    expect(e.smallestHarmSeen).toBeCloseTo(6.44 * e.se, 6);
  });
});

describe('the statistics', () => {
  it('the split counts the treated state: off for turn_off, on for turn_on', () => {
    const r = [...Array(300).keys()].map((i) => row(i < 60 ? 'off' : 'on', 0));
    expect(splitCheck(r, trial({ share_bp: 2000 })).z).toBeCloseTo(0, 6);
    expect(
      Math.abs(splitCheck(r, trial({ share_bp: 2000, direction: 'turn_on' })).z!)
    ).toBeGreaterThan(4);
  });
  it('arguments', () => {
    expect(parseArgs(['--trial', '11111111-2222-4333-8444-555555555555', '--json']).json).toBe(
      true
    );
    expect(() => parseArgs(['--trial', 'x'])).toThrow();
  });
});

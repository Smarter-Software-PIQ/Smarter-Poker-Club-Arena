import { describe, expect, it } from 'vitest';
import {
  effectOf,
  formatTrialReport,
  splitCheck,
  trialAnswer,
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
  sample_person: 1700,
  sample_horse: 10000,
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
    expect(text).toMatch('person on 200 / off 200 of 1700');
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
    expect(trialAnswer(trial({ status: 'stopped', stop_reason: 'S3 chips' }))).toBe(
      'STOPPED FOR HARM'
    );
    for (const stop_reason of ['manual: x', 'S2 split', 'S5 trips', 'S7 switch changed'])
      expect(trialAnswer(trial({ status: 'stopped', stop_reason }))).toBe('NO ANSWER');
  });
  it('the two grounds are never added together', () => {
    expect(effectOf(rows(), 'person').estimate).toBeCloseTo(20, 6);
    expect(Math.abs(effectOf(rows(), 'horse').estimate!)).toBeLessThan(1);
  });
  it('no row at all is a report, not a crash', () => {
    expect(
      formatTrialReport(trialReport(trial({ status: 'expired', stop_reason: 'S4 expiry' }), []))
    ).toMatch('n/a');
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

import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  TRIAL_HASH_PREFIX,
  exposedHands,
  trialHandKey,
  trialTreated,
} from '../../scripts/ops/horse-trial-exposed-hands-lib.mjs';
import { main, recordsOf } from '../../scripts/ops/horse-trial-exposed-hands.mjs';

/**
 * THE EXPOSED-HANDS TOOL, FILE SIDE (2026-12-26, trialsafe31): build writes a list or refuses it whole, filter drops the
 * exposed hands from a job's own pull in every shape a lane job keeps (array, {"hands": []}, JSON lines, gzip), a dry
 * run changes nothing, and check answers 5 when an exposed hand is still there. The arm rule itself is held equal to
 * the engine's by server/src/benchmark/aReplayHonoursTheTrialStateOfEachHand.law.test.ts.
 */
const TRIAL = '7d1f3a52-6c1e-4b7a-9e55-2f0a8c4d9b11';
const TABLE = '00000000-0000-4000-8000-000000000007';
const BUILT = '2026-12-28T00:00:00.000Z';
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const trialRow = {
  trial_id: TRIAL,
  option: 'omahaCardImpact',
  direction: 'turn_off',
  game: 'plo45',
  streets: ['turn', 'river'],
  share_bp: 5000,
  starts_at: '2026-12-27T12:00:00Z',
  stopped_at: null,
  expires_at: '2027-02-07T12:00:00Z',
  status: 'running',
};
const hand = (n: number, over: Record<string, unknown> = {}) => ({
  id: id(n),
  t: TABLE,
  n,
  s: '2026-12-27T18:00:00Z',
  e: '2026-12-27T18:01:00Z',
  g: 'plo4',
  sp: 'table',
  aof: false,
  as: 'chips',
  st: ['preflop', 'flop', 'turn'],
  r: [],
  ...over,
});
const treatedNos = Array.from({ length: 60 }, (_, i) => i + 1).filter((n) =>
  trialTreated(TRIAL, trialHandKey(TABLE, n)!, 5000)
);
const untreatedNos = Array.from({ length: 60 }, (_, i) => i + 1).filter(
  (n) => !treatedNos.includes(n)
);

describe('horse-trial-exposed-hands: build, filter, check', () => {
  let dir = '';
  let out: string[] = [];
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'trial-exposed-'));
    out = [];
    vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => void out.push(a.join(' ')));
    vi.spyOn(console, 'error').mockImplementation((...a: unknown[]) => void out.push(a.join(' ')));
  });
  afterEach(() => vi.restoreAllMocks());
  const put = (name: string, value: unknown) => {
    const p = join(dir, name);
    writeFileSync(p, typeof value === 'string' ? value : JSON.stringify(value));
    return p;
  };
  const build = (hands: unknown[], scope = 'reach') => {
    const exposed = join(dir, 'exposed.json');
    const rc = main([
      'build',
      '--scope',
      scope,
      '--trials',
      put('trials.json', [trialRow]),
      '--hands',
      put('hands.json', hands),
      '--out',
      exposed,
      '--built-at',
      BUILT,
    ]);
    return { rc, exposed };
  };

  it('both arms exist in sixty hands (the cases below are not vacuous)', () => {
    expect(treatedNos.length).toBeGreaterThan(10);
    expect(untreatedNos.length).toBeGreaterThan(10);
  });

  it('build lists exactly the treated hands and a contradiction writes no file', () => {
    const all = Array.from({ length: 60 }, (_, i) => hand(i + 1));
    const { rc, exposed } = build(all);
    expect(rc).toBe(0);
    const file = JSON.parse(readFileSync(exposed, 'utf8'));
    expect(Object.keys(file.hands).sort()).toEqual(treatedNos.map(id).sort());
    expect(file.trials[0]).toMatchObject({ trialId: TRIAL, flipped: 'off', stopped: false });
    // a receipt that says the control arm on a treated hand: refused whole
    const bad = join(dir, 'bad.json');
    const rc2 = main([
      'build',
      '--scope',
      'reach',
      '--trials',
      put('trials.json', [trialRow]),
      '--hands',
      put('hands2.json', [hand(treatedNos[0]!, { r: [{ t: TRIAL, arm: 'on', ap: false }] })]),
      '--out',
      bad,
      '--built-at',
      BUILT,
    ]);
    expect(rc2).toBe(3);
    expect(() => readFileSync(bad)).toThrow();
    expect(out.join('\n')).toMatch(/REFUSED: 1 receipt/);
  });

  it('filter is a dry run unless told, keeps each file shape, and check answers 5 until the hands are gone', () => {
    const { exposed } = build(Array.from({ length: 60 }, (_, i) => hand(i + 1)));
    const t = id(treatedNos[0]!);
    const u = id(untreatedNos[0]!);
    const arr = put('page.json', [{ id: t }, { id: u }]);
    const job = put('job.json', {
      meta: 1,
      hands: [
        { hand: { handId: t }, nodes: [] },
        { hand: { handId: u }, nodes: [] },
      ],
    });
    const lines = put(
      'rows.jsonl',
      // psql prints SET before the rows of a script that sets a timeout: that line is no hand and is kept
      `SET\n${JSON.stringify({ hand_id: t })}\n${JSON.stringify({ hand_id: u })}\n`
    );
    const gz = join(dir, 'part.jsonl.gz');
    writeFileSync(
      gz,
      gzipSync(`${JSON.stringify({ handId: u })}\n${JSON.stringify({ handId: t })}\n`)
    );
    const files = [arr, job, lines, gz];
    expect(main(['check', '--exposed', exposed, ...files])).toBe(5);
    expect(main(['filter', '--exposed', exposed, ...files])).toBe(0);
    expect(out.at(-1)).toMatch(/^DRY RUN: 8 hands in 4 file\(s\), 4 exposed to a trial$/);
    expect(JSON.parse(readFileSync(arr, 'utf8'))).toHaveLength(2);
    expect(main(['filter', '--exposed', exposed, '--in-place', ...files])).toBe(0);
    expect(out.at(-1)).toMatch(
      /^FILTERED: 8 hands in 4 file\(s\), 4 exposed to a trial and dropped$/
    );
    expect(JSON.parse(readFileSync(arr, 'utf8'))).toEqual([{ id: u }]);
    expect(JSON.parse(readFileSync(job, 'utf8'))).toEqual({
      meta: 1,
      hands: [{ hand: { handId: u }, nodes: [] }],
    });
    expect(readFileSync(lines, 'utf8')).toBe(`SET\n${JSON.stringify({ hand_id: u })}\n`);
    expect(gunzipSync(readFileSync(gz)).toString('utf8')).toBe(
      `${JSON.stringify({ handId: u })}\n`
    );
    expect(main(['check', '--exposed', exposed, ...files])).toBe(0);
    expect(recordsOf(arr).records).toHaveLength(1);
  });

  it('a record with no hand id stops the filter, and unknown arguments are usage errors', () => {
    const { exposed } = build([hand(treatedNos[0]!)]);
    const odd = put('odd.json', [{ nothing: 1 }]);
    expect(main(['filter', '--exposed', exposed, '--in-place', odd])).toBe(4);
    expect(JSON.parse(readFileSync(odd, 'utf8'))).toEqual([{ nothing: 1 }]);
    expect(main(['filter', '--exposed', exposed, '--bogus', odd])).toBe(64);
    expect(main(['filter', '--exposed', exposed])).toBe(64);
    expect(main(['nothing'])).toBe(64);
    expect(
      main([
        'sql',
        '--from',
        '2026-12-27T06:00:00Z',
        '--to',
        '2026-12-28T06:00:00Z',
        '--which',
        'hands',
      ])
    ).toBe(0);
    expect(out.at(-1)).toMatch(/^select /);
    expect(main(['filter', '--exposed', join(dir, 'missing.json'), odd])).toBe(2);
  });

  it('a trial that stopped lists the hands of the ten minutes after it and none later', () => {
    const stopped = { ...trialRow, stopped_at: '2026-12-27T18:00:30Z', status: 'stopped' };
    const n = treatedNos[0]!;
    const r = exposedHands(
      [stopped],
      [hand(n), hand(treatedNos[1]!, { s: '2026-12-27T18:15:00Z', e: '2026-12-27T18:16:00Z' })],
      [],
      Date.parse(BUILT),
      'reach'
    );
    expect(r.exposed.hands).toEqual({ [id(n)]: { t: TRIAL, s: 'boundary' } });
  });

  it("THE ARM RULE IS THE ENGINE'S: the offline rule gives the committed engine vectors, both arms", () => {
    // scripts/ops/horse-trial-arm-vectors.json is held to the ENGINE by the server law; this holds the offline rule
    // to it. (The first version of this test compared the rule with itself: an arm `<=` and a changed prefix passed.)
    const v = JSON.parse(
      readFileSync(join(__dirname, '../../scripts/ops/horse-trial-arm-vectors.json'), 'utf8')
    ) as {
      prefix: string;
      cases: Array<{ trial: string; table: string; hand: number; share: number; on: boolean }>;
    };
    expect(TRIAL_HASH_PREFIX).toBe(v.prefix);
    expect(v.prefix).toBe('horse-trial-v1:');
    let on = 0;
    for (const c of v.cases) {
      const key = trialHandKey(c.table, c.hand);
      expect(key).toBe(`${c.table}:${c.hand}`);
      expect(trialTreated(c.trial, key!, c.share), JSON.stringify(c)).toBe(c.on);
      if (c.on) on++;
    }
    expect(v.cases.length).toBeGreaterThanOrEqual(150);
    expect(on).toBeGreaterThan(20);
    expect(v.cases.length - on).toBeGreaterThan(20);
    expect(trialTreated(TRIAL, trialHandKey(TABLE, 1)!, 10000)).toBe(false);
    expect(trialTreated(TRIAL, trialHandKey(TABLE, 1)!, 0)).toBe(false);
  });

  it('TWO SPAN FILES: a hand that is in both is listed once and the build does not refuse itself', () => {
    const t = treatedNos[0]!;
    const a = put('span-a.json', [hand(t), hand(untreatedNos[0]!)]);
    const b = put('span-b.json', [hand(t), hand(treatedNos[1]!)]);
    const exposed = join(dir, 'two.json');
    const rc = main([
      'build',
      '--scope',
      'reach',
      '--trials',
      put('trials.json', [trialRow]),
      '--hands',
      `${a},${b}`,
      '--out',
      exposed,
      '--built-at',
      BUILT,
    ]);
    expect(rc).toBe(0);
    expect(out.join('\n')).toMatch(/hands read 3 \(1 given twice, read once\)/);
    expect(Object.keys(JSON.parse(readFileSync(exposed, 'utf8')).hands).sort()).toEqual(
      [id(t), id(treatedNos[1]!)].sort()
    );
  });

  it('the scope is named: whole-arm lists a treated hand that ended on the flop, reach does not', () => {
    const flop = hand(treatedNos[0]!, { st: ['preflop', 'flop'] });
    const reach = build([flop], 'reach');
    expect(Object.keys(JSON.parse(readFileSync(reach.exposed, 'utf8')).hands)).toEqual([]);
    const whole = build([flop], 'whole-arm');
    const file = JSON.parse(readFileSync(whole.exposed, 'utf8'));
    expect(file.scope).toBe('whole-arm');
    expect(file.hands).toEqual({ [id(treatedNos[0]!)]: { t: TRIAL, s: 'unreached' } });
    const args = ['--trials', put('trials.json', [trialRow]), '--hands', put('h.json', [flop])];
    expect(main(['build', ...args, '--out', join(dir, 'x.json'), '--built-at', BUILT])).toBe(64);
    expect(main(['build', '--scope', 'all', ...args, '--out', join(dir, 'x.json')])).toBe(64);
  });

  it('a hand of the trial with no table id or hand number refuses the list; an empty pull is left alone', () => {
    const bad = join(dir, 'nokey.json');
    const rc = main([
      'build',
      '--scope',
      'reach',
      '--trials',
      put('trials.json', [trialRow]),
      '--hands',
      put('hk.json', [hand(treatedNos[0]!, { t: null })]),
      '--out',
      bad,
      '--built-at',
      BUILT,
    ]);
    expect(rc).toBe(3);
    expect(() => readFileSync(bad)).toThrow();
    expect(out.join('\n')).toMatch(/no table id or hand number/);
    const { exposed } = build([hand(treatedNos[0]!)]);
    const empty = put('empty.jsonl', '');
    const emptyJson = put('empty.json', '');
    expect(main(['filter', '--exposed', exposed, '--in-place', empty, emptyJson])).toBe(0);
    expect(readFileSync(empty, 'utf8')).toBe('');
    expect(main(['check', '--exposed', exposed, empty, emptyJson])).toBe(0);
  });
});

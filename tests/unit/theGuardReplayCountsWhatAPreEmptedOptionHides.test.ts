/**
 * The option guard's replay counts what a pre-empted option hides (dead24, 2026-12-21;
 * docs/horse-root-causes.d/an-option-can-be-on-and-do-nothing.md).
 *
 * omahaRiverBluffIsPricedOnPeopleFolds turns the heads-up river check into the bet omahaRiverBluffIsPricedOnRangeAdvantage
 * would make. The guard replay's OFF arm turned only people-folds off, so the range option made the same bet there and
 * the replay saw "no change": Dec 14-17, people-folds bet at 6 of 5,142 nodes, the OFF arm bet the same at 2 through
 * the range option, and the guard printed "changed 4". Now the replay script turns the option and the ON options it is
 * declared to pre-empt off in the base arm `off`, adds them back in `fallback` and `on`; the valuation reads "changed"
 * as on vs fallback (what switching the option off changes live) and prints the pair (on vs neither) with the covered
 * nodes, and a VERDICT line: JUDGED, or NOT JUDGEABLE with the reason.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { gzipSync } from 'node:zlib';
import { afterAll, describe, expect, it } from 'vitest';
import { EXIT_REPORT_FLAGS } from '../../scripts/ops/ops-report-exit-codes.mjs';

const ROOT = resolve(__dirname, '../..');
const PY = join(ROOT, 'scripts/ops/horse-option-guard-replay.py');
const OPTION = 'omahaRiverBluffIsPricedOnPeopleFolds';
const RANGE = 'omahaRiverBluffIsPricedOnRangeAdvantage';
const RECEIPT = 'omaha_river_bluff_priced_on_people_folds';
const work = mkdtempSync(join(tmpdir(), 'guard-preempt-'));
afterAll(() => rmSync(work, { recursive: true, force: true }));

type Node = {
  id: string;
  live: boolean;
  acts: boolean;
  recorded: string;
  neither: string;
  fallback?: string;
  on: string;
  onMixed?: boolean;
  /** the hand's game (default plo5) and whether it is a tournament hand (default cash) */
  gv?: string;
  trn?: boolean;
};

/** Ordinary river checks the live arm reproduces on every seed: the SELF-CHECK (inputs24, 2026-12-21) needs at least
 *  30 live decisions in the option's cells before any verdict is JUDGED. `bad` makes the live Horse bet where every
 *  seed checks (a replay that does not reproduce its own live arm). */
const filler = (n: number, bad = false): Node[] =>
  Array.from({ length: n }, (_, i) => ({
    id: `f${i}`,
    live: false,
    acts: false,
    recorded: bad ? 'raise' : 'check',
    neither: 'check',
    fallback: 'check',
    on: 'check',
  }));

function fixture(
  name: string,
  given: Node[],
  withFallback: boolean,
  extra: Node[] = filler(40),
  arm: string | null = 'per-horse'
) {
  const nodes = [...given, ...extra];
  const dir = join(work, name);
  mkdirSync(join(dir, 'replay/ext'), { recursive: true });
  mkdirSync(join(dir, 'replay/out'), { recursive: true });
  mkdirSync(join(dir, 'full'), { recursive: true });
  const ext: string[] = [];
  const full: string[] = [];
  const rows: string[] = [
    JSON.stringify({
      meta: {
        memory: 'on',
        ...(arm ? { memoryArm: arm } : {}),
        handReceipts: 'live-writer',
        handReceiptOptions: [OPTION],
      },
    }),
  ];
  for (const s of nodes) {
    const live = s.recorded === 'raise' ? 'bet' : s.recorded;
    ext.push(
      JSON.stringify({
        handId: s.id,
        createdAt: '2026-12-15T12:00:00+00:00',
        variant: s.gv ?? 'plo5',
        ...(s.trn ? { tournamentId: 't-1' } : {}),
        bigBlind: 2,
        players: [
          { seat: 1, userId: 'person-1', isHorse: false },
          { seat: 2, userId: 'horse-2', isHorse: true },
        ],
        horseHoleCards: {},
        actions: [
          { ord: 1, seat: 1, action: 'check', stage: 'river', origin: 'player', amount: 0 },
          {
            ord: 2,
            seat: 2,
            action: live,
            stage: 'river',
            origin: 'horse_policy',
            amount: live === 'bet' ? 6 : 0,
            userId: 'horse-2',
            publicNode: { status: 'captured', pot: 12, toCall: 0, currentBet: 0 },
          },
        ],
      })
    );
    full.push(
      JSON.stringify({
        id: s.id,
        ca: '2026-12-15T12:00:00+00:00',
        gv: s.gv ?? 'plo5',
        bb: 2,
        cc: ['2s', '7d', '9c', 'Jh', '3s'],
        pl: [
          { s: 1, u: 'person-1', h: false },
          { s: 2, u: 'horse-2', h: true },
        ],
        shown: {},
        act: [
          [1, 'check', 0, 'river', 'player', 12, 0, 0],
          [2, live, live === 'bet' ? 6 : 0, 'river', 'horse_policy', 12, 0, 0],
        ],
        rec: s.live ? [{ r: `${OPTION}:check>bet`, d: 1 }] : null,
        facts: null,
      })
    );
    const arms: Record<string, unknown> = {
      off: { kinds: { [s.neither]: 3 }, receipts: ['decide'] },
      on: {
        kinds: s.onMixed ? { [s.on]: 2, check: 1 } : { [s.on]: 3 },
        receipts: s.acts ? ['decide', RECEIPT] : ['decide'],
        ...(s.acts
          ? {
              seeds: Array.from({ length: 3 }, () => ({ k: s.on })),
              handReceipts: Array.from({ length: 3 }, () => [`${OPTION}:check>bet`]),
            }
          : {}),
      },
    };
    if (withFallback)
      arms.fallback = { kinds: { [s.fallback ?? s.neither]: 3 }, receipts: ['decide'] };
    rows.push(
      JSON.stringify({ hand: s.id, seat: 2, street: 'river', ord: 2, recorded: s.recorded, arms })
    );
  }
  writeFileSync(join(dir, 'replay/ext/people.jsonl.gz'), gzipSync(ext.join('\n') + '\n'));
  writeFileSync(join(dir, 'full/f-all.jsonl.gz'), gzipSync(full.join('\n') + '\n'));
  writeFileSync(join(dir, 'replay/out/people-onoff.jsonl'), rows.join('\n') + '\n');
  writeFileSync(
    join(dir, 'replay/switch-live.json'),
    JSON.stringify([
      { option: OPTION, state: 'on' },
      { option: RANGE, state: 'on' },
    ])
  );
  if (withFallback) writeFileSync(join(dir, 'replay/preempted.json'), JSON.stringify([RANGE]));
  return dir;
}

function value(dir: string) {
  const r = spawnSync(
    'python3',
    [
      PY,
      'value',
      '--replay',
      join(dir, 'replay'),
      '--full',
      join(dir, 'full'),
      '--option',
      OPTION,
      '--since',
      '2026-12-14T13:00:00+00:00',
      '--mix-since',
      '2026-12-03T00:00:00+00:00',
      '--json',
      join(dir, 'guard.json'),
    ],
    { encoding: 'utf8' }
  );
  return {
    status: r.status,
    out: r.stdout,
    err: r.stderr,
    json: () => JSON.parse(readFileSync(join(dir, 'guard.json'), 'utf8')),
  };
}

// the Dec 14-17 shape, reproduced: people-folds bets at 6 nodes (all live), the range option bets the same at 2 of
// them when people-folds is off
const six: Node[] = [1, 2, 3, 4, 5, 6].map((i) => ({
  id: `h${i}`,
  live: true,
  acts: true,
  recorded: 'raise',
  neither: 'check',
  fallback: i <= 2 ? 'raise' : 'check',
  on: 'raise',
}));

describe('the guard replay and a pre-empted option', () => {
  it('reads changed as on vs fallback, prints the pair and the covered nodes, and judges a reproduced option', () => {
    const r = value(fixture('pair', six, true));
    expect(r.status).toBe(0);
    const j = r.json();
    expect(j.changed_total).toBe(4);
    expect(j.preemption).toMatchObject({
      pair_changed: 6,
      covered: 2,
      fallback_changed: 2,
      preempted: [RANGE],
      option_changed: 4,
    });
    expect(j.verdict.status).toBe('JUDGED');
    expect(r.out).toMatch(
      /PRE-EMPTION: .* by the pair together vs neither 6; of those, made the same by the fallback when .* is off 2/
    );
    expect(r.out).toMatch(/VERDICT: JUDGED/);
  });
  it('a replay that does not reproduce its own live arm is NOT JUDGEABLE whatever its receipts say (SELF-CHECK)', () => {
    const r = value(fixture('selfcheck', six, true, [...filler(20), ...filler(20, true)]));
    expect(r.status).toBe(75);
    const j = r.json();
    expect(j.self_check.status).toBe('FAIL');
    expect(j.self_check.failing).toEqual(['plo5 cash river']);
    expect(j.verdict.status).toBe('NOT JUDGEABLE');
    expect(r.out).toMatch(/SELF-CHECK FAIL: the live arm `on`/);
    expect(r.out).toMatch(/changed UNKNOWN/);
    // too few live decisions to check: never JUDGED
    const few = value(fixture('few', six, true, []));
    expect(few.status).toBe(75);
    expect(few.json().verdict.status).toBe('NOT JUDGEABLE');
    expect(few.json().self_check.status).toBe('TOO FEW');
  });
  it('judges the game that reproduces and names the one that does not: never one pooled Omaha family (replay35)', () => {
    // PLO5 cash: the six reproduced bets and 40 ordinary checks. PLO4 cash: four more bets by the option and 40 river
    // decisions where the live Horse bet and every seed checks (the replay misses an input there). PLO4 tournaments:
    // five decisions, too few to know. The old self-check pooled all of it into one "plo river" cell, failed it, and
    // printed UNKNOWN for PLO5 too.
    const inGame = (ns: Node[], gv: string, tag: string, trn = false): Node[] =>
      ns.map((n) => ({ ...n, id: `${tag}-${n.id}`, gv, trn }));
    const r = value(
      fixture('bygame', six, true, [
        ...filler(40),
        ...inGame(six.slice(2), 'plo4', 'p4'),
        ...inGame(filler(40, true), 'plo4', 'p4'),
        ...inGame(filler(5), 'plo4', 'p4t', true),
        ...inGame(six.slice(5), 'plo4', 'p4t', true),
      ])
    );
    const j = r.json();
    expect(j.self_check.status).toBe('PART');
    expect(j.self_check.judged).toEqual(['plo5 cash river']);
    expect(j.self_check.failing).toEqual(['plo4 cash river']);
    expect(j.self_check.not_judgeable['plo4 cash river']).toMatch(/^FAIL/);
    expect(j.self_check.not_judgeable['plo4 trn river']).toMatch(/^TOO FEW/);
    // the figures are PLO5's alone: its 4 changed decisions, not the 9 of every game
    expect(j.changed_total).toBe(4);
    expect(j.people.changed).toBe(4);
    expect(j.self_check.changed_outside_the_judged_cells).toEqual({
      'plo4 cash river': 4,
      'plo4 trn river': 1,
    });
    expect(j.reconcile.status).toBe('REPRODUCED');
    expect(j.reconcile.live_receipt_hands).toBe(6);
    expect(j.verdict.status).toBe('JUDGED');
    expect(j.verdict.judged_cells).toEqual(['plo5 cash river']);
    expect(Object.keys(j.verdict.not_judgeable_cells).sort()).toEqual([
      'plo4 cash river',
      'plo4 trn river',
    ]);
    expect(r.out).toMatch(/SELF-CHECK PART: /);
    expect(r.out).toMatch(/JUDGED ONLY IN: plo5 cash river\./);
    expect(r.out).toMatch(
      /NOT JUDGEABLE \(no figure of these cells is below\): plo4 cash river: FAIL/
    );
    expect(r.out).toMatch(
      /VERDICT: JUDGED: in plo5 cash river ONLY; NOT JUDGEABLE in plo4 cash river/
    );
    // a PART verdict is 'report written, flags to watch' (ops exit legend 10), never the 0 of a run that judged
    // every cell of the option (tc40): a chain reading exit 0 took PLO5 alone for the whole option
    expect(r.status).toBe(EXIT_REPORT_FLAGS);
    expect(EXIT_REPORT_FLAGS).toBe(10);
    expect(j.exit).toBe(10);
    expect(r.out).toMatch(
      /PART: judged in 1 of 3 cells of the option; .* Exit 10 \(report written, flags to watch\), not 0\./
    );
    // a tournament cell in the option's scope: the run names the input no replay holds (the tournament context)
    expect(r.out).toMatch(
      /TOURNAMENT CONTEXT \(1 tournament cells in the option's scope\): .*payout curve/
    );
    expect(j.tournament_context).toContain("the field's stacks");
    // the bar itself is not loosened: when the option acts only in the game that does not reproduce, nothing is judged
    const only4 = value(
      fixture('bygame-only4', inGame(six, 'plo4', 'p4'), true, [
        ...filler(40),
        ...inGame(filler(40, true), 'plo4', 'p4'),
      ])
    );
    expect(only4.status).toBe(75);
    expect(only4.json().self_check.status).toBe('FAIL');
    expect(only4.json().verdict.status).toBe('NOT JUDGEABLE');
    expect(only4.out).toMatch(/changed UNKNOWN/);
    expect(only4.out).not.toContain('TOURNAMENT CONTEXT');
    expect(only4.json().tournament_context).toBeNull();
  });
  it('a two-arm run (no fallback) reads as before and prints no pair line', () => {
    const r = value(
      fixture(
        'two',
        six.map((n) => ({ ...n, neither: n.fallback ?? n.neither })),
        false
      )
    );
    expect(r.json().changed_total).toBe(4);
    expect(r.json().preemption).toBeUndefined();
    expect(r.out).not.toMatch(/PRE-EMPTION/);
  });
  it('an unreproduced option is NOT JUDGEABLE, with the disagreeing hands split by whether the seeds agree', () => {
    const nodes: Node[] = [
      ...six.slice(0, 2),
      {
        id: 'l1',
        live: true,
        acts: false,
        recorded: 'raise',
        neither: 'check',
        fallback: 'check',
        on: 'check',
      },
      {
        id: 'l2',
        live: true,
        acts: false,
        recorded: 'raise',
        neither: 'check',
        fallback: 'check',
        on: 'raise',
        onMixed: true,
      },
      {
        id: 'r1',
        live: false,
        acts: true,
        recorded: 'check',
        neither: 'check',
        fallback: 'check',
        on: 'raise',
      },
      {
        id: 'r2',
        live: false,
        acts: true,
        recorded: 'check',
        neither: 'check',
        fallback: 'check',
        on: 'raise',
      },
    ];
    const r = value(fixture('unknown', nodes, true));
    expect(r.status).toBe(75);
    const v = r.json().verdict;
    expect(v.status).toBe('NOT JUDGEABLE');
    expect(v.mixed_hands).toEqual(['l2']);
    expect(v.unanimous_hands).toEqual(['l1', 'r1', 'r2']);
    expect(r.out).toMatch(
      /VERDICT: NOT JUDGEABLE: .*1 have a node the replay's seeds split on .* 3 are the same on every seed/
    );
  });
  it('the replay scripts turn the pre-empted options off in the base arm and back on in fallback and on', () => {
    for (const f of [
      'scripts/ops/horse-option-guard-replay.sh',
      'scripts/ops/horse-live-options-replay.sh',
    ]) {
      const sh = readFileSync(join(ROOT, f), 'utf8');
      expect(sh).toContain('docs/horse-option-preemption.json');
      expect(sh).toContain('fallback=$PRE');
    }
    const py = spawnSync('python3', [PY, 'selftest'], { encoding: 'utf8' });
    expect(py.stdout).toContain('selftest ok');
  });
  it('a verdict names the opponent memory its replay decided from, and only the per-Horse memory is judged', () => {
    const ok = value(fixture('mem-ok', six, true));
    expect(ok.status).toBe(0);
    expect(ok.json().memory_arm).toBe('per-horse');
    expect(ok.out).toMatch(/MEMORY per-horse: /);
    for (const [name, arm] of [
      ['mem-pooled', 'pooled'],
      ['mem-none', null],
    ] as const) {
      const r = value(fixture(name, six, true, filler(40), arm));
      expect(r.status).toBe(75);
      expect(r.json().memory_arm).toBe(arm ?? 'unrecorded');
      expect(r.json().verdict.status).toBe('NOT JUDGEABLE');
      expect(r.json().verdict.reason).toMatch(/memory arm/);
      expect(r.out).toMatch(/changed UNKNOWN/);
    }
  });
  it('the guard keeps a day of the cache only once the day is over', () => {
    const sh = readFileSync(join(ROOT, 'scripts/ops/horse-option-guard-replay.sh'), 'utf8');
    const writes = sh.split('\n').filter((l) => /cp \$(R\/hist\/\$f|g) \$CACHE\//.test(l));
    expect(writes).toHaveLength(2);
    for (const l of writes) expect(l).toContain('"$day" < "$TODAY"');
    expect(sh).not.toMatch(/\$CACHE\/(hist|betread)\//); // folders written before the rule are never read
  });
});

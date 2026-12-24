/**
 * LAW: an option's own note of a decision leaves a replay only with the seed it belongs to, and a pair of options is
 * judged one seed at a time (2026-12-24; docs/horse-root-causes.d/a-replay-kept-one-seeds-note-beside-three-seeds-answers.md).
 *
 * coldcall24's grade of 2026-12-24 failed its pair bar on 6 decisions of 54,461 that were right on every seed: the
 * replay driver stored the note of the LAST seed beside the answers of all three, and the grader joined them. #14224
 * fixed that pair's reading. This law makes the shape impossible in the committed path:
 *  - perSeedRows reads the notes right after each seed's own run, and a one-seed run is the decision that seed made
 *    inside the tally (the stream of a seed depends on the node and the seed only);
 *  - the pair bar reads rows per seed and fails a decision it cannot read per seed, it never falls back to a tally;
 *  - no script or module of the replay folders calls a ...OfLastDecision getter itself: notes come through
 *    noteReadersOf into perSeedRows, and the committed harness writes them nowhere but in `perSeed`.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import FIXTURE from '../engine/horseComplaints/qq-opener-folds-to-an-all-in-3-bet.fixture.json';
import {
  replayAt,
  replayProfiles,
  stateAt,
  type ComplaintAction,
  type ExtractedHand,
} from '../engine/HorseComplaintReplay.js';
import { pairViolationsPerSeed } from '../testing/optionPairPerSeed.js';
import { brokenPairSeeds, pairBar, pairBarOfReplay, type PairSeedRow } from './OptionPairBar.js';
import { NOTE_GETTER_NAME, noteReadersOf, perSeedRows } from './ReplayPerSeed.js';

const SEEDS = [1, 7, 42] as const;

describe('a note is read with its own seed', () => {
  it('perSeedRows runs one seed at a time and reads the notes right after each run', () => {
    // a drawn decision: seeds 1 and 7 call, seed 42 folds; the "engine" keeps the note of its last decision only
    let last: { status: string } | null = null;
    const calls: number[][] = [];
    const run = (seeds: readonly number[]) => {
      calls.push([...seeds]);
      const kinds: Record<string, number> = {};
      for (const s of seeds) {
        const k = s === 42 ? 'fold' : 'call';
        kinds[k] = (kinds[k] ?? 0) + 1;
        last = { status: s === 42 ? 'not_priced' : 'priced' };
      }
      return { kinds, sizesBb: [] };
    };
    const rows = perSeedRows(run, SEEDS, () => ({ ...last! }));
    expect(calls).toEqual([[1], [7], [42]]);
    expect(rows).toEqual([
      { seed: 1, kind: 'call', amountBb: null, notes: { status: 'priced' } },
      { seed: 7, kind: 'call', amountBb: null, notes: { status: 'priced' } },
      { seed: 42, kind: 'fold', amountBb: null, notes: { status: 'not_priced' } },
    ]);
    // the retired reading of the same node: the tally says call, the one note it kept says "not priced"
    run(SEEDS);
    expect(last).toEqual({ status: 'not_priced' });
    // a row that is not one decision is never returned
    expect(() =>
      perSeedRows(
        () => ({ kinds: { call: 2 }, sizesBb: [] }),
        [1],
        () => null
      )
    ).toThrow('not one decision');
    expect(() =>
      perSeedRows(
        () => ({ kinds: {}, sizesBb: [] }),
        [1],
        () => null
      )
    ).toThrow();
    expect(() => perSeedRows(run, [1, 1], () => null)).toThrow('listed twice');
    expect(
      perSeedRows(
        () => ({ kinds: { jam: 1 }, sizesBb: [12.5] }),
        [3],
        () => null
      )[0]!.amountBb
    ).toBe(12.5);
  });

  it('note readers take named getters only, and copy what they read', () => {
    const note = { status: 'priced', price: { ev: 1 } };
    const module = {
      aNoteOfLastDecision: () => note,
      noneOfLastDecision: () => null,
      other: () => 1,
    };
    const read = noteReadersOf(module, ['aNoteOfLastDecision', 'noneOfLastDecision']);
    const got = read();
    expect(got).toEqual({ aNoteOfLastDecision: note, noneOfLastDecision: null });
    note.price.ev = 2;
    expect((got.aNoteOfLastDecision as typeof note).price.ev).toBe(1);
    expect(() => noteReadersOf(module, ['other'])).toThrow();
    expect(() => noteReadersOf(module, ['missingOfLastDecision'])).toThrow();
    expect(() => noteReadersOf(module, [])).toThrow();
    expect(NOTE_GETTER_NAME.test('coldCallBehindOfLastDecision')).toBe(true);
    expect(NOTE_GETTER_NAME.test('constructor')).toBe(false);
  });

  it('a one-seed run is the decision that seed made inside the tally (real engine, recorded node)', () => {
    const fx = FIXTURE as unknown as {
      hole: Record<string, ExtractedHand['horseHoleCards'][string]>;
      actions: ComplaintAction[];
    };
    const hand: ExtractedHand = {
      handId: '00000000-0000-4000-8000-0000000d0099',
      tournamentId: '00000000-0000-4000-8000-0000000d0001',
      variant: 'nlh',
      bigBlind: 150,
      smallBlind: 75,
      players: [1, 2, 4, 5, 6, 7, 8, 9].map((seat) => ({
        seat,
        userId: `p${seat}`,
        isHorse: seat !== 5,
      })),
      horseHoleCards: { p2: fx.hole['2']! },
      actions: fx.actions.map((a) => ({ ...a, userId: `p${a.seat}` }) as ComplaintAction),
    };
    const nodes = hand.actions.filter((a) => a.publicNode && a.seat === 2);
    expect(nodes.length).toBeGreaterThan(0);
    const seeds = [1, 7, 42, 99, 1234];
    for (const node of nodes) {
      const st = stateAt(hand, node);
      const prof = replayProfiles(st.pn.mode).find((p) => p.live)!;
      const together = replayAt(st, prof, seeds).decisions;
      const alone = perSeedRows(
        (s) => replayAt(stateAt(hand, node), prof, s),
        seeds,
        () => null
      );
      expect(alone.map((r) => r.kind)).toEqual(together.map((d) => d.kind));
      expect(alone.map((r) => r.amountBb)).toEqual(
        together.map((d) => (d.kind === 'raise' || d.kind === 'jam' ? d.amountBb : null))
      );
    }
  });
});

describe('the pair bar is held one seed at a time', () => {
  const row = (seed: number, firstPrices: boolean, both: string): PairSeedRow => ({
    seed,
    first: ['call', null],
    then: ['fold', null],
    both: [both, null],
    firstPrices,
  });
  /** coldcall24's shape: the first option prices the call drawn on seeds 1 and 7, not the fold drawn on seed 42. */
  const drawn = {
    id: 'h:2:preflop:0',
    rows: [row(1, true, 'call'), row(7, true, 'call'), row(42, false, 'fold')],
  };

  it('a drawn decision that is right on every seed passes, where the summed reading called it broken', () => {
    const bar = pairBar([drawn], SEEDS);
    expect(bar.pass).toBe(true);
    expect(bar).toMatchObject({
      decisions: 1,
      seedRuns: 3,
      firstPricedSeeds: 2,
      ownerDiffersBySeed: 1,
    });
    expect(bar.line).toContain('PASS broken seeds 0 of 3');
    // the retired reading: both on by majority (call), the owner from the last seed's note (seed 42: not priced, so
    // the other option alone, a fold): "broken"
    const majority = 'call';
    const lastSeedOwnerAnswer = drawn.rows[2]!.firstPrices ? 'call' : 'fold';
    expect(majority).not.toBe(lastSeedOwnerAnswer);
  });

  it('fails on a broken seed, on a decision it cannot read per seed, on a pair that never met, on nothing', () => {
    const broken = pairBar(
      [
        drawn,
        { id: 'b', rows: [row(1, true, 'fold'), row(7, true, 'call'), row(42, true, 'call')] },
      ],
      SEEDS
    );
    expect(broken.pass).toBe(false);
    expect(broken.brokenSeeds.map((b) => [b.id, b.row.seed])).toEqual([['b', 1]]);
    expect(pairBar([drawn, { id: 'n', rows: null }], SEEDS)).toMatchObject({
      pass: false,
      withoutRowPerSeed: ['n'],
    });
    // two of three seeds is not a row per seed
    expect(pairBar([{ id: 'two', rows: drawn.rows.slice(0, 2) }], SEEDS).withoutRowPerSeed).toEqual(
      ['two']
    );
    const neverMet = pairBar([{ id: 'x', rows: SEEDS.map((s) => row(s, false, 'fold')) }], SEEDS);
    expect(neverMet).toMatchObject({ pass: false, firstPricedSeeds: 0 });
    expect(neverMet.brokenSeeds).toEqual([]);
    expect(pairBar([], SEEDS).pass).toBe(false);
    expect(pairBar([drawn], []).pass).toBe(false);
  });

  it('is the reading of #14224, row for row (the runtime build cannot import the testing folder)', () => {
    const rows = [
      row(1, true, 'call'),
      row(7, true, 'fold'),
      row(42, false, 'fold'),
      row(99, false, 'call'),
      { ...row(5, true, 'call'), first: ['raise', 2.5] as const, both: ['raise', 3] as const },
      { ...row(6, true, 'call'), first: ['raise', 2.5] as const, both: ['raise', 2.5] as const },
    ];
    expect(brokenPairSeeds(rows)).toEqual(pairViolationsPerSeed(rows));
    expect(brokenPairSeeds(rows).map((r) => r.seed)).toEqual([7, 99, 5]);
    // and the module that is compiled into the runtime build imports nothing from a folder that build leaves out
    const src = readFileSync(fileURLToPath(new URL('./OptionPairBar.ts', import.meta.url)), 'utf8');
    expect(src).not.toMatch(/from '\.\.\/testing\//);
    const perSeed = readFileSync(
      fileURLToPath(new URL('./ReplayPerSeed.ts', import.meta.url)),
      'utf8'
    );
    expect(perSeed).not.toMatch(/from '\.\.\/testing\//);
  });

  it('reads a replay written with per-seed rows, and a replay without them cannot pass', () => {
    const cell = (seed: number, action: string, status: string | null) => ({
      seed,
      action,
      amount: null,
      notes: { allInCallPrizeOfLastDecision: status === null ? null : { status } },
    });
    const spec = {
      first: 'prize',
      then: 'on',
      both: 'both',
      note: 'allInCallPrizeOfLastDecision',
      field: 'status',
      value: 'priced',
    };
    const good = {
      hand: 'h',
      seat: 2,
      street: 'preflop',
      k: 0,
      arms: {
        prize: {
          perSeed: [cell(1, 'call', 'priced'), cell(7, 'call', 'priced'), cell(42, 'fold', null)],
        },
        on: { perSeed: [cell(1, 'fold', null), cell(7, 'fold', null), cell(42, 'fold', null)] },
        both: {
          perSeed: [cell(1, 'call', 'priced'), cell(7, 'call', 'priced'), cell(42, 'fold', null)],
        },
      },
    };
    const meta = { meta: { seeds: [1, 7, 42] } };
    expect(pairBarOfReplay([meta, good], spec)).toMatchObject({
      pass: true,
      seedRuns: 3,
      firstPricedSeeds: 2,
    });
    // refused nodes are not decisions
    expect(
      pairBarOfReplay(
        [meta, good, { hand: 'r', refused: 'bounty_figures_missing', arms: {} }],
        spec
      ).decisions
    ).toBe(1);
    // an arm with a tally and an arm-level note but no per-seed rows: the old driver's line
    const old = {
      ...good,
      hand: 'old',
      arms: { ...good.arms, prize: { kinds: { call: 2, fold: 1 }, prz: { status: 'not_priced' } } },
    };
    expect(pairBarOfReplay([meta, good, old], spec)).toMatchObject({
      pass: false,
      withoutRowPerSeed: ['old:2:preflop:0'],
    });
    // the owner's note was not recorded on a seed: not readable, not "did not price"
    const noNote = {
      ...good,
      hand: 'nn',
      arms: {
        ...good.arms,
        prize: {
          perSeed: [
            cell(1, 'call', 'priced'),
            { seed: 7, action: 'call', amount: null, notes: {} },
            cell(42, 'fold', null),
          ],
        },
      },
    };
    expect(pairBarOfReplay([meta, noNote], spec).withoutRowPerSeed).toEqual(['nn:2:preflop:0']);
    // no meta seeds: nothing can be read per seed
    expect(pairBarOfReplay([good], spec).pass).toBe(false);
  });
});

describe('the replay folders never read a note without its seed', () => {
  const SERVER = fileURLToPath(new URL('../..', import.meta.url));
  const REPO = join(SERVER, '..');
  const FOLDERS = [
    join(SERVER, 'scripts'),
    join(SERVER, 'src', 'benchmark'),
    join(REPO, 'scripts', 'ops'),
  ];
  const walk = (dir: string): string[] =>
    readdirSync(dir).flatMap((name) => {
      const p = join(dir, name);
      if (name === 'node_modules') return [];
      return statSync(p).isDirectory() ? walk(p) : [p];
    });
  const DIRECT_CALL = /\b[A-Za-z_$][\w$]*OfLastDecision\s*\(/;

  it('no replay, grade or ops script calls a ...OfLastDecision getter itself', () => {
    const files = FOLDERS.flatMap(walk).filter(
      (p) => /\.(ts|mts|mjs|cjs|js|py|sh)$/.test(p) && !/\.test\.(ts|mjs)$/.test(p)
    );
    expect(files.length).toBeGreaterThan(100);
    const offenders = files.filter((p) => DIRECT_CALL.test(readFileSync(p, 'utf8')));
    expect(offenders.map((p) => p.slice(REPO.length + 1))).toEqual([]);
    // the rule is live: the lane driver's line is caught
    expect(
      DIRECT_CALL.test('const orx = HL.coldCallBehindOfLastDecision(); const prz = ORX.prize();')
    ).toBe(true);
    expect(DIRECT_CALL.test("noteReadersOf(HL, ['coldCallBehindOfLastDecision'])")).toBe(false);
  });

  it('the committed harness writes notes only in per-seed rows', () => {
    const src = readFileSync(join(SERVER, 'scripts', 'audited-node-option-replay.ts'), 'utf8');
    // one reader, built by name; one use, inside perSeedRows; the rows carry seed, action, amount, notes
    expect(src.match(/\breadNotes\b/g)).toHaveLength(3);
    expect(src).toMatch(/const readNotes = noteNames\.length\s*\? noteReadersOf\(/);
    expect(src).toMatch(
      /perSeed: perSeedRows\(run, seeds, readNotes\)\.map\(\(row\) => \(\{\s*seed: row\.seed,\s*action: word\(row\.kind, st\.pn\.toCall\),\s*amount: row\.amountBb,\s*notes: row\.notes,\s*\}\)\),/
    );
    expect(src.match(/notes: row\.notes/g)).toHaveLength(1);
    expect(src).toContain('{ notes: noteNames }'); // the meta line names the getters, never a note
  });
});

/**
 * LAW: holdemTournamentColdCallAnswersAreKeyedByTheKindOfEvent gives one answer, keeps the pair whole and only folds calls.
 *
 * Split from aHoldemTournamentColdCallAnswersAreKeyedByTheKindOfEvent.law.test.ts on 2026-12-30, assertions unchanged. That file holds the option's
 * cost law, so it is measured alone in one worker (src/testing/timingLaws.ts); this comparison measures no time and
 * runs beside the other files. Law: tests/a-timing-law-holds-only-what-it-measures.law.test.ts
 */
// The production switch snapshot is read through productionDecideOpts, where no scanner sees it: a change to it runs this test.
// @reads-docs: docs/horse-option-switch-state.json
import { beforeAll, describe, expect, it } from 'vitest';
import { holdemColdCallBehindRead, holdemExactHeadOfLastDecision } from './HorseLogic.js';
import {
  pairViolationsPerSeed,
  type PairAnswer,
  type PairSeedRow,
} from '../testing/optionPairPerSeed.js';
import {
  KO,
  NEW,
  SEEDS,
  allStates,
  baseOpts,
  bountyEvent,
  builtBounty,
  builtPlain,
  decide as decideWith,
  realStates,
  type Run,
  type State,
} from './aHoldemTournamentColdCallAnswersAreKeyedByTheKindOfEvent.test-support.js';

const FOLDS = [
  'holdem_tournament_cold_call_keyed_fold',
  'holdem_tournament_cold_call_keyed_head_call_fold',
];
let BASE: Record<string, unknown> = {};
beforeAll(async () => {
  BASE = await baseOpts();
});
const decide = (st: State, opts: Record<string, unknown>, seed: number, base = BASE): Run =>
  decideWith(st, opts, seed, base);
const kindOf = (st: State): 'bounty' | 'other' => (bountyEvent(st) ? 'bounty' : 'other');

describe("LAW: the cold-call price reads the players behind from the table of the event's kind", () => {
  it('B8: with the knockout option on, one answer over 16 seeds wherever the option-off arm has one', () => {
    const seeds = Array.from({ length: 16 }, (_, i) => i + 1);
    const states = [
      ...builtBounty(),
      ...builtPlain(),
      ...allStates().filter((_, i) => i % 4 === 0),
    ];
    let oneAnswer = 0;
    let drawn = 0;
    for (const st of states) {
      const off = new Set(seeds.map((s) => decide(st, { [KO]: true }, s).answer));
      const on = new Set(seeds.map((s) => decide(st, { [KO]: true, [NEW]: true }, s).answer));
      if (off.size === 1) {
        expect(on.size).toBe(1);
        oneAnswer++;
      } else drawn++;
    }
    console.info(
      `${states.length} decisions: ${oneAnswer} with one option-off answer, ${drawn} drawn`
    );
    expect(oneAnswer).toBeGreaterThan(states.length / 2);
  }, 1_500_000);

  it('B14L: the pair with the knockout option, one seed at a time: 0 broken seeds in both kinds of event; with the hand-off taken out it breaks', () => {
    // bars item13b28/v2/BARS.md: B14L of coldcall29/BARS.md with this option in the one-owner option's place
    // (added by item13job28, 2026-12-27; the reading is the one-owner law's, src/testing/optionPairPerSeed.ts)
    const real = realStates();
    expect(real.length).toBeGreaterThanOrEqual(1500);
    const states = allStates();
    const pair = (run: Run): PairAnswer => {
      const i = run.answer.lastIndexOf(':');
      const amount = run.answer.slice(i + 1);
      return [run.answer.slice(0, i), amount === 'null' ? null : Number(amount)];
    };
    // the exact-head note is the last decision's: read it straight after the decision it belongs to
    const withHead = (st: State, opts: Record<string, unknown>, seed: number) => {
      const run = decide(st, opts, seed);
      const head = opts[KO] === true ? holdemExactHeadOfLastDecision() : null;
      const cold = JSON.parse(run.note) as { changed?: boolean } | null;
      return {
        answer: pair(run),
        coldChanged: opts[NEW] === true && cold?.changed === true,
        headCalls: head?.path === 'chart_call' && head.changed === true,
      };
    };
    let seeds = 0;
    const conflictSeeds = { bounty: 0, other: 0 };
    let onTableCall = 0;
    let withoutHandOff = 0;
    const broken: string[] = [];
    states.forEach((st, i) => {
      // what the price says of the state itself (no seed, no note): it folds the first call
      const read = holdemColdCallBehindRead(
        structuredClone(st).player as never,
        structuredClone(st).gs as never,
        { ...BASE, [NEW]: true } as never
      );
      const folds = read?.gives === true;
      const rows: PairSeedRow[] = [];
      const noHandOff: PairSeedRow[] = [];
      for (const seed of SEEDS) {
        const first = withHead(st, { [NEW]: true }, seed);
        const then = withHead(st, { [KO]: true }, seed);
        const both = withHead(st, { [KO]: true, [NEW]: true }, seed);
        // the conflict holds on this seed: the price folds the call and the exact-head chart would call the table's fold
        const conflict = folds && then.headCalls;
        const row = {
          seed,
          first: first.answer,
          then: then.answer,
          both: both.answer,
          // this option's own note of this seed says it changed the table's call
          firstPrices: conflict || first.coldChanged,
        };
        rows.push(row);
        if (conflict) conflictSeeds[kindOf(st)]++;
        if (first.coldChanged) onTableCall++;
        // the hand-off taken out: on a conflict seed the exact head's call stands
        noHandOff.push({ ...row, both: conflict ? then.answer : both.answer });
      }
      seeds += rows.length;
      for (const v of pairViolationsPerSeed(rows))
        broken.push(
          `state ${i} (${kindOf(st)}) seed ${v.seed}: both ${v.both} first ${v.first} then ${v.then} priced ${v.firstPrices}`
        );
      withoutHandOff += pairViolationsPerSeed(noHandOff).length;
    });
    console.info(
      `B14L: ${states.length} decisions (${real.length} recorded), ${seeds} seeds; conflict seeds ${conflictSeeds.bounty} in bounty events, ` +
        `${conflictSeeds.other} in other events; folded at the table's call ${onTableCall}; broken ${broken.length}; ` +
        `broken without the hand-off ${withoutHandOff}`
    );
    expect(broken).toEqual([]);
    expect(seeds).toBe(states.length * SEEDS.length);
    // not vacuous, and the law bites: the hand-off removed breaks the pair (the conflict needs a collectible head)
    expect(conflictSeeds.bounty).toBeGreaterThanOrEqual(30);
    expect(onTableCall).toBeGreaterThan(0);
    expect(withoutHandOff).toBeGreaterThan(0);
  }, 1_500_000);

  it('it only turns a call into the fold, each change with one of its two fold receipts, and its note names the table of the event', () => {
    const states = allStates();
    const changed = { bounty: 0, other: 0 };
    const handOffs = { bounty: 0, other: 0 };
    const noted = { bounty: 0, other: 0 };
    for (const st of states)
      for (const seed of SEEDS)
        for (const arm of [{ [KO]: true }, {}]) {
          const off = decide(st, arm, seed);
          const on = decide(st, { ...arm, [NEW]: true }, seed);
          const note = JSON.parse(on.note) as { table?: string; changed?: boolean } | null;
          const kind = kindOf(st);
          if (note !== null) {
            // the table read is the one of the event's kind, by the three public flags
            expect(note.table).toBe(kind);
            noted[kind]++;
          }
          const folds = on.fires.filter((f) => FOLDS.includes(f));
          if (on.answer === off.answer) {
            expect(folds).toEqual([]);
            continue;
          }
          // calling an all-in that covers the Horse's stack is emitted as all_in for the remaining stack
          const heroStack = (st.player as { stack: number }).stack;
          const toCall = (st.gs as { toCall?: number }).toCall ?? 0;
          const offIsCall =
            off.answer.startsWith('call') ||
            (off.answer.startsWith('all_in') && heroStack <= toCall);
          expect(offIsCall).toBe(true);
          expect(on.answer.startsWith('fold')).toBe(true);
          expect(folds.length).toBe(1);
          expect(note?.changed).toBe(true);
          changed[kind]++;
          if (folds[0] === FOLDS[1]) handOffs[kind]++;
        }
    console.info(
      `bounty events: ${changed.bounty} calls folded (${handOffs.bounty} at the hand-off), ${noted.bounty} notes; ` +
        `other events: ${changed.other} calls folded (${handOffs.other} at the hand-off), ${noted.other} notes`
    );
    expect(changed.bounty).toBeGreaterThan(0);
    expect(changed.other).toBeGreaterThan(0);
    expect(handOffs.bounty).toBeGreaterThan(0);
    expect(noted.bounty).toBeGreaterThan(0);
    expect(noted.other).toBeGreaterThan(0);
  }, 1_500_000);
});

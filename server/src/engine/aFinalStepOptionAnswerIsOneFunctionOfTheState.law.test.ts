/**
 * LAW: A FINAL-STEP OPTION'S ANSWER IS ONE FUNCTION OF THE STATE (lead-21 worker reraise21, 2026-12-17).
 *
 * Why: holdemTournamentOpenerFacingReraiseIsPriced was graded once (Dec 14 hands) and failed only its determinism bar
 * (B8). At hand 828881f8 seat 6 the option-off answer was a non-all-in 4-bet on two seeds and an all in on the third; the
 * option keeps a non-all-in 4-bet it is handed and prices everything else, so its answer was the 4-bet on two seeds and a
 * call on the third. Its own law test checked seeds only at nodes it CHANGED, on fixtures whose option-off answer was
 * the same on every seed, so no test ever handed it a seed-varying answer.
 *
 * The law: every option that prices the decision's FINAL answer as the last step of HorseLogic.decide (a HorseLogic
 * function whose doc says "the LAST step of the decision"; discovered from the source below, so a new one cannot be
 * added without joining this law) is handed, at every probe node, every answer the option-off engine could give there
 * (testing/finalStepOptionProbe.ts). With its switch off it passes every one through untouched. With its switch on it
 * either passes every one through (the node is not its own) or gives ONE answer for all of them. A mix (some handed
 * answers kept, others replaced) lets the seed into the answer and fails.
 *
 * KNOWN_SEED_PASSTHROUGH lists options that fail the law today: findings reported to the lane lead, not fixed here
 * (each is default OFF). The test asserts they STILL fail, so the list cannot go stale: when one is fixed it must move
 * to the passing set.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  holdemAllInCallPrizeReference,
  type HorseDecideOpts,
  type HorseGameStateV2,
} from './HorseLogic.js';
import type { HorseDecision, SeatPlayer } from '../types.js';
import { HOLDEM_CLASSES } from './HorseHoldemTournamentAllInCall.js';
import { holdemCashPreflopAllInReference } from './HorseHoldemCashPreflopAllInCall.js';
import { cashJamSpot } from './HorseHoldemCashPreflopAllInCall.test-support.js';
import { holdemOpenerReraiseReference } from './HorseHoldemTournamentOpenerReraise.js';
import { holdemReraisedOpenerAllInReference } from './HorseHoldemTournamentReraisedOpenerAllIn.js';
import { holdemReraisedOpenerAllInOwnTablesReference } from './HorseHoldemTournamentReraisedOpenerAllInOwnTables.js';
import { holdemShortStackReshoveReference } from './HorseHoldemTournamentShortStackReshove.js';
import { holdemShortStackReshoveOverCallsReference } from './HorseHoldemTournamentShortStackReshoveOverCalls.js';
import {
  buildRaiseDefenceSpot,
  type Act,
  type RaiseDefenceSpotSpec,
} from './HorseHoldemTournamentRaiseDefence.spots.js';
import {
  classifyFinalStep,
  possibleOffAnswers,
  type FinalStepVerdict,
} from './testing/finalStepOptionProbe.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const BB = 100;
const NINE = [1, 2, 3, 4, 5, 6, 7, 8, 9];
const stacksOf = (depth: number) => Object.fromEntries(NINE.map((s) => [s, depth * BB]));
const comboOf = (cls: string) =>
  cls.length === 2
    ? `${cls[0]}c${cls[1]}d`
    : cls.endsWith('s')
      ? `${cls[0]}c${cls[1]}c`
      : `${cls[0]}c${cls[1]}d`;
const SAMPLE = HOLDEM_CLASSES.filter((_, i) => i % 6 === 0);

/** The opener facing one re-raise (holdemOpenerReraiseFinal's node). */
function reraiseSpot(
  depth: number,
  opener: number,
  open: number,
  reraiser: number,
  to: number,
  cards: string
): RaiseDefenceSpotSpec {
  const pre: Act[] = [];
  for (const s of NINE) {
    if (s === opener) pre.push([s, 'raise', open * BB]);
    else if (s === reraiser) pre.push(to > 0 ? [s, 'raise', to * BB] : [s, 'all_in', 0]);
    else pre.push([s, 'fold', 0]);
  }
  return {
    bb: BB,
    seats: NINE,
    dealer: 7,
    hero: opener,
    heroCards: cards,
    stacks: stacksOf(depth),
    preflop: pre,
    ante: 'bba',
    playersLeft: 40,
    spotsPaid: 6,
  };
}
/** A short stack facing one open (holdemShortStackReshoveFinal's node). */
function reshoveSpot(
  depth: number,
  raiser: number,
  open: number,
  callers: number[],
  hero: number,
  cards: string
): RaiseDefenceSpotSpec {
  const pre: Act[] = [];
  for (const s of NINE) {
    if (s === hero) break;
    if (s === raiser) pre.push([s, 'raise', open * BB]);
    else if (callers.includes(s)) pre.push([s, 'call', open * BB]);
    else pre.push([s, 'fold', 0]);
  }
  return {
    bb: BB,
    seats: NINE,
    dealer: 7,
    hero,
    heroCards: cards,
    stacks: stacksOf(depth),
    preflop: pre,
    ante: 'bba',
    playersLeft: 40,
    spotsPaid: 6,
  };
}
const RERAISE_GRID: Array<[number, number, number, number, number]> = [
  [30, 5, 2.2, 9, 7],
  [22, 7, 2.1, 8, 6.5],
  [45, 3, 2.3, 7, 7.5],
  [18, 6, 2.0, 9, 0],
  [60, 7, 2.2, 9, 8.5],
];
const RESHOVE_GRID: Array<[number, number, number, number[], number]> = [
  [8, 3, 2.0, [], 6],
  [12, 5, 2.2, [], 7],
  [18, 1, 2.3, [4], 6],
  [24, 4, 2.1, [], 5],
];

type Reference = (
  decision: HorseDecision,
  player: SeatPlayer,
  gs: HorseGameStateV2,
  opts: HorseDecideOpts
) => HorseDecision;
interface FinalStepOption {
  /** The HorseLogic wrapper that runs it as the last step of the decision. */
  wrapper: string;
  option: string;
  /** Names a second probe of the same option (another host state). */
  label?: string;
  reference: Reference;
  /** Probe nodes: its own node across depths and hands (and, through the other option's spots, nodes not its own). */
  spots: RaiseDefenceSpotSpec[];
  /** Probe nodes built another way (a cash node), beside `spots`. */
  nodes?: () => Array<{ gs: HorseGameStateV2; player: SeatPlayer }>;
}
const OPENER_SPOTS = RERAISE_GRID.flatMap(([d, o, op, r, to]) =>
  SAMPLE.map((c) => reraiseSpot(d, o, op, r, to, comboOf(c)))
);
const RESHOVE_SPOTS = RESHOVE_GRID.flatMap(([d, r, op, cl, h]) =>
  SAMPLE.map((c) => reshoveSpot(d, r, op, cl, h, comboOf(c)))
);
/** The same nodes with the hero shorter than everyone (covers nobody: in a bounty event no answer can win a head). */
const SHORT_HERO_RESHOVE_SPOTS = RESHOVE_SPOTS.slice(0, 60).map((s) => ({
  ...s,
  stacks: { ...s.stacks, [s.hero]: Math.round(s.stacks[s.hero] * 0.6) },
}));
/** A cold decision facing an all in: [depth, jammer, all in (bb), callers, hero]. */
const ALL_IN_GRID: Array<[number, number, number, number[], number]> = [
  [12, 1, 9, [], 3],
  [12, 6, 10, [], 9],
  [18, 4, 12, [5], 7],
  [24, 2, 7, [], 8],
];
const ALL_IN_SPOTS = ALL_IN_GRID.flatMap(([depth, jammer, jam, callers, hero]) =>
  SAMPLE.map((c): RaiseDefenceSpotSpec => {
    const pre: Act[] = [];
    for (const s of NINE) {
      if (s === hero) break;
      if (s === jammer) pre.push([s, 'all_in', 0]);
      else if (callers.includes(s)) pre.push([s, 'call', jam * BB]);
      else pre.push([s, 'fold', 0]);
    }
    return {
      bb: BB,
      seats: NINE,
      dealer: 7,
      hero,
      heroCards: comboOf(c),
      stacks: { ...stacksOf(depth), [jammer]: jam * BB },
      preflop: pre,
      ante: 'bba',
      playersLeft: 40,
      spotsPaid: 6,
    };
  })
);
/** The trusted, closed field that option reads (the engine's context carries it; these spots leave entry open). */
const withClosedField = (gs: HorseGameStateV2): HorseGameStateV2 => {
  const byUser: Record<string, number> = {};
  for (const p of gs.players) byUser[p.user_id] = p.stack + p.bet + (p.deadInvested ?? 0);
  const elsewhere = Array.from({ length: 31 }, (_, i) => BB * (6 + i));
  Object.assign(gs.tournament as object, {
    playersLeft: 40,
    spotsPaid: 38,
    payoutPct: Array.from({ length: 38 }, (_, i) => 100 / (i + 2)),
    stacks: [...Object.values(byUser), ...elsewhere],
    stackByUser: byUser,
    contextStatus: 'complete',
    satellite: false,
    lateRegistrationOpen: false,
    reentryOpen: false,
    rebuyOpen: false,
    isPko: false,
    isBounty: false,
    isMysteryBounty: false,
    bountyFactor: 0,
    prizePoolCents: 100_000,
    bountyPoolCents: 0,
  });
  return gs;
};
const openerHost = {
  inScope: true,
  read: () => null,
  pairwiseFactor: () => null,
};
const FINAL_STEP_OPTIONS: FinalStepOption[] = [
  {
    wrapper: 'holdemAllInCallPrizeFinal',
    option: 'holdemTournamentAllInCallIsPricedOnPrizeAndOverCalls',
    reference: (d, p, gs, o) => holdemAllInCallPrizeReference(d, p, withClosedField(gs), o),
    spots: [...ALL_IN_SPOTS, ...RESHOVE_SPOTS.slice(0, 20), ...OPENER_SPOTS.slice(0, 20)],
  },
  {
    wrapper: 'holdemOpenerReraiseFinal',
    option: 'holdemTournamentOpenerFacingReraiseIsPriced',
    reference: (d, p, gs, o) => holdemOpenerReraiseReference(d, p, gs, o, openerHost),
    spots: [...OPENER_SPOTS, ...RESHOVE_SPOTS.slice(0, 20)],
  },
  {
    wrapper: 'holdemOpenerReraiseFinal',
    option: 'holdemTournamentOpenerFacingReraiseIsPricedOnEveryAnswer',
    reference: (d, p, gs, o) => holdemOpenerReraiseReference(d, p, gs, o, openerHost),
    spots: [...OPENER_SPOTS, ...RESHOVE_SPOTS.slice(0, 20)],
  },
  {
    wrapper: 'holdemOpenerReraiseFinal',
    option: 'holdemTournamentReraisedOpenerIsPricedBySize',
    reference: (d, p, gs, o) => holdemOpenerReraiseReference(d, p, gs, o, openerHost),
    spots: [...OPENER_SPOTS, ...RESHOVE_SPOTS.slice(0, 20)],
  },
  {
    wrapper: 'holdemOpenerReraiseFinal',
    option: 'holdemTournamentReraisedOpenerIsPricedByHandClass',
    reference: (d, p, gs, o) => holdemOpenerReraiseReference(d, p, gs, o, openerHost),
    spots: [...OPENER_SPOTS, ...RESHOVE_SPOTS.slice(0, 20)],
  },
  {
    wrapper: 'holdemOpenerReraiseFinal',
    option: 'holdemTournamentReraisedOpenerAllInIsRobustlyPriced',
    reference: (d, p, gs, o) => holdemReraisedOpenerAllInReference(d, p, gs, o, openerHost),
    spots: [...OPENER_SPOTS, ...RESHOVE_SPOTS.slice(0, 20)],
  },
  {
    wrapper: 'holdemOpenerReraiseFinal',
    option: 'holdemTournamentReraisedOpenerAllInIsPricedOnItsOwnTables',
    reference: (d, p, gs, o) =>
      holdemReraisedOpenerAllInOwnTablesReference(d, p, gs, o, openerHost),
    spots: [...OPENER_SPOTS, ...RESHOVE_SPOTS.slice(0, 20)],
  },
  {
    wrapper: 'holdemShortStackReshoveFinal',
    option: 'holdemTournamentShortStackReshoveIsPriced',
    reference: (d, p, gs, o) =>
      holdemShortStackReshoveReference(d, p, gs, o, {
        inScope: true,
        bountyEvent: false,
        pairwiseFactor: () => null,
      }),
    spots: [...RESHOVE_SPOTS, ...OPENER_SPOTS.slice(0, 20)],
  },
  {
    wrapper: 'holdemShortStackReshoveFinal',
    option: 'holdemTournamentShortStackReshoveIsPricedOnEveryAnswer',
    reference: (d, p, gs, o) =>
      holdemShortStackReshoveReference(d, p, gs, o, {
        inScope: true,
        bountyEvent: false,
        pairwiseFactor: () => null,
      }),
    spots: [...RESHOVE_SPOTS, ...OPENER_SPOTS.slice(0, 20)],
  },
  {
    wrapper: 'holdemShortStackReshoveFinal',
    option: 'holdemTournamentShortStackReshoveIsPricedOnEveryAnswer',
    label: ' (a bounty event: stands down where it covers a live player)',
    reference: (d, p, gs, o) =>
      holdemShortStackReshoveReference(d, p, gs, o, {
        inScope: true,
        bountyEvent: true,
        pairwiseFactor: () => null,
      }),
    spots: [...RESHOVE_SPOTS.slice(0, 40), ...SHORT_HERO_RESHOVE_SPOTS],
  },
  {
    wrapper: 'holdemShortStackReshoveFinal',
    option: 'holdemTournamentShortStackReshoveIsPricedWithOverCalls',
    reference: (d, p, gs, o) =>
      holdemShortStackReshoveOverCallsReference(d, p, gs, o, {
        inScope: true,
        bountyEvent: false,
        pairwiseFactor: () => null,
      }),
    spots: [...RESHOVE_SPOTS, ...OPENER_SPOTS.slice(0, 20)],
  },
  {
    wrapper: 'holdemShortStackReshoveFinal',
    option: 'holdemTournamentShortStackReshoveIsPricedWithOverCalls',
    label: ' (a bounty event: stands down where it covers a live player)',
    reference: (d, p, gs, o) =>
      holdemShortStackReshoveOverCallsReference(d, p, gs, o, {
        inScope: true,
        bountyEvent: true,
        pairwiseFactor: () => null,
      }),
    spots: [...RESHOVE_SPOTS.slice(0, 40), ...SHORT_HERO_RESHOVE_SPOTS],
  },
  {
    wrapper: 'holdemCashPreflopAllInFinal',
    option: 'holdemCashPreflopAllInCallIsPriced',
    reference: (d, p, gs, o) =>
      holdemCashPreflopAllInReference(d, p, gs, o, {
        inScope: true,
        dealt: 8,
        recordOf: () => ({ hands: 40, vpip: 24 }),
        priced: (answer, thinkTime) =>
          answer === 'call'
            ? { action: 'call', amount: Math.min(gs.currentBet - p.bet, p.stack), thinkTime }
            : { action: 'fold', thinkTime },
      }).decision,
    spots: [],
    nodes: () =>
      (['open', 'rejam', 'over3', 'fiveBet'] as const).flatMap((role) =>
        SAMPLE.flatMap((c) =>
          [30, 120].map((heroBB) =>
            cashJamSpot({ role, hero: comboOf(c), heroBB, jamBB: 50, deadBB: 4 })
          )
        )
      ),
  },
];
/**
 * Fail the law today; reported to the lane lead (lead-21, reraise21 WHY.md), each default OFF. The predecessor of the
 * opener price is graded NOT MET and superseded by ...OnEveryAnswer; the re-shove price keeps an option-off non-all-in
 * re-raise ("kept_raise") the same way and is superseded by holdemTournamentShortStackReshoveIsPricedOnEveryAnswer
 * (lead-21 reshove21), which passes this law.
 */
const KNOWN_SEED_PASSTHROUGH = new Set([
  'holdemTournamentOpenerFacingReraiseIsPriced',
  'holdemTournamentShortStackReshoveIsPriced',
]);

function probe(o: FinalStepOption, on: boolean) {
  const out: Record<FinalStepVerdict, number> = { pass_through: 0, one_answer: 0, mixed: 0 };
  let identityKept = true;
  const nodes = [...o.spots.map((spec) => buildRaiseDefenceSpot(spec)), ...(o.nodes?.() ?? [])];
  for (const { gs, player } of nodes) {
    const handed = possibleOffAnswers(gs, player);
    const opts = (on ? { [o.option]: true } : {}) as HorseDecideOpts;
    const answers = handed.map((d) =>
      o.reference(structuredClone(d), structuredClone(player), structuredClone(gs), opts)
    );
    if (!on)
      for (let i = 0; i < handed.length; i++)
        if (answers[i].action !== handed[i].action || answers[i].amount !== handed[i].amount)
          identityKept = false;
    out[classifyFinalStep(handed, answers)]++;
  }
  return { ...out, identityKept };
}

describe("a final-step option's answer is one function of the state", () => {
  it('every final-step wrapper in HorseLogic is covered by this law (discovered from the source)', () => {
    const src = readFileSync(join(HERE, 'HorseLogic.ts'), 'utf8');
    const found = new Set<string>();
    const re = /\/\*\*((?:(?!\*\/)[\s\S])*)\*\/\s*function (\w+)\(/g;
    for (let m = re.exec(src); m; m = re.exec(src))
      if (/LAST step of the\s*(?:\*\s*)?decision/i.test(m[1])) found.add(m[2]);
    expect(found.size).toBeGreaterThan(0);
    const covered = new Set(FINAL_STEP_OPTIONS.map((o) => o.wrapper));
    for (const w of found)
      expect(covered.has(w), `${w} is a final-step wrapper not in this law`).toBe(true);
    // Every option a covered wrapper reads is in the table: its opts reads are listed by name in the wrapper.
    for (const w of found) {
      const at = src.indexOf(`function ${w}(`);
      const end = src.indexOf('\n}\n', at);
      const body = src.slice(at, end);
      const reads = [...body.matchAll(/opts\.(\w+) (?:!==|===) true/g)].map((x) => x[1]);
      for (const r of reads)
        expect(
          FINAL_STEP_OPTIONS.some((o) => o.option === r),
          `${w} reads ${r}, which is not in this law`
        ).toBe(true);
    }
  });
  for (const o of FINAL_STEP_OPTIONS) {
    it(`${o.option}${o.label ?? ''}: switch off, every handed answer passes through untouched`, () => {
      const r = probe(o, false);
      expect(r.identityKept).toBe(true);
      expect(r.mixed + r.one_answer).toBe(0);
    }, 300_000);
    if (KNOWN_SEED_PASSTHROUGH.has(o.option))
      it(`${o.option}: KNOWN FINDING, still lets the handed answer through on some nodes (move it to the passing set once fixed)`, () => {
        const r = probe(o, true);
        expect(r.mixed).toBeGreaterThan(0);
      }, 300_000);
    else
      it(`${o.option}${o.label ?? ''}: switch on, every node passes through or gives one answer for every handed answer`, () => {
        const r = probe(o, true);
        expect(r.mixed).toBe(0);
        expect(r.one_answer).toBeGreaterThan(0);
      }, 300_000);
  }
});

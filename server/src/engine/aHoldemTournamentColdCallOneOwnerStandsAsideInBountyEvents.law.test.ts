/**
 * LAW (PLO lead-28 worker item13b28, 2026-12-27): WITH ITS SCOPE ON, THE ONE-OWNER COLD-CALL PRICE ACTS ONLY IN EVENTS THAT
 * ARE NOT BOUNTY EVENTS, AND A BOUNTY EVENT IS DECIDED EXACTLY AS WITH THAT OPTION OFF
 * (holdemTournamentColdCallOneOwnerStandsAsideInBountyEvents, default OFF; a scope of
 * holdemTournamentColdCallHasOneOwnerWithTheKnockoutHead; wired in HorseLogic.ts: coldCallOneOwnerIsOn, the one read of
 * the one-owner option by the decision, asked by coldCallGivesWay and coldCallOwnsTheHeadChartCall).
 *
 * Why it exists: the one-owner option's table of how players behind answer an all in has no key for the kind of event.
 * It holds in events that are not bounty events and is too low in bounty events since the knockout-head option went on
 * (docs/horse-root-causes.d/the-cold-call-table-has-no-key-for-the-kind-of-event.md). A switch is all or nothing, so the
 * events where the table holds have this switch of their own.
 *
 * A bounty event is what the grade calls one: tournaments.is_pko or is_bounty or is_mystery_bounty (the grader's
 * pull_bounty.py), which the live context builder copies into the public stage as isPko, isBounty, isMysteryBounty
 * (TournamentBrainContext; held below on its source). Nothing else makes an event a bounty event here: not a bounty
 * factor, not a head figure.
 *
 * Every decision test runs HorseLogic.decide. Inputs: the recorded decisions are the repository's real nodes as recorded
 * (1,019 in bounty events and 647 in others on 2026-12-27), their flags are the recorder's; the built first calls are the
 * one-owner law's own (the regular pool per final chip is computed by the producer finalPoolPerChipOfRow, the bounty
 * block is the repository's test support), built once as a bounty event and once with the three flags false. The live
 * context builder itself (deriveContext) reads the database and cannot be called here.
 */
// The production switch snapshot is read through productionDecideOpts, where no scanner sees it: a change to it runs this test.
// @reads-docs: docs/horse-option-switch-state.json
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { beforeAll, describe, expect, it } from 'vitest';
import { HorseLogic, coldCallBehindOfLastDecision } from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import { fastRandom, seedFastRandom } from './HorseEval.js';
import { seedHorseBetSizeRandom } from './horsePublicBetSize.js';
import { seedHorseTimingRandom } from './horsePublicActionTime.js';
import { drainFires, enableBrainTelemetry } from './BrainTelemetry.js';
import { HOLDEM_CLASSES } from './HorseHoldemTournamentAllInCall.js';
import {
  BOUNTY_FREEZEOUT,
  NO_BOUNTY,
  buildSpot,
  repositoryPayoutLadder,
  uid,
  type SpotSpec,
} from './AShortStackJamPricesThePayJump.test-support.js';
import { productionDecideOpts } from './HorseHoldemTournamentRaiseDefence.spots.js';
import { KNOCKOUT_HEAD_OWNERS_OFF } from './testing/knockoutHeadSwitchStates.js';
import {
  finalPoolPerChipOfRow,
  type TournamentRowLite,
} from '../services/TournamentBrainContext.js';
import { OPTION_SWITCH_RELEASE_DEFAULT_OFF } from './HorseOptionSwitch.js';
import { OPTION_COST_LAWS } from './HorseOptionCostProof.js';
import { HAND_OPTION_RECEIPT_OPTIONS } from './HorseHandOptionReceipts.js';
import { measureRelativeCost } from '../testing/relativeCost.js';
import { functionText } from '../testing/horseOptionDecisionChains.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, '..', '..', '..');
const REAL_NODES = join(REPO, 'scripts', 'ops', 'horse-flag-off-real-nodes');
const SCOPE = 'holdemTournamentColdCallOneOwnerStandsAsideInBountyEvents';
const OPT = 'holdemTournamentColdCallHasOneOwnerWithTheKnockoutHead';
const OLD = 'holdemTournamentColdCallPricesThePlayersBehind';
const KO = 'holdemTournamentKnockoutHeadIsExactAndTheJamIsReadByRole';
const PRICED = 'holdemTournamentAllInCallIsPriced';
const PRIZE = 'holdemTournamentAllInCallIsPricedOnPrizeAndOverCalls';
const ASIDE = 'holdem_tournament_cold_call_one_owner_bounty_event_aside_seen';
const ONE_OWNER_RECEIPT = /^holdem_tournament_cold_call_one_owner_/;
const SEEDS = [1, 7, 42] as const;
const FIXED_NOW_MS = Date.UTC(2026, 11, 27, 12);
const STYLE = JSON.parse(
  readFileSync(join(HERE, 'ABountyOnlyEventKeepsTheReferenceAction.fixture.json'), 'utf8')
) as { style: unknown; mods: unknown };

/** The switch states this law tests are stated here, never taken from the live file (only the rest of the snapshot is). */
const STATED = {
  ...KNOCKOUT_HEAD_OWNERS_OFF,
  [PRICED]: true,
  [PRIZE]: false,
  [OLD]: false,
  [OPT]: false,
  [SCOPE]: false,
};
let BASE: Record<string, unknown> = {};
beforeAll(async () => {
  enableBrainTelemetry();
  const live = await productionDecideOpts();
  BASE = { ...live, telemetry: true, observeMind: false, decisionTimeMs: FIXED_NOW_MS, ...STATED };
});

interface State {
  player: unknown;
  gs: unknown;
  style: unknown;
  mods: unknown;
}
interface Run {
  answer: string;
  fires: string[];
  next: number;
  note: string;
}
function decide(
  st: State,
  opts: Record<string, unknown>,
  seed: number,
  base: Record<string, unknown> = BASE
): Run {
  const s = structuredClone(st);
  HorseMind.reset();
  seedFastRandom(seed);
  seedHorseBetSizeRandom(seed ^ 0x5bd1e995);
  seedHorseTimingRandom(seed ^ 0x9e3779b9);
  drainFires();
  const d = HorseLogic.decide(
    s.player as never,
    s.gs as never,
    s.style as never,
    s.mods as never,
    { ...base, ...opts } as never
  ) as { action: string; amount?: number };
  return {
    answer: `${d.action}:${d.amount ?? null}`,
    fires: drainFires().map((f) => f.feature),
    next: fastRandom(),
    note: JSON.stringify(coldCallBehindOfLastDecision()),
  };
}
/** The grade's meaning of a bounty event, on the state's public stage. */
function bountyEvent(st: State): boolean {
  const t = (st.gs as { tournament?: Record<string, unknown> }).tournament;
  return t?.isPko === true || t?.isBounty === true || t?.isMysteryBounty === true;
}
function realStates(): State[] {
  const out: State[] = [];
  for (const f of readdirSync(REAL_NODES)
    .filter((n) => /^states-journal_[a-z0-9_]+\.ndjson\.gz$/.test(n))
    .sort())
    for (const line of gunzipSync(readFileSync(join(REAL_NODES, f)))
      .toString('utf8')
      .split('\n')) {
      if (!line.trim()) continue;
      const st = JSON.parse(line) as State & { gs: { gameVariant: string; stage: string } };
      if (st.gs.gameVariant === 'nlh' && st.gs.stage === 'preflop') out.push(st);
    }
  return out;
}

// ---- built first calls (the one-owner law's own builder): a bounty event unless `extra` says otherwise
const TABLE: Record<number, number> = {
  1: 74_000,
  2: 69_000,
  3: 310_000,
  4: 126_000,
  5: 124_000,
  6: 48_000,
  7: 120_000,
  8: 90_000,
  9: 160_000,
};
/** A free-buy progressive knockout event with entry open: the terms the producer prices the regular pool from. */
const EVENT_ROW = {
  free_buy: true,
  buy_in_amount: 0,
  buy_in_fee: 0,
  rebuy_cost: 1,
  rebuy_chips: 1_500,
  starting_chips: 1_500,
  addon_cost: 1,
  addon_chips: 1_500,
  add_on_available: true,
  is_pko: true,
  is_bounty: true,
  bounty_amount: 1,
  guaranteed_prize: 0,
  prize_pool: 0,
} as TournamentRowLite;
const POOL_PER_CHIP = () =>
  finalPoolPerChipOfRow(
    EVENT_ROW,
    { entries: 437, recoveries: 736, addOns: 0 },
    { seatedWithoutAddOn: 300, addOnOver: false },
    'mtt'
  );
/** The head every player carries, in cents: the event's own bounty of 1.00 (EVENT_ROW.bounty_amount), about 1.6 big blinds
 *  of chips here: enough for the exact head to call a marginal hand, not enough to pay for the players behind. */
const HEAD_CENTS = 100;
/**
 * Seat 6 is first in, all in for `jam` chips (big blind 6,000); the Horse is on the button (seat 7, 20 bb) and covers
 * it; both blinds can still act behind. At 26,000 and 28,000 the first-caller table DRAWS its answer for a band of
 * hands (the call probability is strictly between 0 and 1); at 48,000 its answer for a hand is the same on every seed.
 */
function built(
  hand: string,
  jam: number,
  extra: Record<string, unknown> = {},
  heroStack = TABLE[7]!
): State {
  const stacks = { ...TABLE, 6: jam, 7: heroStack };
  const byUser: Record<string, number> = {};
  for (const [s, v] of Object.entries(stacks)) byUser[uid(Number(s))] = v;
  const tournament = {
    ...NO_BOUNTY,
    ...BOUNTY_FREEZEOUT,
    satellite: false,
    playersLeft: 100,
    spotsPaid: 13,
    inMoney: false,
    finalTable: false,
    nearBubble: false,
    lateRegistrationOpen: true,
    reentryOpen: true,
    rebuyOpen: false,
    payoutPct: repositoryPayoutLadder(100),
    stacks: [...Object.values(stacks), ...Array.from({ length: 91 }, (_, i) => 40_000 + 1_000 * i)],
    stackByUser: byUser,
    contextStatus: 'complete',
    finalPoolCentsPerChip: POOL_PER_CHIP(),
    meanBountyCents: HEAD_CENTS,
    bountyByUser: Object.fromEntries(Object.keys(stacks).map((s) => [uid(Number(s)), HEAD_CENTS])),
    ...extra,
  };
  const { gs, hero } = buildSpot({ stacks, hero: 7, hand, jammer: 6, tournament } as SpotSpec);
  return { player: hero, gs, style: STYLE.style, mods: STYLE.mods };
}
const JAMS = [26_000, 28_000, 48_000] as const;
const CLASSES = HOLDEM_CLASSES.filter((_, i) => i % 2 === 0);
/** The same first calls with the three flags false: an event that is not a bounty event (no pool, no factor, no head). */
const PLAIN = { ...NO_BOUNTY, bountyByUser: {} };
const builtBounty = (): State[] => JAMS.flatMap((jam) => CLASSES.map((h) => built(h, jam)));
const builtPlain = (): State[] => JAMS.flatMap((jam) => CLASSES.map((h) => built(h, jam, PLAIN)));
const allStates = (): State[] => [...realStates(), ...builtBounty(), ...builtPlain()];
const same = (a: Run, b: Run) => {
  expect(a.answer).toBe(b.answer);
  expect(a.fires).toEqual(b.fires);
  expect(a.next).toBe(b.next);
  expect(a.note).toBe(b.note);
};
const withoutAside = (r: Run): Run => ({ ...r, fires: r.fires.filter((f) => f !== ASIDE) });

describe('LAW: with its scope on, the one-owner cold-call price acts only in events that are not bounty events', () => {
  it('ships dark, as a scope: its cost law, no per-hand rule receipt of its own, and the sets are both there', () => {
    expect(OPTION_SWITCH_RELEASE_DEFAULT_OFF).toContain(SCOPE);
    expect(OPTION_SWITCH_RELEASE_DEFAULT_OFF).toContain(OPT);
    expect(HAND_OPTION_RECEIPT_OPTIONS).not.toContain(SCOPE);
    expect(OPTION_COST_LAWS[SCOPE]).toBe(
      'engine/aHoldemTournamentColdCallOneOwnerStandsAsideInBountyEvents.law.test.ts'
    );
    const real = realStates();
    expect(real.filter(bountyEvent).length).toBeGreaterThanOrEqual(900);
    expect(real.filter((s) => !bountyEvent(s)).length).toBeGreaterThanOrEqual(600);
    expect(builtBounty().every(bountyEvent)).toBe(true);
    expect(builtPlain().some(bountyEvent)).toBe(false);
  });

  it('the scope alone changes nothing: absent, false and true decide, fire and draw alike, beside every arm that has the one-owner option off', () => {
    const states = allStates();
    let compared = 0;
    for (const st of states)
      for (const seed of SEEDS)
        for (const arm of [{}, { [KO]: true }, { [KO]: true, [OLD]: true }]) {
          const absent: Record<string, unknown> = { ...BASE };
          delete absent[SCOPE];
          const a = decide(st, arm, seed, absent);
          same(decide(st, { ...arm, [SCOPE]: false }, seed), a);
          const on = decide(st, { ...arm, [SCOPE]: true }, seed);
          same(on, a);
          expect(on.fires).not.toContain(ASIDE);
          compared++;
        }
    expect(compared).toBe(states.length * SEEDS.length * 3);
  }, 1_500_000);

  it('in a bounty event scope + option is the option off: answer, draw, note and every receipt but the scope counter; and the option alone does act there', () => {
    const states = allStates().filter(bountyEvent);
    let optionActs = 0;
    let handOffs = 0;
    let asides = 0;
    let compared = 0;
    for (const st of states)
      for (const seed of SEEDS)
        for (const arm of [{}, { [KO]: true }, { [KO]: true, [OLD]: true }, { [OLD]: true }]) {
          const off = decide(st, arm, seed);
          const scoped = decide(st, { ...arm, [OPT]: true, [SCOPE]: true }, seed);
          same(withoutAside(scoped), off);
          // no receipt of the one-owner option but the scope's own counter
          expect(scoped.fires.filter((f) => ONE_OWNER_RECEIPT.test(f) && f !== ASIDE)).toEqual([]);
          if (scoped.fires.includes(ASIDE)) asides++;
          compared++;
          if (!(KO in arm) || OLD in arm) continue;
          // not vacuous: unscoped, the option changes answers in this set, at the table's call and at the hand-off
          const on = decide(st, { ...arm, [OPT]: true }, seed);
          if (on.answer !== off.answer) optionActs++;
          if (on.fires.includes('holdem_tournament_cold_call_one_owner_head_call_fold')) handOffs++;
        }
    console.info(
      `bounty events: ${states.length} decisions, ${compared} compared; the unscoped option changes ${optionActs} answers ` +
        `(${handOffs} at the hand-off); the scope stood aside ${asides} times`
    );
    expect(compared).toBe(states.length * SEEDS.length * 4);
    expect(optionActs).toBeGreaterThanOrEqual(30);
    expect(handOffs).toBeGreaterThanOrEqual(30);
    expect(asides).toBeGreaterThanOrEqual(optionActs);
  }, 1_500_000);

  it('in every other event scope + option is the option on, receipt for receipt; and the option does act there', () => {
    const states = allStates().filter((s) => !bountyEvent(s));
    let optionActs = 0;
    let compared = 0;
    for (const st of states)
      for (const seed of SEEDS)
        for (const arm of [{}, { [KO]: true }, { [KO]: true, [OLD]: true }]) {
          const on = decide(st, { ...arm, [OPT]: true }, seed);
          const scoped = decide(st, { ...arm, [OPT]: true, [SCOPE]: true }, seed);
          same(scoped, on);
          expect(scoped.fires).not.toContain(ASIDE);
          compared++;
          if (!(OLD in arm) && on.answer !== decide(st, arm, seed).answer) {
            optionActs++;
            expect(on.answer.startsWith('fold')).toBe(true);
          }
        }
    console.info(
      `other events: ${states.length} decisions, ${compared} compared; the option changes ${optionActs} answers, scoped or not`
    );
    expect(compared).toBe(states.length * SEEDS.length * 3);
    expect(optionActs).toBeGreaterThan(0);
  }, 1_500_000);

  it('each of the three flags alone makes a bounty event, and nothing else does (a bounty factor or a head figure without a flag is not one)', () => {
    const none = { isPko: false, isBounty: false, isMysteryBounty: false };
    const kinds: [string, Record<string, unknown>, boolean][] = [
      ['isPko', { ...none, isPko: true }, true],
      ['isBounty', { ...none, isBounty: true }, true],
      ['isMysteryBounty', { ...none, isMysteryBounty: true, mysteryBountyStage: 'active' }, true],
      ['no flag, the bounty figures left in', none, false],
      [
        'flags absent',
        { isPko: undefined, isBounty: undefined, isMysteryBounty: undefined },
        false,
      ],
    ];
    for (const [name, flags, bounty] of kinds) {
      let optionActs = 0;
      for (const jam of JAMS)
        for (const h of CLASSES) {
          const st = built(h, jam, flags);
          expect(bountyEvent(st), name).toBe(bounty);
          for (const seed of SEEDS) {
            const off = decide(st, { [KO]: true }, seed);
            const on = decide(st, { [KO]: true, [OPT]: true }, seed);
            const scoped = decide(st, { [KO]: true, [OPT]: true, [SCOPE]: true }, seed);
            if (on.answer !== off.answer) optionActs++;
            if (bounty) same(withoutAside(scoped), off);
            else same(scoped, on);
          }
        }
      console.info(`${name}: the unscoped option changes ${optionActs} answers`);
      // not vacuous: the unscoped option changes answers there (a mystery event's head may be unreadable in a built
      // state, where the call stands for both arms: its equality is still held above)
      if (name !== 'isMysteryBounty') expect(optionActs, name).toBeGreaterThan(0);
    }
  }, 1_500_000);

  it('the decision reads the one-owner option at one place, the scope gate, and the gate reads the three public flags the context builder copies from the event row', () => {
    const file = 'server/src/engine/HorseLogic.ts';
    const src = readFileSync(join(REPO, file), 'utf8');
    // any other read of the one-owner option by the decision would act in a bounty event with the scope on
    expect(src.split(`opts.${OPT}`).length - 1).toBe(1);
    expect(src.split(`opts.${SCOPE}`).length - 1).toBe(1);
    const flat = (x: string) => x.replace(/\s+/g, ' ');
    const gate = flat(functionText(file, src, 'coldCallOneOwnerIsOn') ?? '');
    expect(gate).toContain(`if (opts.${OPT} !== true) return false;`);
    expect(gate).toContain(`if (opts.${SCOPE} !== true) return true;`);
    expect(gate).toContain(
      'if (!(t?.isPko === true || t?.isBounty === true || t?.isMysteryBounty === true)) return true;'
    );
    for (const fn of ['coldCallGivesWay', 'coldCallOwnsTheHeadChartCall'])
      expect(flat(functionText(file, src, fn) ?? ''), fn).toContain(
        'coldCallOneOwnerIsOn(gs, opts,'
      );
    const builder = flat(
      readFileSync(join(REPO, 'server/src/services/TournamentBrainContext.ts'), 'utf8')
    );
    expect(builder).toContain(
      'isPko: row.is_pko === true, isBounty: row.is_bounty === true, isMysteryBounty: row.is_mystery_bounty === true,'
    );
  });

  it('costs at most 1.5x the decision without it, in bounty events and in others (src/testing/relativeCost.ts)', () => {
    const states = [
      ...CLASSES.map((h) => built(h, 48_000)),
      ...CLASSES.map((h) => built(h, 48_000, PLAIN)),
    ];
    const all = (opts: Record<string, unknown>) => () => {
      for (const st of states) decide(st, opts, 1);
    };
    const cost = measureRelativeCost(
      all({ [KO]: true, [OPT]: true, [SCOPE]: true }),
      all({ [KO]: true, [OPT]: true }),
      { warmupRounds: 3, rounds: 15 }
    );
    console.info(`cost ratio ${cost.ratio.toFixed(3)}`);
    expect(cost.ratio).toBeLessThanOrEqual(1.5);
  }, 600_000);
});

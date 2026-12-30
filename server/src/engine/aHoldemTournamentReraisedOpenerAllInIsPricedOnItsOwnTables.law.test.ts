/**
 * LAW: THE RE-RAISED OPENER'S ALL IN IS PRICED ON THE OPTION'S OWN TABLES, AND NOT IN A SATELLITE
 * (holdemTournamentReraisedOpenerAllInIsPricedOnItsOwnTables, default OFF; job ownline31, 2026-12-26;
 * HorseHoldemTournamentReraisedOpenerAllInOwnTables.ts, run by HorseLogic.holdemOpenerReraiseFinal).
 *
 * Why: its predecessor (holdemTournamentReraisedOpenerAllInIsRobustlyPriced) read the 4-bet-line hurdle from
 * HorseHoldemTournamentReraisedOpener.data.ts, a table refuted against people, so the switch tool refuses it every
 * acting state; and on its graded window its all in was priced 0.60 +/- 0.40 bb too high in satellites (n 349).
 * docs/horse-root-causes.d/the-reraised-opener-all-in-read-its-hurdle-from-a-table-refuted-against-people.md.
 *
 * Every state is built by the real spot builder (buildRaiseDefenceSpot, the builder the predecessor's law and the
 * raise-defence laws use); a satellite is that state with the event's public satellite fact set, and an unread event
 * is that state with no tournament context. On the predecessor's code path (its reference function, its option) the
 * satellite case, the unread-event case and the own-table case each fail: it prices both and reads the other table.
 *
 * Bars: ownline31/BARS.md (sha256 52cdd611a2258c1e98ca8f087839bf485a12824f486dc7beb815918f1b786996).
 */
// The production switch snapshot is read through productionDecideOpts, where no scanner sees it: a change to it runs this test.
// @reads-docs: docs/horse-option-switch-state.json
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { HorseLogic, type HorseDecideOpts, type HorseGameStateV2 } from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import { seedFastRandom } from './HorseEval.js';
import { withFrozenDecisionClock } from './testing/frozenDecisionClock.js';
import { seedHorseBetSizeRandom } from './horsePublicBetSize.js';
import { seedHorseTimingRandom } from './horsePublicActionTime.js';
import { drainFires, enableBrainTelemetry } from './BrainTelemetry.js';
import { captureHorsePublicTournamentStage } from './HorsePublicTournamentStage.js';
import { stateAt, type ComplaintAction, type ExtractedHand } from './HorseComplaintReplay.js';
import { getTournamentBrainContextSnapshot } from '../services/TournamentBrainContext.js';
import { HOLDEM_CLASSES } from './HorseHoldemTournamentAllInCall.js';
import {
  reraisedOpenerFourBetLine,
  reraisedOpenerHandPlace,
} from './HorseHoldemTournamentOpenerReraise.js';
import {
  holdemReraisedOpenerAllInReference,
  reraisedOpenerAllInOfLastDecision,
} from './HorseHoldemTournamentReraisedOpenerAllIn.js';
import {
  RERAISED_OPENER_ALL_IN_OWN_TABLES_OPTION,
  holdemReraisedOpenerAllInOwnTablesReference,
  reraisedOpenerAllInOwnLine,
  reraisedOpenerAllInOwnTablesAside,
  reraisedOpenerAllInOwnTablesOfLastDecision,
  reraisedOpenerAllInOwnTablesUnpricedOfLastDecision,
} from './HorseHoldemTournamentReraisedOpenerAllInOwnTables.js';
import {
  RERAISED_OPENER_ALL_IN_OWN_LINE_CELLS,
  RERAISED_OPENER_ALL_IN_OWN_LINE_DEPTH_EDGES,
  RERAISED_OPENER_ALL_IN_OWN_LINE_TIER_EDGES,
} from './HorseHoldemTournamentReraisedOpenerAllInOwnLine.data.js';
import {
  BASE_MODS,
  BASE_STYLE,
  buildRaiseDefenceSpot,
  productionDecideOpts,
  type Act,
  type RaiseDefenceSpotSpec,
} from './HorseHoldemTournamentRaiseDefence.spots.js';
import { OPTION_SWITCH_RELEASE_DEFAULT_OFF } from './HorseOptionSwitch.js';
import { OPTION_COST_LAWS } from './HorseOptionCostProof.js';
import { HAND_OPTION_RULE_RECEIPTS } from './HorseHandOptionReceipts.js';
import { measureRelativeCost } from '../testing/relativeCost.js';
import { classifyFinalStep, possibleOffAnswers } from './testing/finalStepOptionProbe.js';
import type { Card, SeatPlayer } from '../types.js';

const OPT = 'holdemTournamentReraisedOpenerAllInIsPricedOnItsOwnTables';
const PRED = 'holdemTournamentReraisedOpenerAllInIsRobustlyPriced';
const OWN = 'holdem_reraised_opener_own_tables_';
const FAMILY = [
  PRED,
  'holdemTournamentReraisedOpenerIsPricedByHandClass',
  'holdemTournamentReraisedOpenerIsPricedBySize',
  'holdemTournamentOpenerFacingReraiseIsPricedOnEveryAnswer',
  'holdemTournamentOpenerFacingReraiseIsPriced',
];
const BB = 100;
const NINE = [1, 2, 3, 4, 5, 6, 7, 8, 9];
let PROD: Record<string, unknown> = {};
beforeAll(async () => {
  PROD = await productionDecideOpts();
  enableBrainTelemetry();
});
afterEach(() => HorseMind.reset());

const comboOf = (cls: string) => `${cls[0]}c${cls[1]}${cls.endsWith('s') ? 'c' : 'd'}`;
const cardsOf = (cls: string): Card[] =>
  [
    { rank: cls[0], suit: 'hearts' },
    { rank: cls[1], suit: cls.endsWith('s') ? 'hearts' : 'diamonds' },
  ] as unknown as Card[];
/** depth, opener seat, open to, re-raiser seat, re-raise to; dealer 7, blinds 8 and 9. */
const spot = (
  depth: number,
  opener: number,
  open: number,
  reraiser: number,
  to: number,
  heroCards: string
): RaiseDefenceSpotSpec => ({
  bb: BB,
  seats: NINE,
  dealer: 7,
  hero: opener,
  heroCards,
  stacks: Object.fromEntries(NINE.map((s) => [s, depth * BB])),
  preflop: NINE.map(
    (s): Act =>
      s === opener
        ? [s, 'raise', open * BB]
        : s === reraiser
          ? [s, 'raise', to * BB]
          : [s, 'fold', 0]
  ),
  ante: 'bba',
  playersLeft: 40,
  spotsPaid: 6,
});
const GRID: Array<[number, number, number, number, number]> = [
  [30, 5, 2.2, 9, 7],
  [22, 7, 2.1, 8, 6.5],
  [18, 6, 2.0, 9, 5.5],
  [25, 4, 2.2, 6, 5.2],
  [38, 3, 2.3, 7, 7.5],
];
/** Larger re-raises: the pot is big against the stacks, where the measured 4-bet line is a real hurdle. */
const BIG_POTS: Array<[number, number, number, number, number]> = [
  [34, 5, 2.5, 9, 10],
  [24, 6, 2.4, 8, 8.5],
  [39, 4, 2.5, 7, 11],
  [20, 7, 2.3, 9, 8],
  [28, 3, 2.5, 8, 9.5],
];
const STRONG = ['AA', 'KK', 'QQ', 'AKs', 'AKo'];
const WEAK = HOLDEM_CLASSES.filter((c) => !STRONG.includes(c));
const SAMPLE = [...['JJ', 'TT', 'AQs', 'AQo', 'AJs', 'KQs'], ...WEAK.filter((_, i) => i % 9 === 0)];

type Answer = { action: string; amount?: number };
type Kind = 'plain' | 'satellite' | 'unread';
/** The real builder's state; a satellite sets the event's public fact, an unread event carries no context. */
function stateOf(
  spec: RaiseDefenceSpotSpec,
  kind: Kind
): { gs: HorseGameStateV2; player: SeatPlayer } {
  const { gs, player } = buildRaiseDefenceSpot(spec);
  expect(gs.tournament, 'the builder gives a tournament context').toBeTruthy();
  if (kind === 'plain') return { gs, player };
  if (kind === 'unread') return { gs: { ...gs, tournament: undefined }, player };
  return { gs: { ...gs, tournament: { ...gs.tournament!, satellite: true } }, player };
}
const host = { inScope: true, pairwiseFactor: () => null };
const own = (d: Answer, gs: HorseGameStateV2, player: SeatPlayer) =>
  holdemReraisedOpenerAllInOwnTablesReference(
    structuredClone(d) as never,
    structuredClone(player),
    structuredClone(gs),
    { [OPT]: true } as HorseDecideOpts,
    host
  );
const predecessor = (d: Answer, gs: HorseGameStateV2, player: SeatPlayer) =>
  holdemReraisedOpenerAllInReference(
    structuredClone(d) as never,
    structuredClone(player),
    structuredClone(gs),
    { [PRED]: true } as HorseDecideOpts,
    host
  );
function run(
  spec: RaiseDefenceSpotSpec,
  extra: Record<string, unknown>,
  kind: Kind = 'plain',
  seed = 1
) {
  const { gs, player } = stateOf(spec, kind);
  HorseMind.reset();
  seedFastRandom(seed);
  seedHorseBetSizeRandom(seed ^ 0x5bd1e995);
  seedHorseTimingRandom(seed ^ 0x9e3779b9);
  drainFires();
  const d = withFrozenDecisionClock(() =>
    HorseLogic.decide(
      structuredClone(player),
      structuredClone(gs) as never,
      BASE_STYLE as never,
      BASE_MODS as never,
      {
        ...PROD,
        ...extra,
        telemetry: true,
        observeMind: false,
        decisionTimeMs: 1795000000000,
      } as never
    )
  ) as unknown as Answer;
  return { answer: [d.action, d.amount], fires: drainFires().map((f) => f.feature) };
}
/** The table read apart from the option's lookup: the first edge above the value, on each axis. */
function independentLine(depthBB: number, place: number): number | null {
  const at = (x: number, edges: readonly number[]) => {
    let i = 0;
    while (i < edges.length && !(x < edges[i]!)) i++;
    return i;
  };
  const c =
    RERAISED_OPENER_ALL_IN_OWN_LINE_CELLS[
      `${at(depthBB, RERAISED_OPENER_ALL_IN_OWN_LINE_DEPTH_EDGES)}|${at(place, RERAISED_OPENER_ALL_IN_OWN_LINE_TIER_EDGES)}`
    ];
  return c && c.own ? c.low : null;
}

describe("the re-raised opener's all in is priced on the option's own tables and not in a satellite (holdemTournamentReraisedOpenerAllInIsPricedOnItsOwnTables)", () => {
  it('ships dark, with its own receipt and its cost law', () => {
    expect(RERAISED_OPENER_ALL_IN_OWN_TABLES_OPTION).toBe(OPT);
    expect(OPTION_SWITCH_RELEASE_DEFAULT_OFF).toContain(OPT);
    expect((HAND_OPTION_RULE_RECEIPTS as Record<string, string>)[`${OWN}all_in`]).toBe(OPT);
    expect(OPTION_COST_LAWS[OPT]).toBe(
      `engine/a${OPT[0]!.toUpperCase()}${OPT.slice(1)}.law.test.ts`
    );
  });

  it('its module reads no table refuted against people: it imports neither the pooled re-raise file nor the function that reads the pooled 4-bet line', () => {
    const text = readFileSync(
      join(__dirname, 'HorseHoldemTournamentReraisedOpenerAllInOwnTables.ts'),
      'utf8'
    );
    const code = text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    expect(code).not.toMatch(/HorseHoldemTournamentReraisedOpener\.data/);
    expect(code).not.toMatch(/\breraisedOpenerFourBetLine\b/);
    expect(code).not.toMatch(/\bRERAISED_OPENER_(RANGES|FOUR_BET_LINE|FOLD_TO_JAM|REALISATION)\b/);
    expect(code).not.toMatch(/\bholdemReraisedOpenerAllInReference\b/);
    expect(code).toMatch(/HorseHoldemTournamentReraisedOpenerAllInOwnLine\.data\.js/);
  });

  it('B1: the own-line lookup equals an independent reading of the table; a cell with no measurement never stands aside; every measured cell holds 10 openers and 100 events', () => {
    let measured = 0;
    let unmeasured = 0;
    for (const depth of [3, 14.99, 15, 20, 24.99, 25, 33, 39.99, 40, 55, 70, 90])
      for (const cls of HOLDEM_CLASSES) {
        const place = reraisedOpenerHandPlace(cardsOf(cls))!;
        const want = independentLine(depth, place);
        const got = reraisedOpenerAllInOwnLine(depth, place);
        expect(got === null ? null : got.low, `${depth} ${cls}`).toBe(want);
        if (want === null) unmeasured++;
        else measured++;
      }
    expect(measured).toBeGreaterThan(50);
    expect(unmeasured).toBeGreaterThan(50);
    expect(reraisedOpenerAllInOwnLine(Number.NaN, 0.03)).toBeNull();
    expect(reraisedOpenerAllInOwnLine(20, Number.NaN)).toBeNull();
    const cells = Object.values(RERAISED_OPENER_ALL_IN_OWN_LINE_CELLS);
    expect(cells.length).toBe(
      (RERAISED_OPENER_ALL_IN_OWN_LINE_DEPTH_EDGES.length + 1) *
        (RERAISED_OPENER_ALL_IN_OWN_LINE_TIER_EDGES.length + 1)
    );
    for (const c of cells.filter((x) => x.own)) {
      expect(c.players).toBeGreaterThanOrEqual(10);
      expect(c.events).toBeGreaterThanOrEqual(100);
      expect(c.low).toBeCloseTo(c.value - 2 * c.se, 4);
    }
    expect(cells.filter((x) => x.own).length).toBeGreaterThanOrEqual(4);
  });

  it("B1 / B2 / B8: at every node one answer (the all in) or every handed answer untouched; the all in exactly where the worse answer beats fold, call and the OWN line; the prices are the predecessor's and the line is not", () => {
    let allIn = 0;
    let stood = 0;
    let stoppedByLine = 0;
    let lineDiffers = 0;
    for (const g of [...GRID, ...BIG_POTS])
      for (const cls of WEAK) {
        const { gs, player } = stateOf(spot(...g, comboOf(cls)), 'plain');
        const handed = possibleOffAnswers(gs, player);
        const answers = handed.map((d) => own(d, gs, player));
        const v = reraisedOpenerAllInOwnTablesOfLastDecision()!;
        expect(v, cls).not.toBeNull();
        expect(reraisedOpenerAllInOwnTablesUnpricedOfLastDecision()).toBeNull();
        // the three prices are the predecessor's own (one price function, one Horse-only table)
        predecessor(handed[0]!, gs, player);
        const p = reraisedOpenerAllInOfLastDecision()!;
        expect([v.horse, v.people, v.call, v.equityCall]).toEqual([
          p.horse,
          p.people,
          p.call,
          p.equityCall,
        ]);
        // the hurdle is the own table's, read apart from the option
        const depthBB =
          Math.min(
            player.stack + player.bet,
            ...gs.players.filter((x) => x.seat === g[3]).map((x) => x.stack + x.bet)
          ) / BB;
        const place = reraisedOpenerHandPlace(player.cards as Card[])!;
        const low = independentLine(depthBB, place);
        const want = low === null ? null : (low * (gs.pot ?? 0)) / BB;
        if (want === null) expect(v.lineValueBB).toBeNull();
        else expect(v.lineValueBB).toBeCloseTo(want, 9);
        const pooled = reraisedOpenerFourBetLine(depthBB, place);
        if ((pooled === null ? null : pooled.low) !== low) lineDiffers++;
        const worst = Math.min(v.horse, v.people);
        const clears = worst > Math.max(0, v.call) + 1e-12;
        const rule = clears && (want === null || worst >= want);
        expect(v.allIn, cls).toBe(rule);
        expect(v.stoppedByLine, cls).toBe(clears && !rule);
        expect(classifyFinalStep(handed, answers), cls).toBe(rule ? 'one_answer' : 'pass_through');
        if (rule) {
          expect(new Set(answers.map((a) => a.action))).toEqual(new Set(['all_in']));
          allIn++;
        } else stood++;
        if (clears && !rule) stoppedByLine++;
      }
    expect(allIn).toBeGreaterThan(20);
    expect(stood).toBeGreaterThan(100);
    // eslint-disable-next-line no-console
    console.log(
      `ownline31 law: all in ${allIn}, stood ${stood}, stopped by the own line ${stoppedByLine}, line differs ${lineDiffers}`
    );
    expect(stoppedByLine).toBeGreaterThan(0);
    // the own table is not the pooled table: the hurdle read differs at measured cells (this fails on the predecessor's read)
    expect(lineDiffers).toBeGreaterThan(20);
  });

  it('S: in a satellite, and with no tournament context, nothing is priced and every handed answer stands; the predecessor prices both', () => {
    expect(reraisedOpenerAllInOwnTablesAside(undefined)).toBe('event_unread');
    expect(reraisedOpenerAllInOwnTablesAside(null)).toBe('event_unread');
    let predecessorPriced = 0;
    let predecessorMoved = 0;
    let ownPlainMoved = 0;
    for (const kind of ['satellite', 'unread'] as const)
      for (const g of GRID)
        for (const cls of SAMPLE) {
          const { gs, player } = stateOf(spot(...g, comboOf(cls)), kind);
          const handed = possibleOffAnswers(gs, player);
          for (const d of handed) {
            expect(own(d, gs, player), `${kind} ${cls}`).toEqual(d);
            expect(reraisedOpenerAllInOwnTablesOfLastDecision()).toBeNull();
            expect(reraisedOpenerAllInOwnTablesUnpricedOfLastDecision()).toBe(
              kind === 'satellite' ? 'satellite' : 'event_unread'
            );
          }
          const fold = handed.find((d) => d.action === 'fold') ?? handed[0]!;
          const out = predecessor(fold, gs, player);
          if (reraisedOpenerAllInOfLastDecision()) predecessorPriced++;
          if (out.action !== fold.action) predecessorMoved++;
          const plain = stateOf(spot(...g, comboOf(cls)), 'plain');
          if (own(fold, plain.gs, plain.player).action !== fold.action) ownPlainMoved++;
        }
    // what the predecessor does there (the old code): it prices the node and moves folds all in
    expect(predecessorPriced).toBeGreaterThan(100);
    expect(predecessorMoved).toBeGreaterThan(5);
    // and the same hands outside a satellite are still moved by this option
    expect(ownPlainMoved).toBeGreaterThan(5);
  });

  it('S: an event that does not SAY it is not a satellite is unread: the stage a hand is recorded with when no context is held, replayed by the real stateAt, and the defaults the live engine hands a decision with no context', () => {
    // the recorded form: the stage from its real producer (no reader; a warming reader), the state from the real replay
    const snapshot = getTournamentBrainContextSnapshot('ownline31-law-no-such-event');
    expect(snapshot.context).toBeNull();
    const stages = [
      captureHorsePublicTournamentStage({ isTournament: true } as never),
      captureHorsePublicTournamentStage({ isTournament: true } as never, () => snapshot as never),
    ];
    let priced = 0;
    for (const stage of stages) {
      expect(stage.status).toBe('unavailable');
      expect('satellite' in stage).toBe(false);
      for (const cls of SAMPLE.slice(0, 12)) {
        const { gs, player } = stateOf(spot(...GRID[1]!, comboOf(cls)), 'plain');
        const node: ComplaintAction = {
          ord: 99,
          seat: player.seat,
          stage: 'preflop',
          action: 'fold',
          amount: 0,
          userId: player.user_id,
          publicNode: {
            pot: gs.pot,
            ante: 0,
            mode: 'tournament',
            seats: gs.players.map((p) => [
              p.seat,
              p.stack,
              p.bet,
              p.totalInvested ?? p.bet,
              p.deadInvested ?? 0,
              0,
              (p.is_folded ? 1 : 0) + (p.is_all_in ? 2 : 0),
            ]),
            boards: [''],
            street: 'preflop',
            toCall: gs.toCall ?? gs.currentBet - player.bet,
            currentBet: gs.currentBet,
            minRaiseTo: gs.minRaiseTo ?? null,
            maxRaiseTo: gs.maxRaiseTo ?? null,
            legalActions: ['fold', 'call', 'raise', 'all_in'],
            dealerSeat: 7,
            chipUnit: 1,
            bigBlind: BB,
            smallBlind: BB / 2,
            variant: 'nlh',
            actorSeat: player.seat,
            tournamentStage: stage as unknown as Record<string, unknown>,
          },
        };
        const hand: ExtractedHand = {
          handId: 'ownline31-law',
          tournamentId: 't',
          variant: 'nlh',
          bigBlind: BB,
          smallBlind: BB / 2,
          players: gs.players.map((p) => ({ seat: p.seat, userId: p.user_id, isHorse: true })),
          horseHoleCards: { [player.user_id]: player.cards as Card[] },
          actions: [
            ...(gs.actionHistory ?? []).map((a, i) => ({
              ord: i,
              seat: a.seat!,
              stage: 'preflop',
              action: String(a.action),
              amount: Number(a.amount) || 0,
            })),
            node,
          ],
        };
        const st = stateAt(hand, node);
        expect(
          st.gs.tournament,
          'the replay installs the unavailable stage as the event'
        ).toBeTruthy();
        expect(st.gs.tournament!.satellite).toBeUndefined();
        for (const d of possibleOffAnswers(st.gs, st.hero)) {
          expect(own(d, st.gs, st.hero)).toEqual(d);
          expect(reraisedOpenerAllInOwnTablesOfLastDecision()).toBeNull();
        }
        const why = reraisedOpenerAllInOwnTablesUnpricedOfLastDecision();
        expect(why).toBe('event_unread');
        predecessor({ action: 'fold' }, st.gs, st.hero);
        if (reraisedOpenerAllInOfLastDecision()) priced++;
      }
    }
    // the node is really reached there: the predecessor prices it
    expect(priced).toBeGreaterThan(10);
    // the live form: with no context the engine's defaults are satellite false and players left 0 (pinned to its source)
    const turns = readFileSync(join(__dirname, 'ServerTableEngineTurns.ts'), 'utf8');
    expect(turns).toMatch(/satellite: tctx\?\.satellite \?\? false,/);
    expect(turns).toMatch(/playersLeft: tctx\?\.playersLeft \?\? 0,/);
    const { gs } = stateOf(spot(...GRID[1]!, comboOf('JJ')), 'plain');
    expect(reraisedOpenerAllInOwnTablesAside(gs.tournament)).toBeNull();
    expect(
      reraisedOpenerAllInOwnTablesAside({ ...gs.tournament!, satellite: false, playersLeft: 0 })
    ).toBe('event_unread');
    expect(reraisedOpenerAllInOwnTablesAside({ ...gs.tournament!, satellite: undefined })).toBe(
      'event_unread'
    );
  });

  it('B3c / B2: strong hands, deeper stacks and an all-in re-raise are untouched', () => {
    for (const g of GRID.slice(0, 3))
      for (const cls of STRONG) {
        const { gs, player } = stateOf(spot(...g, comboOf(cls)), 'plain');
        for (const d of possibleOffAnswers(gs, player)) {
          expect(own(d, gs, player)).toEqual(d);
          expect(reraisedOpenerAllInOwnTablesUnpricedOfLastDecision()).toBe('strong_hand');
        }
      }
    for (const cls of SAMPLE.slice(0, 10)) {
      const deep = stateOf(spot(45, 3, 2.3, 7, 7.5, comboOf(cls)), 'plain');
      for (const d of possibleOffAnswers(deep.gs, deep.player)) {
        expect(own(d, deep.gs, deep.player)).toEqual(d);
        expect(reraisedOpenerAllInOwnTablesOfLastDecision()).toBeNull();
        expect(reraisedOpenerAllInOwnTablesUnpricedOfLastDecision()).toBeNull();
      }
    }
  });

  it('a Horse with no switch row plays as if the option did not exist: the key absent, undefined, null or any value but true, in the module and through HorseLogic.decide', () => {
    const dark: Array<[string, Record<string, unknown>]> = [
      ['absent', {}],
      ['undefined', { [OPT]: undefined }],
      ['null', { [OPT]: null }],
      ["the word 'on'", { [OPT]: 'on' }],
      ['one', { [OPT]: 1 }],
    ];
    let wouldAct = 0;
    for (const g of GRID)
      for (const cls of SAMPLE.slice(0, 6)) {
        const s = spot(...g, comboOf(cls));
        const { gs, player } = stateOf(s, 'plain');
        for (const d of possibleOffAnswers(gs, player)) {
          if (JSON.stringify(own(d, gs, player)) !== JSON.stringify(d)) wouldAct++;
          for (const [name, opts] of dark) {
            const got = holdemReraisedOpenerAllInOwnTablesReference(
              structuredClone(d) as never,
              structuredClone(player),
              structuredClone(gs),
              opts as HorseDecideOpts,
              host
            );
            expect(got, `module, ${name}, ${cls}`).toEqual(d);
            expect(reraisedOpenerAllInOwnTablesOfLastDecision(), name).toBeNull();
            expect(reraisedOpenerAllInOwnTablesUnpricedOfLastDecision(), name).toBeNull();
          }
        }
        const off = run(s, { [OPT]: false });
        const { [OPT]: _row, ...noRow } = PROD;
        const kept = PROD;
        try {
          PROD = noRow; // the live state of every Horse today: no row for this option at all
          for (const [name, extra] of dark) {
            const got = run(s, extra);
            expect(got.answer, `decide, ${name}, ${cls}`).toEqual(off.answer);
            expect(
              got.fires.filter((f) => f.startsWith(OWN)),
              name
            ).toEqual([]);
          }
        } finally {
          PROD = kept;
        }
      }
    expect(wouldAct, 'the option on changes these very answers').toBeGreaterThan(10);
    // The caller's own guard: the module's would hide a caller that enters it on every decision, so its text is read.
    const caller = readFileSync(join(__dirname, 'HorseLogic.ts'), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .match(new RegExp(`opts\\.${OPT}\\b[^\\n]*`, 'g'));
    expect(caller?.length, 'HorseLogic reads the switch').toBeGreaterThan(0);
    for (const read of caller!) expect(read).toMatch(new RegExp(`^opts\\.${OPT} === true\\b`));
  }, 900_000);

  it('a third player still in the hand: the big blind all in from his blind took no action, so the public line reads heads-up; nothing is priced and every answer stands', () => {
    let priced = 0;
    for (const g of GRID.filter((x) => x[3] !== 9))
      for (const cls of SAMPLE.slice(0, 6)) {
        const base = spot(...g, comboOf(cls));
        // seat 9 posts his whole stack (the ante and part of the blind) and never acts: the real builder's own all-in blind
        const short: RaiseDefenceSpotSpec = {
          ...base,
          stacks: { ...base.stacks, 9: 1.5 * BB },
          preflop: base.preflop.filter((a) => a[0] !== 9),
        };
        const three = stateOf(short, 'plain');
        const blind = three.gs.players.find((p) => p.seat === 9)!;
        expect(blind.is_folded, 'the all-in blind is still in the hand').toBeFalsy();
        expect(blind.stack, 'and has nothing behind').toBeLessThanOrEqual(1e-9);
        for (const d of possibleOffAnswers(three.gs, three.player)) {
          expect(own(d, three.gs, three.player), cls).toEqual(d);
          expect(reraisedOpenerAllInOwnTablesOfLastDecision()).toBeNull();
        }
        const on = run(short, { [OPT]: true });
        expect(on.answer).toEqual(run(short, { [OPT]: false }).answer);
        expect(on.fires.filter((f) => f.startsWith(OWN))).toEqual([]);
        // the twin: the same blind sitting out is no opponent, and the node is priced
        const twin = structuredClone(three.gs);
        twin.players.find((p) => p.seat === 9)!.is_sitting_out = true;
        for (const d of possibleOffAnswers(three.gs, three.player)) own(d, twin, three.player);
        if (reraisedOpenerAllInOwnTablesOfLastDecision() !== null) priced++;
      }
    expect(priced, 'only the third player stands between these nodes and a price').toBeGreaterThan(
      5
    );
  }, 900_000);

  it('through HorseLogic.decide: off is off; on, only an all in with its receipt; a satellite and an unread event decide as off; the same on seeds 1, 7, 42 and with Math.random replaced; first over the five older options', () => {
    let changed = 0;
    for (const g of GRID)
      for (const cls of SAMPLE.slice(0, 12)) {
        const s = spot(...g, comboOf(cls));
        const absent = run(s, {});
        expect(run(s, { [OPT]: false }).answer).toEqual(absent.answer);
        const on = run(s, { [OPT]: true });
        const fires = on.fires.filter((f) => f.startsWith(OWN));
        expect(fires).toContain(`${OWN}priced_seen`);
        const stood = fires.includes(`${OWN}stood_seen`);
        if (fires.includes(`${OWN}all_in`)) changed++;
        if (stood) expect(on.answer).toEqual(absent.answer);
        else expect(on.answer[0]).toBe('all_in');
        expect(
          run(s, { [OPT]: true, ...Object.fromEntries(FAMILY.map((o) => [o, true])) }).answer
        ).toEqual(on.answer);
        for (const seed of [7, 42])
          expect(run(s, { [OPT]: true }, 'plain', seed).answer).toEqual(
            stood ? run(s, {}, 'plain', seed).answer : on.answer
          );
        if (!stood) {
          const rnd = Math.random;
          Math.random = () => 0.999;
          try {
            expect(run(s, { [OPT]: true }).answer).toEqual(on.answer);
          } finally {
            Math.random = rnd;
          }
        }
        for (const kind of ['satellite', 'unread'] as const) {
          const aside = run(s, { [OPT]: true }, kind);
          expect(aside.answer, `${kind} ${cls}`).toEqual(run(s, {}, kind).answer);
          const mine = aside.fires.filter((f) => f.startsWith(OWN));
          expect(
            mine.filter(
              (f) => f !== `${OWN}satellite_aside_seen` && f !== `${OWN}event_unread_aside_seen`
            )
          ).toEqual([]);
        }
      }
    expect(changed).toBeGreaterThan(3);
  }, 900_000);

  it('costs at most 1.5x the option-off decision (src/testing/relativeCost.ts)', () => {
    const specs = GRID.flatMap((g) => SAMPLE.slice(0, 10).map((c) => spot(...g, comboOf(c))));
    const all = (extra: Record<string, unknown>) => () => specs.forEach((s) => run(s, extra));
    const cost = measureRelativeCost(all({ [OPT]: true }), all({}), {
      warmupRounds: 3,
      rounds: 15,
    });
    // eslint-disable-next-line no-console
    console.log(`ownline31 cost ratio vs off ${cost.ratio.toFixed(3)}`);
    expect(cost.ratio).toBeLessThanOrEqual(1.5);
  }, 600_000);
});

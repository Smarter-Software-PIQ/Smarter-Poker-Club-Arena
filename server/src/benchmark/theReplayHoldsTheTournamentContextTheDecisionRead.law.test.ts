/**
 * LAW: THE REPLAY HOLDS THE TOURNAMENT CONTEXT THE DECISION READ (record field `tc`; 2026-12-25, PLO lead-26 worker
 * tc40). Replay tooling and a record-only field: no Horse decision is touched.
 *
 * A LOCAL ENGINE RUN, said plainly: until an engine release writes `tc`, no production record carries it, so this law
 * plays real HandController hands (PLO4, PLO5, PLO6 and NLH; spins three-handed and heads-up sit and gos with one place
 * paid, a sit-and-go bubble, a multi-table field) and decides every seat with HorseLogic.decide on the same draw seed
 * three ways:
 *   live   the whole tournament projection (what a live decision is handed);
 *   stage  the context a replay built before this field: the stored public stage (counts and flags) and the hand's
 *          blinds (HorseComplaintReplay.stateAt), no payout curve, no stacks, no average stack, no level clock;
 *   tc     the stage context REPLACED by the projection rebuilt from the decision's record
 *          (withRecordedTournamentContext), after the record went through the entry and the JSON a row stores.
 * Held: the tc arm takes the live action at EVERY decision (0 differences), and the stage arm does not (the defect
 * the field removes: docs/horse-root-causes.d/a-replayed-tournament-decision-has-no-payout-curve-or-field-stacks.md,
 * production PLO tournaments before the flop +5.3% +/- 0.9, n 882). The run's own rates are printed; they are of
 * constructed hands, not of production.
 */
import { describe, expect, it } from 'vitest';
import { HandController } from '../engine/HandController.js';
import { HorseLogic, type HorseGameStateV2, type HorseDecideOpts } from '../engine/HorseLogic.js';
import { seedFastRandom } from '../engine/HorseEval.js';
import { HorseMind } from '../engine/HorseMind.js';
import { calculateContestablePot, RANKS, SUITS } from '../engine/PokerEngine.js';
import { holeCardCount, horseVariantRulesFor } from '../engine/VariantRules.js';
import { buildTournamentMState } from '../engine/HorseTournamentPreflop.js';
import { horseDecisionRecordEntry } from '../engine/HorseDecisionRecord.js';
import { horseTournamentContextRecordOf } from '../engine/HorseTournamentContextRecord.js';
import { withRecordedTournamentContext } from './ReplayLiveDecisionInputs.js';
import type { Card, HandEvent, SeatPlayer } from '../types.js';

const OPTS: HorseDecideOpts = { mind: false, telemetry: false, decisionTimeMs: 0 };

interface Field {
  name: string;
  format: 'spin' | 'hu_sng' | 'sng' | 'mtt';
  seats: number;
  playersLeft: number;
  entrants: number;
  payoutPct: number[];
}
const FIELDS: readonly Field[] = [
  { name: 'spin', format: 'spin', seats: 3, playersLeft: 3, entrants: 3, payoutPct: [100] },
  {
    name: 'heads-up sit and go',
    format: 'hu_sng',
    seats: 2,
    playersLeft: 2,
    entrants: 2,
    payoutPct: [100],
  },
  {
    name: 'sit and go bubble',
    format: 'sng',
    seats: 3,
    playersLeft: 3,
    entrants: 6,
    payoutPct: [65, 35],
  },
  {
    name: 'multi-table field',
    format: 'mtt',
    seats: 6,
    playersLeft: 40,
    entrants: 120,
    payoutPct: [30, 20, 14, 10, 8, 6, 5, 4, 3],
  },
];

function random(seed: number): () => number {
  let state = seed >>> 0 || 1;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 0x1_0000_0000;
  };
}
function shuffled(seed: number): Card[] {
  const cards = SUITS.flatMap((suit) => RANKS.map((rank) => ({ rank, suit })));
  const next = random(seed);
  for (let i = cards.length - 1; i > 0; i--) {
    const j = Math.floor(next() * (i + 1));
    [cards[i], cards[j]] = [cards[j], cards[i]];
  }
  return cards;
}

/** The keys of the stored public stage (HorsePublicTournamentStage 'captured'): all a replay had of the context. */
const STAGE_KEYS = [
  'entrants',
  'playersLeft',
  'spotsPaid',
  'seatsPerTable',
  'currentLevel',
  'inMoney',
  'nearBubble',
  'finalTable',
  'handForHand',
  'onBreak',
  'registrationOpen',
  'lateRegistrationOpen',
  'reentryOpen',
  'rebuyOpen',
  'addOnPeriodOpen',
  'isPko',
  'isBounty',
  'isMysteryBounty',
  'mysteryBountyStage',
  'satellite',
  'satelliteSeats',
] as const;
/** The tournament context HorseComplaintReplay.stateAt builds from a captured stage and the hand's blinds. */
function stageContext(
  t: NonNullable<HorseGameStateV2['tournament']>,
  format: string
): Record<string, unknown> {
  return {
    version: 1,
    status: 'captured',
    rules: 'tournament-stage-public-v1',
    ageMs: t.sourceAgeMs,
    format,
    ...Object.fromEntries(STAGE_KEYS.map((k) => [k, (t as Record<string, unknown>)[k] ?? false])),
    currentBigBlind: t.currentBigBlind,
    currentSmallBlind: t.currentSmallBlind,
    currentAnte: t.currentAnte,
    anteType: t.anteType,
    playersAtTable: t.playersAtTable,
  };
}

interface Tally {
  decisions: number;
  preflop: number;
  stageDiffers: number;
  stageDiffersPreflop: number;
  tcDiffers: number;
  exact: number;
}
const same = (a: { action: string; amount?: number }, b: { action: string; amount?: number }) =>
  a.action === b.action && (a.amount ?? null) === (b.amount ?? null);

function play(variant: string, field: Field, hands: number, seed: number): Tally {
  const tally: Tally = {
    decisions: 0,
    preflop: 0,
    stageDiffers: 0,
    stageDiffersPreflop: 0,
    tcDiffers: 0,
    exact: 0,
  };
  const hc = holeCardCount(variant);
  for (let hand = 0; hand < hands; hand++) {
    const handSeed = (seed ^ Math.imul(hand + 1, 2654435761)) >>> 0 || 1;
    const draw = random(handSeed ^ 0x51ed);
    const bigBlind = 200;
    const ante = field.format === 'mtt' ? 25 : 0;
    const players: SeatPlayer[] = Array.from({ length: field.seats }, (_, i) => ({
      seat: i + 1,
      user_id: `seat-user-${i + 1}`,
      username: `Horse ${i + 1}`,
      // 4bb to 40bb, whole chips
      stack: Math.round((4 + draw() * 36) * bigBlind),
      bet: 0,
      totalInvested: 0,
      cards: [],
      is_folded: false,
      is_all_in: false,
      is_sitting_out: false,
    }));
    const remote = Array.from({ length: Math.max(0, field.playersLeft - field.seats) }, () =>
      Math.round((4 + draw() * 56) * bigBlind)
    );
    const dealerSeat = 1 + (hand % field.seats);
    const config = {
      tableId: 'tc40-run',
      handNumber: hand + 1,
      gameVariant: variant,
      isTournament: true,
      smallBlind: bigBlind / 2,
      bigBlind,
      ante,
      rakeConfig: { percent: 0, cap: 0, noFlopNoDrop: true },
    };
    const controller = new HandController(config as never, players, dealerSeat);
    const ordered = shuffled(handSeed);
    const instance = controller.getState().deck as unknown as {
      deal: (n?: number) => Card[];
      dealOne: () => Card;
      remaining: () => number;
      getRemainingCards: () => Card[];
    };
    instance.deal = (n = 1) => ordered.splice(0, n);
    instance.dealOne = () => instance.deal(1)[0];
    instance.remaining = () => ordered.length;
    instance.getRemainingCards = () => ordered.slice();
    let complete = false;
    let runout = false;
    controller.onEvent((event: HandEvent) => {
      if (event.type === 'HAND_COMPLETE') complete = true;
      if (event.type === 'ALL_IN_RUNOUT') runout = true;
    });
    controller.start();
    const feed = Object.fromEntries(players.map((p) => [p.user_id, p.stack]));
    for (let step = 0; step < 200 && !complete; step++) {
      if (runout) {
        runout = false;
        controller.continueRunout();
        continue;
      }
      const state = controller.getState();
      const hero = state.players.find((p) => p.seat === state.currentPlayerSeat);
      if (!hero) break;
      const menu = controller.getAuthoritativeActionState(hero.user_id);
      if (!menu?.canAct) break;
      const stacks = [...Object.values(feed), ...remote].sort((a, b) => b - a);
      const paid = field.payoutPct.length;
      const tournament: NonNullable<HorseGameStateV2['tournament']> = {
        schemaVersion: 1,
        contextStatus: 'complete',
        contextIssues: [],
        sourceAgeMs: 3000 + step,
        tournamentId: 'tc40-run',
        tournamentType: field.format === 'mtt' ? 'MTT' : field.format === 'spin' ? 'SPIN' : 'SNG',
        tournamentStatus: 'RUNNING',
        gameVariant: variant,
        entrants: field.entrants,
        playersLeft: field.playersLeft,
        spotsPaid: paid,
        inMoney: field.playersLeft <= paid,
        nearBubble: field.playersLeft === paid + 1,
        payoutPct: field.payoutPct.slice(),
        stacks,
        // the feed's stacks are those of the hand's start, as a live table's cache holds them
        stackByUser: { ...feed },
        avgStackChips: stacks.reduce((a, b) => a + b, 0) / stacks.length,
        medianStackChips: stacks[Math.floor(stacks.length / 2)],
        currentSmallBlind: bigBlind / 2,
        currentBigBlind: bigBlind,
        currentAnte: ante,
        anteType: ante > 0 ? 'per_player' : 'none',
        playersAtTable: state.players.length,
        seatsPerTable: field.format === 'mtt' ? 6 : field.seats,
        nextSmallBlind: bigBlind,
        nextBigBlind: bigBlind * 2,
        nextAnte: ante * 2,
        nextBlindInMin: 2.5,
        nextBlindMult: 2,
        currentLevel: 6,
        levelDurationMin: 5,
        levelElapsedMin: 2.5,
        prizePoolCents: 90_000,
        bountyPoolCents: 0,
        buyInCents: 30_000,
        startingStackChips: 4000,
        finalTable: field.format === 'mtt' ? false : true,
        satellite: false,
        satelliteSeats: 0,
        isPko: false,
        isBounty: false,
        isMysteryBounty: false,
        mysteryBountyStage: 'none',
        mysteryMeanCents: 0,
        meanBountyCents: 0,
        bountyByUser: {},
        bountyFactor: 0,
        reentryOpen: false,
        rebuyOpen: false,
        addOnPeriodOpen: false,
        reloadsUsed: 0,
        addOnTaken: false,
        rebuyAffordable: false,
        addOnAffordable: false,
        maxReentries: 0,
        maxRebuys: 0,
      };
      tournament.m = buildTournamentMState({
        stackChips: hero.stack,
        smallBlind: bigBlind / 2,
        bigBlind,
        ante,
        anteType: tournament.anteType!,
        playersAtTable: state.players.length,
        nextSmallBlind: bigBlind,
        nextBigBlind: bigBlind * 2,
        nextAnte: ante * 2,
        minutesToNextLevel: 2.5,
        opponentStacks: state.players
          .filter((p) => p.user_id !== hero.user_id)
          .map((p) => ({ userId: p.user_id, stackChips: p.stack })),
      });
      const gs: HorseGameStateV2 = {
        players: state.players.map((p) => (p.user_id === hero.user_id ? p : { ...p, cards: [] })),
        communityCards: state.communityCards,
        pot: state.pot,
        currentBet: state.currentBet,
        stage: state.stage,
        minRaise: state.minRaise,
        lastRaise: state.lastRaise,
        dealerSeat: state.dealerSeat,
        stateSchemaVersion: 1,
        heroSeat: hero.seat,
        currentPlayerSeat: hero.seat,
        gameMode: 'tournament',
        format: field.format,
        gameVariant: variant,
        bigBlind,
        ante,
        boardCount: 1,
        legalActions: menu.legalActions,
        toCall: menu.toCall,
        minRaiseTo: menu.minRaiseTo,
        maxRaiseTo: menu.maxRaiseTo,
        bettingStructure: menu.structure,
        pots: controller.computeLivePots(),
        contestablePot: calculateContestablePot(state.players, hero.user_id, menu.toCall),
        variantRules: horseVariantRulesFor(variant),
        rakeConfig: config.rakeConfig,
        tournament,
        actionHistory: state.actionHistory.map((a, i) => ({
          ...a,
          timestamp: hand * 1000 + i + 1,
        })),
      } as HorseGameStateV2;
      const stageGs = {
        ...gs,
        tournament: stageContext(tournament, field.format),
      } as unknown as HorseGameStateV2;
      // the record as a row stores it: record -> entry -> JSON -> back
      const entry = horseDecisionRecordEntry(
        { r: 'reference' },
        {
          seat: hero.seat,
          actionOrdinal: step,
          executed: 'fold',
          tournamentContext: horseTournamentContextRecordOf(gs, hero.user_id),
        }
      )!;
      const record = JSON.parse(JSON.stringify(entry)) as { tc?: unknown };
      const pinned = withRecordedTournamentContext({ hero, gs: stageGs }, record, 'tc40-run');
      if (pinned.context === 'recorded') tally.exact += 1;
      const decideSeed = (handSeed ^ Math.imul(step + 1, 1009) ^ hero.seat) >>> 0 || 1;
      const decide = (state_: HorseGameStateV2) => {
        seedFastRandom(decideSeed);
        HorseMind.reset();
        return HorseLogic.decide(hero, state_, 'balanced', {}, OPTS);
      };
      const live = decide(gs);
      const stage = decide(stageGs);
      const tc = decide(pinned.st.gs as HorseGameStateV2);
      tally.decisions += 1;
      const pre = state.stage === 'preflop';
      if (pre) tally.preflop += 1;
      if (!same(stage, live)) {
        tally.stageDiffers += 1;
        if (pre) tally.stageDiffersPreflop += 1;
      }
      if (!same(tc, live)) tally.tcDiffers += 1;
      if (
        !menu.legalActions.includes(live.action) ||
        !controller.performAction(hero.seat, live.action, live.amount)
      )
        break;
    }
    void hc;
  }
  return tally;
}

describe('the replay holds the tournament context the decision read (tc)', () => {
  const HANDS = 40;
  const runs: Array<{ variant: string; field: Field; tally: Tally }> = [];
  it.each(['plo4', 'plo5', 'plo6', 'nlh'])(
    'a local engine run of %s: on the recorded context the replay takes the live action at every decision',
    (variant) => {
      for (const field of FIELDS) {
        const tally = play(variant, field, HANDS, 4_025_061);
        runs.push({ variant, field, tally });
        expect(tally.decisions).toBeGreaterThan(HANDS);
        // every record rebuilt its projection exactly, and the decision on it is the live one
        expect(tally.exact).toBe(tally.decisions);
        expect(tally.tcDiffers).toBe(0);
      }
    },
    120_000
  );

  it('the context a replay built before the field (the stored stage) does not take the live action; the run says how often', () => {
    const sum = (pick: (r: (typeof runs)[number]) => boolean) =>
      runs.filter(pick).reduce(
        (a, r) => ({
          decisions: a.decisions + r.tally.decisions,
          preflop: a.preflop + r.tally.preflop,
          stageDiffers: a.stageDiffers + r.tally.stageDiffers,
          stageDiffersPreflop: a.stageDiffersPreflop + r.tally.stageDiffersPreflop,
        }),
        { decisions: 0, preflop: 0, stageDiffers: 0, stageDiffersPreflop: 0 }
      );
    const lines: string[] = [];
    for (const r of runs)
      lines.push(
        `${r.variant} ${r.field.name}: stage-only context differs from live on ${r.tally.stageDiffersPreflop} of ${r.tally.preflop} decisions before the flop, ${r.tally.stageDiffers} of ${r.tally.decisions} in all; recorded context 0 of ${r.tally.decisions}`
      );
    const omaha = sum((r) => r.variant !== 'nlh');
    lines.push(
      `Omaha, all formats: stage-only ${omaha.stageDiffersPreflop} of ${omaha.preflop} before the flop (${((100 * omaha.stageDiffersPreflop) / omaha.preflop).toFixed(1)}%), ${omaha.stageDiffers} of ${omaha.decisions} in all; recorded context 0`
    );
    console.log(`LOCAL ENGINE RUN (constructed hands, not production):\n${lines.join('\n')}`);
    // the defect the field removes exists in this run: without the record the replayed decision differs before the flop
    expect(omaha.stageDiffersPreflop).toBeGreaterThan(0);
    // and it is the context, not noise: the same draws on the recorded context differ nowhere (asserted per run above)
  });
});

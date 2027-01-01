/** The spots and the bettor's record of the two laws of holdemTournamentPostflopAllInPriceKeepsTheOpponentReadCall (gate3). */
import { HorseLogic } from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import { seedFastRandom } from './HorseEval.js';
import { drainFires, enableBrainTelemetry, withDecisionFireScope } from './BrainTelemetry.js';
import { horsePhase6AttributionMismatch } from './HorsePhase6Attribution.js';
import { horseDecisionReceiptRefusal } from './horseDecision/responseValidation.js';
import { raiser } from './maniacReadGrid.test-support.js';
import {
  BASE_DECISION_TIME_MS,
  BASE_MODS,
  BASE_STYLE,
  buildSpot,
  type Act,
} from './AHoldemTournamentAllInCallIsPriced.fixtures.js';

export const OPTION = 'holdemTournamentPostflopAllInPriceKeepsTheOpponentReadCall';
export const LIVE = { holdemTournamentAllInCallIsPriced: true, holdemManiacSampleGate: true };
const BETTOR = '00000000-0000-4000-8066-000000000002';

/** Heads-up: the Horse opens, is called, and faces the bettor's whole stack on the flop or, after two checks, the turn. */
export function spot(street: 'flop' | 'turn', board: string, heroCards: string, stackBB: number) {
  const jam: readonly Act[] = [[2, 'all_in', 0]];
  const checked: readonly Act[] = [
    [2, 'check', 0],
    [1, 'check', 0],
  ];
  const built = buildSpot({
    bb: 100,
    seats: [1, 2],
    dealer: 1,
    hero: 1,
    heroCards,
    stacks: { 1: stackBB * 100, 2: stackBB * 100 },
    board: street === 'flop' ? board.slice(0, 6) : board,
    streets: {
      preflop: [
        [1, 'raise', 220],
        [2, 'call', 220],
      ],
      ...(street === 'flop' ? { flop: jam } : { flop: checked, turn: jam }),
    },
    playersLeft: 2,
    spotsPaid: 1,
  });
  // the fixture's stale provenance would refuse every decision of a rebuilt spot (as in the receipt law)
  delete (built.gs.tournament as unknown as Record<string, unknown>).contextProvenance;
  for (const a of (built.gs.actionHistory ?? []) as unknown as Array<Record<string, unknown>>)
    a.isFullRaise = a.action === 'raise' || a.action === 'all_in';
  return built;
}
export type Spot = ReturnType<typeof spot>;

/** His record: `share` of 20 checked-to chances bet, rarely folding; null = nothing on record. */
export function know(share: number | null): void {
  HorseMind.reset();
  if (share === null) return;
  const counters = raiser({
    hands: 30,
    pfr: 0.8,
    rfi: 0.8,
    rfiShare: 0.5,
    threeBetOpp: 8,
    threeBet: 6,
  });
  Object.assign(counters, {
    betCheckedToOpp: 20,
    betCheckedTo: 20 * share,
    fBetCheckedToOpp: 10,
    fBetCheckedTo: 10 * share,
    foldToBetOpp: 6,
    foldToBet: 1,
  });
  HorseMind.importDurableOpponentProfiles([
    {
      user_id: BETTOR,
      variant: 'nlh',
      mode: 'tournament',
      size: 'hu',
      observed_hands: 40,
      initialized: true,
      public_memory_domain: { version: 1, speed: 'table', ante: 'none' },
      counters,
    } as never,
  ]);
}

export function ask(s: Spot, share: number | null, opts: Record<string, unknown>) {
  know(share);
  seedFastRandom(1);
  enableBrainTelemetry();
  drainFires();
  const all = { decisionTimeMs: BASE_DECISION_TIME_MS, telemetry: true, ...LIVE, ...opts };
  const d = withDecisionFireScope(() =>
    HorseLogic.decide(
      structuredClone(s.player),
      structuredClone(s.gs),
      BASE_STYLE as never,
      BASE_MODS as never,
      all as never
    )
  ).value;
  const fires: Record<string, number> = Object.fromEntries(
    drainFires().map((r) => [r.feature, r.fires])
  );
  HorseMind.setDecisionScope(null);
  // THE RECEIPT GATE: what the worker asks of a decision before it is dealt (a refused one is not played as decided).
  const refused =
    horsePhase6AttributionMismatch(d, { player: s.player, gameState: s.gs, opts: all } as never) ||
    horseDecisionReceiptRefusal(d, 'nlh', { player: s.player, gameState: s.gs } as never) ||
    null;
  return { action: d.action as string, fires, refused };
}

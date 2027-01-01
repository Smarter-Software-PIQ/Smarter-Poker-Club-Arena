/** The spot and the bettor's record of the two laws of the small-bet bluff raise (blockraise28, 2026-12-28). */
import { HorseLogic } from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import { seedFastRandom } from './HorseEval.js';
import { drainFires, enableBrainTelemetry, withDecisionFireScope } from './BrainTelemetry.js';
import { horseDecisionReceiptRefusal } from './horseDecision/responseValidation.js';
import { raiser } from './maniacReadGrid.test-support.js';
import {
  BASE_DECISION_TIME_MS,
  BASE_MODS,
  BASE_STYLE,
  buildSpot,
  type Act,
} from './AHoldemTournamentAllInCallIsPriced.fixtures.js';

export const TOURNAMENT = 'holdemTournamentSmallBetBluffRaiseIsPriced';
export const CASH = 'holdemCashSmallBetBluffRaiseIsPriced';
export const BETTOR = '00000000-0000-4000-8066-000000000002';

/** The Horse opened on the button and was called; the flop checked through; the big blind bets `bet` into 500. */
export function spot(
  o: {
    cards?: string;
    board?: string;
    bet?: number;
    stackBB?: number;
    hero?: 1 | 2;
    jam?: boolean;
  } = {}
) {
  const { cards = '7c6d', board = 'KhQh2c3d', bet = 150, stackBB = 100, hero = 1 } = o;
  const first: Act = o.jam ? [2, 'all_in', 0] : [2, 'bet', bet];
  const turn: readonly Act[] =
    hero === 1
      ? [first]
      : [
          [2, 'check', 0],
          [1, 'bet', bet],
        ];
  const built = buildSpot({
    bb: 100,
    seats: [1, 2],
    dealer: 1,
    hero,
    heroCards: cards,
    stacks: { 1: stackBB * 100, 2: stackBB * 100 },
    board,
    streets: {
      preflop: [
        [1, 'raise', 250],
        [2, 'call', 250],
      ],
      flop: [
        [2, 'check', 0],
        [1, 'check', 0],
      ],
      turn,
    },
    playersLeft: 2,
    spotsPaid: 1,
  });
  delete (built.gs.tournament as unknown as Record<string, unknown>).contextProvenance;
  for (const a of (built.gs.actionHistory ?? []) as unknown as Array<Record<string, unknown>>)
    a.isFullRaise = a.action === 'raise' || a.action === 'all_in';
  return built;
}
export type Spot = ReturnType<typeof spot>;

/** The same spot in a cash game. */
export function toCash(s: Spot): Spot {
  const c = structuredClone(s);
  const gs = c.gs as unknown as Record<string, unknown>;
  delete gs.tournament;
  gs.gameMode = 'cash';
  gs.format = 'cash';
  return c;
}

/** His record of a player who raises most hands and re-raises most raises. */
export function knowManiac(): void {
  HorseMind.importDurableOpponentProfiles([
    {
      user_id: BETTOR,
      variant: 'nlh',
      mode: 'tournament',
      size: 'hu',
      observed_hands: 60,
      initialized: true,
      public_memory_domain: { version: 1, speed: 'table', ante: 'none' },
      counters: raiser({
        hands: 60,
        pfr: 0.95,
        rfi: 0.95,
        rfiShare: 0.5,
        threeBetOpp: 20,
        threeBet: 18,
      }),
    } as never,
  ]);
}

/** One decision; `know` puts what the Horse holds on the bettor in place first. */
export function ask(s: Spot, opts: Record<string, unknown>, know: () => void = () => {}) {
  HorseMind.reset();
  know();
  seedFastRandom(1);
  enableBrainTelemetry();
  drainFires();
  const all = { decisionTimeMs: BASE_DECISION_TIME_MS, telemetry: true, ...opts };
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
  const refused =
    horseDecisionReceiptRefusal(d, 'nlh', { player: s.player, gameState: s.gs } as never) || null;
  return { action: d.action as string, amount: d.amount, decision: d, fires, refused };
}

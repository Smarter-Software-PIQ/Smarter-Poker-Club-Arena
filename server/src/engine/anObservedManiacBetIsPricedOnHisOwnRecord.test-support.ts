/**
 * Test support for omahaObservedManiacBetIsPricedOnHisOwnRecord: a heads-up PLO5 cash river spot against a bettor
 * (HorseBettorRecord.test-support bettorSpot), the bettor's opponent memory as an observed maniac raiser on his own
 * record, and his lifetime HUD packet. No production code imports this file.
 */
import { drainFires } from './BrainTelemetry.js';
import { seedFastRandom } from './HorseEval.js';
import { HorseLogic } from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import { EXPLOIT_COUNTER_FIELDS } from './HorseOpponentExploit.js';
import { bettorSpot } from './HorseBettorRecord.test-support.js';
/** The HUD install the tests hand in (only a test file may import the opponent HUD modules:
 *  TheLifetimeHudConsumerIsTheOnlyDecisionReader). */
export interface HudApi {
  install: (packet: unknown) => void;
  clear: () => void;
  packetVersion: unknown;
  profileVersion: unknown;
}
let hudApi: HudApi | null = null;
export function useHud(api: HudApi): void {
  hudApi = api;
}
const hud = (): HudApi => {
  if (!hudApi) throw new Error('useHud(...) first');
  return hudApi;
};

export const MANIAC = '10000000-0000-4000-8000-0000000000a1';
export const BASE = {
  omahaFacingBetEv: true,
  omahaFacingBetPriorIsPeopleMeasured: true,
  mind: true,
  telemetry: true,
};
export const ON = { ...BASE, omahaObservedManiacBetIsPricedOnHisOwnRecord: true };

/** His opponent memory: 200 hands at 92% VPIP and 65% preflop raise (an observed maniac raiser), or none. */
export function installMemory(villain: string, maniac: boolean): void {
  HorseMind.reset();
  if (!maniac) return;
  const seen: Record<string, number> = {
    hands: 200,
    vpip: 184,
    pfr: 130,
    rfi: 100,
    rfiOpp: 110,
    threeBet: 30,
    threeBetOpp: 70,
    foldTo3Bet: 2,
    foldTo3BetOpp: 20,
    betCheckedTo: 35,
    betCheckedToOpp: 100,
    foldToBet: 20,
    foldToBetOpp: 60,
    riverCall: 8,
    riverCallOpp: 20,
  };
  const counters = Object.fromEntries(EXPLOIT_COUNTER_FIELDS.map((f) => [f, seen[f] ?? 0]));
  HorseMind.importDurableOpponentProfiles(
    (['hu', 'short', 'full'] as const).map(
      (size) =>
        ({
          user_id: villain,
          variant: 'plo5',
          mode: 'cash',
          size,
          observed_hands: 200,
          initialized: true,
          public_memory_domain: { version: 1, speed: 'table', ante: 'none' },
          counters,
        }) as never
    )
  );
}

export interface HudRecord {
  hands: number;
  /** river first wager with the street unopened: opportunities, bets (HUD r.betCk) */
  riverBet: [number, number];
  /** shown river wagers, and those a straight or better (HUD sd.strong.r) */
  riverShown: [number, number];
  /** flop continuation bets: opportunities, bets (HUD f.cbet) */
  flopCbet: [number, number];
}
export const BLUFFER: HudRecord = {
  hands: 300,
  riverBet: [120, 114],
  riverShown: [30, 2],
  flopCbet: [100, 92],
};
export const VALUE_BETTOR: HudRecord = {
  hands: 300,
  riverBet: [120, 18],
  riverShown: [30, 29],
  flopCbet: [100, 30],
};

export function hudPacketOf(villain: string, r: HudRecord | null): unknown {
  return {
    v: hud().packetVersion,
    family: 'plo5',
    pv: hud().profileVersion,
    pri: {},
    opp: r
      ? {
          [villain]: {
            hands: r.hands,
            eff: { 'r.betCk': r.riverBet, 'sd.strong.r': r.riverShown, 'f.cbet': r.flopCbet },
            rc: {},
          },
        }
      : {},
  };
}

export interface Decided {
  actions: string[];
  fires: string[];
  text: string[];
}
const TIMING = new Set(['latencyMs', 'elapsedMs', 'simulationMs', 'policyMs']);

/** Decide the spot on three seeds with the bettor's memory and HUD packet installed. */
export function decideSpot(
  hole: string,
  bet: number,
  opts: Record<string, unknown>,
  setup: {
    maniac: boolean;
    hud: HudRecord | null;
    raise?: boolean;
    villain?: string;
    villainIsHorse?: boolean;
    humanUserIds?: string[];
  }
): Decided {
  const villain = setup.villain ?? MANIAC;
  const s = bettorSpot('plo5', hole, bet, {
    raise: setup.raise === true,
    villain,
    villainIsHorse: setup.villainIsHorse === true,
    humanUserIds: setup.humanUserIds ?? [],
  });
  const out: Decided = { actions: [], fires: [], text: [] };
  for (let seed = 1; seed <= 3; seed++) {
    seedFastRandom(seed * 7919 + 21);
    installMemory(villain, setup.maniac);
    drainFires();
    hud().install(hudPacketOf(villain, setup.hud));
    let d;
    try {
      d = HorseLogic.decide(s.hero, s.gs as never, 'balanced', {}, opts as never);
    } finally {
      hud().clear();
    }
    const fires = drainFires()
      .filter((f) => /omaha_(observed_maniac|people_prior|facing_bet_ev)/.test(f.feature))
      .map((f) => `${f.feature}:${f.fires}`)
      .sort();
    out.actions.push(d.action);
    for (const f of fires)
      if (!out.fires.includes(f.split(':')[0]!)) out.fires.push(f.split(':')[0]!);
    out.text.push(
      JSON.stringify([d, fires], (k, v) => (TIMING.has(k) ? 0 : v))
        .split(villain)
        .join('V')
        .split(`v-${villain.slice(-4)}`)
        .join('v')
    );
  }
  return out;
}

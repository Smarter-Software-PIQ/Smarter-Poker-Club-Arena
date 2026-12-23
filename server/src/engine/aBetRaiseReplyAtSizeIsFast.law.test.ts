/**
 * LAW: THE REPLY TO A RAISE, READ AT THE BET'S OWN SIZE, IS CHEAP (PLO/NLH Strategy lane lead-25 worker smallbet27
 * 2026-12-23, omahaBetRaiseReplyReadsRateAtBetSize). It runs only on a heads-up flop fold facing a raise of the
 * Horse's own first wager of under 75% of the pot: two record reads, and one street verdict only when the record is above the population
 * rate. Measured on the real decisions of the fixture, the engine's own decide, on against off, telemetry off and on,
 * with the record that makes it price every time (src/testing/relativeCost.ts): on costs at most RATIO times off.
 */
import { describe, expect, it } from 'vitest';
import { measureRelativeCost } from '../testing/relativeCost.js';
import { flopCapDecide } from './HorseOmahaFlopPressureCap.test-support.js';
import {
  loadRaisedOwnBetNodes,
  type RaisedOwnBetNode,
} from './HorseOmahaRaisedOwnBetRecord.test-support.js';
import { HUD_PACKET_VERSION, installDecisionHud } from './opponentHud/OpponentHud.js';
import { HUD_PROFILE_VERSION } from './opponentHud/OpponentHudProfile.js';

const RATIO = 3;
const OPTION = 'omahaBetRaiseReplyReadsRateAtBetSize';
const packet = (n: RaisedOwnBetNode) => ({
  v: HUD_PACKET_VERSION,
  family: (n.player.cards ?? []).length === 5 ? 'plo5' : 'plo4',
  pv: HUD_PROFILE_VERSION,
  pri: {
    'f.rBet.s': [0.12, 253.82],
    't.rBet.s': [0.108, 400],
    'f.rBet.m': [0.1, 370.14],
    't.rBet.m': [0.1, 400],
  },
  opp: {
    [n.gs.players.find((p) => p.seat === n.raiserSeat)?.user_id ?? 'none']: {
      hands: 1,
      eff: {
        'f.rBet.s': [2000, 600],
        't.rBet.s': [2000, 600],
        'f.rBet.m': [2000, 600],
        't.rBet.m': [2000, 600],
      },
      rc: {},
    },
  },
});
const decide = (n: RaisedOwnBetNode, opts: Record<string, unknown>, telemetry: boolean) => {
  installDecisionHud(packet(n));
  try {
    return flopCapDecide(n.player, n.gs, { ...n.opts, ...opts }, 1, telemetry);
  } finally {
    installDecisionHud(null);
  }
};

describe('LAW: the reply to a raise read at the bet own size is cheap where it applies', () => {
  const nodes = loadRaisedOwnBetNodes().filter((n) => n.gs.stage === 'flop');
  it('the measured decisions are its spots', () => {
    expect(nodes.length).toBeGreaterThanOrEqual(30);
  });
  for (const telemetry of [false, true])
    it(`its decisions, telemetry ${telemetry ? 'on' : 'off'}: on costs a bounded multiple of off`, () => {
      const cost = measureRelativeCost(
        () => {
          for (const n of nodes) decide(n, { [OPTION]: true }, telemetry);
        },
        () => {
          for (const n of nodes) decide(n, {}, telemetry);
        },
        { warmupRounds: 1, rounds: 3 }
      );
      console.info(
        `[bet raise reply at size telemetry ${telemetry ? 'on' : 'off'}] ${nodes.length} decisions: on ${(cost.subjectMs / nodes.length).toFixed(2)} ms, off ${(cost.referenceMs / nodes.length).toFixed(2)} ms, ratio ${cost.ratio.toFixed(2)}`
      );
      expect(cost.ratio).toBeLessThan(RATIO);
    }, 300_000);
});

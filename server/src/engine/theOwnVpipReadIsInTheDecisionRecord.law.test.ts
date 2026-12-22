/**
 * LAW: the Horse's own judged VPIP that a floored decision reads is in its decision record, and the replay pins it
 * (inputs24, 2026-12-21).
 *
 * Why: at a VPIP-floor table the decision reads the Horse's own judged VPIP (gameState.ownVpip; in a Lightning pool
 * gameState.lightningVpipFloor) and the stored public node leaves it out on purpose (hand_history is readable by every
 * player dealt in: HorsePublicActionNode.withHorseVpipInputs). The replay therefore never had it and decided every
 * floored node "on the prior": Dec 21 01:01Z-15:30Z, 224 of 823 PLO cash preflop decisions with a person took an action
 * the replay never drew in 15 seeds, all calls at floored tables (excess disagreement 27% against 0.2% for NLH preflop).
 * The decision record is service-role only, so the figure is kept there (`ov`), record only, and the replay pins it.
 *   A  horseDecisionOwnVpipOf reads both forms from the game state the decision got; nothing without a floor
 *   B  the entry keeps a clean `ov` and refuses a malformed one; the inverse gives the game state back
 *   C  record only: read after the decision key is built, never named by the brain, its memory or the protocol
 *   D  the public node still never stores it (the privacy rule stands); the replay pins it from the record
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  horseDecisionOwnVpipGameState,
  horseDecisionOwnVpipOf,
  horseDecisionRecordEntry,
} from './HorseDecisionRecord.js';
import { withHorseVpipInputs } from './HorsePublicActionNode.js';

const read = (rel: string) => readFileSync(resolve(__dirname, '..', rel), 'utf8');
const node = { seat: 2, actionOrdinal: 5, executed: 'call' };

describe('the own judged VPIP is in the decision record', () => {
  it('A: both forms, and nothing without a floor', () => {
    expect(horseDecisionOwnVpipOf({ vpipFloor: 40, ownVpip: { hands: 10, vpip: 30 } })).toEqual({
      h: 10,
      v: 30,
    });
    expect(horseDecisionOwnVpipOf({ vpipFloor: 40, ownVpip: { hands: 2, vpip: null } })).toEqual({
      h: 2,
      v: null,
    });
    expect(
      horseDecisionOwnVpipOf({ vpipFloor: 0, ownVpip: { hands: 10, vpip: 30 } })
    ).toBeUndefined();
    expect(horseDecisionOwnVpipOf({ vpipFloor: 40 })).toBeUndefined();
    expect(
      horseDecisionOwnVpipOf({
        lightningVpipFloor: {
          floor: 25,
          windowHands: 10,
          own: { hands: 9, vpipHands: 1, leavingEntered: true, fromFirstHand: false },
        },
      })
    ).toEqual({ f: 25, w: 10, h: 9, vh: 1, le: 1 });
    expect(horseDecisionOwnVpipOf(null)).toBeUndefined();
  });

  it('B: the entry keeps a clean ov, refuses a malformed one, and the inverse is the game state', () => {
    expect(
      horseDecisionRecordEntry({ r: 'reference' }, { ...node, ownVpip: { h: 10, v: 30 } })?.ov
    ).toEqual({
      h: 10,
      v: 30,
    });
    for (const bad of [
      { h: -1, v: 30 },
      { h: 10, v: 130 },
      { f: 25, w: 10, h: 3, vh: 4 },
      [10, 30],
      'x',
    ])
      expect(
        horseDecisionRecordEntry({ r: 'reference' }, { ...node, ownVpip: bad })
      ).not.toHaveProperty('ov');
    expect(horseDecisionOwnVpipGameState({ h: 10, v: 30 })).toEqual({
      ownVpip: { hands: 10, vpip: 30 },
    });
    expect(horseDecisionOwnVpipGameState({ f: 25, w: 10, h: 9, vh: 1, ff: 1 })).toEqual({
      lightningVpipFloor: {
        floor: 25,
        windowHands: 10,
        own: { hands: 9, vpipHands: 1, fromFirstHand: true },
      },
    });
    expect(horseDecisionOwnVpipGameState(undefined)).toBeNull();
    // round trip through the record: the state a replay pins is the state the decision read
    const gs = { vpipFloor: 40, ownVpip: { hands: 10, vpip: 33.333 } };
    expect(horseDecisionOwnVpipGameState(horseDecisionOwnVpipOf(gs))).toEqual({
      ownVpip: gs.ownVpip,
    });
  });

  it('C: record only: read after the key is built; the brain, its memory and the protocol never name it', () => {
    const turns = read('engine/ServerTableEngineTurns.ts');
    const key = turns.indexOf(
      'decisionSnapshot.decisionKey = buildHorseDecisionKey(decisionSnapshot);'
    );
    const own = turns.indexOf('pendingOwnVpip = horseDecisionOwnVpipOf(gameState);');
    expect(key).toBeGreaterThan(0);
    expect(own).toBeGreaterThan(key);
    expect(turns).toContain('ownVpip: pendingOwnVpip,');
    const lightning = read('lightning/LightningHorse.ts');
    expect(
      lightning.indexOf('const ownVpip = horseDecisionOwnVpipOf(snapshot.gameState);')
    ).toBeGreaterThan(lightning.indexOf('const snapshot = buildLightningHorseSnapshot(turn);'));
    expect(read('lightning/LightningHandHost.ts').split('decision.ownVpip').length - 1).toBe(2);
    for (const f of [
      'engine/HorseLogic.ts',
      'engine/HorseMind.ts',
      'engine/horseDecision/protocol.ts',
    ])
      expect(read(f), f).not.toMatch(/horseDecisionOwnVpip|pendingOwnVpip/);
  });

  it('D: the public node never stores it; the replay pins it from the record', () => {
    const stored = withHorseVpipInputs({ status: 'captured', version: 1 } as never, {
      vpipFloor: 40,
      vpipWindowHands: 10,
      ownVpip: { hands: 10, vpip: 30 },
    }) as Record<string, unknown>;
    expect(stored.vpipFloor).toBe(40);
    expect(stored).not.toHaveProperty('ownVpip');
    const replay = read('benchmark/MemoryOnRealNodeReplay.ts');
    expect(replay).toContain('horseDecisionOwnVpipGameState(n.record.ov)');
  });
});

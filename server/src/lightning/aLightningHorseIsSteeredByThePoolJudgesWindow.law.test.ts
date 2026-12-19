/**
 * A LIGHTNING HORSE IS STEERED BY THE WINDOW IT IS JUDGED BY (2026-12-18).
 *
 * Owner 2026-11-18: "yes if a game requires a vpip horses must always follow".
 *
 * WHY IT BROKE. The Horse's floor input (LightningHorseVpipLedger,
 * 2026-11-18/19) was written while no pool judge existed and said so: "When a
 * pool judge is built, this file is replaced by a read of that judge ... the
 * line must then follow the judge's mode". The judge came four days later
 * (#11766: 25% over a rolling 30 eligible hands, 10 grace) and the input kept
 * the table's ten-hand window (vpip_window 10 on both ruled games). A Horse
 * steered over ten hands is evicted over thirty. Production 2026-12-18 4:10-
 * 6:25 PM CST (refill lane, read-only): ~90% of pool departures were VPIP
 * evictions (PLO4 140 of 153, NLH 62 of 71); median PLO sitting 11 minutes.
 *
 * THE LAW. Whenever the judge runs a pool, the Horse's floor input carries the
 * judge's own floor and window, resolved by the judge's own reader
 * (resolveLightningPoolVpipPolicy), so the two cannot drift apart again.
 */
import { describe, expect, it, vi } from 'vitest';
vi.mock('../services/supabase/client.js', () => ({
  supabase: {
    from: vi.fn(() => {
      throw Error('Unexpected database access');
    }),
    rpc: vi.fn(() => {
      throw Error('Unexpected database RPC');
    }),
  },
}));
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { LightningHandHost } from './LightningHandHost.js';
import { lightningHorseVpipFloorInput } from './LightningHorseVpipLedger.js';
import {
  LIGHTNING_POOL_VPIP_DEFAULT_WINDOW_HANDS,
  resolveLightningPoolVpipPolicy,
} from './LightningPoolVpipJudge.js';

/** The host rules both ruled prime-time games carry today (production read 2026-12-18). */
const RULES = {
  nit_game: true,
  maintain_percent_min: 25,
  maintain_hands: 10,
  ruleset_snapshot: { vpip_window: 10 },
};

function hostWith(deps: Record<string, unknown>) {
  const host: any = Object.create(LightningHandHost.prototype);
  host.rules = RULES;
  host.deps = deps;
  host.participants = new Map([
    ['horse', { playerId: 'horse', isHorse: true, poolSessionId: 'sit' }],
  ]);
  const asked: number[] = [];
  host.deps.horseVpipLedger = {
    readWindow: (_s: string, hands: number) => {
      asked.push(hands);
      return { hands, vpipHands: 6, leavingEntered: false, fromFirstHand: true };
    },
  };
  return { host, asked };
}

describe('a Lightning Horse is steered by the window it is judged by', () => {
  it('the judge holds this pool to 25% over 30 hands', () => {
    expect(resolveLightningPoolVpipPolicy(RULES)).toMatchObject({
      floorPct: 25,
      windowHands: LIGHTNING_POOL_VPIP_DEFAULT_WINDOW_HANDS,
    });
    expect(LIGHTNING_POOL_VPIP_DEFAULT_WINDOW_HANDS).toBe(30);
  });

  it('the host hands the Horse the judge window, not the table ten', () => {
    const { host, asked } = hostWith({});
    const input = host.horseVpipFloorFor('horse');
    expect(input).toMatchObject({ floor: 25, windowHands: 30 });
    expect(asked).toEqual([29]);
  });

  it('with the judge switched off for the pool, the table window stands', () => {
    const { host, asked } = hostWith({ vpipJudge: null });
    expect(host.horseVpipFloorFor('horse')).toMatchObject({ floor: 25, windowHands: 10 });
    expect(asked).toEqual([9]);
  });

  it('the pure input follows whatever contract it is given', () => {
    const own = (hands: number) => ({
      hands,
      vpipHands: 0,
      leavingEntered: false,
      fromFirstHand: true,
    });
    expect(
      lightningHorseVpipFloorInput(RULES, own, { floorPct: 30, windowHands: 40 })
    ).toMatchObject({
      floor: 30,
      windowHands: 40,
    });
    expect(lightningHorseVpipFloorInput(RULES, own)).toMatchObject({ floor: 25, windowHands: 10 });
  });

  it('steering and eviction read the same resolver', () => {
    const src = readFileSync(
      fileURLToPath(new URL('./LightningHandHost.ts', import.meta.url)),
      'utf8'
    );
    const steer = src.slice(
      src.indexOf('private horseVpipFloorFor('),
      src.indexOf('private recordVpipHand(')
    );
    const judge = src.slice(
      src.indexOf('private async evaluatePoolVpipFloor('),
      src.indexOf('private releaseAtHandEnd(')
    );
    expect(steer).toContain('resolveLightningPoolVpipPolicy(this.rules)');
    expect(judge).toContain('resolveLightningPoolVpipPolicy(this.rules)');
  });
});

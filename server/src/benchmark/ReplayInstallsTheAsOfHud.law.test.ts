/**
 * LAW: the memory-on real-node replay decides with the as-of lifetime HUD packet when asked (PLO lead-16 worker
 * hud-decides, 2026-12-08; docs/horse-root-causes.d/a-grading-replay-installed-no-lifetime-hud-packet.md).
 *
 * Production attaches to every PLO decision a packet of each live opponent's lifetime public profile, and the options
 * that read a player's own record (omahaOpponentLifetimeHudDecides and its kind) decide from it. The repository's
 * replay (MemoryOnRealNodeReplay / horse-memory-replay.ts) installed no packet, so such an option was graded reading
 * nothing about the player. Pinned here: with `memory.hud` the option finds the player's lifetime counters at the real
 * node (its receipt fires) and the packet holds only hands that ended before the decision; without it, nothing is
 * installed and the output says so; the packet never outlives the replay.
 */
import { afterEach, describe, expect, it } from 'vitest';
import FIXTURE from '../engine/horseComplaints/plo5-set-raises-a-pot-turn-lead-on-the-straight-card.fixture.json';
import type { ComplaintAction, ExtractedHand } from '../engine/HorseComplaintReplay.js';
import { HorseMind } from '../engine/HorseMind.js';
import { OpponentHudAsOf } from '../engine/opponentHud/OpponentHudAsOf.js';
import { decisionHudFamily } from '../engine/opponentHud/OpponentHud.js';
import { simulatedHandToHistoryRow, type SimulatedHand } from './HudHistoryRows.js';
import { AsOfOpponentMemory } from './ReplayOpponentMemory.js';
import {
  AsOfBetRead,
  hudPacketAsOf,
  replayJob,
  type ReplayLine,
} from './MemoryOnRealNodeReplay.js';

const FX = FIXTURE as unknown as {
  variant: string;
  hole: Record<string, ExtractedHand['horseHoleCards'][string]>;
  actions: ComplaintAction[];
};
const T = Date.parse('2026-12-01T12:00:00Z');
const ids = ['', 'h1', 'h2', 'h3', 'h4', 'h5', 'person-6'];
// The Horse in seat 4 decides at ord 19 (turn, facing person-6's pot-sized lead); seats 1 and 3 folded at 17 and 18.
const extracted: ExtractedHand = {
  handId: '00000000-0000-4000-8000-000000000999',
  variant: FX.variant,
  bigBlind: 2,
  smallBlind: 1,
  players: [1, 2, 3, 4, 5, 6].map((seat) => ({ seat, userId: ids[seat]!, isHorse: seat !== 6 })),
  horseHoleCards: { h4: FX.hole['4']! },
  actions: FX.actions.map(
    (a) => ({ ...a, userId: ids[a.seat], timestamp: T + a.ord }) as ComplaintAction
  ),
};
const NODE = { seat: 4, street: 'turn', ord: 19 };

/** person-6 raises preflop and bets the flop every hand; `at` = the hand's end */
function heldHand(n: number, at: number, passive = false): SimulatedHand {
  return {
    seed: 'hud-decides',
    handNo: n,
    startedAtMs: at,
    variant: 'plo5',
    bigBlind: 2,
    buttonSeat: 2,
    players: [
      { seat: 1, player: 'h9', stack: 400 },
      { seat: 2, player: 'person-6', stack: 400 },
    ],
    actions: passive
      ? [
          { seat: 2, stage: 'preflop', action: 'sb', amount: 1 },
          { seat: 1, stage: 'preflop', action: 'bb', amount: 2 },
          { seat: 2, stage: 'preflop', action: 'fold' },
        ]
      : [
          { seat: 2, stage: 'preflop', action: 'sb', amount: 1 },
          { seat: 1, stage: 'preflop', action: 'bb', amount: 2 },
          { seat: 2, stage: 'preflop', action: 'raise', amount: 6 },
          { seat: 1, stage: 'preflop', action: 'call', amount: 6 },
          { seat: 1, stage: 'flop', action: 'check' },
          { seat: 2, stage: 'flop', action: 'bet', amount: 12 },
          { seat: 1, stage: 'flop', action: 'fold' },
        ],
    board: ['Ah', '7d', '2c'],
    winners: [{ seat: 2, amount: passive ? 3 : 24 }],
  };
}
// 60 hands that ended before the decision, then 30 that ended after it (they must not be in the packet)
const rows = [
  ...Array.from({ length: 60 }, (_, i) =>
    simulatedHandToHistoryRow(heldHand(i + 1, T - 3_600_000 + i * 1000), { ids: 'keep' })
  ),
  ...Array.from({ length: 30 }, (_, i) =>
    simulatedHandToHistoryRow(heldHand(100 + i, T + 60_000 + i * 1000, true), { ids: 'keep' })
  ),
];
const ON = ['omahaOpponentLifetimeHud', 'omahaOpponentLifetimeHudDecides'];

function run(withHud: boolean) {
  const lines: ReplayLine[] = [];
  const { meta } = replayJob({ hands: [{ hand: extracted, nodes: [NODE] }] }, [], {
    seeds: [1, 7],
    armSpecs: { on: ON },
    memory: {
      history: new AsOfOpponentMemory([]),
      betRead: new AsOfBetRead([]),
      hud: withHud ? { asOf: new OpponentHudAsOf(rows) } : null,
    },
    onLine: (l) => lines.push(l),
  });
  return { meta, line: lines[0]! };
}

describe('the replay installs the as-of lifetime HUD packet (hud-decides)', () => {
  afterEach(() => HorseMind.reset());

  it('with memory.hud the lifetime-HUD option reads the player at the real node; without it, nothing is installed', () => {
    const withHud = run(true);
    expect(withHud.line.error).toBeUndefined();
    expect(withHud.meta.hud).toBe('asof');
    expect(withHud.meta.hudPriors).toBe('none');
    expect(withHud.line.hudOpponents).toBe(1);
    expect(withHud.line.arms!.on!.receipts).toContain('opponent_hud_exploit_counters');
    expect(withHud.line.arms!.off!.receipts).not.toContain('opponent_hud_exploit_counters');
    expect(decisionHudFamily()).toBeNull();

    const without = run(false);
    expect(without.line.error).toBeUndefined();
    expect(without.meta.hud).toBe('none');
    expect(without.line.hudOpponents).toBeUndefined();
    expect(without.line.arms!.on!.receipts).not.toContain('opponent_hud_exploit_counters');
    expect(decisionHudFamily()).toBeNull();
  });

  it('the packet holds only hands that ended before the decision, of the live opponents, never the decider', () => {
    const asOf = new OpponentHudAsOf(rows);
    const packet = hudPacketAsOf(
      { asOf },
      {
        handId: extracted.handId,
        variant: 'plo5',
        street: 'turn',
        atMs: T + 19,
        heroId: 'h9',
        players: [
          { user_id: 'h9', is_folded: false },
          { user_id: 'person-6', is_folded: false },
          { user_id: 'h1', is_folded: true },
        ],
        bigBlind: 2,
      }
    )!;
    expect(Object.keys(packet.opp)).toEqual(['person-6']);
    expect(asOf.profilesAt(T + 19, 'plo5', ['person-6'])[0]!.life['pf.vpip']![0]).toBe(60);
    // an hour later every one of the 90 hands has ended
    expect(asOf.profilesAt(T + 3_600_000, 'plo5', ['person-6'])[0]!.life['pf.vpip']![0]).toBe(90);
    // and back again (an earlier query rebuilds)
    expect(asOf.profilesAt(T, 'plo5', ['person-6'])[0]!.life['pf.vpip']![0]).toBe(60);
    // a decided hand that the rows say ended before its own decision is refused, never counted
    expect(() => asOf.profilesAt(T, 'plo5', ['person-6'], rows[0]!.id)).toThrow(/ended before/);
  });

  it('aReplayArmOrderChangesNoDecision: the arms take turns going first and every arm records its cost', () => {
    const lines: ReplayLine[] = [];
    replayJob({ hands: [{ hand: extracted, nodes: [NODE, NODE, NODE] }] }, [], {
      seeds: [1, 7, 42],
      armSpecs: { on: ON },
      memory: {
        history: new AsOfOpponentMemory([]),
        betRead: new AsOfBetRead([]),
        hud: { asOf: new OpponentHudAsOf(rows) },
      },
      onLine: (l) => lines.push(l),
    });
    expect(lines).toHaveLength(3);
    for (const l of lines) {
      expect(l.error).toBeUndefined();
      expect(Object.keys(l.arms!)).toEqual(['off', 'on']);
      for (const arm of ['off', 'on']) {
        expect(l.arms![arm]!.seeds).toEqual(lines[0]!.arms![arm]!.seeds);
        expect(l.arms![arm]!.ms).toBeGreaterThanOrEqual(0);
      }
    }
  });
});

/**
 * A DEPTH REFUSAL AT A TABLE DEALT MORE THAN TWO SEATS IS THE BRAIN'S OWN
 * DECISION, AND THE LEDGER COUNTS IT AS `reference` IN EVERY MODE (2026-12-27).
 *
 * WHY. HorseBrainOutsideDomainSurge fired 41 times in seven days on ordinary
 * deep cash Omaha. It counted decisions whose pack refused the depth (the
 * Horse and the deepest opponent both over 250 big blinds) as "outside the
 * domain", although a pack can only change a decision at a table dealt exactly
 * two seats: at three or more the Horse plays the same brain, refused or not.
 * #14226 (2026-12-24) tried to exclude the case with a clause that asked for
 * the receipt mode `shadow` at a cash table. A cash table whose pack authority
 * is usable runs `candidate`, so the clause matched no production decision and
 * the alert kept firing.
 *
 * WHAT THIS PINS.
 *   1. Through the real brain (HorseLogic.decide) in the mode production cash
 *      runs (the admission functions' own answer), a deep table dealt 3 or 6
 *      seats is refused by depth, plays exactly the decision it plays with the
 *      pack off, and is counted `reference`; dealt 2 seats it stays
 *      `outside_domain`. This is the test #14226's clause fails.
 *   2. The classification does not read the receipt mode, the format or the
 *      ante: only the reason and the dealt seat count.
 *   3. The premise itself: the packs' one deviation kernel returns nothing at
 *      any table dealt more than two seats. If a pack ever learns a multiway
 *      deviation this fails, and the ledger rule has to be decided again.
 *   4. The seat count the ledger reads is the packs' own census.
 *   5. The rule is the Omaha packs' only: the same reason from a Phase 12
 *      pack stays `outside_domain`.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import {
  classifyHorsePolicyDecision,
  horseLedgerDealtSeatCount,
} from '../HorsePolicyLedgerObserver.js';
import {
  disarmBrainTelemetryForTest,
  drainFires,
  enableBrainTelemetry,
} from '../BrainTelemetry.js';
import { HorseLogic, type HorseGameStateV2 } from '../HorseLogic.js';
import { seedFastRandom } from '../HorseEval.js';
import { horsePhase10AdmittedMode } from '../HorsePhase10Authority.js';
import { horsePhase11AdmittedMode } from '../HorsePhase11Authority.js';
import { horsePolicyDealtPlayers } from '../multiway/DealtSeatCensus.js';
import { plo4ReferenceDeviation } from '../plo4/Plo4LivePolicy.js';
import {
  PLO4_POLICY_PACK,
  PLO4_POSITIONS,
  PLO4_POSTFLOP_ROLES,
  PLO4_PREFLOP_ROLES,
} from '../plo4/Plo4PolicyPack.js';
import { OMAHA_VARIANT_PACKS } from '../omaha/OmahaVariantPolicyPack.js';
import { omahaVariantSpot } from '../../benchmark/OmahaVariantPolicyEvidence.js';
import { plo4ReferenceSpot } from '../../benchmark/Plo4PolicyEvidence.js';
import type { HorseDecision, SeatPlayer } from '../../types.js';

const BIG_BLIND = 2;
const DEEP = 1000; // 500 big blinds: over the packs' 250

/** The mode a production cash table runs: the admission functions' answer for
 * a usable pack authority, never a literal typed here. */
const plo4CashMode = horsePhase10AdmittedMode({
  callerMode: 'candidate',
  gameMode: 'cash',
  verdict: 'usable',
});
const omahaCashMode = (variant: 'plo5' | 'plo6' | 'plo8') =>
  horsePhase11AdmittedMode({
    callerMode: 'candidate',
    gameMode: 'cash',
    variant,
    packVariant: variant,
    verdict: 'usable',
  });

/** PLO4 preflop, small blind to act on 1 into the big blind's 2, the button
 * (and any seat after it) folded: `seats` seats dealt. */
function plo4Table(seats: number, stack: number) {
  const input = plo4ReferenceSpot('premium_open');
  Object.assign(input.hero, { stack });
  input.state.players[0] = { ...input.hero, cards: [] };
  input.state.players[1].stack = stack;
  for (let seat = 3; seat <= seats; seat += 1)
    input.state.players.push({
      ...input.state.players[1],
      user_id: `folded${seat}`,
      username: `Folded${seat}`,
      seat,
      stack,
      bet: 0,
      totalInvested: 0,
      is_folded: true,
    });
  if (seats > 2) {
    input.state.dealerSeat = seats;
    input.state.blindSeats = { smallBlind: 1, bigBlind: 2 };
    input.state.actionHistory = input.state.players.slice(2).map((p, i) => ({
      userId: p.user_id,
      seat: p.seat,
      action: 'fold' as const,
      amount: 0,
      stage: 'preflop' as const,
      timestamp: i + 1,
    }));
  }
  input.state.dealtSeatIds = input.state.players.map((p) => p.seat);
  return { hero: input.hero, state: input.state };
}

function omahaTable(variant: 'plo5' | 'plo6' | 'plo8', seats: number, stack: number) {
  const s = omahaVariantSpot(variant, 'preflop', seats);
  s.hero.stack = stack;
  for (const p of s.state.players) p.stack = stack;
  return { hero: s.hero, state: s.state };
}

function decide(
  table: { hero: SeatPlayer; state: HorseGameStateV2 },
  opts: Parameters<typeof HorseLogic.decide>[4]
): HorseDecision {
  seedFastRandom(20261227);
  return HorseLogic.decide(
    table.hero,
    structuredClone(table.state),
    'balanced',
    {},
    {
      ...opts,
      mind: false,
    }
  );
}
const played = (d: HorseDecision) => ({ action: d.action, amount: d.amount ?? null });

const CASES = [
  ...[2, 3, 6].map((seats) => ({
    game: 'plo4' as const,
    seats,
    table: (stack: number) => plo4Table(seats, stack),
    on: { phase10Plo4: plo4CashMode },
    off: { phase10Plo4: 'off' as const },
  })),
  ...(['plo5', 'plo6', 'plo8'] as const).flatMap((variant) =>
    [2, 3, 6].map((seats) => ({
      game: variant,
      seats,
      table: (stack: number) => omahaTable(variant, seats, stack),
      on: { phase11Omaha: omahaCashMode(variant) },
      off: { phase11Omaha: 'off' as const },
    }))
  ),
];

describe('a depth refusal at a table dealt more than two seats is the brain itself', () => {
  beforeEach(() => seedFastRandom(20261227));

  it('production cash runs the packs in candidate mode (what #14226 did not match)', () => {
    expect(plo4CashMode).toBe('candidate');
    for (const variant of ['plo5', 'plo6', 'plo8'] as const)
      expect(omahaCashMode(variant)).toBe('candidate');
  });

  it.each(CASES)(
    '$game dealt $seats seats, 500 bb deep, in the mode cash runs: refused by depth, same decision as with the pack off',
    ({ game, seats, table, on, off }) => {
      const deep = table(DEEP);
      const expectedOutcome = seats > 2 ? 'reference' : 'outside_domain';
      enableBrainTelemetry();
      drainFires();
      let decision: HorseDecision;
      let firedMap: Record<string, number>;
      try {
        seedFastRandom(20261227);
        decision = HorseLogic.decide(
          deep.hero,
          structuredClone(deep.state),
          'balanced',
          {},
          { ...on, mind: false, telemetry: true }
        );
        firedMap = Object.fromEntries(drainFires().map((r) => [r.feature, r.fires]));
      } finally {
        disarmBrainTelemetryForTest();
      }
      expect(decision.policyOwnership).toMatchObject({
        mode: 'candidate',
        outcome: expectedOutcome,
        reason: 'depth_or_ante_outside_pack',
      });
      // Worker BrainTelemetry (flushed to horse_brain_telemetry -> fn_run_horse_reference_agreement)
      // and main-thread Prometheus ledger both emit `reference` for 3+ seats and `outside_domain` for 2 seats.
      expect(firedMap[`phase15_policy_${game}_${expectedOutcome}`]).toBe(1);
      if (seats > 2) expect(firedMap[`phase15_policy_${game}_outside_domain`]).toBeUndefined();
      // The ledger reads the packs' own census of this state.
      expect(horseLedgerDealtSeatCount(deep.state)).toBe(
        horsePolicyDealtPlayers(deep.state.players, deep.hero.seat, deep.state.dealtSeatIds).length
      );
      expect(horseLedgerDealtSeatCount(deep.state)).toBe(seats);
      // The refusal hands back the brain's own decision.
      expect(played(decision)).toEqual(played(decide(deep, off)));
      expect(classifyHorsePolicyDecision(deep.state, decision).outcome).toBe(expectedOutcome);
    }
  );

  it.each(CASES.filter((c) => c.seats > 2))(
    "$game dealt $seats seats, 50 bb deep: inside the domain the pack also plays the brain's own decision",
    ({ table, on, off }) => {
      const shallow = table(100);
      const decision = decide(shallow, on);
      expect(decision.policyOwnership).toMatchObject({ mode: 'candidate', outcome: 'computed' });
      expect(played(decision)).toEqual(played(decide(shallow, off)));
      expect(classifyHorsePolicyDecision(shallow.state, decision).outcome).toBe('computed');
    }
  );

  it('the classification reads the reason and the dealt seats, never the mode, format or ante', () => {
    const refusal = (mode: string, owner: 'phase10' | 'phase11') =>
      ({
        action: 'fold',
        thinkTime: 0,
        policyOwnership: {
          version: 'horse-policy-ownership-v1',
          variant: owner === 'phase10' ? 'plo4' : 'plo6',
          owner,
          packVersion: 'any',
          mode,
          outcome: 'outside_domain',
          reason: 'depth_or_ante_outside_pack',
        },
      }) as never;
    const dealt = (n: number) => plo4Table(n, DEEP).state;
    for (const mode of ['shadow', 'candidate'])
      for (const gameMode of ['cash', 'tournament'])
        for (const ante of [0, 1, 5])
          for (const owner of ['phase10', 'phase11'] as const) {
            const at = (n: number) =>
              classifyHorsePolicyDecision(
                { ...dealt(n), gameMode, ante } as never,
                refusal(mode, owner)
              ).outcome;
            expect([at(2), at(3), at(6), at(9)]).toEqual([
              'outside_domain',
              'reference',
              'reference',
              'reference',
            ]);
          }
  });

  it('a state that does not say how many seats were dealt stays outside_domain; other refusals are untouched', () => {
    const own = (reason: string) =>
      ({
        action: 'fold',
        thinkTime: 0,
        policyOwnership: { owner: 'phase10', mode: 'candidate', outcome: 'outside_domain', reason },
      }) as never;
    const six = plo4Table(6, DEEP).state;
    for (const state of [
      { gameVariant: 'plo4', gameMode: 'cash' },
      { gameVariant: 'plo4', gameMode: 'cash', players: 'six' },
      { gameVariant: 'plo4', gameMode: 'cash', players: six.players, dealtSeatIds: 6 },
      { gameVariant: 'plo4', gameMode: 'cash', players: [null, undefined, 7] },
    ])
      expect(
        classifyHorsePolicyDecision(state as never, own('depth_or_ante_outside_pack')).outcome
      ).toBe('outside_domain');
    // An undealt spectator is not a dealt seat: two dealt of three seated is heads-up.
    expect(
      classifyHorsePolicyDecision(
        { ...six, players: six.players.slice(0, 3), dealtSeatIds: [1, 2] } as never,
        own('depth_or_ante_outside_pack')
      ).outcome
    ).toBe('outside_domain');
    // The rule is the Omaha packs' (Phase 10 and 11). A Phase 12 pack refuses depth under the same
    // reason name and is not limited to two seats: its refusal stays outside_domain at any table.
    // (Typed receipts: the rule reads only owner, reason and outcome of them.)
    for (const owner of ['phase12', 'reference', undefined])
      expect(
        classifyHorsePolicyDecision(
          six as never,
          {
            action: 'fold',
            thinkTime: 0,
            policyOwnership: {
              owner,
              mode: 'candidate',
              outcome: 'outside_domain',
              reason: 'depth_or_ante_outside_pack',
            },
          } as never
        ).outcome
      ).toBe('outside_domain');
    for (const reason of [
      'seat_count_outside_pack',
      'variant_outside_pack',
      'pineapple_tournament_unapproved',
      'variant_spin_unavailable',
      'discard_owned_by_worker',
    ])
      expect(classifyHorsePolicyDecision(six as never, own(reason)).outcome).toBe('outside_domain');
  });

  it('no pack has a deviation at a table dealt more than two seats (the premise of the rule)', () => {
    const rules = [
      PLO4_POLICY_PACK.deviations,
      ...Object.values(OMAHA_VARIANT_PACKS).map((p) => p.deviations),
    ];
    expect(rules.length).toBeGreaterThanOrEqual(4);
    let asked = 0;
    let headsUp = 0;
    for (const deviations of rules)
      for (const street of ['preflop', 'flop', 'turn', 'river'])
        for (const role of [...PLO4_PREFLOP_ROLES, ...PLO4_POSTFLOP_ROLES, null])
          for (const position of [...PLO4_POSITIONS, null])
            for (const action of ['fold', 'check', 'call', 'bet', 'raise'] as const)
              for (const liveOpponents of [1, 2, 5])
                for (const callCost of [0, 2]) {
                  const node = {
                    street,
                    liveOpponents,
                    role,
                    position,
                    baseline: { action, thinkTime: 0 },
                    callCost,
                  } as never as Parameters<typeof plo4ReferenceDeviation>[0];
                  for (let dealtSeats = 3; dealtSeats <= 10; dealtSeats += 1) {
                    asked += 1;
                    expect(plo4ReferenceDeviation({ ...node, dealtSeats }, deviations)).toBeNull();
                  }
                  if (plo4ReferenceDeviation({ ...node, dealtSeats: 2 }, deviations)) headsUp += 1;
                }
    expect(asked).toBeGreaterThan(10000);
    // The grid does reach the kernel's deviations: heads-up it answers.
    expect(headsUp).toBeGreaterThan(0);
  });
});

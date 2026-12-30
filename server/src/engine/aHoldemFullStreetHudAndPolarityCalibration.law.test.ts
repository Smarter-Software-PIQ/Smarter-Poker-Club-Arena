/**
 * LAW: FULL-STREET & MULTIWAY NLH CASH OPPONENT HUD DELIVERY, POSTFLOP `pf.*` EXACT COUNTER
 * RETENTION, AND POLARITY-CALIBRATED 2-CARD NLH RIVER AGGRESSOR WIDTH
 * (Wave-5 NLH Cash Builder W5A, 2026-12-30;
 *  docs/horse-root-causes.d/w5a-nlh-full-street-hud-and-river-polarity-calibration.md).
 *
 * Registry: docs/laws.d/server-src-engine-aHoldemFullStreetHudAndPolarityCalibration.md
 *
 * Pins:
 *  1. Full-Street & Multiway (2..9 Players) NLH Cash `OpponentHud` Delivery:
 *     Under the live production switch table (`docs/horse-option-switch-state.json`),
 *     `HUD_NLH_PREFLOP_CONSUMERS` and `HUD_NLH_FLOP_CONSUMERS` include active live NLH cash
 *     options (`cashDefenceTrimColdCalls`, `holdemFlopTurnClosingRaiseCallIsPriced`), so
 *     `armOpponentHudFromSwitch` arms `nlhPreflopConsumer() === true` and `nlhFlopConsumer() === true`
 *     and `opponentHudSnapshotField()` attaches `{ opponentHud }` across all 4 streets (`preflop`,
 *     `flop`, `turn`, `river`) and all player counts (`2..9`, HU + 3..9-way Multiway) on NLH cash
 *     tables, while preserving `{}` isolation when NLH consumers are off.
 *  2. Postflop `pf.*` Packet Retention & Separate 7d (`recent`) vs `lifetime` Tier Resolution:
 *     `buildHudPacketOpponent` retains `pf.*` exact counters alongside `${street[0]}.*` counters on
 *     `flop`, `turn`, and `river` packets so postflop `decisionOpponentKnowledge` resolves exact
 *     `raw` lifetime counts (`held.lifetime`) and separate 7-day `recent` tiers (`held.recent`) for
 *     `holdem.cash.vpip`, `holdem.cash.preflopRaise`, and `holdem.cash.threeBet`, and resolves the
 *     opponent's dominant table-size bucket (`'hu' | 'short' | 'full'`).
 *  3. Polarity-Calibrated NLH Aggressor Width &Defender Big-Bet Fold Scaling:
 *     - Realistic 6-max (`'short'`) NLH cash `pfrPrior` prevents standard `22-26% PFR / 9-11% 3-bet`
 *       6-max TAGs from triggering `2x` maniac expansion.
 *     - River `aggressorExpansion > 1.08` (`bluffMult > 1.05`) requires corroborating postflop
 *       aggression (`betWhenCheckedTo` or `bigBetShare`), and medium `33%-62%` pot river bets,
 *       multi-barrel river lines, and completed 3-flush / 4-straight river boards cap
 *       `aggressorExpansion <= 1.0` unless the opponent is an extreme postflop barrel maniac
 *       (`betWhenCheckedTo >= 1.55x` prior and `bigBetShare >= 1.25x` prior).
 *     - Low-`bigBetShare` (`<= 0.72x` prior) + low-PFR/VPIP nut-peddlers firing large (`>= 65%` pot)
 *       turn/river bets contract into `[0.68, 0.85]`.
 *     - `holdemSharedDefenderFoldMultiplierOf` incorporates `foldToBigBet` on large (`>= 0.70` pot)
 *       bluffs, preserving `1.0` neutrality at `'prior'` tier, monotonic `maniac >= prior >= nit`
 *       ordering through `HorseLogic.decide`, and zero `Math.random()` / `fastRandom()` drift.
 */
// @reads-docs: docs/horse-option-switch-state.json
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import type {
  ActionRecord,
  Card,
  CardRank,
  CardSuit,
  HorseDecision,
  SeatPlayer,
} from '../types.js';
import { drainFires, enableBrainTelemetry, withDecisionFireScope } from './BrainTelemetry.js';
import { replayProfiles } from './HorseComplaintReplay.js';
import { restoreFastRandom, saveFastRandom, seedFastRandom } from './HorseEval.js';
import { holdemBluffRollPeopleFold } from './HorseHoldemBluffRollOnPeople.js';
import {
  holdemFacingBetAdjustSharesForAggressor,
  holdemFacingBetOwnShares,
  holdemFacingBetPeopleShares,
  holdemFacingBetPrice,
  holdemFacingBetRegionWins,
  holdemFacingBetTopShare,
  holdemTurnFacingBetOwnShares,
} from './HorseHoldemFacingBetPeoplePrior.js';
import {
  HOLDEM_SHARED_AGGRESSOR_MIN_EXPANSION,
  HOLDEM_SHARED_AGGRESSOR_NUT_PEDDLER_LARGE_BET_MAX,
  HOLDEM_SHARED_AGGRESSOR_UNCORROBORATED_RIVER_CAP,
  HOLDEM_SHARED_DEFENDER_TWO_STREET_CAP,
  holdemSharedAggressorBluffMultiplier,
  holdemSharedAggressorExpansionOf,
  holdemSharedDefenderFoldMultiplier,
  holdemSharedDefenderFoldMultiplierOf,
  holdemTableSizeBucketOf,
  isCompletedFlushOrFourStraightBoard,
  readHoldemSharedOpponentKnowledge,
} from './HorseHoldemSharedAggressorWidth.js';
import { productionDecideOpts } from './HorseHoldemTournamentRaiseDefence.spots.js';
import { HorseLogic, type HorseDecideOpts, type HorseGameStateV2 } from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import { STYLE_SWITCH_OPTIONS } from './HorseStyleSwitch.js';
import { horseVariantRulesFor } from './VariantRules.js';
import { seedHorseTimingRandom } from './horsePublicActionTime.js';
import { seedHorseBetSizeRandom } from './horsePublicBetSize.js';
import {
  buildHudPacket,
  buildHudPacketOpponent,
  clearDecisionHud,
  installDecisionHud,
} from './opponentHud/OpponentHud.js';
import {
  applyHudHand,
  emptyHudProfile,
  handRecordFromRow,
  type HudHandRecord,
  type OpponentHudProfile,
} from './opponentHud/OpponentHudProfile.js';
import {
  decisionKnowledgeTiers,
  decisionOpponentDominantTableSize,
  decisionOpponentKnowledge,
} from './opponentKnowledge/decisionOpponentKnowledge.js';
import {
  HUD_NLH_FLOP_CONSUMERS,
  HUD_NLH_PREFLOP_CONSUMERS,
  OpponentHudStore,
  armOpponentHudFromSwitch,
  opponentHudSnapshotField,
  setOpponentHudStoreForTest,
  type HudStoredRow,
} from '../services/OpponentHudStore.js';

const SUITS: Record<string, CardSuit> = { c: 'clubs', d: 'diamonds', h: 'hearts', s: 'spades' };
function parseCards(spec: string): Card[] {
  const clean = spec.replace(/\s+/g, '');
  const out: Card[] = [];
  for (let i = 0; i + 1 < clean.length; i += 2) {
    out.push({ rank: clean[i] as CardRank, suit: SUITS[clean[i + 1]!]! });
  }
  return out;
}

const U = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const H = (n: number) => `70000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const T0 = Date.UTC(2026, 11, 30, 12, 0, 0);
const DAY_MS = 24 * 3600 * 1000;
const CASH_PROFILE = replayProfiles('cash').find((p) => p.live)!;

function loadProductionSwitchMessage(): {
  status: 'ok';
  config: {
    version: 2;
    style: { version: 1; options: Record<string, string> };
    options: Record<string, string>;
  };
} {
  const snap = JSON.parse(
    readFileSync(new URL('../../../docs/horse-option-switch-state.json', import.meta.url), 'utf8')
  ) as { rows: Record<string, { state: string }> };
  const styleNames = [...STYLE_SWITCH_OPTIONS] as string[];
  const styleStates: Record<string, string> = {};
  const plain: Record<string, string> = {};
  for (const [k, v] of Object.entries(snap.rows)) {
    if (styleNames.includes(k)) styleStates[k] = v.state;
    else plain[k] = v.state;
  }
  for (const s of styleNames) if (!(s in styleStates)) styleStates[s] = 'off';
  return {
    status: 'ok',
    config: {
      version: 2,
      style: { version: 1, options: styleStates },
      options: plain,
    },
  };
}

/** Construct a public 6-max NLH cash hand row for `OpponentHudProfile` ingestion (zero hole cards). */
function buildSixMaxNlhHandRow(opts: {
  id: number;
  atMs: number;
  villainRaisedPreflop: boolean;
  villainThreeBet?: boolean;
  villainCalledPreflopOnly?: boolean;
  postflopBetRatio?: number | null;
}): Record<string, unknown> {
  const seats = [1, 2, 3, 4, 5, 6];
  const actions: Array<{
    seat: number;
    userId: string;
    stage: string;
    action: string;
    amount: number;
  }> = [
    { seat: 1, userId: U(1), stage: 'preflop', action: 'sb', amount: 1 },
    { seat: 2, userId: U(2), stage: 'preflop', action: 'bb', amount: 2 },
  ];

  if (opts.villainThreeBet) {
    actions.push(
      { seat: 3, userId: U(3), stage: 'preflop', action: 'raise', amount: 6 },
      { seat: 4, userId: U(4), stage: 'preflop', action: 'raise', amount: 20 },
      { seat: 5, userId: U(5), stage: 'preflop', action: 'fold', amount: 0 },
      { seat: 6, userId: U(6), stage: 'preflop', action: 'fold', amount: 0 },
      { seat: 1, userId: U(1), stage: 'preflop', action: 'fold', amount: 0 },
      { seat: 2, userId: U(2), stage: 'preflop', action: 'fold', amount: 0 },
      { seat: 3, userId: U(3), stage: 'preflop', action: 'call', amount: 14 }
    );
  } else if (opts.villainRaisedPreflop) {
    actions.push(
      { seat: 3, userId: U(3), stage: 'preflop', action: 'fold', amount: 0 },
      { seat: 4, userId: U(4), stage: 'preflop', action: 'raise', amount: 6 },
      { seat: 5, userId: U(5), stage: 'preflop', action: 'fold', amount: 0 },
      { seat: 6, userId: U(6), stage: 'preflop', action: 'fold', amount: 0 },
      { seat: 1, userId: U(1), stage: 'preflop', action: 'fold', amount: 0 },
      { seat: 2, userId: U(2), stage: 'preflop', action: 'call', amount: 4 }
    );
  } else if (opts.villainCalledPreflopOnly) {
    actions.push(
      { seat: 3, userId: U(3), stage: 'preflop', action: 'raise', amount: 6 },
      { seat: 4, userId: U(4), stage: 'preflop', action: 'call', amount: 6 },
      { seat: 5, userId: U(5), stage: 'preflop', action: 'fold', amount: 0 },
      { seat: 6, userId: U(6), stage: 'preflop', action: 'fold', amount: 0 },
      { seat: 1, userId: U(1), stage: 'preflop', action: 'fold', amount: 0 },
      { seat: 2, userId: U(2), stage: 'preflop', action: 'fold', amount: 0 }
    );
  } else {
    actions.push(
      { seat: 3, userId: U(3), stage: 'preflop', action: 'raise', amount: 6 },
      { seat: 4, userId: U(4), stage: 'preflop', action: 'fold', amount: 0 },
      { seat: 5, userId: U(5), stage: 'preflop', action: 'fold', amount: 0 },
      { seat: 6, userId: U(6), stage: 'preflop', action: 'fold', amount: 0 },
      { seat: 1, userId: U(1), stage: 'preflop', action: 'fold', amount: 0 },
      { seat: 2, userId: U(2), stage: 'preflop', action: 'fold', amount: 0 }
    );
  }

  const sawFlop =
    opts.villainThreeBet || opts.villainRaisedPreflop || opts.villainCalledPreflopOnly;
  if (sawFlop && opts.postflopBetRatio !== undefined) {
    const otherSeat = opts.villainRaisedPreflop ? 2 : 3;
    const pot = opts.villainThreeBet ? 43 : 13;
    actions.push({
      seat: otherSeat,
      userId: U(otherSeat),
      stage: 'flop',
      action: 'check',
      amount: 0,
    });
    if (opts.postflopBetRatio === null) {
      actions.push({ seat: 4, userId: U(4), stage: 'flop', action: 'check', amount: 0 });
    } else {
      const betAmt = Math.max(2, Math.round(pot * opts.postflopBetRatio * 100) / 100);
      actions.push(
        { seat: 4, userId: U(4), stage: 'flop', action: 'bet', amount: betAmt },
        { seat: otherSeat, userId: U(otherSeat), stage: 'flop', action: 'fold', amount: 0 }
      );
    }
  }

  return {
    id: H(opts.id),
    created_at: new Date(opts.atMs).toISOString(),
    game_variant: 'nlh',
    tournament_id: null,
    big_blind: 2,
    button_seat: 6,
    players: seats.map((s) => ({ seat: s, userId: U(s), stack: 200 })),
    actions,
    community_cards: sawFlop ? ['Ah', '9d', '4c'] : [],
    showdown: [],
    winners: [{ userId: U(4), amount: 12 }],
  };
}

function installSyntheticNlhArchetype(
  oppId: string,
  spec: {
    hands: number;
    tableSizeBucket?: 'hu' | 'sh' | 'fr';
    vpipHits: number;
    pfrHits: number;
    threeBetOpps: number;
    threeBetHits: number;
    stabOpps: number;
    stabHits: number;
    bigBetHits: number;
    smallMedBetHits: number;
    foldSmOpps?: number;
    foldSmHits?: number;
    foldBgOpps?: number;
    foldBgHits?: number;
  },
  street: 'preflop' | 'flop' | 'turn' | 'river' = 'river'
): OpponentHudProfile {
  const p = emptyHudProfile(oppId, 'nlh');
  p.hands = spec.hands;
  p.recAt = T0;
  p.life['pf.vpip'] = [spec.hands, spec.vpipHits];
  p.rec['pf.vpip'] = [spec.hands, spec.vpipHits];
  p.life['pf.pfr'] = [spec.hands, spec.pfrHits];
  p.rec['pf.pfr'] = [spec.hands, spec.pfrHits];
  p.life['pf.3bet'] = [spec.threeBetOpps, spec.threeBetHits];
  p.rec['pf.3bet'] = [spec.threeBetOpps, spec.threeBetHits];

  const sz = spec.tableSizeBucket ?? 'sh';
  p.xc = p.xc ?? {};
  p.xc[`pf.vpip.${sz}.opps`] = spec.hands;
  p.xc[`pf.vpip.${sz}.hits`] = spec.vpipHits;
  p.xc[`pf.pfr.${sz}.opps`] = spec.hands;
  p.xc[`pf.pfr.${sz}.hits`] = spec.pfrHits;
  p.xc[`pf.3bet.${sz}.opps`] = spec.threeBetOpps;
  p.xc[`pf.3bet.${sz}.hits`] = spec.threeBetHits;

  if (spec.stabOpps > 0) {
    p.life['f.stab.hu'] = [spec.stabOpps, spec.stabHits];
    p.rec['f.stab.hu'] = [spec.stabOpps, spec.stabHits];
  }
  const totalBets = spec.bigBetHits + spec.smallMedBetHits;
  if (totalBets > 0) {
    p.life['r.bsz.s'] = [totalBets, 0];
    p.rec['r.bsz.s'] = [totalBets, 0];
    p.life['r.bsz.m'] = [totalBets, spec.smallMedBetHits];
    p.rec['r.bsz.m'] = [totalBets, spec.smallMedBetHits];
    p.life['r.bsz.l'] = [totalBets, spec.bigBetHits];
    p.rec['r.bsz.l'] = [totalBets, spec.bigBetHits];
    p.life['r.bsz.o'] = [totalBets, 0];
    p.rec['r.bsz.o'] = [totalBets, 0];
    if (spec.smallMedBetHits > 0) p.xc['r.fw.stab.hu.b06'] = spec.smallMedBetHits;
    if (spec.bigBetHits > 0) p.xc['r.fw.stab.hu.b10'] = spec.bigBetHits;
  }
  if ((spec.foldSmOpps ?? 0) > 0) {
    p.life['r.fb.sm.hu'] = [spec.foldSmOpps!, spec.foldSmHits ?? 0];
    p.rec['r.fb.sm.hu'] = [spec.foldSmOpps!, spec.foldSmHits ?? 0];
  }
  if ((spec.foldBgOpps ?? 0) > 0) {
    p.life['r.fb.bg.hu'] = [spec.foldBgOpps!, spec.foldBgHits ?? 0];
    p.rec['r.fb.bg.hu'] = [spec.foldBgOpps!, spec.foldBgHits ?? 0];
  }

  installDecisionHud(buildHudPacket('nlh', [p], {}, T0, street));
  return p;
}

afterEach(() => {
  clearDecisionHud();
  setOpponentHudStoreForTest(null);
  HorseMind.setDecisionScope(null);
  HorseMind.reset();
});

describe('LAW: full-street & multiway NLH cash OpponentHud delivery, pf.* retention, and polarity calibration', () => {
  it('1. Unblocks OpponentHud delivery across all 4 NLH cash streets (preflop, flop, turn, river) and all player counts (2..9) under live production switches while preserving off-state isolation', () => {
    expect(HUD_NLH_PREFLOP_CONSUMERS).toContain('cashDefenceTrimColdCalls');
    expect(HUD_NLH_PREFLOP_CONSUMERS).toContain('holdemFlopTurnClosingRaiseCallIsPriced');
    expect(HUD_NLH_FLOP_CONSUMERS).toContain('cashDefenceTrimColdCalls');
    expect(HUD_NLH_FLOP_CONSUMERS).toContain('holdemFlopTurnClosingRaiseCallIsPriced');

    const stored = new Map<string, HudStoredRow>();
    for (let i = 1; i <= 9; i++) {
      const prof = emptyHudProfile(U(i), 'nlh');
      prof.hands = 120 + i;
      prof.life['pf.vpip'] = [120, 36];
      stored.set(`nlh|${U(i)}`, {
        user_id: U(i),
        family: 'nlh',
        version: 1,
        hands: prof.hands,
        wm_ms: T0,
        rev: 1,
        profile: prof,
      });
    }
    const store = new OpponentHudStore({
      read: async (ids, fam) =>
        ids.flatMap((id) => {
          const r = stored.get(`${fam}|${id}`);
          return r ? [r] : [];
        }),
      recent: async () => [],
      upsert: async () => [],
      now: () => T0,
    });
    setOpponentHudStoreForTest(store);

    // Isolated OFF state: returns {} on NLH cash flop/preflop
    armOpponentHudFromSwitch({
      status: 'ok',
      config: {
        version: 2,
        style: { version: 1, options: {} },
        options: {
          omahaOpponentLifetimeHud: 'on',
          holdemFacingBetIsTwoSidedAndRecencyPriced: 'off',
          holdemCashAdaptationParityIsPriced: 'off',
          cashDefenceTrimColdCalls: 'off',
          holdemFlopTurnClosingRaiseCallIsPriced: 'off',
        },
      },
    });
    expect(store.nlhPreflopConsumer()).toBe(false);
    expect(store.nlhFlopConsumer()).toBe(false);
    expect(
      opponentHudSnapshotField(
        {
          gameVariant: 'nlh',
          gameMode: 'cash',
          stage: 'preflop',
          players: [{ user_id: U(1) }, { user_id: U(2) }],
          bigBlind: 2,
        },
        U(1),
        T0
      )
    ).toEqual({});

    // Production switch state: arms nlhPreflopConsumer & nlhFlopConsumer and attaches across all 4 streets x 2..9 players
    armOpponentHudFromSwitch(loadProductionSwitchMessage());
    expect(store.armed()).toBe(true);
    expect(store.nlhPreflopConsumer()).toBe(true);
    expect(store.nlhFlopConsumer()).toBe(true);

    let deliveredCells = 0;
    for (const liveSeats of [2, 3, 4, 5, 6, 7, 8, 9]) {
      const players = Array.from({ length: liveSeats }, (_, idx) => ({
        user_id: U(idx + 1),
        is_folded: false,
        is_sitting_out: false,
      }));
      for (const stage of ['preflop', 'flop', 'turn', 'river'] as const) {
        const snap = opponentHudSnapshotField(
          {
            gameVariant: 'nlh',
            gameMode: 'cash',
            stage,
            players,
            bigBlind: 2,
          },
          U(1),
          T0
        );
        expect(snap.opponentHud?.family, `${stage} ${liveSeats}-way`).toBe('nlh');
        deliveredCells++;
      }
    }
    expect(deliveredCells).toBe(32); // 4 streets x 8 player counts (2..9)
    store.stop();
  });

  it('2. Retains pf.* exact counters on flop/turn/river packets so postflop decisionOpponentKnowledge resolves separate recent (7d) vs raw lifetime tiers and dominant table size', () => {
    const p = emptyHudProfile(U(4), 'nlh');
    const oldStart = T0 - 45 * DAY_MS;
    // 100 historical 6-max hands (45 days ago -> 7d recency decayed near 0): tight 10% PFR (10/100), 0% 3-bet (0/30)
    for (let i = 0; i < 100; i++) {
      const r = handRecordFromRow(
        buildSixMaxNlhHandRow({
          id: 100 + i,
          atMs: oldStart + i * 60_000,
          villainRaisedPreflop: i < 10,
          villainThreeBet: false,
          villainCalledPreflopOnly: i >= 10 && i < 16,
          postflopBetRatio: i < 10 ? 0.5 : undefined,
        })
      ) as HudHandRecord;
      expect(applyHudHand(p, r)).toBeNull();
    }
    // 40 recent 6-max hands today (undecayed 7d layer): aggressive 55% PFR (22/40), 35% 3-bet (7/20)
    for (let i = 0; i < 40; i++) {
      const r = handRecordFromRow(
        buildSixMaxNlhHandRow({
          id: 300 + i,
          atMs: T0 - (40 - i) * 60_000,
          villainRaisedPreflop: i >= 7 && i < 22,
          villainThreeBet: i < 7,
          villainCalledPreflopOnly: i >= 22 && i < 28,
          postflopBetRatio: i < 22 ? 0.8 : undefined,
        })
      ) as HudHandRecord;
      expect(applyHudHand(p, r)).toBeNull();
    }

    for (const street of ['flop', 'turn', 'river'] as const) {
      const oppEntry = buildHudPacketOpponent(p, T0, street);
      const xcKeys = Object.keys(oppEntry.xc ?? {});
      expect(
        xcKeys.some((k) => k.startsWith('pf.vpip.sh.')),
        `${street} pf.vpip.sh`
      ).toBe(true);
      expect(
        xcKeys.some((k) => k.startsWith('pf.pfr.sh.')),
        `${street} pf.pfr.sh`
      ).toBe(true);
      expect(
        xcKeys.some((k) => k.startsWith('pf.3bet.sh.')),
        `${street} pf.3bet.sh`
      ).toBe(true);
      if (street === 'flop') {
        expect(
          xcKeys.some((k) => k.startsWith('f.')),
          'flop street counters'
        ).toBe(true);
      }

      installDecisionHud(buildHudPacket('nlh', [p], {}, T0, street));
      expect(decisionOpponentDominantTableSize(U(4))).toBe('short');

      for (const [kind, statId] of [
        ['vpip', 'holdem.cash.vpip'],
        ['preflopRaise', 'holdem.cash.preflopRaise'],
        ['threeBet', 'holdem.cash.threeBet'],
      ] as const) {
        const tierRes = decisionKnowledgeTiers(U(4), kind, T0);
        expect(tierRes.layer, `${street} ${kind} layer`).toBe('raw');
        expect(tierRes.tiers.lifetime?.[0] ?? 0, `${street} ${kind} raw lifetime`).toBeGreaterThan(
          0
        );
        expect(tierRes.tiers.recent?.[0] ?? 0, `${street} ${kind} 7d recent`).toBeGreaterThan(0);

        const knRead = decisionOpponentKnowledge(U(4), statId, { prior: 0.22, atMs: T0 })!;
        expect(knRead.lifetimeLayer, `${street} ${statId}`).toBe('raw');
        expect(knRead.held.lifetime).toBeGreaterThan(100 - 80); // 140 for vpip/pfr, >= 20 for 3bet
        expect(knRead.held.recent).toBeGreaterThan(10);
      }
    }
  });

  it('3. Calibrates 6-max TAG PFR prior, requires postflop corroboration on river, and caps medium (33%-62% pot) / multi-barrel / 3-flush & 4-straight river bets unless extreme postflop barrel maniac', () => {
    expect(holdemTableSizeBucketOf(2)).toBe('hu');
    expect(holdemTableSizeBucketOf(3)).toBe('short');
    expect(holdemTableSizeBucketOf(6)).toBe('short');
    expect(holdemTableSizeBucketOf(7)).toBe('full');
    expect(holdemTableSizeBucketOf(9)).toBe('full');

    expect(isCompletedFlushOrFourStraightBoard(parseCards('Kh 9h 4h 7c 2d'))).toBe(true); // 3-flush
    expect(isCompletedFlushOrFourStraightBoard(parseCards('Qd Jc 9s 8h 2c'))).toBe(true); // Q-J-9-8 4-straight
    expect(isCompletedFlushOrFourStraightBoard(parseCards('Ah 2d 3c 5s Kc'))).toBe(true); // wheel 4-straight
    expect(isCompletedFlushOrFourStraightBoard(parseCards('Ah Kd 9c 8s 3d'))).toBe(false); // dry rainbow

    // 3a. Normal winning 6-max / Lightning TAG: 26% PFR (390/1500), 11% 3-bet (66/600), 29% VPIP, 30% stab, 35% bigBetShare
    installSyntheticNlhArchetype(U(10), {
      hands: 1500,
      tableSizeBucket: 'sh',
      vpipHits: 435,
      pfrHits: 390,
      threeBetOpps: 600,
      threeBetHits: 66,
      stabOpps: 400,
      stabHits: 120,
      bigBetHits: 42,
      smallMedBetHits: 78,
    });
    const tagKn = readHoldemSharedOpponentKnowledge(U(10), T0, false)!;
    expect(tagKn.tableSize).toBe('short');
    expect(tagKn.preflopRaise.prior).toBeGreaterThanOrEqual(0.22);
    // 26% 6-max PFR is NOT a 2x maniac: expansion is 1.0 across general and river spots!
    expect(holdemSharedAggressorExpansionOf(tagKn)).toBe(1.0);
    expect(
      holdemSharedAggressorExpansionOf(tagKn, 0, false, {
        street: 'river',
        betToPot: 0.5,
        isMultiBarrel: true,
        board: parseCards('Qd Jc 9s 8h 2c'),
      })
    ).toBe(1.0);

    const baseMedShares = holdemFacingBetPeopleShares(0.5, 'b', 'single');
    const tagMedShares = holdemFacingBetOwnShares(0.5, 'b', 'single', null, {
      opponentUserId: U(10),
      atMs: T0,
    });
    expect(tagMedShares.share).toEqual(baseMedShares.share);

    // 3b. Preflop-aggressive player (38% PFR, 17% 3-bet) WITHOUT postflop aggression corroboration (28% stab, 38% bigBetShare)
    installSyntheticNlhArchetype(U(11), {
      hands: 500,
      tableSizeBucket: 'sh',
      vpipHits: 220,
      pfrHits: 190,
      threeBetOpps: 200,
      threeBetHits: 34,
      stabOpps: 180,
      stabHits: 50,
      bigBetHits: 19,
      smallMedBetHits: 31,
    });
    const preflopOnlyKn = readHoldemSharedOpponentKnowledge(U(11), T0, false, 'short')!;
    // Uncorroborated river checked-turn dry spot: capped <= 1.065 (<= 1.08) so bluffMult <= 1.05
    const uncorrRiverExp = holdemSharedAggressorExpansionOf(preflopOnlyKn, 0, false, {
      street: 'river',
      betToPot: 0.8,
      isMultiBarrel: false,
      board: parseCards('Ah Kd 9c 4s 2d'),
    });
    expect(uncorrRiverExp).toBeLessThanOrEqual(HOLDEM_SHARED_AGGRESSOR_UNCORROBORATED_RIVER_CAP);
    expect(uncorrRiverExp).toBeLessThanOrEqual(1.08);
    expect(holdemSharedAggressorBluffMultiplier(uncorrRiverExp)).toBeLessThanOrEqual(1.05);

    // Direct holdemFacingBetAdjustSharesForAggressor with corroboratedPostflopAggression: false also enforces cap
    const rawCappedShares = holdemFacingBetAdjustSharesForAggressor(baseMedShares.share, 1.55, {
      street: 'river',
      corroboratedPostflopAggression: false,
    });
    const refCapShares = holdemFacingBetAdjustSharesForAggressor(
      baseMedShares.share,
      HOLDEM_SHARED_AGGRESSOR_UNCORROBORATED_RIVER_CAP
    );
    expect(rawCappedShares).toEqual(refCapShares);

    // Medium 50% pot river bet, multi-barrel line, 3-flush board, and 4-straight board each cap expansion at <= 1.0!
    for (const spot of [
      {
        label: 'medium 50% pot',
        betToPot: 0.5,
        isMultiBarrel: false,
        board: parseCards('Ah Kd 9c 4s 2d'),
      },
      {
        label: 'multi-barrel',
        betToPot: 0.8,
        isMultiBarrel: true,
        board: parseCards('Ah Kd 9c 4s 2d'),
      },
      {
        label: '3-flush board',
        betToPot: 0.8,
        isMultiBarrel: false,
        board: parseCards('Kh 9h 4h 7c 2d'),
      },
      {
        label: '4-straight board',
        betToPot: 0.8,
        isMultiBarrel: false,
        board: parseCards('Qd Jc 9s 8h 2c'),
      },
    ]) {
      expect(
        holdemSharedAggressorExpansionOf(preflopOnlyKn, 0, false, {
          street: 'river',
          ...spot,
        }),
        spot.label
      ).toBeLessThanOrEqual(1.0);
    }

    // 3c. Extreme postflop barrel maniac (52% PFR, 26% 3-bet, 68% betCheckedTo >= 1.55x prior, 68% bigBetShare >= 1.25x prior)
    installSyntheticNlhArchetype(U(12), {
      hands: 500,
      tableSizeBucket: 'sh',
      vpipHits: 370,
      pfrHits: 260,
      threeBetOpps: 200,
      threeBetHits: 52,
      stabOpps: 200,
      stabHits: 136,
      bigBetHits: 92,
      smallMedBetHits: 44,
    });
    const barrelManiacKn = readHoldemSharedOpponentKnowledge(U(12), T0, false, 'short')!;
    const maniacRiverExp = holdemSharedAggressorExpansionOf(barrelManiacKn, 0, false, {
      street: 'river',
      betToPot: 0.5,
      isMultiBarrel: true,
      board: parseCards('Qd Jc 9s 8h 2c'),
    });
    expect(maniacRiverExp).toBeGreaterThan(1.3);
  });

  it('4. Contracts nut-peddler aggressorWidth into [0.68, 0.85] on large (>= 65% pot) turn/river bets and incorporates foldToBigBet on large (>= 70% pot) bluffs', () => {
    const rngSnap = saveFastRandom();
    seedFastRandom(20261230);
    const seededSnap = saveFastRandom();
    try {
      // 4a. Low-PFR (7%) + low-bigBetShare (12% raw -> posterior <= 0.72x prior) nut-peddler firing 75% pot turn/river bet
      installSyntheticNlhArchetype(U(20), {
        hands: 400,
        tableSizeBucket: 'sh',
        vpipHits: 88, // 22% VPIP
        pfrHits: 28, // 7% PFR
        threeBetOpps: 150,
        threeBetHits: 3, // 2% 3-bet
        stabOpps: 100,
        stabHits: 25,
        bigBetHits: 3, // 3 / 25 = 12% bigBetShare (<= 0.72x prior)
        smallMedBetHits: 22,
      });
      const nutPeddlerKn = readHoldemSharedOpponentKnowledge(U(20), T0, false, 'short')!;
      expect(nutPeddlerKn.bigBetShare.tier).not.toBe('prior');
      expect(nutPeddlerKn.bigBetShare.rate).toBeLessThanOrEqual(
        nutPeddlerKn.bigBetShare.prior * 0.72
      );

      for (const street of ['turn', 'river'] as const) {
        const exp = holdemSharedAggressorExpansionOf(nutPeddlerKn, 0, false, {
          street,
          betToPot: 0.75,
        });
        expect(exp, `${street} nut-peddler floor`).toBeGreaterThanOrEqual(
          HOLDEM_SHARED_AGGRESSOR_MIN_EXPANSION
        );
        expect(exp, `${street} nut-peddler ceiling`).toBeLessThanOrEqual(
          HOLDEM_SHARED_AGGRESSOR_NUT_PEDDLER_LARGE_BET_MAX
        );
      }

      const baseRiverBig = holdemFacingBetPeopleShares(0.8, 'x', 'single');
      const nutRiverBig = holdemFacingBetOwnShares(0.8, 'x', 'single', null, {
        opponentUserId: U(20),
        atMs: T0,
        dealtSeats: 6,
      });
      const nutTurnBig = holdemTurnFacingBetOwnShares(0.8, 'single', null, {
        opponentUserId: U(20),
        atMs: T0,
        dealtSeats: 6,
      });
      expect(holdemFacingBetTopShare(nutRiverBig.share)).toBeGreaterThan(
        holdemFacingBetTopShare(baseRiverBig.share)
      );

      // 1-pair bluff-catcher folds against nut-peddler large river bet where baseline / maniac has higher EV
      const board = parseCards('Ah Kd 9c 6s 2d');
      const onePairCatcher = parseCards('Kh Jc');
      const wins = holdemFacingBetRegionWins(onePairCatcher, board)!;
      const nutPrice = holdemFacingBetPrice(wins.wins, nutRiverBig, 180, 80, 0)!;
      const basePrice = holdemFacingBetPrice(wins.wins, baseRiverBig, 180, 80, 0)!;
      expect(nutPrice.value).toBeLessThan(basePrice.value);
      expect(nutPrice.call).toBe(false);
      expect(holdemFacingBetTopShare(nutTurnBig.share)).toBeGreaterThan(0.3);

      // 4b. foldToBigBet scaling on large (>= 0.70 pot) bluffs vs small/medium bluffs
      // Sticky big-bet caller: folds often to small bets (55/80 = 69%), NEVER folds to big bets (4/60 = 6.7%)
      installSyntheticNlhArchetype(U(21), {
        hands: 350,
        tableSizeBucket: 'sh',
        vpipHits: 150,
        pfrHits: 60,
        threeBetOpps: 120,
        threeBetHits: 8,
        stabOpps: 80,
        stabHits: 24,
        bigBetHits: 10,
        smallMedBetHits: 14,
        foldSmOpps: 80,
        foldSmHits: 55,
        foldBgOpps: 60,
        foldBgHits: 4,
      });
      const stickyBigKn = readHoldemSharedOpponentKnowledge(U(21), T0, false, 'short')!;
      const smallBluffMult = holdemSharedDefenderFoldMultiplierOf(stickyBigKn, 0, 0, false, 0.33);
      const bigBluffMultSticky = holdemSharedDefenderFoldMultiplierOf(
        stickyBigKn,
        0,
        0,
        false,
        0.75
      );
      expect(bigBluffMultSticky).toBeLessThan(0.85);
      expect(bigBluffMultSticky).toBeLessThan(smallBluffMult);

      // High-foldToBigBet folder: floats small bets (14/80 = 17.5%), folds heavily to big bets (54/60 = 90%)
      installSyntheticNlhArchetype(U(22), {
        hands: 350,
        tableSizeBucket: 'sh',
        vpipHits: 120,
        pfrHits: 60,
        threeBetOpps: 120,
        threeBetHits: 8,
        stabOpps: 80,
        stabHits: 24,
        bigBetHits: 10,
        smallMedBetHits: 14,
        foldSmOpps: 80,
        foldSmHits: 14,
        foldBgOpps: 60,
        foldBgHits: 54,
      });
      const bigFolderKn = readHoldemSharedOpponentKnowledge(U(22), T0, false, 'short')!;
      const bigBluffMultFolder = holdemSharedDefenderFoldMultiplier(bigFolderKn, 0, 0, false, 0.75);
      expect(bigBluffMultFolder).toBeGreaterThan(1.1);
      expect(bigBluffMultFolder).toBeGreaterThan(bigBluffMultSticky);
      // Two-street called condensation cap still bounds fold multiplier <= 1.12
      expect(
        holdemSharedDefenderFoldMultiplier(bigFolderKn, 2, 0, false, 0.75)
      ).toBeLessThanOrEqual(HOLDEM_SHARED_DEFENDER_TWO_STREET_CAP);

      // End-to-end through holdemBluffRollPeopleFold at 0.75 pot
      const chkHistory: ActionRecord[] = [
        {
          seat: 1,
          userId: U(1),
          stage: 'preflop',
          action: 'raise',
          amount: 6,
          timestamp: T0 - 5000,
        },
        {
          seat: 2,
          userId: U(21),
          stage: 'preflop',
          action: 'call',
          amount: 6,
          timestamp: T0 - 4000,
        },
        { seat: 2, userId: U(21), stage: 'flop', action: 'check', amount: 0, timestamp: T0 - 3000 },
        { seat: 1, userId: U(1), stage: 'flop', action: 'check', amount: 0, timestamp: T0 - 2000 },
        { seat: 2, userId: U(21), stage: 'turn', action: 'check', amount: 0, timestamp: T0 - 1000 },
        { seat: 1, userId: U(1), stage: 'turn', action: 'check', amount: 0, timestamp: T0 - 500 },
      ];
      const emptyRecs = { recent: null, lifetime: null, riverRecent: null, dealtSeats: 6 };
      const foldVsStickyBig = holdemBluffRollPeopleFold('river', chkHistory, 1, 0.75, {
        ...emptyRecs,
        sharedKnowledge: stickyBigKn,
        opponentSeat: 2,
      });
      const foldVsBigFolder = holdemBluffRollPeopleFold('river', chkHistory, 1, 0.75, {
        ...emptyRecs,
        sharedKnowledge: bigFolderKn,
        opponentSeat: 2,
      });
      expect(foldVsBigFolder.fold).toBeGreaterThan(foldVsStickyBig.fold);

      // Exact 1.0 neutrality at prior tier + zero fastRandom consumption
      clearDecisionHud();
      expect(
        holdemSharedAggressorExpansionOf(U(99), T0, false, { street: 'river', betToPot: 0.75 })
      ).toBe(1.0);
      expect(holdemSharedDefenderFoldMultiplierOf(U(99), 0, T0, false, 0.75)).toBe(1.0);
      expect(saveFastRandom()).toBe(seededSnap);
    } finally {
      restoreFastRandom(rngSnap);
    }
  });

  it('5. End-to-end HorseLogic.decide under live production switches: folds 2nd/3rd-pair bluff-catchers vs 6-max TAG 50%-pot river barrel on 4-straight / 3-flush boards and preserves maniac >= prior >= nit ordering', async () => {
    enableBrainTelemetry();
    const liveOpts = (await productionDecideOpts()) as HorseDecideOpts;
    const actionRank = (a: HorseDecision['action']): number =>
      a === 'fold' ? 0 : a === 'call' || a === 'check' ? 1 : 2;

    function buildRiverSpot(cfg: {
      heroCards: string;
      board: string;
      potBeforeBet: number;
      betSize: number;
      turnBarrel: boolean;
    }): { hero: SeatPlayer; gs: HorseGameStateV2 } {
      const villainId = U(50);
      const heroId = U(51);
      const villainPublic: SeatPlayer = {
        seat: 2,
        user_id: villainId,
        username: 'Seat-2',
        stack: 200 - 20 - cfg.betSize,
        bet: cfg.betSize,
        totalInvested: 20 + cfg.betSize,
        cards: [],
        is_folded: false,
        is_all_in: false,
        is_sitting_out: false,
        is_horse: false,
      };
      const heroPublic: SeatPlayer = {
        seat: 5,
        user_id: heroId,
        username: 'Seat-5',
        stack: 200 - 20,
        bet: 0,
        totalInvested: 20,
        cards: [],
        is_folded: false,
        is_all_in: false,
        is_sitting_out: false,
        is_horse: true,
      };
      const foldedSeats: SeatPlayer[] = [1, 3, 4, 6].map((s) => ({
        seat: s,
        user_id: U(60 + s),
        username: `Seat-${s}`,
        stack: 200,
        bet: 0,
        totalInvested: s === 1 ? 1 : 0,
        cards: [],
        is_folded: true,
        is_all_in: false,
        is_sitting_out: false,
        is_horse: true,
      }));
      const hero: SeatPlayer = { ...heroPublic, cards: parseCards(cfg.heroCards) };
      const totalPot = cfg.potBeforeBet + cfg.betSize;
      const history: ActionRecord[] = [
        {
          seat: 2,
          userId: villainId,
          stage: 'preflop',
          action: 'raise',
          amount: 6,
          timestamp: T0 - 30_000,
        },
        {
          seat: 5,
          userId: heroId,
          stage: 'preflop',
          action: 'call',
          amount: 6,
          timestamp: T0 - 29_000,
        },
        {
          seat: 2,
          userId: villainId,
          stage: 'flop',
          action: 'bet',
          amount: 6,
          timestamp: T0 - 20_000,
        },
        {
          seat: 5,
          userId: heroId,
          stage: 'flop',
          action: 'call',
          amount: 6,
          timestamp: T0 - 19_000,
        },
        ...(cfg.turnBarrel
          ? ([
              {
                seat: 2,
                userId: villainId,
                stage: 'turn',
                action: 'bet',
                amount: 8,
                timestamp: T0 - 10_000,
              },
              {
                seat: 5,
                userId: heroId,
                stage: 'turn',
                action: 'call',
                amount: 8,
                timestamp: T0 - 9_000,
              },
            ] as ActionRecord[])
          : ([
              {
                seat: 2,
                userId: villainId,
                stage: 'turn',
                action: 'check',
                amount: 0,
                timestamp: T0 - 10_000,
              },
              {
                seat: 5,
                userId: heroId,
                stage: 'turn',
                action: 'check',
                amount: 0,
                timestamp: T0 - 9_000,
              },
            ] as ActionRecord[])),
        {
          seat: 2,
          userId: villainId,
          stage: 'river',
          action: 'bet',
          amount: cfg.betSize,
          timestamp: T0 - 2_000,
        },
      ];
      const gs = {
        stateSchemaVersion: 1,
        gameVariant: 'nlh',
        gameMode: 'cash',
        format: 'cash',
        bettingStructure: 'no_limit',
        variantRules: horseVariantRulesFor('nlh'),
        stage: 'river',
        bigBlind: 2,
        smallBlind: 1,
        ante: 0,
        bigBlindAnte: false,
        allInOrFold: false,
        bombPot: false,
        boardCount: 1,
        dealerSeat: 5,
        heroSeat: 5,
        currentPlayerSeat: 5,
        dealtSeatIds: [1, 2, 3, 4, 5, 6],
        blindSeats: { smallBlind: 1, bigBlind: 2 },
        pot: totalPot,
        contestablePot: totalPot,
        pots: [{ amount: totalPot, eligiblePlayers: [villainId, heroId] }],
        toCall: cfg.betSize,
        currentBet: cfg.betSize,
        minRaise: cfg.betSize,
        lastRaise: cfg.betSize,
        minRaiseTo: cfg.betSize * 2,
        maxRaiseTo: 180,
        legalActions: ['fold', 'call', 'raise'],
        communityCards: parseCards(cfg.board),
        communityCards2: [],
        communityCards3: [],
        players: [
          foldedSeats[0]!,
          villainPublic,
          foldedSeats[1]!,
          foldedSeats[2]!,
          heroPublic,
          foldedSeats[3]!,
        ],
        humanUserIds: [villainId],
        actionHistory: history,
      } as unknown as HorseGameStateV2;
      return { hero, gs };
    }

    const decideVs = (
      spot: { hero: SeatPlayer; gs: HorseGameStateV2 },
      who: 'nit' | 'prior' | 'tag' | 'maniac'
    ): { decision: HorseDecision; fires: string[] } => {
      clearDecisionHud();
      HorseMind.setDecisionScope(null);
      HorseMind.reset();
      drainFires();

      if (who === 'nit') {
        installSyntheticNlhArchetype(U(50), {
          hands: 400,
          tableSizeBucket: 'sh',
          vpipHits: 64,
          pfrHits: 24,
          threeBetOpps: 150,
          threeBetHits: 3,
          stabOpps: 100,
          stabHits: 14,
          bigBetHits: 3,
          smallMedBetHits: 19,
        });
      } else if (who === 'tag') {
        installSyntheticNlhArchetype(U(50), {
          hands: 1500,
          tableSizeBucket: 'sh',
          vpipHits: 435,
          pfrHits: 390, // 26% PFR
          threeBetOpps: 600,
          threeBetHits: 66, // 11% 3-bet
          stabOpps: 400,
          stabHits: 120,
          bigBetHits: 42,
          smallMedBetHits: 78,
        });
      } else if (who === 'maniac') {
        installSyntheticNlhArchetype(U(50), {
          hands: 500,
          tableSizeBucket: 'sh',
          vpipHits: 390,
          pfrHits: 280, // 56% PFR
          threeBetOpps: 200,
          threeBetHits: 58, // 29% 3-bet
          stabOpps: 200,
          stabHits: 150, // 75% betCheckedTo
          bigBetHits: 115, // 77% bigBetShare
          smallMedBetHits: 35,
        });
      }

      seedFastRandom(20261230);
      seedHorseBetSizeRandom(20261230);
      seedHorseTimingRandom(20261230);
      const scoped = withDecisionFireScope(() =>
        HorseLogic.decide(spot.hero, spot.gs, CASH_PROFILE.style, CASH_PROFILE.mods, {
          ...liveOpts,
          decisionTimeMs: T0,
          observeMind: false,
          telemetry: true,
        })
      );
      const fires = drainFires().map((f) => f.feature);
      return { decision: scoped.value, fires };
    };

    // Spot A: 3rd pair (9d 6d) facing 50% pot river multi-barrel ($20 into $40) on Q-J-9-8-2 4-straight board (#63868803 analogue)
    const fourStraightSpot = buildRiverSpot({
      heroCards: '9d 6d',
      board: 'Qd Jc 9s 8h 2c',
      potBeforeBet: 40,
      betSize: 20,
      turnBarrel: true,
    });
    const tagFourStraight = decideVs(fourStraightSpot, 'tag');
    expect(tagFourStraight.decision.action).toBe('fold');
    expect(tagFourStraight.fires).not.toContain('holdem_river_people_prior_call');

    // Spot B: 4th pair (7d 6c) facing 55% pot river barrel ($22 into $40) on Kh 9h 4h 7s 2d 3-flush board (#63871743 analogue)
    const threeFlushSpot = buildRiverSpot({
      heroCards: '7d 6c',
      board: 'Kh 9h 4h 7s 2d',
      potBeforeBet: 40,
      betSize: 22,
      turnBarrel: true,
    });
    const tagThreeFlush = decideVs(threeFlushSpot, 'tag');
    expect(tagThreeFlush.decision.action).toBe('fold');
    expect(tagThreeFlush.fires).not.toContain('holdem_river_people_prior_call');

    // Spot C: Dry-board bluff-catcher monotonic archetype ordering (`maniac >= prior >= nit` with strict `maniac > nit`)
    const dryCatcherSpots = [
      buildRiverSpot({
        heroCards: 'Qd Tc',
        board: 'Ks Qh 8c 4d 2s',
        potBeforeBet: 30,
        betSize: 22,
        turnBarrel: true,
      }),
      buildRiverSpot({
        heroCards: 'Jd Tc',
        board: 'Ks Jh 8c 4d 2s',
        potBeforeBet: 30,
        betSize: 24,
        turnBarrel: false,
      }),
      buildRiverSpot({
        heroCards: '9d 8s',
        board: 'As Kc 9h 4d 2s',
        potBeforeBet: 30,
        betSize: 21,
        turnBarrel: false,
      }),
    ];

    let strictSeparation = 0;
    for (const [idx, spot] of dryCatcherSpots.entries()) {
      const vsNit = decideVs(spot, 'nit');
      const vsPrior = decideVs(spot, 'prior');
      const vsManiac = decideVs(spot, 'maniac');
      const rNit = actionRank(vsNit.decision.action);
      const rPrior = actionRank(vsPrior.decision.action);
      const rManiac = actionRank(vsManiac.decision.action);
      expect(rManiac, `spot ${idx}: maniac >= prior`).toBeGreaterThanOrEqual(rPrior);
      expect(rPrior, `spot ${idx}: prior >= nit`).toBeGreaterThanOrEqual(rNit);
      if (rManiac > rNit) strictSeparation++;
    }
    expect(strictSeparation).toBeGreaterThanOrEqual(1);
  });
});

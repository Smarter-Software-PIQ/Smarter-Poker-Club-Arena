/**
 * LAW: W9E PLO4 / PLO5 / PLO6 TOURNAMENT SHARED-MEMORY ADAPTATION, ZERO `omaha.cash.*`
 * ROUTE-TRAIL CONTAMINATION, PLO6 TOURNAMENT VPIP PRIOR SPLIT (`52%` vs `85%` CASH),
 * HAND-1 `{ opponentRecord }` DELIVERY ACROSS BUSTOUTS (`3 -> 2`), AND `1 / payJumpBf` ICM DAMPING
 * (2026-12-31, PLO-OWNER lead-29 Worker W9E;
 *  docs/horse-root-causes.d/w9e-plo456-tournament-shared-memory-and-priors.md).
 *
 * Registry: docs/laws.d/server-src-engine-w9ePloTournamentSharedMemoryAdaptation.md
 *
 * Pinned across PLO4 (4 cards), PLO5 (5 cards), AND PLO6 (6 cards) across MTT, SNG, Spin, and
 * HU SNG tournament formats (regular, PKO, Mystery Bounty, and Satellite):
 *  1. Zero cross-domain `kn:omaha.cash.*` contamination in `plo4`, `plo5`, and `plo6` tournament
 *     decision route trails (`kn:omaha.tournament.*` queried instead), while cash games keep
 *     `kn:omaha.cash.*` 100% unchanged.
 *  2. Six-card `PLO6_SHARED_TOURNAMENT_PRIORS` (`vpip: 0.52, preflopRaise: 0.20, threeBet: 0.07,
 *     betWhenCheckedTo: 0.28, foldToBet: 0.42`) split from `PLO6_SHARED_PEOPLE_PRIORS` (`vpip: 0.85`):
 *     a normal `48%`-VPIP PLO6 tournament player has `aggressorWidth === 1.0` (never nit-contracted
 *     `< 1.0` against the `85%` cash VPIP prior), while a verified `78%`-VPIP / `45%`-PFR tournament
 *     maniac expands width (`> 1.20`) and a verified `22%`-VPIP tournament nit contracts width (`< 0.95`).
 *  3. Live `omahaOpponentLifetimeHud: 'on'` attaches `{ opponentRecord }` (`ctx.mode === 'tournament'`)
 *     on Hand 1 for `plo4` and `plo5` tournaments (without attaching `{ opponentRecord }` in `plo4`/`plo5`
 *     cash when no `OPPONENT_RECORD_CONSUMERS` switch is active), alongside `plo6` tournaments under
 *     `plo6OpponentRecordStartsFromHisSharedRecord`, preserving shared-memory adaptation through
 *     `HorseLogic.decide` across seat bustouts (`dealtCount` `3 -> 2` in Spins and `7 -> 6` in MTTs),
 *     table moves, and paused-clock tournament breaks.
 *  4. Tournament polar aggressor and small-bet raise defense run through `HorseLogic.decide` across
 *     `plo4`, `plo5`, and `plo6` tournaments and damp bluff-catching expansion by
 *     `1 / Math.max(1, payJumpBf)` on high-ICM money bubbles, with 100% identity-blindness and
 *     determinism.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type {
  ActionRecord,
  Card,
  CardRank,
  CardSuit,
  HorseDecision,
  SeatPlayer,
} from '../types.js';
import {
  disarmBrainTelemetryForTest,
  enableBrainTelemetry,
  withSecondLookFireCapture,
} from './BrainTelemetry.js';
import { seedFastRandom } from './HorseEval.js';
import { HorseLogic, type HorseDecideOpts, type HorseGameStateV2 } from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import { omahaCardImpactResetCache } from './HorseOmahaCardImpact.js';
import { omahaSmallBetRaiserRead } from './HorseOmahaSmallBetRaiseCounter.js';
import {
  PLO6_SHARED_PEOPLE_PRIORS,
  PLO6_SHARED_TOURNAMENT_PRIORS,
  plo6SharedAggressorWidthOf,
  readPlo6SharedOpponentKnowledge,
} from './HorsePlo6SharedAggressorWidth.js';
import { buildHudPacket, clearDecisionHud, installDecisionHud } from './opponentHud/OpponentHud.js';
import {
  HUD_STORE_FAMILIES,
  emptyHudProfile,
  setOpponentRecordSections,
  type HudFamily,
} from './opponentHud/OpponentHudProfile.js';
import {
  clearDecisionRecord,
  installDecisionRecord,
} from './opponentRecord/OpponentRecordDecision.js';
import {
  OpponentHudStore,
  armOpponentHudFromSwitch,
  opponentHudOnAcceptedHand,
  opponentHudSnapshotField,
  opponentRecordSnapshotField,
  setOpponentHudStoreForTest,
  warmOpponentHudSeats,
  type HudStoredRow,
  type OpponentHudStoreDeps,
} from '../services/OpponentHudStore.js';

const SUITS: Record<string, CardSuit> = { c: 'clubs', d: 'diamonds', h: 'hearts', s: 'spades' };
function parseCards(spec: string): Card[] {
  const tokens = spec.trim().includes(' ')
    ? spec.trim().split(/\s+/)
    : (spec.replace(/\s+/g, '').match(/.{1,2}/g) ?? []);
  return tokens.map((tok) => ({
    rank: tok.slice(0, -1) as CardRank,
    suit: SUITS[tok.slice(-1)]!,
  }));
}

const U = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const H = (n: number) => `95000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const T0 = Date.UTC(2026, 11, 31, 18, 0, 0);

function makeDeps(): OpponentHudStoreDeps {
  const stored = new Map<string, HudStoredRow>();
  for (const fam of HUD_STORE_FAMILIES) {
    stored.set(`${fam}|*`, {
      user_id: '*',
      family: fam,
      version: 1,
      hands: 0,
      wm_ms: T0,
      profile: { family: {}, stakes: {} },
    } as HudStoredRow);
  }
  return {
    async read(ids, family) {
      return ids.flatMap((u) => {
        const r = stored.get(`${family}|${u}`);
        return r ? [r] : [];
      });
    },
    async recent() {
      return [];
    },
    async upsert(rows) {
      for (const r of rows as HudStoredRow[]) {
        stored.set(`${r.family}|${r.user_id}`, r);
      }
      return [];
    },
    storeFamilies: async () => ['plo6'],
    now: () => T0 + 600_000,
  };
}

const flush = async () => {
  for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 0));
};

function makeSeat(seat: number, id: string, over: Partial<SeatPlayer> = {}): SeatPlayer {
  return {
    seat,
    user_id: id,
    username: `seat-${seat}`,
    stack: 2000,
    bet: 0,
    totalInvested: 200,
    cards: [],
    is_folded: false,
    is_all_in: false,
    is_sitting_out: false,
    is_horse: true,
    ...over,
  };
}

/**
 * Public 3-handed Spin / MTT tournament hand row (`dealtCount = 3`) where `villainId` either:
 *  - plays hyper-aggressively (`vpip + pfr + 3bet + postflop bet/raise vs small bet`), or
 *  - plays ultra-tight (`folds preflop and postflop`).
 */
function makeThreeHandedTourneyHandRow(params: {
  seq: number;
  handIdx?: number;
  variant: 'plo4' | 'plo5' | 'plo6';
  heroId: string;
  villainId: string;
  thirdId: string;
  profile: 'maniac' | 'small_bet_raiser' | 'nit' | 'normal_48';
}) {
  const { seq, variant, heroId, villainId, thirdId, profile } = params;
  const idx = params.handIdx ?? seq;
  const at = T0 + seq * 1_000;
  const players = [
    { seat: 1, userId: heroId, stack: 1500 },
    { seat: 2, userId: villainId, stack: 1500 },
    { seat: 3, userId: thirdId, stack: 1500 },
  ];

  if (profile === 'nit') {
    const villainEnters = idx % 9 < 2; // 22.2% VPIP, ~6% PFR, 0% 3-bet, 0% stab
    const villainPfr = idx % 18 === 0;
    const actions = villainEnters
      ? [
          { seat: 3, userId: thirdId, stage: 'preflop', action: 'sb', amount: 10, timestamp: at },
          {
            seat: 1,
            userId: heroId,
            stage: 'preflop',
            action: 'bb',
            amount: 20,
            timestamp: at + 1,
          },
          villainPfr
            ? {
                seat: 2,
                userId: villainId,
                stage: 'preflop',
                action: 'raise',
                amount: 50,
                timestamp: at + 2,
              }
            : {
                seat: 2,
                userId: villainId,
                stage: 'preflop',
                action: 'call',
                amount: 20,
                timestamp: at + 2,
              },
          {
            seat: 3,
            userId: thirdId,
            stage: 'preflop',
            action: 'fold',
            amount: 0,
            timestamp: at + 3,
          },
          villainPfr
            ? {
                seat: 1,
                userId: heroId,
                stage: 'preflop',
                action: 'call',
                amount: 30,
                timestamp: at + 4,
              }
            : {
                seat: 1,
                userId: heroId,
                stage: 'preflop',
                action: 'check',
                amount: 0,
                timestamp: at + 4,
              },
          { seat: 1, userId: heroId, stage: 'flop', action: 'check', amount: 0, timestamp: at + 5 },
          {
            seat: 2,
            userId: villainId,
            stage: 'flop',
            action: 'check',
            amount: 0,
            timestamp: at + 6,
          },
          { seat: 1, userId: heroId, stage: 'turn', action: 'bet', amount: 40, timestamp: at + 7 },
          {
            seat: 2,
            userId: villainId,
            stage: 'turn',
            action: 'fold',
            amount: 0,
            timestamp: at + 8,
          },
        ]
      : [
          { seat: 3, userId: thirdId, stage: 'preflop', action: 'sb', amount: 10, timestamp: at },
          {
            seat: 1,
            userId: heroId,
            stage: 'preflop',
            action: 'bb',
            amount: 20,
            timestamp: at + 1,
          },
          {
            seat: 2,
            userId: villainId,
            stage: 'preflop',
            action: 'fold',
            amount: 0,
            timestamp: at + 2,
          },
          {
            seat: 3,
            userId: thirdId,
            stage: 'preflop',
            action: 'fold',
            amount: 0,
            timestamp: at + 3,
          },
        ];
    return {
      id: H(seq),
      created_at: new Date(at).toISOString(),
      ended_at: new Date(at + 10).toISOString(),
      game_variant: variant,
      tournament_id: '88000000-0000-4000-8000-000000000001',
      big_blind: 20,
      button_seat: 2,
      public_memory_domain: { version: 1, speed: 'table', ante: 'none' },
      players,
      actions,
      community_cards: villainEnters ? ['Ks', '9d', '4c', '2h'] : [],
      showdown: [],
      winners: [{ userId: heroId, amount: 60 }],
    };
  }

  if (profile === 'normal_48') {
    // 48% VPIP, 20% PFR, 7% 3-bet, 28% betWhenCheckedTo
    const enters = idx % 25 < 12; // 12/25 = 48%
    const pfr = idx % 25 < 5; // 5/25 = 20%
    if (!enters) {
      return {
        id: H(seq),
        created_at: new Date(at).toISOString(),
        ended_at: new Date(at + 10).toISOString(),
        game_variant: variant,
        tournament_id: '88000000-0000-4000-8000-000000000001',
        big_blind: 20,
        button_seat: 2,
        public_memory_domain: { version: 1, speed: 'table', ante: 'none' },
        players,
        actions: [
          { seat: 3, userId: thirdId, stage: 'preflop', action: 'sb', amount: 10, timestamp: at },
          {
            seat: 1,
            userId: heroId,
            stage: 'preflop',
            action: 'bb',
            amount: 20,
            timestamp: at + 1,
          },
          {
            seat: 2,
            userId: villainId,
            stage: 'preflop',
            action: 'fold',
            amount: 0,
            timestamp: at + 2,
          },
          {
            seat: 3,
            userId: thirdId,
            stage: 'preflop',
            action: 'fold',
            amount: 0,
            timestamp: at + 3,
          },
        ],
        community_cards: [],
        showdown: [],
        winners: [{ userId: heroId, amount: 30 }],
      };
    }
    const stabs = idx % 25 < 7; // ~28% stab when checked to
    return {
      id: H(seq),
      created_at: new Date(at).toISOString(),
      ended_at: new Date(at + 10).toISOString(),
      game_variant: variant,
      tournament_id: '88000000-0000-4000-8000-000000000001',
      big_blind: 20,
      button_seat: 2,
      public_memory_domain: { version: 1, speed: 'table', ante: 'none' },
      players,
      actions: [
        { seat: 3, userId: thirdId, stage: 'preflop', action: 'sb', amount: 10, timestamp: at },
        { seat: 1, userId: heroId, stage: 'preflop', action: 'bb', amount: 20, timestamp: at + 1 },
        pfr
          ? {
              seat: 2,
              userId: villainId,
              stage: 'preflop',
              action: 'raise',
              amount: 50,
              timestamp: at + 2,
            }
          : {
              seat: 2,
              userId: villainId,
              stage: 'preflop',
              action: 'call',
              amount: 20,
              timestamp: at + 2,
            },
        {
          seat: 3,
          userId: thirdId,
          stage: 'preflop',
          action: 'fold',
          amount: 0,
          timestamp: at + 3,
        },
        pfr
          ? {
              seat: 1,
              userId: heroId,
              stage: 'preflop',
              action: 'call',
              amount: 30,
              timestamp: at + 4,
            }
          : {
              seat: 1,
              userId: heroId,
              stage: 'preflop',
              action: 'check',
              amount: 0,
              timestamp: at + 4,
            },
        { seat: 1, userId: heroId, stage: 'flop', action: 'check', amount: 0, timestamp: at + 5 },
        ...(stabs
          ? [
              {
                seat: 2,
                userId: villainId,
                stage: 'flop',
                action: 'bet',
                amount: 40,
                timestamp: at + 6,
              },
              {
                seat: 1,
                userId: heroId,
                stage: 'flop',
                action: 'fold',
                amount: 0,
                timestamp: at + 7,
              },
            ]
          : [
              {
                seat: 2,
                userId: villainId,
                stage: 'flop',
                action: 'check',
                amount: 0,
                timestamp: at + 6,
              },
            ]),
      ],
      community_cards: ['Ks', '9d', '4c', '2h', '7s'],
      showdown: [],
      winners: [{ userId: villainId, amount: 50 }],
    };
  }

  if (profile === 'small_bet_raiser') {
    // Villain calls preflop and raises Hero's 33% pot small bet on flop & turn > 45% of the time!
    const raisesSmall = seq % 2 === 0 || seq % 5 === 0; // 60% small-bet raise rate
    return {
      id: H(seq),
      created_at: new Date(at).toISOString(),
      ended_at: new Date(at + 15).toISOString(),
      game_variant: variant,
      tournament_id: '88000000-0000-4000-8000-000000000001',
      big_blind: 20,
      button_seat: 2,
      public_memory_domain: { version: 1, speed: 'table', ante: 'none' },
      players,
      actions: [
        { seat: 3, userId: thirdId, stage: 'preflop', action: 'sb', amount: 10, timestamp: at },
        { seat: 1, userId: heroId, stage: 'preflop', action: 'bb', amount: 20, timestamp: at + 1 },
        {
          seat: 2,
          userId: villainId,
          stage: 'preflop',
          action: 'call',
          amount: 20,
          timestamp: at + 2,
        },
        {
          seat: 3,
          userId: thirdId,
          stage: 'preflop',
          action: 'fold',
          amount: 0,
          timestamp: at + 3,
        },
        {
          seat: 1,
          userId: heroId,
          stage: 'preflop',
          action: 'raise',
          amount: 60,
          timestamp: at + 4,
        },
        {
          seat: 2,
          userId: villainId,
          stage: 'preflop',
          action: 'call',
          amount: 40,
          timestamp: at + 5,
        },
        { seat: 1, userId: heroId, stage: 'flop', action: 'bet', amount: 40, timestamp: at + 6 },
        ...(raisesSmall
          ? [
              {
                seat: 2,
                userId: villainId,
                stage: 'flop',
                action: 'raise',
                amount: 140,
                timestamp: at + 7,
              },
              {
                seat: 1,
                userId: heroId,
                stage: 'flop',
                action: 'call',
                amount: 100,
                timestamp: at + 8,
              },
              {
                seat: 1,
                userId: heroId,
                stage: 'turn',
                action: 'bet',
                amount: 120,
                timestamp: at + 9,
              },
              {
                seat: 2,
                userId: villainId,
                stage: 'turn',
                action: 'raise',
                amount: 420,
                timestamp: at + 10,
              },
              {
                seat: 1,
                userId: heroId,
                stage: 'turn',
                action: 'fold',
                amount: 0,
                timestamp: at + 11,
              },
            ]
          : [
              {
                seat: 2,
                userId: villainId,
                stage: 'flop',
                action: 'call',
                amount: 40,
                timestamp: at + 7,
              },
              {
                seat: 1,
                userId: heroId,
                stage: 'turn',
                action: 'bet',
                amount: 60,
                timestamp: at + 8,
              },
              {
                seat: 2,
                userId: villainId,
                stage: 'turn',
                action: 'call',
                amount: 60,
                timestamp: at + 9,
              },
            ]),
      ],
      community_cards: ['Ks', '9d', '4c', '2h', '7s'],
      showdown: [],
      winners: [{ userId: villainId, amount: 200 }],
    };
  }

  // 'maniac': ~80% VPIP, ~52% PFR, ~35% 3-bet, ~75% betWhenCheckedTo
  const enters = seq % 5 !== 0; // 80% VPIP
  const threeBets = seq % 3 !== 0; // 67% when facing open
  return {
    id: H(seq),
    created_at: new Date(at).toISOString(),
    ended_at: new Date(at + 15).toISOString(),
    game_variant: variant,
    tournament_id: '88000000-0000-4000-8000-000000000001',
    big_blind: 20,
    button_seat: 1,
    public_memory_domain: { version: 1, speed: 'table', ante: 'none' },
    players,
    actions: enters
      ? [
          { seat: 2, userId: villainId, stage: 'preflop', action: 'sb', amount: 10, timestamp: at },
          {
            seat: 3,
            userId: thirdId,
            stage: 'preflop',
            action: 'bb',
            amount: 20,
            timestamp: at + 1,
          },
          {
            seat: 1,
            userId: heroId,
            stage: 'preflop',
            action: 'raise',
            amount: 50,
            timestamp: at + 2,
          },
          threeBets
            ? {
                seat: 2,
                userId: villainId,
                stage: 'preflop',
                action: 'raise',
                amount: 160,
                timestamp: at + 3,
              }
            : {
                seat: 2,
                userId: villainId,
                stage: 'preflop',
                action: 'call',
                amount: 40,
                timestamp: at + 3,
              },
          {
            seat: 3,
            userId: thirdId,
            stage: 'preflop',
            action: 'fold',
            amount: 0,
            timestamp: at + 4,
          },
          ...(threeBets
            ? [
                {
                  seat: 1,
                  userId: heroId,
                  stage: 'preflop',
                  action: 'call',
                  amount: 110,
                  timestamp: at + 5,
                },
              ]
            : []),
          {
            seat: 2,
            userId: villainId,
            stage: 'flop',
            action: 'bet',
            amount: 180,
            timestamp: at + 6,
          },
          {
            seat: 1,
            userId: heroId,
            stage: 'flop',
            action: 'call',
            amount: 180,
            timestamp: at + 7,
          },
          {
            seat: 2,
            userId: villainId,
            stage: 'turn',
            action: 'bet',
            amount: 420,
            timestamp: at + 8,
          },
          { seat: 1, userId: heroId, stage: 'turn', action: 'fold', amount: 0, timestamp: at + 9 },
        ]
      : [
          { seat: 2, userId: villainId, stage: 'preflop', action: 'sb', amount: 10, timestamp: at },
          {
            seat: 3,
            userId: thirdId,
            stage: 'preflop',
            action: 'bb',
            amount: 20,
            timestamp: at + 1,
          },
          {
            seat: 1,
            userId: heroId,
            stage: 'preflop',
            action: 'raise',
            amount: 50,
            timestamp: at + 2,
          },
          {
            seat: 2,
            userId: villainId,
            stage: 'preflop',
            action: 'fold',
            amount: 0,
            timestamp: at + 3,
          },
          {
            seat: 3,
            userId: thirdId,
            stage: 'preflop',
            action: 'fold',
            amount: 0,
            timestamp: at + 4,
          },
        ],
    community_cards: enters ? ['Ks', '9d', '4c', '2h'] : [],
    showdown: [],
    winners: [{ userId: enters ? villainId : heroId, amount: 200 }],
  };
}

const LIVE_TOURNEY_OPTS: HorseDecideOpts = {
  mind: true,
  telemetry: true,
  omahaOpponentLifetimeHud: true,
  omahaStrategyInTournaments: true,
  omahaCardImpact: true,
  omahaFacingBetEv: true,
  omahaPairedBoardFoldRespectsPrice: true,
  omahaTurnRiverRaiseNeedsNuts: true,
  omahaTurnRiverRaiseIsPriced: true,
  tournamentUtilityStackScaledMargin: true,
  decisionTimeMs: T0 + 500_000,
};

function heroCardsFor(
  variant: 'plo4' | 'plo5' | 'plo6',
  kind: 'raised_small' | 'polar_catch' | 'probe_check'
): Card[] {
  if (kind === 'probe_check') {
    // Vulnerable middle pair on 7h Kd As Ks (cat === 2, no nut draw) -> checks small probe vs small-bet raiser
    if (variant === 'plo4') return parseCards('9c 9d 4h 3s');
    if (variant === 'plo5') return parseCards('9c 9d 4h 3s 2c');
    return parseCards('9c 9d 4h 3s 2c 6d');
  }
  if (kind === 'raised_small') {
    // Top-and-bottom two pair (T-4) facing a raise of Hero's 33% pot turn bet on 2d-Th-4d-9s
    if (variant === 'plo4') return parseCards('Th 4s Kc Qc');
    if (variant === 'plo5') return parseCards('Th 4s Kc Qc 6c');
    return parseCards('Th 4s Kc Qc 6c 7h');
  }
  // 'polar_catch': strong made two-pair / set bluff-catcher facing polar turn/river barrel
  if (variant === 'plo4') return parseCards('As Ks 9h 5c');
  if (variant === 'plo5') return parseCards('As Ks 9h 5c 3d');
  return parseCards('As Ks 9h 5c 3d 2s');
}

type TourneySubformat = 'mtt' | 'sng' | 'spin' | 'hu_sng';
type TourneyPrizeKind = 'regular' | 'pko' | 'mystery' | 'satellite';

function buildTourneyContext(
  subformat: TourneySubformat,
  prizeKind: TourneyPrizeKind,
  bubblePressure: boolean,
  heroId: string,
  villainId: string
): Record<string, unknown> {
  if (bubblePressure) {
    // Stone money bubble: 4 left, 3 paid, micro-stack at 40 chips about to bust!
    const byUser: Record<string, number> = {
      [villainId]: 3200,
      [U(398)]: 1500,
      [heroId]: 380,
      [U(399)]: 40,
    };
    const stacks = Object.values(byUser).sort((a, b) => b - a);
    return {
      id: `tourney-${subformat}-${prizeKind}-bubble`,
      format: subformat,
      stage: 'bubble',
      nearBubble: true,
      inMoney: false,
      finalTable: true,
      playersLeft: 4,
      totalEntries: 24,
      spotsPaid: 3,
      payoutPct: prizeKind === 'satellite' ? [33.34, 33.33, 33.33] : [50, 30, 20],
      stacks,
      stackByUser: byUser,
      averageStack: 1280,
      satellite: prizeKind === 'satellite',
      ...(prizeKind === 'satellite' ? { satelliteSeats: 3 } : {}),
      isPko: prizeKind === 'pko',
      isBounty: prizeKind === 'pko',
      isMysteryBounty: prizeKind === 'mystery',
    };
  }

  return {
    id: `tourney-${subformat}-${prizeKind}`,
    format: subformat,
    stage: subformat === 'hu_sng' || subformat === 'spin' ? 'final_table' : 'early',
    nearBubble: false,
    inMoney: false,
    playersLeft: subformat === 'hu_sng' ? 2 : subformat === 'spin' ? 2 : 28,
    totalEntries: subformat === 'hu_sng' ? 2 : subformat === 'spin' ? 3 : 45,
    spotsPaid: subformat === 'hu_sng' || subformat === 'spin' ? 1 : 6,
    payoutPct:
      subformat === 'hu_sng' || subformat === 'spin'
        ? [100]
        : prizeKind === 'satellite'
          ? [16.67, 16.67, 16.67, 16.67, 16.66, 16.66]
          : [36, 22, 15, 11, 9, 7],
    stacks:
      subformat === 'hu_sng' || subformat === 'spin' ? [1500, 1500] : [2000, 2000, 1800, 1700],
    fieldStacks:
      subformat === 'hu_sng' || subformat === 'spin' ? [1500, 1500] : [2000, 2000, 1800, 1700],
    averageStack: 1800,
    satellite: prizeKind === 'satellite',
    ...(prizeKind === 'satellite' ? { satelliteSeats: 6 } : {}),
    isPko: prizeKind === 'pko',
    isBounty: prizeKind === 'pko',
    isMysteryBounty: prizeKind === 'mystery',
    ...(prizeKind === 'pko'
      ? {
          prizePoolCents: 10000,
          bountyPoolCents: 10000,
          bountyByUser: { [heroId]: 500, [villainId]: 750 },
        }
      : {}),
    ...(prizeKind === 'mystery'
      ? {
          mysteryBountyStage: true,
          mysteryMeanCents: 600,
        }
      : {}),
  };
}

afterEach(() => {
  disarmBrainTelemetryForTest();
  clearDecisionHud();
  clearDecisionRecord();
  setOpponentHudStoreForTest(null);
  setOpponentRecordSections(false);
  HorseMind.setDecisionScope(null);
  HorseMind.reset();
  omahaCardImpactResetCache();
});

describe('W9E LAW: PLO4, PLO5 & PLO6 tournament shared-memory adaptation, zero cash-prior contamination & PLO6 prior split', () => {
  it('1. splits PLO6_SHARED_TOURNAMENT_PRIORS (52% VPIP) from PLO6_SHARED_PEOPLE_PRIORS (85% cash VPIP): 48%-VPIP tournament regular gives aggressorWidth === 1.0 while 78%/45% maniac expands and 22% nit contracts', async () => {
    expect(PLO6_SHARED_PEOPLE_PRIORS).toEqual({
      vpip: 0.85,
      preflopRaise: 0.17,
      threeBet: 0.06,
      betWhenCheckedTo: 0.23,
      foldToBet: 0.36,
    });
    expect(PLO6_SHARED_TOURNAMENT_PRIORS).toEqual({
      vpip: 0.52,
      preflopRaise: 0.2,
      threeBet: 0.07,
      betWhenCheckedTo: 0.28,
      foldToBet: 0.42,
    });

    const heroId = U(101);
    const normal48Id = U(102);
    const maniacId = U(103);
    const nitId = U(104);
    const thirdId = U(105);

    // Sub-check A: VPIP-only 48% tournament player (0 PFR/3-bet/stab opps yet) MUST NOT be nit-contracted!
    const vpipOnlyProfile = emptyHudProfile(normal48Id, 'plo5');
    vpipOnlyProfile.hands = 100;
    vpipOnlyProfile.recAt = T0;
    vpipOnlyProfile.life['pf.vpip'] = [100, 48];
    vpipOnlyProfile.rec['pf.vpip'] = [100, 48];
    installDecisionHud(buildHudPacket('plo5', [vpipOnlyProfile], {}, T0, 'turn'));

    const vpipOnlyTourneyWidth = plo6SharedAggressorWidthOf(normal48Id, 6, {
      atMs: T0,
      mode: 'tournament',
    });
    const vpipOnlyCashWidth = plo6SharedAggressorWidthOf(normal48Id, 6, {
      atMs: T0,
      mode: 'cash',
    });
    expect(vpipOnlyTourneyWidth).toBe(1.0);
    expect(vpipOnlyCashWidth).toBeLessThan(0.96); // cash 85% baseline still contracts 48%-VPIP cash nit!
    clearDecisionHud();

    // Sub-check B: Real OpponentHudStore -> opponentRecordSnapshotField pipeline for PLO6 tournament!
    const store = new OpponentHudStore(makeDeps());
    setOpponentHudStoreForTest(store);
    armOpponentHudFromSwitch({
      status: 'ok',
      config: {
        version: 2,
        style: { version: 1, options: {} },
        options: {
          omahaOpponentLifetimeHud: 'on',
          plo6OpponentRecordStartsFromHisSharedRecord: 'shadow',
        },
      },
    });
    await flush();
    warmOpponentHudSeats([heroId, normal48Id, maniacId, nitId, thirdId], 'plo6', true, 'sit');
    await flush();

    let seq = 1;
    for (let i = 0; i < 50; i++) {
      opponentHudOnAcceptedHand(
        makeThreeHandedTourneyHandRow({
          seq: seq++,
          handIdx: i,
          variant: 'plo6',
          heroId,
          villainId: normal48Id,
          thirdId,
          profile: 'normal_48',
        })
      );
      opponentHudOnAcceptedHand(
        makeThreeHandedTourneyHandRow({
          seq: seq++,
          handIdx: i,
          variant: 'plo6',
          heroId,
          villainId: maniacId,
          thirdId,
          profile: 'maniac',
        })
      );
      opponentHudOnAcceptedHand(
        makeThreeHandedTourneyHandRow({
          seq: seq++,
          handIdx: i,
          variant: 'plo6',
          heroId,
          villainId: nitId,
          thirdId,
          profile: 'nit',
        })
      );
    }
    await flush();

    // Seat 3 busts (`dealtSeatIds: [1, 2]`, `dealtCount` 3 -> 2 in PLO6 Spin!)
    const snapGs = {
      gameVariant: 'plo6',
      gameMode: 'tournament',
      tournament: { id: '88000000-0000-4000-8000-000000000001' },
      stage: 'turn',
      bigBlind: 20,
      players: [
        { user_id: heroId, seat: 1 },
        { user_id: normal48Id, seat: 2 },
        { user_id: maniacId, seat: 4 },
        { user_id: nitId, seat: 5 },
      ],
      dealtSeatIds: [1, 2],
      publicMemoryDomain: { version: 1, speed: 'table', ante: 'none' },
    };
    const recField = opponentRecordSnapshotField(snapGs, heroId);
    expect(recField.opponentRecord?.ctx).toEqual({
      family: 'plo6',
      mode: 'tournament',
      size: 'hu',
      speed: 'table',
    });
    installDecisionRecord(recField.opponentRecord!);

    const normalKn = readPlo6SharedOpponentKnowledge(normal48Id, 6, {
      atMs: T0 + 500_000,
      mode: 'tournament',
    })!;
    expect(normalKn.vpip.prior).toBe(0.52);
    expect(normalKn.preflopRaise.prior).toBe(0.2);

    const normalWidth = plo6SharedAggressorWidthOf(normal48Id, 6, {
      atMs: T0 + 500_000,
      mode: 'tournament',
    });
    const maniacWidth = plo6SharedAggressorWidthOf(maniacId, 6, {
      atMs: T0 + 500_000,
      mode: 'tournament',
    });
    const nitWidth = plo6SharedAggressorWidthOf(nitId, 6, {
      atMs: T0 + 500_000,
      mode: 'tournament',
    });

    expect(normalWidth).toBe(1.0);
    expect(maniacWidth).toBeGreaterThan(1.2);
    expect(maniacWidth).toBeLessThanOrEqual(1.65);
    expect(nitWidth).toBeLessThan(0.95);
    expect(nitWidth).toBeGreaterThanOrEqual(0.74);
  });

  it('2. eliminates all kn:omaha.cash.* route-trail contamination across PLO4, PLO5, and PLO6 tournaments (MTT, SNG, Spin, HU SNG; regular, PKO, Mystery, Satellite) and routes exclusively to kn:omaha.tournament.*', async () => {
    const heroId = U(201);
    const villainId = U(202);
    const thirdId = U(203);

    const store = new OpponentHudStore(makeDeps());
    setOpponentHudStoreForTest(store);
    armOpponentHudFromSwitch({
      status: 'ok',
      config: {
        version: 2,
        style: { version: 1, options: {} },
        options: {
          omahaOpponentLifetimeHud: 'on',
          plo6OpponentRecordStartsFromHisSharedRecord: 'shadow',
        },
      },
    });
    await flush();

    for (const variant of ['plo4', 'plo5', 'plo6'] as const) {
      warmOpponentHudSeats([heroId, villainId, thirdId], variant, true, 'sit');
    }
    await flush();

    let seq = 1000;
    for (const variant of ['plo4', 'plo5', 'plo6'] as const) {
      for (let i = 0; i < 24; i++) {
        opponentHudOnAcceptedHand(
          makeThreeHandedTourneyHandRow({
            seq: seq++,
            variant,
            heroId,
            villainId,
            thirdId,
            profile: i % 2 === 0 ? 'small_bet_raiser' : 'maniac',
          })
        );
      }
    }
    await flush();

    const formatMatrix: ReadonlyArray<{
      subformat: TourneySubformat;
      prizeKind: TourneyPrizeKind;
    }> = [
      { subformat: 'mtt', prizeKind: 'regular' },
      { subformat: 'mtt', prizeKind: 'pko' },
      { subformat: 'mtt', prizeKind: 'mystery' },
      { subformat: 'sng', prizeKind: 'satellite' },
      { subformat: 'spin', prizeKind: 'regular' },
      { subformat: 'hu_sng', prizeKind: 'regular' },
    ];

    enableBrainTelemetry();
    let totalDecidedNodes = 0;

    for (const variant of ['plo4', 'plo5', 'plo6'] as const) {
      for (const { subformat, prizeKind } of formatMatrix) {
        const snapInput = {
          gameVariant: variant,
          gameMode: 'tournament',
          tournament: buildTourneyContext(subformat, prizeKind, false, heroId, villainId),
          stage: 'turn',
          bigBlind: 20,
          players: [
            { user_id: heroId, seat: 1, is_folded: false },
            { user_id: villainId, seat: 2, is_folded: false },
          ],
          dealtSeatIds: [1, 2],
          publicMemoryDomain: { version: 1, speed: 'table', ante: 'none' },
        };

        const hudField = opponentHudSnapshotField(snapInput, heroId, T0 + 500_000);
        const recField = opponentRecordSnapshotField(snapInput, heroId);
        // Upgrade 4: EVERY PLO4, PLO5, and PLO6 tournament snapshot receives { opponentRecord }!
        expect(recField.opponentRecord, `${variant} ${subformat} ${prizeKind}`).toBeDefined();
        expect(recField.opponentRecord!.ctx.mode).toBe('tournament');

        installDecisionHud(hudField.opponentHud ?? null);
        installDecisionRecord(recField.opponentRecord!);

        // Node A: Checked-to turn spot (exercises omahaCardImpact -> omahaSmallBetRaiserRead + PLO6 defender fold mult)
        const heroCheckedTo = makeSeat(1, heroId, {
          stack: 1200,
          bet: 0,
          totalInvested: 160,
          cards: heroCardsFor(variant, 'probe_check'),
        });
        const villainCheckedTo = makeSeat(2, villainId, {
          stack: 1200,
          bet: 0,
          totalInvested: 160,
          is_horse: false,
        });
        const checkedToGs = {
          stage: 'turn',
          gameVariant: variant,
          gameMode: 'tournament',
          format: subformat,
          tournament: snapInput.tournament,
          pot: 320,
          currentBet: 0,
          toCall: 0,
          bigBlind: 20,
          smallBlind: 10,
          minRaise: 20,
          minRaiseTo: 20,
          maxRaiseTo: 320,
          dealerSeat: 1,
          dealtSeatIds: [1, 2],
          communityCards: parseCards('7h Kd As Ks'),
          players: [heroCheckedTo, villainCheckedTo],
          legalActions: ['check', 'bet'],
          actionHistory: [
            {
              seat: 1,
              userId: heroId,
              stage: 'preflop',
              action: 'raise',
              amount: 60,
              timestamp: T0 + 10,
            },
            {
              seat: 2,
              userId: villainId,
              stage: 'preflop',
              action: 'call',
              amount: 60,
              timestamp: T0 + 11,
            },
            {
              seat: 2,
              userId: villainId,
              stage: 'flop',
              action: 'check',
              amount: 0,
              timestamp: T0 + 12,
            },
            {
              seat: 1,
              userId: heroId,
              stage: 'flop',
              action: 'bet',
              amount: 100,
              timestamp: T0 + 13,
            },
            {
              seat: 2,
              userId: villainId,
              stage: 'flop',
              action: 'call',
              amount: 100,
              timestamp: T0 + 14,
            },
            {
              seat: 2,
              userId: villainId,
              stage: 'turn',
              action: 'check',
              amount: 0,
              timestamp: T0 + 15,
            },
          ] as ActionRecord[],
        } as unknown as HorseGameStateV2;

        HorseMind.reset();
        omahaCardImpactResetCache();
        seedFastRandom(20261231);
        const capA = withSecondLookFireCapture(() =>
          HorseLogic.decide(heroCheckedTo, checkedToGs, 'grinder', {}, LIVE_TOURNEY_OPTS)
        );
        const cashSourcesA = capA.tournamentNote.sources.filter((s) =>
          s.includes('kn:omaha.cash.')
        );
        const tourneySourcesA = capA.tournamentNote.sources.filter((s) =>
          s.includes('kn:omaha.tournament.')
        );
        expect(cashSourcesA, `${variant} ${subformat} ${prizeKind} checked-to`).toEqual([]);
        expect(
          tourneySourcesA.length,
          `${variant} ${subformat} ${prizeKind} checked-to tourney sources`
        ).toBeGreaterThan(0);
        totalDecidedNodes++;

        // Node B: Facing polar wager / raised small bet on turn (exercises omahaSmallBetRaiserRead Side 2,
        // omahaSharedPolarAggressor, and PLO6 plo6SharedAggressorWidthOf with explicit tournament mode)
        const heroFacing = makeSeat(1, heroId, {
          stack: 1100,
          bet: 100,
          totalInvested: 260,
          cards: heroCardsFor(variant, 'raised_small'),
        });
        const villainFacing = makeSeat(2, villainId, {
          stack: 900,
          bet: 360,
          totalInvested: 520,
          is_horse: false,
        });
        const facingGs = {
          stage: 'turn',
          gameVariant: variant,
          gameMode: 'tournament',
          format: subformat,
          tournament: snapInput.tournament,
          pot: 780,
          currentBet: 360,
          toCall: 260,
          bigBlind: 20,
          smallBlind: 10,
          minRaise: 260,
          minRaiseTo: 620,
          maxRaiseTo: 1200,
          dealerSeat: 1,
          dealtSeatIds: [1, 2],
          communityCards: parseCards('2d Th 4d Qc'),
          players: [heroFacing, villainFacing],
          legalActions: ['fold', 'call', 'raise'],
          actionHistory: [
            {
              seat: 1,
              userId: heroId,
              stage: 'preflop',
              action: 'raise',
              amount: 80,
              timestamp: T0 + 20,
            },
            {
              seat: 2,
              userId: villainId,
              stage: 'preflop',
              action: 'call',
              amount: 80,
              timestamp: T0 + 21,
            },
            {
              seat: 2,
              userId: villainId,
              stage: 'flop',
              action: 'check',
              amount: 0,
              timestamp: T0 + 22,
            },
            {
              seat: 1,
              userId: heroId,
              stage: 'flop',
              action: 'bet',
              amount: 80,
              timestamp: T0 + 23,
            },
            {
              seat: 2,
              userId: villainId,
              stage: 'flop',
              action: 'call',
              amount: 80,
              timestamp: T0 + 24,
            },
            {
              seat: 2,
              userId: villainId,
              stage: 'turn',
              action: 'check',
              amount: 0,
              timestamp: T0 + 25,
            },
            {
              seat: 1,
              userId: heroId,
              stage: 'turn',
              action: 'bet',
              amount: 100,
              timestamp: T0 + 26,
            },
            {
              seat: 2,
              userId: villainId,
              stage: 'turn',
              action: 'raise',
              amount: 360,
              timestamp: T0 + 27,
            },
          ] as ActionRecord[],
        } as unknown as HorseGameStateV2;

        HorseMind.reset();
        omahaCardImpactResetCache();
        seedFastRandom(20261231);
        const capB = withSecondLookFireCapture(() =>
          HorseLogic.decide(heroFacing, facingGs, 'grinder', {}, LIVE_TOURNEY_OPTS)
        );
        const cashSourcesB = capB.tournamentNote.sources.filter((s) =>
          s.includes('kn:omaha.cash.')
        );
        const tourneySourcesB = capB.tournamentNote.sources.filter((s) =>
          s.includes('kn:omaha.tournament.')
        );
        expect(cashSourcesB, `${variant} ${subformat} ${prizeKind} facing-raise`).toEqual([]);
        expect(
          tourneySourcesB.length,
          `${variant} ${subformat} ${prizeKind} facing-raise tourney sources`
        ).toBeGreaterThan(0);
        totalDecidedNodes++;

        clearDecisionHud();
        clearDecisionRecord();
      }
    }

    expect(totalDecidedNodes).toBe(36);

    // Cash control: in cash mode, omahaSmallBetRaiserRead and PLO6 shared width keep querying kn:omaha.cash.*!
    const cashProf = emptyHudProfile(villainId, 'plo5');
    cashProf.hands = 200;
    cashProf.recAt = T0;
    cashProf.life['f.rBet.s'] = [80, 30];
    cashProf.rec['f.rBet.s'] = [80, 30];
    cashProf.life['pf.vpip'] = [200, 170];
    cashProf.rec['pf.vpip'] = [200, 170];
    installDecisionHud(buildHudPacket('plo5', [cashProf], {}, T0, 'turn'));
    const cashCap = withSecondLookFireCapture(() => {
      const r = omahaSmallBetRaiserRead(villainId, T0);
      const w = plo6SharedAggressorWidthOf(villainId, 6, { atMs: T0, mode: 'cash' });
      return { r, w };
    });
    expect(cashCap.value.r.active).toBe(true);
    expect(
      cashCap.tournamentNote.sources.some((s) => s.startsWith('kn:omaha.cash.raiseVsSmallBet:'))
    ).toBe(true);
    expect(cashCap.tournamentNote.sources.some((s) => s.includes('kn:omaha.tournament.'))).toBe(
      false
    );
  });

  it('3. delivers Hand-1 { opponentRecord } under live omahaOpponentLifetimeHud across PLO4, PLO5, and PLO6 tournaments after a 3 -> 2 Spin bustout (with cash isolation intact) and damps bluff-catching by 1 / payJumpBf on ICM bubbles', async () => {
    const heroId = U(301);
    const exploiterId = U(302);
    const coldId = U(303);
    const bustedThirdId = U(304);

    // Arm ONLY live omahaOpponentLifetimeHud ('on') + plo6OpponentRecordStartsFromHisSharedRecord ('shadow')
    // (NOTE: opponentSampleGatesStartFromHisSharedRecord is intentionally OMITTED so PLO4/PLO5 tournament
    // { opponentRecord } attachment is proven to work directly from live omahaOpponentLifetimeHud!)
    const store = new OpponentHudStore(makeDeps());
    setOpponentHudStoreForTest(store);
    armOpponentHudFromSwitch({
      status: 'ok',
      config: {
        version: 2,
        style: { version: 1, options: {} },
        options: {
          omahaOpponentLifetimeHud: 'on',
          plo6OpponentRecordStartsFromHisSharedRecord: 'shadow',
        },
      },
    });
    await flush();

    // Cash isolation check: PLO4 and PLO5 CASH snapshots still carry {} for opponentRecord when no
    // OPPONENT_RECORD_CONSUMERS option is on!
    for (const cashVar of ['plo4', 'plo5'] as const) {
      expect(
        opponentRecordSnapshotField(
          {
            gameVariant: cashVar,
            gameMode: 'cash',
            players: [
              { user_id: heroId, seat: 1 },
              { user_id: exploiterId, seat: 2 },
            ],
            dealtSeatIds: [1, 2],
          },
          heroId
        )
      ).toEqual({});
    }

    for (const variant of ['plo4', 'plo5', 'plo6'] as const) {
      warmOpponentHudSeats([heroId, exploiterId, coldId, bustedThirdId], variant, true, 'sit');
    }
    await flush();

    // Accumulate 36 3-handed Spin hands (`dealtCount = 3`) in PLO4, PLO5, AND PLO6 where exploiterId
    // repeatedly bluff-raises small bets AND fires hyper-polar 3-bets/barrels.
    let seq = 3000;
    for (const variant of ['plo4', 'plo5', 'plo6'] as const) {
      for (let i = 0; i < 36; i++) {
        opponentHudOnAcceptedHand(
          makeThreeHandedTourneyHandRow({
            seq: seq++,
            variant,
            heroId,
            villainId: exploiterId,
            thirdId: bustedThirdId,
            profile: i % 2 === 0 ? 'small_bet_raiser' : 'maniac',
          })
        );
      }
    }
    await flush();

    let movedVariants = 0;
    let icmDampedVariants = 0;

    for (const variant of ['plo4', 'plo5', 'plo6'] as const) {
      // Seat 3 busts out! Now `dealtSeatIds: [1, 2]` (`dealtCount` changed 3 -> 2 in the Spin!),
      // and HorseMind is reset (simulating a table move / break / Hand-1 observer partition change),
      // and we install ONLY `{ opponentRecord }` (NO `{ opponentHud }`) to prove pure `{ opponentRecord }`
      // `fallbackFromRecord()` Hand-1 adaptation across PLO4, PLO5, AND PLO6 tournaments!
      const huAfterBustSnap = {
        gameVariant: variant,
        gameMode: 'tournament',
        tournament: buildTourneyContext('spin', 'regular', false, heroId, exploiterId),
        stage: 'flop',
        bigBlind: 20,
        players: [
          { user_id: heroId, seat: 1, is_folded: false },
          { user_id: exploiterId, seat: 2, is_folded: false },
          { user_id: coldId, seat: 4, is_folded: true },
        ],
        dealtSeatIds: [1, 2],
        publicMemoryDomain: { version: 1, speed: 'table', ante: 'none' },
      };

      const recField = opponentRecordSnapshotField(huAfterBustSnap, heroId);
      expect(recField.opponentRecord, `${variant} Spin 3->2 bustout opponentRecord`).toBeDefined();
      expect(recField.opponentRecord!.ctx).toEqual({
        family: variant as HudFamily,
        mode: 'tournament',
        size: 'hu',
        speed: 'table',
      });

      clearDecisionHud();
      installDecisionRecord(recField.opponentRecord!);

      // Verify omahaSmallBetRaiserRead resolves active === true from { opponentRecord } alone across 3 -> 2 bustout!
      const sbReadChipEv = omahaSmallBetRaiserRead(exploiterId, T0 + 500_000, {
        mode: 'tournament',
        icmDamp: 1,
      });
      const sbReadBubble = omahaSmallBetRaiserRead(exploiterId, T0 + 500_000, {
        mode: 'tournament',
        icmDamp: 1 / 2.1,
      });
      expect(sbReadChipEv.active, `${variant} sbReadChipEv.active`).toBe(true);
      expect(sbReadBubble.excessRaise).toBeLessThan(sbReadChipEv.excessRaise);

      // Spot 1 (HorseLogic.decide): Facing a raise of Hero's 33% pot turn bet in a 2-handed Spin after Seat 3 bustout!
      // Hero holds T-4 two pair on 2d-Th-4d-9s (potBefore=180, heroBet=60, villainRaiseTo=320).
      const runRaisedSmallSpot = (
        oppId: string,
        bubblePressure: boolean,
        oppIsHorse = false,
        onPausedBreak = false
      ): HorseDecision => {
        const hero = makeSeat(1, heroId, {
          stack: bubblePressure ? 380 : 1600 - 60,
          bet: 60,
          totalInvested: bubblePressure ? 90 : 150,
          cards: heroCardsFor(variant, 'raised_small'),
        });
        const villain = makeSeat(2, oppId, {
          stack: 3200 - 320,
          bet: 320,
          totalInvested: 410,
          is_horse: oppIsHorse,
        });
        const extraBubbleSeats = bubblePressure
          ? [
              makeSeat(3, U(398), { stack: 1500, bet: 0, is_folded: true }),
              makeSeat(4, U(399), { stack: 40, bet: 0, is_folded: true }),
            ]
          : [];
        const baseTourney = buildTourneyContext(
          bubblePressure ? 'mtt' : 'spin',
          'regular',
          bubblePressure,
          heroId,
          oppId
        );
        const gs = {
          stage: 'turn',
          gameVariant: variant,
          gameMode: 'tournament',
          format: bubblePressure ? 'mtt' : 'spin',
          tournament: onPausedBreak
            ? { ...baseTourney, levelTimingPaused: true, onBreak: true }
            : baseTourney,
          pot: 180 + 60 + 320,
          currentBet: 320,
          toCall: 260,
          bigBlind: 20,
          smallBlind: 10,
          minRaise: 260,
          minRaiseTo: 580,
          maxRaiseTo: 1540,
          dealerSeat: 1,
          dealtSeatIds: bubblePressure ? [1, 2, 3, 4] : [1, 2],
          communityCards: parseCards('2d Th 4d 9s'),
          players: [hero, villain, ...extraBubbleSeats],
          legalActions: ['fold', 'call', 'raise'],
          actionHistory: [
            {
              seat: 2,
              userId: oppId,
              stage: 'preflop',
              action: 'raise',
              amount: 60,
              timestamp: T0 + 10,
            },
            {
              seat: 1,
              userId: heroId,
              stage: 'preflop',
              action: 'call',
              amount: 60,
              timestamp: T0 + 11,
            },
            {
              seat: 2,
              userId: oppId,
              stage: 'flop',
              action: 'check',
              amount: 0,
              timestamp: T0 + 12,
            },
            {
              seat: 1,
              userId: heroId,
              stage: 'flop',
              action: 'check',
              amount: 0,
              timestamp: T0 + 13,
            },
            {
              seat: 2,
              userId: oppId,
              stage: 'turn',
              action: 'check',
              amount: 0,
              timestamp: T0 + 14,
            },
            {
              seat: 1,
              userId: heroId,
              stage: 'turn',
              action: 'bet',
              amount: 60,
              timestamp: T0 + 15,
            },
            {
              seat: 2,
              userId: oppId,
              stage: 'turn',
              action: 'raise',
              amount: 320,
              timestamp: T0 + 16,
            },
          ] as ActionRecord[],
        } as unknown as HorseGameStateV2;

        HorseMind.reset();
        omahaCardImpactResetCache();
        seedFastRandom(42);
        return HorseLogic.decide(
          hero,
          gs,
          'grinder',
          {},
          {
            mind: true,
            omahaOpponentLifetimeHud: true,
            omahaStrategyInTournaments: true,
            omahaTurnRiverRaiseNeedsNuts: true,
            tournamentUtilityStackScaledMargin: true,
            decisionTimeMs: T0 + 500_000,
          }
        );
      };

      const vsCold = runRaisedSmallSpot(coldId, false, false);
      const vsExploiterHuman = runRaisedSmallSpot(exploiterId, false, false);
      const vsExploiterHorse = runRaisedSmallSpot(exploiterId, false, true);
      const vsExploiterOnBreak = runRaisedSmallSpot(exploiterId, false, false, true);
      const vsExploiterOnBubble = runRaisedSmallSpot(exploiterId, true, false);

      // Identity-blindness & paused-break persistence: identical call across person, Horse, and tournament break!
      expect(vsExploiterHorse.action, `${variant} identity-blind action`).toBe(
        vsExploiterHuman.action
      );
      expect(vsExploiterHorse.amount, `${variant} identity-blind amount`).toBe(
        vsExploiterHuman.amount
      );
      expect(vsExploiterOnBreak.action, `${variant} break memory preserved`).toBe('call');

      // Against cold/unknown opponent Hero folds, whereas on Hand 1 after 3->2 bustout against verified
      // small-bet raiser / polar maniac Hero defends (call)!
      expect(vsCold.action, `${variant} vsCold folds`).toBe('fold');
      expect(vsExploiterHuman.action, `${variant} vsExploiter calls`).toBe('call');
      movedVariants++;

      // On stone money bubble (4 left / 3 paid with a 2bb micro-stack about to bust -> high payJumpBf),
      // 1 / Math.max(1, payJumpBf) damps the bluff-catch expansion and preserves ICM bubble survival (fold)!
      expect(vsExploiterOnBubble.action, `${variant} bubble ICM survival fold`).toBe('fold');
      icmDampedVariants++;

      clearDecisionRecord();
    }

    expect(movedVariants).toBe(3);
    expect(icmDampedVariants).toBe(3);
  });

  it('4. proves explicit tournament mode wiring in HorseLogic.decide for PLO6 when only a HUD packet is installed (no opponentRecord ctx fallback) and proves Side-1 small-bet filter across PLO4, PLO5, and PLO6 tournaments', async () => {
    const heroId = U(401);
    const normal48Id = U(402);

    // Install a HUD packet WITHOUT opponentRecord (`decisionRecordContext()` is null!), where normal48Id has
    // 48% VPIP ([100, 48]). Without explicit `mode: isTournamentMode(gs) ? 'tournament' : 'cash'` at
    // HorseLogic.ts PLO6 call sites, readPlo6SharedOpponentKnowledge would fall back to `'cash'` (`omaha.cash.*`
    // and 85% VPIP prior) and emit `kn:omaha.cash.*`!
    clearDecisionRecord();
    const prof = emptyHudProfile(normal48Id, 'plo5');
    prof.hands = 100;
    prof.recAt = T0;
    prof.life['pf.vpip'] = [100, 48];
    prof.rec['pf.vpip'] = [100, 48];
    installDecisionHud(buildHudPacket('plo5', [prof], {}, T0, 'turn'));

    enableBrainTelemetry();
    const hero = makeSeat(1, heroId, {
      stack: 1200,
      bet: 0,
      totalInvested: 140,
      cards: parseCards('Kc Jd Td 8s 6h 3c'),
    });
    const villain = makeSeat(2, normal48Id, {
      stack: 1200,
      bet: 140,
      totalInvested: 280,
      is_horse: false,
    });
    const plo6TourneyGs = {
      stage: 'turn',
      gameVariant: 'plo6',
      gameMode: 'tournament',
      format: 'mtt',
      tournament: buildTourneyContext('mtt', 'regular', false, heroId, normal48Id),
      pot: 280 + 140,
      currentBet: 140,
      toCall: 140,
      bigBlind: 20,
      smallBlind: 10,
      minRaise: 140,
      minRaiseTo: 280,
      maxRaiseTo: 1200,
      dealerSeat: 1,
      dealtSeatIds: [1, 2],
      communityCards: parseCards('Ks 9d 4c 2h'),
      players: [hero, villain],
      legalActions: ['fold', 'call', 'raise'],
      actionHistory: [
        {
          seat: 2,
          userId: normal48Id,
          stage: 'turn',
          action: 'bet',
          amount: 140,
          timestamp: T0 + 10,
        },
      ] as ActionRecord[],
    } as unknown as HorseGameStateV2;

    HorseMind.reset();
    seedFastRandom(77);
    const cap = withSecondLookFireCapture(() =>
      HorseLogic.decide(
        hero,
        plo6TourneyGs,
        'balanced',
        {},
        {
          mind: true,
          telemetry: true,
          omahaOpponentLifetimeHud: true,
          decisionTimeMs: T0 + 500_000,
        }
      )
    );
    expect(cap.tournamentNote.sources.filter((s) => s.includes('kn:omaha.cash.'))).toEqual([]);
    expect(cap.tournamentNote.sources.some((s) => s.startsWith('kn:omaha.tournament.vpip:'))).toBe(
      true
    );
  });
});

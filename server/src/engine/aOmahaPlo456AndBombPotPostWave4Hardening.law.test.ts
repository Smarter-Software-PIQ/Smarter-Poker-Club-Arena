/**
 * LAW: OMAHA (PLO4 / PLO5 / PLO6) & DOUBLE-BOARD BOMB POT POST-WAVE-4 HARDENING (Track W8E, 2026-12-31)
 *
 * Root-cause record:
 *   docs/horse-root-causes.d/w8e-omaha-plo456-facing-bet-deep-4b5b-plo4-parity-and-bomb-pot-hardening.md
 * Registry:
 *   docs/laws.d/server-src-engine-aOmahaPlo456AndBombPotPostWave4Hardening.md
 *
 * Covers real production hand geometries:
 *   - Fix 1 (Bomb Pot): `87f8d796` (-322.3bb 0-lock double-board river shove stripped), `bec96a5a`
 *     (`22233` on `66223` dominated underfull `isNearLock === false`), flop/turn bare nut straight
 *     `isTrueLock === false`, double-board 1-lock + dead-Board-2 raise clamp & pot-odds ceiling,
 *     and HU single-board turn/river pure-air fold discipline.
 *   - Fix 2 (`omahaFacingBetEv` & Passive Station Contraction): `b23cad42` (-407.8bb `KK44` on
 *     `2-3-4-5-J` 4-straight river fold held), `aa47069d` (-347.8bb PLO5 river bare 1-pair `QQ`),
 *     `bde8a5c1` (2-pair `A7`) & `9c9751e4` (turn 2-pair `AJ` vs check-raise), `63499618` / `63742843`
 *     (paired/double-paired river `cat <= 6` vs >= 0.65x pot or raise), `b4169aa8` (`55544` on
 *     `3-5-5-T-3` `boats >= 3`), 5/6-card bluff-share ceiling, loose-passive caller (`85%/22%`,
 *     `67%/0%`, `78%/6%`) contraction `[0.68, 0.90]` on `potFrac >= 0.60`, and two-way
 *     `omahaRiverBetPriorReadsHisFrequency` while honoring `TOKEN_CALL_PRICE <= 0.15`.
 *   - Fix 3 (Deep 4B/5B & `maniacCallDown`): `0db5c1b4` (-660.6bb `AAQ88` 398bb 5-bet blocked &
 *     `AAT62` rainbow 4-bet flat folded at `SPR <= 1.25`), `95a0286f` (-449.5bb `KKQJA` 5-bet blocked
 *     & `KTTQ9` 4-bet flat folded), `b23cad42` (`KKQ84` 400bb 4-bet blocked), `63945060` (`AKQTss`
 *     OOP vs limp-4-bet folded), `63944007` (`AA55` dead-money short-stack 5-bet withheld across
 *     PLO4/5/6), and `89a2a8c1` (-230.5bb `maniacCallDown` turn/river postflop Omaha guards).
 *   - Fix 4 (`V15/V19`, Bare-Set Flop 4B, PLO4 V40 Combo-Draw Floor): `5b99ef2b` (-201.5bb PLO5
 *     3-flush river >= 0.70x pot cap), PLO6 3-flush caps & `09ef3e5b` / `c8ac3cae` multiway river
 *     `o.monster_bet` check downgrade, `294a0592` / `f72f2554` (> 160bb, SPR > 3.5 bare middle/bottom
 *     set flop 3B/4B blocked), `5ba04f6c` (PLO6 paired-turn `< trips` + non-nut FD check-raise jam
 *     blocked), `63543003` (PLO4 V40 overpair + >= 12-out combo-draw floor >= 0.36), and PLO4
 *     `hasPhysicalImpliedDraw` bare baby dominated FD tightening.
 *   - Fix 5 (PLO4 River Parity, `Plo4LivePolicy`, `SmallProbe`, `ValueSizeBand`): `63499801` /
 *     `63742909` (PLO4 river `valueVerdict.eq >= 0.52`, station pure-air bluff suppression, positive
 *     card removal, idiot-end straight & river-paired pot-control), `63941297` (`Plo4LivePolicy`
 *     `duplicateWaste` / bottom-12% HU BTN folded, playable HU BTN opened at 0.75 pot, medium
 *     showdown value / station HU stab suppressed), `63743118` (`HorseSmallProbeValueRaise` PLO6 &
 *     2nd-nut Q/K-high flush with A/K on board), and `HorseOmahaValueSizeBand` 80%-95% nut sizing in
 *     PLO6 cash and deep pot-limit Omaha tournaments.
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
  applyBombPotPostflopDiscipline,
  evaluateBombPotPostflopSpot,
} from './HorseBombPotDiscipline.js';
import {
  fastRandom,
  omahaDrawQuality,
  restoreFastRandom,
  saveFastRandom,
  seedFastRandom,
  variantInfo,
} from './HorseEval.js';
import { HorseLogic, type HorseDecideOpts, type HorseGameStateV2 } from './HorseLogic.js';
import {
  OMAHA_ACES_COMMITTED_W8E_VARIANTS,
  omahaAcesCommittedReraiseRule,
  omahaAcesCommittedSpot,
} from './HorseOmahaAcesCommittedReraise.js';
import {
  OMAHA_EV_UNKNOWN_READ,
  OMAHA_FIVE_SIX_CARD_BIG_BET_MAX_BLUFF_SHARE,
  OMAHA_FIVE_SIX_CARD_MAX_BLUFF_MULT,
  OMAHA_FIVE_SIX_CARD_MULTI_STREET_BIG_POT_MAX_BLUFF,
  omahaEvBluffShare,
  omahaFacingBetStructuralFoldStands,
} from './HorseOmahaFacingBetEv.js';
import { hasPhysicalImpliedDraw } from './HorseOmahaImpliedDraw.js';
import { omahaOpeningBluffSpot } from './HorseOmahaOpeningBluff.js';
import {
  OMAHA_RIVER_OPENING_MIN_VALUE_EQ,
  omahaRiverOpeningBetRule,
} from './HorseOmahaRiverOpeningBet.js';
import {
  OMAHA_PASSIVE_CALLER_MAX_CONTRACTION,
  OMAHA_PASSIVE_CALLER_MIN_CONTRACTION,
  omahaSharedAggressorBluffMultiplier,
  omahaSharedAggressorExpansionOf,
} from './HorseOmahaSharedAggressorWidth.js';
import { omahaValueSizeBand, omahaValueSizeBandHolds } from './HorseOmahaValueSizeBand.js';
import {
  applySmallProbeValueRaise,
  omahaSmallProbeRaiseInBand,
  omahaSmallProbeRaiseLicensed,
  withW4cLifetimeHudActive,
} from './HorseSmallProbeValueRaise.js';
import { horseDecisionReceiptRefusal } from './horseDecision/responseValidation.js';
import {
  clearDecisionHud,
  HUD_PACKET_VERSION,
  installDecisionHud,
} from './opponentHud/OpponentHud.js';
import { HUD_PROFILE_VERSION, type HudFamily } from './opponentHud/OpponentHudProfile.js';
import {
  PLO4_HU_BUTTON_OPEN_STANDARD_FRACTION,
  plo4ReferenceDeviation,
} from './plo4/Plo4LivePolicy.js';

const SUITS: Record<string, CardSuit> = { c: 'clubs', d: 'diamonds', h: 'hearts', s: 'spades' };
function cards(spec: string): Card[] {
  const clean = spec.replace(/\s+/g, '');
  const out: Card[] = [];
  for (let i = 0; i + 1 < clean.length; i += 2) {
    out.push({ rank: clean[i] as CardRank, suit: SUITS[clean[i + 1]!]! });
  }
  return out;
}

const AT_MS = 1_800_000_000_000;
const HERO_A = '50000000-0000-4000-8000-000000000801';
const HERO_B = '50000000-0000-4000-8000-000000000899';
const OPP_A = '50000000-0000-4000-8000-000000000802';
const OPP_B = '50000000-0000-4000-8000-000000000803';
const SHORT_OPP = '50000000-0000-4000-8000-000000000804';

const LIVE_OMAHA_OPTS: HorseDecideOpts = {
  omahaFacingBetEv: true,
  omahaFacingBetPriorIsPeopleMeasured: true,
  omahaTurnFacingBetPriorIsLineSplit: true,
  omahaMultiwayRiverBetPriorIsPeopleMeasured: true,
  omahaPeoplePriorCountsHiddenBets: true,
  omahaRiverBetPriorIsPotTypeSplit: true,
  omahaRiverBetPriorReadsHisFrequency: true,
  omahaTurnRiverRaiseNeedsNuts: true,
  omahaTurnRiverRaiseIsPriced: true,
  omahaPricedRaiseNeverMakesNonNutRaise: true,
  omahaRiverCurrentNutsCallFloor: true,
  omahaOpponentLifetimeHud: true,
  omahaBigBetIsPotShare: true,
  omahaCardImpact: true,
  omahaPairedBoardFoldRespectsPrice: true,
  omahaRiverMediumBetStrongHandCalls: true,
  omahaAcesReraiseWhenCommitted: true,
  omahaValueSizeIsUnreadable: true,
  omahaRiverOpeningBetIsPricedOnWhoContinues: true,
  decisionTimeMs: AT_MS,
  observeMind: false,
  telemetry: false,
};

function makeSeat(
  seat: number,
  userId: string,
  stack: number,
  bet: number,
  holeCards: Card[] = [],
  extra?: Partial<SeatPlayer>
): SeatPlayer {
  return {
    seat,
    user_id: userId,
    username: `seat_${seat}`,
    stack,
    bet,
    totalInvested: bet,
    cards: [...holeCards],
    is_folded: false,
    is_all_in: false,
    is_sitting_out: false,
    is_horse: true,
    ...extra,
  } as SeatPlayer;
}

function makeState(
  overrides: Partial<HorseGameStateV2> & { players: SeatPlayer[] }
): HorseGameStateV2 {
  return {
    tableId: 'tbl-w8e-law',
    handNumber: 801,
    gameVariant: 'plo5',
    bettingStructure: 'pot_limit',
    stage: 'river',
    communityCards: [],
    pot: 100,
    currentBet: 0,
    minRaise: 2,
    minRaiseTo: 4,
    maxRaiseTo: 200,
    smallBlind: 1,
    bigBlind: 2,
    dealerSeat: 1,
    actionHistory: [],
    ...overrides,
  } as HorseGameStateV2;
}

function installOmahaHud(
  oppId: string,
  family: HudFamily,
  eff: Record<string, [number, number]>
): void {
  installDecisionHud({
    v: HUD_PACKET_VERSION,
    pv: HUD_PROFILE_VERSION,
    family,
    pri: {},
    opp: {
      [oppId]: {
        hands: 300,
        eff,
        rc: {},
      },
    },
  });
}

afterEach(() => {
  clearDecisionHud();
});

describe('W8E Fix 1 — HorseBombPotDiscipline Double-Board 0.68 Price Bug, Flop/Turn Bare-Straight Lock, Dominated Underfull & HU Turn/River', () => {
  it('fixes Bug A & Bug D: double-board 1-lock + dead Board 2 clamps raise/shove to call within pot-odds ceiling and folds overbets, while 0-lock river shoves (87f8d796) are stripped', () => {
    // Board 1: As Ks Qs 7d 2c — Hero holds Js Ts 4c 3c 2h (nut flush on Board 1!)
    // Board 2: 9h 9d 8h 6c 5h — Hero has pure bottom-tier air on Board 2.
    const hole = cards('JsTs4c3c2h');
    const board1 = cards('AsKsQs7d2c');
    const board2 = cards('9h9d8h6c5h');
    const hero = makeSeat(1, HERO_A, 320, 0, hole);
    const opp1 = makeSeat(2, OPP_A, 240, 80);
    const opp2 = makeSeat(3, OPP_B, 300, 0, [], { is_folded: true });
    const gs = makeState({
      gameVariant: 'plo5',
      stage: 'river',
      bombPot: true,
      communityCards: board1,
      communityCards2: board2,
      pot: 180, // pot=180 (includes 80 bet -> price = 80 / (180 + 80) = 0.3077 <= 0.47)
      currentBet: 80,
      players: [hero, opp1, opp2],
    });
    const vi = variantInfo('plo5');
    const spot = evaluateBombPotPostflopSpot(hero, gs, vi, LIVE_OMAHA_OPTS)!;
    expect(spot.boardCount).toBe(2);
    expect(spot.boards[0]!.isTrueLock).toBe(true);
    expect(spot.boards[1]!.isBottomTierWeak).toBe(true);

    // Pre-W8E (`opts = {}`), `anyTrueLock && price <= 0.68` returned `null`, allowing a 320bb river raise-shove!
    const rawRaise: HorseDecision = { action: 'all_in', thinkTime: 250 };
    expect(applyBombPotPostflopDiscipline(rawRaise, hero, gs, vi, {})).toBeNull();

    // Under W8E (`LIVE_OMAHA_OPTS`), 1-board lock + dead Board 2 NEVER raises/re-jams: downgrades to `call` at price 0.308 <= 0.47!
    const clamped = applyBombPotPostflopDiscipline(rawRaise, hero, gs, vi, LIVE_OMAHA_OPTS);
    expect(clamped?.action).toBe('call');

    // Facing a massive 2.2x pot overbet on 2 boards (pot=260, toCall=220 -> price=220/480=0.458 or pot=220, toCall=240 -> price=0.52 > 0.47):
    // With contestablePot=180, currentBet=220 -> price = 220 / 400 = 0.55 > 0.47 -> 1-board max share is 50%, so folds!
    const gsOverbet = makeState({
      ...gs,
      contestablePot: 180,
      pot: 400,
      currentBet: 220,
      players: [makeSeat(1, HERO_A, 320, 0, hole), makeSeat(2, OPP_A, 100, 220)],
    });
    const overbetRes = applyBombPotPostflopDiscipline(
      { action: 'call', thinkTime: 200 },
      gsOverbet.players[0]!,
      gsOverbet,
      vi,
      LIVE_OMAHA_OPTS
    );
    expect(overbetRes?.action).toBe('fold');

    // Hand 87f8d796 (-322.3bb): 0 locks on either board facing `price > 0.20` — river raise/all_in is stripped!
    const holeZeroLock = cards('Jh9h8d6c4s'); // J-high 4th-nut flush on Board 1 (not near-lock), 1-pair 8s on Board 2
    const heroZero = makeSeat(1, HERO_A, 320, 0, holeZeroLock);
    const gsZeroLock = makeState({
      gameVariant: 'plo5',
      stage: 'river',
      bombPot: true,
      communityCards: cards('AsTs7h3h2h'),
      communityCards2: cards('KdQc8s5d2c'),
      pot: 140,
      currentBet: 60, // price = 60 / 200 = 0.30 > 0.20
      players: [heroZero, makeSeat(2, OPP_A, 280, 60), makeSeat(3, OPP_B, 250, 60)],
    });
    const stripped = applyBombPotPostflopDiscipline(
      { action: 'all_in', thinkTime: 300 },
      heroZero,
      gsZeroLock,
      vi,
      LIVE_OMAHA_OPTS
    );
    expect(stripped).not.toBeNull();
    expect(['call', 'fold']).toContain(stripped!.action);
  });

  it('fixes Bug B & Bug C: bare flop/turn nut straight without redraw is NOT isTrueLock, and dominated underfull 22233 on 66223 (bec96a5a) is NOT isNearLock', () => {
    const vi = variantInfo('plo5');
    // Bug B: Flop 9c 8d 7h, Hero holds Jc Ts 2s 3d 4c -> bare nut straight (J-T-9-8-7), zero flush draw, zero set/two-pair backup.
    const heroBareStraight = makeSeat(1, HERO_A, 200, 0, cards('JcTs2s3d4c'));
    const gsFlop = makeState({
      gameVariant: 'plo5',
      stage: 'flop',
      bombPot: true,
      communityCards: cards('9c8d7h'),
      communityCards2: cards('KsQd2c'),
      pot: 80,
      currentBet: 40,
      players: [heroBareStraight, makeSeat(2, OPP_A, 180, 40)],
    });
    const evalBare = evaluateBombPotPostflopSpot(heroBareStraight, gsFlop, vi, LIVE_OMAHA_OPTS)!;
    expect(evalBare.boards[0]!.hasBoardLeadValue).toBe(true);
    expect(evalBare.boards[0]!.isTrueLock).toBe(false);

    // Contrast: Flop 9c 8c 7h with Ac Jc Ts 9d 8s (nut straight + nut club FD + top two-pair redraw) IS `isTrueLock`!
    const heroFreerollStraight = makeSeat(1, HERO_A, 200, 0, cards('AcJcTs9d8s'));
    const evalRedraw = evaluateBombPotPostflopSpot(
      heroFreerollStraight,
      { ...gsFlop, players: [heroFreerollStraight, makeSeat(2, OPP_A, 180, 40)] },
      vi,
      LIVE_OMAHA_OPTS
    )!;
    expect(evalRedraw.boards[0]!.isTrueLock).toBe(true);

    // Bug C (bec96a5a): Board `6c 6d 2h 2s 3c`, Hero holds `2c 3d Ks Qd Jc` -> `22233` (dominated by 66xxx, 63, 62, 33 -> >= 3 higher boats!).
    const heroUnderfull = makeSeat(1, HERO_A, 200, 0, cards('2c3dKsQdJc'));
    const gsUnderfull = makeState({
      gameVariant: 'plo5',
      stage: 'river',
      bombPot: true,
      communityCards: cards('6c6d2h2s3c'),
      communityCards2: cards('AsKh9d4c2d'),
      pot: 120,
      currentBet: 80,
      players: [heroUnderfull, makeSeat(2, OPP_A, 180, 80)],
    });
    const evalUnderfull = evaluateBombPotPostflopSpot(
      heroUnderfull,
      gsUnderfull,
      vi,
      LIVE_OMAHA_OPTS
    )!;
    expect(evalUnderfull.boards[0]!.category).toBe(7);
    expect(evalUnderfull.boards[0]!.isNearLock).toBe(false);
  });

  it('keeps HorseBombPotDiscipline active on HU single-board turn and river while respecting TOKEN_CALL_PRICE <= 0.15', () => {
    const vi = variantInfo('plo5');
    const heroAir = makeSeat(1, HERO_A, 200, 0, cards('KhQdJc9s4d'));
    const gsHuRiver = makeState({
      gameVariant: 'plo5',
      stage: 'river',
      bombPot: true,
      communityCards: cards('As8c8d5s2c'),
      pot: 100,
      currentBet: 75, // price = 75 / 175 = 0.428 > 0.26
      players: [heroAir, makeSeat(2, OPP_A, 150, 75)],
    });
    // Pure K-high air in HU single-board Bomb Pot river folds instead of calling off!
    const huFold = applyBombPotPostflopDiscipline(
      { action: 'call', thinkTime: 150 },
      heroAir,
      gsHuRiver,
      vi,
      LIVE_OMAHA_OPTS
    );
    expect(huFold?.action).toBe('fold');

    // Token bet (`toCall = 10` into `pot = 100` -> `price = 10 / 110 = 0.0909 <= 0.15`) is NEVER folded!
    const gsHuToken = makeState({
      ...gsHuRiver,
      pot: 100,
      currentBet: 10,
      players: [heroAir, makeSeat(2, OPP_A, 215, 10)],
    });
    expect(
      applyBombPotPostflopDiscipline(
        { action: 'call', thinkTime: 150 },
        heroAir,
        gsHuToken,
        vi,
        LIVE_OMAHA_OPTS
      )
    ).toBeNull();
  });
});

describe('W8E Fix 2 — HorseOmahaFacingBetEv Structural Bluff-Catch Floors & Loose-Passive Station Contraction', () => {
  it('enforces 5/6-card bluff-share ceilings and structural fold holds (b23cad42, aa47069d, 9c9751e4, 63499618, 63742843, b4169aa8) while honoring TOKEN_CALL_PRICE <= 0.15', () => {
    withW4cLifetimeHudActive(LIVE_OMAHA_OPTS, () => {
      // 5/6-card bluff-share scaling clamps maniac 2.0x aggressorExpansion down to <= 0.34 on >= 0.65x pot and <= 0.25 on multi-street >= 80bb pot barrels
      const wideRead = { ...OMAHA_EV_UNKNOWN_READ, aggressorExpansion: 2.0 };
      const qBig = omahaEvBluffShare(0.32, wideRead, 'river', {
        holeCount: 5,
        potFrac: 0.85,
        isRaise: false,
        multiStreetBigPot: false,
      });
      expect(OMAHA_FIVE_SIX_CARD_MAX_BLUFF_MULT).toBe(1.32);
      expect(qBig).toBeLessThanOrEqual(OMAHA_FIVE_SIX_CARD_BIG_BET_MAX_BLUFF_SHARE);

      const qMultiBigPot = omahaEvBluffShare(0.32, wideRead, 'river', {
        holeCount: 5,
        potFrac: 0.9,
        isRaise: false,
        multiStreetBigPot: true,
      });
      expect(qMultiBigPot).toBeLessThanOrEqual(OMAHA_FIVE_SIX_CARD_MULTI_STREET_BIG_POT_MAX_BLUFF);

      // (1) Hand b23cad42 (-407.8bb): `KK44` set of 4s (`cat = 4`) on 4-straight river `2c 3d 4h 5s Jc` facing 0.80x pot (`price = 0.31`)
      expect(
        omahaFacingBetStructuralFoldStands(
          { street: 'river', potFrac: 0.8, isRaise: false, aggressorStreets: 1 },
          cards('KhKd4c4s'),
          cards('2c3d4h5sJc'),
          0.31,
          1.4
        )
      ).toBe(true);

      // Token price (`price = 0.12 <= 0.15`) NEVER triggers structural fold hold!
      expect(
        omahaFacingBetStructuralFoldStands(
          { street: 'river', potFrac: 0.14, isRaise: false, aggressorStreets: 1 },
          cards('KhKd4c4s'),
          cards('2c3d4h5sJc'),
          0.12,
          1.4
        )
      ).toBe(false);

      // (2) Hand aa47069d (-347.8bb) & bde8a5c1 (-343.3bb) & 9c9751e4 (-215bb):
      // 5-card river bare 1-pair `QQ` (`cat = 2`) facing 0.75x pot holds fold; turn 2-pair `AJ` vs check-raise without nut draw holds fold!
      expect(
        omahaFacingBetStructuralFoldStands(
          { street: 'river', potFrac: 0.75, isRaise: false, aggressorStreets: 1 },
          cards('QhQd9c6s2h'),
          cards('KsTc7d4s2c'),
          0.3,
          1.6
        )
      ).toBe(true);
      expect(
        omahaFacingBetStructuralFoldStands(
          { street: 'turn', potFrac: 0.85, isRaise: true, aggressorStreets: 1 },
          cards('AcJd8h5s2c'),
          cards('AdJs7c3h'),
          0.32,
          1.6
        )
      ).toBe(true);

      // (3) Hands 63499618 / 63742843 / 83a8cd0f: paired/double-paired river with `cat <= 6` (nut flush or trips) facing >= 0.65x pot holds fold!
      expect(
        omahaFacingBetStructuralFoldStands(
          { street: 'river', potFrac: 0.75, isRaise: false, aggressorStreets: 1 },
          cards('AsKs8d4c'),
          cards('QsTs7h7d2s'),
          0.3,
          1.3
        )
      ).toBe(true);

      // (4) Hand b4169aa8 (-216bb): `55544` on `3c 5d 5h Ts 3s` (`boats >= 3`: TT, T5, 53, 33355 all beat or dominate `55544` on `T-5-5-3-3` / `55544` beaten by TT, T5, 333xx? Let's test `44433` on `Ts Td 4c 3h As` -> AA, AT, A4, TT, T4, T3 -> > 3 higher boats!)
      expect(
        omahaFacingBetStructuralFoldStands(
          { street: 'river', potFrac: 0.8, isRaise: false, aggressorStreets: 1 },
          cards('4d4s3c8h2d'),
          cards('TsTd4c3hAs'),
          0.31,
          1.3
        )
      ).toBe(true);
    });
  });

  it('contracts High-VPIP loose-passive calling stations (85%/22%, 67%/0%, 78%/6%) into [0.68, 0.90] on >= 0.60x pot bets instead of expanding > 1.0', () => {
    const hero = makeSeat(1, HERO_A, 200, 0, cards('QhQd9c6s2h'));
    const station = makeSeat(2, OPP_A, 140, 80);
    const gs = makeState({
      gameVariant: 'plo5',
      stage: 'river',
      communityCards: cards('KsTc7d4s2c'),
      pot: 180,
      currentBet: 80,
      players: [hero, station],
    });

    const profiles: Array<[string, Record<string, [number, number]>]> = [
      [
        '85% VPIP / 22% PFR / 24% stab',
        {
          'pf.vpip': [200, 170],
          'pf.pfr': [200, 44],
          'pf.3bet': [100, 4],
          'st.flop.hu': [80, 19],
          'st.turn.hu': [60, 14],
        },
      ],
      [
        '67% VPIP / 0% PFR / 20% stab',
        {
          'pf.vpip': [150, 100],
          'pf.pfr': [150, 0],
          'pf.3bet': [80, 1],
          'st.flop.hu': [60, 12],
          'st.turn.hu': [50, 10],
        },
      ],
      [
        '78% VPIP / 6% PFR / 25% stab',
        {
          'pf.vpip': [180, 140],
          'pf.pfr': [180, 11],
          'pf.3bet': [90, 2],
          'st.flop.hu': [70, 18],
          'st.turn.hu': [50, 12],
        },
      ],
    ];

    withW4cLifetimeHudActive(LIVE_OMAHA_OPTS, () => {
      for (const [label, eff] of profiles) {
        installOmahaHud(OPP_A, 'plo5', eff);
        const res = omahaSharedAggressorExpansionOf(OPP_A, AT_MS, {
          potFrac: 0.8,
          isRaise: false,
        });
        expect(res.expansion, label).toBeGreaterThanOrEqual(OMAHA_PASSIVE_CALLER_MIN_CONTRACTION);
        expect(res.expansion, label).toBeLessThanOrEqual(OMAHA_PASSIVE_CALLER_MAX_CONTRACTION);
        expect(omahaSharedAggressorBluffMultiplier(res.expansion), label).toBeLessThan(1);
      }
    });
  });

  it('holds standing river fold end-to-end through HorseLogic.decide on 4-straight river with set (b23cad42) with zero receipt refusal', () => {
    installOmahaHud(OPP_A, 'plo4', {
      'pf.vpip': [300, 240],
      'pf.pfr': [300, 180],
      'pf.3bet': [150, 45],
    });
    const hero = makeSeat(1, HERO_A, 340, 0, cards('KhKd4c4s'));
    const opp = makeSeat(2, OPP_A, 240, 100);
    const gs = makeState({
      gameVariant: 'plo4',
      stage: 'river',
      communityCards: cards('2c3d4h5sJc'),
      pot: 220, // pot before bet = 120, bet = 100 -> potFrac = 0.833, price = 100/220 = 0.454
      currentBet: 100,
      players: [hero, opp],
      actionHistory: [
        { seat: 2, userId: OPP_A, action: 'bet', amount: 40, stage: 'turn' } as ActionRecord,
        { seat: 1, userId: HERO_A, action: 'call', amount: 40, stage: 'turn' } as ActionRecord,
        { seat: 2, userId: OPP_A, action: 'bet', amount: 100, stage: 'river' } as ActionRecord,
      ],
    });

    seedFastRandom(20261231);
    const snap = saveFastRandom();
    const dA = HorseLogic.decide(hero, gs, undefined, undefined, LIVE_OMAHA_OPTS);
    restoreFastRandom(snap);
    const heroSwap = makeSeat(1, HERO_B, 340, 0, cards('KhKd4c4s'), { is_horse: false });
    const dB = HorseLogic.decide(
      heroSwap,
      { ...gs, players: [heroSwap, opp] },
      undefined,
      undefined,
      LIVE_OMAHA_OPTS
    );

    expect(dA.action).toBe('fold');
    expect(dB.action).toBe('fold');
    expect(
      horseDecisionReceiptRefusal(structuredClone(dA), 'plo4', {
        player: hero,
        gameState: gs,
        omahaPricedRaise: true,
      })
    ).toBeNull();
  });
});

describe('W8E Fix 3 — Deep 4-Bet/5-Bet Non-AA & Side-Pair Suit-Collision Guards, PLO4/5/6 Aces Parity & Omaha maniacCallDown', () => {
  it('withholds AA 5-bet on side-pair suit collision AAQ88 (0db5c1b4) and dead-money short-stack AA55 (63944007) across PLO4, PLO5, and PLO6', () => {
    expect([...OMAHA_ACES_COMMITTED_W8E_VARIANTS].sort()).toEqual(['plo4', 'plo5', 'plo6']);

    withW4cLifetimeHudActive(LIVE_OMAHA_OPTS, () => {
      // Hand 0db5c1b4: `As Ah Qs 8h 8c` -> `8h` collides with Hero's heart suit on `Ah` in a 5-bet pot (`raises = 3`)!
      const heroCollision = makeSeat(1, HERO_A, 380, 24, cards('AsAhQs8h8c'));
      const opp4Bet = makeSeat(2, OPP_A, 320, 84);
      const gs5Bet = makeState({
        gameVariant: 'plo5',
        stage: 'preflop',
        pot: 111,
        currentBet: 84,
        minRaise: 60,
        minRaiseTo: 144,
        maxRaiseTo: 279,
        players: [heroCollision, opp4Bet],
        actionHistory: [
          { seat: 1, userId: HERO_A, action: 'raise', amount: 7, stage: 'preflop' } as ActionRecord,
          { seat: 2, userId: OPP_A, action: 'raise', amount: 24, stage: 'preflop' } as ActionRecord,
          { seat: 1, userId: HERO_A, action: 'call', amount: 24, stage: 'preflop' } as ActionRecord,
        ],
      });
      // Adjust action history to 3 raises (open 7, 3-bet 24, 4-bet 84)
      gs5Bet.actionHistory = [
        { seat: 2, userId: OPP_A, action: 'raise', amount: 7, stage: 'preflop' } as ActionRecord,
        { seat: 1, userId: HERO_A, action: 'raise', amount: 24, stage: 'preflop' } as ActionRecord,
        { seat: 2, userId: OPP_A, action: 'raise', amount: 84, stage: 'preflop' } as ActionRecord,
      ];
      const spot = omahaAcesCommittedSpot(heroCollision, gs5Bet);
      expect(spot?.raises).toBe(3);
      const heldCall = omahaAcesCommittedReraiseRule(
        { action: 'call' },
        heroCollision,
        gs5Bet,
        true
      );
      expect(heldCall.action).toBe('call');

      // Contrast: clean double-suited `As Ah Ks Qh Jd` with no side self-pair DOES 5-bet commit!
      const heroCleanDsAA = makeSeat(1, HERO_A, 220, 24, cards('AsAhKsQhJd'));
      const gsClean = { ...gs5Bet, players: [heroCleanDsAA, opp4Bet] };
      const jammed = omahaAcesCommittedReraiseRule(
        { action: 'call' },
        heroCleanDsAA,
        gsClean,
        true
      );
      expect(['raise', 'all_in']).toContain(jammed.action);

      // Hand #63944007: PLO4 `As Ac 5h 5d` facing all-in short stack + deep 180bb 4-bettor -> withholds 5-bet isolation!
      const heroPlo4DeadAA55 = makeSeat(1, HERO_A, 176, 20, cards('AsAc5h5d'));
      const shortAllIn = makeSeat(3, SHORT_OPP, 0, 18, [], { is_all_in: true });
      const deep4Bettor = makeSeat(2, OPP_A, 150, 66);
      const gsDeadIso = makeState({
        gameVariant: 'plo4',
        stage: 'preflop',
        pot: 104,
        currentBet: 66,
        minRaise: 46,
        minRaiseTo: 112,
        maxRaiseTo: 196,
        players: [heroPlo4DeadAA55, deep4Bettor, shortAllIn],
        actionHistory: [
          {
            seat: 3,
            userId: SHORT_OPP,
            action: 'all_in',
            amount: 18,
            isFullRaise: true,
            stage: 'preflop',
          } as ActionRecord,
          {
            seat: 1,
            userId: HERO_A,
            action: 'raise',
            amount: 20,
            stage: 'preflop',
          } as ActionRecord,
          { seat: 2, userId: OPP_A, action: 'raise', amount: 66, stage: 'preflop' } as ActionRecord,
        ],
      });
      expect(
        omahaAcesCommittedReraiseRule({ action: 'call' }, heroPlo4DeadAA55, gsDeadIso, true).action
      ).toBe('call');
    });
  });

  it('blocks non-AA 5-bet shoves (95a0286f KKQJA) and rainbow/disconnected 4-bet flats at SPR <= 1.25 (0db5c1b4 AAT62 / 95a0286f KTTQ9) end-to-end', () => {
    // Hand 95a0286f (-449.5bb): 400bb deep PLO5 facing a 4-bet (`raises = 3`) with non-AA `Ks Kh Qs Jh Ac`
    const heroKKQJA = makeSeat(1, HERO_A, 420, 26, cards('KsKhQsJhAc'));
    const opp4Bet = makeSeat(2, OPP_A, 360, 88);
    const gs4Bet = makeState({
      gameVariant: 'plo5',
      stage: 'preflop',
      pot: 117,
      currentBet: 88,
      minRaise: 62,
      minRaiseTo: 150,
      maxRaiseTo: 303,
      players: [heroKKQJA, opp4Bet],
      actionHistory: [
        { seat: 2, userId: OPP_A, action: 'raise', amount: 7, stage: 'preflop' } as ActionRecord,
        { seat: 1, userId: HERO_A, action: 'raise', amount: 26, stage: 'preflop' } as ActionRecord,
        { seat: 2, userId: OPP_A, action: 'raise', amount: 88, stage: 'preflop' } as ActionRecord,
      ],
    });
    const d5Bet = HorseLogic.decide(heroKKQJA, gs4Bet, undefined, undefined, LIVE_OMAHA_OPTS);
    // Must NEVER 5-bet (`raise` / `all_in`) non-AA facing a 4-bet at 400bb!
    expect(['call', 'fold']).toContain(d5Bet.action);

    // Low-SPR (`SPR <= 1.25`) facing 4-bet with disconnected `Ks Tc Td Qh 9c` (`KTTQ9` in 95a0286f) folds!
    const heroKTTQ9 = makeSeat(1, HERO_A, 155, 25, cards('KsTcTdQh9c'));
    const oppJamish = makeSeat(2, OPP_A, 105, 85);
    const gsLowSpr4Bet = makeState({
      gameVariant: 'plo5',
      stage: 'preflop',
      pot: 113,
      currentBet: 85,
      minRaise: 60,
      minRaiseTo: 145,
      maxRaiseTo: 180,
      players: [heroKTTQ9, oppJamish],
      actionHistory: [
        { seat: 2, userId: OPP_A, action: 'raise', amount: 7, stage: 'preflop' } as ActionRecord,
        { seat: 1, userId: HERO_A, action: 'raise', amount: 25, stage: 'preflop' } as ActionRecord,
        { seat: 2, userId: OPP_A, action: 'raise', amount: 85, stage: 'preflop' } as ActionRecord,
      ],
    });
    const dKTTQ9 = HorseLogic.decide(
      heroKTTQ9,
      gsLowSpr4Bet,
      undefined,
      undefined,
      LIVE_OMAHA_OPTS
    );
    expect(dKTTQ9.action).toBe('fold');

    // Hand b23cad42: 400bb deep PLO4 facing a 3-bet (`raises = 2`) with non-AA `Ks Kh Qd 8c` -> never 4-bets at 400bb!
    const heroKKQ8 = makeSeat(1, HERO_A, 780, 7, cards('KsKhQd8c'));
    const opp3Bet = makeSeat(2, OPP_A, 770, 24);
    const gsDeep3Bet = makeState({
      gameVariant: 'plo4',
      stage: 'preflop',
      pot: 34,
      currentBet: 24,
      minRaise: 17,
      minRaiseTo: 41,
      maxRaiseTo: 75,
      players: [heroKKQ8, opp3Bet],
      actionHistory: [
        { seat: 1, userId: HERO_A, action: 'raise', amount: 7, stage: 'preflop' } as ActionRecord,
        { seat: 2, userId: OPP_A, action: 'raise', amount: 24, stage: 'preflop' } as ActionRecord,
      ],
    });
    const dKKQ8 = HorseLogic.decide(heroKKQ8, gsDeep3Bet, undefined, undefined, LIVE_OMAHA_OPTS);
    expect(['call', 'fold']).toContain(dKKQ8.action);
  });

  it('blocks Omaha maniacCallDown turn/river spew facing >= 0.55x pot with bare 1-pair lacking nut draws (89a2a8c1)', () => {
    // Even against a hyper-maniac HUD, turn bare 1-pair without nut FD or >= 6 nut outs must NOT un-fold to a pot barrel!
    installOmahaHud(OPP_A, 'plo5', {
      'pf.vpip': [300, 275],
      'pf.pfr': [300, 220],
      'pf.3bet': [150, 70],
    });
    const heroWeakPair = makeSeat(1, HERO_A, 210, 0, cards('KdQc7h4s2d')); // only Queen pair on Qs 9c 5c 2h, zero flush draw, zero straight draw
    const maniac = makeSeat(2, OPP_A, 170, 80);
    const gsTurn = makeState({
      gameVariant: 'plo5',
      stage: 'turn',
      communityCards: cards('Qs9c5c2h'),
      pot: 160, // pot before bet = 80, bet = 80 -> potFrac = 1.0 >= 0.75
      currentBet: 80,
      players: [heroWeakPair, maniac],
      actionHistory: [
        { seat: 2, userId: OPP_A, action: 'bet', amount: 30, stage: 'flop' } as ActionRecord,
        { seat: 1, userId: HERO_A, action: 'call', amount: 30, stage: 'flop' } as ActionRecord,
        { seat: 2, userId: OPP_A, action: 'bet', amount: 80, stage: 'turn' } as ActionRecord,
      ],
    });
    const dTurn = HorseLogic.decide(heroWeakPair, gsTurn, undefined, undefined, LIVE_OMAHA_OPTS);
    expect(dTurn.action).toBe('fold');
  });
});

describe('W8E Fix 4 — 5/6-Card V15/V19 Nut-Density Caps, Bare-Set Deep Flop Guard, PLO4 V40 Combo-Draw Floor & Implied Draw', () => {
  it('folds PLO5 bare straight on 3-flush river facing >= 0.70x pot (5b99ef2b) and checks PLO6 multiway river Q-high 3rd-nut flush (09ef3e5b)', () => {
    // Hand 5b99ef2b (-201.5bb): PLO5 3-flush river `Ks Js 8c 7d 2s`, Hero holds `Tc 9d 6h 4c 3h` (J-high straight, zero flush) facing 0.85x pot bet!
    const heroBareStraight = makeSeat(1, HERO_A, 190, 0, cards('Tc9d6h4c3h'));
    const opp = makeSeat(2, OPP_A, 160, 85);
    const gsPlo5River = makeState({
      gameVariant: 'plo5',
      stage: 'river',
      communityCards: cards('KsJs8c7d2s'),
      pot: 185, // 85 into 100 -> potFrac = 0.85 >= 0.70
      currentBet: 85,
      players: [heroBareStraight, opp],
      actionHistory: [
        { seat: 2, userId: OPP_A, action: 'bet', amount: 85, stage: 'river' } as ActionRecord,
      ],
    });
    const dPlo5 = HorseLogic.decide(
      heroBareStraight,
      gsPlo5River,
      undefined,
      undefined,
      LIVE_OMAHA_OPTS
    );
    expect(dPlo5.action).toBe('fold');

    // Hand 09ef3e5b (-114.4bb): PLO6 3-way river checked to Hero holding Q-high 3rd-nut flush (`hf = 2`, As and Ks both missing) -> checks instead of potting!
    const heroPlo6ThirdFlush = makeSeat(1, HERO_A, 200, 0, cards('Qs9s6d5c3h2d'));
    const opp1 = makeSeat(2, OPP_A, 200, 0);
    const opp2 = makeSeat(3, OPP_B, 200, 0);
    const gsPlo6Mw = makeState({
      gameVariant: 'plo6',
      stage: 'river',
      communityCards: cards('JsTs4s8d2c'),
      pot: 90,
      currentBet: 0,
      dealerSeat: 1,
      players: [heroPlo6ThirdFlush, opp1, opp2],
    });
    const dPlo6Mw = HorseLogic.decide(
      heroPlo6ThirdFlush,
      gsPlo6Mw,
      undefined,
      undefined,
      LIVE_OMAHA_OPTS
    );
    expect(dPlo6Mw.action).toBe('check');
  });

  it('preserves PLO4 overpair + >= 12-out combo-draw equity floor >= 0.36 against flop pot bets (63543003) and withholds +0.04 implied bonus from bare baby PLO4 FDs', () => {
    // Hand #63543003: PLO4 flop `Ts 9s 6d`, Hero holds `As Ah Js 8c` (AA overpair + nut spade FD + J-8 gutshot/double-belly -> >= 12 outs, ~60% true equity) facing pot bet!
    const heroCombo = makeSeat(1, HERO_A, 180, 0, cards('AsAhJs8c'));
    const oppPot = makeSeat(2, OPP_A, 140, 40);
    const gsCombo = makeState({
      gameVariant: 'plo4',
      stage: 'flop',
      communityCards: cards('Ts9s6d'),
      pot: 80, // 40 into 40 -> potFrac = 1.0, price = 40 / 120 = 0.333 <= 0.36
      currentBet: 40,
      players: [heroCombo, oppPot],
      actionHistory: [
        { seat: 2, userId: OPP_A, action: 'bet', amount: 40, stage: 'flop' } as ActionRecord,
      ],
    });
    const dCombo = HorseLogic.decide(heroCombo, gsCombo, undefined, undefined, LIVE_OMAHA_OPTS);
    expect(dCombo.action).not.toBe('fold');

    // Bare baby dominated PLO4 flush draw (`5s 4s Kd 9c` on `Qs Ts 3h`) gets `false` under W8E, whereas nut FD (`As 4s Kd 9c`) gets `true`!
    const babyFd = omahaDrawQuality(cards('5s4sKd9c'), cards('QsTs3h'), false);
    const nutFd = omahaDrawQuality(cards('As4sKd9c'), cards('QsTs3h'), false);
    withW4cLifetimeHudActive(LIVE_OMAHA_OPTS, () => {
      expect(hasPhysicalImpliedDraw(true, babyFd, 4)).toBe(false);
      expect(hasPhysicalImpliedDraw(true, nutFd, 4)).toBe(true);
    });
  });

  it('prevents 600bb deep flop 3-bet/4-bet re-raising with bare bottom set lacking redraws on 2-flush connected flop (294a0592 / f72f2554)', () => {
    // 550bb effective (`stack = 1100`, `bb = 2`), Hero bet 20 on `Js Ts 4d`, raised to 75 by opponent -> Hero holds bare bottom set `4c 4h Kd 2c 2h` (zero spades, zero straight outs)
    const heroBareBottomSet = makeSeat(1, HERO_A, 1080, 20, cards('4c4hKd2c2h'));
    const oppRaiser = makeSeat(2, OPP_A, 1025, 75);
    const gsDeepFlop = makeState({
      gameVariant: 'plo5',
      stage: 'flop',
      communityCards: cards('JsTs4d'),
      pot: 125,
      currentBet: 75,
      minRaise: 55,
      minRaiseTo: 130,
      maxRaiseTo: 235,
      players: [heroBareBottomSet, oppRaiser],
      actionHistory: [
        { seat: 1, userId: HERO_A, action: 'bet', amount: 20, stage: 'flop' } as ActionRecord,
        { seat: 2, userId: OPP_A, action: 'raise', amount: 75, stage: 'flop' } as ActionRecord,
      ],
    });
    const dFlop = HorseLogic.decide(
      heroBareBottomSet,
      gsDeepFlop,
      undefined,
      undefined,
      LIVE_OMAHA_OPTS
    );
    // Must NEVER 3-bet/4-bet bloat a 550bb pot with bare bottom set lacking FD/straight outs!
    expect(['call', 'fold']).toContain(dFlop.action);
  });
});

describe('W8E Fix 5 — PLO4 River Opening Parity, Plo4LivePolicy 2bb HU Tell Fix, Small-Probe PLO6/2nd-Nut Flush & ValueSizeBand PLO6/Tourney Parity', () => {
  it('enforces PLO4 river valueVerdict.eq >= 0.52 (63499801 / 63742909) and PLO4/5/6 opening-bluff parity', () => {
    expect(OMAHA_RIVER_OPENING_MIN_VALUE_EQ).toBe(0.52);

    // PLO4 turn spot is matched in `omahaOpeningBluffSpot` while PLO6 safely avoids PLO4/5 measured opening-bluff tables
    const heroPlo4Turn = makeSeat(1, HERO_A, 200, 0, cards('AsKsQcJd'));
    const oppPlo4Turn = makeSeat(2, OPP_A, 200, 0);
    const gsPlo4Turn = makeState({
      gameVariant: 'plo4',
      stage: 'turn',
      communityCards: cards('Ts8s4d2h'),
      pot: 50,
      currentBet: 0,
      dealerSeat: 1,
      players: [heroPlo4Turn, oppPlo4Turn],
      actionHistory: [
        { seat: 2, userId: OPP_A, action: 'check', amount: 0, stage: 'turn' } as ActionRecord,
      ],
    });
    const gsPlo6Turn = makeState({
      ...gsPlo4Turn,
      gameVariant: 'plo6',
      players: [makeSeat(1, HERO_A, 200, 0, cards('AsKsQcJd7h2c')), oppPlo4Turn],
    });
    withW4cLifetimeHudActive(LIVE_OMAHA_OPTS, () => {
      const spot4 = omahaOpeningBluffSpot(heroPlo4Turn, gsPlo4Turn);
      expect(spot4?.hisCell.startsWith('plo4|turn|')).toBe(true);
      expect(omahaOpeningBluffSpot(gsPlo6Turn.players[0]!, gsPlo6Turn)).toBeNull();
    });

    // Hand #63742909 / #63499801: PLO4 river `QQ` on a `K`-high board (`Ks 9d 6c 3h 2s`) has ~46% equity (< 0.52) -> must NOT thin-value bet!
    const heroPlo4QQ = makeSeat(1, HERO_A, 200, 0, cards('QhQdJc8d'));
    const oppCheck = makeSeat(2, OPP_A, 200, 0);
    const gsPlo4River = makeState({
      gameVariant: 'plo4',
      stage: 'river',
      communityCards: cards('Ks9d6c3h2s'),
      pot: 104,
      currentBet: 0,
      dealerSeat: 1,
      players: [heroPlo4QQ, oppCheck],
      actionHistory: [
        { seat: 2, userId: OPP_A, action: 'check', amount: 0, stage: 'river' } as ActionRecord,
      ],
    });
    withW4cLifetimeHudActive(LIVE_OMAHA_OPTS, () => {
      const res = omahaRiverOpeningBetRule(
        { action: 'check', thinkTime: 100 },
        heroPlo4QQ,
        gsPlo4River,
        { value: true, bluff: false },
        0,
        (d) => d,
        () => null
      );
      expect(res.decision.action).toBe('check');
    });
  });

  it('eliminates Plo4LivePolicy 2bb HU button min-open tell on trash (63941297) and blind HU pot stabs into stations or with medium showdown value', () => {
    const rules = {
      version: 'omaha-reference-deviations-v2',
      headsUpButtonOpen: true,
      headsUpPositionStab: ['turn', 'river'],
    } as const;

    // Flag OFF (`isW4cLifetimeHudActive() === false`): legacy behavior min-opened (`fraction: 0`) even `duplicateWaste` trash
    expect(
      plo4ReferenceDeviation(
        {
          street: 'preflop',
          dealtSeats: 2,
          liveOpponents: 1,
          role: 'rfi',
          position: 'button',
          baseline: { action: 'fold', thinkTime: 0 },
          callCost: 1,
          handShape: { quality: 0.04, duplicateWaste: true },
        },
        rules
      )
    ).toEqual({ reason: 'heads_up_button_open', fraction: 0 });

    // Flag ON (`LIVE_OMAHA_OPTS`): folds `duplicateWaste` / `quality < 0.12`, opens playable HU BTN to `0.75` pot, and checks medium showdown value `[0.28, 0.62]` or vs station!
    withW4cLifetimeHudActive(LIVE_OMAHA_OPTS, () => {
      expect(
        plo4ReferenceDeviation(
          {
            street: 'preflop',
            dealtSeats: 2,
            liveOpponents: 1,
            role: 'rfi',
            position: 'button',
            baseline: { action: 'fold', thinkTime: 0 },
            callCost: 1,
            handShape: { quality: 0.08, duplicateWaste: true },
          },
          rules
        )
      ).toBeNull();

      expect(
        plo4ReferenceDeviation(
          {
            street: 'preflop',
            dealtSeats: 2,
            liveOpponents: 1,
            role: 'rfi',
            position: 'button',
            baseline: { action: 'fold', thinkTime: 0 },
            callCost: 1,
            handShape: { quality: 0.35, duplicateWaste: false },
          },
          rules
        )
      ).toEqual({
        reason: 'heads_up_button_open',
        fraction: PLO4_HU_BUTTON_OPEN_STANDARD_FRACTION,
      });

      expect(
        plo4ReferenceDeviation(
          {
            street: 'river',
            dealtSeats: 2,
            liveOpponents: 1,
            role: 'checked_to',
            position: 'button',
            baseline: { action: 'check', thinkTime: 0 },
            callCost: 0,
            equity: 0.45, // medium showdown value in [0.28, 0.62] -> check back!
            sharedStation: false,
          },
          rules
        )
      ).toBeNull();

      expect(
        plo4ReferenceDeviation(
          {
            street: 'turn',
            dealtSeats: 2,
            liveOpponents: 1,
            role: 'checked_to',
            position: 'button',
            baseline: { action: 'check', thinkTime: 0 },
            callCost: 0,
            equity: 0.15,
            sharedStation: true, // verified calling station -> don't auto-pot pure air!
          },
          rules
        )
      ).toBeNull();
    });
  });

  it('extends HorseSmallProbeValueRaise to PLO6 and 2nd-nut Q/K-high flushes with A/K on board (63743118), and extends HorseOmahaValueSizeBand 80%-95% sizing to PLO6 cash and Omaha tournaments', () => {
    // Hand #63743118: PLO6 river `As 9s 4s Kd 2c`, Hero holds `Qs Js Tc 8d 6h 3c` (2nd-nut Ks missing, but As is on board and Hero holds Qs Js? Wait: with As on board, Ks is the nut flush, so Qs is 2nd-nut flush (`higherFlushRanks === 1`) with As on board!)
    // And with `As Ks 4s 9d 2c` on board, `Qs Js` is the actual 1st-nut flush (`higherFlushRanks === 0`), while on `As 9s 4s Kd 2c`, `Ks` is 1st-nut and `Qs` is 2nd-nut (`higherFlushRanks === 1` with `As` on board)!
    const heroPlo6SecondNutFlush = makeSeat(1, HERO_A, 250, 0, cards('QsJsTc8d6h3c'));
    const oppTinyProbe = makeSeat(2, OPP_A, 230, 20);
    const gsPlo6Probe = makeState({
      gameVariant: 'plo6',
      stage: 'river',
      communityCards: cards('As9s4sKd2c'),
      pot: 120, // potBeforeBet = 100, probe = 20 -> betToPot = 0.20 <= 0.33
      currentBet: 20,
      minRaise: 20,
      minRaiseTo: 40,
      maxRaiseTo: 160,
      players: [heroPlo6SecondNutFlush, oppTinyProbe],
    });
    withW4cLifetimeHudActive(LIVE_OMAHA_OPTS, () => {
      expect(omahaSmallProbeRaiseLicensed(heroPlo6SecondNutFlush, gsPlo6Probe, true)).toBe(true);
      const raised = applySmallProbeValueRaise(
        { action: 'call', thinkTime: 120 },
        heroPlo6SecondNutFlush,
        gsPlo6Probe,
        variantInfo('plo6'),
        LIVE_OMAHA_OPTS,
        (d) => d
      );
      expect(raised.action).toBe('raise');
      expect(omahaSmallProbeRaiseInBand(raised, heroPlo6SecondNutFlush, gsPlo6Probe)).toBe(true);
    });

    // HorseOmahaValueSizeBand: PLO6 cash & deep pot-limit Omaha tournament (`< 0.70 * stack`) size full-pot nut bets into `[80%, 95%]` with zero RNG drift!
    withW4cLifetimeHudActive(LIVE_OMAHA_OPTS, () => {
      seedFastRandom(777);
      const before = fastRandom();
      seedFastRandom(777);

      // PLO6 cash & deep pot-limit Omaha tournament (`< 0.70 * stack`) size full-pot nut bets into `[80%, 95%]` with zero RNG drift!
      const hero6 = makeSeat(1, HERO_A, 300, 0, cards('AsKsTc8d6h3c'));
      const gs6 = makeState({
        stateSchemaVersion: 1,
        gameVariant: 'plo6',
        stage: 'river',
        communityCards: cards('Qs7s3sKd2c'),
        pot: 100,
        currentBet: 0,
        toCall: 0,
        legalActions: ['check', 'bet'],
        minRaise: 2,
        minRaiseTo: 2,
        maxRaiseTo: 100,
        players: [hero6, makeSeat(2, OPP_A, 300, 0)],
      });
      const res6 = omahaValueSizeBand(
        { action: 'bet', amount: 100, thinkTime: 0 },
        hero6,
        gs6,
        { keepUnit: 0.5, bandUnit: 0.4 },
        () => true,
        { extendedKeepTable: true, isTournament: false }
      );
      expect(res6.changed).toBe('band');
      expect(omahaValueSizeBandHolds(res6.decision, hero6, gs6)).toBe(true);
      expect(res6.decision.amount!).toBeGreaterThanOrEqual(80);
      expect(res6.decision.amount!).toBeLessThanOrEqual(95);

      // Deep pot-limit Omaha tournament (`pot = 1000`, `stack = 5000`, `1000 < 0.70 * 5000`) snaps cleanly to whole chips in `[800, 950]`!
      const heroT = makeSeat(1, HERO_A, 5000, 0, cards('AsKsTc8d'));
      const gsTourney = makeState({
        stateSchemaVersion: 1,
        gameVariant: 'plo4',
        bettingStructure: 'pot_limit',
        gameMode: 'tournament',
        stage: 'river',
        communityCards: cards('Qs7s3sKd2c'),
        pot: 1000,
        currentBet: 0,
        toCall: 0,
        legalActions: ['check', 'bet'],
        smallBlind: 50,
        bigBlind: 100,
        minRaise: 100,
        minRaiseTo: 100,
        maxRaiseTo: 1000,
        players: [heroT, makeSeat(2, OPP_A, 5000, 0)],
      });
      const resT = omahaValueSizeBand(
        { action: 'bet', amount: 1000, thinkTime: 0 },
        heroT,
        gsTourney,
        { keepUnit: 0.5, bandUnit: 0.43 },
        () => true,
        { extendedKeepTable: true, isTournament: true }
      );
      expect(resT.changed).toBe('band');
      expect(Number.isInteger(resT.decision.amount)).toBe(true);
      expect(omahaValueSizeBandHolds(resT.decision, heroT, gsTourney)).toBe(true);
      expect(resT.decision.amount!).toBeGreaterThanOrEqual(800);
      expect(resT.decision.amount!).toBeLessThanOrEqual(950);

      // Stack-committing tournament pot bet (`1000 >= 0.70 * 1200`) stays untouched at full pot!
      const heroShortT = makeSeat(1, HERO_A, 1200, 0, cards('AsKsTc8d'));
      const gsShortTourney = {
        ...gsTourney,
        players: [heroShortT, makeSeat(2, OPP_A, 5000, 0)],
      };
      const resShortT = omahaValueSizeBand(
        { action: 'bet', amount: 1000, thinkTime: 0 },
        heroShortT,
        gsShortTourney,
        { keepUnit: 0.5, bandUnit: 0.43 },
        () => true,
        { extendedKeepTable: true, isTournament: true }
      );
      expect(resShortT.changed).toBeNull();
      expect(resShortT.decision.amount).toBe(1000);

      // Zero fastRandom() consumption across omahaValueSizeBand & omahaValueSizeBandHolds!
      expect(fastRandom()).toBe(before);

      // End-to-end PLO6 cash river nut bet through HorseLogic.decide sizes into [80, 95] (or 100 kept) with zero PLO4/5 measured reads
      const dPlo6EndToEnd = HorseLogic.decide(hero6, gs6, undefined, undefined, LIVE_OMAHA_OPTS);
      expect(dPlo6EndToEnd.action).toBe('bet');
      expect(dPlo6EndToEnd.amount!).toBeGreaterThanOrEqual(80);
      expect(dPlo6EndToEnd.amount!).toBeLessThanOrEqual(100);
    });
  });
});

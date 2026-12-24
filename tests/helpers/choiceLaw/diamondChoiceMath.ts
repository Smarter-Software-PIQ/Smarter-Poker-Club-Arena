import { minePrizeV5, roadSurvivesV5 } from './choiceProgressiveGuarantee';
/** Internal game mathematics. Presentation never advertises return percentages. */
import { earnedWheelMinimum } from '../../../src/utils/diamondBonusPayout';
import { hmacSha256Hex, sha256Hex } from '../../../src/utils/wheelFairness';
import {
  CHOICE_PAYOUT_VERSION,
  choiceLossGuarantee,
  MINE_COUNTS,
  mineBoard,
  mineBoardV4,
  RANDOM_SPACE,
  ROAD_LADDER_V4,
  roundedCents,
  type ChoiceProof,
} from '../../../src/utils/diamondChoiceMath';
import type { ChoiceRound } from '../../../src/services/DiamondChoiceService';
import { isRoadCoinVersion, roadCoinEnd, roadCoinPrize, roadCoins } from './roadCoin';

export * from '../../../src/utils/diamondChoiceMath';
/** The name the older proofs know the cent rounding by. */
export { roundedCents as roundedMinePrize } from '../../../src/utils/diamondChoiceMath';
/** One road is dealt today (2026-09-19): twelve streets, 1.10x to 20.00x, so
 * every street sits inside every award's cover. The three risk ladders remain
 * so a sealed round and its replay keep verifying; no new round may name them.
 * Mirrors public.fn_choice_ladder. */
export const ROAD_LADDERS = {
  road: [110, 145, 185, 245, 315, 410, 535, 700, 910, 1180, 1540, 2000],
  steady: [110, 135, 170, 215, 275, 355, 460, 600, 800, 1100, 1600, 2400],
  bold: [150, 220, 330, 500, 800, 1300, 2200, 4000, 7500, 15000],
  extreme: [200, 400, 800, 1600, 3200, 6400, 12800, 25600],
} as const;
export type RoadRisk = keyof typeof ROAD_LADDERS;
/** CONTRACT 4 (Dan, 2026-09-21, R3): the first street is always successful. It
 * pays 0.80x, so the survival identity P(reach) = (0.8B - L)/(prize - L) makes it
 * certain with no special case: (roll + 1)(0.8B - L) <= (0.8B - L) 2^48 for every
 * roll. The player still chooses at street one (bank 0.80x or cross street two)
 * and every street is worth exactly 0.80B. Mirrors public.fn_choice_ladder_v4. */
export const ROAD_LADDERS_V4 = {
  road: ROAD_LADDER_V4,
} as const;
/** The ladder a round's mode names under its sealed contract. A contract-6
 * road has no fixed table: its ladder is its own prizes (roadRoundLadder). */
export function roadLadder(mode: string, payoutVersion?: number): readonly number[] | undefined {
  if ((payoutVersion ?? 0) >= CHOICE_PAYOUT_VERSION)
    return ROAD_LADDERS_V4[mode as keyof typeof ROAD_LADDERS_V4];
  return ROAD_LADDERS[mode as RoadRisk];
}
export function choose(n: number, k: number): bigint {
  if (!Number.isInteger(n) || !Number.isInteger(k) || n < 0 || k < 0 || k > n) return 0n;
  let value = 1n;
  for (let i = 1; i <= Math.min(k, n - k); i++) value = (value * BigInt(n - i + 1)) / BigInt(i);
  return value;
}

/** An exact rational number of chip cents, before unbiased settlement rounding. */
export function minePrize(betChips: number, mines: number, picks: number, minimumPayoutChips = 0) {
  if (
    !Number.isFinite(betChips) ||
    betChips < 0.01 ||
    Math.abs(betChips * 100 - Math.round(betChips * 100)) > 1e-8 ||
    !MINE_COUNTS.includes(mines as (typeof MINE_COUNTS)[number]) ||
    !Number.isInteger(picks) ||
    picks < 1 ||
    picks > 25 - mines
  ) {
    throw new Error('Invalid Mines Prize');
  }
  const betCents = BigInt(Math.round(betChips * 100));
  const minimumCents = BigInt(Math.round(minimumPayoutChips * 100));
  if (minimumCents < 0n || minimumCents * 5n >= betCents * 4n)
    throw new Error('Invalid Mines Prize');
  const surviving = choose(25 - mines, picks);
  return {
    numerator:
      minimumCents * 5n * surviving + (betCents * 4n - minimumCents * 5n) * choose(25, picks),
    denominator: 5n * surviving,
  };
}

/** CONTRACT 4 (Dan, 2026-09-21, R3): the first tile is always a diamond. The
 * board is dealt at the first pick, around it: P(survive k) = C(24-m,k-1)/C(24,k-1),
 * so prize_k = L + (0.8B - L) C(24,k-1)/C(24-m,k-1) and the first gem pays 0.80B.
 * Exact rational chip cents. Mirrors public.fn_choice_prizes_v4 for mines. */
export function minePrizeV4(
  betChips: number,
  mines: number,
  picks: number,
  minimumPayoutChips: number
) {
  if (
    !Number.isFinite(betChips) ||
    betChips < 0.01 ||
    Math.abs(betChips * 100 - Math.round(betChips * 100)) > 1e-8 ||
    !MINE_COUNTS.includes(mines as (typeof MINE_COUNTS)[number]) ||
    !Number.isInteger(picks) ||
    picks < 1 ||
    picks > 25 - mines
  ) {
    throw new Error('Invalid Mines Prize');
  }
  const betCents = BigInt(Math.round(betChips * 100));
  const minimumCents = BigInt(Math.round(minimumPayoutChips * 100));
  if (minimumCents < 0n || minimumCents * 5n >= betCents * 4n)
    throw new Error('Invalid Mines Prize');
  const surviving = choose(24 - mines, picks - 1);
  return {
    numerator:
      minimumCents * 5n * surviving + (betCents * 4n - minimumCents * 5n) * choose(24, picks - 1),
    denominator: 5n * surviving,
  };
}

/** The edge is charged once. Every selectable crossing target has the same expectation. */
export function roadSurvives(
  roll: bigint,
  targetCents: number,
  betChips = 1,
  minimumPayoutChips = 0
) {
  // A target of 80 is contract 4's certain first street; nothing under it exists.
  if (roll < 0n || roll >= RANDOM_SPACE || !Number.isInteger(targetCents) || targetCents < 80) {
    throw new Error('Invalid Crossing Outcome');
  }
  const betCents = BigInt(Math.round(betChips * 100));
  const minimumCents = BigInt(Math.round(minimumPayoutChips * 100));
  if (betCents <= 0n || minimumCents < 0n || minimumCents * 5n >= betCents * 4n)
    throw new Error('Invalid Crossing Outcome');
  return (
    (roll + 1n) * 5n * (betCents * BigInt(targetCents) - 100n * minimumCents) <=
    100n * (4n * betCents - 5n * minimumCents) * RANDOM_SPACE
  );
}

/**
 * The draw this server seed makes: the mine board, or the road roll. The seal
 * itself is checked separately, so a published hash that does not match its
 * seed fails one check rather than two.
 */
async function sealedDrawMatches(proof: ChoiceProof) {
  if (proof.game === 'mines') {
    const board =
      (proof.payout_version ?? 0) >= CHOICE_PAYOUT_VERSION
        ? typeof proof.first_pick === 'number'
          ? await mineBoardV4(
              proof.server_seed,
              proof.client_seed,
              proof.nonce,
              proof.mines,
              proof.first_pick
            )
          : null
        : await mineBoard(proof.server_seed, proof.client_seed, proof.nonce, proof.mines);
    return board !== null && JSON.stringify(board) === JSON.stringify(proof.mine_cells);
  }
  // CONTRACT 6: every street's coin is the one this seed flips, and the road
  // end the receipt states is the first smash among them.
  if (isRoadCoinVersion(proof.payout_version)) {
    if (!Array.isArray(proof.coins) || !proof.coins.length) return false;
    const coins = await roadCoins(
      proof.server_seed,
      proof.client_seed,
      proof.nonce,
      proof.coins.length,
      proof.payout_version
    );
    return (
      JSON.stringify(coins) === JSON.stringify(proof.coins) && proof.road_end === roadCoinEnd(coins)
    );
  }
  const hash = await hmacSha256Hex(proof.server_seed, `${proof.client_seed}:${proof.nonce}:road`);
  return BigInt(`0x${hash.slice(0, 12)}`).toString() === proof.road_roll;
}

/**
 * WHAT A FINISHED ROUND PROVES, CHECK BY CHECK.
 *
 * `seal`    the revealed server seed is the one whose hash was published
 *           before a single street was crossed;
 * `draw`    the sealed draw (the road roll, or the mine board) is the one that
 *           seed makes, and every pick was settled against it;
 * `prizes`  every rung of the printed prize ladder is this stake's own;
 * `payout`  the settled chips are what the sealed rounding draw decided.
 *
 * Each check is independent, so numbers impossible enough to throw fail their
 * own check and still let the other three speak. Nothing here throws, and the
 * caller never needs to know which formula went wrong to say so.
 */
export interface ChoiceVerdict {
  seal: boolean;
  draw: boolean;
  prizes: boolean;
  payout: boolean;
}
export const choiceRoundMeetsTheLaw = (verdict: ChoiceVerdict) =>
  verdict.seal && verdict.draw && verdict.prizes && verdict.payout;
const checked = async (run: () => boolean | Promise<boolean>) => {
  try {
    return await run();
  } catch {
    return false;
  }
};

export async function verifyChoiceRoundDetailed(
  round: Omit<ChoiceRound, 'payout_version'> & {
    payout_version?: number;
  }
): Promise<ChoiceVerdict> {
  const proof = round.proof;
  const nothing = { seal: false, draw: false, prizes: false, payout: false };
  if (!proof || !round.picked.length) return nothing;
  // The contract the round was sealed under decides both ladders and formulas.
  const version = round.payout_version ?? 0;
  const sealedV4 = version >= CHOICE_PAYOUT_VERSION;
  // A coin road (contract 6) is crossing-only and has no fixed table.
  const coinRoad = isRoadCoinVersion(version);
  if (coinRoad && round.game !== 'crossing') return nothing;
  const ladder = roadLadder(round.mode, version) as readonly number[];
  if (round.game === 'crossing' && !coinRoad && !ladder) return nothing;
  const floor = round.minimum_payout_chips ?? 0;
  const stake = () =>
    round.game === 'mines'
      ? (picks: number) =>
          version === 5 || version === 9
            ? minePrizeV5(
                round.bet_chips,
                Number(round.mode),
                picks,
                floor,
                version === 9 ? (round.wheel_minimum_payout_chips ?? 0) : 0
              )
            : sealedV4
              ? minePrizeV4(round.bet_chips, Number(round.mode), picks, floor)
              : minePrize(round.bet_chips, Number(round.mode), picks, floor)
      : coinRoad
        ? (picks: number) => roadCoinPrize(round.bet_chips, floor, picks, version)
        : (picks: number) => ({
            numerator: BigInt(Math.round(round.bet_chips * 100)) * BigInt(ladder[picks - 1]),
            denominator: 100n,
          });
  return {
    seal: await checked(
      async () =>
        (await sha256Hex(proof.server_seed)) === proof.server_seed_hash &&
        // A receipt is sealed under one contract, and says which one it was.
        sealedV4 === (proof.payout_version ?? 0) >= CHOICE_PAYOUT_VERSION &&
        (![5, 9].includes(version) || proof.payout_version === version) &&
        isRoadCoinVersion(version) === isRoadCoinVersion(proof.payout_version) &&
        (!isRoadCoinVersion(version) || proof.payout_version === version)
    ),
    draw: await checked(async () => {
      if (!(await sealedDrawMatches(proof))) return false;
      // CONTRACT 4 mines: the board was dealt around the first pick, and names it.
      if (sealedV4 && round.game === 'mines' && proof.first_pick !== round.picked[0]) return false;
      // CONTRACT 6: one coin per street the round could reach, no more, no fewer.
      if (coinRoad && proof.coins?.length !== round.max_steps) return false;
      for (let i = 0; i < round.picked.length; i++) {
        const safe =
          round.game === 'mines'
            ? !proof.mine_cells.includes(round.picked[i])
            : round.picked[i] === i &&
              (coinRoad
                ? proof.coins![i] === true
                : version === 5
                  ? roadSurvivesV5(BigInt(proof.road_roll), round.prizes, i + 1, floor)
                  : roadSurvives(BigInt(proof.road_roll), ladder[i], round.bet_chips, floor));
        if (safe === (round.status === 'lost' && i === round.picked.length - 1)) return false;
      }
      return true;
    }),
    prizes: await checked(() => {
      const exact = stake();
      for (let i = 0; i < round.prizes.length; i++) {
        const rational = exact(i + 1);
        const chips = Number(rational.numerator) / Number(rational.denominator) / 100;
        if (Math.abs(chips - round.prizes[i]) > Math.max(1, chips) * 1e-10) return false;
      }
      return true;
    }),
    payout: await checked(async () => {
      const wheelFloor = earnedWheelMinimum(round as unknown as Record<string, unknown>) ?? 0;
      if (round.status === 'lost')
        return (
          round.payout_chips ===
          Math.max(
            wheelFloor,
            version === 5 || version === 9 || coinRoad
              ? choiceLossGuarantee(round.prizes, round.picked.length - 1, floor)
              : floor
          )
        );
      if (round.status !== 'cashed') return false;
      const n = round.picked.length;
      const rational = stake()(n);
      const hash = await hmacSha256Hex(
        proof.server_seed,
        `${round.client_seed}:${round.nonce}:rounding:${n}`
      );
      const cents = roundedCents(
        rational.numerator,
        rational.denominator,
        BigInt(`0x${hash.slice(0, 12)}`)
      );
      return (
        Math.max(Number(cents), Math.round(wheelFloor * 100)) ===
        Math.round(round.payout_chips * 100)
      );
    }),
  };
}

/** Checks the selected cells, the complete prize ladder, and the settled chip cents. */
export async function verifyChoiceRound(
  round: Omit<ChoiceRound, 'payout_version'> & {
    payout_version?: number;
  }
) {
  return choiceRoundMeetsTheLaw(await verifyChoiceRoundDetailed(round));
}

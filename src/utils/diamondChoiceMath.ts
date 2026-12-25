/**
 * MINES AND DONKEY CROSS, AS A RECEIPT TELLS THEM.
 *
 * A round carries its own prizes, so the page paints those. What a rung is worth, how
 * likely a street is and how a road is priced are internal figures (owner rulings
 * 2026-12-22 and 2026-12-24): the server works them out and says whether an older round
 * matched them (`proof.checked`). The page checks what it can check without them: the
 * seal, the board or the roll that seed makes, and the rounding of the payment. The
 * whole law lives with its proofs in tests/helpers/choiceLaw.
 */
import { earnedWheelMinimum } from './diamondBonusPayout';
import { isRoadCoinVersion, roadCoinLadderCents } from './roadCoin';
import { hmacSha256Hex, sha256Hex } from './wheelFairness';

export type ChoiceGame = 'crossing' | 'mines';
/** Every road a stored round may name. One is dealt; the other three were retired
 * 2026-09-19 and stay readable. */
export const ROAD_MODES = ['road', 'steady', 'bold', 'extreme'] as const;
/** The prizes painted on the road of contracts 4 and 5, in hundredths of the stake, for
 * a page that has no round and no quote yet. */
export const ROAD_LADDER_V4: readonly number[] = [
  80, 145, 185, 245, 315, 410, 535, 700, 910, 1180, 1540, 2000,
];
/** The contract that first dealt a certain first step (2026-09-21). */
export const CHOICE_PAYOUT_VERSION = 4;
/** The multiples a crossing round paints: its own prizes over its own stake. */
export function roadRoundLadder(round: {
  prizes: readonly number[];
  bet_chips: number;
}): readonly number[] | undefined {
  return round.prizes.length && round.bet_chips > 0
    ? roadCoinLadderCents(round.prizes, round.bet_chips)
    : undefined;
}
/** Six mines are dealt today; five, ten and fifteen remain readable for sealed boards. */
export const MINE_COUNTS = [5, 6, 10, 15] as const;
/** The one setting per game. Nobody chooses a difficulty: the payout carries it.
 * Mirrors public.fn_choice_mode. */
export const CHOICE_MODE = { crossing: 'road', mines: '6' } as const;
/** A sealed draw is one of 2^48 values. */
export const RANDOM_SPACE = 281474976710656n;

/** The rule every loss since contract 5 is paid by: half the last safe prize, and never
 * less than the guaranteed minimum. The player is told it before the round. */
export function choiceLossGuarantee(prizes: readonly number[], safeSteps: number, minimum: number) {
  return Math.max(
    minimum,
    safeSteps > 0 ? Math.ceil((prizes[safeSteps - 1] ?? 0) * 50 - 1e-9) / 100 : 0
  );
}

/** Uniform values use rejection sampling, so a board has no modulo bias. */
export async function mineBoard(
  serverSeed: string,
  clientSeed: string,
  nonce: number,
  mines: number
) {
  if (!MINE_COUNTS.includes(mines as (typeof MINE_COUNTS)[number]))
    throw new Error('Invalid Mine Count');
  const cells = Array.from({ length: 25 }, (_, i) => i);
  let cursor = 0;
  for (let i = 24; i > 0; i--) {
    const range = i + 1;
    const limit = Math.floor(4294967296 / range) * range;
    let value: number;
    do {
      const hash = await hmacSha256Hex(serverSeed, `${clientSeed}:${nonce}:board:${cursor++}`);
      value = Number.parseInt(hash.slice(0, 8), 16);
    } while (value >= limit);
    const j = value % range;
    [cells[i], cells[j]] = [cells[j], cells[i]];
  }
  return cells.slice(0, mines).sort((a, b) => a - b);
}

/** CONTRACT 4: the twenty-four cells other than the first pick, shuffled by the
 * same Fisher-Yates with rejection sampling, on a domain that names the first
 * pick, so the board could not have been known before it and a receipt can
 * reproduce it. Mirrors public.fn_choice_board_v4. */
export async function mineBoardV4(
  serverSeed: string,
  clientSeed: string,
  nonce: number,
  mines: number,
  firstPick: number
) {
  if (!MINE_COUNTS.includes(mines as (typeof MINE_COUNTS)[number]))
    throw new Error('Invalid Mine Count');
  if (!Number.isInteger(firstPick) || firstPick < 0 || firstPick > 24)
    throw new Error('Invalid First Pick');
  const cells = Array.from({ length: 25 }, (_, i) => i).filter((c) => c !== firstPick);
  let cursor = 0;
  for (let i = 23; i > 0; i--) {
    const range = i + 1;
    const limit = Math.floor(4294967296 / range) * range;
    let value: number;
    do {
      const hash = await hmacSha256Hex(
        serverSeed,
        `${clientSeed}:${nonce}:board:${firstPick}:${cursor++}`
      );
      value = Number.parseInt(hash.slice(0, 8), 16);
    } while (value >= limit);
    const j = value % range;
    [cells[i], cells[j]] = [cells[j], cells[i]];
  }
  return cells.slice(0, mines).sort((a, b) => a - b);
}

/** Rounding happens only after the cash-out decision, on an independent sealed draw. */
export function roundedCents(numerator: bigint, denominator: bigint, roll: bigint) {
  if (numerator < 0n || denominator <= 0n || roll < 0n || roll >= RANDOM_SPACE) {
    throw new Error('Invalid Prize Rounding');
  }
  const floor = numerator / denominator;
  const remainder = numerator % denominator;
  return floor + ((roll + 1n) * denominator <= remainder * RANDOM_SPACE ? 1n : 0n);
}

export interface ChoiceProof {
  game: ChoiceGame;
  server_seed: string;
  server_seed_hash: string;
  client_seed: string;
  nonce: number;
  mines: number;
  mine_cells: number[];
  road_roll: string;
  /** Contract 4 mines: the tile the board was dealt around. */
  first_pick?: number | null;
  /** The contract the round was sealed under; absent before 2026-09-21. */
  payout_version?: number;
  /** Contract 6 roads: every street's sealed coin, street one first (true = safe). */
  coins?: boolean[];
  /** Roads: how far the donkey would have got (the first smash, or the road's end). An
   * answer from before 2026-12-24 states it for contracts 6 to 8 only. */
  road_end?: number;
  /** The server drew, priced and paid this round again from its own seed, and says
   * whether all of it matched. Absent on an answer from before 2026-12-24. */
  checked?: boolean;
}

/** Whether the seed makes the board, or the road's roll, the receipt states. A coin road
 * states coins only the server can flip: null, which is "not checked here". */
async function sealedDrawMatches(proof: ChoiceProof): Promise<boolean | null> {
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
  if (isRoadCoinVersion(proof.payout_version)) return null;
  const hash = await hmacSha256Hex(proof.server_seed, `${proof.client_seed}:${proof.nonce}:road`);
  return BigInt(`0x${hash.slice(0, 12)}`).toString() === proof.road_roll;
}

/**
 * WHAT THIS PAGE CHECKED, AND WHAT THE SERVER SAID.
 *
 * `seal`    the revealed seed is the one whose hash was published before play;
 * `draw`    the board or the road's roll is the one that seed makes. Null for a coin
 *           road, whose coins the page cannot flip;
 * `payout`  the chips are the printed prize, rounded by the sealed rounding draw, or
 *           what the printed loss rule pays;
 * `server`  the server's own word that the draw, every move, the ladder and the payment
 *           are this round's. Null when the answer does not say.
 *
 * Nothing here throws, and nothing is said to be checked that was not.
 */
export interface ChoiceVerdict {
  seal: boolean;
  draw: boolean | null;
  payout: boolean;
  server: boolean | null;
}
/** Everything the page checked matched, and the server did not say otherwise. */
export const choiceRoundHolds = (v: ChoiceVerdict) =>
  v.seal && v.draw !== false && v.payout && v.server !== false;
/** The page's own checks matched, and the server says the whole round did. */
export const choiceRoundVerified = (v: ChoiceVerdict) => choiceRoundHolds(v) && v.server === true;

const attempt = async (run: () => Promise<boolean | null>) => {
  try {
    return await run();
  } catch {
    return false;
  }
};

export async function checkChoiceRound(
  round: import('../services/DiamondChoiceService').ChoiceRound
): Promise<ChoiceVerdict> {
  const proof = round.proof;
  if (!proof || !round.picked.length)
    return { seal: false, draw: false, payout: false, server: null };
  const n = round.picked.length;
  const version = round.payout_version ?? 0;
  return {
    seal: (await attempt(
      async () => (await sha256Hex(proof.server_seed)) === proof.server_seed_hash
    )) as boolean,
    draw: await attempt(async () => {
      const made = await sealedDrawMatches(proof);
      if (made !== true || round.game !== 'mines') return made;
      // Every tile opened was a gem, but for the last one of a lost round.
      return round.picked.every(
        (cell, i) =>
          proof.mine_cells.includes(cell) ===
          (round.status === 'lost' && i === round.picked.length - 1)
      );
    }),
    payout: (await attempt(async () => {
      const guarantee = earnedWheelMinimum(round as unknown as Record<string, unknown>) ?? 0;
      const minimum = round.minimum_payout_chips ?? 0;
      if (round.status === 'lost')
        return (
          round.payout_chips ===
          Math.max(
            guarantee,
            version >= 5 ? choiceLossGuarantee(round.prizes, n - 1, minimum) : minimum
          )
        );
      const cents = await bookedCents(round, n);
      return Math.max(cents, Math.round(guarantee * 100)) === Math.round(round.payout_chips * 100);
    })) as boolean,
    server: typeof proof.checked === 'boolean' ? proof.checked : null,
  };
}

/** The printed prize as whole cents: a fraction of a cent goes up or down by the
 * round's own sealed rounding draw. */
async function bookedCents(
  round: { prizes: readonly number[]; proof: ChoiceProof | null },
  step: number
) {
  const proof = round.proof as ChoiceProof;
  const hash = await hmacSha256Hex(
    proof.server_seed,
    `${proof.client_seed}:${proof.nonce}:rounding:${step}`
  );
  // Billionths of a cent keep every digit the receipt prints of a prize.
  const unit = 1_000_000_000n;
  return Number(
    roundedCents(
      BigInt(Math.round(round.prizes[step - 1] * 100 * 1e9)),
      unit,
      BigInt(`0x${hash.slice(0, 12)}`)
    )
  );
}

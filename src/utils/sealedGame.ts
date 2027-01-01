/**
 * A SEALED BONUS GAME (Diamond Spins contract 7, owner rulings 2026-12-22).
 *
 * The server draws and pays the whole game in the transaction that starts it;
 * the page plays that receipt out. Before Start the player sees the prizes this
 * game can pay, from 1.5x to the ceiling it was sealed with. Nothing here knows
 * a chance: the server never sends one, and the draw is checked on the server.
 */
import type { BonusGame } from '../services/DiamondBonusService';
import type { CrashRound } from '../services/DiamondGamesService';
import { CHOICE_MODE } from './diamondChoiceMath';

/** The payout version each game is sealed under from wheel contract 7. */
export const SEALED_PAYOUT_VERSION = { plinko: 5, crash: 8, crossing: 10, mines: 11 } as const;
/** The tiers each table has: Plinko by distance from the centre, the rest in play order. */
const SEALED_TIERS = { plinko: 9, crash: 10, crossing: 12, mines: 8 } as const;
/** The board a sealed Plinko batch is dealt. */
export const SEALED_PLINKO_TABLE = 8;
/** Every prize starts at 1.5x and none is sealed above 50x. */
// server-limit-ok: a rule of this sealed contract; another floor arrives as another payout_version.
export const SEALED_FLOOR_CENTS = 150;
export const SEALED_TOP_CENTS = 5000;

export interface SealedQuote {
  game: BonusGame;
  payoutVersion: number;
  stakeDiamonds: number;
  guaranteeChips: number;
  /** The most this game can pay, in hundredths of its stake. */
  ceilingCents: number;
  /** Every prize of this game in hundredths of its stake, lowest first. */
  ladderCents: number[];
  growthK: number;
  /** The server's own reason this game cannot start right now, or null. */
  closed: 'break' | 'closed' | null;
}

const whole = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n);
const cents = (n: unknown): n is number =>
  typeof n === 'number' &&
  Number.isFinite(n) &&
  n >= 0 &&
  Math.abs(n * 100 - Math.round(n * 100)) < 1e-6;
/** 1.5x of the stake, which on an even stake is always a whole cent. */
const guaranteeCents = (stake: number, rate: number) => (stake * 150) / rate;

function validLadder(game: BonusGame, ladder: unknown, ceiling: unknown): ladder is number[] {
  return (
    Array.isArray(ladder) &&
    ladder.length === SEALED_TIERS[game] &&
    ladder.every(whole) &&
    ladder[0] === SEALED_FLOOR_CENTS &&
    ladder.every((c, i) => i === 0 || c >= ladder[i - 1]) &&
    ladder[ladder.length - 1] === ceiling &&
    Number(ceiling) >= 2000 &&
    Number(ceiling) <= SEALED_TOP_CENTS
  );
}

/** What the server will seal this award under, or a refusal to show it. */
export function parseSealedQuote(
  g: Record<string, unknown>,
  award: { base_diamonds: number; entry_diamonds: number; cap_cents: number },
  game: BonusGame
): SealedQuote {
  const rate = Number(
    g.diamonds_per_chip ?? (g.config as Record<string, unknown> | undefined)?.diamonds_per_chip
  );
  const growth = Number((g.config as Record<string, unknown> | undefined)?.growth_k ?? 0.05);
  const guarantee = Number(g.wheel_minimum_payout_chips);
  if (
    g.sealed !== true ||
    g.wheel_contract_version !== 7 ||
    g.payout_version !== SEALED_PAYOUT_VERSION[game] ||
    !whole(rate) ||
    rate < 1 ||
    g.bet_diamonds !== award.base_diamonds ||
    award.base_diamonds % 2 !== 0 ||
    g.cap_cents !== award.cap_cents ||
    Math.round(guarantee * 100) !== guaranteeCents(award.base_diamonds * 100, rate * 100) ||
    !validLadder(game, g.ladder_cents, g.cap_cents) ||
    !(growth > 0)
  )
    throw new Error('The Award Guarantee Could Not Be Quoted');
  return {
    game,
    payoutVersion: SEALED_PAYOUT_VERSION[game],
    stakeDiamonds: award.base_diamonds,
    guaranteeChips: guarantee,
    ceilingCents: award.cap_cents,
    ladderCents: g.ladder_cents as number[],
    growthK: growth,
    closed: g.frozen === true ? 'break' : g.available === false ? 'closed' : null,
  };
}

/** The money every sealed receipt has to agree with, whichever game it is. */
export function sealedMoneyHolds(v: Record<string, unknown>, payout: unknown): boolean {
  const rate = v.wheel_diamonds_per_chip;
  const stake = v.bet_diamonds;
  if (!whole(rate) || rate < 1 || !whole(stake) || stake < 2 || stake % 2 !== 0) return false;
  const floor = guaranteeCents(stake, rate);
  return (
    v.payout_rules_version === 2 &&
    v.wheel_contract_version === 7 &&
    typeof v.award_id === 'string' &&
    Math.round(Number(v.wheel_minimum_payout_chips) * 100) === floor &&
    cents(payout) &&
    Math.round(payout * 100) >= floor &&
    Math.round(payout * rate * 100) <= stake * SEALED_TOP_CENTS + rate
  );
}

/** A sealed Donkey Cross or Mines receipt: settled, on its own ladder, paying the step it shows. */
export function sealedChoiceHolds(v: Record<string, unknown>): boolean {
  const game = v.game as 'crossing' | 'mines';
  const prizes = v.prizes as number[];
  const picked = v.picked as number[];
  const proof = v.proof as Record<string, unknown> | null;
  const board = proof?.mine_cells;
  return (
    (game === 'crossing' || game === 'mines') &&
    v.payout_version === SEALED_PAYOUT_VERSION[game] &&
    v.status === 'cashed' &&
    v.mode === CHOICE_MODE[game] &&
    sealedMoneyHolds(v, v.payout_chips) &&
    prizes.length === SEALED_TIERS[game] &&
    prizes.every((p, i) => i === 0 || p >= prizes[i - 1]) &&
    picked.length >= 1 &&
    picked.length <= prizes.length &&
    Math.abs(Number(v.payout_chips) - prizes[picked.length - 1]) < 0.01 + 1e-9 &&
    proof?.server_seed_hash === v.server_seed_hash &&
    typeof proof?.server_seed === 'string' &&
    Array.isArray(board) &&
    (game === 'mines'
      ? board.length === 6 && picked.every((cell) => !board.includes(cell))
      : board.length === 0 && picked.every((cell, i) => cell === i))
  );
}

/** A sealed Crash receipt: a flight that stops on the multiple it pays. */
export function sealedCrashHolds(v: Record<string, unknown>, roundId: string): boolean {
  const out = v.outcome as Record<string, unknown> | null;
  const proof = v.fairness as Record<string, unknown> | null;
  const stake = Number(v.bet_diamonds) / Number(v.diamonds_per_chip);
  return (
    v.ok === true &&
    v.game === 'crash' &&
    v.payout_version === SEALED_PAYOUT_VERSION.crash &&
    v.round_id === roundId &&
    v.status === 'cashed' &&
    v.crash_return_ppm == null &&
    !!out &&
    out.status === 'cashed' &&
    whole(out.crash_cents) &&
    out.crash_cents === out.cashout_cents &&
    out.crash_cents >= SEALED_FLOOR_CENTS &&
    whole(v.cap_cents) &&
    out.crash_cents <= v.cap_cents &&
    sealedMoneyHolds(v, out.payout_chips) &&
    // The figure is whole hundredths of the stake; the prize may carry one cent of rounding each way.
    Math.abs(Number(out.payout_chips) - (stake * out.crash_cents) / 100) <= stake / 100 + 0.01 &&
    typeof proof?.server_seed === 'string' &&
    /^[a-f0-9]{64}$/.test(proof.server_seed) &&
    typeof proof.server_seed_hash === 'string' &&
    /^[a-f0-9]{64}$/.test(proof.server_seed_hash)
  );
}

/** One settled sealed game, in the one shape the page plays out. */
export interface SealedRound {
  id: string;
  game: 'crash' | 'crossing' | 'mines';
  awardId: string;
  payoutChips: number;
  stakeChips: number;
  /** Crash: the multiple the flight stops on, in hundredths. */
  stopCents: number;
  capCents: number;
  growthK: number;
  /** Donkey Cross: streets. Mines: the tiles that open, in order. */
  picked: number[];
  prizes: number[];
  mines: number[];
}

/** A contract 8 flight the page has already verified and normalised. */
export function sealedCrashRound(r: CrashRound): SealedRound | null {
  if (r.payout_version !== SEALED_PAYOUT_VERSION.crash || !r.outcome || !r.award_id) return null;
  return {
    id: r.round_id,
    game: 'crash',
    awardId: r.award_id,
    payoutChips: r.outcome.payout_chips,
    stakeChips: r.bet_chips,
    stopCents: r.outcome.crash_cents,
    capCents: r.cap_cents,
    growthK: r.growth_k,
    picked: [],
    prizes: [],
    mines: [],
  };
}

export function sealedRound(raw: Record<string, unknown>): SealedRound | null {
  if (raw.game === 'crash' && raw.payout_version === SEALED_PAYOUT_VERSION.crash) {
    if (!sealedCrashHolds(raw, String(raw.round_id))) return null;
    const out = raw.outcome as Record<string, number>;
    return {
      id: String(raw.round_id),
      game: 'crash',
      awardId: String(raw.award_id),
      payoutChips: out.payout_chips,
      stakeChips: Number(raw.bet_chips),
      stopCents: out.crash_cents,
      capCents: Number(raw.cap_cents),
      growthK: Number(raw.growth_k),
      picked: [],
      prizes: [],
      mines: [],
    };
  }
  if (
    (raw.game === 'crossing' || raw.game === 'mines') &&
    raw.payout_version === SEALED_PAYOUT_VERSION[raw.game] &&
    sealedChoiceHolds(raw)
  )
    return {
      id: String(raw.id),
      game: raw.game,
      awardId: String(raw.award_id),
      payoutChips: Number(raw.payout_chips),
      stakeChips: Number(raw.bet_chips),
      stopCents: 0,
      capCents: 0,
      growthK: 0,
      picked: raw.picked as number[],
      prizes: raw.prizes as number[],
      mines: (raw.proof as { mine_cells: number[] }).mine_cells,
    };
  return null;
}

/** "50x", "31.4x": the ceiling as the page prints it. Never rounded up. */
export const ceilingLabel = (ceilingCents: number) =>
  `${(Math.floor(ceilingCents / 10) / 10).toLocaleString('en-US', { maximumFractionDigits: 1 })}x`;

/** How long the play-out runs, before the player's own Animation Speed for the board games. */
export function playOutMs(round: SealedRound, stepMs: number): number {
  return round.game === 'crash'
    ? Math.ceil((Math.log(round.stopCents / 100) / round.growthK) * 1000)
    : round.picked.length * stepMs;
}

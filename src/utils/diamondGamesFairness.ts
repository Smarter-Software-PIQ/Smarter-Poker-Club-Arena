/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  DIAMOND PLINKO + DIAMOND CRASH FAIRNESS - check a round in the browser
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Both games share the wheel's commit-and-reveal (src/utils/wheelFairness.ts):
 * sha256(server_seed) is published before the bet, the seed is revealed after,
 * and HMAC-SHA256(key = server_seed, message = client_seed || ':' || nonce) is
 * the round.
 *
 *   PLINKO: bit i of the HMAC (i = 0..15, Postgres get_bit order: bit 0 is the
 *   least significant bit of byte 0) is row i, 1 = right. The slot is the
 *   number of rights. path_bits packs the same sixteen bits little-endian.
 *
 *   CRASH: the first six bytes are the round's roll. How a roll becomes a crash
 *   point is priced from the return the club plays, and that is the club's own
 *   number (owner ruling 2026-12-22: "thats internal use only"), so it is not in
 *   the browser: the law and every proof of it live in tests/helpers/crashDraw.ts.
 *   Here a round is held to the seed sealed before it, its roll, its stated
 *   floors and its payment.
 */

import { cutFixed } from './format';
import { hmacSha256Hex, rollFromHmacHex, sha256Hex } from './wheelFairness';

/** Contract 6 used a 2.50× floor and independently priced flight bands.
 * Contract 7 (Dan, 2026-12-08) plays every earned game's rule. */
export const CRASH_PAYOUT_VERSION = 7;
/** The contract that first floored the point (1.10x) and stated its floors on every receipt. */
export const CRASH_FLOORED_VERSION = 4;
/** The first multiplier a round of this contract may cash out at: 1.01x before
 * contract 4, 1.11x under it, 1.26x from contract 5. Mirrors fn_crash_decide and
 * fn_crash_cashout. */
export function crashCashoutFloorCents(payoutVersion?: number): number {
  const v = payoutVersion ?? 0;
  return v >= 5 ? 126 : v >= CRASH_FLOORED_VERSION ? 111 : 101;
}
/** The cap of every flight sealed under contract 5: 20.00x (Dan, 2026-10-12). */
export const CRASH_CAP_CENTS = 2000;

/** The lowest crash point a round of contracts 1 to 6 can seal: 1.00x before
 * contract 4, 1.10x under it, 1.25x under contract 5 and 2.50x under contract 6.
 * From contract 7 a round's floor is its own, and the server states it. */
export function crashPointFloorCents(payoutVersion?: number): number {
  const v = payoutVersion ?? 0;
  return v >= 6 ? 250 : v >= 5 ? 125 : v >= CRASH_FLOORED_VERSION ? 110 : 100;
}

/**
 * The floor a contract 7 round states, or null when it cannot be one: a flight can
 * never end below what the round pays when it is lost, which is the greater of the
 * minimum it sealed and the wheel guarantee that funded it, nor above the cap.
 */
export function statedCrashFloorCents(
  stated: unknown,
  terms: { betChips: number; minimumPayoutChips: number; guaranteeChips?: number | null }
): number | null {
  const bet = Math.round(terms.betChips * 100);
  const lost = Math.max(terms.minimumPayoutChips, terms.guaranteeChips ?? 0) * 100;
  if (!Number.isFinite(lost) || !(bet > 0) || lost < 0) return null;
  const least = Math.floor((Math.floor(lost + 1e-6) * 100) / bet);
  return typeof stated === 'number' &&
    Number.isSafeInteger(stated) &&
    stated >= Math.max(100, least) &&
    stated <= CRASH_CAP_CENTS
    ? stated
    : null;
}

export interface PlinkoPath {
  /** One entry per row, 0 = left, 1 = right, row 0 first. */
  bits: number[];
  /** The sixteen bits packed little-endian, as the server stores path_bits. */
  pathBits: number;
  /** Number of rights: the landing slot, 0..16. */
  slot: number;
}

/** Read the ball's path from the HMAC the way Postgres get_bit does. */
export function plinkoPathFromHmacHex(hmacHex: string, rows = 16): PlinkoPath {
  const bits: number[] = [];
  let pathBits = 0;
  let slot = 0;
  for (let i = 0; i < rows; i++) {
    const byte = parseInt(hmacHex.slice((i >> 3) * 2, (i >> 3) * 2 + 2), 16);
    const bit = (byte >> (i & 7)) & 1;
    bits.push(bit);
    if (bit) {
      pathBits |= 1 << i;
      slot += 1;
    }
  }
  return { bits, pathBits, slot };
}

/** Unpack a stored path_bits integer into per-row bits. */
export function plinkoBitsFromPathBits(pathBits: number, rows = 16): number[] {
  const bits: number[] = [];
  for (let i = 0; i < rows; i++) bits.push((pathBits >> i) & 1);
  return bits;
}

/** The curve: floor(e^(k t) * 100) cents, clamped at the cap. t in milliseconds. */
export function crashMultiplierCents(growthK: number, elapsedMs: number, capCents: number): number {
  const t = Math.max(0, elapsedMs) / 1000;
  const raw = Math.floor(Math.exp(Math.min(growthK * t, 12)) * 100);
  return Math.min(capCents, raw);
}

/** Seconds until the curve reaches a multiplier (cents) at growth k. */
export function crashSecondsToReach(growthK: number, cents: number): number {
  return Math.log(Math.max(100, cents) / 100) / growthK;
}

/** "Up To 20x": the most this round can fly to, from its own cap. */
export function crashCapLabel(capCents: number): string {
  if (!Number.isSafeInteger(capCents) || capCents < 100) throw new Error('Invalid Crash Outcome');
  return `Up To ${multiplierLabel(capCents)}`;
}

/** After a booked win, where the sealed point says the flight was going (Dan: "HOW FAR 'IT WOULD OF GONE'"). */
export function crashWouldHaveLabel(crashCents: number, capCents: number): string {
  if (!Number.isSafeInteger(crashCents) || !Number.isSafeInteger(capCents))
    throw new Error('Invalid Crash Outcome');
  return crashCents >= capCents
    ? `It Would Have Reached ${multiplierLabel(capCents)}`
    : `It Would Have Crashed At ${cutFixed(crashCents / 100, 2)}x`;
}

export interface PlinkoFairnessInput {
  serverSeed: string;
  serverSeedHash: string;
  clientSeed: string;
  nonce: number;
  hmacHex: string;
  slot: number;
  pathBits: number;
}

export interface PlinkoFairnessVerdict {
  hashMatches: boolean;
  hmacMatches: boolean;
  pathMatches: boolean;
  fair: boolean;
  computedHash: string;
  computedHmac: string;
  computedPath: PlinkoPath;
}

export async function verifyPlinkoDrop(input: PlinkoFairnessInput): Promise<PlinkoFairnessVerdict> {
  const computedHash = await sha256Hex(input.serverSeed);
  const computedHmac = await hmacSha256Hex(input.serverSeed, `${input.clientSeed}:${input.nonce}`);
  const computedPath = plinkoPathFromHmacHex(computedHmac);
  const hashMatches = computedHash === input.serverSeedHash.toLowerCase();
  const hmacMatches = computedHmac === input.hmacHex.toLowerCase();
  const pathMatches = computedPath.slot === input.slot && computedPath.pathBits === input.pathBits;
  return {
    hashMatches,
    hmacMatches,
    pathMatches,
    fair: hashMatches && hmacMatches && pathMatches,
    computedHash,
    computedHmac,
    computedPath,
  };
}

export interface CrashFairnessInput {
  serverSeed: string;
  serverSeedHash: string;
  clientSeed: string;
  nonce: number;
  roll: number;
}

export interface CrashFairnessVerdict {
  hashMatches: boolean;
  rollMatches: boolean;
  fair: boolean;
  computedHash: string;
  computedRoll: number;
}

/** The seed revealed is the seed sealed before the bet, and the roll is its roll. */
export async function verifyCrashRound(input: CrashFairnessInput): Promise<CrashFairnessVerdict> {
  const computedHash = await sha256Hex(input.serverSeed);
  const hmac = await hmacSha256Hex(input.serverSeed, `${input.clientSeed}:${input.nonce}`);
  const computedRoll = rollFromHmacHex(hmac);
  const hashMatches = computedHash === input.serverSeedHash.toLowerCase();
  const rollMatches = computedRoll === input.roll;
  return { hashMatches, rollMatches, fair: hashMatches && rollMatches, computedHash, computedRoll };
}

/** Format a multiplier in cents as a label: 100 -> "1x", 995 -> "9.95x", 100000 -> "1000x". */
export function multiplierLabel(cents: number): string {
  const whole = Math.floor(cents / 100);
  const frac = cents % 100;
  if (frac === 0) return `${whole}x`;
  return `${whole}.${String(frac).padStart(2, '0').replace(/0$/, '')}x`;
}

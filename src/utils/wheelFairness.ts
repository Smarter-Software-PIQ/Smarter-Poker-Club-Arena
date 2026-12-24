import { wheelCardHalves } from './wheelAward';
import type {
  WheelCardPick,
  WheelDrawDomain,
  WheelSpinResult,
  WheelSegment,
} from '../services/DiamondWheelService';
/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  DIAMOND WHEEL FAIRNESS - recompute a spin in the browser
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * The server commits to a seed before the player presses Spin by publishing
 * sha256(server_seed). The spin reveals the seed. Anyone holding the result
 * can then check two things with WebCrypto and nothing else:
 *
 *   1. sha256(server_seed) equals the hash shown before the spin, so the house
 *      did not pick its seed after seeing the bet;
 *   2. roll = first 6 bytes of HMAC-SHA256(key = server_seed,
 *      message = client_seed || ':' || nonce), read as a 48-bit integer, and
 *      point = floor(roll * weight_total / 2^48) lands on the outcome when the
 *      ELIGIBLE segments' weights are walked in ord order.
 *
 * This is byte-for-byte the mapping fn_wheel_spin uses
 * (supabase/migrations/20260907233833). If the two ever disagree the server is
 * the one that paid, and this file is the one that is wrong, so the unit test
 * pins this file to a vector computed by Postgres.
 */

const TWO_48 = 281474976710656n; // 2^48

export interface WheelFairnessInput {
  domain?: WheelDrawDomain;
  serverSeed: string;
  serverSeedHash: string;
  clientSeed: string;
  nonce: number;
  roll: number;
  weightTotal: number;
  /** ord -> weight, for the segments that were eligible on this spin, in ord order. */
  eligible: Array<{ ord: number; weight: number }>;
  outcomeOrd: number;
  /** Contract 4: false when the receipt's own weights are not the published law's. */
  lawMatches?: boolean;
}

export interface WheelFairnessVerdict {
  hashMatches: boolean;
  rollMatches: boolean;
  outcomeMatches: boolean;
  /**
   * Contract 4: the weights the receipt says it drew from are the ones the
   * PUBLISHED law gives for that previous outcome. A receipt that quietly
   * reweighted itself fails here even though its own arithmetic is consistent.
   * True for older contracts, which have no such law to check.
   */
  lawMatches: boolean;
  /** Everything checked out. */
  fair: boolean;
  computedHash: string;
  computedRoll: number;
  computedPoint: number;
  computedOrd: number | null;
}

function toHex(bytes: ArrayBuffer): string {
  return Array.from(new Uint8Array(bytes))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return toHex(digest);
}

export async function hmacSha256Hex(key: string, message: string): Promise<string> {
  const enc = new TextEncoder();
  const cryptoKey = await crypto.subtle.importKey(
    'raw',
    enc.encode(key),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', cryptoKey, enc.encode(message));
  return toHex(sig);
}

/** The first six bytes of a hex digest as a 48-bit integer, the way Postgres reads them. */
export function rollFromHmacHex(hmacHex: string): number {
  return Number(BigInt('0x' + hmacHex.slice(0, 12)));
}

/** floor(roll * total / 2^48), in exact integer arithmetic. */
export function pointFromRoll(roll: number, weightTotal: number): number {
  return Number((BigInt(roll) * BigInt(weightTotal)) / TWO_48);
}

/** Walk the eligible weights in ord order; the first cumulative weight past the point wins. */
export function pickOrd(
  point: number,
  eligible: Array<{ ord: number; weight: number }>
): number | null {
  const sorted = [...eligible].sort((a, b) => a.ord - b.ord);
  let acc = 0;
  for (const seg of sorted) {
    acc += seg.weight;
    if (point < acc) return seg.ord;
  }
  return sorted.length ? sorted[sorted.length - 1].ord : null;
}

export async function verifyWheelSpin(input: WheelFairnessInput): Promise<WheelFairnessVerdict> {
  const computedHash = await sha256Hex(input.serverSeed);
  const hmac = await hmacSha256Hex(
    input.serverSeed,
    `${input.domain ? `${input.domain}:` : ''}${input.clientSeed}:${input.nonce}`
  );
  const computedRoll = rollFromHmacHex(hmac);
  const computedPoint = pointFromRoll(computedRoll, input.weightTotal);
  const computedOrd = pickOrd(computedPoint, input.eligible);
  const hashMatches = computedHash === input.serverSeedHash.toLowerCase();
  const rollMatches = computedRoll === input.roll;
  const outcomeMatches = computedOrd === input.outcomeOrd;
  const lawMatches = input.lawMatches !== false;
  return {
    hashMatches,
    rollMatches,
    outcomeMatches,
    lawMatches,
    fair: hashMatches && rollMatches && outcomeMatches && lawMatches,
    computedHash,
    computedRoll,
    computedPoint,
    computedOrd,
  };
}

/** A fresh client seed: 16 random bytes as hex. The player may replace it. */
export function randomClientSeed(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

/**
 * THE BROWSER HOLDS NO ODDS (owner ruling 2026-12-22: "thats internal use only").
 *
 * The server draws every spin again from its revealed seed before it answers and
 * says so (`fairness.checked`), for every contract. What a browser checks itself
 * is that the seed revealed is the seed sealed before the spin. A server that has
 * not learned to say it yet still sends an older receipt's own numbers, and those
 * are walked exactly as they are written; no weight is kept here to compare them to.
 */
export async function verifyWheelReceiptFairness(
  receipt: WheelSpinResult,
  legacySegments: WheelSegment[] = []
): Promise<WheelFairnessVerdict> {
  if (receipt.contract_version === 7 || receipt.fairness.checked === true) {
    const computedHash = await sha256Hex(receipt.fairness.server_seed);
    const hashMatches = computedHash === receipt.fairness.server_seed_hash.toLowerCase();
    const checked = receipt.fairness.checked === true;
    return {
      hashMatches,
      rollMatches: checked,
      outcomeMatches: checked,
      lawMatches: checked,
      fair: hashMatches && checked,
      computedHash,
      computedRoll: 0,
      computedPoint: 0,
      computedOrd: checked ? receipt.outcome.ord : null,
    };
  }
  const walk = (fairness: WheelSpinResult['fairness'], table: WheelSegment[], ord: number) =>
    verifyWheelSpin({
      domain: fairness.domain,
      serverSeed: fairness.server_seed,
      serverSeedHash: fairness.server_seed_hash,
      clientSeed: fairness.client_seed,
      nonce: fairness.nonce,
      roll: fairness.roll,
      weightTotal: fairness.weight_total,
      // From contract 4 a spin draws from its own row, not from the table shown.
      eligible: fairness.weights
        ? fairness.weights
            .map((weight, index) => ({ ord: index + 1, weight }))
            .filter((segment) => segment.weight > 0)
        : table.filter((s) => fairness.eligible_ords.includes(s.ord)),
      outcomeOrd: ord,
    });
  const first = await walk(
    receipt.fairness,
    receipt.segments ?? legacySegments,
    receipt.outcome.ord
  );
  if (!receipt.secondary) return first;
  const second = await walk(
    receipt.secondary.fairness,
    receipt.secondary.segments,
    receipt.secondary.outcome.ord
  );
  return {
    ...first,
    hashMatches: first.hashMatches && second.hashMatches,
    rollMatches: first.rollMatches && second.rollMatches,
    outcomeMatches: first.outcomeMatches && second.outcomeMatches,
    fair: first.fair && second.fair,
  };
}

/**
 * THE THREE CARDS WERE SEALED BEFORE THE PICK (owner ruling 2026-09-21, R15).
 * The permutation index is floor(roll * 6 / 2^48) over the six orders of
 * (half, double, triple) in lexicographic order, with roll the first six bytes
 * of HMAC-SHA256(server_seed, 'wheel-v4-cards:' || client_seed || ':' || nonce).
 * Half is the risk halved, rounded by the server's own sealed draw, so both
 * floor and ceil are accepted on an odd risk and nothing else is.
 */
export interface WheelCardVerdict {
  hashMatches: boolean;
  rollMatches: boolean;
  permutationMatches: boolean;
  cardsMatch: boolean;
  paidMatches: boolean;
  fair: boolean;
  computedRoll: number;
  computedPermutation: number;
  computedCards: number[] | null;
}

const CARD_ORDERS: ReadonlyArray<readonly [number, number, number]> = [
  [0, 1, 2],
  [0, 2, 1],
  [1, 0, 2],
  [1, 2, 0],
  [2, 0, 1],
  [2, 1, 0],
];

export async function verifyWheelCardPick(pick: WheelCardPick): Promise<WheelCardVerdict> {
  const { fairness, risk_diamonds: risk } = pick;
  const computedHash = await sha256Hex(fairness.server_seed);
  const hmac = await hmacSha256Hex(
    fairness.server_seed,
    `wheel-v4-cards:${fairness.client_seed}:${fairness.nonce}`
  );
  const computedRoll = rollFromHmacHex(hmac);
  const computedPermutation = Number((BigInt(computedRoll) * 6n) / TWO_48);
  const halves = wheelCardHalves(pick);
  const half = pick.cards.find((value) => halves.includes(value));
  const computedCards =
    half === undefined
      ? null
      : CARD_ORDERS[computedPermutation].map((slot) => [half, 2 * risk, 3 * risk][slot]);
  const hashMatches = computedHash === fairness.server_seed_hash.toLowerCase();
  const rollMatches = computedRoll === fairness.roll;
  const permutationMatches = computedPermutation === fairness.permutation;
  const cardsMatch =
    computedCards !== null &&
    computedCards.length === pick.cards.length &&
    computedCards.every((value, index) => value === pick.cards[index]);
  const paidMatches =
    Number.isInteger(pick.picked) &&
    pick.picked >= 1 &&
    pick.picked <= 3 &&
    pick.cards[pick.picked - 1] === pick.paid_diamonds;
  return {
    hashMatches,
    rollMatches,
    permutationMatches,
    cardsMatch,
    paidMatches,
    fair: hashMatches && rollMatches && permutationMatches && cardsMatch && paidMatches,
    computedRoll,
    computedPermutation,
    computedCards,
  };
}

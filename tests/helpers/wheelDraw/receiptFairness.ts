/**
 * THE DRAW LAW OF WHEEL CONTRACTS 4 TO 6, FOR PROOFS ONLY. The browser carried
 * these weights until 2026-12-24; they are the club's own numbers, so they live
 * with the tests that prove the SQL against them and never ship.
 */
import { verifyWheelSpin, type WheelFairnessVerdict } from '../../../src/utils/wheelFairness';
import type {
  WheelPreviousOutcome,
  WheelSegment,
  WheelSpinResult,
} from '../../../src/services/DiamondWheelService';
import { wheelV5MainWeights, WHEEL_V5_WEIGHTS } from './wheelV5Model';
import { wheelV6MainWeights, WHEEL_V6_WEIGHTS } from './wheelV6Model';
import {
  WHEEL_V4_FOLLOW,
  WHEEL_V4_GAME_BY_ORD,
  WHEEL_V4_GAME_ORDS,
  WHEEL_V4_TOTAL,
  WHEEL_V4_UPGRADE_ORD_BY_GAME,
  WHEEL_V4_UPGRADE_WEIGHTS,
  WHEEL_V4_WEIGHTS,
} from './wheelV4Model';

/**
 * THE PUBLISHED FOLLOW-UP LAW (owner ruling 2026-09-21, R12), recomputed here.
 *
 * The spin after ord i draws from ROW i of the symmetric matrix in
 * `wheelV4Model.ts`, and when the previous final outcome was a SUPER game the
 * ordinary card of that same game is dropped from the row as well, its weight
 * shared evenly (largest share first) among the other three ordinary games. A
 * player's very first spin ever draws the base law. The browser derives the row
 * itself so that a receipt cannot hand it a set of weights of its own choosing.
 */
export function wheelV4MainWeights(previous: WheelPreviousOutcome | null | undefined): number[] {
  if (!previous || !Number.isInteger(previous.ord) || previous.ord < 1 || previous.ord > 12)
    return [...WHEEL_V4_WEIGHTS];
  const row = [...WHEEL_V4_FOLLOW[previous.ord - 1]];
  if (previous.tier !== 'super' || !previous.game) return row;
  const hit = WHEEL_V4_GAME_ORDS.find((ord) => WHEEL_V4_GAME_BY_ORD[ord] === previous.game);
  if (hit === undefined) return row;
  const others = WHEEL_V4_GAME_ORDS.filter((ord) => ord !== hit);
  const share = Math.floor(row[hit - 1] / others.length);
  const rest = row[hit - 1] % others.length;
  row[hit - 1] = 0;
  others.forEach((ord, index) => {
    row[ord - 1] += share + (index < rest ? 1 : 0);
  });
  return row;
}

/**
 * The Upgrade wheel's own law: after an ORDINARY game the Super card of that
 * game is dropped and its weight shared among the other three Super games. A
 * Super previous outcome cannot reach this wheel at all, because two Upgrades
 * in a row are impossible.
 */
export function wheelV4UpgradeWeights(previous: WheelPreviousOutcome | null | undefined): number[] {
  const row = [...WHEEL_V4_UPGRADE_WEIGHTS];
  const game = previous?.game;
  if (!game) return row;
  const hit = WHEEL_V4_UPGRADE_ORD_BY_GAME[game];
  if (hit === undefined) return row;
  const others = Object.values(WHEEL_V4_UPGRADE_ORD_BY_GAME)
    .filter((ord) => ord !== hit)
    .sort((a, b) => a - b);
  const share = Math.floor(row[hit - 1] / others.length);
  const rest = row[hit - 1] % others.length;
  row[hit - 1] = 0;
  others.forEach((ord, index) => {
    row[ord - 1] += share + (index < rest ? 1 : 0);
  });
  return row;
}

const sameWeights = (a: readonly number[], b: readonly number[]): boolean =>
  a.length === b.length && a.every((w, i) => w === b[i]);

/** The eligible list a contract-4 receipt draws from: its own row, zeros dropped. */
function eligibleFromWeights(weights: readonly number[]): Array<{ ord: number; weight: number }> {
  return weights
    .map((weight, index) => ({ ord: index + 1, weight }))
    .filter((segment) => segment.weight > 0);
}

/** Verify every draw on the saved table against the published law. Upgrade is a distinct committed draw,
 * never a second payment or a client-selected game. Legacy tables remain readable. */
export async function verifyReceiptAgainstTheLaw(
  receipt: WheelSpinResult,
  legacySegments: WheelSegment[] = []
): Promise<WheelFairnessVerdict> {
  // FROM CONTRACT 4 THE TABLE AND THE DRAW ARE TWO DIFFERENT THINGS. `segments`
  // is the published prize table, always at its base weights, so the odds a
  // player was shown never move; `fairness.weights` is the row this one spin
  // drew from. The row is recomputed here from the published law rather than
  // trusted, and the walk uses the row, not the table.
  const lawful = (
    fairness: WheelSpinResult['fairness'],
    expected: number[]
  ): { eligible: Array<{ ord: number; weight: number }>; lawMatches: boolean } | null => {
    if (!fairness.weights) return null;
    const eligible = eligibleFromWeights(fairness.weights);
    return {
      eligible,
      lawMatches:
        sameWeights(fairness.weights, expected) &&
        fairness.weight_total === fairness.weights.reduce((sum, w) => sum + w, 0) &&
        eligible.length === fairness.eligible_ords.length &&
        eligible.every((segment) => fairness.eligible_ords.includes(segment.ord)),
    };
  };
  const verify = (
    fairness: WheelSpinResult['fairness'],
    table: WheelSegment[],
    ord: number,
    expected: number[]
  ) => {
    const row = lawful(fairness, expected);
    return verifyWheelSpin({
      domain: fairness.domain,
      serverSeed: fairness.server_seed,
      serverSeedHash: fairness.server_seed_hash,
      clientSeed: fairness.client_seed,
      nonce: fairness.nonce,
      roll: fairness.roll,
      weightTotal: fairness.weight_total,
      eligible: row ? row.eligible : table.filter((s) => fairness.eligible_ords.includes(s.ord)),
      outcomeOrd: ord,
      lawMatches: row ? row.lawMatches : true,
    });
  };
  const previous = receipt.fairness.previous;
  const first = await verify(
    receipt.fairness,
    receipt.segments ?? legacySegments,
    receipt.outcome.ord,
    receipt.contract_version === 6
      ? wheelV6MainWeights(previous)
      : receipt.contract_version === 5
        ? wheelV5MainWeights(previous)
        : wheelV4MainWeights(previous)
  );
  const paidRow =
    receipt.contract_version === 6
      ? WHEEL_V6_WEIGHTS
      : receipt.contract_version === 5
        ? WHEEL_V5_WEIGHTS
        : null;
  const publishedTable = paidRow
    ? receipt.segments?.length === 12 &&
      receipt.segments.every(
        (s) => s.weight === paidRow[s.ord - 1] && s.probability === s.weight / 100000
      )
    : receipt.contract_version === 4
      ? (receipt.segments ?? []).reduce((sum, s) => sum + s.weight, 0) === WHEEL_V4_TOTAL
      : true;
  if (!receipt.secondary)
    return publishedTable ? first : { ...first, lawMatches: false, fair: false };
  const second = await verify(
    receipt.secondary.fairness,
    receipt.secondary.segments,
    receipt.secondary.outcome.ord,
    wheelV4UpgradeWeights(previous)
  );
  return {
    ...first,
    hashMatches: first.hashMatches && second.hashMatches,
    rollMatches: first.rollMatches && second.rollMatches,
    outcomeMatches: first.outcomeMatches && second.outcomeMatches,
    lawMatches: first.lawMatches && second.lawMatches && publishedTable,
    fair: first.fair && second.fair && publishedTable,
  };
}

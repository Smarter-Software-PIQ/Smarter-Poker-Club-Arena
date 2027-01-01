import type { CrashRound } from '../services/DiamondGamesService';
import { earnedWheelMinimum, validBonusMinimum } from './diamondBonusPayout';
import { sealedChipPrize } from './sealedChipPrize';
import { sealedCrashHolds } from './sealedGame';
import {
  CRASH_FLOORED_VERSION,
  crashCashoutFloorCents,
  crashPointFloorCents,
  statedCrashFloorCents,
} from './diamondGamesFairness';

/** Read the receipt before normalization can turn absent amounts into zero. */
export function validateCrashSettlement(
  value: Record<string, unknown>,
  roundId: string,
  expected?: CrashRound
) {
  const reject = () => {
    throw new Error('The Crash Result Could Not Be Verified');
  };
  if (value.ok === false && typeof value.error === 'string' && value.error.length) return;
  // Contract 8 (wheel contract 7) is sealed, paid and closed when it starts, so
  // there is no clock, no booking and no earlier copy of it to agree with.
  if (value.payout_version === 8) {
    if (!sealedCrashHolds(value, roundId)) reject();
    return;
  }
  const proof = value.fairness as Record<string, unknown> | null;
  const outcome = value.outcome as Record<string, unknown> | null;
  const integer = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n);
  const amount = (n: unknown): n is number =>
    typeof n === 'number' &&
    Number.isFinite(n) &&
    n >= 0 &&
    Math.abs(n * 100 - Math.round(n * 100)) < 1e-8;
  // The floors a receipt was sealed under: 1.00x/1.01x before contract 4, 1.10x/1.11x
  // under it (Dan, 2026-09-21: the ship can never explode until after 1.10x), and
  // 1.25x/1.26x from contract 5 (Dan, 2026-10-12: never before 1.25x). A receipt
  // from contract 4 on STATES them, and fn_crash_round_result has stated them on
  // every round since, so there their absence is itself a refusal: silence is
  // what a round priced by the old rule would look like.
  const version = typeof value.payout_version === 'number' ? value.payout_version : undefined;
  const earnedFloor = earnedWheelMinimum(value) ?? 0;
  // A contract 7 round's floor is its own: the server states it, and it is held to
  // the round's stake, minimum and guarantee.
  const pointFloor =
    (version ?? 0) >= 7
      ? statedCrashFloorCents(value.crash_floor_cents, {
          betChips: Number(value.bet_chips),
          minimumPayoutChips: Number(value.minimum_payout_chips ?? 0),
          guaranteeChips: earnedFloor,
        })
      : crashPointFloorCents(version);
  if (pointFloor === null) return reject();
  const cashoutFloor = crashCashoutFloorCents(version);
  const statesItsFloors =
    (version ?? 0) >= CRASH_FLOORED_VERSION
      ? value.cashout_floor_cents === cashoutFloor && value.crash_floor_cents === pointFloor
      : (value.cashout_floor_cents === undefined || value.cashout_floor_cents === cashoutFloor) &&
        (value.crash_floor_cents === undefined || value.crash_floor_cents === pointFloor);
  // A return (crash_return_ppm) is the club's own number. A server that still states
  // one is not asked about it, and one that keeps it back is not held to it.
  if (
    value.ok !== true ||
    !validBonusMinimum(value) ||
    value.round_id !== roundId ||
    !['open', 'cashed', 'crashed'].includes(String(value.status)) ||
    !integer(value.cap_cents) ||
    value.cap_cents < cashoutFloor ||
    !statesItsFloors ||
    !proof ||
    typeof proof.server_seed_hash !== 'string' ||
    !/^[a-f0-9]{64}$/.test(proof.server_seed_hash) ||
    (expected &&
      (value.club_id !== expected.club_id ||
        value.host_id !== expected.host_id ||
        value.bet_diamonds !== expected.bet_diamonds ||
        value.bet_chips !== expected.bet_chips ||
        (value.minimum_payout_chips ?? 0) !== (expected.minimum_payout_chips ?? 0) ||
        value.diamonds_per_chip !== expected.diamonds_per_chip ||
        value.cap_cents !== expected.cap_cents ||
        value.growth_k !== expected.growth_k ||
        value.auto_cashout_cents !== expected.auto_cashout_cents ||
        value.started_at !== expected.started_at ||
        proof.commit_id !== expected.fairness.commit_id ||
        proof.server_seed_hash !== expected.fairness.server_seed_hash ||
        proof.client_seed !== expected.fairness.client_seed ||
        proof.nonce !== expected.fairness.nonce))
  )
    reject();
  if (value.status === 'open') {
    if (
      outcome !== null ||
      proof?.server_seed !== undefined ||
      proof?.roll !== undefined ||
      proof?.crash_cents !== undefined ||
      !integer(value.multiplier_now_cents) ||
      // server-limit-ok: 1.00x, the multiplier every flight starts from.
      value.multiplier_now_cents < 100 ||
      Number(value.multiplier_now_cents) > Number(value.cap_cents)
    )
      reject();
    return;
  }
  if (
    !outcome ||
    outcome.status !== value.status ||
    !amount(outcome.payout_chips) ||
    !integer(outcome.crash_cents) ||
    outcome.crash_cents < pointFloor ||
    proof?.crash_cents !== outcome.crash_cents ||
    typeof proof?.server_seed !== 'string' ||
    !/^[a-f0-9]{64}$/.test(proof.server_seed) ||
    !integer(proof.roll) ||
    proof.roll < 0 ||
    proof.roll >= 281474976710656 ||
    (value.status === 'crashed' &&
      (outcome.payout_chips !== Math.max(earnedFloor, Number(value.minimum_payout_chips ?? 0)) ||
        outcome.cashout_cents !== null)) ||
    (value.status === 'cashed' &&
      (Number(outcome.payout_chips) < earnedFloor ||
        !integer(outcome.cashout_cents) ||
        outcome.cashout_cents < cashoutFloor ||
        outcome.cashout_cents > Math.min(Number(value.cap_cents), Number(outcome.crash_cents))))
  )
    reject();
}

/** Whether a finished round paid what its own result is worth: a booked flight its
 * multiple of the stake, rounded by its sealed draw, and a lost one the greater of
 * the minimum it sealed and the wheel guarantee that funded it. */
export async function crashRoundPaidItsResult(r: CrashRound): Promise<boolean> {
  const { outcome, fairness } = r;
  const guarantee = r.wheel_minimum_payout_chips ?? 0;
  if (!outcome || !fairness.server_seed || fairness.crash_cents === undefined) return false;
  if (r.status === 'crashed')
    return outcome.payout_chips === Math.max(r.minimum_payout_chips ?? 0, guarantee);
  if (r.status !== 'cashed' || !outcome.cashout_cents) return false;
  const prize = await sealedChipPrize({
    serverSeed: fairness.server_seed,
    clientSeed: fairness.client_seed,
    nonce: fairness.nonce,
    betChips: r.bet_chips,
    multiplierCents: outcome.cashout_cents,
    roundingStep: outcome.cashout_cents,
  });
  return (
    Math.max(prize, guarantee) === outcome.payout_chips &&
    outcome.cashout_cents <= Math.min(r.cap_cents, fairness.crash_cents)
  );
}

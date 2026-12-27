import { createHash } from 'node:crypto';

/** The random event UUID is the seed; retries and restarts retain the same plan. */
function arrivalUnit(tournamentId: string, purpose: string): number {
  if (!tournamentId) throw new Error('Tournament identity is required for Horse arrival planning');
  return (
    createHash('sha256')
      .update(`${tournamentId}:horse-arrival-v1:${purpose}`)
      .digest()
      .readUInt32BE(0) / 0x1_0000_0000
  );
}

/** Random field size, preserving the no-rake guarantee coverage floor. */
export function mttPlannedField(
  guarantee: number,
  entryAmount: number,
  tournamentId: string,
  attendanceFloor?: number
): number {
  // A house-funded pool is not evidence that entrants have arrived.
  const funded = guarantee > 0 && entryAmount > 0 ? Math.ceil(guarantee / entryAmount) : 0;
  if (
    attendanceFloor !== undefined &&
    (!Number.isSafeInteger(attendanceFloor) || attendanceFloor < 0)
  )
    throw new Error('Invalid Horse attendance floor');
  const minimum = Math.max(32, attendanceFloor ?? (Number.isSafeInteger(funded) ? funded : 0));
  // An explicit attendance floor preserves the original plan without promising prizes.
  const spread = Math.max(16, Math.ceil(minimum * 0.3));
  return minimum + 1 + Math.floor(arrivalUnit(tournamentId, 'field') * spread);
}

/**
 * The advertised guarantee covers regular prizes AND bounties. The owner's
 * net prize coverage uses the entry amount without rake, not a regular-pool share.
 * This plans attendance only; it never redirects fees or changes payout splits.
 */
export function mttGuaranteeEntryAmount(row: {
  buy_in_amount?: unknown;
  buy_in_fee?: unknown;
  bounty_amount?: unknown;
}): number {
  const buyIn = Number(row.buy_in_amount ?? 0);
  const fee = Number(row.buy_in_fee ?? 0);
  if (!Number.isFinite(buyIn) || !Number.isFinite(fee) || buyIn < 0 || fee < 0) return 0;
  return Math.round(buyIn * 100) / 100;
}

/** Owner November 8, 2026: a free-entry field is 400 to 600 Horses. */
export const FREE_ENTRY_FIELD_MIN = 400;
export const FREE_ENTRY_FIELD_MAX = 600;

export function mttPrestartPlan(
  _field: number,
  maxPlayers: number | null,
  tournamentId: string,
  free = false
): number {
  // A regular event builds a small opening field, regardless of guarantee.
  // The funded complete-field plan belongs to late registration.
  // Owner November 8, 2026: every free-entry event (Midway Free Buys and any
  // other freeroll) is the biggest field on the platform - at least 400 and at
  // most 600 Horses. The event's own random draw picks where in that range.
  const desired = free
    ? FREE_ENTRY_FIELD_MIN +
      Math.floor(
        arrivalUnit(tournamentId, 'free-prestart-field') *
          (FREE_ENTRY_FIELD_MAX - FREE_ENTRY_FIELD_MIN + 1)
      )
    : 32 + Math.floor(arrivalUnit(tournamentId, 'regular-prestart-field') * 17);
  // Prestart attendance is independent of the guarantee; finite capacity still bounds it.
  const goal = desired;
  return maxPlayers === null ? goal : Math.max(0, Math.min(maxPlayers - 1, goal));
}

/**
 * Stable random arrival instants across a phase. Stratified thresholds stay
 * ordered, so binary search is bounded even for a large unlimited MTT.
 * Clock progress is monotonic; repeated calls cannot move the goal backwards.
 */
export function mttArrivalTarget(
  tournamentId: string,
  phase: 'prestart' | 'late',
  total: number,
  progress: number
): number {
  if (!Number.isSafeInteger(total) || total <= 0 || !Number.isFinite(progress)) return 0;
  if (progress <= 0) return 0;
  if (progress >= 1) return total;
  const exponent = 0.65 + arrivalUnit(tournamentId, `${phase}:shape`) * 0.85;
  const clock = progress ** exponent;
  let lower = 0;
  let upper = total;
  while (lower < upper) {
    const index = lower + Math.floor((upper - lower) / 2);
    const instant = (index + arrivalUnit(tournamentId, `${phase}:entry:${index}`)) / total;
    if (instant <= clock) lower = index + 1;
    else upper = index;
  }
  return lower;
}

/**
 * Owner December 27, 2026: paid scheduled MTTs open 8 hours ahead with a small
 * handful (3-5), trickle 1-3 per hour from T-8h to T-3h, 1-5 per hour from
 * T-3h to T-1h, and build unrestricted to the full opening field in the final
 * hour (T-1h to T-0). Free entries retain their 24-hour curve.
 */
export function mttPrestartArrivalTarget(
  tournamentId: string,
  total: number,
  elapsed: number,
  free = false
): number {
  if (!Number.isSafeInteger(total) || total <= 0 || !Number.isFinite(elapsed) || elapsed < 0)
    return 0;
  if (free) {
    const opening = Math.min(
      total,
      Math.ceil(total * (0.6 + arrivalUnit(tournamentId, 'free-opening') * 0.2))
    );
    const remaining = total - opening;
    const exponent = 1.6 + arrivalUnit(tournamentId, 'free-prestart-shape') * 0.6;
    return (
      opening +
      mttArrivalTarget(tournamentId, 'prestart', remaining, Math.min(1, elapsed) ** exponent)
    );
  }
  const opening = Math.min(total, 3 + Math.floor(arrivalUnit(tournamentId, 'regular-opening') * 3));
  const hoursElapsed = Math.min(8, Math.max(0, elapsed * 8));
  let plannedBeforeFinal = opening;
  let arrived = opening;
  // T-8h to T-3h (hours 0..4): 1-3 more horses per hour at random instants.
  for (let h = 0; h < 5; h++) {
    const perHour = 1 + Math.floor(arrivalUnit(tournamentId, `regular-early-hour:${h}`) * 3);
    const budget = Math.min(perHour, Math.max(0, total - plannedBeforeFinal));
    plannedBeforeFinal += budget;
    if (hoursElapsed >= h + 1) {
      arrived += budget;
    } else if (hoursElapsed > h && budget > 0) {
      const hourProgress = hoursElapsed - h;
      for (let i = 0; i < budget; i++) {
        const instant = (i + arrivalUnit(tournamentId, `regular-early-entry:${h}:${i}`)) / budget;
        if (instant <= hourProgress) arrived++;
      }
    }
  }
  // T-3h to T-1h (hours 5..6): 1-5 more horses per hour at random instants.
  for (let h = 5; h < 7; h++) {
    const perHour = 1 + Math.floor(arrivalUnit(tournamentId, `regular-mid-hour:${h}`) * 5);
    const budget = Math.min(perHour, Math.max(0, total - plannedBeforeFinal));
    plannedBeforeFinal += budget;
    if (hoursElapsed >= h + 1) {
      arrived += budget;
    } else if (hoursElapsed > h && budget > 0) {
      const hourProgress = hoursElapsed - h;
      for (let i = 0; i < budget; i++) {
        const instant = (i + arrivalUnit(tournamentId, `regular-mid-entry:${h}:${i}`)) / budget;
        if (instant <= hourProgress) arrived++;
      }
    }
  }
  // T-1h to T-0 (hour 7..8): unrestricted ramp to the full opening field.
  const finalRemaining = Math.max(0, total - plannedBeforeFinal);
  if (finalRemaining > 0 && hoursElapsed > 7) {
    const finalProgress = Math.min(1, hoursElapsed - 7);
    for (let i = 0; i < finalRemaining; i++) {
      const instant = (i + arrivalUnit(tournamentId, `regular-final-entry:${i}`)) / finalRemaining;
      if (instant <= finalProgress) arrived++;
    }
  }
  return Math.min(total, arrived);
}

/** Stored schedules use JSON text and durationMinutes; legacy ladders use seconds. */
export function mttLevelWindowMs(raw: unknown, levels: number): number | undefined {
  let ladder: unknown = raw;
  if (typeof ladder === 'string') {
    try {
      ladder = JSON.parse(ladder);
    } catch {
      return undefined;
    }
  }
  if (
    !Array.isArray(ladder) ||
    !Number.isSafeInteger(levels) ||
    levels <= 0 ||
    ladder.length < levels
  )
    return undefined;
  let total = 0;
  for (const level of ladder.slice(0, levels)) {
    const seconds =
      level && typeof level === 'object'
        ? Number(level.durationMinutes ?? 0) * 60 || Number(level.duration)
        : NaN;
    if (!Number.isFinite(seconds) || seconds <= 0) return undefined;
    total += seconds * 1000;
  }
  return Number.isSafeInteger(total) ? total : undefined;
}

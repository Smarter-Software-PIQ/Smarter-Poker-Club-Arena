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
  free = false,
  freeRange?: { min: number; max: number }
): number {
  // A regular event builds a small opening field, regardless of guarantee.
  // The funded complete-field plan belongs to late registration.
  // Owner November 8, 2026: every free-entry event (Midway Free Buys and any
  // other freeroll) is the biggest field on the platform - at least 400 and at
  // most 600 Horses. The event's own random draw picks where in that range.
  // Owner December 31, 2026: the range is published (horseFieldFitsTheGuarantee.ts).
  // Absent or unreadable, it is the November 8 range.
  const rangeOk =
    freeRange !== undefined &&
    Number.isSafeInteger(freeRange.min) &&
    Number.isSafeInteger(freeRange.max) &&
    freeRange.min >= 1 &&
    freeRange.min <= freeRange.max;
  const freeMin = rangeOk ? freeRange.min : FREE_ENTRY_FIELD_MIN;
  const freeMax = rangeOk ? freeRange.max : FREE_ENTRY_FIELD_MAX;
  const desired = free
    ? freeMin +
      Math.floor(arrivalUnit(tournamentId, 'free-prestart-field') * (freeMax - freeMin + 1))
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

/** Owner December 27, 2026: final-hour guarantee scaling ceiling for direct prestart entries. */
export const MTT_FINAL_HOUR_GUARANTEE_CAP = 180;

/**
 * Owner December 27, 2026: inside the final hour (T-1h -> T-0), high-guarantee
 * paid majors lift the 32-48 cap to build 45-60% of their guarantee-required
 * planned field before start (bounded by MTT_FINAL_HOUR_GUARANTEE_CAP and
 * maxPlayers - 1), leaving 40-55% for natural late registration + overlay cover.
 */
export function mttFinalHourPrestartGoal(
  field: number,
  maxPlayers: number | null,
  tournamentId: string,
  normalGoal: number,
  free = false
): number {
  if (free || normalGoal < 1) return normalGoal;
  const share = 0.45 + arrivalUnit(tournamentId, 'final-hour-guarantee-share') * 0.15;
  const scaled = Math.min(MTT_FINAL_HOUR_GUARANTEE_CAP, Math.round(field * share));
  const goal = Math.max(normalGoal, scaled);
  return maxPlayers === null ? goal : Math.max(0, Math.min(maxPlayers - 1, goal));
}

/**
 * Owner December 27, 2026: satellite-heavy events maintain a proportional
 * direct buy-in floor (20-30% of satellite qualifiers) so the lobby never
 * looks skewed exclusively toward satellite seats.
 */
export function mttSatelliteDirectFloor(satelliteQualifiers: number, tournamentId: string): number {
  const sat = Math.max(0, Math.floor(Number(satelliteQualifiers) || 0));
  if (sat <= 0) return 0;
  const ratio = 0.2 + arrivalUnit(tournamentId, 'sat-direct-ratio') * 0.1;
  return Math.ceil(sat * ratio);
}

/**
 * Owner December 27, 2026: organic post-satellite direct-buy-in bump (1-3
 * direct entries per recently finished feeder satellite, capped at 9).
 */
export function mttPostSatelliteDirectBump(
  tournamentId: string,
  recentSatelliteFinishes: number
): number {
  const finished = Math.max(0, Math.min(3, Math.floor(Number(recentSatelliteFinishes) || 0)));
  if (finished <= 0) return 0;
  let bump = 0;
  for (let i = 0; i < finished; i++) {
    bump += 1 + Math.floor(arrivalUnit(tournamentId, `post-sat-bump:${i}`) * 3);
  }
  return bump;
}

/**
 * Owner December 27, 2026: stakes-tiered horse selection. High-stakes paid
 * majors (buy-in >= 100) prefer consistent high-bankroll "MTT reg" personas
 * (top 35% tier or >= 40x buy-in) ahead of recreational horses while keeping
 * ticket holders first and retaining every solvent horse as fallback.
 */
export function sortHorsesForTournamentStakes<T extends { id: string }>(
  candidates: readonly T[],
  buyInTotal: number,
  rolls: ReadonlyMap<string, number>,
  ticketHintIds: ReadonlySet<string> = new Set()
): T[] {
  if (!(buyInTotal >= 100) || candidates.length <= 1) return [...candidates];
  const tickets: T[] = [];
  const deepRollRegs: T[] = [];
  const personaRegs: T[] = [];
  const rest: T[] = [];
  for (const h of candidates) {
    if (ticketHintIds.has(h.id)) {
      tickets.push(h);
      continue;
    }
    const roll = rolls.get(h.id);
    if (roll !== undefined && roll >= buyInTotal * 40) deepRollRegs.push(h);
    else if (arrivalUnit(h.id, 'stakes-tier') >= 0.65) personaRegs.push(h);
    else rest.push(h);
  }
  return [...tickets, ...deepRollRegs, ...personaRegs, ...rest];
}

/**
 * Owner December 27, 2026: occasional early unregistration planner (human
 * noise). Only active >30 minutes before start, only when direct entries
 * exceed the current curve target, never touches humans or satellite
 * qualifiers, and picks at most 1 horse (2-5% rate) through the normal refund
 * door.
 */
export function mttEarlyUnregistrationCandidate(opts: {
  tournamentId: string;
  msUntilStart: number;
  currentDirect: number;
  curveTarget: number;
  bucketKey: number;
  directHorseIds: readonly string[];
}): string | null {
  if (!Number.isFinite(opts.msUntilStart) || opts.msUntilStart <= 30 * 60_000) return null;
  if (opts.currentDirect <= opts.curveTarget || opts.directHorseIds.length === 0) return null;
  const rate = 0.02 + arrivalUnit(opts.tournamentId, 'early-unreg-rate') * 0.03;
  const roll = arrivalUnit(opts.tournamentId, `early-unreg-roll:${opts.bucketKey}`);
  if (roll >= rate) return null;
  const pick = Math.floor(
    arrivalUnit(opts.tournamentId, `early-unreg-pick:${opts.bucketKey}`) *
      opts.directHorseIds.length
  );
  return opts.directHorseIds[pick] ?? null;
}

/** America/Chicago hour (0-23) for deterministic time-of-day weighting. */
function chicagoHourForMs(ms: number): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Chicago',
    hour: '2-digit',
    hour12: false,
  }).formatToParts(new Date(ms));
  const h = Number(parts.find((p) => p.type === 'hour')?.value ?? '12');
  return Number.isFinite(h) ? h % 24 : 12;
}

/**
 * Owner December 27, 2026: paid scheduled MTTs open 8 hours ahead with a small
 * handful (3-5), trickle 1-3 per hour from T-8h to T-3h, 1-5 per hour from
 * T-3h to T-1h (weighted slightly busier during 5 PM-11 PM CST prime time and
 * lighter 1 AM-7 AM CST overnight while staying strictly inside 1-3 and 1-5),
 * and build unrestricted to the full opening field in the final hour
 * (T-1h to T-0). Free entries retain their 24-hour curve.
 */
export function mttPrestartArrivalTarget(
  tournamentId: string,
  total: number,
  elapsed: number,
  free = false,
  startMs?: number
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
  const timeBiasForHour = (hIndex: number): number => {
    if (startMs === undefined || !Number.isFinite(startMs)) return 0;
    const localHour = chicagoHourForMs(startMs - (8 - hIndex) * 60 * 60_000);
    if (localHour >= 17 && localHour <= 22) return 1;
    if (localHour >= 1 && localHour <= 6) return -1;
    return 0;
  };
  const opening = Math.min(total, 3 + Math.floor(arrivalUnit(tournamentId, 'regular-opening') * 3));
  const hoursElapsed = Math.min(8, Math.max(0, elapsed * 8));
  let plannedBeforeFinal = opening;
  let arrived = opening;
  // T-8h to T-3h (hours 0..4): 1-3 more horses per hour at random instants.
  for (let h = 0; h < 5; h++) {
    const base = 1 + Math.floor(arrivalUnit(tournamentId, `regular-early-hour:${h}`) * 3);
    const perHour = Math.max(1, Math.min(3, base + timeBiasForHour(h)));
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
    const base = 1 + Math.floor(arrivalUnit(tournamentId, `regular-mid-hour:${h}`) * 5);
    const perHour = Math.max(1, Math.min(5, base + timeBiasForHour(h)));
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

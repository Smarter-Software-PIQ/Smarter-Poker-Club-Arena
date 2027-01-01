/**
 * A BOUNTY EVENT'S GUARANTEE COUNTS EVERY PAID ENTRY (owner 2026-12-22).
 *
 * Dan: "for the mystery bounty we only need 400 entries to cover the
 * guarantee. the 40k guarantee is for the 'whole prize pool' ... we only need
 * 400 entries total (with rebuys) we had close to 1k today. make sure that is
 * adjusted in the horse registration logic, and for all other bounty and
 * mystery bounty events."
 *
 * WHAT IT DID BEFORE. The late-registration plan sized a guaranteed event in
 * ENTRANTS: one horse for every entry the guarantee needs, plus a random
 * spread. A bounty MTT is never a freezeout (bountyRebuyPolicy.ts), so every
 * rebuy and add-on those entrants then bought came on top of a field that
 * already covered the guarantee by itself. Measured on the 100 Chip Mystery
 * Bounty of 2026-12-22 (40,000 guaranteed, 90 an entry after rake, 445
 * entries cover it): 557 entrants, 433 rebuys and 348 add-ons paid 123,900
 * toward the guarantee, three times what it needed.
 *
 * WHAT IT DOES NOW. For a paid, guaranteed bounty MTT the guarantee asks for
 * horses only until PAID entries (first entries, rebuys and add-ons, read as
 * net coverage from fn_ca_guarantee_funding, the same reading the overlay
 * cover trusts) cover it. The entrants still missing are spread over the
 * rest of the registration window, so arrivals slow down as rebuys come in
 * instead of stopping at once. Beyond the cover the event keeps the late
 * arrivals any unguaranteed event gets (owner 2026-10-19: late registration
 * does not end at the guarantee).
 *
 * WHAT IT NEVER DOES. It only ever lowers the ordinary arrival count. The
 * overlay cover and the closing rescue are applied after it, so a guarantee
 * heading short is still covered from every source; for these events they
 * read projectedMissingEntrants below. An unreadable funding answer leaves
 * the ordinary plan as it was.
 *
 * Pure. Attendance planning only: no payment, payout or prize split reads it.
 */
import { isBountyMttRow } from '../tournament/bountyRebuyPolicy.js';

/** A paid bounty, progressive knockout or mystery bounty MTT with a guarantee. */
export function isGuaranteedBountyMtt(row: Record<string, unknown>): boolean {
  const guarantee = Number(row.guaranteed_prize);
  return Number.isFinite(guarantee) && guarantee > 0 && isBountyMttRow(row);
}

/**
 * Whole entries already paid toward the guarantee: net coverage over the
 * entry amount. Null when the answer cannot be trusted; null is never zero.
 */
export function paidGuaranteeEntries(funding: unknown, entryAmount: number): number | null {
  if (!funding || typeof funding !== 'object') return null;
  const raw = (funding as Record<string, unknown>).net_coverage;
  if (raw === null || raw === undefined) return null;
  const coverage = Number(raw);
  const entryCents = Math.round(Number(entryAmount) * 100);
  if (!Number.isFinite(coverage) || coverage < 0) return null;
  if (!Number.isSafeInteger(entryCents) || entryCents <= 0) return null;
  const paid = Math.floor(Math.round(coverage * 100) / entryCents);
  return Number.isSafeInteger(paid) ? paid : null;
}

/**
 * This cycle's ordinary late arrivals for a guaranteed bounty MTT.
 *
 * `ordinary` is what the entrant-sized plan asks for and is the ceiling.
 * `unguaranteed` is what the same event would ask for with no guarantee and
 * is the floor. Between them the guarantee asks for the entries still
 * missing from its cover (plus one), spread over the cycles the window has
 * left.
 */
export function bountyGuaranteeArrivals(p: {
  ordinary: number;
  unguaranteed: number;
  coveringEntries: number;
  paidEntries: number | null;
  /** From projectedMissingEntrants; null keeps the plain paid-entry count. */
  projectedMissing?: number | null;
  progress: number | null;
  windowMs: number | undefined;
  cycleMs: number;
}): number {
  const ordinary = Math.max(0, Math.floor(Number(p.ordinary) || 0));
  const covering = Math.floor(Number(p.coveringEntries) || 0);
  // Could not tell what is paid, or nothing to cover: the ordinary plan.
  if (p.paidEntries === null || !Number.isSafeInteger(p.paidEntries) || p.paidEntries < 0)
    return ordinary;
  if (covering <= 0) return ordinary;
  const floor = Math.max(0, Math.floor(Number(p.unguaranteed) || 0));
  const room =
    p.projectedMissing === null || p.projectedMissing === undefined
      ? Math.max(0, covering + 1 - p.paidEntries)
      : Math.max(0, p.projectedMissing);
  let paced = room;
  const progress = Number(p.progress);
  const windowMs = Number(p.windowMs);
  if (
    room > 0 &&
    p.progress !== null &&
    Number.isFinite(progress) &&
    Number.isFinite(windowMs) &&
    windowMs > 0 &&
    p.cycleMs > 0
  ) {
    const left = Math.max(0, 1 - Math.min(1, Math.max(0, progress)));
    const cyclesLeft = Math.max(1, Math.ceil((left * windowMs) / p.cycleMs));
    paced = Math.ceil(room / cyclesLeft);
  }
  return Math.min(ordinary, Math.max(floor, paced));
}

/* ── EXPECTED REBUYS AND ADD-ONS COUNT BEFORE THEY ARE BOUGHT (owner 2026-12-23)
   Dan, on the 40K Mystery Bounty: "just keep it under 55k in the future".
   Counting only what is already paid still ends far above the cover: most
   rebuys land in the second half of registration and every add-on lands as it
   closes, after the entrants were already sent. So the entrants a guarantee
   still needs are read from where the event is heading, not where it stands.

   Measured over the 20 guaranteed rebuy bounty events of 2026-12-14 to 12-22
   (Chicago): 0.75 to 1.12 rebuys an entrant; add-ons from 0.84 to 1.00 of the
   players still in when entry closed. The rebuy and live-player rates sit
   below every one of those, and the estimate gives way to real counts as the
   window runs: at the close only rebuys already paid are counted.

   Owner 2026-12-26: 80% of the horses add on, at random, instead of all of
   them. Those add-on figures were taken at 100%, so both add-on rates came
   down (0.55 to 0.48, 0.8 to 0.7) and sit below the 80% draw again: a draw
   that lands low must not leave a guarantee short. */
export const EXPECTED_REBUYS_PER_ENTRANT = 0.7;
export const EXPECTED_ADDONS_PER_ENTRANT = 0.48;
export const EXPECTED_ADDONS_PER_LIVE_PLAYER = 0.7;

/**
 * Entrants still needed for the guarantee to be covered once the expected
 * rebuys and add-ons are in. Null when any input could not be read: the
 * caller then keeps the plain net shortfall. Never above that shortfall.
 */
export function projectedMissingEntrants(p: {
  missingEntries: number;
  entrants: number | null;
  live: number | null;
  /** Late-registration progress 0..1. */
  progress: number | null;
  rebuys: boolean;
  /** An add-on is offered and its period has not ended. */
  addOnAhead: boolean;
  /** Add-ons already bought (already inside net coverage). */
  addOnsTaken: number | null;
}): number | null {
  const missing = Math.max(0, Math.floor(Number(p.missingEntries) || 0));
  if (missing === 0) return 0;
  const count = (v: number | null): v is number => v !== null && Number.isSafeInteger(v) && v >= 0;
  if (!count(p.entrants) || !count(p.live) || !count(p.addOnsTaken)) return null;
  if (p.progress === null || !Number.isFinite(p.progress)) return null;
  const progress = Math.min(1, Math.max(0, p.progress));
  // Rebuys arrive late: a quarter of them by half way, as measured.
  const rebuysEach = p.rebuys ? EXPECTED_REBUYS_PER_ENTRANT * (1 - progress * progress) : 0;
  const addOns = p.addOnAhead
    ? Math.max(
        0,
        Math.min(
          p.entrants * EXPECTED_ADDONS_PER_ENTRANT,
          p.live * EXPECTED_ADDONS_PER_LIVE_PLAYER
        ) - p.addOnsTaken
      )
    : 0;
  const short = missing - Math.floor(p.entrants * rebuysEach + addOns);
  if (short <= 0) return 0;
  const worth = 1 + rebuysEach + (p.addOnAhead ? EXPECTED_ADDONS_PER_ENTRANT : 0);
  return Math.min(missing, Math.ceil(short / worth));
}

/* ── THE OPENING FIELD COUNTS THE SEATS ALREADY WON (owner 2026-12-23, 12-27)
   "just keep it under 55k in the future", on the 40K Mystery Bounty. Since
   December 27 horses buy in directly alongside the satellite winners instead of
   behind them. Winners alone have been 130 to 181 of its opening field, so 48
   more on a heavy rebuy night would end above 55,000 before anybody enters late.
   A winner's seat is his and is never refused; the direct buy-ins give way. */
/** The owner's 55,000 on 40,000 guaranteed, for any guaranteed bounty MTT. */
export const POOL_CEILING_PER_GUARANTEE = 55_000 / 40_000;
/** The heaviest night measured (December 25, 2026): rebuys an entrant, share still in at the break. */
export const HEAVIEST_REBUYS_PER_ENTRANT = 1.12;
export const HEAVIEST_LIVE_SHARE_AT_BREAK = 0.77;
/** The largest opening field that owes nothing to a guarantee (mttPrestartPlan: 32 to 48). */
export const ORDINARY_OPENING_FIELD = 48;
/** Late arrivals the event takes even once it is covered (13 to 20 measured). */
export const LATE_ARRIVALS_ONCE_COVERED = 20;

/**
 * Direct horse buy-ins the opening field may hold beside the satellite winners.
 * Only ever lowers `normalGoal`, never below 1. An event whose whole ceiling is
 * smaller than an ordinary opening field keeps it: its guarantee was never what
 * sized the field.
 */
export function openingDirectGoal(p: {
  normalGoal: number;
  guarantee: number;
  entryAmount: number;
  satelliteQualifiers: number;
  addOnRate: number;
}): number {
  const { normalGoal, guarantee, entryAmount, addOnRate } = p;
  if (!(guarantee > 0) || !(entryAmount > 0) || !(addOnRate >= 0)) return normalGoal;
  const paidEntries = (guarantee * POOL_CEILING_PER_GUARANTEE) / entryAmount;
  const worth = 1 + HEAVIEST_REBUYS_PER_ENTRANT + HEAVIEST_LIVE_SHARE_AT_BREAK * addOnRate;
  const opening = Math.floor(paidEntries / worth) - LATE_ARRIVALS_ONCE_COVERED;
  if (opening < ORDINARY_OPENING_FIELD) return normalGoal;
  const winners = Math.max(0, Math.floor(Number(p.satelliteQualifiers) || 0));
  return Math.max(1, Math.min(normalGoal, opening - winners));
}

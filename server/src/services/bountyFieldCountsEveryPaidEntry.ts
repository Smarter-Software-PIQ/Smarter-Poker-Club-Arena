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
 * overlay cover and the closing rescue are applied after it and are not
 * changed, so a short guarantee is still covered from every source. An
 * unreadable funding answer leaves the ordinary plan as it was.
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
  const room = Math.max(0, covering + 1 - p.paidEntries);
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

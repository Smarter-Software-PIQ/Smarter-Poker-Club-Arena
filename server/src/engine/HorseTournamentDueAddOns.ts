/**
 * THE ADD-ONS SEATED ENTRIES ARE DUE, AND THE POOL THE BOUNTY HEAD IS PRICED ON (2026-12-13, lane lead-20 worker
 * bounty3; read by holdemTournamentBountyHeadIsPricedOnTheDueAddOnPool, default OFF, and by nothing else).
 *
 * Root cause (docs/horse-root-causes.d/the-committed-pool-misses-the-add-ons-the-seated-field-is-due.md): the committed
 * prize pool (HorseTournamentCommittedPool, #13367) counts only the purchases already taken. A free-buy PKO's prize pool
 * is funded only by add-ons, taken when entry ends, so while entry is open its committed pool is 0.00 and a head priced
 * on it came out a median 1.226 times too large (#13367's grade, n 1,122).
 *
 * The add-on each entry still seated is due under the event's own terms (the add-on is offered, its period has not
 * ended, the prize pool is not final, the entry has not taken it) is counted at the MEASURED add-on rate of the event
 * class (HorseTournamentDueAddOns.data.ts: each player once, 30% cap, a refused cell reads its group, a refused group
 * forecasts nothing). One rate for every entry: nothing here reads who a player is. The due add-ons add their prize money
 * through the committed-pool rule itself (committedPrizePoolCents with the add-on count raised by the expected due
 * add-ons: the same terms, the same guarantee floor) and their chips to the chips in play.
 *
 * A DERIVED FIGURE FOR HORSE PRICING ONLY: it is never credited, never paid, never written; no payout reads it.
 *
 * Pure arithmetic: no clock (the caller says whether the period is over), no random draw, no identity, no I/O.
 */
import {
  committedPrizePoolCents,
  type CommittedPoolCounts,
  type CommittedPoolTerms,
} from './HorseTournamentCommittedPool.js';
import {
  HOLDEM_TOURNAMENT_ADD_ON_RATE_CELLS,
  type AddOnRateCell,
} from './HorseTournamentDueAddOns.data.js';

/** A cell is read only with this many players of its own... */
export const ADD_ON_RATE_MIN_PLAYERS = 20;
/** ...and no single player above this share of its opportunities. */
export const ADD_ON_RATE_MAX_PLAYER_SHARE = 0.3;

export interface AddOnRateTerms {
  readonly freeBuy: boolean;
  readonly isPko: boolean;
  readonly isBounty: boolean;
  readonly isMysteryBounty: boolean;
}

const usable = (c: AddOnRateCell | undefined): c is AddOnRateCell =>
  !!c &&
  Number.isFinite(c.rate) &&
  c.rate >= 0 &&
  c.rate <= 1 &&
  c.players >= ADD_ON_RATE_MIN_PLAYERS &&
  c.maxShare <= ADD_ON_RATE_MAX_PLAYER_SHARE;

/** The event class key of the measured table. */
export function addOnRateKey(t: AddOnRateTerms): string {
  const group = t.freeBuy ? 'fb' : 'paid';
  const kind = t.isMysteryBounty ? 'mystery' : t.isPko ? 'pko' : t.isBounty ? 'flat' : 'regular';
  return `${group}_${kind}`;
}

/** The measured add-on rate of the event class: its own cell, else its group, else null (no forecast). */
export function measuredAddOnRate(t: AddOnRateTerms): { rate: number; cell: string } | null {
  const key = addOnRateKey(t);
  const own = HOLDEM_TOURNAMENT_ADD_ON_RATE_CELLS[key];
  if (usable(own)) return { rate: own.rate, cell: key };
  const groupKey = `${t.freeBuy ? 'fb' : 'paid'}_all`;
  const group = HOLDEM_TOURNAMENT_ADD_ON_RATE_CELLS[groupKey];
  if (usable(group)) return { rate: group.rate, cell: groupKey };
  return null;
}

export interface DueAddOnState {
  /** The event offers an add-on (tournaments.add_on_available). */
  readonly addOnAvailable: boolean;
  /** The add-on period has ended (triggered and its end is past) or the prize pool is final: nothing more is due. */
  readonly addOnOver: boolean;
  /** Entries still seated with chips that have not taken the add-on. */
  readonly seatedWithoutAddOn: number;
  /** Chips one add-on gives. */
  readonly addOnChips: number | null;
}

export interface DueAddOns {
  /** Expected add-ons still due: seated entries without one x the measured rate. */
  readonly expected: number;
  /** Their chips. */
  readonly chips: number;
  /** The measured cell read ('' where nothing is due). */
  readonly cell: string;
}

/** The add-ons the seated field is still due; null where a figure the count needs is unreadable. */
export function dueAddOns(terms: AddOnRateTerms, s: DueAddOnState): DueAddOns | null {
  if (!s.addOnAvailable || s.addOnOver) return { expected: 0, chips: 0, cell: '' };
  if (!Number.isFinite(s.seatedWithoutAddOn) || s.seatedWithoutAddOn < 0) return null;
  if (s.seatedWithoutAddOn === 0) return { expected: 0, chips: 0, cell: '' };
  const chips = s.addOnChips;
  if (chips === null || !Number.isFinite(chips) || !(chips > 0)) return null;
  const rate = measuredAddOnRate(terms);
  if (rate === null) return { expected: 0, chips: 0, cell: '' };
  const expected = s.seatedWithoutAddOn * rate.rate;
  return { expected, chips: expected * chips, cell: rate.cell };
}

/**
 * The prize pool the bounty head is priced on: the committed pool (#13367's rule, unchanged) with the add-on count raised
 * by the expected due add-ons. Null where the committed pool or the due add-ons are unreadable.
 */
export function dueAddOnPricingPoolCents(
  terms: CommittedPoolTerms,
  counts: CommittedPoolCounts,
  due: DueAddOns | null
): number | null {
  if (due === null) return null;
  return committedPrizePoolCents(terms, {
    entries: counts.entries,
    recoveries: counts.recoveries,
    addOns: counts.addOns + due.expected,
  });
}

/** The Midway Union id the database's free-buy format reads (fn_ca_midway_free_buy_format). */
export const MIDWAY_FREE_BUY_OWNER_ID = 'fade0000-0000-0000-0000-000000000001';

/**
 * fn_ca_midway_free_buy_format, mirrored: the database charges no recovery fee where this is true
 * (fn_ca_process_tournament_chip_purchase_money_v1 and fn_ca_tournament_charge_split set the fee ratio to 0 for a Midway
 * free-buy format). The context's purchase quote reads no unit and so falls back to the ten percent ratio for a
 * free-buy rebuy (buy-in 0, fee 0); the pricing figure uses this to take no fee where the database takes none.
 */
export function isMidwayFreeBuyFormat(row: {
  readonly union_id?: string | null;
  readonly club_id?: string | null;
  readonly free_buy?: boolean | null;
  readonly tournament_type?: string | null;
  readonly buy_in_amount?: number | string | null;
  readonly buy_in_fee?: number | string | null;
  readonly satellite_target_id?: string | null;
  readonly variant?: string | null;
  readonly is_pko?: boolean | null;
  readonly is_bounty?: boolean | null;
  readonly is_mystery_bounty?: boolean | null;
  readonly bounty_amount?: number | string | null;
  readonly guaranteed_prize?: number | string | null;
}): boolean {
  if (row.union_id !== MIDWAY_FREE_BUY_OWNER_ID && row.club_id !== MIDWAY_FREE_BUY_OWNER_ID)
    return false;
  if (row.free_buy !== true) return false;
  if ((row.tournament_type ?? '').toUpperCase() !== 'MTT') return false;
  if (Number(row.buy_in_amount) !== 0 || Number(row.buy_in_fee) !== 0) return false;
  if (row.satellite_target_id != null) return false;
  if ((row.variant ?? '').toLowerCase() === 'satellite') return false;
  const pko = row.is_pko === true;
  const mystery = row.is_mystery_bounty === true;
  const bounty = row.is_bounty === true;
  if (pko && !mystery) return Number(row.bounty_amount) === 1 && Number(row.guaranteed_prize) === 0;
  if (mystery && !pko) return Number(row.bounty_amount) === 0.5;
  return !bounty && !pko && !mystery;
}

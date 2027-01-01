/**
 * WHO ON THE ROSTER NEEDS A LOOK (2026-12-31)
 *
 * Three tags a Player Management card can carry, worked out from what the
 * page already holds: the member's live seats, where they said they are and
 * the wallet figure printed on their card. Nothing here reads, writes, sends
 * or notifies; it is the page's own reading of its own card. Every threshold
 * lives in this file.
 */
import type { LiveSeat } from './clubLiveSeats';
import type { MemberLocation } from './memberLocation';

/** A cash session this many big blinds down (or more) reads Stuck. */
export const STUCK_BIG_BLINDS = 100;
/** A seat reads Just Sat for this long after its session began. */
export const JUST_SAT_MS = 2 * 60_000;
/** The pages where an empty wallet is worth a look. */
export const CASHIER_PAGES: readonly string[] = ['Cashier', 'Wallet'];

export type AttentionFlag = 'stuck' | 'just_sat' | 'cashier_empty';

export const ATTENTION_LABEL: Record<AttentionFlag, string> = {
  stuck: 'Stuck',
  just_sat: 'Just Sat',
  cashier_empty: 'At Cashier, Empty Wallet',
};

/** Stuck wears the error ink; the other two wear steel and cyan. */
export const ATTENTION_TONE: Record<AttentionFlag, 'danger' | 'live' | 'steel'> = {
  stuck: 'danger',
  just_sat: 'live',
  cashier_empty: 'steel',
};

const isCash = (seat: LiveSeat): boolean => !seat.tournament_id && !seat.is_tournament;

/** Down at least STUCK_BIG_BLINDS at this cash seat. An unknown figure is never Stuck. */
export function seatIsStuck(seat: LiveSeat): boolean {
  if (!isCash(seat)) return false;
  const { stack, buyIn, bigBlind } = seat;
  if (stack === undefined || buyIn === undefined || bigBlind === undefined) return false;
  if (!Number.isFinite(bigBlind) || bigBlind <= 0) return false;
  return (stack - buyIn) / bigBlind <= -STUCK_BIG_BLINDS;
}

/** The session at this seat began inside the last JUST_SAT_MS. */
export function seatJustSat(seat: LiveSeat, now: number): boolean {
  if (seat.seatedAt === undefined) return false;
  // A device clock a little behind the database's puts a new seat "in the
  // future" by seconds: that is still just sat.
  return now - seat.seatedAt < JUST_SAT_MS;
}

/**
 * On the Cashier or Wallet page right now with a wallet the card prints as
 * 0.00. Only for a viewer who is shown this member's financials; a wallet the
 * viewer cannot read is never called empty.
 */
export function atCashierWithEmptyWallet(
  location: MemberLocation | undefined,
  wallet: number | null | undefined,
  canViewFinancials: boolean
): boolean {
  if (!canViewFinancials || !location || !location.online) return false;
  if (!CASHIER_PAGES.includes(location.page)) return false;
  if (wallet === null || wallet === undefined || !Number.isFinite(wallet)) return false;
  return Math.round(wallet * 100) === 0;
}

export interface AttentionInput {
  tables: readonly LiveSeat[];
  location?: MemberLocation;
  wallet?: number | null;
  canViewFinancials: boolean;
  now: number;
}

/** The tags one card carries, in the order it prints them. */
export function attentionFlags(input: AttentionInput): AttentionFlag[] {
  const flags: AttentionFlag[] = [];
  if (input.tables.some(seatIsStuck)) flags.push('stuck');
  if (input.tables.some((seat) => seatJustSat(seat, input.now))) flags.push('just_sat');
  if (
    input.tables.length === 0 &&
    atCashierWithEmptyWallet(input.location, input.wallet, input.canViewFinancials)
  )
    flags.push('cashier_empty');
  return flags;
}

/**
 * The tags the Needs Attention key counts (owner, 2027-01-01). Sitting down is
 * routine, so Just Sat stays a tag on the card and is never counted. A new tag
 * must be given an answer here before it compiles.
 */
export const COUNTS_AS_ATTENTION: Record<AttentionFlag, boolean> = {
  stuck: true,
  just_sat: false,
  cashier_empty: true,
};

/** Whether a card's tags (as one key) put the member under Needs Attention. */
export const needsAttention = (key: string | undefined): boolean =>
  attentionFromKey(key).some((flag) => COUNTS_AS_ATTENTION[flag]);

/** Flags as one comparable value, so a memoized card re-renders only on a change. */
export const attentionKey = (flags: readonly AttentionFlag[]): string => flags.join(',');

export function attentionFromKey(key: string | undefined): AttentionFlag[] {
  if (!key) return [];
  return key.split(',').filter((flag): flag is AttentionFlag => flag in ATTENTION_LABEL);
}

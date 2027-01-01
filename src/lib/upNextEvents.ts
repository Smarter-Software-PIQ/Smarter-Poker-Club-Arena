/*
 * WHAT A PLAYER CAN PLAY NEXT (2026-12-31).
 *
 * A player knocked out of a scheduled tournament was shown their place and one
 * way on, "Game Lobby", which opened the club's front page and left them to
 * find a game themselves. Most sessions ended there. The result card now names
 * up to two events of the same club or union they can enter right now.
 *
 * This file is the choice and the words, with no network and no clock of its
 * own: every caller passes its rows and its `now`. The read is
 * services/upNextEventsFeed; the line on the card is
 * components/tournament/UpNextEvents.
 *
 * It offers and nothing else. Nobody is registered, nothing is charged and no
 * page opens until the player taps an event, and what opens is that event's
 * own details page, where Register still asks them.
 * Law: tests/a-prompt-offers-and-never-moves-the-player.law.test.ts.
 */
import { totalBuyIn } from '../utils/buyIn';
import { compareTournamentStartOrder } from './tournamentStartOrder';
import {
  tournamentEntryWindowOpen,
  tournamentInPlay,
  type TournamentEntryWindowRow,
} from '../utils/tournamentEntryWindow';
import { isTournamentEntryUnavailable } from '../utils/tournamentPresentation';

/** The columns the choice reads. The feed selects exactly these. */
export interface UpNextRow extends TournamentEntryWindowRow {
  id: string;
  name?: string | null;
  club_id?: string | null;
  union_id?: string | null;
  start_time?: string | null;
  buy_in_amount?: number | string | null;
  buy_in_fee?: number | string | null;
  current_players?: number | null;
  max_players?: number | null;
  is_private?: boolean | null;
  format_contract?: unknown;
}

export const UP_NEXT_COLUMNS =
  'id, name, club_id, union_id, start_time, buy_in_amount, buy_in_fee, current_players, max_players, is_private, format_contract, status, current_level, late_reg_levels, rebuy_levels, late_reg_mins, started_at, prize_pool_finalized, add_on_available, addon_from_start, addon_period_started_at, addon_period_ends_at';

export interface UpNextOffer {
  id: string;
  name: string;
  /** Entry price with its fee, in the event's own currency. Zero is free. */
  price: number;
  /** Epoch ms of the booked start; null for an event already running. */
  startsAtMs: number | null;
  /** Running, with late registration still open. */
  lateRegistration: boolean;
  /** Epoch ms of the booked start, kept for a running event too; it orders the list. */
  bookedStartMs: number | null;
}

/** How far ahead an event is still "next". Past this the lobby is the answer. */
export const UP_NEXT_HORIZON_MS = 12 * 60 * 60_000;
/** Never more than two lines on the card. */
export const UP_NEXT_LIMIT = 2;

export function upNextPrice(row: UpNextRow): number {
  return totalBuyIn(Number(row.buy_in_amount) || 0, Number(row.buy_in_fee) || 0, row);
}

function offerFor(row: UpNextRow, now: number): UpNextOffer | null {
  if (!row?.id || row.is_private === true) return null;
  const entrants = Number(row.current_players ?? 0);
  if (isTournamentEntryUnavailable(row, Number.isSafeInteger(entrants) ? entrants : -1))
    return null;
  const status = String(row.status ?? '').toUpperCase();
  const name = String(row.name ?? '').trim();
  if (!name) return null;
  const price = upNextPrice(row);
  if (tournamentInPlay(status)) {
    // A running event is offered only while its own entry window says open.
    if (!tournamentEntryWindowOpen(row, now)) return null;
    const booked = Date.parse(String(row.start_time ?? ''));
    return {
      id: row.id,
      name,
      price,
      startsAtMs: null,
      lateRegistration: true,
      bookedStartMs: Number.isFinite(booked) ? booked : null,
    };
  }
  if (status !== 'REGISTERING') return null;
  const startsAtMs = Date.parse(String(row.start_time ?? ''));
  if (!Number.isFinite(startsAtMs)) return null;
  // A start already passed with the row still REGISTERING is mid-launch: the
  // details page may refuse it, so it is not offered until it reads running.
  if (startsAtMs <= now || startsAtMs - now > UP_NEXT_HORIZON_MS) return null;
  return {
    id: row.id,
    name,
    price,
    startsAtMs,
    lateRegistration: false,
    bookedStartMs: startsAtMs,
  };
}

/**
 * Enterable this instant first (late registration), then by booked start: the
 * shared start order (owner 2027-01-01, src/lib/tournamentStartOrder.ts). Two
 * events in late registration used to compare by price and then by the
 * browser's locale order of their ids; they now order by their own start,
 * then name, then id, like every other tournament list.
 */
function soonestFirst(a: UpNextOffer, b: UpNextOffer): number {
  const key = (o: UpNextOffer) => ({
    lateRegOpen: o.lateRegistration,
    startMs: o.bookedStartMs ?? NaN,
    name: o.name,
    id: o.id,
  });
  return compareTournamentStartOrder(key(a), key(b));
}

export interface PickUpNextInput {
  rows: readonly UpNextRow[];
  now: number;
  /** Events the player already holds an entry in, in any state, and the one just played. */
  excludeIds: ReadonlySet<string>;
  /** What the player just paid, fee included. Unknown reads as free only. */
  playedPrice: number | null | undefined;
}

/**
 * Up to two events: the soonest the player can enter, then the soonest one
 * that costs no more than the event they just played (a free one always
 * qualifies). When the soonest is itself that cheap, the second line is the
 * next such event. Nothing to offer is an empty list, and the card says nothing.
 */
export function pickUpNext({ rows, now, excludeIds, playedPrice }: PickUpNextInput): UpNextOffer[] {
  if (!Number.isFinite(now)) return [];
  const seen = new Set<string>();
  const open: UpNextOffer[] = [];
  for (const row of rows) {
    if (!row?.id || excludeIds.has(row.id) || seen.has(row.id)) continue;
    seen.add(row.id);
    const offer = offerFor(row, now);
    if (offer) open.push(offer);
  }
  open.sort(soonestFirst);
  const first = open[0];
  if (!first) return [];
  const ceiling = Number.isFinite(Number(playedPrice)) ? Math.max(0, Number(playedPrice)) : 0;
  const second = open.find((offer) => offer.id !== first.id && offer.price <= ceiling);
  return second ? [first, second] : [first];
}

/** "Starts In 12 Min", "Starts In 2 Hr 5 Min", "Late Registration Open". */
export function upNextTimeWords(offer: UpNextOffer, now: number): string {
  if (offer.lateRegistration || offer.startsAtMs === null) return 'Late Registration Open';
  const minutes = Math.max(1, Math.ceil((offer.startsAtMs - now) / 60_000));
  if (minutes < 60) return `Starts In ${minutes} Min`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest === 0 ? `Starts In ${hours} Hr` : `Starts In ${hours} Hr ${rest} Min`;
}

/** The event's own details page, where Register asks. Never a seat, never a table. */
export function upNextPath(offer: Pick<UpNextOffer, 'id'>): string {
  return `/tournaments/${encodeURIComponent(offer.id)}`;
}

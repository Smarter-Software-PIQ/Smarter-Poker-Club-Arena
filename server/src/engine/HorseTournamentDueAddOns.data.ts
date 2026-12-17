/**
 * GENERATED from server/scripts/holdem-tournament-add-on-rate-fit/fit.sql (lane lead-20 worker bounty3, 2026-12-13), a
 * read-only query of tournament_players and tournaments. Do not edit by hand; re-run the query and copy its rows.
 *
 * What is measured: in every completed multi-table tournament (satellites excluded) whose add-on period started on or
 * after 2026-11-29 00:00 and ended before 2026-12-14 00:00 America/Chicago, every entry still in the event when the
 * add-on period started and registered before it ended is one opportunity; it is taken when tournament_players.add_on is
 * true. EACH PLAYER COUNTS ONCE: the rate of a cell is the mean over players of each player's own take rate in it. A
 * cell needs 20 players of its own and no player over 30% of its opportunities; a refused or missing cell reads its
 * group (free buy / paid), and a refused group reads nothing (no add-on is forecast). Nothing here reads who a player is:
 * one rate for every entry of the event class (owner rule: no rule keys on person against Horse, CLAUDE.md 10.5).
 *
 * Reported, NOT read: the same opportunities split by profile, before Dec 14: Horses take the add-on at 0.90 in free-buy
 * events and 0.73 to 0.76 in paid events; people's cells hold 1 to 13 players each (all refused by the 20-player rule).
 */
export const HOLDEM_TOURNAMENT_ADD_ON_RATE_VERSION = 'holdem-tournament-add-on-rate-v1' as const;

export interface AddOnRateCell {
  /** Mean over players of each player's own add-on take rate (each player once). */
  readonly rate: number;
  /** Players and opportunities in the cell. */
  readonly players: number;
  readonly opportunities: number;
  /** The largest single player's share of the cell's opportunities. */
  readonly maxShare: number;
  /** Standard error of the rate over players. */
  readonly se: number;
}

/** Keys: `${'fb' | 'paid'}_${'pko' | 'flat' | 'mystery' | 'regular'}` and the groups `fb_all`, `paid_all`. */
export const HOLDEM_TOURNAMENT_ADD_ON_RATE_CELLS: Readonly<Record<string, AddOnRateCell>> = {
  fb_all: { rate: 0.8958, players: 1010, opportunities: 14187, maxShare: 0.0018, se: 0.0029 },
  fb_mystery: { rate: 0.8944, players: 949, opportunities: 4559, maxShare: 0.0024, se: 0.0058 },
  fb_pko: { rate: 0.8978, players: 972, opportunities: 2649, maxShare: 0.0034, se: 0.0067 },
  fb_regular: { rate: 0.8978, players: 1001, opportunities: 6979, maxShare: 0.0021, se: 0.004 },
  paid_all: { rate: 0.7323, players: 1017, opportunities: 15269, maxShare: 0.002, se: 0.0045 },
  paid_flat: { rate: 0.7244, players: 894, opportunities: 2327, maxShare: 0.0043, se: 0.011 },
  paid_mystery: { rate: 0.7525, players: 510, opportunities: 746, maxShare: 0.0067, se: 0.0174 },
  paid_pko: { rate: 0.7316, players: 716, opportunities: 1297, maxShare: 0.0062, se: 0.0137 },
  paid_regular: { rate: 0.7353, players: 1013, opportunities: 10899, maxShare: 0.0019, se: 0.0051 },
};

/**
 * GENERATED from server/scripts/holdem-tournament-final-add-on-share-fit/fit.sql (lane lead-23 worker bounty4, 2026-12-18),
 * a read-only query of tournament_players and tournaments. Do not edit by hand; re-run the query and copy its rows.
 *
 * What is measured: in every completed multi-table tournament (satellites excluded) that offered an add-on, whose add-on
 * period started on or after 2026-11-29 06:00Z and ended before 2026-12-18 12:00Z, the add-ons taken by the end of the
 * event over its entries plus rebuys by the end. EACH EVENT COUNTS ONCE: the share of a cell is the mean over events. A
 * cell is read with 8 events of its own and no event over 30% of its purchases; a refused or missing cell reads its
 * group (free buy / paid), and a refused group reads nothing (no forecast, and the reader prices no head). Nothing here
 * reads who a player is.
 *
 * Why this and not the take rate of the seated field: only about 0.6 of entries are still seated when the add-on break
 * comes, and rebuys keep adding chips until then (bounty4/WHY.md section 2: the seated-field forecast put the regular
 * pool per chip of a free-buy PKO at 2.38 times what was finally paid per final chip).
 */
export const HOLDEM_TOURNAMENT_FINAL_ADD_ON_SHARE_VERSION =
  'holdem-tournament-final-add-on-share-v1' as const;

export interface FinalAddOnShareCell {
  /** Mean over events of (add-ons taken by the end) / (entries + rebuys by the end). */
  readonly share: number;
  /** Events in the cell and their entries plus rebuys. */
  readonly events: number;
  readonly purchases: number;
  /** The largest single event's share of the cell's purchases. */
  readonly maxShare: number;
  /** Standard error of the share over events. */
  readonly se: number;
}

/** Keys: `${'fb' | 'paid'}_${'pko' | 'flat' | 'mystery' | 'regular'}` and the groups `fb_all`, `paid_all`. */
export const HOLDEM_TOURNAMENT_FINAL_ADD_ON_SHARE_CELLS: Readonly<
  Record<string, FinalAddOnShareCell>
> = {
  fb_all: { share: 0.1796, events: 65, purchases: 98655, maxShare: 0.0187, se: 0.0046 },
  fb_mystery: { share: 0.1862, events: 19, purchases: 28843, maxShare: 0.0639, se: 0.0025 },
  fb_pko: { share: 0.1656, events: 18, purchases: 25834, maxShare: 0.0662, se: 0.011 },
  fb_regular: { share: 0.184, events: 28, purchases: 43978, maxShare: 0.0415, se: 0.0076 },
  paid_all: { share: 0.2004, events: 334, purchases: 58207, maxShare: 0.0278, se: 0.0046 },
  paid_flat: { share: 0.2287, events: 73, purchases: 8320, maxShare: 0.0214, se: 0.0081 },
  paid_mystery: { share: 0.1602, events: 29, purchases: 3587, maxShare: 0.0524, se: 0.0155 },
  paid_pko: { share: 0.1937, events: 47, purchases: 5171, maxShare: 0.0315, se: 0.012 },
  paid_regular: { share: 0.1972, events: 185, purchases: 41129, maxShare: 0.0393, se: 0.0064 },
};

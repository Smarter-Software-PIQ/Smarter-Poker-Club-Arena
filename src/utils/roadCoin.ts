/**
 * DONKEY CROSS'S COIN ROADS, AS A RECEIPT TELLS THEM (contracts 6, 7 and 8).
 *
 * Dan, 2026-10-11: every street has its own sealed coin, and a finished round names
 * them all. The server flips them, prices the road and checks both again before it
 * says `checked`; what a coin is worth or how it falls is its business alone (owner
 * rulings 2026-12-22 and 2026-12-24), so nothing here can work either out. The law
 * itself lives with its proofs in tests/helpers/choiceLaw/roadCoin.ts.
 */
/** The contract the last unsealed Donkey Cross rounds were dealt. */
export const ROAD_COIN_VERSION = 8;
export const ROAD_COIN_V7 = 7;
export const ROAD_COIN_V6 = 6;
/** Every contract whose road is a sealed coin per street. */
export function isRoadCoinVersion(version: unknown): version is 6 | 7 | 8 {
  return version === ROAD_COIN_V6 || version === ROAD_COIN_V7 || version === ROAD_COIN_VERSION;
}
/** The most streets a round may have (diamond_choice_rounds.max_steps). */
export const ROAD_COIN_MAX_STREETS = 20;

/** Multiplier cents per street (110 = 1.10x), for painting the road from its prizes. */
export function roadCoinLadderCents(prizes: readonly number[], betChips: number): number[] {
  return prizes.map((prize) => Math.round((prize / betChips) * 10000) / 100);
}

/** The multiples painted on the road until the quote of this entry arrives. */
export const ROAD_COIN_REFERENCE_CENTS: readonly number[] = [
  105, 112.43, 120.35, 128.83, 192.65, 288.3, 431.6, 647.2, 970.4, 1454.8,
];

/** How far the donkey would get: the safe streets before the first smash, read from
 * the coins the receipt names. Mirrors public.fn_choice_road_end_v6. */
export function roadCoinEnd(coins: readonly boolean[]): number {
  const smash = coins.indexOf(false);
  return smash < 0 ? coins.length : smash;
}

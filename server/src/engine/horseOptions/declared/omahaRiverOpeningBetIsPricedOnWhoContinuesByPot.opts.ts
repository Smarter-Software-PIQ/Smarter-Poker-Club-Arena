export {};
declare module '../../HorseLogic.js' {
  interface HorseDecideOpts {
    /** omahaRiverOpeningBetIsPricedOnWhoContinuesByPot (default off): a PLO4 cash heads-up river opening bet by a
     *  hand in the measured middle bands is priced on who continues at this pot size (measured outcomes by band, size,
     *  pot class and position) and checked when the price, its errors included, does not say the bet beats the check;
     *  PLO5 and PLO6 are never priced by it (HorseOmahaRiverWhoContinuesByPot.ts) */
    omahaRiverOpeningBetIsPricedOnWhoContinuesByPot?: boolean;
  }
}

export {};
declare module '../../HorseLogic.js' {
  interface HorseDecideOpts {
    /** omahaRiverOpeningBetIsPricedOnWhoContinues (default off): a PLO4/PLO5/PLO6 cash heads-up river opening bet by
     *  a hand in the measured middle bands is priced on who continues (measured outcomes) and checked when the
     *  price, its errors included, does not say the bet beats the check (HorseOmahaRiverWhoContinues.ts) */
    omahaRiverOpeningBetIsPricedOnWhoContinues?: boolean;
  }
}

export {};
declare module '../../HorseLogic.js' {
  interface HorseDecideOpts {
    /** HOLD'EM TOURNAMENT RE-RAISED OPENER, THE ALL IN PRICED ON THE OPTION'S OWN TABLES (2026-12-26, job ownline31;
     *  HorseHoldemTournamentReraisedOpenerAllInOwnTables.ts). The successor of
     *  holdemTournamentReraisedOpenerAllInIsRobustlyPriced: the same node, prices and rule (the all-in 4-bet at 40bb or
     *  less, made only where it beats folding and calling both at the worse of the Horses' and the people's answers),
     *  with the 4-bet-line hurdle read from a Horse-only table of its own (no table refuted against people is read)
     *  and nothing priced in a satellite or in an event that cannot be read. No random draw, no identity. Takes
     *  precedence over the five older options of the family. Default OFF: only explicit true turns it on; unset or
     *  false decides exactly as before. */
    holdemTournamentReraisedOpenerAllInIsPricedOnItsOwnTables?: boolean;
  }
}

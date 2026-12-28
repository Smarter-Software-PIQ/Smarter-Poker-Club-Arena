export {};
declare module '../../HorseLogic.js' {
  interface HorseDecideOpts {
    /** HEADS-UP, THE OMAHA COMMITMENT ZONE READS THE STACK IN PLAY (2026-12-27, PLO lane worker huopen2;
     *  HorseLogic.omahaHeadsUpCommitZoneStackInPlay and the V25 commitment zone of HorsePreflop). In an Omaha high
     *  tournament hand (four to six cards) with exactly two players dealt in (never a satellite, never All-In-Or-Fold),
     *  the Horse covering: the zone's three shares (what a pot raise costs, what the call costs, what is already in)
     *  are taken on the stack in play, the opponent's whole stack, not on the Horse's own. Where
     *  omahaTournamentOwnRaiseReraisedInTheCommitZoneIsPriced is on and answers its node, that price decides as it does
     *  without this option. Public stacks only; nobody's identity. Default OFF: only explicit true turns it on; unset
     *  or false decides exactly as before. */
    omahaTournamentHeadsUpCommitZoneReadsTheStackInPlay?: boolean;
  }
}

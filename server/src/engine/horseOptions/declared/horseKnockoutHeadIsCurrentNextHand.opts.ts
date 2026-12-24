export {};
declare module '../../HorseLogic.js' {
  interface HorseDecideOpts {
    /** A KNOCKOUT IS ON THE WINNER'S HEAD AT THE NEXT DECISION (2026-12-22, PLO lead-24 worker evfix25;
     *  services/TournamentPendingKnockouts.ts). In a progressive-bounty event every decision reads the heads as they are
     *  after each knockout its table has settled, instead of the last ledger read (behind the next deal in 63% of
     *  knockouts). No new price or rule: the same decision on the head that is really there. No identity, no draw.
     *  Default OFF: only explicit true turns it on; unset or false decides exactly as before. */
    horseKnockoutHeadIsCurrentNextHand?: boolean;
  }
}

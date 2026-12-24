export {};
declare module '../../HorseLogic.js' {
  interface HorseDecideOpts {
    /** A BUBBLE NEEDS A PRIZE BELOW FIRST (2026-12-22, PLO lane worker spinsfix26; TournamentBubbleFromPayout.ts). The
     *  tournament context's near-bubble line is true with one paid place and two players left: every heads-up hand of a
     *  one-prize Spin and of a heads-up Sit & Go was told it sat on the bubble. On, the whole decision reads the flag the
     *  event's payout really has: false where one place is paid or two players are left (prize equity is linear in chips
     *  there), unchanged where a place below first is paid and more than two are left. Nothing else of the context changes.
     *  Default OFF: only explicit true turns it on; unset or false decides exactly as before. */
    tournamentBubbleNeedsAPrizeBelowFirst?: boolean;
  }
}

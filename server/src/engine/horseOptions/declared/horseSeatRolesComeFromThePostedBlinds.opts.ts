export {};
declare module '../../HorseLogic.js' {
  interface HorseDecideOpts {
    /** SEAT ROLES COME FROM THE BLINDS REALLY POSTED (2026-12-22, PLO lead-24 worker seatorder24; HorseSeatRoles.ts).
     *  Where the small blind is dead (a tournament's dead-button rule) every reader of a seat's role takes it from
     *  gs.blindSeats instead of counting two seats from the button. In every other hand nothing is read differently.
     *  Default OFF: only explicit true turns it on; unset or false decides exactly as before. */
    horseSeatRolesComeFromThePostedBlinds?: boolean;
  }
}

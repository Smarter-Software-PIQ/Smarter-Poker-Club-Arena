export {};
declare module '../../HorseLogic.js' {
  interface HorseDecideOpts {
    /** WHAT A HORSE REMEMBERS COUNTS EVERY HAND (2026-12-22, PLO/NLH strategy lane lead-24 worker adapt26;
     *  services/HorseEveryHandBoot.ts). Two shared memories were filled only from hands a person was dealt into: at each
     *  boot, the record of what a player's Hold'em cash bets were shown to be, and, always, the reference his raise rate
     *  is compared with. With the option on both also count the other hands, for every opponent by the same rule. Loaded
     *  and learned only while switched on. Default OFF: only explicit true turns it on; unset or false decides exactly
     *  as before. */
    opponentMemoryCountsEveryHand?: boolean;
  }
}

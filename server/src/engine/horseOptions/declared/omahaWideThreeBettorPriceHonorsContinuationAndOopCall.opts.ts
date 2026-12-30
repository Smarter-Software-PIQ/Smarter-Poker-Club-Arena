export {};
declare module '../../HorseLogic.js' {
  interface HorseDecideOpts {
    /** OMAHA WIDE 3-BETTOR PRICE HONORS CONTINUATION AND OOP CALL (2026-12-29, HORSE-FIX-LIST rows 96 & 97).
     *  PLO4 / PLO5 / PLO6 high preflop (cash and tournament, single board, non-bomb-pot, non-AoF) against an
     *  observed (never presumed) wide 3-bettor / re-raiser:
     *  (1) On the non-all-in V38 `maniacPrice38` refusal path only (preserving V53 4-bet pressure and all
     *      existing V38 calls), replaces the double-counted unscaled domination + V53 realization bar with
     *      `wideThreeBettorCallRequiredEquity` (SPR-, position-, and width-scaled realization + domination)
     *      and calls iff `eq38 >= required` AND the unfloored unknown-opponent baseline continues (`!== 'fold'`).
     *  (2) In `omahaOopReraisedPotStrongRange`, honors a positive V38 `maniac_price` call against an observed
     *      wide re-raiser in PLO4 and PLO5 just as PLO6 already does, instead of overturning it with the 0.70
     *      OOP depth bar.
     *  No identity, no unshown card, no random draw. Default OFF: only explicit `=== true` activates it. */
    omahaWideThreeBettorPriceHonorsContinuationAndOopCall?: boolean;
  }
}

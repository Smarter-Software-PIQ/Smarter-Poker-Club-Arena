export {};
declare module '../../HorseLogic.js' {
  interface HorseDecideOpts {
    /** NLH CASH (TABLE AND LIGHTNING), THE PREMIUM RULE'S POSTFLOP WAGER IS PRICED (2026-12-24, lane lead-25 worker
     *  nlh28; HorseLogic.holdemPremiumPostflopBetPrice). Flop, turn or river, nothing to call: the bet or all-in the
     *  premium rule ("QQ+ and AK never passive") makes in place of the decision's check stands only where the
     *  engine's opening price of that wager (heads-up; three or more on the turn or river: the multiway price) is
     *  above its price of the check. Otherwise, or with no price (an all-in conversion has none), the check stands, at the decision and at the commit
     *  door. Never adds or resizes a bet, never touches preflop or a tournament; no identity, no shared random draw.
     *  Default OFF: only explicit true turns it on; unset or false decides exactly as before. */
    holdemPremiumPostflopBetIsPriced?: boolean;
  }
}

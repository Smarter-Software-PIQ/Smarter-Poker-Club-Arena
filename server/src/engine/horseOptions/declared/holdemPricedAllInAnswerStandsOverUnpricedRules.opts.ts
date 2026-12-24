export {};
declare module '../../HorseLogic.js' {
  interface HorseDecideOpts {
    /** NLH TOURNAMENTS, A PRICED ALL-IN ANSWER STANDS OVER A RULE WITH NO PRICE (2026-12-24, lane lead-25 worker nlh28).
     *  Preflop. Where the decision handed to the premium rule (QQ+/AK never flat; a dominated hand folds to a big
     *  re-raise) is the all-in call price's own call or fold and the rule would change it, the priced answer stands;
     *  where the decision handed to the deep-shove rule is the first-in all-in the knockout-head option priced with
     *  the heads behind, the all-in stands; the commit door does not hand that decision to those two rules again. The
     *  owner's short all-in call floor and the prize arbiter's lock are untouched. No price added, no identity, no
     *  random draw. Default OFF: only explicit true turns it on; unset or false decides exactly as before. */
    holdemPricedAllInAnswerStandsOverUnpricedRules?: boolean;
  }
}

export {};
declare module '../../HorseLogic.js' {
  interface HorseDecideOpts {
    /** A CREDIBLE OPPONENT READ IS NOT WITHHELD ON A HAND COUNT (2026-12-27, PLO/NLH lane worker gate28;
     *  HorseOpponentExploit.withManiacCredibilityGate, headsUpOmahaRaiseEnvelope, presumedAggressorRead). Where the
     *  Hold'em maniac sample gate is on, its two floors (15 decayed hands, 8 decayed re-raise chances) are not asked:
     *  its own 0.90 test decides the raise route and the same test on the maniac re-raise line decides the re-raise
     *  route. Omaha: the presumption's 0.90 disproof is asked from the first hand; heads-up PLO4/PLO5/PLO6 raises per
     *  hand engage over the lower of the cell's edge and one half of all hands. No fitted number, no identity, no
     *  random draw. Default OFF: only explicit true turns it on; unset or false reads exactly as before. */
    opponentReadIsNotWithheldOnAHandCount?: boolean;
  }
}

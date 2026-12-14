export {};
declare module '../../HorseLogic.js' {
  interface HorseDecideOpts {
    /**
     * holdemTournamentAllInIsPricedOnPrizeAgainstThePlayersInvolved (lane lead-20 worker prize2, 2026-12-13, default
     * OFF, read `=== true`): in the prize zone of a No Limit Hold'em tournament (from ceil(paid / 2) places before the
     * money through the final table; not satellites, not All-In-Or-Fold, entry closed), preflop, effective 25 bb or
     * less, the call of a lone all-in, the first-in jam, the re-jam and the committing call are priced in prize
     * equity (Malmuth-Harville, exact at 10 alive or fewer, the engine's seeded sampler above) against the players
     * actually involved, each opponent's call read at his own pairwise factor against the Horse; the price is the
     * decision (no strength-bar premium, no random draw). Bounty value is left as it is today
     * (HorseHoldemTournamentAllInPrizeAgainstThePlayers.ts).
     */
    holdemTournamentAllInIsPricedOnPrizeAgainstThePlayersInvolved?: boolean;
  }
}

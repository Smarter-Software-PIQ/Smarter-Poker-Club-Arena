export {};
declare module '../../HorseLogic.js' {
  interface HorseDecideOpts {
    /** CROSS-STAT EMPIRICAL BAYES SOFT TENDENCY-CLUSTER PRIOR -> 100% INDIVIDUALIZED TAKEOVER (2027-01-01, tendency29).
     *  Added to OPPONENT_RECORD_CONSUMERS so {opponentRecord} is attached from Hand #1 when active across NLH, PLO4,
     *  and PLO5 (and operates across PLO6 via {opponentRecord} when armed + current-session ExploitCounters).
     *  Uses continuous soft responsibility weights across 5 human-only fitted tendency archetypes (tight_passive, tag,
     *  loose_passive_station, hyper_lag_maniac, aggro_jammer) from fast public stats (vpip, pfr, rfi, betCheckedTo)
     *  ONLY to shift the starting prior on thin rare spots (threeBet, foldTo3Bet, foldToBet, riverCall), bounded
     *  <= 0.42, asymmetrically damped 0.5x on the exploitable side, and washing out smoothly to 0% cluster weight /
     *  100% individualized record as n_ind / (n_ind + K_stat) -> 1. Zero hard cliffs, zero identity, zero unshown
     *  hole cards, zero random draws. Default OFF: only explicit true turns it on. */
    opponentRecordSoftTendencyPriorShiftsRareSpots?: boolean;
  }
}

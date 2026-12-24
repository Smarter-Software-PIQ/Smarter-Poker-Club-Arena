# The big-blind call price reads only the parts of the realised share that repeat (holdemTournamentBigBlindCallShareIsReplicated, default OFF)

2026-12-24, lane lead-25 worker nlh28 (lane folder plo-lead16-01BNteGa/nlh28).

The hand-shape terms of the big-blind call price were fitted on one week and did not repeat on the next (small pairs priced 1.0 big blind too high). With the new option on, and only where its parent `holdemTournamentBigBlindCallIsPricedAtEffectiveDepth` acts, the price is taken without the hand-shape term, except ace-high offsuit, kept at a fixed -0.081 (chosen after looking at Dec 4-23, so only hands from Dec 25 on are evidence). It never folds a hand the parent calls. Off: identical. Registered by migration 20261224162607_horse_option_register_big_blind_call_share_replicated. Not graded.

# The re-raised opener is priced by the re-raise size on the exact line (holdemTournamentReraisedOpenerIsPricedBySize, default OFF)

2026-12-20, lane lead-23 worker reraise22 and lead-24 worker reraise22b (lane folders plo-lead16-01BNteGa/reraise22, reraise22b).

The successor of `holdemTournamentOpenerFacingReraiseIsPricedOnEveryAnswer` (#13561, graded NOT MET on scope and realisation). The new option prices only the exact first-in-raise, one-re-raise line, never touches aces, kings, queens or ace-king, reads the re-raiser's range by the re-raise size, stands aside where the engine's own 4-bet line is measured to be worth more, and its call's realisation is fitted on results with the all-in run-out luck removed (held out on Dec 14 - Dec 18: centred). Off: identical. Registered by migration 20261220194418 (no switch row). Not graded yet: grade on hands from 2026-12-19.

Follow-up (lead-24 worker rangefix24, 2026-12-20): the re-raiser's range for a non-all-in re-raise is also keyed on the opener's position (players who acted after the open: 3 or fewer, 4-5, 6 or more), because re-raisers re-raise far tighter against early opens and the Horse's strong hands are mostly early opens. Tables refitted (fit4.py); still default OFF and not graded.

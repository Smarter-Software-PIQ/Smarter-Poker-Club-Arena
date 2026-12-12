# The blind defence prices the jam on the opener's measured fold (holdemTournamentBlindDefenceJamIsPricedOnMeasuredFolds, default OFF)

2026-12-11, PLO lead-19 worker bd3 (lane folder plo-lead16-01BNteGa/bd3).

The successor of `holdemTournamentBlindDefenceIsRobustlyPriced` on the same node (Hold'em tournaments, a blind facing
the first non-all-in raise at 25 big blinds or less). The robust rule is unchanged; where it turns a fold into a call,
the all in is priced once more on the opener's measured fold to a blind's jam, read by his position and the price the
jam lays him (`HorseHoldemTournamentOpenerFoldToJam.data.ts`: public actions only, each player once), and replaces
the call only by a 0.10 big blind margin over the call and over folding under every model. Off: identical (flag-off 0
differences of 34,254). Registered by migration 20261211180912 (no switch row).

Graded once, Evidence NOT MET: real hands gain (+0.871 +/- 0.035 big blinds per changed decision, n 4,197; the added
step +0.863 +/- 0.150 against the predecessor's call, n 384) but HVH48-E stays 3 fixed / 11 newly wrong, HVH-TRN2 is
200 / 52 against the predecessor's 211 / 52, and the cost and scope bars failed. Root cause:
docs/horse-root-causes.d/holdem-tournament-blind-defence-jam-read-a-position-blind-fold.md. Authority and grade:
docs/horse-option-authority.d/holdemTournamentBlindDefenceJamIsPricedOnMeasuredFolds.md.

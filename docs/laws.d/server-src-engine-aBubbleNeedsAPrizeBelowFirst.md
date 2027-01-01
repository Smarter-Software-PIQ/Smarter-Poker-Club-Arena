# server/src/engine/aBubbleNeedsAPrizeBelowFirst.law.test.ts

No tournament format reports a bubble its payout does not have: the near-bubble flag is refused only for a complete context with one paid place, two players left and a prize curve that pays first place alone (linear in chips, computed in the law); a satellite with one ticket and a left-over cash place, and any context that is not complete, keep the flag; and with `tournamentBubbleNeedsAPrizeBelowFirst` on a heads-up decision of a one-prize event is the decision without the flag.

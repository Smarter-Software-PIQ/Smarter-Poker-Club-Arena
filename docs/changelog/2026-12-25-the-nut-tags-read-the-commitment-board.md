# The nut-discipline leak tags read the board the Horse committed on

**What was wrong.** `detectLeaks` judged a flush, straight or full house on the
final board even when the stack went in on an earlier street. Review 4344771
(2026-12-24, PLO4, -554bb) got it in on the turn with T9 on 8-J-4-Q, the nut
straight with a flush draw, and was tagged `dominated_straight_stackoff`
because the river K made AT a better straight. Review 4344195 (PLO5, -392bb)
got it in on the turn with the nut straight and was tagged
`straight_into_flush_stackoff` for a third heart on the river.

**Size.** Seven days to 2026-12-24, losing rows whose last voluntary chip went
in before the river, by tag: Omaha non-nut flush 120 of 733, second-nut flush
54 of 224, dominated straight 70 of 318, straight into flush 151 of 491;
Hold'em non-nut flush 143 of 393, non-nut straight 35 of 121, straight into
flush 66 of 196, underfull 50 of 91. Those rows were judged on a card not yet
dealt. Some keep their tag, because the hand was already dominated.

**Cause.** `plo_paired_board_nut_stackoff` got the commitment-board rule on
2026-11-25. The other branches of the same block, and the Hold'em mirror, did
not.

**Fix.** Both blocks judge the hand on `boardAtLastCommitment`. A preflop
commit has no made hand and carries none of these tags. Rows with no readable
actions keep the final board, as before.

**What it does not change.** No Horse decision: these tags are read by the
nightly audit and the self-tuner's diagnostics only. Stored rows are not
rewritten, so the counts step down on the release day; that step is the
detector, not the Horses.

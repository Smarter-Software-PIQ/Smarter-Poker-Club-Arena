# Heads-up, an open the Horse would fold to a shove is not raised small (default OFF, not graded) (2026-12-27)

PLO lead-28 worker huopen28, on the owner's complaint of Dec 27. The option ships dark: no Horse decision changes until the lane lead switches it.

## What was found

Heads-up, the Horse decides whether it is short enough to play all-in-or-fold by looking at its own chips only. When it held the big stack and the other player 9 to 13 big blinds, it opened with a small raise as if both were deep and folded to the all-in. The engine's own value step put the all-in above that raise on two of the owner's hands and kept the raise on a tie-break. In heads-up play of Dec 6 to 13 every one of the 92 such raise-then-folds at 15 big blinds or less was by a Horse that had the bigger stack.

## What changed

- New option `holdemTournamentHeadsUpOpenItWouldFoldToAShoveIsNotRaisedSmall`, default OFF: between the last two players of a no-limit hold'em tournament, first in, with 15 big blinds or less in play, a small raise the Horse's own cards would fold to a shove over is replaced by the highest-valued of all-in, limp and fold wherever the engine's own values put the all-in at least as high as the raise.
- It only replaces a small raise. A fold never becomes an all-in. It reads nothing about the opponent.

## What is next

The lane lead decides the switch after a test on fresh hands with bars written before them. The full repair (the all-in-or-fold line read on the stack in play) is a second option with its own test.

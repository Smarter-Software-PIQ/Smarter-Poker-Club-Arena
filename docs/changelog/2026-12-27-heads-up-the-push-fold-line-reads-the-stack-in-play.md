# Heads-up, the all-in-or-fold line reads the stack in play (default OFF, not graded) (2026-12-27)

PLO lead-28 worker huopen28, on the lane lead's ruling of Dec 27 after the owner's complaint of the same day. The option ships dark: no Horse decision changes until the lane lead switches it.

## What was found

Heads-up, the Horse decided whether it was short enough to play all-in-or-fold by its own chips only. With the big stack against a short opponent it opened small as if both were deep; with the short stack it played the solved all-in-or-fold chart. In heads-up play of Dec 6 to 13 a covering Horse raised small 718 times out of 939 at 15 big blinds or less in play, where a short-stacked Horse raised small 24 times out of 1,168.

## What changed

- New option `holdemTournamentHeadsUpPushFoldLineReadsTheStackInPlay`, default OFF: with two players dealt in to a tournament hand, the all-in-or-fold chart is asked at the smaller of the two stacks. The chart itself does not change.
- On the same earlier hands it would change 501 of 908 decisions, 478 of them a small raise becoming the all-in and 13 a fold becoming the all-in.

## What is next

It is the wider of two repairs and has its own test on fresh hands, with bars written before them. The narrower option (`holdemTournamentHeadsUpOpenItWouldFoldToAShoveIsNotRaisedSmall`) is judged first.

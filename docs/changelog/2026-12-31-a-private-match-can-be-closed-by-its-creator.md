# 2026-12-31: the creator of a private match can close it

A player opened a private 5 Chip Spin at 03:40Z on December 31, nobody joined, and Unregister & Close was refused 14 times. Their 5 chips stayed in the game.

**Cause.** The close function refunded the player and then marked the event cancelled itself. Production refuses that without a lifecycle marker, a close time and a cancellation receipt, and a refusal undoes the refund too. It has been this way since private matches shipped on November 23. Its PostgreSQL test used simplified tables that have none of those guards.

**Change** (migration `20261231042409`). `atomic_cancel_tournament` now refunds the players and ends the event, as the unfilled-Spin sweep already does for the same match after 160 minutes. Who may close a match, and what each player gets back, are the same. A close during a maintenance break is still refused, and moves nothing.

**Proof.** A new scenario opens and closes a private Spin and a private Heads-Up on production's own schema. It also caught the first version of this fix, which refunded the players before cancelling: the receipt refuses seats released by an earlier step.

**The proof runs at night now.** Its test events start 30 minutes from now, so from 22:30 to 06:00 Chicago every scenario was refused for starting outside the daily hours.

**Still open.** `SpinHumanWaitingForOpponents` also counts a private match that is only waiting for its invited friends, which no horse may join. That is a separate change.

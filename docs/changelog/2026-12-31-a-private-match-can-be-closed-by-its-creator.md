# 2026-12-31: the creator of a private match can close it

A player opened a private 5 Chip Spin at 03:40Z on December 31, nobody joined, and Unregister & Close was refused 14 times. Their 5 chips stayed in the game.

**Cause.** The close function refunded the player and then marked the event cancelled itself. Production refuses that without a lifecycle marker, a close time and a cancellation receipt, and a refusal undoes the refund too. It has been this way since private matches shipped on November 23. Its PostgreSQL test used simplified tables that have none of those guards.

**Change** (migration `20261231042409`). After the refunds, the empty event is ended by `atomic_cancel_tournament`, the same way a club operator's Close works. Who may close a match, and what comes back, are the same.

**Proof.** A new scenario opens and closes a private Spin and a private Heads-Up on production's own schema.

**Still open.** `SpinHumanWaitingForOpponents` also counts a private match that is only waiting for its invited friends, which no horse may join. That is a separate change.

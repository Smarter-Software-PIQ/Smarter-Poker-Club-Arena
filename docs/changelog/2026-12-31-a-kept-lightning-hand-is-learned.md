# A Lightning hand settled from its kept result is learned (2026-12-31)

**OpponentHudDrift (466539).** The nightly check of December 30 found six PLO4 profiles one hand short. All six sat in
one hand, `0d280f9d-4eec-4e75-8841-d9ce2707786b`.

The hand ended at 01:00:05Z on December 31, as the 01:00Z break began, so its settlement got no answer. The engine kept
the result and settled it at 01:05:05Z, after the break. The lifetime profiles and the player HUD learn a Lightning hand
from the host's own settle answer, and this hand never gave one. It was in `hand_history` and in nobody's profile.

`settleKeptLightningHands` now gives both stores each hand it settles. `keepUnsettledLightningHand` does the same when
it finds the hand had settled after all. Both use `learnHandedOffHand`, the read added on December 25 for the same gap
at a classic table. Each store refuses a hand it already holds, by id.

The six profiles stay one hand short. No chips are involved: the hand itself settled correctly.

Tests: `aFinishedHandSettlesFromItsKeptResult.law.test.ts`, `aHandThatCouldNotSettleKeepsItsResult.law.test.ts`.

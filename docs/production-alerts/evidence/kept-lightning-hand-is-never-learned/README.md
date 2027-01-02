# OpponentHudDrift 466539: one Lightning hand in nobody's profile

Read from production on 2026-12-31, read only.

- **Alert, 10:44:04Z:** 6 of 1,429 profiles differ for 2026-12-30; 6 hands not counted, 0 extra, 0 with a different sum.
- **The hand:** every stored hand of that Chicago day was compared with every profile's day list. 38 were in no list:
  37 bomb pots, which this store does not count, and one PLO4 hand with six players.

| `0d280f9d-4eec-4e75-8841-d9ce2707786b`                                    | time (UTC)   |
| ------------------------------------------------------------------------- | ------------ |
| hand ended                                                                | 01:00:05.692 |
| result kept, outcome `settlement_unknown:fn_lightning_settle_hand_failed` | 01:00:09.752 |
| offered for settlement (first and only offer)                             | 01:05:01.322 |
| settled and saved                                                         | 01:05:05.655 |

- **Same engine before and after** (build `2216a349`): this was not a table handoff, so the fix of December 25 did not
  reach it.
- **Cause, from source:** `opponentHudOnAcceptedHand` runs in `LightningHandBackend.settle` on an ok answer.
  `settleKeptLightningHands` calls `fn_lightning_settle_kept_hand` itself and told neither store.
- **The other path** (a hand found already settled when its result is offered for keeping) is the same gap read from
  source. No production case of it was looked for.

**Regression tests on the old source** (three source files from `origin/main`, new tests kept): 2 failed, 18 passed.
With the fix: 20 passed.

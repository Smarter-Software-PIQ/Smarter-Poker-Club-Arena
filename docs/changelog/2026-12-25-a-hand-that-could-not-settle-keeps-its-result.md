# A hand that could not settle keeps its result (2026-12-25)

**What was lost.** A Lightning settlement is one database call. When it is refused, everything it carried rolls back, and
the reaper voids the hand ten minutes later. On December 23 and 24 our own faults refused sixteen finished hands. Twelve
winners could be paid (`20261224041211`) because everybody else had folded, and folds are rows. Four hands had two
players left (63176629, 63234188, 63264738, 63282158). Who won them existed only in the engine's memory, so they cannot
be settled, then or now. A physical table's hand never had this gap: its request is stored before it is committed.

**Now.** When a settlement is refused, never answered, or meets a frozen Cluster or a lost lease, the engine hands the same
request to `fn_lightning_keep_unsettled_hand` and keeps trying for about twenty minutes (`20261225163623`,
`LightningUnsettledHand.ts`). It moves no chip.

- **Private.** The hand row can hold cards, so the record sits behind row security with no grant to any role, and no
  function returns it. The alert names the winner and the amount, never a card.
- **Owed.** A voided hand with a record raises one `lightning_settlement` warning. A hand voided in the middle of play has
  no result, its bets went back, and nobody is owed.

**Limit.** If the engine process ends in the seconds between the last card and the settlement, the result is still lost.

**Proof.** `scripts/ci/test-a-hand-that-could-not-settle-keeps-its-result.py` (PostgreSQL 17) and
`aHandThatCouldNotSettleKeepsItsResult.law.test.ts`, which fails on the old engine: it kept nothing.

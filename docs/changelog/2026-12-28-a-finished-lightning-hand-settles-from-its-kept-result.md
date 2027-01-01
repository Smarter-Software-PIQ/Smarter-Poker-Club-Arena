# A finished Lightning hand settles from its kept result (2026-12-28)

**What was wrong.** Since December 25 a finished hand that could not settle keeps its result, but nothing used it: the
hand was still voided, its bets went back and its winner was not paid. On December 27 this happened to two winners.

- Hand 63585729 ended one second into the 4:00 PM cutover. The freeze refuses every chip, the old engine stopped, and
  nobody asked again. The new engine was dealing on the same table at 4:05:03 PM. The hand was voided at 4:07:52 PM.
- Hand 63525615: the engine lost its table for a few seconds and voided the hand itself, six seconds after its result was
  kept. The next engine was dealing on the same table within ten seconds.

**Now.** The reaper names these hands (`kept_due`) and does not void them while they are being asked for. The engine that
receives the pass settles each one with `fn_lightning_settle_kept_hand`, in a transaction of its own: the kept request,
unchanged, through the ordinary settlement door, under the lease that is live on the table now. An engine that lost its
table leaves the hand to that path, once the database says it has the result (at most 20 seconds; otherwise it voids the
hand as before). No timer was added.

**It ends.** A refusal that cannot change, or eight asks at least ten seconds apart, and the hand is voided and alerted as
before, without waiting for its ten-minute deadline. Time inside a platform freeze is not counted.

**Not covered.** A hand settled this way does not run the bad beat jackpot check, does not teach the Horses and does not
send its players the hand receipt: the engine that dealt it is gone. If no engine takes the table again within about two
minutes, the hand is voided and owed, as before.

**Proof.** `scripts/ci/test-a-finished-lightning-hand-settles-from-its-kept-result.py` runs production's settlement and
reaper bodies on PostgreSQL: once, never twice, never after a void, chips conserved, and it shows the old reaper voiding
the same hand. `aFinishedHandSettlesFromItsKeptResult.law.test.ts` covers the engine.

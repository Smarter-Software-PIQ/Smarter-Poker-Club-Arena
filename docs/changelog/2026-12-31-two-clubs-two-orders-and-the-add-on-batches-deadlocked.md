# Two clubs, two orders, and the add-on batches deadlocked (2026-12-31)

**What happened.** In the Nightly 35K's add-on break (8:53 PM Chicago), the first large one after an event's batches began to
sell side by side (20261231203646), 27 purchases were refused with "deadlock detected". 346 of the 348 Horses who ordered an
add-on got it; two did not. Nobody paid for an add-on he did not get, and the prize pool equalled its escrow.

**Cause.** Each purchase adds to `ca_club_data_game_ct`, one row per club per event. It was not among the shared rows a batch
writes once at its end. Two batches that reached players of two clubs in opposite orders each held one club's row and waited
for the other's until the one-second deadlock check refused a Horse.

**Why the stress runs missed it.** The row is only written once the one-row table `ca_club_data_ct_state` is filled, and the
production copy they ran on had it empty. With production's settings loaded the same run reproduced it: 47 of 270 refused.

**Fix** (`20270101030100`). Inside a batch the club's total is added up and written once at the end, in club order. A Horse
held up only by another writer for a moment is left out of the batch's answer, so the engine asks again in the same break.

| 270 Horses, two clubs, mixed order | refused | time per add-on |
| ---------------------------------- | ------- | --------------- |
| one batch at a time                | 0       | 17.4 ms         |
| two batches, before                | 47      | 193.2 ms        |
| two batches, now                   | 0       | 12.2 ms         |

Wallets, stacks, ledger, escrow, promo custody and every club report were identical to the one-at-a-time result.

**Held by** `scripts/ci/test-an-events-add-on-batches-sell-side-by-side-postgres.py`, a required check. It now sells to two clubs in
opposite orders and compares each club's total with what its players paid. It fails on the version this replaces.

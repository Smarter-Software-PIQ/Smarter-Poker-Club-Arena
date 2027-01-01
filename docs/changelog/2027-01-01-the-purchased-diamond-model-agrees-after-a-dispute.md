# The purchased Diamond model agrees after a dispute (2027-01-01)

Issue #15756. The random play in `tests/chips-follow-the-diamonds-that-paid.law.test.ts` failed in most long runs, and
once in CI on a pull request that had nothing to do with it. The test's model and `fn_ca_purchased_diamonds` gave
different figures, sometimes lower on the server and sometimes higher.

**The model was wrong. The functions were right, and nothing in the database changes.**

## The cause

A player with a pack in dispute may still spend those Diamonds. They pay as rewards, and the pack counts them as gone.
When a spin that spent them also won Diamonds, the model looked at the wallet only after the win, so the won Diamonds
hid that the disputed ones were spent. The server looks when the payment is taken, before the win. Ruling 27 settles
which is right: won Diamonds are rewards whatever paid for the spin (5), and a pack never counts Diamonds the wallet no
longer holds (2). Every other step that spends from a pack in dispute already took them off in the model; the spin did
not.

The wrong pack was in dispute, so it was in no total. It showed hundreds of steps later:

- The dispute is won, and the model counts Diamonds that were spent: the server is lower. Shortest play: buy 1,000,
  dispute them, spin 1,000 and win Diamonds, win the dispute.
- The card of another, spent pack is refunded. The model thinks the packs hold more than the wallet and takes too much
  from the newest pack: the server is higher.

## The second fault

When the games' owner runs short of Diamonds, the platform covers the prize from the Diamond house. The read of
production in this folder had not run that path, so the house table and two functions were missing. The test now takes
them, and the earmarks the balance is read against, out of the migrations that made them.

## So it cannot come back unseen

- The model is compared with the server pack by pack after every step, packs in dispute too. The old model now fails on
  the spin itself, not at some later dispute or refund.
- Both plays, and the platform cover with an empty and with a part-filled house, are named cases in `sequences.sql`.
- One seed plays one play, step for step, and a failure names its seed. The default play is always the same, so it no
  longer fails a change that did not cause it. `SPLIT_SEED` picks another and `SPLIT_SPINS` a longer one.

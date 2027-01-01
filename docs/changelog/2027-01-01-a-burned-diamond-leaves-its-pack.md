# A burned Diamond leaves its pack, and the club mint has its fence written down (2027-01-01)

**The burn.** `fn_ca_burn` takes Diamonds out of a player's wallet: an expired lifetime month, or a correction by staff. It
did not tell the purchase records. A player with 300 bought and 100 free Diamonds who had 350 retired kept a pack of 300
over a wallet of 50, and the next free Diamonds the Mint gave read as bought, so they could win chips that cash out.
Migration `20270101073551` adds the one call every other door makes. It needs `20270101034500` first and refuses without
it. `tests/a-burned-diamond-leaves-its-pack.law.test.ts` shows both.

**Why it was missed.** The purchase records were followed by the two shared doors, and these functions write the wallet
themselves. The World Hub's `fn_offerwall_settle` was the other one and has its own change there.

**The club mint.** Ruling 27 has a rule 11: owners may keep turning Diamonds into chips in their own club, because those
chips cannot leave it. `tests/chips-never-leave-a-club-outside-a-union.law.test.ts` holds that. It also names six gaps
that are open today. They are listed in the ruling and are not fixed here.

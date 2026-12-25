# One promo notice per Plinko game

Owner request, December 22, 2026 (Dan): "for plinko its one notification for all promo chips at the
end, even if they drop the balls one at a time".

**Cause.** Every Plinko ball pays its own promo grant, and `fn_ca_promo_grant_notice` sent a notice
for every grant. Two players got 93 "Promo Chips Received" notices of 0.01 inside three minutes.
The later stages repeated the same way: 282 unlock notices so far, and a player holding one hundred
tiny grants was due one hundred expiry reminders.

**Fix.** `fn_wheel_plinko_release` already knows when the last ball is released. It now sends the
one notice there, with the game's total: "You Got 1.50 Free Chips From Plinko. Pay 6 In Fees To Cash
Them Out, Plus Anything You Win With Them." Balls send nothing themselves. Unlock is said once, when
no ball of the game is still open, and each expiry reminder once per game.

The notice names one fee number because fees go through the balls in order: the whole game is
unlocked at the full 4x total, while 2x of the total is not when every ball's winnings unlock.

A player who stops part way hears nothing until the game is finished. Per-ball milestone rows are
still recorded. No grant, amount, target, lock, expiry or payout changes, and no sent notice is
rewritten.

**Proof.** `tests/unit/plinkoOnePromoNotice.pg.test.ts` plays whole games on a private PostgreSQL
server through the real migration: one hundred balls one at a time, a mix with Drop All, an empty
last ball, replays, unlocks, expiry, a Horse account and an ordinary gift.

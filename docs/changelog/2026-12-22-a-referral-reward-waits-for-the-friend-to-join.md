# A referral reward waits for the friend to join the club (2026-12-22)

Owner rule, 2026-12-22: before the referral bonus goes out, the new player must have fully verified email and phone and joined the club. Only then are the 10 chips released, as Promo Chips from the Midway Union promo wallet.

## What was already true

- The payment is Promo Chips from the Midway Union promo wallet: `midway_referral_pay` calls `fn_promo_disburse('union', Midway, 'player', inviter, amount)`, amount 10 from the campaign row.
- A verified phone and a verified email were required.

## What was missing

The join. `midway_referral_verdict` answered `earned` for an invite still at `signed_up` or `verified`, while the panel told the inviter "When They Join And Verify Phone And Email".

## Fix

`20261222164106_a_referral_reward_waits_for_the_friend_to_join_the_club.sql`: the verdict gains `waiting_join` (the invite is joined and the friend is an active member of that club). A new trigger settles on the join, so the reward still pays itself when the last condition is met. The panel shows "Waiting For Them To Join The Club". Nothing already paid is touched.

## Proof

`scripts/ci/test-midway-referral-verdict.py` runs the real verdict before and after: verified but not joined, signed up only, pending membership, left the club, each missing verification, a Google account, and a paid reward.

## Not changed

The 500 / 100 diamond referral reward keeps its own rule (paid when the new player confirms their email).

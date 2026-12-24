# A referral notice never stops a referral payout

`20261224161734` made referral notices arrive by writing them through `fn_raise_notification`. That door does not swallow an error, and `notifications.user_id` has a foreign key that `club_members.invited_by` has not. One notice that could not be written undid the payment it was about, and one deleted upline undid the whole batch.

Each notice now has its own block: a failure undoes the notice alone, with a warning. Lock conflicts and timeouts still propagate. No amount, rate or recipient changes, and no Monday payout ran in between.

Migration `20261224224733`, built on `20261224223152` (these notices go to player referrers only), which installs first. Proof: `scripts/ci/test-owners-earn-no-referral-rake.py` section 7, which fails without it. Law: `tests/owners-earn-no-referral-rake.law.test.ts`.

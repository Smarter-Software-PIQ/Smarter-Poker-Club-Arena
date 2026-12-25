# The referral bonus waiting notice is for players only

Owner, 2026-12-24: "I SHOULD NOT GET THESE NOTIFICATIONS, AND NO OWNER, CO OWNER, ADMIN, SUPER AGENT, OR AGENT OR SUB
AGENT SHOULD GET THIS NOTIFICATION. THIS SHOULD GO TO PLAYER REFERRALS ONLY."

"Your Referral Bonus Is Waiting" went to whoever referred the friend, with no look at their role: 12 of the first 18
went to the owner account or to super agents.

Migration `20261224202433` sends it only to a referrer who holds no staff or agent role in any club and owns no club or
union (`smarter_private.referral_notice_is_for_player`). The friend is still asked to verify, whoever referred them.
Payments, referrals and notices already sent are unchanged.

Migration `20261224223152` applies the same rule to the second sender, "<Player> Hasn't Verified Their Phone Number Yet"
(`smarter_private.notify_upline_verification_status` and its hourly run), which had left out only the owner of that one
club and began to be delivered on 2026-12-24.

Pinned by `scripts/ci/test-owners-earn-no-referral-rake.py`, `tests/owners-earn-no-referral-rake.law.test.ts`,
`scripts/ci/test-referral-reward-settlement.py` and `tests/every-referral-is-paid.law.test.ts`.

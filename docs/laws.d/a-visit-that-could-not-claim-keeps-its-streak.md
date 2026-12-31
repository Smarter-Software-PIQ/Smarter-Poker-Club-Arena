# tests/a-visit-that-could-not-claim-keeps-its-streak.law.test.ts

A club member who visited World Hub while it had no claim button keeps the streak for that date. The date holds the streak without adding a day or paying Diamonds, never counts as the member's own one missed date in seven, never uses a freeze or shield, and is shown apart from VIP and shield dates. The window is one row (`smarter_private.reward_make_good`, last date inclusive). On 2026-12-30, 69 members were stamped, unpaid and about to be sold a shield for it. Behaviour: `scripts/ci/test-streak-make-good-postgres.mjs`.

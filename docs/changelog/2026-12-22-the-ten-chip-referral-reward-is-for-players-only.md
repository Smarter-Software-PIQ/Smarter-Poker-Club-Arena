# The 10 chip referral reward is for players only (2026-12-22)

Owner rule: agents do not receive the 10 promo chips for referring and signing up players.

**Why it paid.** The reward asked only that the inviter be an active member of a Midway club with a player wallet, so
every role except admin qualified. Of the 16 rewards paid since launch, 15 went to the owner account and 1 to a player.
No agent had been paid.

**Fix (20261222204245).** The one verdict every payment reads now refuses an inviter who holds an agent, staff or owner
role in any Midway club, or owns the union. The Refer A Friend tile is no longer offered to them. Referral credit, club
placement and everything an agent earns are unchanged. Rewards already paid stay paid.

**Proof.** `scripts/ci/test-midway-referral-verdict.py` and `tests/the-referral-reward-pays-itself-once.law.test.ts`.

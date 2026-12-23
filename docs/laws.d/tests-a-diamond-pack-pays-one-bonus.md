# tests/a-diamond-pack-pays-one-bonus.law.test.ts

The diamond pack bonus is one versioned row, `smarter_private.diamond_pack_bonus_terms` (owner-approved 2026-12-22: 5 percent from $25, 10 percent from $50, 10 percent on every pack for a VIP, the better of the two and never both, the first card purchase doubled once per person in its place); card settlement asks `diamond_pack_decide` under the profile lock and stores the bonus it credited, so refunds and disputes take it back; no later migration types a bonus in; and the client only shows and confirms the server's number.

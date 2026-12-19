# tests/freeroll-winnings-are-promo-chips.law.test.ts

Any and all chips won in a freeroll (`tournament_prize`, `bounty`, and freeroll satellite seat/ticket awards, excluding refunds) are treated and tracked as promo chips under `ca_promo_play_through_grants` with the same 2x profit / 4x principal play-through rate and 30-day expiry as any other promo chips awarded, without scanning fee history on the payout hot path (owner direction 2026-12-19).

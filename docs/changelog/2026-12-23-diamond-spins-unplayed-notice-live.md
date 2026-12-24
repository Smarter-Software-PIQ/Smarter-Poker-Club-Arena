# 2026-12-23: the unplayed-game notice is live

- **The notice reads the server.** `UnplayedGameService` calls `fn_diamond_spins_unplayed_notices` and `fn_diamond_spins_unplayed_ack` (migration 20261223045900). The placeholder that kept the notice dark is deleted. The notice's look and words are unchanged.
- **Tests:** `tests/components/UnplayedGameNotice.test.tsx` requires the exact two calls, the answer printed, the read marked, and nothing shown when nothing was settled.

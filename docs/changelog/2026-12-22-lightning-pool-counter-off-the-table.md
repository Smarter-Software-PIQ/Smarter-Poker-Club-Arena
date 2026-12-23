# 2026-12-22 — The Lightning pool counter is off the table

Owner ruling, Dan, 2026-12-22 22:57 Central: "the counter for "lightning games" should not be displaying on the table. thats an internal only feature and function. Remove it from ever appearing on any table again in the future."

- `LightningInPoolHud` no longer renders the `N Playing / N Hands / N/Hr` strip that Wave 2 added at the top of the in-pool HUD. Players in the pool, session hand count and hands-per-hour pace are operator telemetry.
- The HUD no longer reads pool health at all, which also removes a 30-second `fn_lightning_pool_status` poll from every seated Lightning player.
- Auto Top-Up, Last Hand and the sibling-pool quick-add stay: they are the player's own controls, not a counter.
- Client only. No engine, database or money path is touched; it ships without an engine window.
- Pinned by `tests/lightning/the-lightning-pool-counter-never-shows-at-the-table.law.test.tsx` (fails on the Wave 2 HUD, passes now) and recorded in `docs/owner-rules.d/`.

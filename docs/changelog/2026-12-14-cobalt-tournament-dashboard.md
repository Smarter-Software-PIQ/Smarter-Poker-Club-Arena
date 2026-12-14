# Cobalt Tournament Dashboard

Dan approved the Cobalt design on December 14, 2026 and requested that collapsing the tournament information return space to the table. The expanded tracker now places level and blinds beside the clock, with a separate standings row and next-level information. Regular and add-on breaks share its navy, blue and chrome treatment.

The seated table reserve and action offset now read the same current dock height. The persistent collapse control reduces the dashboard to a compact line, lowers the controls and enlarges the available table area. Expanding reverses that change. Hand, turn, betting and timer updates do not resize the table.

Dan's spacing refinement keeps two rendered CSS pixels between the action chrome and tournament chrome in either state. The existing desktop fit exposes its current scale so this gap stays visible when the canonical table scales down. No new measurement or observer is introduced.

The larger dashboard also exposed an existing orientation mismatch: seat and card geometry inferred portrait mode from the felt's remaining height. A shortened portrait felt could therefore receive landscape geometry while its CSS remained portrait. The connected seat, wager, card and perspective paths now share the existing physical viewport verdict. The approved avatar and card sizes are preserved.

Last Level For Rebuy now belongs to the existing top action pill. Tournament-scoped eligibility travels through the existing HUD snapshot, and the hero participation gate permits the notice only out of a hand during the final eligible level. Cards, active decisions and timers retain priority; observers do not receive the notice. The floating body portal is removed.

The change preserves authoritative tournament timing, standings, paid places, satellite awards, shared collapse persistence and break purchase/share behavior. Regression checks cover the connected notice pipeline, expiration without another poll, real-component collapse geometry, reload persistence, readable numbers and section overflow. The detailed acceptance and delivery record is `docs/checkpoints/2026-12-14-cobalt-tournament-dashboard.md`.

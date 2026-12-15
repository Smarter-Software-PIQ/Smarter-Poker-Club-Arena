# Cobalt Tournament Dashboard

Dan approved the Cobalt design on December 14, 2026 and requested that collapsing the tournament information return space to the table. The expanded tracker now places level and blinds beside the clock, with a separate standings row and next-level information. Regular and add-on breaks share its navy, blue and chrome treatment.

The seated table reserve and action offset now read the same current dock height. The persistent collapse control reduces the dashboard to a compact line, lowers the controls and enlarges the available table area. Expanding reverses that change. Hand, turn, betting and timer updates do not resize the table.

Dan's spacing refinement keeps two rendered CSS pixels between the action chrome and tournament chrome in either state. The existing desktop fit exposes its current scale so this gap stays visible when the canonical table scales down. No new measurement or observer is introduced.

Wide desktop stages place stakes and the clock beside standings, with the next-level line underneath. This preserves the canonical table's width and the ordinary numeric font sizes. The narrow Max desktop preset keeps “Last Hand” and the complete satellite seat wording inside their cells.

The larger dashboard also exposed an existing orientation mismatch: seat and card geometry inferred portrait mode from the felt's remaining height. A shortened portrait felt could therefore receive landscape geometry while its CSS remained portrait. The connected seat, wager, card and perspective paths now share the existing physical viewport verdict. The approved avatar and card sizes are preserved.

Six-seat portrait tournaments retain their full rail width and reclaim unused space above the oval. On the shortest phones, the existing seat fitting and caption placement owners use the available outboard lanes to clear the board and other player displays. The phone fixture now preserves its declared physical screen, so it exercises the same media rules as production. Spectator checks measure the available space above the dashboard and keep their player and card clearance assertions.

Native nine-seat phone layouts protect the actual fixed action buttons, tournament dock and utility tiles in all three connected player-placement paths. The seated wrapper reserves the future normal action row even when it is temporarily empty, keeping player positions stable when controls appear. The expanded tournament fallback prunes only candidates that have no compatible partner in the existing bounded search; its geometry, portrait sizes, card sizes, chair-order guards and search budget remain intact. Its cache distinguishes that traversal from an unpruned attempt.

On the shortest native nine-seat screens, the existing level and next-blinds labels share the 44px header. The clock label sits beside its value, and the two data rows use 76px while retaining the ordinary 20px blind and 22px statistic floors. This returns 48px to the table without removing information. Taller phones, six-seat games, spectators and desktop layouts retain their qualified arrangements.

Last Level For Rebuy now belongs to the existing top action pill. Tournament-scoped eligibility travels through the existing HUD snapshot, and the hero participation gate permits the notice only out of a hand during the final eligible level. Cards, active decisions and timers retain priority; observers do not receive the notice. The floating body portal is removed.

The change preserves authoritative tournament timing, standings, paid places, satellite awards, shared collapse persistence and break purchase/share behavior. Regression checks cover the connected notice pipeline, expiration without another poll, real-component collapse geometry, reload persistence, readable numbers and section overflow. The detailed acceptance and delivery record is `docs/checkpoints/2026-12-14-cobalt-tournament-dashboard.md`.

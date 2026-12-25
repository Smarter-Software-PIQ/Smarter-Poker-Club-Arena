# The "+" stays until four games, and a seat read never gives up

Follow-up to 2026-12-24 (`the-plus-opens-the-lobby-and-a-live-seat-comes-back`).
Client only; no seat, chip or engine behaviour changes.

- **"+"** vanished when any four tabs were open, so two games plus Social and
  Training had no "+" at all, and a lobby request was refused with "Too Many Pages".
  Dan's ruling is "until the user maxes out at 4 games" (2026-08-21). Lobby and hub
  pages no longer count, in the bar or in `OPEN_LOBBY_TAB`.
- **A failed seat read** was retried three times and then dropped until the player
  navigated. It now backs off to 30 s and keeps asking while the page is visible.
- **The second half of the read** (table details, Lightning room) and a rejected
  transport were never retried. All three failures now take the same path.
- **A page restored from the browser's back/forward cache** asks for live seats on
  `pageshow`; not every browser reports that return as a visibility change.
